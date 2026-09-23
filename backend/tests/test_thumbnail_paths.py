"""Regression tests for /api/thumb cache keys on absolute DB paths.

The cache key used to be ``state.THUMBS_DIR / file_path``. For the ~52k rows
whose ``file_path`` is absolute, pathlib discards the left operand, so the
"cache key" WAS the original file: the endpoint served multi-MB originals as
thumbnails. These tests pin the fixed contract through the HTTP endpoint:

* absolute sources are keyed by a digest under ``THUMBS_DIR/_absolute``
* relative sources keep the historical ``THUMBS_DIR/<file_path>`` layout, so
  caches written before the fix still hit
* sources are never read from or written to *as* the cache
* unresolvable / out-of-root paths still 404 and leave no cache entry

``state._ALLOWED_ROOTS`` is ``{tmp_crawler}``, so servable absolute sources must
live inside the crawler dir; ``sources["outside"]`` deliberately does not.
"""

from __future__ import annotations

import hashlib
import io
from pathlib import Path
from urllib.parse import quote

import pytest
from PIL import Image

import state

WIDE_ABS_REL = "downloads/2024-01-01/pixiv/wide_abs.jpg"  # 1600x1200
TALL_ABS_REL = "downloads/2024-01-01/pixiv/tall_abs.jpg"  # 1200x1800
WIDE_REL_REL = "downloads/2024-01-01/pixiv/wide_rel.jpg"  # 1600x1200
NARROW_ABS_REL = "downloads/2024-01-01/pixiv/narrow_abs.png"  # 100x80
OUTSIDE_REL = "outside/wide_outside.jpg"  # under tmp_path, outside the crawler dir


def _image_bytes(size: tuple[int, int], color: tuple[int, int, int], fmt: str = "JPEG") -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color=color).save(buf, fmt)
    return buf.getvalue()


def _write_image(path: Path, size: tuple[int, int], fmt: str = "JPEG", color=(200, 30, 90)) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(_image_bytes(size, color, fmt))


def _decode_size(data: bytes) -> tuple[int, int]:
    with Image.open(io.BytesIO(data)) as img:
        return img.size


def _thumb_url(source: Path) -> str:
    """URL for an absolute DB path (route prefix + leading slash = double slash)."""
    return f"/api/thumb/{quote(str(source), safe='/')}"


def _files_under(root: Path) -> set[str]:
    if not root.exists():
        return set()
    return {str(p.relative_to(root)) for p in root.rglob("*") if p.is_file() or p.is_symlink()}


def _absolute_cache_files() -> list[Path]:
    root = state.THUMBS_DIR / "_absolute"
    if not root.exists():
        return []
    return sorted(p for p in root.rglob("*") if p.is_file() or p.is_symlink())


def _fingerprint(paths: list[Path]) -> dict[Path, tuple[int, int, str]]:
    out: dict[Path, tuple[int, int, str]] = {}
    for path in paths:
        st = path.stat()
        out[path] = (st.st_size, st.st_mtime_ns, hashlib.sha256(path.read_bytes()).hexdigest())
    return out


def _assert_sources_untouched(fingerprint: dict[Path, tuple[int, int, str]]) -> None:
    """Sources must be byte-identical and not touched: the old bug cached *onto* them."""
    assert _fingerprint(list(fingerprint)) == fingerprint


@pytest.fixture()
def sources(client, tmp_crawler, tmp_path):
    """Real image sources (wide/narrow, absolute/relative rows) plus a fingerprint.

    ``client`` is requested first so the app lifespan has created THUMBS_DIR and
    ``state._ALLOWED_ROOTS`` points at ``tmp_crawler``.
    """
    crawler = tmp_crawler
    _write_image(crawler / WIDE_ABS_REL, (1600, 1200))
    _write_image(crawler / TALL_ABS_REL, (1200, 1800))
    _write_image(crawler / WIDE_REL_REL, (1600, 1200))
    _write_image(crawler / NARROW_ABS_REL, (100, 80), "PNG")
    _write_image(tmp_path / OUTSIDE_REL, (1600, 1200))

    sources = {
        "wide_abs": crawler / WIDE_ABS_REL,
        "tall_abs": crawler / TALL_ABS_REL,
        "wide_rel": crawler / WIDE_REL_REL,
        "narrow_abs": crawler / NARROW_ABS_REL,
        "outside": tmp_path / OUTSIDE_REL,
    }
    sources["fingerprint"] = _fingerprint(
        [
            sources["wide_abs"],
            sources["tall_abs"],
            sources["wide_rel"],
            sources["narrow_abs"],
            sources["outside"],
        ]
    )
    return sources


