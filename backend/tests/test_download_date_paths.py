"""Regression tests for date handling across both stored ``file_path`` shapes.

``images.file_path`` is stored in two shapes in the crawler database: relative
to CRAWLER_DIR (``downloads/<date>/<source>/<file>``) and absolute
(``/mnt/.../downloads/<date>/<source>/<file>``). Every date feature -- the image
list filter, the liked filter, the random liked sampler and the statistics --
has to see both shapes, and must not invent a date out of a path that carries no
``downloads/`` segment.

The rows seeded by ``dual_path_crawler`` are exactly the rows a fixed-prefix
predicate (``file_path LIKE 'downloads/<date>/%'``, ``substr(file_path, 11, 10)``)
cannot see or mis-reads: on the real database that bug hid 52,000 absolute rows
from ``/api/dates`` and ``/api/stats.by_date``.
"""

import sqlite3
from dataclasses import dataclass

import pytest
import pytest_asyncio

D1 = "2026-03-14"  # shared by one relative and one absolute row
D2 = "2026-03-15"  # absolute only
BASE_DATE = "2024-01-01"  # the three relative rows created by ``tmp_crawler``

REL_D1_ID = 10
ABS_D1_ID = 11
ABS_D2_ID = 12
NO_MARKER_ID = 13
ODD_SEGMENT_ID = 14

# Ten characters follow ``downloads/`` here, but they are not date shaped.
ODD_SEGMENT_TAIL = "backup/fil"


@dataclass(frozen=True)
class DualPathCrawler:
    """The two stored paths whose bytes the tests assert on."""

    rel_d1_path: str
    abs_d1_path: str


@pytest.fixture()
def dual_path_crawler(tmp_crawler, patch_config, monkeypatch) -> DualPathCrawler:
    """Seed absolute, marker-less and non-date paths next to ``tmp_crawler``'s rows."""
    import state

    abs_root = (patch_config / "nas_mount").resolve()
    rel_d1_path = f"downloads/{D1}/pixiv/rel_a.jpg"
    abs_d1_path = f"{abs_root}/downloads/{D1}/pixiv/abs_a.jpg"
    abs_d2_path = f"{abs_root}/downloads/{D2}/twitter/abs_b.jpg"
    # No ``downloads/`` segment at all, and its date-shaped segment starts at
    # character 10 -- the offset the date expression falls back to when the
    # marker predicate is missing (``instr`` finds nothing and returns 0), so the
    # row collides with D1 unless the marker is required.
    no_marker_path = f"/nas/raw/{D1}/scan.jpg"
    odd_segment_path = "downloads/backup/file.jpg"

    # Absolute rows live outside CRAWLER_DIR; declare their root instead of
    # weakening state._resolve_under_crawler / _safe_under_crawler.
    monkeypatch.setattr(state, "_ALLOWED_ROOTS", {*state._ALLOWED_ROOTS, abs_root})

    db = sqlite3.connect(str(tmp_crawler / "dedup.db"))
    db.executemany(
        "INSERT INTO images VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            (REL_D1_ID, "pixiv", "300", "d10", rel_d1_path, "https://pixiv.net/300", "2026-03-14 10:00:00"),
            (ABS_D1_ID, "danbooru", "301", "d11", abs_d1_path, "https://danbooru.donmai.us/301", "2026-03-14 11:00:00"),
            (ABS_D2_ID, "twitter", "302", "d12", abs_d2_path, "https://twitter.com/302", "2026-03-15 09:00:00"),
            (NO_MARKER_ID, "manual", "303", "d13", no_marker_path, "https://example.invalid/303", "2026-03-14 12:00:00"),
            (ODD_SEGMENT_ID, "pixiv", "304", "d14", odd_segment_path, "https://pixiv.net/304", "2026-03-20 08:00:00"),
        ],
    )
    db.commit()
    db.close()

    return DualPathCrawler(rel_d1_path=rel_d1_path, abs_d1_path=abs_d1_path)


@pytest.fixture()
async def liked_dual_path_crawler(client, dual_path_crawler) -> DualPathCrawler:
    """Like ``dual_path_crawler``, with verdicts that make date leaks visible.

    The D1 rows are liked, and so are liked rows on other dates and one row that
    has no ``downloads/`` segment (its date-shaped segment starts at the offset
    the date expression falls back to when the marker predicate is missing). A
    filter that drops out of the liked queries therefore returns visibly wrong
    ids instead of a smaller set.
    """
    for image_id in (1, 2, REL_D1_ID, ABS_D1_ID, ABS_D2_ID, NO_MARKER_ID):
        resp = await client.post(f"/api/labeler/{image_id}", json={"verdict": "liked"})
        assert resp.status_code == 200
    return dual_path_crawler


