"""Centralized mutable state and constants for the Sieve backend.

All mutable globals live here so that every module can access them
via attribute lookup (``state.xxx``).  Never bind these with
``from state import _active_model`` — that creates a snapshot.
"""

import concurrent.futures
import threading
from collections import OrderedDict
from pathlib import Path

from config import ANIMATIONS_DIR as _ANIMATIONS_DIR
from config import CRAWLER_DIR, PROJECT_ROOT
from config import UGOIRA_CACHE_MAX_BYTES as _UGOIRA_CACHE_MAX_BYTES
from subprocess_manager import ManagedSubprocess

# ---------------------------------------------------------------------------
# ML model state (loaded in lifespan)
# ---------------------------------------------------------------------------

_preference_model: dict | None = None
_cnn_model: dict | None = None  # backward compat alias

# Multi-model support (lazy loading: metadata at startup, weights on demand)
_models: dict[str, dict] = {}
_active_model: str | None = None
_active_model_lock = threading.Lock()
_loaded_model_key: str | None = None

# Outcome of the one-shot XGBoost hot reload after a successful retrain run
# (written/read by routers/ml_ops.py via attribute access).
_retrain_reload_error: str | None = None

# ---------------------------------------------------------------------------
# Media type constants
# ---------------------------------------------------------------------------

VIDEO_EXTS = {".mp4", ".webm", ".mkv", ".avi", ".mov"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".avif"}


def video_filter_sql(column: str = "file_path") -> tuple[str, list]:
    """Return (sql_condition, params) for filtering video/image media type.

    Usage:
        sql, params = video_filter_sql()  # returns exclusion condition for images
    """
    conditions = []
    params: list = []
    for ext in sorted(VIDEO_EXTS):
        conditions.append(f"{column} NOT LIKE ?")
        params.append(f"%{ext}")
    return " AND ".join(conditions), params


def video_include_sql(column: str = "file_path") -> tuple[str, list]:
    """Return (sql_condition, params) that matches video files."""
    conditions = []
    params: list = []
    for ext in sorted(VIDEO_EXTS):
        conditions.append(f"{column} LIKE ?")
        params.append(f"%{ext}")
    return " OR ".join(conditions), params


# ---------------------------------------------------------------------------
# Path constants
# ---------------------------------------------------------------------------

FRONTEND_DIST = Path(__file__).parent.parent / "frontend" / "dist"
THUMBS_DIR = CRAWLER_DIR / ".thumbs"
THUMB_WIDTH = 400
ANIMATIONS_DIR = _ANIMATIONS_DIR
UGOIRA_CACHE_MAX_BYTES = _UGOIRA_CACHE_MAX_BYTES

# Resolve symlink targets so security checks work with NFS mounts
_ALLOWED_ROOTS = {CRAWLER_DIR.resolve()}
_downloads_link = CRAWLER_DIR / "downloads"
if _downloads_link.is_symlink():
    _ALLOWED_ROOTS.add(_downloads_link.resolve().parent)

# ---------------------------------------------------------------------------
# Inference device
# ---------------------------------------------------------------------------

_inference_device: str = "cpu"
_cuda_available_cached: bool | None = None

# ---------------------------------------------------------------------------
# Script & log path constants
# ---------------------------------------------------------------------------

PREFETCH_SCRIPT = PROJECT_ROOT / "classifier" / "prefetch_candidates.py"
PREFETCH_LOG_PATH = Path(__file__).parent / "prefetch.log"
GPU_CONFIG_PATH = Path(__file__).parent / "gpu_config.json"

RETRAIN_SCRIPT = PROJECT_ROOT / "classifier" / "retrain.sh"
RETRAIN_LOG_PATH = Path(__file__).parent / "retrain.log"

PACK_SCRIPT = PROJECT_ROOT / "classifier" / "pack_pipeline.sh"
PACK_LOG_PATH = Path(__file__).parent / "pack.log"

VSCORE_SCRIPT = Path(__file__).parent / "score_crawler.py"
VSCORE_LOG_PATH = Path(__file__).parent / "vision_score.log"
VSCORE_ARTIST_LOG_PATH = Path(__file__).parent / "vision_score_artist.log"

TAG_TRAIN_SCRIPT = PROJECT_ROOT / "classifier" / "tag_liked_t2i.py"
TAG_TRAIN_LOG_PATH = Path(__file__).parent / "tag_train.log"

RESCORE_LOG_PATH = Path(__file__).parent / "rescore.log"

# ---------------------------------------------------------------------------
# Subprocess managers  (prefetch / rescore / retrain / pack / vscore / tag-train)
# ---------------------------------------------------------------------------
# All long-running ML subprocesses are tracked through ``ManagedSubprocess``
# instances keyed by short name. ``routers/ml_ops.py`` looks them up here, and
# ``main.py``'s lifespan walks this dict on shutdown.

