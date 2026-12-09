import asyncio
import logging
import os
import sqlite3

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import quote

import aiosqlite
import joblib
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

import config
import state
from config import (
    ARTIST_STORAGE_DIR,
    CANDIDATES_DB_PATH,
    CRAWLER_DIR,
    DB_PATH,
    HOST,
    PORT,
    PREFERENCE_MODEL_PATH,
    PROJECT_ROOT,
)
from database import (
    _init_artist_images_db,
    _init_auto_tags_table,
    _init_danbooru_labels_db,
    _init_labels_db,
    get_sync_db,
)
from models import _check_cuda_available, _cuda_info, _load_preference_model_cpu
from routers import (
    animation,
    artist,
    autotags,
    comfyui,
    danbooru_candidates,
    danbooru_labeler,
    danbooru_proxy,
    danbooru_recommend,
    images,
    labeler,
    ml_ops,
    moss_dataset,
    multi_model,
    novels,
    stats,
    thumbnails,
    vision_scores,
)
from utils import _range_file_response

logger = logging.getLogger(__name__)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-5s [%(name)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)


# Builtins the metadata unpickler may reconstruct: plain scalars/containers
# only. Anything else (eval, exec, __import__, ...) collapses to _Stub.
_SAFE_PT_BUILTINS = frozenset(
    {"dict", "list", "tuple", "set", "frozenset", "slice", "range", "bytes", "bytearray", "complex", "bool", "int", "float", "str", "object"}
)


def _read_pt_metadata(pt_path: str) -> dict | None:
    """Read top-level scalar metadata from a torch checkpoint WITHOUT torch.

    torch.save files are zip archives; the pickled root object lives in
    ``<archive>/data.pkl`` with tensors stored as persistent_id references.
    A restricted Unpickler can recover plain str/int/float/dict fields
    (model_name, model_class, cv_auc, ...) while stubbing out tensor loads.

    Used as a fallback when torch is not installed in the serving venv —
    scoring itself still needs torch (local) or the remote GPU server, but
    model registration + active-model selection only need metadata.
    Returns None if the archive can't be interpreted.
    """
    import io
    import pickle
    import zipfile

    class _Stub:
        def __init__(self, *a, **kw):
            pass

        def __setitem__(self, k, v):
            pass

    class _MetaUnpickler(pickle.Unpickler):
        def find_class(self, module, name):
            # Containers we can rebuild faithfully
            if module == "collections" and name == "OrderedDict":
                from collections import OrderedDict

                return OrderedDict
            if module == "builtins":
                import builtins

                if name in _SAFE_PT_BUILTINS:
                    return getattr(builtins, name)
                return _Stub
            # Everything else (torch classes, argparse Namespace, dtypes, ...)
            # collapses to an inert stub — we only care about scalar metadata.
            return _Stub

        def persistent_load(self, pid):
            return None  # tensor storage reference — skip actual weights

    try:
        with zipfile.ZipFile(pt_path) as zf:
            pkl_name = None
            for n in zf.namelist():
                if n.endswith("data.pkl"):
                    pkl_name = n
                    break
            if pkl_name is None:
                return None
            raw = zf.read(pkl_name)
        obj = _MetaUnpickler(io.BytesIO(raw)).load()
        if isinstance(obj, dict):
            return obj
        return None
    except Exception as e:
        logger.debug("[models] metadata-only read failed for %s: %s", pt_path, e)
        return None