@pytest_asyncio.fixture(autouse=True)
async def _fresh_router_state(reset_state):
    """``conftest`` clears the image-list caches per test, but not the stats one.

    ``/api/stats`` and ``/api/dates`` are module-level TTL caches keyed on
    nothing, so a result computed against another test's temporary database
    would otherwise leak in -- and out into the rest of the suite.
    """
    import state
    from routers.stats import _get_dates_cached, _get_stats_cached

    await _get_dates_cached.cache_clear()
    await _get_stats_cached.cache_clear()
    yield
    await _get_dates_cached.cache_clear()
    await _get_stats_cached.cache_clear()
    # The lifespan cleanup in conftest never runs under ASGITransport, so the
    # pools these requests open are closed here rather than left to be garbage
    # collected after the event loop is gone.
    for attr in ("_db_pool", "_labels_pool", "_danbooru_labels_pool", "_candidates_pool"):
        pool = getattr(state, attr)
        if pool is not None:
            await pool.close()


@pytest.mark.asyncio
async def test_dates_lists_shared_date_once_and_absolute_only_date(client, dual_path_crawler):
    """A date owned only by an absolute row is listed, a shared date only once."""
    resp = await client.get("/api/dates")
    assert resp.status_code == 200
    dates = resp.json()["dates"]

    assert dates == [D2, D1, BASE_DATE]
    # Ten characters after `downloads/` that are not a date must not be reported.
    assert ODD_SEGMENT_TAIL not in dates


@pytest.mark.asyncio
async def test_stats_counts_rows_of_both_path_shapes(client, dual_path_crawler):
    """``by_date``/``by_date_source`` count both shapes and skip non-date paths."""
    resp = await client.get("/api/stats")
    assert resp.status_code == 200
    stats = resp.json()

    assert stats["by_date"] == {D2: 1, D1: 2, BASE_DATE: 3}
    assert stats["by_date_source"] == {
        D2: {"twitter": 1},
        D1: {"pixiv": 1, "danbooru": 1},
        BASE_DATE: {"pixiv": 2, "danbooru": 1},
    }

    # Every date-bearing row is counted exactly once...
    assert sum(stats["by_date"].values()) == 6
    # ...and the two rows without a `downloads/<date>/` segment are the only
    # ones left out, so a partial regression cannot hide in the remainder.
    assert stats["total"] - sum(stats["by_date"].values()) == 2


@pytest.mark.asyncio
async def test_images_date_filter_returns_both_path_shapes_with_paging(client, dual_path_crawler):
    """``/api/images?date=`` returns the relative and absolute rows of that date."""
    data = (await client.get("/api/images", params={"date": D1, "per_page": 2})).json()
    assert [img["id"] for img in data["images"]] == [ABS_D1_ID, REL_D1_ID]
    assert (data["total"], data["pages"]) == (2, 1)

    first = (await client.get("/api/images", params={"date": D1, "page": 1, "per_page": 1})).json()
    second = (await client.get("/api/images", params={"date": D1, "page": 2, "per_page": 1})).json()
    assert (first["total"], first["pages"]) == (2, 2)
    assert [img["id"] for img in first["images"]] == [ABS_D1_ID]
    assert [img["id"] for img in second["images"]] == [REL_D1_ID]


@pytest.mark.asyncio
async def test_images_date_filter_matches_absolute_only_date(client, dual_path_crawler):
    """A date that only absolute rows carry is still listable."""
    data = (await client.get("/api/images", params={"date": D2, "per_page": 2})).json()
    assert [img["id"] for img in data["images"]] == [ABS_D2_ID]
    assert (data["total"], data["pages"]) == (1, 1)
    assert data["images"][0]["date"] == D2