@pytest.mark.asyncio
async def test_absolute_source_is_downscaled_into_its_own_cache_entry(client, sources):
    """An absolute-path source must be thumbnailed, not served as its own "cache".

    Pre-fix, ``THUMBS_DIR / "/abs/path.jpg"`` is just "/abs/path.jpg", so the
    cache lookup hit the original and returned 6 MB originals as thumbnails.
    """
    source = sources["wide_abs"]
    source_bytes = source.read_bytes()

    resp = await client.get(_thumb_url(source))
    assert resp.status_code == 200
    assert resp.content != source_bytes
    assert _decode_size(resp.content) == (600, 450)  # 1600x1200 actually resized

    caches = _absolute_cache_files()
    assert len(caches) == 1
    cache = caches[0]
    assert cache != source
    assert cache.resolve() != source.resolve()
    assert cache.read_bytes() == resp.content  # served bytes are that cache entry's bytes

    # Warm request: served from the cache, not regenerated from the source.
    before = cache.stat()
    warm = await client.get(_thumb_url(source))
    assert warm.status_code == 200
    assert warm.content == resp.content
    after = cache.stat()
    assert (after.st_mtime_ns, after.st_size) == (before.st_mtime_ns, before.st_size)
    assert _absolute_cache_files() == caches

    # The warm path really reads that entry: a poisoned cache must be echoed
    # back instead of being re-rendered (catches per-request key instability).
    sentinel = _image_bytes((21, 21), (0, 200, 0))
    cache.write_bytes(sentinel)
    poisoned = await client.get(_thumb_url(source))
    assert poisoned.status_code == 200
    assert poisoned.content == sentinel

    _assert_sources_untouched(sources["fingerprint"])


@pytest.mark.asyncio
async def test_relative_source_keeps_historical_cache_layout(client, sources):
    """Relative DB paths must keep THUMBS_DIR/<file_path> — old caches still hit."""
    source = sources["wide_rel"]
    source_bytes = source.read_bytes()
    legacy_key = state.THUMBS_DIR / WIDE_REL_REL

    resp = await client.get(f"/api/thumb/{WIDE_REL_REL}")
    assert resp.status_code == 200
    assert resp.content != source_bytes
    assert _decode_size(resp.content) == (600, 450)
    assert legacy_key.is_file()
    assert legacy_key.read_bytes() == resp.content
    assert _absolute_cache_files() == []  # relative paths must not take the digest branch

    before = legacy_key.stat()
    warm = await client.get(f"/api/thumb/{WIDE_REL_REL}")
    assert warm.content == resp.content
    after = legacy_key.stat()
    assert (after.st_mtime_ns, after.st_size) == (before.st_mtime_ns, before.st_size)

    # A thumbnail written by the pre-fix layout (same path) must still be served.
    sentinel = _image_bytes((21, 21), (0, 0, 200))
    legacy_key.write_bytes(sentinel)
    poisoned = await client.get(f"/api/thumb/{WIDE_REL_REL}")
    assert poisoned.status_code == 200
    assert poisoned.content == sentinel

    _assert_sources_untouched(sources["fingerprint"])


@pytest.mark.asyncio
async def test_narrow_absolute_source_served_as_is(client, sources):
    """Sources at/below the 600px target are served unmodified by design."""
    source = sources["narrow_abs"]
    source_bytes = source.read_bytes()
    assert _decode_size(source_bytes) == (100, 80)

    resp = await client.get(_thumb_url(source))
    assert resp.status_code == 200
    assert resp.content == source_bytes  # byte-identical: no lossy re-encode

    caches = _absolute_cache_files()
    assert len(caches) == 1
    cache = caches[0]
    # The cache entry points at the source; the source itself is not the cache.
    assert cache.is_symlink()
    assert cache.resolve() == source.resolve()
    assert cache != source

    _assert_sources_untouched(sources["fingerprint"])


@pytest.mark.asyncio
async def test_rejected_paths_404_and_create_no_cache_entry(client, sources):
    """Missing and out-of-root paths must not be served, and must not be cached."""
    outside = sources["outside"]
    outside_bytes = outside.read_bytes()
    before = _files_under(state.THUMBS_DIR)

    urls = [
        # Not a file at all.
        "/api/thumb/downloads/2024-01-01/pixiv/does_not_exist.jpg",
        # ../ traversal to an image that really exists, just outside the roots.
        "/api/thumb/%2e%2e%2foutside%2fwide_outside.jpg",
        # Same file addressed by its absolute path.
        _thumb_url(outside),
    ]
    for url in urls:
        resp = await client.get(url)
        assert resp.status_code == 404, url
        # "File not found" is the resolver's rejection, not a routing miss.
        assert resp.json()["detail"] == "File not found", url
        assert resp.content != outside_bytes, url

    assert _files_under(state.THUMBS_DIR) == before
    _assert_sources_untouched(sources["fingerprint"])


@pytest.mark.asyncio
async def test_two_absolute_sources_get_distinct_cache_entries(client, sources):
    """Each absolute source keys to its own entry — no aliasing between sources."""
    wide = sources["wide_abs"]
    tall = sources["tall_abs"]

    wide_resp = await client.get(_thumb_url(wide))
    tall_resp = await client.get(_thumb_url(tall))
    assert wide_resp.status_code == 200
    assert tall_resp.status_code == 200

    # Each response is a thumbnail of its OWN source, not a cross-wired cache hit.
    assert _decode_size(wide_resp.content) == (600, 450)  # from 1600x1200
    assert _decode_size(tall_resp.content) == (600, 900)  # from 1200x1800
    assert wide_resp.content != tall_resp.content

    caches = _absolute_cache_files()
    assert len(caches) == 2
    assert {c.read_bytes() for c in caches} == {wide_resp.content, tall_resp.content}

    _assert_sources_untouched(sources["fingerprint"])
