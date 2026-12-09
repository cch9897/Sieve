"""Tests for backend/routers/comfyui.py: local & LAN endpoint config, URL validation,
built-in and custom ComfyUI workflows, image upload, generation, job polling, and view proxy.
"""

from __future__ import annotations

import json

import httpx
import pytest

from routers import comfyui


def _mock_client_factory(handler):
    """Return a replacement for comfyui._make_comfy_client using httpx.MockTransport."""
    transport = httpx.MockTransport(handler)

    def _factory(timeout: float = 15.0) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=transport, timeout=timeout)

    return _factory


@pytest.mark.asyncio
async def test_comfyui_default_config_and_lan_endpoints(client):
    resp = await client.get("/api/comfyui/config")
    assert resp.status_code == 200
    data = resp.json()
    assert data["active_endpoint_id"] == "local"
    assert len(data["endpoints"]) == 1
    assert data["endpoints"][0]["url"] == "http://127.0.0.1:8188"
    assert data["endpoints"][0]["scope"] == "local"
    assert len(data["builtin_workflows"]) == 4

    # Add LAN IP, Tailscale IP, and LAN hostname endpoints (scheme auto-prepended)
    update = await client.post(
        "/api/comfyui/config",
        json={
            "active_endpoint_id": "lan_5090",
            "endpoints": [
                {"id": "local", "name": "本机", "url": "http://127.0.0.1:8188"},
                {"id": "lan_5090", "name": "内网 5090", "url": "192.168.1.50:8188/"},
                {"id": "ts_node", "name": "Tailscale 节点", "url": "http://100.64.0.12:8188"},
                {"id": "host_node", "name": "GPU 主机", "url": "gpu-server:8188"},
            ],
            "default_checkpoint": "illustrious_v1.safetensors",
        },
    )
    assert update.status_code == 200
    updated = update.json()
    assert updated["active_endpoint_id"] == "lan_5090"
    by_id = {ep["id"]: ep for ep in updated["endpoints"]}
    assert by_id["lan_5090"]["url"] == "http://192.168.1.50:8188"
    assert by_id["lan_5090"]["scope"] == "lan"
    assert by_id["ts_node"]["scope"] == "lan"
    assert by_id["host_node"]["url"] == "http://gpu-server:8188"
    assert by_id["host_node"]["scope"] == "lan"

    # Reload from persisted disk config
    resp2 = await client.get("/api/comfyui/config")
    assert resp2.status_code == 200
    assert resp2.json()["active_endpoint_id"] == "lan_5090"
    assert resp2.json()["default_checkpoint"] == "illustrious_v1.safetensors"


@pytest.mark.asyncio
async def test_comfyui_url_validation_rejects_bad_urls(client):
    for bad_url in [
        "file:///etc/passwd",
        "http://169.254.169.254/latest/meta-data",
        "http://metadata.google.internal:8188",
        "http://user:pass@192.168.1.10:8188",
        "http://192.168.1.10:8188/?foo=bar",
        "http://192.168.1.10:99999",
    ]:
        resp = await client.post(
            "/api/comfyui/config",
            json={"endpoints": [{"id": "bad", "name": "Bad", "url": bad_url}]},
        )
        assert resp.status_code == 400, f"expected 400 for {bad_url}, got {resp.status_code}"


