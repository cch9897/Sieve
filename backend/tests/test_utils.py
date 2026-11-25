"""Tests for pure utility functions."""

from pathlib import Path

import pytest
from fastapi import Request


def test_safe_under_crawler_valid(patch_config, tmp_crawler):
    import state

    state._ALLOWED_ROOTS = {tmp_crawler.resolve()}
    assert state._safe_under_crawler(tmp_crawler / "downloads" / "test.jpg") is True


def test_safe_under_crawler_traversal(patch_config, tmp_crawler):
    import state

    state._ALLOWED_ROOTS = {tmp_crawler.resolve()}
    assert state._safe_under_crawler(Path("/etc/passwd")) is False


def test_model_db_name_missing():
    import state

    assert state._model_db_name("nonexistent") == "nonexistent"


def test_active_model_db_name_none():
    import state

    state._active_model = None
    assert state._active_model_db_name() == ""


# ---------------------------------------------------------------------------
# HTTP Range suffix syntax (bytes=-N) regressions
# ---------------------------------------------------------------------------


def _range_request(header: str) -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/images/v.mp4",
            "headers": [(b"range", header.encode())],
            "query_string": b"",
        }
    )


@pytest.fixture()
def video_file(tmp_path):
    f = tmp_path / "v.mp4"
    f.write_bytes(bytes(range(256)) * 4)  # 1024 bytes
    return f


async def _body(resp) -> bytes:
    return b"".join([chunk async for chunk in resp.body_iterator])


@pytest.mark.asyncio
async def test_range_suffix_returns_last_n_bytes(video_file):
    from utils import _range_file_response

    resp = await _range_file_response(video_file, _range_request("bytes=-10"))
    assert resp.status_code == 206
    assert resp.headers["content-range"] == "bytes 1014-1023/1024"
    assert await _body(resp) == video_file.read_bytes()[-10:]


@pytest.mark.asyncio
async def test_range_suffix_larger_than_file_returns_whole_file(video_file):
    from utils import _range_file_response

    resp = await _range_file_response(video_file, _range_request("bytes=-5000"))
    assert resp.status_code == 206
    assert resp.headers["content-range"] == "bytes 0-1023/1024"
    assert await _body(resp) == video_file.read_bytes()


@pytest.mark.asyncio
async def test_range_suffix_zero_is_416(video_file):
    from utils import _range_file_response

    resp = await _range_file_response(video_file, _range_request("bytes=-0"))
    assert resp.status_code == 416
    assert resp.headers["content-range"] == "bytes */1024"


@pytest.mark.asyncio
async def test_range_normal_open_ended_still_works(video_file):
    from utils import _range_file_response

    resp = await _range_file_response(video_file, _range_request("bytes=0-9"))
    assert resp.status_code == 206
    assert resp.headers["content-range"] == "bytes 0-9/1024"
    assert await _body(resp) == video_file.read_bytes()[:10]

    resp2 = await _range_file_response(video_file, _range_request("bytes=1000-"))
    assert resp2.status_code == 206
    assert resp2.headers["content-range"] == "bytes 1000-1023/1024"
    assert await _body(resp2) == video_file.read_bytes()[1000:]
