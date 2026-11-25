import asyncio
import json
import random
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

import state
from config import CRAWLER_DIR
from database import get_db, get_labels_db_async
from routers.images import _liked_total
from services import labeler_service as svc
from services import ugoira_service
from services.export_service import build_export_zip
from utils import _fetch_all_vision_scores, extract_date_from_path, ttl_cache

VIDEO_EXTS = state.VIDEO_EXTS
_video_exclude_sql, _video_exclude_params = state.video_filter_sql()
_video_include_parts, _video_include_params = state.video_include_sql()

router = APIRouter()

# Local labeler uses no extra columns on the labels table.
LABELER_CFG = svc.LOCAL_LABELER


class LabelRequest(BaseModel):
    verdict: str  # liked, disliked, skipped
    tags: list[str] = []


@router.get("/api/labeler/next")
async def labeler_next(
    source: Optional[str] = Query(None),
    media: Optional[str] = Query(None, pattern="^(image|video)$"),
    strategy: str = Query("random", pattern="^(random|uncertain|high|low)$"),
    model: Optional[str] = Query(
        None,
        description="vision_scores db_name used for uncertainty sampling and the displayed score; default = active model",
    ),
):
    """Get the next unlabeled image for review.

    strategy=random: uniform sampling over unlabeled pool (legacy behavior).
    strategy=uncertain: active learning — prefer images whose active-model
    vision score is closest to 0.5 (max entropy), falling back to random for
    images with no score yet. Requires vision_scores for the active model to
    be populated (score_crawler); otherwise degrades gracefully to random.
    """
    ldb = await get_labels_db_async()

    conditions = ["file_path IS NOT NULL"]
    params: list = []
    if source:
        conditions.append("source = ?")
        params.append(source)
    if media == "video":
        conditions.append(f"({_video_include_parts})")
        params.extend(_video_include_params)
    elif media == "image":
        conditions.append(_video_exclude_sql)
        params.extend(_video_exclude_params)

    conditions.append("NOT EXISTS (SELECT 1 FROM labels WHERE labels.image_id = id)")
    where = " AND ".join(conditions)

    async with ldb.execute("SELECT COUNT(*) FROM labels") as c:
        total_labeled = (await c.fetchone())[0]

    async with ldb.execute(f"SELECT COUNT(*) FROM main_db.images WHERE {where}", params) as c:
        remaining = (await c.fetchone())[0]

    if remaining == 0:
        return {"image": None, "remaining": 0, "total_labeled": total_labeled}

    active_db_name = state._active_model_db_name() if state._active_model else ""
    # Scoring model can be overridden per-request (labeler UI model picker);
    # falls back to the active model so old clients keep working.
    score_db_name = model or active_db_name

    # --- Score-ordered strategies -------------------------------------------------
    # uncertain: active learning, pick the most uncertain (score closest to 0.5);
    #            80% of the time exploit, 20% fall through to random (epsilon-greedy).
    # high/low:   manual sort modes — user explicitly asked to walk the queue by
    #            the chosen model's score, so ordering is strict (no explore).
    # All three require the chosen model to have scored the image (JOIN), and
    # fall through to random when no scored candidate exists.
    if strategy in ("uncertain", "high", "low") and score_db_name:
        if strategy == "uncertain" and random.random() >= 0.8:
            pass  # epsilon-greedy explore: fall through to random sampling
        else:
            order_sql = {
                "uncertain": "ABS(v.score - 0.5) ASC",
                "high": "v.score DESC",
                "low": "v.score ASC",
            }[strategy]
            ordered_sql = f"""
                SELECT i.id, i.source, i.source_id, i.file_path, i.url, i.created_at
                FROM main_db.images i
                JOIN vision_scores v ON v.image_id = i.id AND v.model_name = ?
                WHERE {where}
                ORDER BY {order_sql}
                LIMIT 20
            """
            async with ldb.execute(ordered_sql, [score_db_name] + params) as c:
                rows = await c.fetchall()
            for row in rows:
                fp = row["file_path"]
                full_path = CRAWLER_DIR / fp
                if not await asyncio.to_thread(full_path.exists):
                    continue
                ext = Path(fp).suffix.lower()
                scores = await _fetch_all_vision_scores(ldb, [row["id"]])
                row_scores = scores.get(row["id"], {})
                return {
                    "image": {
                        "id": row["id"],
                        "source": row["source"],
                        "source_id": row["source_id"],
                        "file_path": fp,
                        "url": row["url"],
                        "created_at": row["created_at"],
                        "date": extract_date_from_path(fp),
                        "is_video": ext in VIDEO_EXTS,
                        "is_animation": ext == ".zip" and await asyncio.to_thread(ugoira_service.is_ugoira_zip, full_path),
                        "thumb_url": f"/api/thumb/{fp}",
                        "vision_score": row_scores.get(score_db_name),
                        "vision_scores": row_scores,
                        "score_model": score_db_name,
                    },
                    "remaining": remaining,
                    "total_labeled": total_labeled,
                    "strategy": strategy,
                }
            # No usable scored candidates → fall through to random sampling

    # ID-based random sampling: O(log n) via PK scan instead of O(n) OFFSET
    minmax_sql = f"SELECT MIN(id), MAX(id) FROM main_db.images WHERE {where}"
    async with ldb.execute(minmax_sql, params) as c:
        min_id, max_id = await c.fetchone()

    random_id = random.randint(min_id, max_id)
    forward_sql = f"SELECT id, source, source_id, file_path, url, created_at FROM main_db.images WHERE {where} AND id >= ? ORDER BY id LIMIT 10"
    async with ldb.execute(forward_sql, params + [random_id]) as c:
        candidates = await c.fetchall()

    if len(candidates) < 10 and len(candidates) < remaining:
        seen_ids = {row["id"] for row in candidates}
        wrap_sql = f"SELECT id, source, source_id, file_path, url, created_at FROM main_db.images WHERE {where} AND id < ? ORDER BY id LIMIT ?"
        async with ldb.execute(wrap_sql, params + [random_id, 10 - len(candidates)]) as c:
            wrap_rows = await c.fetchall()
        for row in wrap_rows:
            if row["id"] not in seen_ids:
                candidates.append(row)

    candidate_ids = [row["id"] for row in candidates]
    all_scores = await _fetch_all_vision_scores(ldb, candidate_ids)

    for row in candidates:
        fp = row["file_path"]
        full_path = CRAWLER_DIR / fp
        if not await asyncio.to_thread(full_path.exists):
            continue

        ext = Path(fp).suffix.lower()
        scores = all_scores.get(row["id"], {})
        vision_score = scores.get(score_db_name) if score_db_name else next(iter(scores.values()), None)

        return {
            "image": {
                "id": row["id"],
                "source": row["source"],
                "source_id": row["source_id"],
                "file_path": fp,
                "url": row["url"],
                "created_at": row["created_at"],
                "date": extract_date_from_path(fp),
                "is_video": ext in VIDEO_EXTS,
                "is_animation": ext == ".zip" and await asyncio.to_thread(ugoira_service.is_ugoira_zip, full_path),
                "thumb_url": f"/api/thumb/{fp}",
                "vision_score": vision_score,
                "vision_scores": scores,
                "score_model": score_db_name,
            },
            "remaining": remaining,
            "total_labeled": total_labeled,
            "strategy": "random",
        }

    return {"image": None, "remaining": remaining, "total_labeled": total_labeled}


