"""Database connection management and initialization for the Sieve backend.

Manages connection pools for dedup.db (crawler), labels.db, danbooru_labels.db,
and the shared httpx client for DanbooruFinder API.
"""

import asyncio
import logging
import sqlite3
import threading

import aiosqlite
import httpx

import config
import state

logger = logging.getLogger(__name__)

_db_lock = asyncio.Lock()
_labels_lock = asyncio.Lock()
_danbooru_labels_lock = asyncio.Lock()
_candidates_lock = asyncio.Lock()
_artist_images_lock = asyncio.Lock()

# ---------------------------------------------------------------------------
# Main crawler DB pool (singleton, read-only)
# ---------------------------------------------------------------------------


async def get_db() -> aiosqlite.Connection:
    if state._db_pool is None:
        async with _db_lock:
            if state._db_pool is None:
                state._db_pool = await aiosqlite.connect(f"file:{config.DB_PATH}?mode=ro", uri=True)
                state._db_pool.row_factory = aiosqlite.Row
                await state._db_pool.execute("PRAGMA query_only = ON")
                await state._db_pool.execute("PRAGMA temp_store = MEMORY")
                await state._db_pool.execute("PRAGMA cache_size = -20000")
                await state._db_pool.execute("PRAGMA mmap_size = 268435456")
                await state._db_pool.execute("PRAGMA busy_timeout = 30000")
    return state._db_pool


