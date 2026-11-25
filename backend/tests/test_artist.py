"""Tests for the artist-pool router hardening.

Covers: safe artist dir names, streaming ingest size cap, sha256 duplicate /
concurrent-race handling, candidates/next total_labeled contract, malformed
phash tolerance, atomic thumbnails, and temp-file streaming export.
"""

import asyncio
import sqlite3
import struct
import zipfile
import zlib
from io import BytesIO

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

AUTH = {"Authorization": "Bearer test-token"}


def _make_png() -> bytes:
    raw = b"\x00\xff\xff\xff"
    compressed = zlib.compress(raw)
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)

    def chunk(t: bytes, d: bytes) -> bytes:
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", compressed) + chunk(b"IEND", b"")


@pytest_asyncio.fixture()
async def artist_client(patch_config, reset_state, monkeypatch, tmp_path):
    import config
    import state
    from database import _init_artist_images_db
    from routers import artist as artist_mod

    db_path = tmp_path / "artist_images.db"
    storage = tmp_path / "artist_storage"
    storage.mkdir()
    monkeypatch.setattr(config, "ARTIST_IMAGES_DB_PATH", db_path)
    monkeypatch.setattr(config, "ARTIST_STORAGE_DIR", storage)
    # The router did `from config import ...` at import time — patch its own
    # bindings too (same pattern as conftest.patch_config).
    monkeypatch.setattr(artist_mod, "ARTIST_IMAGES_DB_PATH", db_path)
    monkeypatch.setattr(artist_mod, "ARTIST_STORAGE_DIR", storage)
    monkeypatch.setattr(artist_mod, "ARTIST_INGEST_TOKEN", "test-token")
    _init_artist_images_db()

    app = FastAPI()
    app.include_router(artist_mod.router)
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac
    if state._artist_images_pool is not None:
        await state._artist_images_pool.close()
        state._artist_images_pool = None


async def _ingest(client, png: bytes | None = None, *, artist="test_artist", source="pixiv", source_id="1"):
    return await client.post(
        "/api/artist/ingest?phash=0",
        files={"file": ("x.png", png if png is not None else _make_png(), "image/png")},
        data={"artist": artist, "source": source, "source_id": source_id},
        headers=AUTH,
    )


# ---------------------------------------------------------------------------
# _safe_artist_dir
# ---------------------------------------------------------------------------


def test_safe_artist_dir_rejects_dot_segments():
    from routers.artist import _safe_artist_dir

    for bad in (".", "..", "", "   ", "a/b", "a\\b", "x" * 200):
        assert _safe_artist_dir(bad) == "misc", bad
    assert _safe_artist_dir("ok_name(1)") == "ok_name(1)"
    assert _safe_artist_dir("  spaced  ") == "spaced"  # strip() then valid
    assert _safe_artist_dir("a b") == "misc"  # inner space fails the regex


# ---------------------------------------------------------------------------
# Ingest auth / size cap / dedup
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_ingest_requires_token(artist_client):
    resp = await artist_client.post(
        "/api/artist/ingest",
        files={"file": ("x.png", _make_png(), "image/png")},
        data={"artist": "a"},
    )
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_ingest_oversize_stream_rejected_413(artist_client, monkeypatch):
    from routers import artist as artist_mod

    monkeypatch.setattr(artist_mod, "MAX_INGEST_BYTES", 16)
    resp = await _ingest(artist_client, png=b"\x89PNG\r\n\x1a\n" + b"x" * 100)
    assert resp.status_code == 413


@pytest.mark.asyncio
async def test_ingest_duplicate_sha256(artist_client):
    r1 = await _ingest(artist_client, source_id="1")
    assert r1.status_code == 200
    assert r1.json()["status"] == "inserted"
    r2 = await _ingest(artist_client, source_id="2")  # same bytes, different source_id
    assert r2.status_code == 200
    body = r2.json()
    assert body["status"] == "duplicate"
    assert body["reason"] == "sha256"
    assert body["id"] == r1.json()["id"]


@pytest.mark.asyncio
async def test_ingest_concurrent_same_sha(artist_client, tmp_path):
    """Racing ingests of identical bytes: exactly one insert, one duplicate,
    one DB row, and the destination file must survive (never deleted by the
    loser of the UNIQUE race)."""
    r1, r2 = await asyncio.gather(_ingest(artist_client), _ingest(artist_client))
    assert r1.status_code == 200 and r2.status_code == 200
    statuses = sorted([r1.json()["status"], r2.json()["status"]])
    assert statuses == ["duplicate", "inserted"]

    conn = sqlite3.connect(str(tmp_path / "artist_images.db"))
    try:
        rows = conn.execute("SELECT id, file_path FROM images").fetchall()
    finally:
        conn.close()
    assert len(rows) == 1
    stored = tmp_path / "artist_storage" / rows[0][1]
    assert stored.exists()
    assert stored.read_bytes() == _make_png()


