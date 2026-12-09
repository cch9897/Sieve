#!/usr/bin/env python3
"""
Score crawler images using vision models (EVA02/timm + SigLIP2 NaFlex).
Stores scores in the vision_scores table of labels.db (multi-model, composite PK).
Uses batch GPU inference + threaded preprocessing for speed.
"""

import argparse
import logging
import os
import signal
import sqlite3
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

logger = logging.getLogger(__name__)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-5s [%(name)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)

# Graceful shutdown
_shutdown = False
_active_child = None


def _handle_signal(signum, frame):
    global _shutdown
    _shutdown = True
    logger.info("Received signal %d, finishing current batch...", signum)
    if _active_child is not None and _active_child.poll() is None:
        try:
            _active_child.send_signal(signum)
        except OSError:
            pass


signal.signal(signal.SIGTERM, _handle_signal)
signal.signal(signal.SIGINT, _handle_signal)

_BACKEND_DIR = Path(__file__).parent
_PROJECT_ROOT = _BACKEND_DIR.parent

try:
    from dotenv import load_dotenv

    load_dotenv(_PROJECT_ROOT / ".env")
except ImportError:
    pass

CRAWLER_DIR = Path(os.environ.get("CRAWLER_DIR", ""))
if not CRAWLER_DIR.is_absolute():
    CRAWLER_DIR = _PROJECT_ROOT / CRAWLER_DIR
DB_PATH = CRAWLER_DIR / "dedup.db"
LABELS_DB_PATH = _BACKEND_DIR / "labels.db"

# Artist pool (--pool artist): independent DB + storage dir, scores land in
# artist_images.db's own vision_scores table.
ARTIST_IMAGES_DB_PATH = Path(os.environ.get("ARTIST_IMAGES_DB", _BACKEND_DIR / "artist_images.db"))
_artist_storage_raw = os.environ.get("ARTIST_STORAGE_DIR", "").strip()
ARTIST_STORAGE_DIR = Path(_artist_storage_raw) if _artist_storage_raw else _PROJECT_ROOT / "data" / "artist_images"

CLASSIFIER_DIR = _PROJECT_ROOT / "classifier"

# Legacy env vars (single model paths) — still respected if set
_cnn_path = os.environ.get("CNN_MODEL_PATH", "")
CNN_MODEL_PATH = (
    (Path(_cnn_path) if Path(_cnn_path).is_absolute() else _PROJECT_ROOT / _cnn_path) if _cnn_path else None
)

_siglip2_path = os.environ.get("SIGLIP2_MODEL_PATH", "")
SIGLIP2_MODEL_PATH = (
    (Path(_siglip2_path) if Path(_siglip2_path).is_absolute() else _PROJECT_ROOT / _siglip2_path)
    if _siglip2_path
    else None
)

VIDEO_EXTS = {".mp4", ".webm", ".avi", ".mov", ".mkv"}
SKIP_EXTS = {".zip", ".rar", ".7z", ".gz"}
BATCH_SIZE = int(os.environ.get("SCORE_BATCH_SIZE", "48"))
PREPROCESS_WORKERS = int(os.environ.get("SCORE_WORKERS", "4"))


