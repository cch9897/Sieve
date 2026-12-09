"""Read-only MOSS-Image dataset & VLM caption inspector API.

Queries ``dataset_index.sqlite`` strictly in read-only mode (``?mode=ro`` +
``PRAGMA query_only=ON``) so it never blocks or interferes with the background
3070 ingest pipeline or 5090 VLM captioner.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import sqlite3
import subprocess
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

import config
import state

logger = logging.getLogger(__name__)

router = APIRouter()

MOSS_VLM_UNIT = os.environ.get("MOSS_VLM_UNIT", "sieve-moss-vlm-5090.service")
MOSS_VLM_LOG_PATH = Path(__file__).resolve().parent.parent / "moss_vlm_5090.log"
MOSS_PIPELINE_SH = Path(__file__).resolve().parent.parent / "run_moss_pipeline.sh"
DEFAULT_VLM_MODEL = os.environ.get("MOSS_VLM_MODEL", "qwen3.8-27b-think-batch")
DEFAULT_VLM_WORKERS = int(os.environ.get("MOSS_VLM_WORKERS", "4"))

_vlm_ctrl_lock = asyncio.Lock()
_SAFE_MODEL_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,80}$")
_PROGRESS_RE = re.compile(r"\[(\d+)/(\d+)\]\s+([\d.]+)\s+img/min.*?ETA\s+([\d.]+)h")

# Keep recipe definitions aligned with classifier/build_moss_dataset.py
_RECIPE_DEFS: dict[str, dict[str, Any]] = {
    "lora_clean": {
        "label": "LoRA 纯净版",
        "human_tiers": ("S_style", "A_human_hd", "A_human_xp"),
        "auto_tiers": ("A_auto_artist", "A_auto_crawler"),
        "include_censor": False,
        "max_auto_ratio": 0.30,
        "max_per_artist": 40,
    },
    "lora_full_xp": {
        "label": "LoRA 全 XP 版",
        "human_tiers": ("S_style", "S_style_censored", "A_human_hd", "A_human_xp", "A_human_unscored_ae"),
        "auto_tiers": ("A_auto_artist", "A_auto_crawler"),
        "include_censor": True,
        "max_auto_ratio": 0.30,
        "max_per_artist": 50,
    },
    "sft_v1": {
        "label": "SFT v1",
        "human_tiers": ("S_style", "S_style_censored", "A_human_hd", "A_human_xp", "A_human_unscored_ae"),
        "auto_tiers": ("A_auto_artist", "A_auto_artist_censored", "A_auto_crawler", "A_auto_crawler_censored", "B_sft_auto"),
        "include_censor": True,
        "max_auto_ratio": 0.55,
        "max_per_artist": 80,
    },
    "sft_expanded": {
        "label": "SFT 扩量版",
        "human_tiers": ("S_style", "S_style_censored", "A_human_hd", "A_human_xp", "A_human_unscored_ae"),
        "auto_tiers": (
            "A_auto_artist",
            "A_auto_artist_censored",
            "A_auto_crawler",
            "A_auto_crawler_censored",
            "B_sft_auto",
            "B_auto_candidates",
            "B_auto_candidates_censored",
        ),
        "include_censor": True,
        "max_auto_ratio": 0.65,
        "max_per_artist": 80,
    },
}


def _open_moss_ro() -> sqlite3.Connection:
    db_path = config.MOSS_DATASET_DB_PATH
    if not db_path.exists():
        raise HTTPException(status_code=404, detail="MOSS dataset index not found")
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only=ON")
    return conn


def _allowed_moss_roots() -> set[Path]:
    roots: set[Path] = set()
    for r in state._ALLOWED_ROOTS:
        try:
            roots.add(r.resolve())
        except OSError:
            pass
    for p in (config.ARTIST_STORAGE_DIR, config.DANBOORU_LIKES_DIR, config.MOSS_CANDIDATES_DIR):
        try:
            roots.add(p.resolve())
        except OSError:
            pass
    return roots


def _is_safe_moss_path(path: Path) -> bool:
    try:
        resolved = path.resolve()
    except OSError:
        return False
    return any(resolved.is_relative_to(root) for root in _allowed_moss_roots())


def _evaluate_audit(audit: dict[str, Any]) -> tuple[bool, bool, list[str]]:
    """Return (pass_lora, pass_sft, reject_reasons)."""
    if not audit:
        return False, False, []
    reasons: list[str] = []
    if audit.get("is_single_clean_illustration") is False:
        reasons.append("not_single_clean")
    layout = str(audit.get("layout_issue") or "none").lower()
    if layout != "none":
        reasons.append(f"layout:{layout}")
    tw = str(audit.get("text_or_watermark") or "none").lower()
    if tw not in ("none", "minor_signature"):
        reasons.append(f"text_wm:{tw}")
    try:
        aq = int(audit.get("anatomy_quality", 5))
    except (TypeError, ValueError):
        aq = 5
    if aq < 4:
        reasons.append(f"anatomy:{aq}")

    censor = str(audit.get("censor_type") or "none").lower()
    has_censor = censor not in ("none", "", "false")

    pass_sft = len(reasons) == 0
    pass_lora = pass_sft and not has_censor
    if has_censor:
        reasons.append(f"censor:{censor}")
    return pass_lora, pass_sft, reasons


def _parse_json_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        val = json.loads(raw)
        return val if isinstance(val, list) else []
    except Exception:
        return []


def _parse_json_dict(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        val = json.loads(raw)
        return val if isinstance(val, dict) else {}
    except Exception:
        return {}


def _select_recipe_uids(conn: sqlite3.Connection, recipe_name: str) -> list[str]:
    spec = _RECIPE_DEFS[recipe_name]
    all_tiers = spec["human_tiers"] + spec["auto_tiers"]
    placeholders = ",".join("?" for _ in all_tiers)
    censor_sql = "" if spec["include_censor"] else "AND has_censor = 0"
    rows = conn.execute(
        f"""
        SELECT uid, tier, primary_artist
        FROM items
        WHERE is_cluster_rep = 1
          AND hard_pass = 1
          AND tier IN ({placeholders})
          {censor_sql}
        ORDER BY
            CASE tier
                WHEN 'S_style' THEN 0
                WHEN 'S_style_censored' THEN 1
                WHEN 'A_human_hd' THEN 2
                WHEN 'A_human_xp' THEN 3
                WHEN 'A_human_unscored_ae' THEN 4
                WHEN 'A_auto_artist' THEN 5
                WHEN 'A_auto_crawler' THEN 6
                WHEN 'A_auto_artist_censored' THEN 7
                WHEN 'A_auto_crawler_censored' THEN 8
                WHEN 'B_auto_candidates' THEN 9
                WHEN 'B_sft_auto' THEN 10
                WHEN 'B_auto_candidates_censored' THEN 11
                ELSE 20
            END,
            COALESCE(pref_score, 0) DESC,
            COALESCE(ae_exp, 0) DESC
        """,
        all_tiers,
    ).fetchall()

    human_set = set(spec["human_tiers"])
    max_per_artist = spec["max_per_artist"]
    artist_counts: dict[str, int] = {}
    human_uids: list[str] = []
    auto_uids: list[str] = []

    for r in rows:
        a = r["primary_artist"] or ""
        if a and max_per_artist > 0:
            if artist_counts.get(a, 0) >= max_per_artist:
                continue
            artist_counts[a] = artist_counts.get(a, 0) + 1
        if r["tier"] in human_set:
            human_uids.append(r["uid"])
        else:
            auto_uids.append(r["uid"])

    max_auto_ratio = spec["max_auto_ratio"]
    if human_uids and max_auto_ratio < 1.0:
        max_auto = int(len(human_uids) * max_auto_ratio / max(1.0 - max_auto_ratio, 1e-6))
        auto_uids = auto_uids[:max_auto]

    return human_uids + auto_uids


def _query_stats(model: str = "") -> dict[str, Any]:
    db_path = config.MOSS_DATASET_DB_PATH
    if not db_path.exists():
        return {"available": False, "db_path": str(db_path)}

    conn = _open_moss_ro()
    try:
        total_items = conn.execute("SELECT COUNT(*) FROM items").fetchone()[0]
        # Always return global per-model counts so the UI switcher shows all available versions
        status_rows = conn.execute(
            "SELECT model_name, status, COUNT(*) AS cnt FROM vlm_captions GROUP BY model_name, status ORDER BY cnt DESC"
        ).fetchall()
        models = [{"model_name": r["model_name"], "status": r["status"], "count": r["cnt"]} for r in status_rows]

        if model:
            ok_rows = conn.execute(
                "SELECT uid, audit_json FROM vlm_captions WHERE status='ok' AND model_name=?",
                (model,),
            ).fetchall()
            total_failed = conn.execute(
                "SELECT COUNT(*) FROM vlm_captions WHERE status != 'ok' AND model_name=?",
                (model,),
            ).fetchone()[0]
            pools_rows = conn.execute(
                """
                SELECT i.pool, COUNT(*) AS cnt
                FROM items i
                JOIN vlm_captions vc ON vc.uid = i.uid AND vc.status = 'ok' AND vc.model_name = ?
                GROUP BY i.pool
                ORDER BY cnt DESC
                """,
                (model,),
            ).fetchall()
            tiers_rows = conn.execute(
                """
                SELECT i.tier, COUNT(*) AS cnt
                FROM items i
                JOIN vlm_captions vc ON vc.uid = i.uid AND vc.status = 'ok' AND vc.model_name = ?
                GROUP BY i.tier
                ORDER BY cnt DESC
                """,
                (model,),
            ).fetchall()
            last_row = conn.execute(
                "SELECT MAX(created_at) FROM vlm_captions WHERE status='ok' AND model_name=?",
                (model,),
            ).fetchone()
        else:
            ok_rows = conn.execute("SELECT uid, audit_json FROM vlm_captions WHERE status='ok'").fetchall()
            total_failed = conn.execute("SELECT COUNT(*) FROM vlm_captions WHERE status != 'ok'").fetchone()[0]
            pools_rows = conn.execute(
                """
                SELECT i.pool, COUNT(*) AS cnt
                FROM items i
                JOIN vlm_captions vc ON vc.uid = i.uid AND vc.status = 'ok'
                GROUP BY i.pool
                ORDER BY cnt DESC
                """
            ).fetchall()
            tiers_rows = conn.execute(
                """
                SELECT i.tier, COUNT(*) AS cnt
                FROM items i
                JOIN vlm_captions vc ON vc.uid = i.uid AND vc.status = 'ok'
                GROUP BY i.tier
                ORDER BY cnt DESC
                """
            ).fetchall()
            last_row = conn.execute("SELECT MAX(created_at) FROM vlm_captions WHERE status='ok'").fetchone()

        ok_uids = {r["uid"] for r in ok_rows}
        total_ok = len(ok_rows)

        ratings: dict[str, int] = {}
        layouts: dict[str, int] = {}
        watermarks: dict[str, int] = {}
        censors: dict[str, int] = {}
        clean_single = 0
        flagged_sft = 0
        flagged_lora = 0

        for r in ok_rows:
            au = _parse_json_dict(r["audit_json"])
            rt = str(au.get("rating") or "unknown")
            lo = str(au.get("layout_issue") or "none")
            tw = str(au.get("text_or_watermark") or "none")
            cs = str(au.get("censor_type") or "none")
            ratings[rt] = ratings.get(rt, 0) + 1
            layouts[lo] = layouts.get(lo, 0) + 1
            watermarks[tw] = watermarks.get(tw, 0) + 1
            censors[cs] = censors.get(cs, 0) + 1
            if au.get("is_single_clean_illustration") is True and lo == "none":
                clean_single += 1
            pass_lora, pass_sft, _ = _evaluate_audit(au)
            if not pass_sft:
                flagged_sft += 1
            if not pass_lora:
                flagged_lora += 1

        pools = [{"pool": r["pool"], "count": r["cnt"]} for r in pools_rows]
        tiers = [{"tier": r["tier"], "count": r["cnt"]} for r in tiers_rows]

        recipes: list[dict[str, Any]] = []
        for rname, spec in _RECIPE_DEFS.items():
            uids = _select_recipe_uids(conn, rname)
            hit = sum(1 for u in uids if u in ok_uids)
            tot = len(uids)
            recipes.append(
                {
                    "name": rname,
                    "label": spec["label"],
                    "captioned": hit,
                    "total": tot,
                    "progress_pct": round(hit / max(tot, 1) * 100.0, 1),
                }
            )

        return {
            "available": True,
            "active_model_filter": model,
            "total_items": total_items,
            "captioned_ok": total_ok,
            "captioned_failed": total_failed,
            "clean_single": clean_single,
            "flagged_sft": flagged_sft,
            "flagged_lora": flagged_lora,
            "last_captioned_at": last_row[0] if last_row else None,
            "models": models,
            "ratings": ratings,
            "layouts": layouts,
            "watermarks": watermarks,
            "censors": censors,
            "pools": pools,
            "tiers": tiers,
            "recipes": recipes,
        }
    finally:
        conn.close()


def _query_items(
    page: int,
    per_page: int,
    status: str,
    model: str,
    pool: str,
    tier: str,
    rating: str,
    audit_issue: str,
    q: str,
    sort: str,
) -> dict[str, Any]:
    conn = _open_moss_ro()
    try:
        where: list[str] = []
        params: list[Any] = []

        if status == "captioned":
            where.append("vc.status = 'ok'")
        elif status == "clean":
            where.append("vc.status = 'ok'")
            where.append("COALESCE(json_extract(vc.audit_json, '$.is_single_clean_illustration'), 1) = 1")
            where.append("COALESCE(json_extract(vc.audit_json, '$.layout_issue'), 'none') = 'none'")
            where.append("COALESCE(json_extract(vc.audit_json, '$.text_or_watermark'), 'none') IN ('none', 'minor_signature')")
            where.append("COALESCE(CAST(json_extract(vc.audit_json, '$.anatomy_quality') AS INTEGER), 5) >= 4")
        elif status == "flagged":
            where.append("vc.status = 'ok'")
            where.append(
                "("
                "COALESCE(json_extract(vc.audit_json, '$.is_single_clean_illustration'), 1) = 0 "
                "OR COALESCE(json_extract(vc.audit_json, '$.layout_issue'), 'none') != 'none' "
                "OR COALESCE(json_extract(vc.audit_json, '$.text_or_watermark'), 'none') NOT IN ('none', 'minor_signature') "
                "OR COALESCE(json_extract(vc.audit_json, '$.censor_type'), 'none') NOT IN ('none', '', 'false') "
                "OR COALESCE(CAST(json_extract(vc.audit_json, '$.anatomy_quality') AS INTEGER), 5) < 4"
                ")"
            )
        elif status == "failed":
            where.append("vc.uid IS NOT NULL AND vc.status != 'ok'")
        # else "all": no vc.status restriction

        if model:
            where.append("vc.model_name = ?")
            params.append(model)
        if pool:
            where.append("i.pool = ?")
            params.append(pool)
        if tier:
            where.append("i.tier = ?")
            params.append(tier)
        if rating:
            where.append("COALESCE(NULLIF(json_extract(vc.audit_json, '$.rating'), ''), i.rating) = ?")
            params.append(rating)

        if audit_issue == "layout":
            where.append("vc.status = 'ok'")
            where.append(
                "(COALESCE(json_extract(vc.audit_json, '$.layout_issue'), 'none') != 'none' "
                "OR COALESCE(json_extract(vc.audit_json, '$.is_single_clean_illustration'), 1) = 0)"
            )
        elif audit_issue == "watermark":
            where.append("vc.status = 'ok'")
            where.append("COALESCE(json_extract(vc.audit_json, '$.text_or_watermark'), 'none') NOT IN ('none', 'minor_signature')")
        elif audit_issue == "censor":
            where.append("vc.status = 'ok'")
            where.append("COALESCE(json_extract(vc.audit_json, '$.censor_type'), 'none') NOT IN ('none', '', 'false')")
        elif audit_issue == "low_anatomy":
            where.append("vc.status = 'ok'")
            where.append("COALESCE(CAST(json_extract(vc.audit_json, '$.anatomy_quality') AS INTEGER), 5) < 5")

        if q.strip():
            like = f"%{q.strip()}%"
            where.append(
                "(i.uid LIKE ? OR i.primary_artist LIKE ? OR i.characters_json LIKE ? "
                "OR vc.caption_short LIKE ? OR vc.caption_medium LIKE ? OR vc.caption_long LIKE ? OR vc.style_desc LIKE ?)"
            )
            params.extend([like] * 7)

        where_sql = ("WHERE " + " AND ".join(where)) if where else ""

        join_sql = "LEFT JOIN vlm_captions vc ON vc.uid = i.uid"
        if status in ("captioned", "clean", "flagged", "failed") or audit_issue or model:
            join_sql = "INNER JOIN vlm_captions vc ON vc.uid = i.uid"

        total = conn.execute(f"SELECT COUNT(*) FROM items i {join_sql} {where_sql}", params).fetchone()[0]

        if sort == "pref_desc":
            order_sql = "ORDER BY COALESCE(i.pref_score, -1) DESC, i.uid ASC"
        elif sort == "ae_desc":
            order_sql = "ORDER BY COALESCE(i.ae_exp, -1) DESC, i.uid ASC"
        elif sort == "random":
            order_sql = "ORDER BY RANDOM()"
        else:
            order_sql = "ORDER BY vc.created_at DESC, i.uid ASC"

        offset = (page - 1) * per_page
        rows = conn.execute(
            f"""
            SELECT
                i.uid, i.pool, i.source, i.source_id, i.tier,
                i.width, i.height, i.aspect_ratio,
                i.human_verdict, i.pref_score, i.ae_exp, i.ae_label,
                i.rating AS item_rating, i.primary_artist,
                i.artists_json, i.characters_json, i.general_tags_json,
                i.has_censor,
                vc.model_name AS vlm_model, vc.status AS vlm_status,
                vc.caption_short, vc.caption_medium, vc.caption_long,
                vc.style_desc, vc.audit_json, vc.created_at
            FROM items i
            {join_sql}
            {where_sql}
            {order_sql}
            LIMIT ? OFFSET ?
            """,
            [*params, per_page, offset],
        ).fetchall()

        items: list[dict[str, Any]] = []
        for r in rows:
            audit = _parse_json_dict(r["audit_json"])
            pass_lora, pass_sft, reject_reasons = _evaluate_audit(audit)
            uid = r["uid"]
            uid_q = quote(uid, safe="")
            vlm_rating = str(audit.get("rating") or r["item_rating"] or "")
            items.append(
                {
                    "uid": uid,
                    "pool": r["pool"],
                    "source": r["source"],
                    "source_id": r["source_id"],
                    "tier": r["tier"],
                    "width": r["width"],
                    "height": r["height"],
                    "aspect_ratio": r["aspect_ratio"],
                    "human_verdict": r["human_verdict"],
                    "pref_score": r["pref_score"],
                    "ae_exp": r["ae_exp"],
                    "ae_label": r["ae_label"],
                    "rating": vlm_rating,
                    "primary_artist": r["primary_artist"],
                    "artists": _parse_json_list(r["artists_json"]),
                    "characters": _parse_json_list(r["characters_json"]),
                    "general_tags": _parse_json_list(r["general_tags_json"])[:30],
                    "vlm_model": r["vlm_model"] or "",
                    "vlm_status": r["vlm_status"] or "pending",
                    "caption_short": r["caption_short"] or "",
                    "caption_medium": r["caption_medium"] or "",
                    "caption_long": r["caption_long"] or "",
                    "style_desc": r["style_desc"] or "",
                    "audit": audit,
                    "audit_passed_lora": pass_lora,
                    "audit_passed_sft": pass_sft,
                    "audit_reject_reasons": reject_reasons,
                    "created_at": r["created_at"],
                    "thumb_url": f"/api/moss/thumb/{uid_q}",
                    "image_url": f"/api/moss/image/{uid_q}",
                }
            )

        pages = (total + per_page - 1) // per_page if total > 0 else 0
        return {
            "items": items,
            "total": total,
            "page": page,
            "per_page": per_page,
            "pages": pages,
        }
    finally:
        conn.close()


def _lookup_image_path(uid: str) -> Path:
    conn = _open_moss_ro()
    try:
        row = conn.execute("SELECT file_path FROM items WHERE uid = ?", (uid,)).fetchone()
    finally:
        conn.close()
    if row is None or not row["file_path"]:
        raise HTTPException(status_code=404, detail="Item not found")
    p = Path(row["file_path"])
    if not _is_safe_moss_path(p):
        raise HTTPException(status_code=403, detail="Forbidden path")
    if not p.is_file():
        raise HTTPException(status_code=404, detail="Image file missing on disk")
    return p


def _ensure_thumb(uid: str, src: Path, width: int = 560) -> Path:
    h = hashlib.sha256(uid.encode("utf-8")).hexdigest()
    dest = config.MOSS_THUMBS_DIR / h[:2] / f"{h}.webp"
    if dest.is_file():
        return dest
    tmp_name: str | None = None
    try:
        from PIL import Image

        dest.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(src) as im:
            im.thumbnail((width, width * 3))
            fd, tmp_name = tempfile.mkstemp(dir=str(dest.parent), suffix=".tmp")
            os.close(fd)
            im.convert("RGB").save(tmp_name, "WEBP", quality=84)
            os.replace(tmp_name, dest)
            tmp_name = None
        return dest
    except Exception as e:
        logger.warning("[moss] thumb generation failed for %s: %s", uid, e)
        if tmp_name is not None:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
        return src


@router.get("/api/moss/stats")
async def moss_stats(model: str = Query("")):
    return await asyncio.to_thread(_query_stats, model)


@router.get("/api/moss/items")
async def moss_items(
    page: int = Query(1, ge=1),
    per_page: int = Query(24, ge=1, le=100),
    status: str = Query("captioned", pattern="^(captioned|clean|flagged|failed|all)$"),
    model: str = Query(""),
    pool: str = Query(""),
    tier: str = Query(""),
    rating: str = Query(""),
    audit_issue: str = Query("", pattern="^(|layout|watermark|censor|low_anatomy)$"),
    q: str = Query(""),
    sort: str = Query("recent", pattern="^(recent|pref_desc|ae_desc|random)$"),
):
    return await asyncio.to_thread(
        _query_items, page, per_page, status, model, pool, tier, rating, audit_issue, q, sort
    )


@router.get("/api/moss/thumb/{uid:path}")
async def moss_thumb(uid: str):
    src = await asyncio.to_thread(_lookup_image_path, uid)
    thumb = await asyncio.to_thread(_ensure_thumb, uid, src)
    media_type = "image/webp" if thumb.suffix.lower() == ".webp" else None
    return FileResponse(thumb, media_type=media_type, headers={"Cache-Control": "public, max-age=86400"})


@router.get("/api/moss/image/{uid:path}")
async def moss_image(uid: str):
    src = await asyncio.to_thread(_lookup_image_path, uid)
    return FileResponse(src, headers={"Cache-Control": "public, max-age=86400"})


# ---------------------------------------------------------------------------
# 5090 VLM background worker control (systemd --user unit)
# ---------------------------------------------------------------------------


def _systemd_user_env() -> dict[str, str]:
    env = os.environ.copy()
    uid = os.getuid()
    runtime_dir = env.get("XDG_RUNTIME_DIR") or f"/run/user/{uid}"
    env["XDG_RUNTIME_DIR"] = runtime_dir
    if not env.get("DBUS_SESSION_BUS_ADDRESS"):
        env["DBUS_SESSION_BUS_ADDRESS"] = f"unix:path={runtime_dir}/bus"
    return env


def _read_vlm_log_tail(max_lines: int = 12) -> tuple[list[str], float | None, float | None, str]:
    """Read tail lines + latest speed/ETA from moss_vlm_5090.log without scanning whole file."""
    if not MOSS_VLM_LOG_PATH.is_file():
        return [], None, None, ""
    try:
        size = MOSS_VLM_LOG_PATH.stat().st_size
        with open(MOSS_VLM_LOG_PATH, "rb") as f:
            if size > 32_768:
                f.seek(size - 32_768)
            chunk = f.read().decode("utf-8", errors="replace")
        lines = [ln for ln in chunk.splitlines() if ln.strip()]
    except OSError:
        return [], None, None, ""

    rate: float | None = None
    eta_h: float | None = None
    for ln in reversed(lines):
        m = _PROGRESS_RE.search(ln)
        if m:
            try:
                rate = float(m.group(3))
                eta_h = float(m.group(4))
            except ValueError:
                pass
            break
    tail = lines[-max_lines:]
    last_line = tail[-1] if tail else ""
    return tail, rate, eta_h, last_line


def _query_vlm_worker_status() -> dict[str, Any]:
    env = _systemd_user_env()
    active_state = "inactive"
    sub_state = "dead"
    main_pid = 0
    started_at = ""
    available = True

    try:
        proc = subprocess.run(
            [
                "systemctl",
                "--user",
                "show",
                MOSS_VLM_UNIT,
                "-p",
                "ActiveState,SubState,MainPID,ExecMainStartTimestamp",
            ],
            env=env,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if proc.returncode == 0:
            kv: dict[str, str] = {}
            for line in proc.stdout.splitlines():
                if "=" in line:
                    k, v = line.split("=", 1)
                    kv[k.strip()] = v.strip()
            active_state = kv.get("ActiveState", "inactive")
            sub_state = kv.get("SubState", "dead")
            try:
                main_pid = int(kv.get("MainPID", "0") or "0")
            except ValueError:
                main_pid = 0
            started_at = kv.get("ExecMainStartTimestamp", "")
        else:
            available = False
    except (OSError, subprocess.SubprocessError):
        available = False

    if not available:
        ui_state = "unavailable"
    elif active_state == "active":
        ui_state = "running"
    elif active_state == "deactivating":
        ui_state = "stopping"
    elif active_state == "activating":
        ui_state = "starting"
    elif active_state == "failed":
        ui_state = "failed"
    else:
        ui_state = "stopped"

    log_tail, rate, eta_h, last_line = _read_vlm_log_tail()
    return {
        "unit": MOSS_VLM_UNIT,
        "available": available,
        "state": ui_state,
        "active_state": active_state,
        "sub_state": sub_state,
        "running": ui_state in ("running", "starting"),
        "stopping": ui_state == "stopping",
        "pid": main_pid if main_pid > 0 else None,
        "started_at": started_at or None,
        "default_model": DEFAULT_VLM_MODEL,
        "default_workers": DEFAULT_VLM_WORKERS,
        "rate_img_per_min": rate if ui_state in ("running", "stopping") else None,
        "eta_hours": eta_h if ui_state in ("running", "stopping") else None,
        "last_log_line": last_line,
        "log_tail": log_tail,
    }


def _pause_vlm_worker() -> dict[str, Any]:
    env = _systemd_user_env()
    cur = _query_vlm_worker_status()
    if not cur["available"]:
        raise HTTPException(status_code=503, detail="systemd --user unavailable on this host")
    if cur["state"] in ("stopped", "failed"):
        return {**cur, "action": "already_stopped"}
    try:
        proc = subprocess.run(
            ["systemctl", "--user", "stop", "--no-block", MOSS_VLM_UNIT],
            env=env,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as e:
        raise HTTPException(status_code=500, detail=f"Failed to stop VLM worker: {e}") from e
    if proc.returncode != 0:
        raise HTTPException(status_code=500, detail=proc.stderr.strip() or "systemctl stop failed")
    nxt = _query_vlm_worker_status()
    return {**nxt, "action": "pausing"}


class MossVlmResumeRequest(BaseModel):
    model: str = Field(default=DEFAULT_VLM_MODEL)
    workers: int = Field(default=DEFAULT_VLM_WORKERS, ge=1, le=8)
    recipe: str = Field(default="sft_expanded")
    force_model: bool = Field(default=True)


def _resume_vlm_worker(req: MossVlmResumeRequest) -> dict[str, Any]:
    if not _SAFE_MODEL_RE.fullmatch(req.model):
        raise HTTPException(status_code=400, detail="Invalid model name")
    if req.recipe not in _RECIPE_DEFS:
        raise HTTPException(status_code=400, detail=f"Unknown recipe: {req.recipe}")
    if not MOSS_PIPELINE_SH.is_file():
        raise HTTPException(status_code=500, detail=f"Pipeline script missing: {MOSS_PIPELINE_SH}")

    env = _systemd_user_env()
    cur = _query_vlm_worker_status()
    if not cur["available"]:
        raise HTTPException(status_code=503, detail="systemd --user unavailable on this host")
    if cur["state"] in ("running", "starting"):
        return {**cur, "action": "already_running"}
    if cur["state"] == "stopping":
        raise HTTPException(status_code=409, detail="正在等待当前在途图片落盘，请几秒后再点击继续")

    subprocess.run(
        ["systemctl", "--user", "reset-failed", MOSS_VLM_UNIT],
        env=env,
        capture_output=True,
        text=True,
        timeout=5,
        check=False,
    )

    unit_name = MOSS_VLM_UNIT[:-8] if MOSS_VLM_UNIT.endswith(".service") else MOSS_VLM_UNIT
    cmd = [
        "systemd-run",
        "--user",
        f"--unit={unit_name}",
        f"--description=Sieve MOSS 5090 Full SFT VLM Captioning ({req.model} x{req.workers})",
        f"--property=StandardOutput=append:{MOSS_VLM_LOG_PATH}",
        f"--property=StandardError=append:{MOSS_VLM_LOG_PATH}",
        "--property=KillSignal=SIGTERM",
        "--property=TimeoutStopSec=120",
        str(MOSS_PIPELINE_SH),
        "--skip-harvest",
        "--skip-features",
        "--skip-index",
        "--vlm-recipe",
        req.recipe,
        "--vlm-model",
        req.model,
        "--vlm-workers",
        str(req.workers),
        "--vlm-limit",
        "0",
    ]
    if req.force_model:
        cmd.append("--vlm-force-model")

    try:
        proc = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=15, check=False)
    except (OSError, subprocess.SubprocessError) as e:
        raise HTTPException(status_code=500, detail=f"Failed to start VLM worker: {e}") from e
    if proc.returncode != 0:
        raise HTTPException(status_code=500, detail=proc.stderr.strip() or "systemd-run failed")

    nxt = _query_vlm_worker_status()
    return {**nxt, "action": "resumed"}


@router.get("/api/moss/vlm/status")
async def moss_vlm_status():
    return await asyncio.to_thread(_query_vlm_worker_status)


@router.post("/api/moss/vlm/pause")
async def moss_vlm_pause():
    async with _vlm_ctrl_lock:
        return await asyncio.to_thread(_pause_vlm_worker)


@router.post("/api/moss/vlm/resume")
async def moss_vlm_resume(body: MossVlmResumeRequest | None = None):
    req = body or MossVlmResumeRequest()
    async with _vlm_ctrl_lock:
        return await asyncio.to_thread(_resume_vlm_worker, req)
