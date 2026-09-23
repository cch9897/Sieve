from fastapi import APIRouter

from database import get_db
from utils import download_date_sql, download_marker_pred_sql, ttl_cache

router = APIRouter()

# A `downloads/<date>/` segment must actually look like a date before it is
# reported as one; shape only (it does not check calendar validity).
_DATE_SHAPE_SQL = "GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'"


def _download_date_filter_sql() -> tuple[str, str]:
    """Return (date_expression, where_predicate) for date-shaped downloads rows.

    Both pieces come from the shared helpers in :mod:`utils` so this router
    cannot drift from the date filter used by the image list endpoints, which
    must see exactly the same set of rows.
    """
    expr = download_date_sql("file_path")
    return expr, f"{download_marker_pred_sql('file_path')} AND {expr} {_DATE_SHAPE_SQL}"


@router.get("/api/stats")
async def get_stats():
    return await _get_stats_cached()


@ttl_cache(seconds=30)
async def _get_stats_cached():
    db = await get_db()
    stats = {}

    async with db.execute("SELECT COUNT(*) FROM images WHERE file_path IS NOT NULL") as c:
        stats["total"] = (await c.fetchone())[0]

    async with db.execute(
        "SELECT source, COUNT(*) as cnt FROM images WHERE file_path IS NOT NULL GROUP BY source ORDER BY cnt DESC"
    ) as c:
        stats["by_source"] = {r[0]: r[1] for r in await c.fetchall()}

    date_expr, date_pred = _download_date_filter_sql()
    async with db.execute(
        f"""SELECT {date_expr} as date, source, COUNT(*) as cnt
           FROM images WHERE file_path IS NOT NULL AND {date_pred}
           GROUP BY date, source ORDER BY date DESC"""
    ) as c:
        date_source = {}
        for r in await c.fetchall():
            d = r[0]
            if d:
                if d not in date_source:
                    date_source[d] = {}
                date_source[d][r[1]] = r[2]
        stats["by_date_source"] = date_source

    # by_date derived from by_date_source (same WHERE/scan — avoids a second substr pass)
    stats["by_date"] = {d: sum(src_map.values()) for d, src_map in date_source.items()}

    async with db.execute("SELECT COUNT(*) FROM images") as c:
        stats["total_db"] = (await c.fetchone())[0]

    try:
        async with db.execute("SELECT COUNT(*) FROM novels WHERE file_path IS NOT NULL") as c:
            stats["total_novels"] = (await c.fetchone())[0]
    except Exception:
        stats["total_novels"] = 0

    return stats


@router.get("/api/dates")
async def get_dates():
    return await _get_dates_cached()


@ttl_cache(seconds=60)
async def _get_dates_cached():
    db = await get_db()
    date_expr, date_pred = _download_date_filter_sql()
    async with db.execute(
        f"""SELECT DISTINCT {date_expr} as date
           FROM images WHERE file_path IS NOT NULL AND {date_pred}
           ORDER BY date DESC"""
    ) as c:
        rows = await c.fetchall()
        return {"dates": [r[0] for r in rows if r[0]]}


@router.get("/api/sources")
async def get_sources():
    return await _get_sources_cached()


@ttl_cache(seconds=60)
async def _get_sources_cached():
    db = await get_db()
    async with db.execute(
        "SELECT source, COUNT(*) as cnt FROM images WHERE file_path IS NOT NULL GROUP BY source ORDER BY source"
    ) as c:
        rows = await c.fetchall()
        return {"sources": [r[0] for r in rows], "counts": {r[0]: r[1] for r in rows}}
