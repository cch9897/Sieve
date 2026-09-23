"""AI pre-screening candidate queue endpoints.

Reads/writes go through the shared aiosqlite pool (database.get_candidates_db)
instead of opening a raw sqlite3 connection + ATTACH per request. The
danbooru labels DB is ATTACHed as ``dldb`` once per pooled connection.
"""

import asyncio
from typing import Optional

import aiosqlite
from fastapi import APIRouter, Query

from config import CANDIDATES_DB_PATH, DANBOORU_LABELS_DB_PATH
from database import get_candidates_db
from routers.danbooru_recommend import _candidates_db_stats_cached

router = APIRouter()

_attach_lock = asyncio.Lock()


async def _ensure_dldb(cdb: aiosqlite.Connection) -> bool:
    """ATTACH danbooru_labels.db as ``dldb`` once per pooled connection.

    Returns False when the labels DB does not exist yet (nothing labeled so
    far) — callers then skip the exclusion clause and report total_labeled=0.
    The flag lives on the connection object so a recycled pool re-attaches.
    """
    if getattr(cdb, "_dldb_attached", False):
        return True
    async with _attach_lock:
        if getattr(cdb, "_dldb_attached", False):
            return True
        if not DANBOORU_LABELS_DB_PATH.exists():
            return False
        await cdb.execute("ATTACH DATABASE ? AS dldb", (str(DANBOORU_LABELS_DB_PATH),))
        cdb._dldb_attached = True
        return True


@router.get("/api/danbooru/candidates/next")
async def danbooru_candidates_next(
    rating: Optional[str] = Query(None),
    media: Optional[str] = Query(None),
    min_score: float = Query(0.0, ge=0, le=1),
    min_aes: Optional[float] = Query(None, ge=0, le=1),
):
    """Get next AI-recommended candidate for review (highest score first)."""
    if not CANDIDATES_DB_PATH.exists():
        return {"image": None, "remaining": 0, "total_labeled": 0}

    cdb = await get_candidates_db()
    has_dldb = await _ensure_dldb(cdb)

    where = ["status = 'pending'"]
    params: list = []

    if min_score > 0:
        where.append("preference_score >= ?")
        params.append(min_score)
    if min_aes is not None:
        where.append("cnn_score IS NOT NULL AND cnn_score >= ?")
        params.append(min_aes)
    if rating:
        where.append("rating = ?")
        params.append(rating)
    if media == "image":
        where.append("ext NOT IN ('mp4', 'webm', 'zip')")
    elif media == "video":
        where.append("ext IN ('mp4', 'webm', 'zip')")

    if has_dldb:
        where.append("image_id NOT IN (SELECT image_id FROM dldb.labels)")

    where_str = " AND ".join(where)
    async with cdb.execute(
        f"SELECT image_id, ext, score, rating, tags, preference_score, tag_score, cnn_score FROM candidates WHERE {where_str} ORDER BY preference_score DESC LIMIT 1",
        params,
    ) as cur:
        row = await cur.fetchone()

    async with cdb.execute(f"SELECT COUNT(*) FROM candidates WHERE {where_str}", params) as cur:
        remaining = (await cur.fetchone())[0]

    total_labeled = 0
    if has_dldb:
        async with cdb.execute("SELECT COUNT(*) FROM dldb.labels") as cur:
            total_labeled = (await cur.fetchone())[0]

    if row:
        img_id, ext, score, img_rating, tags_str, pref_score, tag_sc, cnn_sc = row
        is_video = ext in ("mp4", "webm", "zip")

        # Parse tag_categories from DanbooruFinder if needed
        tag_list = [t.strip().strip(",") for t in (tags_str or "").split() if t.strip()]
        tag_categories = {"general": tag_list}

        return {
            "image": {
                "id": img_id,
                "ext": ext or "jpg",
                "score": score or 0,
                "rating": img_rating or "",
                "created_at": "",
                "file_size": 0,
                "tags": tags_str or "",
                "tag_categories": tag_categories,
                "is_video": is_video,
                "thumb_url": f"/api/danbooru/thumbnail/{img_id}.{ext or 'jpg'}",
                "preview_url": f"/api/danbooru/preview/{img_id}.{ext or 'jpg'}",
                "video_url": f"/api/danbooru/video_preview/{img_id}.{ext or 'jpg'}" if is_video else None,
                "preference_score": float(pref_score),
                "tag_score": float(tag_sc) if tag_sc is not None else None,
                "aesthetic_score": float(cnn_sc) if cnn_sc is not None else None,
            },
            "remaining": remaining,
            "total_labeled": total_labeled,
        }

    return {"image": None, "remaining": remaining, "total_labeled": total_labeled}


@router.post("/api/danbooru/candidates/{image_id}/mark")
async def danbooru_candidates_mark(image_id: int):
    """Mark a candidate as labeled after the user reviews it."""
    if not CANDIDATES_DB_PATH.exists():
        return {"ok": True}
    cdb = await get_candidates_db()
    await cdb.execute("UPDATE candidates SET status='labeled' WHERE image_id=?", (image_id,))
    await cdb.commit()
    # The candidate statistics are cached for 30 s; this changes pending/labeled.
    await _candidates_db_stats_cached.cache_clear()
    return {"ok": True}


@router.post("/api/danbooru/candidates/clear")
async def danbooru_candidates_clear():
    """Clear all AI pre-screening candidates and reset scan position."""
    if not CANDIDATES_DB_PATH.exists():
        return {"ok": True, "deleted": 0}
    cdb = await get_candidates_db()
    async with cdb.execute("SELECT COUNT(*) FROM candidates") as cur:
        count = (await cur.fetchone())[0]
    await cdb.execute("DELETE FROM candidates")
    await cdb.execute("CREATE TABLE IF NOT EXISTS scan_state (key TEXT PRIMARY KEY, value TEXT)")
    await cdb.execute("DELETE FROM scan_state")
    try:
        await cdb.execute("DELETE FROM score_log")
    except aiosqlite.OperationalError:
        pass
    await cdb.commit()
    # The candidate statistics are cached for 30 s; this empties the tables.
    await _candidates_db_stats_cached.cache_clear()
    return {"ok": True, "deleted": count}