def _scan_pt_models() -> None:
    import gc
    import glob as _glob

    classifier_dir = PROJECT_ROOT / "classifier"
    pt_files = sorted(_glob.glob(str(classifier_dir / "*.pt")))
    pt_files = [f for f in pt_files if not f.endswith(".bak.pt")]
    logger.info("[models] Scanning %s: found %d .pt files", classifier_dir, len(pt_files))

    try:
        import torch as _torch_probe  # noqa: F401

        _has_torch = True
    except ImportError:
        _has_torch = False
        logger.info("[models] torch not installed — using metadata-only checkpoint scan")

    for pt_path in pt_files:
        pt_name = Path(pt_path).stem
        # Metadata-only read first (no weight deserialization); torch.load is
        # the fallback for checkpoints the metadata reader can't interpret.
        checkpoint = _read_pt_metadata(pt_path)
        if checkpoint is None and _has_torch:
            try:
                import torch

                checkpoint = torch.load(pt_path, map_location="cpu", weights_only=True)
            except Exception:
                logger.warning(
                    "Cannot load %s with weights_only=True — re-save checkpoint with state_dict. Skipping.",
                    pt_path,
                )
                continue
        if checkpoint is None:
            logger.warning("Cannot read metadata from %s — skipping.", pt_path)
            continue

        model_class = checkpoint.get("model_class", "timm")
        # db_name: distinct vision_scores key for checkpoints that share a
        # backbone (e.g. the mixed-pool general model reuses the SigLIP2 tower).
        model_name = checkpoint.get("db_name") or checkpoint.get("model_name", pt_name)

        if model_class in ("NaFlexClassifier", "FlyReservoirClassifier", "NaFlexDualClassifier"):
            num_features = checkpoint.get("num_features", 1152)
            state._models[pt_name] = {
                "model": None,
                "transform": None,
                "processor": None,
                "type": "siglip2",
                "cv_auc": checkpoint.get("cv_auc", 0),
                "n_samples": checkpoint.get("n_samples", 0),
                "model_name": model_name,
                "model_class": model_class,
                "input_size": "variable",
                "num_features": num_features,
                "fold_aucs": checkpoint.get("fold_aucs", []),
                "max_num_patches": checkpoint.get("max_num_patches", 256),
                "source_file": Path(pt_path).name,
                "_pt_path": pt_path,
            }
            if state._active_model is None:
                state._active_model = pt_name
            logger.info(
                "[models] Registered %s: %s (%s), AUC=%.4f [lazy]",
                pt_name,
                model_name,
                model_class,
                checkpoint.get("cv_auc", 0),
            )

        elif model_class in ("PreferenceModel", "timm"):
            input_size = checkpoint.get("input_size", 224)
            state._models[pt_name] = {
                "model": None,
                "transform": None,
                "processor": None,
                "type": "timm",
                "cv_auc": checkpoint.get("cv_auc", 0),
                "n_samples": checkpoint.get("n_samples", 0),
                "model_name": model_name,
                "model_class": model_class,
                "input_size": input_size,
                "fold_aucs": checkpoint.get("fold_aucs", []),
                "source_file": Path(pt_path).name,
                "_pt_path": pt_path,
            }
            if state._active_model is None:
                state._active_model = pt_name
            logger.info(
                "[models] Registered %s: %s (%s), AUC=%.4f [lazy]",
                pt_name,
                model_name,
                model_class,
                checkpoint.get("cv_auc", 0),
            )
        elif model_class == "FeatureStoreEnsembleHead":
            # Lightweight feature-store ensemble head: no backbone weights in the
            # checkpoint, scores come from classifier/score_from_store.py. Register
            # metadata-only so cv_auc participates in active-model selection.
            state._models[pt_name] = {
                "model": None,
                "transform": None,
                "processor": None,
                "type": "feature_store",
                "cv_auc": checkpoint.get("cv_auc", 0),
                "n_samples": checkpoint.get("n_samples", 0),
                "model_name": model_name,
                "model_class": model_class,
                "input_size": "feature_store",
                "num_features": checkpoint.get("num_features", 0),
                "fold_aucs": checkpoint.get("fold_aucs", []),
                "source_file": Path(pt_path).name,
                "_pt_path": pt_path,
            }
            if state._active_model is None:
                state._active_model = pt_name
            logger.info(
                "[models] Registered %s: %s (%s), AUC=%.4f [feature-store head]",
                pt_name,
                model_name,
                model_class,
                checkpoint.get("cv_auc", 0),
            )
        else:
            logger.warning("[models] Skipping %s: unknown model_class '%s'", pt_name, model_class)

        del checkpoint

    # Default active model: highest cv_auc wins — alphabetical-first is
    # arbitrary (e.g. model_aesthetic/EVA02 beats better SigLIP2 checkpoints
    # just by sorting earlier). Models without a recorded AUC rank last.
    if state._models:
        best = max(
            state._models.items(),
            key=lambda kv: (kv[1].get("cv_auc") or 0.0),
        )
        if best[1].get("cv_auc"):
            state._active_model = best[0]

    pinned = config.ACTIVE_VISION_MODEL
    if pinned:
        if pinned in state._models:
            state._active_model = pinned
            logger.info("[models] Active model pinned by ACTIVE_VISION_MODEL=%s", pinned)
        else:
            logger.warning(
                "[models] ACTIVE_VISION_MODEL=%s not found in registered models %s; keeping %s",
                pinned,
                list(state._models.keys()),
                state._active_model,
            )

    gc.collect()
    logger.info(
        "[models] Registered models: %s, active: %s (lazy loading enabled)",
        list(state._models.keys()),
        state._active_model,
    )


