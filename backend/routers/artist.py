"""Artist-targeted crawl pool: ingest API + gallery + labeler + candidates + export.

Fully independent from the main crawler pool (own DB ``artist_images.db``, own
storage dir). The external per-artist agent pushes images over
``POST /api/artist/ingest`` with a Bearer token; everything else is read/label
UI-facing like the main pool + danbooru pool.
"""

import asyncio
import hashlib
import logging
import os
import re
import secrets
import tempfile
import time
from io import BytesIO
from pathlib import Path
from typing import Optional

import aiosqlite
from fastapi import APIRouter, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

import state
from config import ARTIST_IMAGES_DB_PATH, ARTIST_INGEST_TOKEN, ARTIST_STORAGE_DIR
from database import get_artist_images_db
from services.export_service import build_export_zip

logger = logging.getLogger(__name__)

router = APIRouter()

MAX_INGEST_BYTES = 64 * 1024 * 1024  # 64MB per image
_ALLOWED_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".bmp", ".mp4", ".webm"}
_SAFE_NAME_RE = re.compile(r"^[A-Za-z0-9_()\-\.]{1,128}$")

_thumbs_lock = asyncio.Lock()

# ---------------------------------------------------------------------------
# Cross-pool perceptual-hash dedup (main crawler dedup.db, phash 16x16,
# hamming threshold 5 — same settings as the crawler's own dedup)
# ---------------------------------------------------------------------------

_PHASH_THRESHOLD = 5
_PHASH_RELOAD_SEC = 300  # main pool grows daily; refresh cache lazily

# A valid main/pool phash is exactly 64 hex chars (16x16 bits packed). Dirty
# rows (truncated, 'skipped', non-hex) are filtered instead of crashing the
# whole dedup cache load.
_PHASH_HEX_RE = re.compile(r"^[0-9a-fA-F]{64}$")

# Cache matrices + locks live in state.py (attribute access, reset by tests).


def _load_main_phashes():
    """Load main-pool phashes as a packed uint8 matrix (N, 256)."""
    import sqlite3 as _sqlite3

    import numpy as np

    from config import DB_PATH

    if not DB_PATH.exists():
        state._phash_matrix = None
        return
    conn = _sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True)
    try:
        rows = [r[0] for r in conn.execute(
            "SELECT phash FROM images WHERE phash IS NOT NULL AND phash NOT IN ('', 'skipped', 'dry_run')"
        )]
    finally:
        conn.close()
    rows = [h for h in rows if isinstance(h, str) and _PHASH_HEX_RE.fullmatch(h)]
    if not rows:
        state._phash_matrix = None
        return
    packed = np.frombuffer(b"".join(bytes.fromhex(h) for h in rows), dtype=np.uint8)
    state._phash_matrix = np.unpackbits(packed).reshape(len(rows), 256)
    state._phash_loaded_at = time.time()
    logger.info("[artist] main-pool phash cache loaded: %d hashes", len(rows))


def _phash_cross_check_bits(bits) -> Optional[int]:
    """Hamming distance from a bit row to the closest main-pool image.

    None means "couldn't decide" (no cache) — treat as not-a-duplicate.
    """
    import numpy as np

    with state._phash_lock:
        stale = (time.time() - state._phash_loaded_at) > _PHASH_RELOAD_SEC
        if state._phash_matrix is None or stale:
            try:
                _load_main_phashes()
            except Exception as e:
                logger.warning("[artist] phash cache load failed: %s", e)
                return None
        mat = state._phash_matrix

    if mat is None or len(mat) == 0:
        return None
    dists = np.count_nonzero(mat != bits, axis=1)
    return int(dists.min())


# In-pool phash dedup (same algorithm; matrix kept in memory and appended
# incrementally on every successful insert so it never needs a full rescan).
# Matrix + lock live in state.py.


def _pool_phash_load() -> None:
    """(Re)build the in-pool phash matrix from artist_images.db."""
    import sqlite3 as _sqlite3

    import numpy as np

    conn = _sqlite3.connect(str(ARTIST_IMAGES_DB_PATH))
    try:
        rows = [r[0] for r in conn.execute("SELECT phash FROM images WHERE phash != ''")]
    finally:
        conn.close()
    rows = [h for h in rows if isinstance(h, str) and _PHASH_HEX_RE.fullmatch(h)]
    if not rows:
        state._pool_phash_matrix = None
        return
    packed = np.frombuffer(b"".join(bytes.fromhex(h) for h in rows), dtype=np.uint8)
    state._pool_phash_matrix = np.unpackbits(packed).reshape(len(rows), 256)