def init_vision_scores_table(conn: sqlite3.Connection):
    """Create or migrate vision_scores table to multi-model format."""
    cur = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='vision_scores'")
    row = cur.fetchone()
    if row:
        ddl = row[0] or ""
        if "PRIMARY KEY (image_id, model_name)" not in ddl:
            logger.info("[db] Migrating vision_scores to multi-model format...")
            conn.execute("ALTER TABLE vision_scores RENAME TO vision_scores_old")
            conn.execute("""
                CREATE TABLE vision_scores (
                    image_id INTEGER NOT NULL,
                    model_name TEXT NOT NULL,
                    score REAL NOT NULL,
                    scored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (image_id, model_name)
                )
            """)
            conn.execute("""
                INSERT INTO vision_scores (image_id, model_name, score, scored_at)
                SELECT image_id, 'default', score, scored_at FROM vision_scores_old
            """)
            conn.execute("DROP TABLE vision_scores_old")
            logger.info("[db] Migration complete.")
    else:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS vision_scores (
                image_id INTEGER NOT NULL,
                model_name TEXT NOT NULL,
                score REAL NOT NULL,
                scored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (image_id, model_name)
            )
        """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_vision_scores_score ON vision_scores(score DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_vision_scores_model ON vision_scores(model_name)")
    conn.commit()


def _discover_model_paths() -> dict:
    """Scan classifier/ for .pt files and classify by model_class in checkpoint metadata."""
    import torch

    result = {"eva02": [], "siglip2": []}
    if not CLASSIFIER_DIR.exists():
        return result
    for pt in sorted(CLASSIFIER_DIR.glob("*.pt")):
        try:
            meta = torch.load(str(pt), map_location="cpu", weights_only=False)
            mc = meta.get("model_class", "timm")
            if mc in ("NaFlexClassifier", "FlyReservoirClassifier", "NaFlexDualClassifier"):
                result["siglip2"].append(pt)
            elif mc in ("PreferenceModel", "timm"):
                result["eva02"].append(pt)
        except Exception:
            pass
    return result


def load_eva02_model(path: Path | None = None):
    """Load EVA02/timm model. Returns (model, transform, device, model_name) or None."""
    model_path = path or CNN_MODEL_PATH
    if model_path is None or not model_path.exists():
        # Try auto-discover
        discovered = _discover_model_paths()
        if discovered["eva02"]:
            model_path = discovered["eva02"][-1]  # latest by name
        else:
            logger.warning("EVA02 model not found")
            return None

    import timm
    import torch

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    checkpoint = torch.load(str(model_path), map_location=device, weights_only=False)

    model_name = checkpoint["model_name"]
    db_name = checkpoint.get("db_name", model_name)  # separate vision_scores key (may share a backbone)
    model_class = checkpoint.get("model_class", "timm")
    input_size = checkpoint.get("input_size", 224)
    dropout = checkpoint.get("dropout", 0.3)

    if model_class == "PreferenceModel":
        import sys

        sys.path.insert(0, str(CLASSIFIER_DIR))
        from model_defs import PreferenceModel

        backbone = timm.create_model(model_name, pretrained=False, num_classes=0)
        num_features = backbone.num_features
        model = PreferenceModel(backbone, num_features, dropout)
        model.load_state_dict(checkpoint["model_state_dict"])
    else:
        model = timm.create_model(model_name, pretrained=False, num_classes=checkpoint.get("num_classes", 1))
        model.load_state_dict(checkpoint["model_state_dict"])

    model.to(device)
    model.eval()

    mean = checkpoint.get("normalize_mean", [0.485, 0.456, 0.406])
    std = checkpoint.get("normalize_std", [0.229, 0.224, 0.225])
    from model_defs import build_timm_transform

    transform = build_timm_transform(input_size, mean, std)

    logger.info("Loaded EVA02: %s (%s), input=%d, device=%s, db=%s", model_name, model_class, input_size, device, db_name)
    return model, transform, device, db_name


def load_siglip2_model(path: Path | None = None, device_override: str | None = None):
    """Load SigLIP2 NaFlex model. Returns (model, processor, device, model_name, max_num_patches) or None.

    device_override: force a device (e.g. "cpu") instead of cuda-when-available.
    max_num_patches comes from the checkpoint (None = processor default) and MUST
    be passed as a call-time kwarg to processor(...) — transformers 5.x ignores
    image_processor.max_num_patches (see classifier/extract_features.py).
    """
    model_path = path or SIGLIP2_MODEL_PATH
    if model_path is None or not model_path.exists():
        # Try auto-discover
        discovered = _discover_model_paths()
        if discovered["siglip2"]:
            model_path = discovered["siglip2"][-1]
        else:
            logger.warning("SigLIP2 model not found")
            return None

    try:
        import torch
        from transformers import AutoModel, AutoProcessor
    except ImportError:
        logger.warning("transformers not installed, skipping SigLIP2")
        return None

    device = torch.device(device_override or ("cuda" if torch.cuda.is_available() else "cpu"))
    checkpoint = torch.load(str(model_path), map_location=device, weights_only=False)

    model_name = checkpoint["model_name"]
    db_name = checkpoint.get("db_name", model_name)  # separate vision_scores key (may share a backbone)
    num_features = checkpoint.get("num_features", 1152)
    dropout = checkpoint.get("dropout", 0.2)

    import sys

    sys.path.insert(0, str(CLASSIFIER_DIR))
    from model_defs import NaFlexClassifier

    hf_model = AutoModel.from_pretrained(model_name, local_files_only=True)
    processor = AutoProcessor.from_pretrained(model_name, local_files_only=True)
    model_class = checkpoint.get("model_class", "NaFlexClassifier")
    if model_class == "FlyReservoirClassifier":
        from fly_defs import FlyReservoirClassifier, load_graph

        graph_file = CLASSIFIER_DIR / checkpoint["graph_file"]
        graph = load_graph(str(graph_file))
        clf = FlyReservoirClassifier(
            hf_model,
            graph,
            in_idx=checkpoint["in_idx"],
            readout_idx=checkpoint["readout_idx"],
            steps=checkpoint.get("steps", 3),
        )
        logger.info(
            "[fly] graph loaded: %d nodes, %d edges", graph.shape[0], graph.nnz
        )
        # Head-only checkpoint: vision_model weights come from the HF hub
        # (frozen during training, bit-identical), in_idx/readout_idx live in
        # the constructor. Only in_proj/out are restored from the file.
        ret = clf.load_state_dict(checkpoint["model_state_dict"], strict=False)
        bad_missing = [
            k
            for k in ret.missing_keys
            if not k.startswith("vision_model.")
            and k not in ("in_idx", "readout_idx")
        ]
        if bad_missing or ret.unexpected_keys:
            raise RuntimeError(
                f"fly checkpoint mismatch: missing={bad_missing} unexpected={ret.unexpected_keys}"
            )
        logger.info(
            "[fly] head restored: %d params (%d vision_model keys from HF)",
            len(checkpoint["model_state_dict"]),
            len(ret.missing_keys),
        )
    else:
        if model_class == "NaFlexDualClassifier":
            from model_defs import NaFlexDualClassifier
            clf = NaFlexDualClassifier(hf_model, num_features, dropout)
        else:
            clf = NaFlexClassifier(hf_model, num_features, dropout)
        clf.load_state_dict(checkpoint["model_state_dict"])
    clf.to(device)
    clf.eval()

    max_num_patches = checkpoint.get("max_num_patches")
    logger.info(
        "Loaded SigLIP2: %s, AUC=%.4f, device=%s, db=%s, max_num_patches=%s",
        model_name,
        checkpoint.get("cv_auc", 0),
        device,
        db_name,
        max_num_patches,
    )
    return clf, processor, device, db_name, max_num_patches


def preprocess_one_timm(args):
    """Preprocess a single image for timm model. Returns (image_id, tensor) or (image_id, None)."""
    image_id, path, transform = args
    from PIL import Image as PILImage

    try:
        img = PILImage.open(path).convert("RGB")
        tensor = transform(img)
        return (image_id, tensor)
    except Exception:
        return (image_id, None)


def preprocess_one_siglip(args):
    """Preprocess a single image for SigLIP2. Returns (image_id, pil_img) or (image_id, None)."""
    image_id, path = args
    from PIL import Image as PILImage

    try:
        img = PILImage.open(path).convert("RGB")
        return (image_id, img)
    except Exception:
        return (image_id, None)


def score_with_eva02(model, transform, device, to_score, labels_conn, model_name):
    """Score images with EVA02/timm model."""
    import torch

    scored = 0
    errors = 0
    start = time.time()

    use_amp = device.type == "cuda"

    # One preprocessing pool for the whole run (was: create/destroy per batch)
    with ThreadPoolExecutor(max_workers=PREPROCESS_WORKERS) as pool:
        for batch_start in range(0, len(to_score), BATCH_SIZE):
            if _shutdown:
                break

            batch = to_score[batch_start : batch_start + BATCH_SIZE]
            prep_args = [(img_id, path, transform) for img_id, path in batch]
            prep_results = list(pool.map(preprocess_one_timm, prep_args))

            valid = [(img_id, tensor) for img_id, tensor in prep_results if tensor is not None]
            errors += len(prep_results) - len(valid)

            if not valid:
                continue

            ids = [img_id for img_id, _ in valid]
            batch_tensor = torch.stack([t for _, t in valid]).to(device)

            with torch.no_grad(), torch.autocast(device_type="cuda", enabled=use_amp):
                logits = model(batch_tensor).squeeze(-1)
                probs = torch.sigmoid(logits)
                if probs.ndim == 0:
                    probs = probs.unsqueeze(0)
                scores = probs.cpu().tolist()

            results = [(img_id, score, model_name) for img_id, score in zip(ids, scores)]
            labels_conn.executemany(
                "INSERT OR REPLACE INTO vision_scores (image_id, score, model_name) VALUES (?, ?, ?)", results
            )
            labels_conn.commit()
            scored += len(results)

            elapsed = time.time() - start
            rate = scored / elapsed if elapsed > 0 else 0
            logger.info("[eva02] Progress: %d/%d (%.1f/s), errors: %d", scored, len(to_score), rate, errors)

    elapsed = time.time() - start
    logger.info("[eva02] Done: scored %d, errors %d, time %.1fs", scored, errors, elapsed)
    return scored, errors


def score_with_siglip2(model, processor, device, to_score, labels_conn, model_name, max_num_patches=None):
    """Score images with SigLIP2 NaFlex model.

    max_num_patches: checkpoint-recorded patch budget; forwarded as a call-time
    kwarg to processor(...) so inference matches the training-time resolution.
    """
    import torch

    scored = 0
    errors = 0
    start = time.time()
    # SigLIP2 NaFlex has variable input, use smaller batches (override SCORE_SIGLIP_BATCH)
    siglip_batch = min(BATCH_SIZE, int(os.environ.get("SCORE_SIGLIP_BATCH", "32")))

    use_amp = device.type == "cuda"
    proc_kwargs = {"max_num_patches": max_num_patches} if max_num_patches else {}

    # One preprocessing pool for the whole run (was: create/destroy per batch)
    with ThreadPoolExecutor(max_workers=PREPROCESS_WORKERS) as pool:
        # Double-buffering: prefetch the NEXT batch's images while the current
        # batch goes through processor + GPU. Without overlap the GPU idles
        # ~80% of the time waiting on serial load→process cycles (measured
        # 2026-09-11: GPU bursty <20% duty, NAS only at 40MB/s despite
        # 265MB/s available; pool.map submits eagerly so the prefetch starts
        # immediately). Numerics unchanged — same batches, same processing.
        def _start_prefetch(start):
            batch = to_score[start : start + siglip_batch]
            args = [(img_id, path) for img_id, path in batch]
            return batch, pool.map(preprocess_one_siglip, args)

        prefetch = _start_prefetch(0) if to_score else None

        for batch_start in range(0, len(to_score), siglip_batch):
            if _shutdown or prefetch is None:
                break

            batch, prep_iter = prefetch
            prep_results = list(prep_iter)
            next_start = batch_start + siglip_batch
            prefetch = _start_prefetch(next_start) if next_start < len(to_score) else None

            valid = [(img_id, img) for img_id, img in prep_results if img is not None]
            errors += len(prep_results) - len(valid)

            if not valid:
                continue

            ids = [img_id for img_id, _ in valid]
            pil_images = [img for _, img in valid]

            try:
                inputs = processor(images=pil_images, return_tensors="pt", padding=True, **proc_kwargs)
                inputs = {k: v.to(device) for k, v in inputs.items()}

                with torch.no_grad(), torch.autocast(device_type="cuda", enabled=use_amp):
                    logits = model(**inputs).squeeze(-1)
                    probs = torch.sigmoid(logits)
                    if probs.ndim == 0:
                        probs = probs.unsqueeze(0)
                    scores = probs.cpu().tolist()

                results = [(img_id, score, model_name) for img_id, score in zip(ids, scores)]
                labels_conn.executemany(
                    "INSERT OR REPLACE INTO vision_scores (image_id, score, model_name) VALUES (?, ?, ?)", results
                )
                labels_conn.commit()
                scored += len(results)
            except Exception:
                # Fallback: score one by one
                for img_id, pil_img in zip(ids, pil_images):
                    try:
                        inp = processor(images=pil_img, return_tensors="pt", **proc_kwargs)
                        inp = {k: v.to(device) for k, v in inp.items()}
                        with torch.no_grad(), torch.autocast(device_type="cuda", enabled=use_amp):
                            logit = model(**inp).squeeze()
                            prob = torch.sigmoid(logit).item()
                        labels_conn.execute(
                            "INSERT OR REPLACE INTO vision_scores (image_id, score, model_name) VALUES (?, ?, ?)",
                            (img_id, prob, model_name),
                        )
                        scored += 1
                    except Exception:
                        errors += 1
                labels_conn.commit()

            elapsed = time.time() - start
            rate = scored / elapsed if elapsed > 0 else 0
            logger.info("[siglip2] Progress: %d/%d (%.1f/s), errors: %d", scored, len(to_score), rate, errors)

    elapsed = time.time() - start
    logger.info("[siglip2] Done: scored %d, errors %d, time %.1fs", scored, errors, elapsed)
    return scored, errors


def _nvidia_lib_ld_path() -> str:
    """Collect nvidia/*/lib dirs from the current Python's site-packages for ORT CUDA 13 EP."""
    import sysconfig

    purelib = Path(sysconfig.get_paths().get("purelib", ""))
    nv_root = purelib / "nvidia"
    lib_dirs: list[str] = []
    if nv_root.is_dir():
        for lib_dir in sorted(nv_root.glob("*/lib")):
            if lib_dir.is_dir():
                lib_dirs.append(str(lib_dir))
    existing = os.environ.get("LD_LIBRARY_PATH", "")
    if existing:
        lib_dirs.append(existing)
    return ":".join(lib_dirs)