def get_sync_db(readonly: bool = True):
    mode = "ro" if readonly else "rwc"
    conn = sqlite3.connect(f"file:{config.DB_PATH}?mode={mode}", uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=30000")
    return conn


# ---------------------------------------------------------------------------
# Labels DB
# ---------------------------------------------------------------------------


def _init_labels_db():
    """Initialize the labels database (separate from main dedup.db)."""
    conn = sqlite3.connect(str(config.LABELS_DB_PATH))
    conn.execute("""
        CREATE TABLE IF NOT EXISTS labels (
            image_id INTEGER PRIMARY KEY,
            verdict TEXT NOT NULL CHECK(verdict IN ('liked', 'disliked', 'skipped')),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS tags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            image_id INTEGER NOT NULL,
            tag TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(image_id, tag)
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tags_image ON tags(image_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_labels_verdict ON labels(verdict)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_labels_updated_at ON labels(updated_at DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_labels_verdict_updated_at ON labels(verdict, updated_at DESC)")
    # Vision scores table — multi-model with composite PK
    # Check if old single-PK table exists and migrate
    cur = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='vision_scores'")
    row = cur.fetchone()
    if row:
        ddl = row[0] or ""
        # Old format: image_id INTEGER PRIMARY KEY (no composite key)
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
    conn.execute("CREATE INDEX IF NOT EXISTS idx_vision_scores_model_score ON vision_scores(model_name, score)")
    # Pairwise comparisons for Bradley-Terry ranking (see routers/labeler.py /pair endpoints)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS pair_comparisons (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            winner_id INTEGER NOT NULL,
            loser_id INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            CHECK(winner_id != loser_id)
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_pairs_winner ON pair_comparisons(winner_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_pairs_loser ON pair_comparisons(loser_id)")
    conn.commit()
    conn.close()


def get_labels_db():
    conn = sqlite3.connect(str(config.LABELS_DB_PATH))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=30000")
    return conn


async def get_labels_db_async() -> aiosqlite.Connection:
    if state._labels_pool is None:
        async with _labels_lock:
            if state._labels_pool is None:
                # The main connection MUST be opened in URI mode: SQLite ≥3.53
                # rejects `ATTACH 'file:...?mode=ro'` on non-URI connections
                # ("unable to open database"). rwc keeps writable behavior
                # identical to the previous plain-path connect.
                labels_uri = f"file:{config.LABELS_DB_PATH}?mode=rwc"
                state._labels_pool = await aiosqlite.connect(labels_uri, uri=True)
                state._labels_pool.row_factory = aiosqlite.Row
                await state._labels_pool.execute("PRAGMA journal_mode=WAL")
                await state._labels_pool.execute("PRAGMA busy_timeout = 30000")
                await state._labels_pool.execute("PRAGMA cache_size = -20000")
                await state._labels_pool.execute("PRAGMA mmap_size = 268435456")
                # ATTACH DATABASE does not support parameterized ? placeholders.
                # The path comes from a trusted env-var config, not user input.
                db_uri = f"file:{config.DB_PATH}?mode=ro"
                await state._labels_pool.execute(
                    f"ATTACH DATABASE '{db_uri}' AS main_db",
                )
    return state._labels_pool


# ---------------------------------------------------------------------------
# Auto-tags table (in labels DB)
# ---------------------------------------------------------------------------


def _init_auto_tags_table():
    """Initialize auto_tags table in labels DB."""
    conn = sqlite3.connect(str(config.LABELS_DB_PATH))
    conn.execute("""
        CREATE TABLE IF NOT EXISTS auto_tags (
            image_id INTEGER PRIMARY KEY,
            rating_json TEXT NOT NULL,
            general_json TEXT NOT NULL,
            character_json TEXT NOT NULL,
            top_tags TEXT NOT NULL,
            model_name TEXT NOT NULL DEFAULT 'SwinV2_v3',
            general_threshold REAL NOT NULL DEFAULT 0.35,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_auto_tags_created ON auto_tags(created_at)")
    conn.commit()
    conn.close()


# ---------------------------------------------------------------------------
# Danbooru labels DB
# ---------------------------------------------------------------------------


def _init_danbooru_labels_db():
    """Initialize the danbooru labels database (separate from labels.db)."""
    conn = sqlite3.connect(str(config.DANBOORU_LABELS_DB_PATH))
    conn.execute("""
        CREATE TABLE IF NOT EXISTS labels (
            image_id INTEGER PRIMARY KEY,
            verdict TEXT NOT NULL CHECK(verdict IN ('liked', 'disliked', 'skipped')),
            ext TEXT,
            score INTEGER,
            rating TEXT,
            tags TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS tags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            image_id INTEGER NOT NULL,
            tag TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(image_id, tag)
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_danbooru_tags_image ON tags(image_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_danbooru_tags_tag ON tags(tag)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_danbooru_labels_verdict ON labels(verdict)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_danbooru_labels_updated_at ON labels(updated_at DESC)")
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_danbooru_labels_verdict_updated_at ON labels(verdict, updated_at DESC)"
    )
    conn.commit()
    conn.close()


async def get_danbooru_labels_db() -> aiosqlite.Connection:
    if state._danbooru_labels_pool is None:
        async with _danbooru_labels_lock:
            if state._danbooru_labels_pool is None:
                state._danbooru_labels_pool = await aiosqlite.connect(str(config.DANBOORU_LABELS_DB_PATH))
                state._danbooru_labels_pool.row_factory = aiosqlite.Row
                await state._danbooru_labels_pool.execute("PRAGMA journal_mode=WAL")
                await state._danbooru_labels_pool.execute("PRAGMA busy_timeout = 30000")
                await state._danbooru_labels_pool.execute("PRAGMA cache_size = -20000")
                await state._danbooru_labels_pool.execute("PRAGMA mmap_size = 268435456")
    return state._danbooru_labels_pool


# ---------------------------------------------------------------------------
# Candidates DB (AI pre-screening queue, populated by prefetch_candidates.py)
# ---------------------------------------------------------------------------


async def get_candidates_db() -> aiosqlite.Connection:
    """Lazy aiosqlite pool for candidates.db.

    The candidates DB only exists after prefetch has run at least once. To
    avoid silently masking data loss as an empty result set, this raises
    ``FileNotFoundError`` when the file does not exist instead of letting
    aiosqlite create an empty database on connect.
    """
    if state._candidates_pool is None:
        async with _candidates_lock:
            if state._candidates_pool is None:
                if not config.CANDIDATES_DB_PATH.exists():
                    raise FileNotFoundError(
                        f"candidates.db not found at {config.CANDIDATES_DB_PATH} (run prefetch first)"
                    )
                state._candidates_pool = await aiosqlite.connect(str(config.CANDIDATES_DB_PATH))
                state._candidates_pool.row_factory = aiosqlite.Row
                await state._candidates_pool.execute("PRAGMA journal_mode=WAL")
                await state._candidates_pool.execute("PRAGMA busy_timeout = 30000")
                await state._candidates_pool.execute("PRAGMA cache_size = -20000")
                await state._candidates_pool.execute("PRAGMA mmap_size = 268435456")
    return state._candidates_pool


# ---------------------------------------------------------------------------
# Artist images DB (independent pool for agent-fetched per-artist images)
# ---------------------------------------------------------------------------


def _init_artist_images_db():
    """Initialize the artist images database (fully independent pool).

    Tables:
      artists    — watch list the agent crawls (seeded from liked stats)
      images     — ingested image records (sha256 + source+source_id dedup)
      labels     — per-image liked/disliked/skipped verdicts
      vision_scores — per-model scores (same shape as main labels.db)
    """
    conn = sqlite3.connect(str(config.ARTIST_IMAGES_DB_PATH))
    conn.execute("""
        CREATE TABLE IF NOT EXISTS artists (
            name TEXT PRIMARY KEY,
            liked_count INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 1,
            note TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS images (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sha256 TEXT NOT NULL UNIQUE,
            phash TEXT NOT NULL DEFAULT '',
            artist TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT '',
            source_id TEXT NOT NULL DEFAULT '',
            file_path TEXT NOT NULL,
            ext TEXT NOT NULL DEFAULT '',
            width INTEGER NOT NULL DEFAULT 0,
            height INTEGER NOT NULL DEFAULT 0,
            file_size INTEGER NOT NULL DEFAULT 0,
            rating TEXT NOT NULL DEFAULT '',
            score INTEGER,
            tags TEXT NOT NULL DEFAULT '',
            post_created_at TEXT NOT NULL DEFAULT '',
            url TEXT NOT NULL DEFAULT '',
            ingested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(source, source_id)
        )
    """)
    # Migration: add phash column to pre-phash schemas
    cols = {r[1] for r in conn.execute("PRAGMA table_info(images)")}
    if "phash" not in cols:
        conn.execute("ALTER TABLE images ADD COLUMN phash TEXT NOT NULL DEFAULT ''")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS labels (
            image_id INTEGER PRIMARY KEY,
            verdict TEXT NOT NULL CHECK(verdict IN ('liked', 'disliked', 'skipped')),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS vision_scores (
            image_id INTEGER NOT NULL,
            model_name TEXT NOT NULL,
            score REAL NOT NULL,
            scored_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (image_id, model_name)
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_artist_images_artist ON images(artist)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_artist_images_ingested ON images(ingested_at DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_artist_images_post_created ON images(post_created_at DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_artist_labels_verdict ON labels(verdict)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_artist_labels_updated ON labels(updated_at DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_artist_vs_model_score ON vision_scores(model_name, score DESC)")
    conn.commit()
    conn.close()


async def get_artist_images_db() -> aiosqlite.Connection:
    if state._artist_images_pool is None:
        async with _artist_images_lock:
            if state._artist_images_pool is None:
                # URI-mode main connection so future ATTACH 'file:...?mode=ro'
                # keeps working on SQLite ≥3.53 (same pitfall as labels.db).
                uri = f"file:{config.ARTIST_IMAGES_DB_PATH}?mode=rwc"
                state._artist_images_pool = await aiosqlite.connect(uri, uri=True)
                state._artist_images_pool.row_factory = aiosqlite.Row
                await state._artist_images_pool.execute("PRAGMA journal_mode=WAL")
                await state._artist_images_pool.execute("PRAGMA busy_timeout = 30000")
                await state._artist_images_pool.execute("PRAGMA cache_size = -20000")
                await state._artist_images_pool.execute("PRAGMA mmap_size = 268435456")
    return state._artist_images_pool


# ---------------------------------------------------------------------------
# Shared httpx client for DanbooruFinder proxy
# ---------------------------------------------------------------------------

_danbooru_client_lock = threading.Lock()


def get_danbooru_client() -> httpx.AsyncClient:
    if state._danbooru_client is None:
        with _danbooru_client_lock:
            if state._danbooru_client is None:
                state._danbooru_client = httpx.AsyncClient(
                    base_url=config.DANBOORU_API,
                    timeout=30.0,
                    limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
                )
    return state._danbooru_client