def _pool_phash_check_and_append(bits_row) -> Optional[int]:
    """Return hamming distance to closest in-pool image; append if not dup.

    Caller holds responsibility for the INSERT actually committing — the
    append is optimistic (a failed insert would leave one extra row in the
    cache, which only causes a false-positive dup on a later identical
    image; acceptable trade for simplicity).
    """
    import numpy as np

    with state._pool_phash_lock:
        if state._pool_phash_matrix is None:
            try:
                _pool_phash_load()
            except Exception as e:
                logger.warning("[artist] pool phash cache load failed: %s", e)
        mat = state._pool_phash_matrix
        if mat is None or len(mat) == 0:
            state._pool_phash_matrix = bits_row.reshape(1, 256)
            return None
        dists = np.count_nonzero(mat != bits_row, axis=1)
        d = int(dists.min())
        if d > _PHASH_THRESHOLD:
            state._pool_phash_matrix = np.vstack([mat, bits_row.reshape(1, 256)])
        return d


def _phash_bits_of(image_bytes: bytes):
    """Return (hex_str, np.uint8 (256,) bits) for an image, or (None, None).

    bits uses the SAME encoding as the main-pool matrix: h.hash flattened to
    256 0/1 values (imagehash hex = packbits of that array, big-endian).
    """
    import numpy as np
    from imagehash import phash
    from PIL import Image

    try:
        h = phash(Image.open(BytesIO(image_bytes)), hash_size=16)
    except Exception:
        return None, None
    bits = h.hash.reshape(-1).astype(np.uint8)
    return str(h), bits


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _check_ingest_auth(request: Request) -> None:
    if not ARTIST_INGEST_TOKEN:
        raise HTTPException(status_code=503, detail="ingest disabled: ARTIST_INGEST_TOKEN not configured")
    auth = request.headers.get("authorization", "")
    token = auth[7:] if auth.lower().startswith("bearer ") else ""
    if not token or not secrets.compare_digest(token, ARTIST_INGEST_TOKEN):
        raise HTTPException(status_code=401, detail="invalid ingest token")


def _safe_artist_dir(name: str) -> str:
    """Filesystem-safe artist dir name; falls back to 'misc'."""
    name = (name or "").strip()
    if not name or name in (".", "..") or not _SAFE_NAME_RE.fullmatch(name):
        return "misc"
    return name


def _resolve_db_name(model_param: Optional[str]) -> str:
    """Map a model selector value to the vision_scores.model_name string.

    Accepts either a registry key (e.g. ``model_mlp_dual_v4``) or an already-
    resolved db_name (``mlp_dual_v4``); empty falls back to the active model.
    """
    if model_param:
        if model_param in state._models:
            return state._models[model_param].get("model_name", model_param)
        return model_param
    return state._active_model_db_name() if state._active_model else ""


def _resolve_under_storage(rel: str) -> Path:
    p = (ARTIST_STORAGE_DIR / rel).resolve()
    if not p.is_relative_to(ARTIST_STORAGE_DIR.resolve()):
        raise HTTPException(status_code=403, detail="forbidden path")
    return p


def _thumb_path_for(rel: str) -> Path:
    return ARTIST_STORAGE_DIR / ".thumbs" / (rel + ".webp")


async def _make_thumb(src: Path, dest: Path, width: int = 600) -> bool:
    """Generate a webp thumbnail (PIL, runs in thread, atomic publish)."""
    def _work() -> bool:
        tmp_name: str | None = None
        try:
            from PIL import Image

            with Image.open(src) as im:
                im.thumbnail((width, width * 4))
                dest.parent.mkdir(parents=True, exist_ok=True)
                # Write to a unique sibling tmp file, then os.replace so
                # concurrent readers never observe a half-written WebP.
                fd, tmp_name = tempfile.mkstemp(dir=str(dest.parent), suffix=".tmp")
                os.close(fd)
                im.convert("RGB").save(tmp_name, "WEBP", quality=82)
                os.replace(tmp_name, dest)
                tmp_name = None
            return True
        except Exception as e:
            logger.warning("[artist] thumb failed for %s: %s", src, e)
            if tmp_name is not None:
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass
            return False

    return await asyncio.to_thread(_work)