# ---------------------------------------------------------------------------
# candidates/next contract: total_labeled always present
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_candidates_next_returns_total_labeled(artist_client, tmp_path):
    conn = sqlite3.connect(str(tmp_path / "artist_images.db"))
    try:
        conn.execute("INSERT INTO images (sha256, file_path, artist, source_id) VALUES ('s1', 'a/s1.png', 'a', '1')")
        conn.execute("INSERT INTO images (sha256, file_path, artist, source_id) VALUES ('s2', 'a/s2.png', 'a', '2')")
        conn.execute("INSERT INTO labels (image_id, verdict) VALUES (1, 'liked')")
        conn.commit()
    finally:
        conn.close()

    # No scores yet -> image=None branch must still carry total_labeled.
    resp = await artist_client.get("/api/artist/candidates/next")
    assert resp.status_code == 200
    data = resp.json()
    assert data["image"] is None
    assert data["total_labeled"] == 1

    # Score the unlabeled image under the empty (no active model) db_name.
    conn = sqlite3.connect(str(tmp_path / "artist_images.db"))
    try:
        conn.execute("INSERT INTO vision_scores (image_id, model_name, score) VALUES (2, '', 0.9)")
        conn.commit()
    finally:
        conn.close()

    resp2 = await artist_client.get("/api/artist/candidates/next")
    data2 = resp2.json()
    assert data2["image"] is not None
    assert data2["image"]["id"] == 2
    assert data2["total_labeled"] == 1


# ---------------------------------------------------------------------------
# Malformed phash tolerance
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_pool_phash_load_skips_malformed_rows(artist_client, tmp_path):
    import state
    from routers import artist as artist_mod

    conn = sqlite3.connect(str(tmp_path / "artist_images.db"))
    try:
        conn.execute("INSERT INTO images (sha256, phash, file_path, source_id) VALUES ('s1', 'zz', 'a/s1.png', '1')")
        conn.execute("INSERT INTO images (sha256, phash, file_path, source_id) VALUES ('s2', ?, 'a/s2.png', '2')", ("a" * 63,))
        conn.execute("INSERT INTO images (sha256, phash, file_path, source_id) VALUES ('s3', ?, 'a/s3.png', '3')", ("ab" * 32,))
        conn.commit()
    finally:
        conn.close()

    artist_mod._pool_phash_load()  # must not raise on the dirty rows
    assert state._pool_phash_matrix is not None
    assert state._pool_phash_matrix.shape == (1, 256)


@pytest.mark.asyncio
async def test_main_phash_load_skips_malformed_rows(artist_client, tmp_crawler):
    import state
    from routers import artist as artist_mod

    conn = sqlite3.connect(str(tmp_crawler / "dedup.db"))
    try:
        conn.execute("UPDATE images SET phash = 'garbage' WHERE id = 1")
        conn.execute("UPDATE images SET phash = ? WHERE id = 2", ("cd" * 32,))
        conn.commit()
    finally:
        conn.close()

    artist_mod._load_main_phashes()  # must not raise
    assert state._phash_matrix is not None
    assert state._phash_matrix.shape == (1, 256)


# ---------------------------------------------------------------------------
# Thumbnails: atomic publish, no tmp residue
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_thumb_generated_atomically(artist_client, tmp_path):
    r = await _ingest(artist_client)
    image_id = r.json()["id"]
    resp = await artist_client.get(f"/api/artist/thumb/{image_id}")
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "image/webp"
    thumbs_dir = tmp_path / "artist_storage" / ".thumbs"
    assert not list(thumbs_dir.rglob("*.tmp"))


# ---------------------------------------------------------------------------
# Streaming export: valid zip, sanitized filename, no temp residue
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_export_streams_zip_and_cleans_temp(artist_client, tmp_path, monkeypatch):
    import export_utils

    zipdir = tmp_path / "ziptmp"
    zipdir.mkdir()
    real = export_utils.tempfile.NamedTemporaryFile
    monkeypatch.setattr(
        export_utils.tempfile,
        "NamedTemporaryFile",
        lambda **kw: real(dir=str(zipdir), **{k: v for k, v in kw.items() if k != "dir"}),
    )

    r = await _ingest(artist_client)
    image_id = r.json()["id"]
    resp = await artist_client.post(f"/api/artist/labeler/{image_id}", json={"verdict": "liked"})
    assert resp.status_code == 200

    exp = await artist_client.get("/api/artist/labeler/export")
    assert exp.status_code == 200
    assert exp.headers["content-type"] == "application/zip"
    assert 'filename="artist_liked_1.zip"' in exp.headers["content-disposition"]

    with zipfile.ZipFile(BytesIO(exp.content)) as zf:
        names = zf.namelist()
        assert f"test_artist/{image_id}.png" in names
        assert "metadata.json" in names
        assert zf.read(f"test_artist/{image_id}.png") == _make_png()

    # Stream fully consumed -> temp archive unlinked.
    assert list(zipdir.iterdir()) == []


@pytest.mark.asyncio
async def test_export_empty_pool_404(artist_client):
    resp = await artist_client.get("/api/artist/labeler/export")
    assert resp.status_code == 404
