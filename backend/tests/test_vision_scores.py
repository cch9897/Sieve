"""Tests for /api/vision-scores endpoints with empty labels.db."""

import sqlite3

import pytest


@pytest.mark.asyncio
async def test_vision_scores_stats_empty(client):
    """Empty vision_scores table — no models, zero counts."""
    resp = await client.get("/api/vision-scores/stats")
    assert resp.status_code == 200
    data = resp.json()
    assert data["total_scored"] == 0
    assert data["models"] == {}
    assert data["model_name"] is None


@pytest.mark.asyncio
async def test_vision_scores_stats_specific_model_empty(client):
    """Filter by model when no scores exist — should return zero shape."""
    resp = await client.get("/api/vision-scores/stats", params={"model": "nonexistent"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["total_scored"] == 0
    assert data["model_name"] == "nonexistent"
    assert "distribution" in data


@pytest.mark.asyncio
async def test_vision_scores_compare_no_scores(client):
    """compare endpoint for an image with no scores returns empty dict."""
    resp = await client.get("/api/vision-scores/compare", params={"image_id": 1})
    assert resp.status_code == 200
    data = resp.json()
    assert data["image_id"] == 1
    assert data["scores"] == {}


@pytest.mark.asyncio
async def test_vision_scores_compare_stats_empty(client):
    """compare-stats with empty DB returns empty models dict."""
    resp = await client.get("/api/vision-scores/compare-stats")
    assert resp.status_code == 200
    data = resp.json()
    assert data["models"] == {}


@pytest.mark.asyncio
async def test_vision_scores_stats_with_seeded_data(client, patch_config):
    """Seed labels.db with vision scores; verify aggregations."""
    import config

    conn = sqlite3.connect(str(config.LABELS_DB_PATH))
    conn.executemany(
        "INSERT INTO vision_scores (image_id, model_name, score) VALUES (?, ?, ?)",
        [(1, "modelA", 0.85), (2, "modelA", 0.45), (1, "modelB", 0.95)],
    )
    conn.commit()
    conn.close()

    # Query specific model — bypasses the @ttl_cache because key differs from earlier tests
    resp = await client.get("/api/vision-scores/stats", params={"model": "modelA"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["total_scored"] == 2
    assert data["model_name"] == "modelA"

    resp = await client.get("/api/vision-scores/compare", params={"image_id": 1})
    data = resp.json()
    assert set(data["scores"].keys()) == {"modelA", "modelB"}


@pytest.mark.asyncio
async def test_vision_scores_zero_is_not_null(client, patch_config):
    """A legitimate 0.0 score must be reported as 0.0, not null (falsy bug)."""
    import config
    from routers.vision_scores import _vision_scores_stats_cached

    await _vision_scores_stats_cached.cache_clear()

    conn = sqlite3.connect(str(config.LABELS_DB_PATH))
    conn.executemany(
        "INSERT INTO vision_scores (image_id, model_name, score) VALUES (?, ?, ?)",
        [(1, "zeroModel", 0.0), (2, "zeroModel", 0.0)],
    )
    conn.commit()
    conn.close()

    resp = await client.get("/api/vision-scores/stats", params={"model": "zeroModel"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["avg_score"] == 0.0
    assert data["min_score"] == 0.0
    assert data["max_score"] == 0.0

    resp2 = await client.get("/api/vision-scores/stats")
    assert resp2.json()["models"]["zeroModel"]["avg_score"] == 0.0
    assert resp2.json()["models"]["zeroModel"]["min_score"] == 0.0

    resp3 = await client.get("/api/vision-scores/compare-stats")
    m = resp3.json()["models"]["zeroModel"]
    assert m["avg_score"] == 0.0 and m["min_score"] == 0.0 and m["max_score"] == 0.0
