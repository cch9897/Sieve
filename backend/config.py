import os
from pathlib import Path

# Load .env file if python-dotenv is available
try:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).parent.parent / ".env")
except ImportError:
    pass

PROJECT_ROOT = Path(__file__).parent.parent

# Data sources
_raw_crawler_dir = os.environ.get("CRAWLER_DIR", "")
if not _raw_crawler_dir:
    raise ValueError("CRAWLER_DIR environment variable must be set to the booru-crawler data directory")
CRAWLER_DIR = Path(_raw_crawler_dir)
if not CRAWLER_DIR.is_absolute():
    CRAWLER_DIR = PROJECT_ROOT / CRAWLER_DIR
DB_PATH = CRAWLER_DIR / "dedup.db"
DOWNLOADS_DIR = CRAWLER_DIR / "downloads"

# Server
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8780"))

# Labels DB (always in backend/)
LABELS_DB_PATH = Path(__file__).parent / "labels.db"

# DanbooruFinder
DANBOORU_API = os.environ.get("DANBOORU_API", "http://localhost:5001")
DANBOORU_LABELS_DB_PATH = Path(__file__).parent / "danbooru_labels.db"
DANBOORU_LIKES_DIR = Path(os.environ.get("DANBOORU_LIKES_DIR", PROJECT_ROOT / "data" / "danbooru_liked"))

# Preference classifier models
_model_path = os.environ.get("PREFERENCE_MODEL_PATH", "classifier/model.joblib")
PREFERENCE_MODEL_PATH = Path(_model_path) if Path(_model_path).is_absolute() else PROJECT_ROOT / _model_path

_cnn_path = os.environ.get("CNN_MODEL_PATH", "classifier/model_aesthetic.pt")
CNN_MODEL_PATH = Path(_cnn_path) if Path(_cnn_path).is_absolute() else PROJECT_ROOT / _cnn_path

_siglip2_path = os.environ.get("SIGLIP2_MODEL_PATH", "classifier/model_siglip2_naflex.pt")
SIGLIP2_MODEL_PATH = Path(_siglip2_path) if Path(_siglip2_path).is_absolute() else PROJECT_ROOT / _siglip2_path

# Optional explicit active vision model key (stem of classifier/*.pt, e.g. model_joint_v5).
# When unset or not found, startup falls back to highest cv_auc.
ACTIVE_VISION_MODEL = os.environ.get("ACTIVE_VISION_MODEL", "").strip()

# Candidates DB
_candidates = os.environ.get("CANDIDATES_DB", "backend/candidates.db")
CANDIDATES_DB_PATH = Path(_candidates) if Path(_candidates).is_absolute() else PROJECT_ROOT / _candidates

# Animation cache (transcoded ugoira → animated WebP)
_animations_raw = os.environ.get("ANIMATIONS_DIR", "").strip()
ANIMATIONS_DIR = Path(_animations_raw) if _animations_raw else CRAWLER_DIR / ".animations"
UGOIRA_CACHE_MAX_BYTES = int(os.environ.get("UGOIRA_CACHE_MAX_BYTES", "").strip() or str(2 * 1024**3))

# ---------------------------------------------------------------------------
# Artist-targeted crawl pool (independent from the main crawler pool)
# ---------------------------------------------------------------------------
# Images fetched by the external per-artist agent are ingested over
# POST /api/artist/ingest and live in their own DB + storage dir so main-pool
# stats/models are never polluted.
ARTIST_IMAGES_DB_PATH = Path(os.environ.get("ARTIST_IMAGES_DB", PROJECT_ROOT / "backend" / "artist_images.db"))
_artist_storage_raw = os.environ.get("ARTIST_STORAGE_DIR", "").strip()
ARTIST_STORAGE_DIR = Path(_artist_storage_raw) if _artist_storage_raw else PROJECT_ROOT / "data" / "artist_images"
# Bearer token the ingest agent must present. Empty = ingest endpoint disabled.
ARTIST_INGEST_TOKEN = os.environ.get("ARTIST_INGEST_TOKEN", "").strip()

# ---------------------------------------------------------------------------
# MOSS-Image dataset index (read-only inspector)
# ---------------------------------------------------------------------------
_moss_db_raw = os.environ.get("MOSS_DATASET_DB", "").strip()
MOSS_DATASET_DB_PATH = (
    Path(_moss_db_raw)
    if _moss_db_raw
    else PROJECT_ROOT / "classifier" / "moss_dataset" / "dataset_index.sqlite"
)
_moss_cand_raw = os.environ.get("MOSS_CANDIDATES_DIR", "").strip()
MOSS_CANDIDATES_DIR = (
    Path(_moss_cand_raw)
    if _moss_cand_raw
    else PROJECT_ROOT / "data" / "moss_candidates_pool"
)
_moss_thumbs_raw = os.environ.get("MOSS_THUMBS_DIR", "").strip()
MOSS_THUMBS_DIR = (
    Path(_moss_thumbs_raw)
    if _moss_thumbs_raw
    else PROJECT_ROOT / "classifier" / "moss_dataset" / ".thumbs"
)

# ---------------------------------------------------------------------------
# ComfyUI integration (local + LAN endpoints, persisted config & custom workflows)
# ---------------------------------------------------------------------------
COMFYUI_URL = os.environ.get("COMFYUI_URL", "http://127.0.0.1:8188").strip().rstrip("/")
_comfyui_cfg_raw = os.environ.get("COMFYUI_CONFIG_PATH", "").strip()
COMFYUI_CONFIG_PATH = (
    Path(_comfyui_cfg_raw) if _comfyui_cfg_raw else Path(__file__).parent / "comfyui_config.json"
)
