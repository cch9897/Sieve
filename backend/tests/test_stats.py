"""Tests for /api/stats, /api/dates, /api/sources endpoints."""

import pytest
import pytest_asyncio


@pytest_asyncio.fixture(autouse=True)
async def _fresh_router_state(reset_state):
    """Keep the module-level stats TTL caches cold and release the db pools.

    ``conftest``'s app fixture clears the image-list caches per test but not
    these, so a result computed against another test file's temporary database
    would otherwise leak in (and back out). The lifespan cleanup in conftest
    never runs under ASGITransport either, so the pools are closed here instead
    of being garbage collected after the event loop is gone.
    """
    import state
    from routers.stats import _get_dates_cached, _get_stats_cached

    await _get_dates_cached.cache_clear()
    await _get_stats_cached.cache_clear()
    yield
    await _get_dates_cached.cache_clear()
    await _get_stats_cached.cache_clear()
    for attr in ("_db_pool", "_labels_pool", "_danbooru_labels_pool", "_candidates_pool"):
        pool = getattr(state, attr)
        if pool is not None:
            await pool.close()


@pytest.mark.asyncio
async def test_get_stats(client):
    resp = await client.get("/api/stats")
    assert resp.status_code == 200
    data = resp.json()
    assert data["total"] == 3
    assert data["by_source"]["pixiv"] == 2
    assert data["by_source"]["danbooru"] == 1
    # Every fixture row is a relative `downloads/2024-01-01/...` path.
    assert data["by_date"] == {"2024-01-01": 3}


@pytest.mark.asyncio
async def test_get_dates(client):
    resp = await client.get("/api/dates")
    assert resp.status_code == 200
    assert resp.json()["dates"] == ["2024-01-01"]


@pytest.mark.asyncio
async def test_get_sources(client):
    resp = await client.get("/api/sources")
    assert resp.status_code == 200
    data = resp.json()
    assert "sources" in data
    sources = set(data["sources"])
    assert "pixiv" in sources
    assert "danbooru" in sources
    assert data["counts"]["pixiv"] == 2