# ---------------------------------------------------------------------------
# Pairwise comparison (Bradley-Terry ranking training data)
# ---------------------------------------------------------------------------


class PairVerdictRequest(BaseModel):
    winner_id: int
    loser_id: int


async def _fetch_image_card(ldb, image_id: int, active_db_name: str) -> dict | None:
    """Build the response payload for one image in a pair."""
    async with ldb.execute(
        "SELECT id, source, source_id, file_path, url, created_at FROM main_db.images WHERE id = ?",
        (image_id,),
    ) as c:
        row = await c.fetchone()
    if row is None:
        return None
    fp = row["file_path"]
    full_path = CRAWLER_DIR / fp
    if not fp or not await asyncio.to_thread(full_path.exists):
        return None
    ext = Path(fp).suffix.lower()
    scores = await _fetch_all_vision_scores(ldb, [row["id"]])
    row_scores = scores.get(row["id"], {})
    return {
        "id": row["id"],
        "source": row["source"],
        "source_id": row["source_id"],
        "file_path": fp,
        "url": row["url"],
        "created_at": row["created_at"],
        "date": extract_date_from_path(fp),
        "is_video": ext in VIDEO_EXTS,
        "thumb_url": f"/api/thumb/{fp}",
        "vision_score": row_scores.get(active_db_name) if active_db_name else next(iter(row_scores.values()), None),
        "vision_scores": row_scores,
    }