@pytest.mark.asyncio
async def test_comfyui_test_connection_and_models_on_lan(client, monkeypatch):
    await client.post(
        "/api/comfyui/config",
        json={
            "active_endpoint_id": "lan1",
            "endpoints": [
                {"id": "local", "name": "本机", "url": "http://127.0.0.1:8188"},
                {"id": "lan1", "name": "内网工作站", "url": "http://192.168.10.88:8188"},
            ],
        },
    )

    seen_hosts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_hosts.append(f"{request.url.host}:{request.url.port}")
        if request.url.path == "/system_stats":
            return httpx.Response(
                200,
                json={
                    "system": {"comfyui_version": "0.3.20"},
                    "devices": [
                        {
                            "name": "NVIDIA RTX 5090",
                            "vram_total": 32 * 1024**3,
                            "vram_free": 28 * 1024**3,
                        }
                    ],
                },
            )
        if request.url.path == "/queue":
            return httpx.Response(200, json={"queue_running": [["1", "abc"]], "queue_pending": []})
        if request.url.path == "/object_info/CheckpointLoaderSimple":
            return httpx.Response(
                200,
                json={
                    "CheckpointLoaderSimple": {
                        "input": {"required": {"ckpt_name": [["illustrious.safetensors", "noobai.safetensors"]]}}
                    }
                },
            )
        if request.url.path == "/object_info/KSampler":
            return httpx.Response(
                200,
                json={
                    "KSampler": {
                        "input": {
                            "required": {
                                "sampler_name": [["euler", "euler_ancestral", "dpmpp_2m"]],
                                "scheduler": [["normal", "karras"]],
                            }
                        }
                    }
                },
            )
        if request.url.path == "/object_info/UpscaleModelLoader":
            return httpx.Response(
                200,
                json={
                    "UpscaleModelLoader": {
                        "input": {"required": {"model_name": [["4x-UltraSharp.pth"]]}}
                    }
                },
            )
        return httpx.Response(404)

    monkeypatch.setattr(comfyui, "_make_comfy_client", _mock_client_factory(handler))

    test_resp = await client.post("/api/comfyui/test", json={"endpoint_id": "lan1"})
    assert test_resp.status_code == 200
    tdata = test_resp.json()
    assert tdata["ok"] is True
    assert tdata["url"] == "http://192.168.10.88:8188"
    assert tdata["scope"] == "lan"
    assert tdata["device_name"] == "NVIDIA RTX 5090"
    assert tdata["vram_total_mb"] == 32768
    assert tdata["queue_running"] == 1

    models_resp = await client.get("/api/comfyui/models?endpoint_id=lan1")
    assert models_resp.status_code == 200
    mdata = models_resp.json()
    assert mdata["ok"] is True
    assert mdata["checkpoints"] == ["illustrious.safetensors", "noobai.safetensors"]
    assert mdata["upscale_models"] == ["4x-UltraSharp.pth"]
    assert all(h == "192.168.10.88:8188" for h in seen_hosts)


@pytest.mark.asyncio
async def test_comfyui_img2img_upload_generate_poll_and_view(client, monkeypatch):
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/upload/image":
            captured["uploaded"] = True
            return httpx.Response(200, json={"name": "sieve_uploaded_test1.jpg", "subfolder": ""})
        if request.url.path == "/prompt":
            body = json.loads(request.content)
            captured["prompt_payload"] = body
            return httpx.Response(200, json={"prompt_id": "pid-001"})
        if request.url.path == "/history/pid-001":
            return httpx.Response(
                200,
                json={
                    "pid-001": {
                        "status": {"status_str": "success", "completed": True},
                        "outputs": {
                            "8": {
                                "images": [
                                    {"filename": "sieve_img2img_00001_.png", "subfolder": "", "type": "output"}
                                ]
                            }
                        },
                    }
                },
            )
        if request.url.path == "/queue":
            return httpx.Response(200, json={"queue_running": [], "queue_pending": []})
        if request.url.path == "/view":
            return httpx.Response(200, content=b"\x89PNG\r\n\x1a\nfakepng", headers={"content-type": "image/png"})
        return httpx.Response(404)

    monkeypatch.setattr(comfyui, "_make_comfy_client", _mock_client_factory(handler))

    gen_resp = await client.post(
        "/api/comfyui/generate",
        json={
            "workflow_id": "img2img",
            "prompt": "1girl, silver hair, sunset",
            "checkpoint": "illustrious.safetensors",
            "steps": 24,
            "cfg": 6.5,
            "denoise": 0.5,
            "seed": 42,
            "batch_size": 2,
            "image_source": {"kind": "crawler", "file_path": "downloads/2024-01-01/pixiv/test1.jpg"},
            "source_label": "Pixiv · 100",
        },
    )
    assert gen_resp.status_code == 200
    job = gen_resp.json()
    assert job["prompt_id"] == "pid-001"
    assert job["uploaded_image"] == "sieve_uploaded_test1.jpg"
    assert captured["uploaded"] is True
    graph = captured["prompt_payload"]["prompt"]
    assert graph["4"]["inputs"]["image"] == "sieve_uploaded_test1.jpg"
    assert graph["9"]["class_type"] == "RepeatLatentBatch"
    assert graph["9"]["inputs"]["amount"] == 2
    assert graph["6"]["inputs"]["seed"] == 42
    assert graph["6"]["inputs"]["denoise"] == 0.5

    # Poll job -> completed with view_url
    poll_resp = await client.get("/api/comfyui/jobs/pid-001")
    assert poll_resp.status_code == 200
    polled = poll_resp.json()
    assert polled["status"] == "completed"
    assert len(polled["outputs"]) == 1
    view_url = polled["outputs"][0]["view_url"]
    assert view_url.startswith("/api/comfyui/view?")

    # Proxy view image
    view_resp = await client.get(view_url)
    assert view_resp.status_code == 200
    assert view_resp.content.startswith(b"\x89PNG")

    # Path traversal in /view rejected
    bad_view = await client.get("/api/comfyui/view?filename=../secret.png")
    assert bad_view.status_code == 400