@pytest.mark.asyncio
async def test_liked_date_filter_returns_both_path_shapes(client, liked_dual_path_crawler):
    """``/api/liked?date=`` sees both shapes and still narrows the whole set."""
    unfiltered = (await client.get("/api/liked")).json()
    assert unfiltered["total"] == 6

    data = (await client.get("/api/liked", params={"date": D1, "per_page": 2})).json()
    assert [img["id"] for img in data["images"]] == [ABS_D1_ID, REL_D1_ID]
    assert (data["total"], data["pages"]) == (2, 1)

    paged = (await client.get("/api/liked", params={"date": D1, "page": 1, "per_page": 1})).json()
    assert (paged["total"], paged["pages"]) == (2, 2)


@pytest.mark.asyncio
async def test_liked_random_date_filter_holds_in_every_sampler_query(client, liked_dual_path_crawler):
    """The random sampler only samples the requested date.

    It counts, then scans forward from a random id, then wraps around, so a date
    predicate that leaks out of any one of those queries surfaces here.
    """
    data = (await client.get("/api/liked/random", params={"date": D1, "count": 5})).json()
    assert data["total"] == 2
    assert {img["id"] for img in data["images"]} == {ABS_D1_ID, REL_D1_ID}
    assert all(img["date"] == D1 for img in data["images"])


@pytest.mark.asyncio
async def test_date_filter_narrows_within_source_filter(client, dual_path_crawler):
    """The date predicate composes with the existing source filter."""
    danbooru = (await client.get("/api/images", params={"source": "danbooru"})).json()
    assert (danbooru["total"], [img["id"] for img in danbooru["images"]]) == (2, [ABS_D1_ID, 3])

    narrowed = (await client.get("/api/images", params={"date": D1, "source": "danbooru"})).json()
    assert narrowed["total"] == 1
    assert [img["id"] for img in narrowed["images"]] == [ABS_D1_ID]

    pixiv = (await client.get("/api/images", params={"date": D1, "source": "pixiv"})).json()
    assert pixiv["total"] == 1
    assert [img["id"] for img in pixiv["images"]] == [REL_D1_ID]


@pytest.mark.asyncio
async def test_unknown_date_returns_empty_page(client, liked_dual_path_crawler):
    """A date with no rows must not fall back to the whole library."""
    missing = "1999-01-01"

    listed = (await client.get("/api/images", params={"date": missing, "per_page": 2})).json()
    assert listed["images"] == []
    assert (listed["total"], listed["pages"]) == (0, 0)

    liked = (await client.get("/api/liked", params={"date": missing})).json()
    assert liked["images"] == []
    assert (liked["total"], liked["pages"]) == (0, 0)

    assert missing not in (await client.get("/api/dates")).json()["dates"]


@pytest.mark.asyncio
async def test_row_without_downloads_segment_is_not_matched_by_any_date(client, dual_path_crawler):
    """Dates are only read after a ``downloads/`` marker, never from an offset."""
    dates = (await client.get("/api/dates")).json()["dates"]
    assert dates

    for date in dates:
        data = (await client.get("/api/images", params={"date": date})).json()
        assert NO_MARKER_ID not in {img["id"] for img in data["images"]}

    # It is an ordinary library row, just not date addressable.
    listed = (await client.get("/api/images")).json()
    assert listed["total"] == 8
    assert NO_MARKER_ID in {img["id"] for img in listed["images"]}


@pytest.mark.asyncio
async def test_image_detail_reports_date_and_subfolder_for_both_shapes(client, dual_path_crawler):
    """Relative and absolute rows of one layout agree, and paths are not rewritten."""
    relative = (await client.get(f"/api/images/{REL_D1_ID}")).json()
    absolute = (await client.get(f"/api/images/{ABS_D1_ID}")).json()

    assert relative["file_path"] == dual_path_crawler.rel_d1_path
    assert absolute["file_path"] == dual_path_crawler.abs_d1_path

    assert relative["date"] == absolute["date"] == D1
    # `pixiv` follows the date in both paths -- not a directory of the absolute
    # path's own prefix (which would be `nas_mount` here).
    assert relative["subfolder"] == absolute["subfolder"] == "pixiv"


@pytest.mark.asyncio
async def test_dates_and_stats_agree_with_image_list_totals(client, dual_path_crawler):
    """Every listed date has the same row count in `/api/dates`, `/api/stats` and `/api/images`."""
    dates = (await client.get("/api/dates")).json()["dates"]
    by_date = (await client.get("/api/stats")).json()["by_date"]
    assert set(by_date) == set(dates)

    for date in dates:
        listed = (await client.get("/api/images", params={"date": date, "per_page": 1})).json()
        assert listed["total"] == by_date[date]