@router.get("/api/labeler/pair/next")
async def pair_next():
    """Get the next pair of images for side-by-side comparison.

    Selection: sample from images that have a vision score from the active
    model, preferring pairs whose scores are close (the model is least sure
    which of the two the user prefers — max information gain per click).
    Both liked-pool and unlabeled images are eligible; images already
    disliked are excluded so comparisons target the competitive frontier.
    """
    ldb = await get_labels_db_async()
    active_db_name = state._active_model_db_name() if state._active_model else ""

    async with ldb.execute("SELECT COUNT(*) FROM pair_comparisons") as c:
        row = await c.fetchone()
        total_pairs = row[0] if row else 0

    if not active_db_name:
        return {"pair": None, "total_pairs": total_pairs, "detail": "no active vision model"}

    # Candidate pool: scored, not disliked. Order by score closeness to a
    # random pivot — a cheap trick to surface score-adjacent pairs while
    # keeping variety across requests.
    pivot = random.random()
    sql = """
        SELECT v.image_id, v.score
        FROM vision_scores v
        WHERE v.model_name = ?
          AND v.image_id NOT IN (SELECT image_id FROM labels WHERE verdict = 'disliked')
        ORDER BY ABS(v.score - ?) ASC
        LIMIT 12
    """
    async with ldb.execute(sql, (active_db_name, pivot)) as c:
        candidates = [dict(row) for row in await c.fetchall()]

    if len(candidates) < 2:
        return {"pair": None, "total_pairs": total_pairs, "detail": "not enough scored candidates"}

    # Pick two from the close-score candidates; shuffle avoids always
    # serving the same adjacent pair.
    picked = random.sample(candidates, 2)
    card_a = await _fetch_image_card(ldb, picked[0]["image_id"], active_db_name)
    card_b = await _fetch_image_card(ldb, picked[1]["image_id"], active_db_name)
    if card_a is None or card_b is None:
        return {"pair": None, "total_pairs": total_pairs, "detail": "candidate files missing"}

    return {"pair": {"a": card_a, "b": card_b}, "total_pairs": total_pairs}


@router.post("/api/labeler/pair")
async def pair_verdict(req: PairVerdictRequest):
    """Record a pairwise comparison: winner_id preferred over loser_id."""
    if req.winner_id == req.loser_id:
        raise HTTPException(status_code=400, detail="winner_id and loser_id must differ")
    ldb = await get_labels_db_async()
    await ldb.execute(
        "INSERT INTO pair_comparisons (winner_id, loser_id) VALUES (?, ?)",
        (req.winner_id, req.loser_id),
    )
    await ldb.commit()
    return {"ok": True}


@router.delete("/api/labeler/pair/last")
async def pair_undo_last():
    """Undo the most recent pairwise comparison."""
    ldb = await get_labels_db_async()
    cur = await ldb.execute("DELETE FROM pair_comparisons WHERE id = (SELECT MAX(id) FROM pair_comparisons)")
    await ldb.commit()
    return {"ok": True, "deleted": cur.rowcount > 0}


@router.post("/api/labeler/{image_id}")
async def label_image(image_id: int, req: LabelRequest):
    """Label an image as liked/disliked/skipped, optionally with tags."""
    if req.verdict not in ("liked", "disliked", "skipped"):
        raise HTTPException(status_code=400, detail="verdict must be liked, disliked, or skipped")

    ldb = await get_labels_db_async()
    await svc.apply_label(ldb, LABELER_CFG, image_id, req.verdict, req.tags)
    await _labeler_stats_cached.cache_clear()
    await _liked_total.cache_clear()
    return {"ok": True}


@router.delete("/api/labeler/{image_id}")
async def unlabel_image(image_id: int):
    """Remove label and tags for an image (undo)."""
    ldb = await get_labels_db_async()
    await svc.remove_label(ldb, LABELER_CFG, image_id)
    await _labeler_stats_cached.cache_clear()
    await _liked_total.cache_clear()
    return {"ok": True}


@router.get("/api/labeler/stats")
async def labeler_stats():
    """Get labeling statistics."""
    return await _labeler_stats_cached()