_subprocesses: dict[str, ManagedSubprocess] = {
    "prefetch": ManagedSubprocess(
        name="prefetch",
        log_path=PREFETCH_LOG_PATH,
        pgrep_pattern="prefetch_candidates.py",
    ),
    "rescore": ManagedSubprocess(
        name="rescore",
        log_path=RESCORE_LOG_PATH,
        pgrep_pattern="prefetch_candidates.py.*--rescore",
    ),
    "retrain": ManagedSubprocess(
        name="retrain",
        log_path=RETRAIN_LOG_PATH,
        pgrep_pattern="retrain.sh",
    ),
    "pack": ManagedSubprocess(
        name="pack",
        log_path=PACK_LOG_PATH,
        pgrep_pattern="pack_pipeline.sh",
    ),
    "vscore": ManagedSubprocess(
        name="vscore",
        log_path=VSCORE_LOG_PATH,
        pgrep_pattern="score_crawler.py",
    ),
    "vscore_artist": ManagedSubprocess(
        name="vscore_artist",
        log_path=VSCORE_ARTIST_LOG_PATH,
        pgrep_pattern="score_crawler.py.*--pool artist",
    ),
    "tag_train": ManagedSubprocess(
        name="tag_train",
        log_path=TAG_TRAIN_LOG_PATH,
        pgrep_pattern="tag_liked_t2i.py",
    ),
}

# ---------------------------------------------------------------------------
# Dedicated thread pool executors (isolate I/O, image, and DB work)
# ---------------------------------------------------------------------------

_image_executor = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="img")
_io_executor = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="io")
_db_executor = concurrent.futures.ThreadPoolExecutor(max_workers=2, thread_name_prefix="db")
_animation_executor = concurrent.futures.ThreadPoolExecutor(max_workers=2, thread_name_prefix="anim")

# ---------------------------------------------------------------------------
# DB connection pools (managed by database.py)
# ---------------------------------------------------------------------------

_db_pool = None  # aiosqlite.Connection for dedup.db (read-only)
_labels_pool = None  # aiosqlite.Connection for labels.db
_danbooru_labels_pool = None  # aiosqlite.Connection for danbooru_labels.db
_candidates_pool = None  # aiosqlite.Connection for candidates.db (lazy; raises if file missing)
_artist_images_pool = None  # aiosqlite.Connection for artist_images.db

# ---------------------------------------------------------------------------
# Danbooru HTTP client (managed by database.py)
# ---------------------------------------------------------------------------

_danbooru_client = None  # httpx.AsyncClient, set by database.get_danbooru_client()

# ---------------------------------------------------------------------------
# ComfyUI integration state (managed by routers/comfyui.py)
# ---------------------------------------------------------------------------

_comfyui_jobs: OrderedDict = OrderedDict()
_comfyui_config_lock = threading.Lock()
_comfyui_jobs_lock = threading.Lock()

# ---------------------------------------------------------------------------
# Background task tracking (prevent GC from dropping fire-and-forget tasks)
# ---------------------------------------------------------------------------

_background_tasks: set = set()


def _add_background_task(task):
    """Track a fire-and-forget asyncio task, auto-removing on completion."""
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)


def _remove_background_task(task):
    """Explicitly remove a tracked background task."""
    _background_tasks.discard(task)


# ---------------------------------------------------------------------------
# Novel meta cache
# ---------------------------------------------------------------------------

_novel_meta_cache: OrderedDict = OrderedDict()
_NOVEL_CACHE_TTL = 300
_NOVEL_CACHE_MAX = 2000

# ---------------------------------------------------------------------------
# Artist-pool perceptual-hash dedup caches (managed by routers/artist.py)
# ---------------------------------------------------------------------------

_phash_matrix = None  # np.uint8 (N, 256) main-pool packed bits
_phash_loaded_at = 0.0
_phash_lock = threading.Lock()
_pool_phash_matrix = None  # np.uint8 (N, 256) artist-pool packed bits
_pool_phash_lock = threading.Lock()

# ---------------------------------------------------------------------------
# Helper functions that only read global state
# ---------------------------------------------------------------------------


def _active_model_db_name() -> str:
    """Get the model_name string stored in DB for the active model."""
    if _active_model and _active_model in _models:
        return _models[_active_model]["model_name"]
    return ""


def _model_db_name(key: str) -> str:
    """Get the model_name string stored in DB for a given model key."""
    if key in _models:
        return _models[key]["model_name"]
    return key


def _safe_under_crawler(path: Path) -> bool:
    """Check path resolves under CRAWLER_DIR or its symlink targets (prevent traversal)."""
    resolved = path.resolve()
    return any(resolved.is_relative_to(root) for root in _ALLOWED_ROOTS)


def _resolve_under_crawler(relative_file_path: str) -> Path | None:
    """Resolve ``relative_file_path`` to an existing file under CRAWLER_DIR.

    Tries the raw value first, then URL-quoted (for paths the router already
    decoded). Returns ``None`` if neither candidate exists or both fail the
    safety check. Callers should 404 on ``None``.
    """
    from urllib.parse import quote

    for candidate in (relative_file_path, quote(relative_file_path, safe="/")):
        full = CRAWLER_DIR / candidate
        if _safe_under_crawler(full) and full.exists():
            return full
    return None