def _run_step(cmd: list[str], env: dict[str, str] | None = None) -> int:
    """Run a child step forwarding SIGTERM/SIGINT cleanly."""
    import subprocess

    global _active_child
    logger.info("[feature_store] Running: %s", " ".join(cmd))
    proc = subprocess.Popen(cmd, cwd=str(CLASSIFIER_DIR), env=env)
    _active_child = proc
    try:
        return proc.wait()
    finally:
        _active_child = None


def run_feature_store_scoring(model_path: Path, pool: str) -> None:
    """Incrementally update Feature Store (SigLIP2@512 + anime ONNX) then score with head."""
    if pool not in ("crawler", "artist"):
        logger.error("[feature_store] Unsupported pool=%s (expected crawler or artist)", pool)
        sys.exit(1)
    model_path = model_path.resolve()
    if not model_path.exists():
        logger.error("[feature_store] Model checkpoint not found: %s", model_path)
        sys.exit(1)

    build_script = CLASSIFIER_DIR / "build_feature_store.py"
    score_script = CLASSIFIER_DIR / "score_from_store.py"
    base_env = os.environ.copy()
    base_env["SIEVE_PROJECT_ROOT"] = str(_PROJECT_ROOT)

    # Step 1: Incremental SigLIP2@512 + meta extraction (PyTorch cu124, no ORT conflict)
    rc = _run_step([sys.executable, "-u", str(build_script), "--no-anime", "--pool", pool], env=base_env)
    if rc != 0:
        logger.error("[feature_store] SigLIP2 extraction failed (exit=%d)", rc)
        sys.exit(rc)
    if _shutdown:
        logger.info("[feature_store] Stopped after SigLIP2 step due to shutdown signal.")
        return

    # Step 2: Incremental anime_aesthetic ONNX backfill (CUDA 13 libs isolated to this process)
    ort_env = base_env.copy()
    ld_path = _nvidia_lib_ld_path()
    if ld_path:
        ort_env["LD_LIBRARY_PATH"] = ld_path
    rc = _run_step([sys.executable, "-u", str(build_script), "--anime-only", "--pool", pool], env=ort_env)
    if rc != 0:
        logger.error("[feature_store] anime_aesthetic backfill failed (exit=%d)", rc)
        sys.exit(rc)
    if _shutdown:
        logger.info("[feature_store] Stopped after anime backfill due to shutdown signal.")
        return

    # Step 3: Fast CPU scoring from Feature Store → labels.db:vision_scores
    rc = _run_step(
        [sys.executable, "-u", str(score_script), "--model-path", str(model_path), "--pool", pool],
        env=base_env,
    )
    if rc != 0:
        logger.error("[feature_store] score_from_store failed (exit=%d)", rc)
        sys.exit(rc)
    logger.info("All done.")