async def _init_subprocess_dirs() -> None:
    if not DB_PATH.exists():
        raise RuntimeError(f"Database not found: {DB_PATH}")
    if not CRAWLER_DIR.exists():
        raise RuntimeError(f"CRAWLER_DIR does not exist: {CRAWLER_DIR}")
    state.THUMBS_DIR.mkdir(parents=True, exist_ok=True)
    _init_labels_db()
    _init_auto_tags_table()
    _init_danbooru_labels_db()
    ARTIST_STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    _init_artist_images_db()

    _check_cuda_available()
    if state._cuda_available_cached:
        logger.info("[inference] CUDA available: %s", _cuda_info())
    else:
        logger.info("[inference] CUDA not available, CPU only")

    if PREFERENCE_MODEL_PATH.exists():
        try:
            state._preference_model = await asyncio.to_thread(_load_preference_model_cpu, PREFERENCE_MODEL_PATH)
            logger.info(
                "[preference] XGBoost loaded: AUC=%.4f, vocab=%d tags",
                state._preference_model["auc"],
                len(state._preference_model["tag_vocab"]),
            )
        except Exception as e:
            logger.warning("[preference] Failed to load XGBoost: %s", e)
            state._preference_model = None
    else:
        logger.info("[preference] XGBoost not found at %s", PREFERENCE_MODEL_PATH)

    state._inference_device = "cpu"


async def _scan_model_registry() -> None:
    await asyncio.to_thread(_scan_pt_models)


async def _init_db_indexes() -> None:
    # dedup.db is normally read-only (mode=ro + query_only=ON). These indexes are
    # created with IF NOT EXISTS so they're idempotent. If the DB lives on a
    # read-only filesystem the writes will fail — log and continue rather than
    # crash on startup.
    try:
        with get_sync_db(readonly=False) as conn:
            conn.execute("CREATE INDEX IF NOT EXISTS idx_images_file_created_at ON images(file_path, created_at DESC)")
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_images_source_file_created_at ON images(source, file_path, created_at DESC)"
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_images_created_at ON images(created_at)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_images_source_created_at ON images(source, created_at)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_novels_file_created_at ON novels(file_path, created_at DESC)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_novels_title_author ON novels(title, author)")
    except (sqlite3.OperationalError, sqlite3.DatabaseError) as e:
        logger.warning("[db] Could not create indexes on dedup.db (read-only FS?): %s", e)

    if CANDIDATES_DB_PATH.exists():
        with sqlite3.connect(str(CANDIDATES_DB_PATH), timeout=30) as cconn:
            cconn.execute("PRAGMA journal_mode=WAL")
            cconn.execute(
                "CREATE INDEX IF NOT EXISTS idx_candidates_status_score ON candidates(status, preference_score DESC)"
            )


@asynccontextmanager
async def lifespan(app: FastAPI):
    await _init_subprocess_dirs()
    await _scan_model_registry()
    await _init_db_indexes()
    yield
    # Terminate any running subprocesses tracked by ManagedSubprocess instances.
    for proc_mgr in state._subprocesses.values():
        await proc_mgr.cleanup()

    if state._db_pool is not None:
        await state._db_pool.close()
        state._db_pool = None
    if state._labels_pool is not None:
        await state._labels_pool.close()
        state._labels_pool = None
    if state._danbooru_labels_pool is not None:
        await state._danbooru_labels_pool.close()
        state._danbooru_labels_pool = None
    if state._candidates_pool is not None:
        await state._candidates_pool.close()
        state._candidates_pool = None
    if state._artist_images_pool is not None:
        await state._artist_images_pool.close()
        state._artist_images_pool = None
    if state._danbooru_client is not None:
        await state._danbooru_client.aclose()
        state._danbooru_client = None

    for executor in [
        state._image_executor,
        state._io_executor,
        state._db_executor,
        state._animation_executor,
    ]:
        executor.shutdown(wait=False)


app = FastAPI(title="Sieve", lifespan=lifespan)


@app.exception_handler(aiosqlite.Error)
async def db_error_handler(request: Request, exc: aiosqlite.Error):
    """Turn raw SQLite/aiosqlite failures (locked, disk full, schema drift) into
    a logged, uniform 500 instead of an unhandled exception trace."""
    logger.error("Database error on %s %s", request.method, request.url.path, exc_info=exc)
    return JSONResponse(status_code=500, content={"detail": "Database error"})

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class MaxBodySizeMiddleware:
    def __init__(self, app, max_size: int = 1_000_000):
        self.app = app
        self.max_size = max_size

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        # The artist ingest endpoint legitimately receives multi-MB image
        # bodies; it enforces its own MAX_INGEST_BYTES per-file limit.
        path = scope.get("path", "")
        if path.startswith("/api/artist/ingest"):
            await self.app(scope, receive, send)
            return
        content_length = 0
        for header_name, header_value in scope.get("headers", []):
            if header_name == b"content-length":
                try:
                    content_length = int(header_value)
                except (ValueError, TypeError):
                    pass
                break
        if content_length > self.max_size:
            await send(
                {
                    "type": "http.response.start",
                    "status": 413,
                    "headers": [(b"content-type", b"application/json")],
                }
            )
            await send(
                {
                    "type": "http.response.body",
                    "body": b'{"detail":"Request body too large"}',
                }
            )
            return
        await self.app(scope, receive, send)