async def _row_to_dict(r: aiosqlite.Row, ldb_attached: bool = True) -> dict:
    d = dict(r)
    iid = d["id"]
    ext = d.get("ext") or Path(d.get("file_path", "")).suffix.lstrip(".")
    is_video = ext.lower() in ("mp4", "webm")
    d["is_video"] = is_video
    d["thumb_url"] = f"/api/artist/thumb/{iid}"
    d["file_url"] = f"/api/artist/file/{iid}"
    return d


# ---------------------------------------------------------------------------
# Ingest (agent-facing, Bearer auth)
# ---------------------------------------------------------------------------


@router.post("/api/artist/ingest")
async def artist_ingest(request: Request, file: UploadFile):
    """Ingest one image from the crawl agent.

    multipart form fields: file (binary), artist, source, source_id, rating,
    score, tags, post_created_at, url. Dedup: sha256(content) OR
    (source, source_id) unique.
    """
    _check_ingest_auth(request)

    form = await request.form()
    artist = str(form.get("artist") or "").strip()
    source = str(form.get("source") or "").strip()
    source_id = str(form.get("source_id") or "").strip()
    rating = str(form.get("rating") or "").strip()[:8]
    score_raw = str(form.get("score") or "").strip()
    tags = str(form.get("tags") or "").strip()
    post_created_at = str(form.get("post_created_at") or "").strip()[:40]
    url = str(form.get("url") or "").strip()

    # Stream-read with a running cap: never buffer an unbounded body before
    # checking the limit (the global body-size middleware exempts this route).
    chunks: list[bytes] = []
    total_bytes = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total_bytes += len(chunk)
        if total_bytes > MAX_INGEST_BYTES:
            raise HTTPException(status_code=413, detail="file too large")
        chunks.append(chunk)
    data = b"".join(chunks)
    if not data:
        raise HTTPException(status_code=400, detail="empty file")

    sha = hashlib.sha256(data).hexdigest()

    # ext: from filename suffix, validated
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in _ALLOWED_EXTS:
        # sniff minimal magic for jpg/png/webp/gif/mp4
        if data[:3] == b"\xff\xd8\xff":
            suffix = ".jpg"
        elif data[:8] == b"\x89PNG\r\n\x1a\n":
            suffix = ".png"
        elif data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            suffix = ".webp"
        elif data[:6] in (b"GIF87a", b"GIF89a"):
            suffix = ".gif"
        elif data[4:8] == b"ftyp":
            suffix = ".mp4"
        else:
            raise HTTPException(status_code=400, detail=f"unsupported file type: {suffix or 'unknown'}")
    ext = suffix.lstrip(".")

    db = await get_artist_images_db()

    # Dedup checks
    async with db.execute("SELECT id FROM images WHERE sha256 = ?", (sha,)) as cur:
        row = await cur.fetchone()
        if row:
            return {"ok": True, "status": "duplicate", "id": row[0], "reason": "sha256"}
    if source and source_id:
        async with db.execute(
            "SELECT id FROM images WHERE source = ? AND source_id = ?", (source, source_id)
        ) as cur:
            row = await cur.fetchone()
            if row:
                return {"ok": True, "status": "duplicate", "id": row[0], "reason": "source_id"}

    # Perceptual-hash dedup (images only): main pool first (read-only check),
    # then in-pool (check+append). ?phash=0 disables both (agent escape hatch).
    allow_phash = str(request.query_params.get("phash", "1")) != "0"
    phash_hex = ""
    if allow_phash and ext not in ("mp4", "webm"):
        phash_hex, bits = await asyncio.to_thread(_phash_bits_of, data)
        if bits is not None:
            main_d = await asyncio.to_thread(_phash_cross_check_bits, bits)
            if main_d is not None and main_d <= _PHASH_THRESHOLD:
                return {"ok": True, "status": "duplicate", "reason": "phash_main", "hamming": main_d}
            pool_d = await asyncio.to_thread(_pool_phash_check_and_append, bits)
            if pool_d is not None and pool_d <= _PHASH_THRESHOLD:
                return {"ok": True, "status": "duplicate", "reason": "phash_pool", "hamming": pool_d}
        else:
            phash_hex = ""

    # Store file: <storage>/<artist>/<sha256[:2]>/<sha256>.<ext>
    artist_dir = _safe_artist_dir(artist)
    rel = f"{artist_dir}/{sha[:2]}/{sha}.{ext}"
    dest = await asyncio.to_thread(_resolve_under_storage, rel)

    def _write():
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)

    await asyncio.to_thread(_write)

    # Image dimensions (best effort, images only)
    width = height = 0
    if ext not in ("mp4", "webm"):
        def _dims():
            nonlocal width, height
            try:
                from PIL import Image

                with Image.open(dest) as im:
                    width, height = im.size
            except Exception:
                pass

        await asyncio.to_thread(_dims)

    try:
        score_val = int(score_raw) if score_raw else None
    except ValueError:
        score_val = None

    try:
        async with db.execute(
            """INSERT INTO images
               (sha256, phash, artist, source, source_id, file_path, ext, width, height,
                file_size, rating, score, tags, post_created_at, url)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (sha, phash_hex, artist, source, source_id, rel, ext, width, height, len(data),
             rating, score_val, tags, post_created_at, url),
        ) as cur:
            image_id = cur.lastrowid
        await db.commit()
    except aiosqlite.IntegrityError:
        # A concurrent ingest of the same image won the UNIQUE race. Look up
        # the winner and report duplicate. Do NOT delete the destination file:
        # the same sha256 maps to the same path, so it now belongs to the
        # request that committed first.
        async with db.execute("SELECT id FROM images WHERE sha256 = ?", (sha,)) as cur:
            row = await cur.fetchone()
        if row:
            return {"ok": True, "status": "duplicate", "id": row[0], "reason": "sha256"}
        if source and source_id:
            async with db.execute(
                "SELECT id FROM images WHERE source = ? AND source_id = ?", (source, source_id)
            ) as cur:
                row = await cur.fetchone()
            if row:
                return {"ok": True, "status": "duplicate", "id": row[0], "reason": "source_id"}
        raise

    # Auto-register artist in the watch list if new
    if artist:
        await db.execute(
            "INSERT OR IGNORE INTO artists (name, note) VALUES (?, 'auto-registered by ingest')",
            (artist,),
        )
        await db.commit()

    return {"ok": True, "status": "inserted", "id": image_id}


# ---------------------------------------------------------------------------
# Artists watch-list management
# ---------------------------------------------------------------------------


class ArtistUpsert(BaseModel):
    name: str
    liked_count: int = 0
    enabled: bool = True
    note: str = ""


class ArtistPatch(BaseModel):
    liked_count: Optional[int] = None
    enabled: Optional[bool] = None
    note: Optional[str] = None


class ArtistImport(BaseModel):
    csv_text: str  # lines: name[,liked_count]


@router.get("/api/artist/artists")
async def list_artists():
    """Watch list + per-artist pool stats."""
    db = await get_artist_images_db()
    out = []
    async with db.execute(
        """SELECT a.name, a.liked_count, a.enabled, a.note, a.created_at,
                  (SELECT COUNT(*) FROM images i WHERE i.artist = a.name) AS pooled,
                  (SELECT COUNT(*) FROM images i JOIN labels l ON l.image_id = i.id
                     WHERE i.artist = a.name AND l.verdict = 'liked') AS pool_liked,
                  (SELECT MAX(i.ingested_at) FROM images i WHERE i.artist = a.name) AS last_ingested,
                  (SELECT i.id FROM images i WHERE i.artist = a.name
                     ORDER BY i.ingested_at DESC LIMIT 1) AS cover_id
           FROM artists a ORDER BY a.liked_count DESC, a.name"""
    ) as cur:
        async for r in cur:
            d = dict(r)
            d["cover_thumb_url"] = f"/api/artist/thumb/{d['cover_id']}" if d["cover_id"] else None
            d.pop("cover_id", None)
            out.append(d)
    return {"artists": out, "total": len(out)}


@router.post("/api/artist/artists")
async def add_artist(req: ArtistUpsert):
    name = req.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="name required")
    db = await get_artist_images_db()
    await db.execute(
        """INSERT INTO artists (name, liked_count, enabled, note) VALUES (?,?,?,?)
           ON CONFLICT(name) DO UPDATE SET
             liked_count = excluded.liked_count,
             enabled = excluded.enabled,
             note = excluded.note,
             updated_at = CURRENT_TIMESTAMP""",
        (name, req.liked_count, int(req.enabled), req.note),
    )
    await db.commit()
    return {"ok": True}


@router.patch("/api/artist/artists/{name}")
async def patch_artist(name: str, req: ArtistPatch):
    db = await get_artist_images_db()
    sets, params = [], []
    if req.liked_count is not None:
        sets.append("liked_count = ?")
        params.append(req.liked_count)
    if req.enabled is not None:
        sets.append("enabled = ?")
        params.append(int(req.enabled))
    if req.note is not None:
        sets.append("note = ?")
        params.append(req.note)
    if not sets:
        return {"ok": True}
    sets.append("updated_at = CURRENT_TIMESTAMP")
    params.append(name)
    async with db.execute(f"UPDATE artists SET {', '.join(sets)} WHERE name = ?", params) as cur:
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="artist not found")
    await db.commit()
    return {"ok": True}


@router.delete("/api/artist/artists/{name}")
async def delete_artist(name: str):
    db = await get_artist_images_db()
    async with db.execute("DELETE FROM artists WHERE name = ?", (name,)) as cur:
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="artist not found")
    await db.commit()
    return {"ok": True}


@router.post("/api/artist/artists/import")
async def import_artists(req: ArtistImport):
    """Bulk import: one per line, `name` or `name,liked_count`. Skips blanks/#."""
    added = 0
    db = await get_artist_images_db()
    for line in req.csv_text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = [p.strip() for p in line.split(",")]
        name = parts[0]
        if not name or name == "tagme_(artist)":
            continue
        try:
            lc = int(parts[1]) if len(parts) > 1 else 0
        except ValueError:
            lc = 0
        await db.execute(
            """INSERT INTO artists (name, liked_count) VALUES (?,?)
               ON CONFLICT(name) DO UPDATE SET liked_count = MAX(artists.liked_count, excluded.liked_count)""",
            (name, lc),
        )
        added += 1
    await db.commit()
    return {"ok": True, "imported": added}


# ---------------------------------------------------------------------------
# Gallery (browse, grouped/filtered by artist, sorted by time/score)
# ---------------------------------------------------------------------------

_SORT_MAP = {
    "newest": "i.ingested_at DESC",
    "oldest": "i.ingested_at ASC",
    "post_new": "i.post_created_at DESC",
    "post_old": "i.post_created_at ASC",
    "score": "vs.score DESC NULLS LAST, i.ingested_at DESC",
    "score_asc": "vs.score ASC NULLS LAST, i.ingested_at DESC",
    "size": "i.file_size DESC",
}


@router.get("/api/artist/images")
async def list_artist_images(
    artist: Optional[str] = Query(None),
    verdict: Optional[str] = Query(None),  # liked|disliked|skipped|unlabeled
    sort: str = Query("newest"),
    page: int = Query(1, ge=1),
    per_page: int = Query(60, ge=1, le=200),
    model: Optional[str] = Query(None),
):
    db = await get_artist_images_db()

    where, params = ["1=1"], []
    if artist:
        where.append("i.artist = ?")
        params.append(artist)
    if verdict in ("liked", "disliked", "skipped"):
        where.append("l.verdict = ?")
        params.append(verdict)
    elif verdict == "unlabeled":
        where.append("l.verdict IS NULL")

    join_vs = ""
    if sort in ("score", "score_asc") or model:
        mn = _resolve_db_name(model)
        join_vs = "LEFT JOIN vision_scores vs ON vs.image_id = i.id AND vs.model_name = ?"
        params_vs = [mn]
    else:
        params_vs = []

    order = _SORT_MAP.get(sort, _SORT_MAP["newest"])
    where_sql = " AND ".join(where)

    count_sql = f"SELECT COUNT(*) FROM images i LEFT JOIN labels l ON l.image_id = i.id {join_vs} WHERE {where_sql}"
    async with db.execute(count_sql, params_vs + params) as cur:
        total = (await cur.fetchone())[0]

    sql = f"""
        SELECT i.id, i.artist, i.source, i.source_id, i.ext, i.width, i.height,
               i.file_size, i.rating, i.score, i.post_created_at, i.ingested_at, i.url,
               l.verdict
        FROM images i
        LEFT JOIN labels l ON l.image_id = i.id
        {join_vs}
        WHERE {where_sql}
        ORDER BY {order}
        LIMIT ? OFFSET ?
    """
    offset = (page - 1) * per_page
    items = []
    async with db.execute(sql, params_vs + params + [per_page, offset]) as cur:
        async for r in cur:
            d = dict(r)
            # Lightbox/ImageGrid in the shared frontend read `file_path` as the
            # image src (`/images/{file_path}`). The artist pool serves files
            # from its own endpoint, so expose that URL under `file_path`.
            d["file_path"] = f"/api/artist/file/{d['id']}"
            d["thumb_url"] = f"/api/artist/thumb/{d['id']}"
            d["file_url"] = d["file_path"]
            items.append(d)

    return {"items": items, "total": total, "page": page, "per_page": per_page,
            "pages": max(1, (total + per_page - 1) // per_page)}


# ---------------------------------------------------------------------------
# Labeler
# ---------------------------------------------------------------------------


class ArtistLabelRequest(BaseModel):
    verdict: str  # liked | disliked | skipped


@router.get("/api/artist/labeler/next")
async def artist_labeler_next(
    artist: Optional[str] = Query(None),
    strategy: str = Query("random"),  # random|uncertain|high|low
    model: Optional[str] = Query(None),
):
    """Next unlabeled image. Strategies mirror the main labeler."""
    db = await get_artist_images_db()
    mn = _resolve_db_name(model)

    where = ["l.verdict IS NULL"]
    params: list = []
    if artist:
        where.append("i.artist = ?")
        params.append(artist)
    where_sql = " AND ".join(where)

    async with db.execute("SELECT COUNT(*) FROM labels") as cur:
        total_labeled = (await cur.fetchone())[0]
    async with db.execute(
        f"SELECT COUNT(*) FROM images i LEFT JOIN labels l ON l.image_id = i.id WHERE {where_sql}", params
    ) as cur:
        remaining = (await cur.fetchone())[0]

    order = "RANDOM()"
    join = ""
    if strategy in ("uncertain", "high", "low"):
        join = "JOIN vision_scores vs ON vs.image_id = i.id AND vs.model_name = ?"
        params = [mn] + params
        if strategy == "uncertain":
            order = "ABS(vs.score - 0.5) ASC, RANDOM()"
            # epsilon-greedy: 20% random to avoid collapse (same as main pool)
            if secrets.randbelow(5) == 0:
                order = "RANDOM()"
        elif strategy == "high":
            order = "vs.score DESC"
        else:
            order = "vs.score ASC"

    sql = f"""
        SELECT i.id, i.artist, i.source, i.source_id, i.ext, i.width, i.height,
               i.file_size, i.rating, i.score, i.tags, i.post_created_at, i.ingested_at, i.url
               {', vs.score AS model_score' if join else ''}
        FROM images i
        {join}
        LEFT JOIN labels l ON l.image_id = i.id
        WHERE {where_sql}
        ORDER BY {order}
        LIMIT 1
    """
    async with db.execute(sql, params) as cur:
        row = await cur.fetchone()

    if not row:
        return {"image": None, "remaining": remaining, "total_labeled": total_labeled}

    img = await _row_to_dict(row)
    if join:
        img["score_model"] = mn
    return {"image": img, "remaining": remaining, "total_labeled": total_labeled}


@router.post("/api/artist/labeler/{image_id}")
async def artist_label_image(image_id: int, req: ArtistLabelRequest):
    if req.verdict not in ("liked", "disliked", "skipped"):
        raise HTTPException(status_code=400, detail="verdict must be liked, disliked, or skipped")
    db = await get_artist_images_db()
    async with db.execute("SELECT id FROM images WHERE id = ?", (image_id,)) as cur:
        if not await cur.fetchone():
            raise HTTPException(status_code=404, detail="image not found")
    await db.execute(
        """INSERT INTO labels (image_id, verdict) VALUES (?,?)
           ON CONFLICT(image_id) DO UPDATE SET verdict = excluded.verdict,
                                              updated_at = CURRENT_TIMESTAMP""",
        (image_id, req.verdict),
    )
    await db.commit()
    return {"ok": True}


@router.delete("/api/artist/labeler/{image_id}")
async def artist_unlabel_image(image_id: int):
    db = await get_artist_images_db()
    await db.execute("DELETE FROM labels WHERE image_id = ?", (image_id,))
    await db.commit()
    return {"ok": True}


@router.get("/api/artist/labeler/stats")
async def artist_labeler_stats():
    db = await get_artist_images_db()
    stats = {"liked": 0, "disliked": 0, "skipped": 0}
    async with db.execute("SELECT verdict, COUNT(*) FROM labels GROUP BY verdict") as cur:
        async for v, n in cur:
            stats[v] = n
    async with db.execute("SELECT COUNT(*) FROM images") as cur:
        stats["total_images"] = (await cur.fetchone())[0]
    async with db.execute("SELECT COUNT(DISTINCT artist) FROM images") as cur:
        stats["artists_with_images"] = (await cur.fetchone())[0]
    stats["unlabeled"] = stats["total_images"] - sum(stats[k] for k in ("liked", "disliked", "skipped"))
    return stats


@router.get("/api/artist/labeler/history")
async def artist_labeler_history(
    verdict: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    per_page: int = Query(40, ge=1, le=200),
):
    db = await get_artist_images_db()
    where, params = ["1=1"], []
    if verdict in ("liked", "disliked", "skipped"):
        where.append("l.verdict = ?")
        params.append(verdict)
    where_sql = " AND ".join(where)

    async with db.execute(f"SELECT COUNT(*) FROM labels l WHERE {where_sql}", params) as cur:
        total = (await cur.fetchone())[0]

    sql = f"""
        SELECT i.id, i.artist, i.ext, i.width, i.height, i.file_size, i.rating,
               i.post_created_at, i.ingested_at, l.verdict, l.updated_at AS labeled_at
        FROM labels l JOIN images i ON i.id = l.image_id
        WHERE {where_sql}
        ORDER BY l.updated_at DESC
        LIMIT ? OFFSET ?
    """
    items = []
    async with db.execute(sql, params + [per_page, (page - 1) * per_page]) as cur:
        async for r in cur:
            items.append(await _row_to_dict(r))
    return {"items": items, "total": total, "page": page, "per_page": per_page,
            "pages": max(1, (total + per_page - 1) // per_page)}


# ---------------------------------------------------------------------------
# Candidates (AI pre-screen queue — reads vision_scores written by scorer)
# ---------------------------------------------------------------------------


@router.get("/api/artist/candidates/next")
async def artist_candidates_next(
    min_score: float = Query(0.0, ge=0, le=1),
    artist: Optional[str] = Query(None),
    model: Optional[str] = Query(None),
):
    db = await get_artist_images_db()
    mn = _resolve_db_name(model)

    where = ["l.verdict IS NULL", "vs.model_name = ?", "vs.score >= ?"]
    params: list = [mn, min_score]
    if artist:
        where.append("i.artist = ?")
        params.append(artist)
    where_sql = " AND ".join(where)

    sql = f"""
        SELECT i.id, i.artist, i.source, i.source_id, i.ext, i.width, i.height,
               i.file_size, i.rating, i.score, i.tags, i.post_created_at, i.ingested_at, i.url,
               vs.score AS model_score
        FROM images i
        JOIN vision_scores vs ON vs.image_id = i.id
        LEFT JOIN labels l ON l.image_id = i.id
        WHERE {where_sql}
        ORDER BY vs.score DESC
        LIMIT 1
    """
    async with db.execute(sql, params) as cur:
        row = await cur.fetchone()

    async with db.execute(
        f"""SELECT COUNT(*) FROM images i JOIN vision_scores vs ON vs.image_id = i.id
            LEFT JOIN labels l ON l.image_id = i.id WHERE {where_sql}""",
        params,
    ) as cur:
        remaining = (await cur.fetchone())[0]

    # Same contract as /api/artist/labeler/next: the UI reads total_labeled
    # from whichever endpoint served the card (AI pre-screen included).
    async with db.execute("SELECT COUNT(*) FROM labels") as cur:
        total_labeled = (await cur.fetchone())[0]

    if not row:
        return {"image": None, "remaining": remaining, "model": mn, "total_labeled": total_labeled}
    img = await _row_to_dict(row)
    img["score_model"] = mn
    return {"image": img, "remaining": remaining, "model": mn, "total_labeled": total_labeled}


# ---------------------------------------------------------------------------
# Score distribution + pool scoring coverage (for the AI pre-screen card)
# ---------------------------------------------------------------------------


@router.get("/api/artist/score/distribution")
async def artist_score_distribution(model: Optional[str] = Query(None)):
    """Score histogram for one model over the artist pool.

    Buckets mirror the danbooru candidates UI (<50%, 50-60, ..., 90-100).
    Also reports pool coverage so the card can say "x/y scored".
    """
    db = await get_artist_images_db()
    mn = _resolve_db_name(model)

    async with db.execute("SELECT COUNT(*) FROM images") as cur:
        total_images = (await cur.fetchone())[0]

    buckets = {"<50%": 0, "50-60%": 0, "60-70%": 0, "70-80%": 0, "80-90%": 0, "90-100%": 0}
    scored = 0
    async with db.execute(
        "SELECT score FROM vision_scores WHERE model_name = ?", (mn,)
    ) as cur:
        async for (s,) in cur:
            scored += 1
            if s < 0.5:
                buckets["<50%"] += 1
            elif s < 0.6:
                buckets["50-60%"] += 1
            elif s < 0.7:
                buckets["60-70%"] += 1
            elif s < 0.8:
                buckets["70-80%"] += 1
            elif s < 0.9:
                buckets["80-90%"] += 1
            else:
                buckets["90-100%"] += 1

    # unlabeled-but-scored = what AI 预筛 actually serves
    async with db.execute(
        """SELECT COUNT(*) FROM vision_scores vs
           LEFT JOIN labels l ON l.image_id = vs.image_id
           WHERE vs.model_name = ? AND l.verdict IS NULL""",
        (mn,),
    ) as cur:
        pending_scored = (await cur.fetchone())[0]

    return {
        "model": mn,
        "total_images": total_images,
        "scored": scored,
        "pending_scored": pending_scored,
        "distribution": buckets,
    }


# ---------------------------------------------------------------------------
# File / thumbnail serving
# ---------------------------------------------------------------------------


async def _get_image_row(image_id: int) -> dict:
    db = await get_artist_images_db()
    async with db.execute(
        "SELECT id, file_path, ext FROM images WHERE id = ?", (image_id,)
    ) as cur:
        row = await cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="image not found")
    return dict(row)


@router.get("/api/artist/file/{image_id}")
async def artist_file(image_id: int):
    row = await _get_image_row(image_id)
    path = await asyncio.to_thread(_resolve_under_storage, row["file_path"])
    if not await asyncio.to_thread(path.exists):
        raise HTTPException(status_code=404, detail="file missing on disk")
    return FileResponse(path)


@router.get("/api/artist/thumb/{image_id}")
async def artist_thumb(image_id: int):
    row = await _get_image_row(image_id)
    src = await asyncio.to_thread(_resolve_under_storage, row["file_path"])
    if not await asyncio.to_thread(src.exists):
        raise HTTPException(status_code=404, detail="file missing on disk")

    thumb = _thumb_path_for(row["file_path"])
    if not await asyncio.to_thread(thumb.exists):
        if row["ext"].lower() in ("mp4", "webm"):
            # no thumb for videos — serve original and let browser render
            return FileResponse(src)
        async with _thumbs_lock:
            if not await asyncio.to_thread(thumb.exists):
                ok = await _make_thumb(src, thumb)
                if not ok:
                    return FileResponse(src)
    return FileResponse(thumb, media_type="image/webp")


# ---------------------------------------------------------------------------
# Export (zip of liked, mirroring danbooru export)
# ---------------------------------------------------------------------------


@router.get("/api/artist/labeler/export")
async def artist_export_liked(verdict: str = Query("liked")):
    if verdict not in ("liked", "disliked", "skipped"):
        raise HTTPException(status_code=400, detail="invalid verdict")
    db = await get_artist_images_db()
    entries = []
    async with db.execute(
        """SELECT i.id, i.artist, i.ext, i.file_path FROM labels l
           JOIN images i ON i.id = l.image_id WHERE l.verdict = ?""",
        (verdict,),
    ) as cur:
        async for r in cur:
            entries.append(dict(r))

    if not entries:
        raise HTTPException(status_code=404, detail=f"no {verdict} images")

    storage_root = await asyncio.to_thread(ARTIST_STORAGE_DIR.resolve)

    def _fetch_bytes(entry: dict) -> tuple[bytes | None, str]:
        fallback_ext = entry["ext"] or "jpg"
        p = (ARTIST_STORAGE_DIR / entry["file_path"]).resolve()
        if not p.is_relative_to(storage_root):
            return None, fallback_ext
        try:
            return p.read_bytes(), fallback_ext
        except OSError:
            return None, fallback_ext

    def _arcname(entry: dict, ext: str) -> str:
        return f"{_safe_artist_dir(entry['artist'])}/{entry['id']}.{ext}"

    def _meta(entry: dict, arcname: str, ext: str) -> dict:
        return {
            "id": entry["id"],
            "artist": entry["artist"],
            "ext": ext,
            "filename": Path(arcname).name,
        }

    # Temp-file streaming via the shared export pipeline: a large liked pool
    # must never be buffered whole in RAM. max_size=0 keeps the original bytes
    # (no resize), matching the previous raw-file export behavior.
    response, _packed, _skipped = await build_export_zip(
        entries,
        max_size=0,
        fetch_bytes=_fetch_bytes,
        arcname_fn=_arcname,
        meta_fn=_meta,
        download_filename=f"artist_{verdict}_{len(entries)}.zip",
    )
    return response