def main():
    parser = argparse.ArgumentParser(description="Score crawler images with vision models")
    parser.add_argument(
        "--model",
        choices=["eva02", "siglip2", "feature_store", "all"],
        default="all",
        help="Which model type to use for scoring (default: all)",
    )
    parser.add_argument(
        "--model-path", type=str, default=None, help="Explicit .pt file path to use (overrides --model auto-discovery)"
    )
    parser.add_argument(
        "--pool",
        choices=["crawler", "artist"],
        default="crawler",
        help="Which image pool to score: main crawler dedup.db (default) or the artist pool (artist_images.db)",
    )
    args = parser.parse_args()

    if args.model == "feature_store":
        explicit_path = Path(args.model_path) if args.model_path else (CLASSIFIER_DIR / "model_joint_v5.pt")
        run_feature_store_scoring(explicit_path, args.pool)
        return

    # Pool-dependent wiring
    if args.pool == "artist":
        db_path = ARTIST_IMAGES_DB_PATH
        labels_db_path = ARTIST_IMAGES_DB_PATH
        storage_dir = ARTIST_STORAGE_DIR
    else:
        db_path = DB_PATH
        labels_db_path = LABELS_DB_PATH
        storage_dir = CRAWLER_DIR

    if not db_path.exists():
        logger.error("Pool DB not found: %s (pool=%s)", db_path, args.pool)
        sys.exit(1)

    # Open DBs
    labels_conn = sqlite3.connect(str(labels_db_path), timeout=30)
    try:
        labels_conn.execute("PRAGMA journal_mode=WAL")
        labels_conn.execute("PRAGMA busy_timeout=30000")
        init_vision_scores_table(labels_conn)

        crawler_conn = sqlite3.connect(str(db_path), timeout=10)
        crawler_conn.row_factory = sqlite3.Row
        try:
            # Load requested models
            eva02_result = None
            siglip2_result = None
            explicit_path = Path(args.model_path) if args.model_path else None

            if args.model in ("eva02", "all"):
                eva02_result = load_eva02_model(explicit_path if args.model == "eva02" else None)
            if args.model in ("siglip2", "all"):
                siglip2_result = load_siglip2_model(explicit_path if args.model == "siglip2" else None)

            if not eva02_result and not siglip2_result:
                logger.error("No models could be loaded, exiting.")
                sys.exit(1)

            # Get all images from the selected pool (skip videos/archives)
            rows = crawler_conn.execute("SELECT id, file_path FROM images WHERE file_path IS NOT NULL").fetchall()

            all_images = []
            for r in rows:
                ext = Path(r["file_path"]).suffix.lower()
                if ext in VIDEO_EXTS or ext in SKIP_EXTS:
                    continue
                full_path = storage_dir / r["file_path"]
                if full_path.exists():
                    all_images.append((r["id"], full_path))

            logger.info("Total scorable images (pool=%s): %d", args.pool, len(all_images))

            # Score with each model
            if eva02_result and not _shutdown:
                model, transform, device, model_name = eva02_result
                scored_ids = set(
                    r[0]
                    for r in labels_conn.execute(
                        "SELECT image_id FROM vision_scores WHERE model_name = ?", (model_name,)
                    ).fetchall()
                )
                to_score = [(img_id, path) for img_id, path in all_images if img_id not in scored_ids]
                logger.info("[eva02] Already scored: %d, to score: %d", len(scored_ids), len(to_score))
                if to_score:
                    score_with_eva02(model, transform, device, to_score, labels_conn, model_name)
                del model, transform
                try:
                    import torch

                    if torch.cuda.is_available():
                        torch.cuda.empty_cache()
                except Exception:
                    pass

            if siglip2_result and not _shutdown:
                model, processor, device, model_name, max_num_patches = siglip2_result
                scored_ids = set(
                    r[0]
                    for r in labels_conn.execute(
                        "SELECT image_id FROM vision_scores WHERE model_name = ?", (model_name,)
                    ).fetchall()
                )
                to_score = [(img_id, path) for img_id, path in all_images if img_id not in scored_ids]
                logger.info("[siglip2] Already scored: %d, to score: %d", len(scored_ids), len(to_score))
                if to_score:
                    score_with_siglip2(
                        model, processor, device, to_score, labels_conn, model_name, max_num_patches
                    )
                del model, processor
                try:
                    import torch

                    if torch.cuda.is_available():
                        torch.cuda.empty_cache()
                except Exception:
                    pass

            # Final GPU cleanup
            try:
                import torch

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
                    logger.info("[cleanup] GPU memory released")
            except Exception:
                pass
        finally:
            crawler_conn.close()
    finally:
        labels_conn.close()
    logger.info("All done.")


if __name__ == "__main__":
    main()