@ttl_cache(seconds=15)
async def _labeler_stats_cached():
    ldb = await get_labels_db_async()

    async with ldb.execute("SELECT COUNT(*) FROM main_db.images WHERE file_path IS NOT NULL") as c:
        total_images = (await c.fetchone())[0]

    counts = await svc.fetch_verdict_counts(ldb, LABELER_CFG)
    stats = {
        "total_images": total_images,
        "liked": counts["liked"],
        "disliked": counts["disliked"],
        "skipped": counts["skipped"],
        "total_labeled": counts["total_labeled"],
        "remaining": total_images - counts["total_labeled"],
    }

    stats["top_tags"] = await svc.fetch_top_user_tags(ldb, LABELER_CFG, limit=50)

    # Source distribution for liked images (cross-DB JOIN — labeler-specific)
    async with ldb.execute("""
        SELECT i.source, COUNT(*) FROM main_db.images i
        INNER JOIN labels l ON i.id = l.image_id
        WHERE l.verdict = 'liked'
        GROUP BY i.source ORDER BY COUNT(*) DESC
    """) as c:
        stats["liked_by_source"] = {r[0]: r[1] for r in await c.fetchall()}

    # Total images per source
    async with ldb.execute(
        "SELECT source, COUNT(*) FROM main_db.images WHERE file_path IS NOT NULL GROUP BY source"
    ) as c:
        stats["total_by_source"] = {r[0]: r[1] for r in await c.fetchall()}

    # Labeled (liked+disliked) per source
    async with ldb.execute("""
        SELECT i.source, COUNT(*) FROM main_db.images i
        INNER JOIN labels l ON i.id = l.image_id
        WHERE l.verdict IN ('liked', 'disliked')
        GROUP BY i.source
    """) as c:
        stats["labeled_by_source"] = {r[0]: r[1] for r in await c.fetchall()}

    # Auto-tag ranking for liked images (labels + auto_tags in same DB)
    liked_auto_tags: dict[str, int] = {}
    async with ldb.execute("""
        SELECT at.general_json FROM auto_tags at
        INNER JOIN labels l ON at.image_id = l.image_id
        WHERE l.verdict = 'liked' AND at.top_tags != '_error'
    """) as c:
        for r in await c.fetchall():
            try:
                for tag in json.loads(r[0]):
                    liked_auto_tags[tag] = liked_auto_tags.get(tag, 0) + 1
            except Exception:
                pass
    top_liked_tags = sorted(liked_auto_tags.items(), key=lambda x: x[1], reverse=True)[:50]
    stats["liked_top_auto_tags"] = [{"tag": t, "count": c} for t, c in top_liked_tags]

    return stats


@router.get("/api/labeler/history")
async def labeler_history(
    verdict: Optional[str] = Query(None, pattern="^(liked|disliked|skipped)$"),
    tag: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    per_page: int = Query(60, ge=1, le=200),
):
    """Get labeled images history with optional filters."""
    db = await get_db()
    ldb = await get_labels_db_async()

    total, label_rows = await svc.fetch_history_page(
        ldb,
        LABELER_CFG,
        select_columns="l.image_id, l.verdict, l.updated_at",
        verdict=verdict,
        tag=tag,
        page=page,
        per_page=per_page,
    )

    if not label_rows:
        return {"images": [], "total": total, "page": page, "per_page": per_page, "pages": 0}

    image_ids = [r[0] for r in label_rows]
    verdict_map = {r[0]: r[1] for r in label_rows}

    # Fetch image data from main DB
    placeholders = ",".join("?" * len(image_ids))
    async with db.execute(
        f"SELECT id, source, source_id, file_path, url, created_at FROM images WHERE id IN ({placeholders})",
        image_ids,
    ) as c:
        img_rows = await c.fetchall()

    img_map = {r["id"]: r for r in img_rows}

    tags_map = await svc.fetch_user_tags_map(ldb, LABELER_CFG, image_ids)

    # Fetch vision scores (active model)
    all_scores_map = await _fetch_all_vision_scores(ldb, image_ids)
    active_db_name = state._active_model_db_name() if state._active_model else ""

    anim_flags = await ugoira_service.anim_flags([r["file_path"] for r in img_rows], CRAWLER_DIR)

    images = []
    for iid in image_ids:
        r = img_map.get(iid)
        if not r:
            continue
        fp = r["file_path"]
        ext = Path(fp).suffix.lower() if fp else ""
        scores = all_scores_map.get(iid, {})
        images.append(
            {
                "id": r["id"],
                "source": r["source"],
                "source_id": r["source_id"],
                "file_path": fp,
                "url": r["url"],
                "created_at": r["created_at"],
                "date": extract_date_from_path(fp),
                "is_video": ext in VIDEO_EXTS,
                "is_animation": anim_flags.get(fp, False),
                "thumb_url": f"/api/thumb/{fp}",
                "verdict": verdict_map.get(iid),
                "tags": tags_map.get(iid, []),
                "vision_score": scores.get(active_db_name) if active_db_name else next(iter(scores.values()), None),
                "vision_scores": scores,
            }
        )

    return {
        "images": images,
        "total": total,
        "page": page,
        "per_page": per_page,
        "pages": (total + per_page - 1) // per_page if total > 0 else 0,
    }


