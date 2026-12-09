"""Tests for read-only MOSS dataset & VLM caption inspector endpoints."""

import json
import sqlite3
from pathlib import Path

import pytest


def _create_mock_moss_db(db_path: Path, ok_img: Path, outside_img: Path) -> None:
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE items (
            uid TEXT PRIMARY KEY,
            pool TEXT NOT NULL,
            pool_image_id INTEGER NOT NULL,
            source TEXT NOT NULL,
            source_id TEXT NOT NULL,
            file_path TEXT NOT NULL,
            width INTEGER NOT NULL DEFAULT 1024,
            height INTEGER NOT NULL DEFAULT 1024,
            aspect_ratio REAL NOT NULL DEFAULT 1.0,
            human_verdict TEXT NOT NULL DEFAULT '',
            pref_score REAL,
            ae_exp REAL,
            ae_label TEXT NOT NULL DEFAULT '',
            rating TEXT NOT NULL DEFAULT '',
            primary_artist TEXT NOT NULL DEFAULT '',
            artists_json TEXT NOT NULL DEFAULT '[]',
            characters_json TEXT NOT NULL DEFAULT '[]',
            general_tags_json TEXT NOT NULL DEFAULT '[]',
            hard_pass INTEGER NOT NULL DEFAULT 1,
            has_censor INTEGER NOT NULL DEFAULT 0,
            is_cluster_rep INTEGER NOT NULL DEFAULT 1,
            tier TEXT NOT NULL DEFAULT 'S_style'
        );
        CREATE TABLE vlm_captions (
            uid TEXT PRIMARY KEY,
            model_name TEXT NOT NULL,
            caption_short TEXT NOT NULL DEFAULT '',
            caption_medium TEXT NOT NULL DEFAULT '',
            caption_long TEXT NOT NULL DEFAULT '',
            style_desc TEXT NOT NULL DEFAULT '',
            audit_json TEXT NOT NULL DEFAULT '{}',
            raw_response TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'ok',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        """
    )
    conn.executemany(
        """
        INSERT INTO items (
            uid, pool, pool_image_id, source, source_id, file_path,
            width, height, aspect_ratio, human_verdict, pref_score, ae_exp, ae_label,
            rating, primary_artist, artists_json, characters_json, general_tags_json,
            hard_pass, has_censor, is_cluster_rep, tier
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        """,
        [
            (
                "crawler:1",
                "crawler",
                1,
                "pixiv",
                "100",
                str(ok_img),
                1200,
                1600,
                0.75,
                "liked",
                0.96,
                0.85,
                "masterpiece",
                "sensitive",
                "alice_art",
                json.dumps(["alice_art"]),
                json.dumps(["reimu"]),
                json.dumps(["1girl", "red_ribbon"]),
                1,
                0,
                1,
                "S_style",
            ),
            (
                "crawler:2",
                "crawler",
                2,
                "pixiv",
                "101",
                str(ok_img),
                1200,
                1600,
                0.75,
                "liked",
                0.91,
                0.78,
                "best",
                "explicit",
                "bob_art",
                json.dumps(["bob_art"]),
                json.dumps([]),
                json.dumps(["1girl", "mosaic_censoring"]),
                1,
                1,
                1,
                "S_style_censored",
            ),
            (
                "crawler:3",
                "crawler",
                3,
                "danbooru",
                "200",
                str(outside_img),
                1000,
                1000,
                1.0,
                "",
                0.88,
                0.70,
                "best",
                "general",
                "carol_art",
                json.dumps(["carol_art"]),
                json.dumps([]),
                json.dumps(["1girl"]),
                1,
                0,
                1,
                "A_auto_crawler",
            ),
        ],
    )
    conn.executemany(
        """
        INSERT INTO vlm_captions (
            uid, model_name, caption_short, caption_medium, caption_long,
            style_desc, audit_json, status, created_at
        ) VALUES (?,?,?,?,?,?,?,?,?)
        """,
        [
            (
                "crawler:1",
                "gemma-4-31b",
                "A girl with a red ribbon stands in sunlight.",
                "A portrait of a girl with a red ribbon in warm daylight.",
                "A detailed anime portrait of a girl wearing a red ribbon outdoors.",
                "clean anime cel-shading",
                json.dumps(
                    {
                        "rating": "sensitive",
                        "is_single_clean_illustration": True,
                        "layout_issue": "none",
                        "text_or_watermark": "none",
                        "censor_type": "none",
                        "anatomy_quality": 5,
                        "audit_note": "",
                    }
                ),
                "ok",
                "2026-11-26 09:00:00",
            ),
            (
                "crawler:2",
                "qwen3.8-27b-think",
                "A censored scene with watermark.",
                "A censored scene with heavy watermark text.",
                "A censored scene with heavy watermark text and mosaic.",
                "glossy anime painting",
                json.dumps(
                    {
                        "rating": "explicit",
                        "is_single_clean_illustration": True,
                        "layout_issue": "none",
                        "text_or_watermark": "heavy_text_or_watermark",
                        "censor_type": "mosaic",
                        "anatomy_quality": 5,
                        "audit_note": "large banner text",
                    }
                ),
                "ok",
                "2026-11-26 09:01:00",
            ),
            (
                "crawler:3",
                "gemma-4-31b",
                "",
                "",
                "",
                "",
                "{}",
                "refused",
                "2026-11-26 09:02:00",
            ),
        ],
    )
    conn.commit()
    conn.close()


@pytest.mark.asyncio
async def test_moss_missing_db(client):
    r = await client.get("/api/moss/stats")
    assert r.status_code == 200
    assert r.json()["available"] is False

    r2 = await client.get("/api/moss/items")
    assert r2.status_code == 404


@pytest.mark.asyncio
async def test_moss_stats_items_and_media(client, tmp_crawler, tmp_path):
    import config

    ok_img = tmp_crawler / "downloads" / "2024-01-01" / "pixiv" / "test1.jpg"
    outside_img = tmp_path / "secret_outside.jpg"
    outside_img.write_bytes(ok_img.read_bytes())

    _create_mock_moss_db(config.MOSS_DATASET_DB_PATH, ok_img, outside_img)

    # Stats
    rs = await client.get("/api/moss/stats")
    assert rs.status_code == 200
    st = rs.json()
    assert st["available"] is True
    assert st["captioned_ok"] == 2
    assert st["captioned_failed"] == 1
    assert st["clean_single"] == 2
    assert st["flagged_sft"] == 1
    assert st["flagged_lora"] == 1

    # Default captioned items
    ri = await client.get("/api/moss/items")
    assert ri.status_code == 200
    body = ri.json()
    assert body["total"] == 2
    assert body["items"][0]["uid"] == "crawler:2"  # most recent first
    assert body["items"][0]["audit_passed_sft"] is False
    assert body["items"][1]["uid"] == "crawler:1"
    assert body["items"][1]["audit_passed_lora"] is True

    # Filter: clean only
    rc = await client.get("/api/moss/items", params={"status": "clean"})
    assert rc.status_code == 200
    assert [it["uid"] for it in rc.json()["items"]] == ["crawler:1"]

    # Filter: watermark audit issue
    rw = await client.get("/api/moss/items", params={"audit_issue": "watermark"})
    assert rw.status_code == 200
    assert [it["uid"] for it in rw.json()["items"]] == ["crawler:2"]

    # Filter: failed / refused
    rf = await client.get("/api/moss/items", params={"status": "failed"})
    assert rf.status_code == 200
    assert [it["uid"] for it in rf.json()["items"]] == ["crawler:3"]

    # Search keyword
    rq = await client.get("/api/moss/items", params={"q": "red ribbon"})
    assert rq.status_code == 200
    assert [it["uid"] for it in rq.json()["items"]] == ["crawler:1"]

    # Model version filtering on both stats & items
    rs_q = await client.get("/api/moss/stats", params={"model": "qwen3.8-27b-think"})
    assert rs_q.status_code == 200
    assert rs_q.json()["captioned_ok"] == 1
    assert len(rs_q.json()["models"]) == 3  # global model counts preserved for switcher

    ri_q = await client.get("/api/moss/items", params={"model": "qwen3.8-27b-think"})
    assert ri_q.status_code == 200
    assert [it["uid"] for it in ri_q.json()["items"]] == ["crawler:2"]

    ri_g = await client.get("/api/moss/items", params={"model": "gemma-4-31b"})
    assert ri_g.status_code == 200
    assert [it["uid"] for it in ri_g.json()["items"]] == ["crawler:1"]

    # Image & thumbnail serving (allowed path)
    r_img = await client.get("/api/moss/image/crawler%3A1")
    assert r_img.status_code == 200
    r_thumb = await client.get("/api/moss/thumb/crawler%3A1")
    assert r_thumb.status_code == 200
    assert r_thumb.headers["content-type"].startswith("image/")

    # Path traversal / outside-root protection
    r_forbid = await client.get("/api/moss/image/crawler%3A3")
    assert r_forbid.status_code == 403


@pytest.mark.asyncio
async def test_moss_vlm_control_endpoints(client, monkeypatch):
    from routers import moss_dataset

    state = {"status": "running"}

    def fake_status():
        return {
            "unit": "sieve-moss-vlm-5090.service",
            "available": True,
            "state": state["status"],
            "active_state": "active" if state["status"] == "running" else "inactive",
            "sub_state": "running" if state["status"] == "running" else "dead",
            "running": state["status"] == "running",
            "stopping": state["status"] == "stopping",
            "pid": 9999 if state["status"] == "running" else None,
            "started_at": None,
            "default_model": "qwen3.8-27b-think-batch",
            "default_workers": 4,
            "rate_img_per_min": 5.8 if state["status"] == "running" else None,
            "eta_hours": 80.0 if state["status"] == "running" else None,
            "last_log_line": "",
            "log_tail": [],
        }

    def fake_pause():
        state["status"] = "stopping"
        return {**fake_status(), "action": "pausing"}

    def fake_resume(req):
        assert req.workers == 4
        state["status"] = "running"
        return {**fake_status(), "action": "resumed"}

    monkeypatch.setattr(moss_dataset, "_query_vlm_worker_status", fake_status)
    monkeypatch.setattr(moss_dataset, "_pause_vlm_worker", fake_pause)
    monkeypatch.setattr(moss_dataset, "_resume_vlm_worker", fake_resume)

    r1 = await client.get("/api/moss/vlm/status")
    assert r1.status_code == 200
    assert r1.json()["state"] == "running"

    r2 = await client.post("/api/moss/vlm/pause")
    assert r2.status_code == 200
    assert r2.json()["state"] == "stopping"

    r3 = await client.post("/api/moss/vlm/resume", json={"workers": 4})
    assert r3.status_code == 200
    assert r3.json()["state"] == "running"
