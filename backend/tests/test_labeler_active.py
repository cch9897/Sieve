"""Tests for active-learning strategy + pairwise comparison endpoints."""

import sqlite3

import pytest

import config
import state


def _seed_scores(rows, model="activeModel"):
    conn = sqlite3.connect(str(config.LABELS_DB_PATH))
    conn.executemany(
        "INSERT INTO vision_scores (image_id, model_name, score) VALUES (?, ?, ?)",
        [(i, model, s) for i, s in rows],
    )
    conn.commit()
    conn.close()


@pytest.fixture()
def active_model(monkeypatch):
    """Point state at a fake active model whose DB name matches seeded scores."""
    monkeypatch.setattr(state, "_active_model", "k1")
    monkeypatch.setattr(state, "_models", {"k1": {"model_name": "activeModel", "model_class": "timm"}})
    yield
    # conftest reset_state restores pools; _active_model/_models restored by monkeypatch


@pytest.mark.asyncio
async def test_labeler_next_random_strategy_default(client):
    resp = await client.get("/api/labeler/next")
    assert resp.status_code == 200
    data = resp.json()
    assert data["strategy"] == "random"


@pytest.mark.asyncio
async def test_labeler_next_uncertain_picks_borderline(client, patch_config, active_model):
    # Three unlabeled images: ids 1,2,3 with scores 0.9, 0.49, 0.1.
    # Uncertain strategy should strongly prefer id=2 (closest to 0.5).
    _seed_scores([(1, 0.9), (2, 0.49), (3, 0.1)])
    picked = set()
    for _ in range(10):
        resp = await client.get("/api/labeler/next", params={"strategy": "uncertain"})
        assert resp.status_code == 200
        img = resp.json()["image"]
        assert img is not None
        picked.add(img["id"])
    # With 80% exploit probability, id=2 must show up; deterministic fallback
    # (random) may add others, but the borderline case dominates.
    assert 2 in picked


@pytest.mark.asyncio
async def test_labeler_next_uncertain_without_scores_falls_back(client, active_model):
    # No vision scores seeded → graceful fallback, still returns an image
    resp = await client.get("/api/labeler/next", params={"strategy": "uncertain"})
    assert resp.status_code == 200
    assert resp.json()["image"] is not None


@pytest.mark.asyncio
async def test_labeler_next_bad_strategy_rejected(client):
    resp = await client.get("/api/labeler/next", params={"strategy": "bogus"})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_pair_flow(client, patch_config, active_model):
    _seed_scores([(1, 0.55), (2, 0.52), (3, 0.1)])

    resp = await client.get("/api/labeler/pair/next")
    assert resp.status_code == 200
    data = resp.json()
    assert data["pair"] is not None, data.get("detail")
    a, b = data["pair"]["a"], data["pair"]["b"]
    assert a["id"] != b["id"]
    # disliked images are excluded — none labeled yet, all eligible
    assert {a["id"], b["id"]} <= {1, 2, 3}

    # Submit a verdict: a beats b
    resp = await client.post("/api/labeler/pair", json={"winner_id": a["id"], "loser_id": b["id"]})
    assert resp.status_code == 200

    resp = await client.get("/api/labeler/pair/next")
    assert resp.json()["total_pairs"] == 1

    # Same id both sides → 400
    resp = await client.post("/api/labeler/pair", json={"winner_id": a["id"], "loser_id": a["id"]})
    assert resp.status_code == 400

    # Undo
    resp = await client.delete("/api/labeler/pair/last")
    assert resp.status_code == 200
    assert resp.json()["deleted"] is True
    resp = await client.get("/api/labeler/pair/next")
    assert resp.json()["total_pairs"] == 0


@pytest.mark.asyncio
async def test_pair_excludes_disliked(client, patch_config, active_model):
    _seed_scores([(1, 0.55), (2, 0.52), (3, 0.53)])
    # Dislike image 3 → it must never appear in a pair
    await client.post("/api/labeler/3", json={"verdict": "disliked"})
    for _ in range(8):
        resp = await client.get("/api/labeler/pair/next")
        pair = resp.json()["pair"]
        assert pair is not None
        assert 3 not in (pair["a"]["id"], pair["b"]["id"])