@router.post("/api/labeler/{image_id}/tags")
async def update_tags(image_id: int, tags: list[str]):
    """Replace all tags for an image."""
    ldb = await get_labels_db_async()
    await svc.replace_user_tags(ldb, LABELER_CFG, image_id, tags)
    await _labeler_stats_cached.cache_clear()
    await _liked_total.cache_clear()
    return {"ok": True}


@router.get("/api/labeler/export")
async def export_liked(
    verdict: str = Query("liked", pattern="^(liked|disliked|skipped)$"),
    tag: Optional[str] = Query(None),
    max_size: int = Query(1024, ge=0, le=4096, description="Max dimension in pixels"),
):
    """Export liked (or filtered) images as a ZIP archive streamed to the client."""
    db = await get_db()
    ldb = await get_labels_db_async()

    target_rows = await svc.fetch_export_targets(
        ldb,
        LABELER_CFG,
        select_columns="l.image_id",
        verdict=verdict,
        tag=tag,
    )
    image_ids = [r[0] for r in target_rows]

    if not image_ids:
        raise HTTPException(status_code=404, detail="No images found for export")

    placeholders = ",".join("?" * len(image_ids))
    async with db.execute(
        f"SELECT id, file_path, source, source_id FROM images WHERE id IN ({placeholders}) AND file_path IS NOT NULL",
        image_ids,
    ) as c:
        rows = await c.fetchall()

    tags_map = await svc.fetch_user_tags_map(ldb, LABELER_CFG, image_ids)

    # Collect (img_id, file_path, full_path, source, source_id) for files that exist on disk.
    # Batch the blocking exists() checks into one thread hop.
    full_paths = [CRAWLER_DIR / r["file_path"] for r in rows]
    exists_flags = await asyncio.to_thread(lambda: [p.exists() for p in full_paths])
    file_entries: list[tuple[int, str, str, str, str]] = [
        (r["id"], r["file_path"], str(p), r["source"], r["source_id"])
        for r, p, ok in zip(rows, full_paths, exists_flags)
        if ok
    ]

    if not file_entries:
        raise HTTPException(status_code=404, detail="No image files found on disk")

    tags_snap = dict(tags_map)

    def _fetch_bytes(item: tuple) -> tuple[bytes | None, str]:
        _img_id, fp, full_str, _src, _sid = item
        fallback_ext = Path(fp).suffix.lstrip(".")
        full_path = Path(full_str)
        if not state._safe_under_crawler(full_path):
            return None, fallback_ext
        try:
            return full_path.read_bytes(), fallback_ext
        except OSError:
            return None, fallback_ext

    def _arcname(item: tuple, ext: str) -> str:
        _img_id, fp, _full, _src, _sid = item
        return f"images/{Path(fp).stem}.{ext}"

    def _meta(item: tuple, arcname: str, _ext: str) -> dict:
        img_id, fp, _full, source, source_id = item
        return {
            "id": img_id,
            "source": source,
            "source_id": source_id,
            "file_path": fp,
            "filename": Path(arcname).name,
            "tags": tags_snap.get(img_id, []),
        }

    tag_suffix = f"_{tag}" if tag else ""
    dl_filename = f"booru_{verdict}{tag_suffix}_{len(file_entries)}imgs.zip"

    response, _packed, _skipped = await build_export_zip(
        file_entries,
        max_size=max_size,
        fetch_bytes=_fetch_bytes,
        arcname_fn=_arcname,
        meta_fn=_meta,
        download_filename=dl_filename,
    )
    return response