app.add_middleware(MaxBodySizeMiddleware, max_size=1_000_000)


# Compress JSON API responses only; media/zip streams and static files bypass.
_GZIP_SKIP_PREFIXES = (
    "/api/thumb/",
    "/api/animation/",
    "/api/danbooru/preview/",
    "/api/danbooru/thumbnail/",
    "/api/danbooru/video_preview/",
    "/api/danbooru/labeler/export",
    "/api/moss/thumb/",
    "/api/moss/image/",
    "/api/comfyui/view",
)


class SelectiveGZipMiddleware:
    def __init__(self, app, minimum_size: int = 500):
        self.app = app
        self._gzip = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            path = scope.get("path", "")
            if path.startswith("/api/") and not path.startswith(_GZIP_SKIP_PREFIXES):
                await self._gzip(scope, receive, send)
                return
        await self.app(scope, receive, send)


app.add_middleware(SelectiveGZipMiddleware)

# ---------------------------------------------------------------------------
# Include routers
# ---------------------------------------------------------------------------
app.include_router(thumbnails.router)
app.include_router(animation.router)
app.include_router(images.router)
app.include_router(novels.router)
app.include_router(stats.router)
app.include_router(labeler.router)
app.include_router(ml_ops.router)
app.include_router(vision_scores.router)
app.include_router(multi_model.router)
app.include_router(autotags.router)
app.include_router(danbooru_proxy.router)
app.include_router(danbooru_recommend.router)
app.include_router(danbooru_candidates.router)
app.include_router(danbooru_labeler.router)
app.include_router(artist.router)
app.include_router(moss_dataset.router)
app.include_router(comfyui.router)


# ---------------------------------------------------------------------------
# Static file serving
# ---------------------------------------------------------------------------


def _find_image_file(file_path: str) -> tuple[str, Path | None]:
    """Resolve an image path under CRAWLER_DIR (blocking FS checks, run via to_thread)."""
    for candidate in (file_path, quote(file_path, safe="/")):
        full_path = CRAWLER_DIR / candidate
        if not state._safe_under_crawler(full_path):
            return ("forbidden", None)
        if full_path.exists():
            return ("ok", full_path)
    return ("missing", None)


@app.get("/images/{file_path:path}")
async def serve_image(file_path: str, request: Request):
    status, full_path = await asyncio.to_thread(_find_image_file, file_path)
    if status == "forbidden":
        raise HTTPException(status_code=403, detail="Forbidden")
    if status == "ok":
        return await _range_file_response(full_path, request)
    raise HTTPException(status_code=404, detail="File not found")


if state.FRONTEND_DIST.exists():
    app.mount("/assets", StaticFiles(directory=state.FRONTEND_DIST / "assets"), name="assets")

    _frontend_root = state.FRONTEND_DIST.resolve()
    _index_path = _frontend_root / "index.html"

    def _resolve_frontend_file(full_path: str) -> tuple[str, Path]:
        """Blocking resolve + is_file check, run via to_thread."""
        file = (_frontend_root / full_path).resolve()
        if not file.is_relative_to(_frontend_root):
            return ("outside", file)
        if file.is_file():
            return ("file", file)
        return ("missing", file)

    @app.get("/{full_path:path}")
    async def serve_frontend(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")
        status, file = await asyncio.to_thread(_resolve_frontend_file, full_path)
        if status == "outside":
            raise HTTPException(status_code=404, detail="Not found")
        if status == "file":
            return FileResponse(file)
        # Read index.html fresh on every SPA-fallback request: after a frontend
        # rebuild the asset hashes change and the hash-named files are replaced,
        # so a boot-time copy would serve stale references (404 -> blank page)
        # until the backend is restarted.
        html = await asyncio.to_thread(_index_path.read_bytes)
        return Response(content=html, media_type="text/html", headers={"Cache-Control": "no-cache"})


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host=HOST, port=PORT, reload=True)
