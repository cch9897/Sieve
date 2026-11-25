"""ext validation for the DanbooruFinder media proxy routes.

Invalid extensions must be refused with 400 before any upstream request;
valid ones stream through unchanged (mocked upstream, no live network).
"""

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

ROUTES = (
    "/api/danbooru/preview/1001.{ext}",
    "/api/danbooru/thumbnail/1001.{ext}",
    "/api/danbooru/video_preview/1001.{ext}",
)


@pytest_asyncio.fixture()
async def proxy_client(patch_config, reset_state):
    import state
    from routers import danbooru_proxy

    app = FastAPI()
    app.include_router(danbooru_proxy.router)
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac
    if state._danbooru_client is not None:
        await state._danbooru_client.aclose()
        state._danbooru_client = None


@pytest.mark.asyncio
@pytest.mark.parametrize("bad_ext", ["jpg%00", "a" * 9, "j%20pg", "png~", "jpg%22"])
async def test_invalid_ext_rejected_400(proxy_client, bad_ext):
    for route in ROUTES:
        resp = await proxy_client.get(route.format(ext=bad_ext))
        assert resp.status_code == 400, (route, bad_ext, resp.status_code)
        assert resp.json()["detail"] == "invalid extension"


@pytest.mark.asyncio
@pytest.mark.parametrize("bad_ext", ["png.exe", "jpg%2F.."])
async def test_structurally_invalid_ext_never_reaches_upstream(proxy_client, bad_ext):
    """Extra dots / encoded slashes are already refused by routing/validation
    (422/404) — they must never produce a 200 proxy response."""
    for route in ROUTES:
        resp = await proxy_client.get(route.format(ext=bad_ext))
        assert resp.status_code in (400, 404, 422), (route, bad_ext, resp.status_code)


@pytest.mark.asyncio
async def test_valid_ext_streams_upstream(proxy_client):
    import state

    def _handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/thumbnail/1001.jpg"
        return httpx.Response(200, content=b"fake-webp-bytes")

    state._danbooru_client = httpx.AsyncClient(
        base_url="http://danbooru-mock", transport=httpx.MockTransport(_handler)
    )
    resp = await proxy_client.get("/api/danbooru/thumbnail/1001.jpg")
    assert resp.status_code == 200
    assert resp.content == b"fake-webp-bytes"