@pytest.mark.asyncio
async def test_comfyui_custom_workflow_crud_and_placeholders(client, monkeypatch):
    # Reject UI-format workflow (contains nodes array)
    bad = await client.post(
        "/api/comfyui/workflows",
        json={
            "name": "Bad UI format",
            "mode": "txt2img",
            "workflow_json": {"nodes": [{"id": 1, "type": "KSampler"}], "links": []},
        },
    )
    assert bad.status_code == 400

    # Save valid API-format custom workflow with placeholders
    custom_wf = {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "{{checkpoint}}"}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": "best quality, {{prompt}}", "clip": ["1", 1]}},
        "3": {"class_type": "LoadImage", "inputs": {"image": "old.png"}},
        "4": {
            "class_type": "KSampler",
            "inputs": {
                "seed": "{{seed}}",
                "steps": "{{steps}}",
                "cfg": "{{cfg}}",
                "denoise": "{{denoise}}",
            },
        },
    }
    save_resp = await client.post(
        "/api/comfyui/workflows",
        json={
            "name": "My Flux Style",
            "description": "Custom API workflow",
            "mode": "img2img",
            "auto_patch": True,
            "workflow_json": custom_wf,
        },
    )
    assert save_resp.status_code == 200
    wf = save_resp.json()["workflow"]
    wf_id = wf["id"]
    assert wf["requires_image"] is True
    assert set(wf["meta"]["placeholders"]) == {"checkpoint", "prompt", "seed", "steps", "cfg", "denoise"}

    submitted_graph = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/upload/image":
            return httpx.Response(200, json={"name": "uploaded_custom.jpg", "subfolder": ""})
        if request.url.path == "/prompt":
            submitted_graph.update(json.loads(request.content)["prompt"])
            return httpx.Response(200, json={"prompt_id": "pid-custom"})
        return httpx.Response(404)

    monkeypatch.setattr(comfyui, "_make_comfy_client", _mock_client_factory(handler))

    gen = await client.post(
        "/api/comfyui/generate",
        json={
            "workflow_id": wf_id,
            "prompt": "blue sky",
            "checkpoint": "my_model.safetensors",
            "seed": 12345,
            "steps": 30,
            "cfg": 5.5,
            "denoise": 0.45,
            "image_source": {"kind": "crawler", "file_path": "downloads/2024-01-01/pixiv/test1.jpg"},
        },
    )
    assert gen.status_code == 200
    assert submitted_graph["1"]["inputs"]["ckpt_name"] == "my_model.safetensors"
    assert submitted_graph["2"]["inputs"]["text"] == "best quality, blue sky"
    # Auto-patched LoadImage even though {{image}} wasn't written
    assert submitted_graph["3"]["inputs"]["image"] == "uploaded_custom.jpg"
    # Numeric placeholders preserve int/float types
    assert submitted_graph["4"]["inputs"]["seed"] == 12345
    assert submitted_graph["4"]["inputs"]["steps"] == 30
    assert submitted_graph["4"]["inputs"]["cfg"] == 5.5
    assert submitted_graph["4"]["inputs"]["denoise"] == 0.45

    # Delete custom workflow
    del_resp = await client.delete(f"/api/comfyui/workflows/{wf_id}")
    assert del_resp.status_code == 200
    assert del_resp.json()["deleted"] == wf_id

    # Cannot delete built-in workflow
    del_builtin = await client.delete("/api/comfyui/workflows/img2img")
    assert del_builtin.status_code == 400


@pytest.mark.asyncio
async def test_comfyui_rejects_crawler_path_traversal(client, monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"prompt_id": "should-not-happen"})

    monkeypatch.setattr(comfyui, "_make_comfy_client", _mock_client_factory(handler))

    resp = await client.post(
        "/api/comfyui/generate",
        json={
            "workflow_id": "img2img",
            "checkpoint": "m.safetensors",
            "image_source": {"kind": "crawler", "file_path": "../../etc/passwd"},
        },
    )
    assert resp.status_code == 404
