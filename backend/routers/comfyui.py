"""ComfyUI integration router: local + LAN endpoints, built-in & custom workflows,
image upload, generation submission, live job polling, and output image proxy.
"""

from __future__ import annotations

import asyncio
import copy
import ipaddress
import json
import logging
import mimetypes
import os
import random
import re
import tempfile
import time
import uuid
import zipfile
from io import BytesIO
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote, urlencode, urlparse

import httpx
from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

import config
import state
from database import get_danbooru_client

logger = logging.getLogger(__name__)

router = APIRouter()

DEFAULT_NEGATIVE_PROMPT = (
    "lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, "
    "fewer digits, cropped, worst quality, low quality, normal quality, "
    "jpeg artifacts, signature, watermark, username, blurry"
)

MAX_UPLOAD_IMAGE_BYTES = 50 * 1024 * 1024  # 50 MiB
MAX_TRACKED_JOBS = 50
MAX_CUSTOM_WORKFLOWS = 50
MAX_ENDPOINTS = 20

_PLACEHOLDER_RE = re.compile(r"\{\{([a-zA-Z0-9_]+)\}\}")
_EXACT_PLACEHOLDER_RE = re.compile(r"^\{\{([a-zA-Z0-9_]+)\}\}$")
_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
_SAFE_VIEW_TYPE = {"output", "temp", "input"}

_BLOCKED_HOSTS = frozenset(
    {
        "metadata.google.internal",
        "metadata.goog",
        "metadata",
    }
)

_NUMERIC_INT_PLACEHOLDERS = frozenset({"seed", "steps", "width", "height", "batch_size"})
_NUMERIC_FLOAT_PLACEHOLDERS = frozenset({"cfg", "denoise", "upscale_by"})

BUILTIN_WORKFLOWS: list[dict[str, Any]] = [
    {
        "id": "img2img",
        "name": "图生图重绘",
        "description": "上传当前图片到 ComfyUI，结合提示词按重绘幅度进行风格重绘或变体生成",
        "mode": "img2img",
        "builtin": True,
        "requires_image": True,
        "defaults": {
            "steps": 24,
            "cfg": 6.5,
            "denoise": 0.55,
            "sampler": "euler_ancestral",
            "scheduler": "normal",
            "batch_size": 1,
        },
    },
    {
        "id": "txt2img",
        "name": "同标签文生图",
        "description": "使用当前图片的标签或 VLM 描述作为提示词，从零生成全新图像",
        "mode": "txt2img",
        "builtin": True,
        "requires_image": False,
        "defaults": {
            "steps": 28,
            "cfg": 6.5,
            "denoise": 1.0,
            "width": 832,
            "height": 1216,
            "sampler": "euler_ancestral",
            "scheduler": "normal",
            "batch_size": 1,
        },
    },
    {
        "id": "upscale_refine",
        "name": "高清放大重绘",
        "description": "将图片按倍率缩放后进行低重绘幅度细节精修（无需额外自定义节点）",
        "mode": "img2img",
        "builtin": True,
        "requires_image": True,
        "defaults": {
            "steps": 20,
            "cfg": 6.0,
            "denoise": 0.35,
            "upscale_by": 1.5,
            "sampler": "dpmpp_2m",
            "scheduler": "karras",
            "batch_size": 1,
        },
    },
    {
        "id": "model_upscale",
        "name": "超分模型放大",
        "description": "使用 ComfyUI 内置超分模型（如 RealESRGAN / 4x-UltraSharp）直接无损放大图片",
        "mode": "upscale",
        "builtin": True,
        "requires_image": True,
        "defaults": {
            "upscale_model": "",
        },
    },
]

_BUILTIN_WORKFLOW_MAP = {w["id"]: w for w in BUILTIN_WORKFLOWS}


# ---------------------------------------------------------------------------
# HTTP client factory (easy to monkeypatch in tests)
# ---------------------------------------------------------------------------


def _make_comfy_client(timeout: float = 15.0) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=timeout, follow_redirects=False)


# ---------------------------------------------------------------------------
# URL validation & LAN/local classification
# ---------------------------------------------------------------------------


def _normalize_comfyui_url(raw: str) -> str:
    """Validate and normalize a ComfyUI server URL (supports localhost and LAN addresses)."""
    text = (raw or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="ComfyUI 地址不能为空")
    if any(ch.isspace() for ch in text):
        raise HTTPException(status_code=400, detail="ComfyUI 地址不能包含空白字符")
    if "://" not in text:
        text = f"http://{text}"
    parsed = urlparse(text)
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(status_code=400, detail="仅支持 http:// 或 https:// 地址")
    if parsed.username or parsed.password:
        raise HTTPException(status_code=400, detail="地址中不支持内嵌账号密码")
    if parsed.query or parsed.fragment:
        raise HTTPException(status_code=400, detail="地址不能包含查询参数或锚点")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise HTTPException(status_code=400, detail="无效的主机名或 IP 地址")
    if host in _BLOCKED_HOSTS:
        raise HTTPException(status_code=400, detail="不允许访问云元数据地址")

    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None

    if ip is not None:
        if ip.is_link_local or ip.is_multicast or ip.is_unspecified:
            raise HTTPException(status_code=400, detail="不允许使用链路本地或保留 IP 地址")
        if str(ip) in ("169.254.169.254", "169.254.170.2", "fd00:ec2::254"):
            raise HTTPException(status_code=400, detail="不允许访问云元数据地址")

    try:
        port = parsed.port
    except ValueError:
        raise HTTPException(status_code=400, detail="端口号无效")
    if port is not None and not (1 <= port <= 65535):
        raise HTTPException(status_code=400, detail="端口号必须在 1-65535 之间")

    path = parsed.path.rstrip("/")
    if path and not re.fullmatch(r"/[a-zA-Z0-9._/-]*", path):
        raise HTTPException(status_code=400, detail="地址路径包含非法字符")

    netloc = parsed.netloc.rstrip("/")
    return f"{parsed.scheme}://{netloc}{path}"


def _classify_endpoint_scope(url: str) -> Literal["local", "lan", "remote"]:
    parsed = urlparse(url)
    host = (parsed.hostname or "").strip().lower()
    if host in ("localhost", "127.0.0.1", "::1"):
        return "local"
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_loopback:
            return "local"
        if ip.is_private:
            return "lan"
        # Tailscale / CGNAT (100.64.0.0/10)
        if isinstance(ip, ipaddress.IPv4Address) and ip in ipaddress.ip_network("100.64.0.0/10"):
            return "lan"
        return "remote"
    except ValueError:
        if "." not in host or host.endswith((".local", ".lan", ".internal", ".home", ".ts.net")):
            return "lan"
        return "remote"


# ---------------------------------------------------------------------------
# Config persistence
# ---------------------------------------------------------------------------


def _default_config() -> dict[str, Any]:
    default_url = config.COMFYUI_URL or "http://127.0.0.1:8188"
    try:
        default_url = _normalize_comfyui_url(default_url)
    except HTTPException:
        default_url = "http://127.0.0.1:8188"
    return {
        "active_endpoint_id": "local",
        "endpoints": [
            {
                "id": "local",
                "name": "本机 ComfyUI",
                "url": default_url,
            }
        ],
        "default_workflow_id": "img2img",
        "default_checkpoint": "",
        "default_upscale_model": "",
        "default_negative_prompt": DEFAULT_NEGATIVE_PROMPT,
        "workflows": [],
    }


def _enrich_endpoint(ep: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": str(ep["id"]),
        "name": str(ep.get("name") or ep["id"]),
        "url": str(ep["url"]),
        "scope": _classify_endpoint_scope(str(ep["url"])),
    }


def _load_comfyui_config() -> dict[str, Any]:
    defaults = _default_config()
    with state._comfyui_config_lock:
        cfg_path = config.COMFYUI_CONFIG_PATH
        if not cfg_path.exists():
            return defaults
        try:
            raw = json.loads(cfg_path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                return defaults
            merged = {**defaults, **raw}
            endpoints = merged.get("endpoints")
            if not isinstance(endpoints, list) or not endpoints:
                merged["endpoints"] = defaults["endpoints"]
            else:
                cleaned = []
                seen_ids: set[str] = set()
                for ep in endpoints:
                    if not isinstance(ep, dict) or not ep.get("url"):
                        continue
                    eid = str(ep.get("id") or "").strip()
                    if not eid or eid in seen_ids:
                        continue
                    seen_ids.add(eid)
                    cleaned.append(
                        {
                            "id": eid,
                            "name": str(ep.get("name") or eid).strip()[:64],
                            "url": str(ep["url"]).strip().rstrip("/"),
                        }
                    )
                merged["endpoints"] = cleaned or defaults["endpoints"]

            ep_ids = {ep["id"] for ep in merged["endpoints"]}
            if merged.get("active_endpoint_id") not in ep_ids:
                merged["active_endpoint_id"] = merged["endpoints"][0]["id"]

            if not isinstance(merged.get("workflows"), list):
                merged["workflows"] = []
            return merged
        except Exception as e:
            logger.warning("[comfyui] Failed to load config %s: %s", cfg_path, e)
            return defaults


def _save_comfyui_config(cfg: dict[str, Any]) -> None:
    with state._comfyui_config_lock:
        cfg_path = config.COMFYUI_CONFIG_PATH
        cfg_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_name: str | None = None
        try:
            fd, tmp_name = tempfile.mkstemp(dir=str(cfg_path.parent), suffix=".tmp")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(cfg, f, indent=2, ensure_ascii=False)
            os.replace(tmp_name, cfg_path)
            tmp_name = None
        finally:
            if tmp_name is not None:
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass


def _resolve_endpoint(
    cfg: dict[str, Any],
    endpoint_id: str | None = None,
    url_override: str | None = None,
) -> tuple[str, str]:
    """Return (endpoint_id, normalized_url)."""
    if url_override:
        normalized = _normalize_comfyui_url(url_override)
        for ep in cfg["endpoints"]:
            if ep["url"].rstrip("/") == normalized:
                return ep["id"], normalized
        return "custom", normalized

    target_id = endpoint_id or cfg.get("active_endpoint_id")
    for ep in cfg["endpoints"]:
        if ep["id"] == target_id:
            return ep["id"], _normalize_comfyui_url(ep["url"])
    if endpoint_id:
        raise HTTPException(status_code=404, detail=f"未找到 ComfyUI 服务器: {endpoint_id}")
    ep0 = cfg["endpoints"][0]
    return ep0["id"], _normalize_comfyui_url(ep0["url"])


# ---------------------------------------------------------------------------
# Workflow inspection & building
# ---------------------------------------------------------------------------


def _inspect_workflow_json(wf: Any) -> dict[str, Any]:
    if not isinstance(wf, dict) or not wf:
        raise HTTPException(status_code=400, detail="工作流 JSON 必须是非空对象（ComfyUI API 格式）")
    if "nodes" in wf and isinstance(wf["nodes"], list) and not any(
        isinstance(v, dict) and "class_type" in v for v in wf.values()
    ):
        raise HTTPException(
            status_code=400,
            detail="检测到前端编辑态工作流格式（含 nodes 数组）。请在 ComfyUI 中开启 Dev Mode 后使用「Save (API Format)」导出 API 格式 JSON。",
        )

    placeholders: set[str] = set()
    has_load_image = False
    has_ksampler = False
    node_count = 0

    def _scan_val(val: Any) -> None:
        if isinstance(val, str):
            for m in _PLACEHOLDER_RE.finditer(val):
                placeholders.add(m.group(1))
        elif isinstance(val, list):
            for item in val:
                _scan_val(item)
        elif isinstance(val, dict):
            for v in val.values():
                _scan_val(v)

    for node_id, node in wf.items():
        if not isinstance(node, dict) or not isinstance(node.get("class_type"), str):
            raise HTTPException(
                status_code=400,
                detail=f"节点 {node_id!r} 缺少 class_type 字段，请确认导出的是 ComfyUI API 格式 JSON",
            )
        node_count += 1
        ctype = node["class_type"]
        if ctype == "LoadImage":
            has_load_image = True
        if ctype in ("KSampler", "KSamplerAdvanced", "RandomNoise", "SamplerCustom"):
            has_ksampler = True
        _scan_val(node.get("inputs", {}))

    return {
        "node_count": node_count,
        "placeholders": sorted(placeholders),
        "has_load_image": has_load_image,
        "has_ksampler": has_ksampler,
    }


def _build_builtin_workflow(
    workflow_id: str,
    *,
    prompt: str,
    negative_prompt: str,
    checkpoint: str,
    upscale_model: str,
    uploaded_image: str | None,
    seed: int,
    steps: int,
    cfg_scale: float,
    denoise: float,
    width: int,
    height: int,
    sampler: str,
    scheduler: str,
    batch_size: int,
    upscale_by: float,
) -> dict[str, Any]:
    if workflow_id == "model_upscale":
        if not uploaded_image:
            raise HTTPException(status_code=400, detail="超分模型放大工作流需要源图片")
        if not upscale_model:
            raise HTTPException(status_code=400, detail="请先在 ComfyUI 中安装并选择一个超分模型（Upscale Model）")
        return {
            "1": {
                "class_type": "UpscaleModelLoader",
                "inputs": {"model_name": upscale_model},
            },
            "2": {
                "class_type": "LoadImage",
                "inputs": {"image": uploaded_image},
            },
            "3": {
                "class_type": "ImageUpscaleWithModel",
                "inputs": {
                    "upscale_model": ["1", 0],
                    "image": ["2", 0],
                },
            },
            "4": {
                "class_type": "SaveImage",
                "inputs": {
                    "filename_prefix": "sieve_upscale",
                    "images": ["3", 0],
                },
            },
        }

    if not checkpoint:
        raise HTTPException(status_code=400, detail="请选择一个 Checkpoint 模型（或先测试连接自动拉取模型列表）")

    if workflow_id == "txt2img":
        return {
            "1": {
                "class_type": "CheckpointLoaderSimple",
                "inputs": {"ckpt_name": checkpoint},
            },
            "2": {
                "class_type": "CLIPTextEncode",
                "inputs": {"text": prompt, "clip": ["1", 1]},
            },
            "3": {
                "class_type": "CLIPTextEncode",
                "inputs": {"text": negative_prompt, "clip": ["1", 1]},
            },
            "4": {
                "class_type": "EmptyLatentImage",
                "inputs": {
                    "width": width,
                    "height": height,
                    "batch_size": batch_size,
                },
            },
            "5": {
                "class_type": "KSampler",
                "inputs": {
                    "seed": seed,
                    "steps": steps,
                    "cfg": cfg_scale,
                    "sampler_name": sampler,
                    "scheduler": scheduler,
                    "denoise": 1.0,
                    "model": ["1", 0],
                    "positive": ["2", 0],
                    "negative": ["3", 0],
                    "latent_image": ["4", 0],
                },
            },
            "6": {
                "class_type": "VAEDecode",
                "inputs": {"samples": ["5", 0], "vae": ["1", 2]},
            },
            "7": {
                "class_type": "SaveImage",
                "inputs": {
                    "filename_prefix": "sieve_txt2img",
                    "images": ["6", 0],
                },
            },
        }

    if workflow_id == "img2img":
        if not uploaded_image:
            raise HTTPException(status_code=400, detail="图生图重绘工作流需要源图片")
        wf: dict[str, Any] = {
            "1": {
                "class_type": "CheckpointLoaderSimple",
                "inputs": {"ckpt_name": checkpoint},
            },
            "2": {
                "class_type": "CLIPTextEncode",
                "inputs": {"text": prompt, "clip": ["1", 1]},
            },
            "3": {
                "class_type": "CLIPTextEncode",
                "inputs": {"text": negative_prompt, "clip": ["1", 1]},
            },
            "4": {
                "class_type": "LoadImage",
                "inputs": {"image": uploaded_image},
            },
            "5": {
                "class_type": "VAEEncode",
                "inputs": {"pixels": ["4", 0], "vae": ["1", 2]},
            },
        }
        latent_ref: list[Any] = ["5", 0]
        if batch_size > 1:
            wf["9"] = {
                "class_type": "RepeatLatentBatch",
                "inputs": {"samples": ["5", 0], "amount": batch_size},
            }
            latent_ref = ["9", 0]
        wf["6"] = {
            "class_type": "KSampler",
            "inputs": {
                "seed": seed,
                "steps": steps,
                "cfg": cfg_scale,
                "sampler_name": sampler,
                "scheduler": scheduler,
                "denoise": denoise,
                "model": ["1", 0],
                "positive": ["2", 0],
                "negative": ["3", 0],
                "latent_image": latent_ref,
            },
        }
        wf["7"] = {
            "class_type": "VAEDecode",
            "inputs": {"samples": ["6", 0], "vae": ["1", 2]},
        }
        wf["8"] = {
            "class_type": "SaveImage",
            "inputs": {
                "filename_prefix": "sieve_img2img",
                "images": ["7", 0],
            },
        }
        return wf

    if workflow_id == "upscale_refine":
        if not uploaded_image:
            raise HTTPException(status_code=400, detail="高清放大重绘工作流需要源图片")
        wf = {
            "1": {
                "class_type": "CheckpointLoaderSimple",
                "inputs": {"ckpt_name": checkpoint},
            },
            "2": {
                "class_type": "CLIPTextEncode",
                "inputs": {"text": prompt, "clip": ["1", 1]},
            },
            "3": {
                "class_type": "CLIPTextEncode",
                "inputs": {"text": negative_prompt, "clip": ["1", 1]},
            },
            "4": {
                "class_type": "LoadImage",
                "inputs": {"image": uploaded_image},
            },
            "5": {
                "class_type": "ImageScaleBy",
                "inputs": {
                    "image": ["4", 0],
                    "upscale_method": "lanczos",
                    "scale_by": upscale_by,
                },
            },
            "6": {
                "class_type": "VAEEncode",
                "inputs": {"pixels": ["5", 0], "vae": ["1", 2]},
            },
            "7": {
                "class_type": "KSampler",
                "inputs": {
                    "seed": seed,
                    "steps": steps,
                    "cfg": cfg_scale,
                    "sampler_name": sampler,
                    "scheduler": scheduler,
                    "denoise": denoise,
                    "model": ["1", 0],
                    "positive": ["2", 0],
                    "negative": ["3", 0],
                    "latent_image": ["6", 0],
                },
            },
            "8": {
                "class_type": "VAEDecode",
                "inputs": {"samples": ["7", 0], "vae": ["1", 2]},
            },
            "9": {
                "class_type": "SaveImage",
                "inputs": {
                    "filename_prefix": "sieve_hires",
                    "images": ["8", 0],
                },
            },
        }
        return wf

    raise HTTPException(status_code=404, detail=f"未知内置工作流: {workflow_id}")


def _render_custom_workflow(
    template: dict[str, Any],
    *,
    substitutions: dict[str, Any],
    uploaded_image: str | None,
    auto_patch: bool,
    randomize_seed: bool,
) -> dict[str, Any]:
    """Deep-copy a custom ComfyUI API workflow, substitute {{placeholders}}, and optionally auto-patch."""
    rendered = copy.deepcopy(template)
    found_placeholders: set[str] = set()

    def _replace(val: Any) -> Any:
        if isinstance(val, str):
            exact = _EXACT_PLACEHOLDER_RE.fullmatch(val.strip())
            if exact:
                key = exact.group(1)
                if key in substitutions:
                    found_placeholders.add(key)
                    raw_v = substitutions[key]
                    if key in _NUMERIC_INT_PLACEHOLDERS:
                        return int(raw_v)
                    if key in _NUMERIC_FLOAT_PLACEHOLDERS:
                        return float(raw_v)
                    return raw_v

            def _sub_match(m: re.Match[str]) -> str:
                key = m.group(1)
                if key in substitutions:
                    found_placeholders.add(key)
                    return str(substitutions[key])
                return m.group(0)

            return _PLACEHOLDER_RE.sub(_sub_match, val)
        if isinstance(val, list):
            return [_replace(item) for item in val]
        if isinstance(val, dict):
            return {k: _replace(v) for k, v in val.items()}
        return val

    rendered = _replace(rendered)

    if auto_patch:
        patched_image = False
        for node in rendered.values():
            if not isinstance(node, dict):
                continue
            ctype = node.get("class_type")
            inputs = node.get("inputs")
            if not isinstance(inputs, dict):
                continue
            if (
                not patched_image
                and "image" not in found_placeholders
                and uploaded_image
                and ctype == "LoadImage"
                and isinstance(inputs.get("image"), str)
            ):
                inputs["image"] = uploaded_image
                patched_image = True
            if "seed" not in found_placeholders and randomize_seed:
                if ctype in ("KSampler", "SamplerCustom") and isinstance(inputs.get("seed"), int):
                    inputs["seed"] = int(substitutions["seed"])
                elif ctype in ("KSamplerAdvanced", "RandomNoise") and isinstance(inputs.get("noise_seed"), int):
                    inputs["noise_seed"] = int(substitutions["seed"])

    return rendered


# ---------------------------------------------------------------------------
# Safe image loading from Sieve's own data sources
# ---------------------------------------------------------------------------


class ImageSourceRef(BaseModel):
    kind: Literal["crawler", "artist", "moss", "danbooru"]
    file_path: str | None = None
    artist_image_id: int | None = None
    moss_uid: str | None = None
    danbooru_id: int | None = None
    ext: str | None = None


def _normalize_image_bytes_for_comfy(data: bytes, filename: str) -> tuple[bytes, str, str]:
    """Ensure uploaded image bytes are in a ComfyUI LoadImage-friendly format."""
    if len(data) > MAX_UPLOAD_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="源图片过大，超过 50MB 限制")

    ext = Path(filename).suffix.lower()
    # Ugoira zip archive: extract first frame
    if ext == ".zip":
        try:
            with zipfile.ZipFile(BytesIO(data)) as zf:
                names = sorted(
                    n for n in zf.namelist() if Path(n).suffix.lower() in (".jpg", ".jpeg", ".png", ".webp")
                )
                if not names:
                    raise HTTPException(status_code=400, detail="动图压缩包中未找到图像帧")
                frame_bytes = zf.read(names[0])
                frame_ext = Path(names[0]).suffix.lower()
                mime = mimetypes.guess_type(names[0])[0] or "image/jpeg"
                return frame_bytes, f"{Path(filename).stem}_frame0{frame_ext}", mime
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"无法读取动图首帧: {e}")

    # Convert exotic formats (e.g. avif) to PNG via Pillow
    if ext in (".avif", ".bmp", ".tif", ".tiff"):
        try:
            from PIL import Image

            with Image.open(BytesIO(data)) as im:
                buf = BytesIO()
                im.convert("RGBA" if "A" in im.getbands() else "RGB").save(buf, format="PNG")
                return buf.getvalue(), f"{Path(filename).stem}.png", "image/png"
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"图片格式转换失败: {e}")

    mime = mimetypes.guess_type(filename)[0] or "image/png"
    safe_name = re.sub(r"[^a-zA-Z0-9._-]", "_", Path(filename).name) or "sieve_input.png"
    return data, safe_name, mime


async def _load_source_image_bytes(src: ImageSourceRef) -> tuple[bytes, str, str]:
    if src.kind == "crawler":
        if not src.file_path:
            raise HTTPException(status_code=400, detail="缺少 crawler 图片路径")
        rel = src.file_path
        if rel.startswith("/images/"):
            rel = rel[len("/images/") :]
        full_path = await asyncio.to_thread(state._resolve_under_crawler, rel)
        if full_path is None:
            raise HTTPException(status_code=404, detail="找不到指定的图库文件")
        data = await asyncio.to_thread(full_path.read_bytes)
        return await asyncio.to_thread(_normalize_image_bytes_for_comfy, data, full_path.name)

    if src.kind == "artist":
        if src.artist_image_id is None:
            raise HTTPException(status_code=400, detail="缺少画师池图片 ID")
        from routers.artist import _get_image_row, _resolve_under_storage

        row = await _get_image_row(src.artist_image_id)
        path = await asyncio.to_thread(_resolve_under_storage, row["file_path"])
        if not await asyncio.to_thread(path.exists):
            raise HTTPException(status_code=404, detail="画师池图片文件不存在")
        data = await asyncio.to_thread(path.read_bytes)
        return await asyncio.to_thread(_normalize_image_bytes_for_comfy, data, path.name)

    if src.kind == "moss":
        if not src.moss_uid:
            raise HTTPException(status_code=400, detail="缺少 MOSS 图片 UID")
        from routers.moss_dataset import _lookup_image_path

        path = await asyncio.to_thread(_lookup_image_path, src.moss_uid)
        data = await asyncio.to_thread(path.read_bytes)
        return await asyncio.to_thread(_normalize_image_bytes_for_comfy, data, path.name)

    if src.kind == "danbooru":
        if src.danbooru_id is None or not src.ext:
            raise HTTPException(status_code=400, detail="缺少 Danbooru 图片 ID 或扩展名")
        from routers.danbooru_proxy import _validate_ext

        _validate_ext(src.ext)
        client = get_danbooru_client()
        try:
            resp = await client.get(f"/preview/{src.danbooru_id}.{src.ext}")
            if resp.status_code != 200:
                raise HTTPException(status_code=502, detail=f"获取 Danbooru 图片失败: HTTP {resp.status_code}")
            data = resp.content
        except HTTPException:
            raise
        except httpx.HTTPError as e:
            raise HTTPException(status_code=502, detail=f"获取 Danbooru 图片失败: {e}")
        return await asyncio.to_thread(
            _normalize_image_bytes_for_comfy,
            data,
            f"danbooru_{src.danbooru_id}.{src.ext}",
        )

    raise HTTPException(status_code=400, detail=f"不支持的图片来源类型: {src.kind}")


# ---------------------------------------------------------------------------
# ComfyUI upstream helpers
# ---------------------------------------------------------------------------


def _format_comfy_error(resp: httpx.Response) -> str:
    try:
        payload = resp.json()
        if isinstance(payload, dict):
            err = payload.get("error")
            node_errors = payload.get("node_errors")
            parts: list[str] = []
            if isinstance(err, dict):
                msg = err.get("message") or err.get("type") or ""
                details = err.get("details") or ""
                parts.append(f"{msg} {details}".strip())
            elif isinstance(err, str):
                parts.append(err)
            if isinstance(node_errors, dict) and node_errors:
                first_node_id, first_node = next(iter(node_errors.items()))
                if isinstance(first_node, dict):
                    errs = first_node.get("errors") or []
                    if errs and isinstance(errs[0], dict):
                        parts.append(
                            f"节点 {first_node_id} ({first_node.get('class_type', '')}): "
                            f"{errs[0].get('message', '')} {errs[0].get('details', '')}".strip()
                        )
            joined = " · ".join(p for p in parts if p)
            if joined:
                return joined
    except Exception:
        pass
    return f"HTTP {resp.status_code}: {resp.text[:240]}"


async def _fetch_object_info_options(base_url: str) -> dict[str, Any]:
    checkpoints: list[str] = []
    samplers: list[str] = []
    schedulers: list[str] = []
    upscale_models: list[str] = []

    async with _make_comfy_client(timeout=10.0) as client:
        ckpt_task = client.get(f"{base_url}/object_info/CheckpointLoaderSimple")
        sampler_task = client.get(f"{base_url}/object_info/KSampler")
        upscale_task = client.get(f"{base_url}/object_info/UpscaleModelLoader")
        ckpt_res, sampler_res, upscale_res = await asyncio.gather(
            ckpt_task, sampler_task, upscale_task, return_exceptions=True
        )

    def _extract_combo(resp: Any, node_name: str, field_name: str) -> list[str]:
        if isinstance(resp, Exception) or getattr(resp, "status_code", None) != 200:
            return []
        try:
            data = resp.json()
            req = data.get(node_name, {}).get("input", {}).get("required", {})
            spec = req.get(field_name)
            if isinstance(spec, list) and spec and isinstance(spec[0], list):
                return [str(x) for x in spec[0]]
        except Exception:
            pass
        return []

    checkpoints = _extract_combo(ckpt_res, "CheckpointLoaderSimple", "ckpt_name")
    samplers = _extract_combo(sampler_res, "KSampler", "sampler_name")
    schedulers = _extract_combo(sampler_res, "KSampler", "scheduler")
    upscale_models = _extract_combo(upscale_res, "UpscaleModelLoader", "model_name")

    all_failed = all(isinstance(r, Exception) for r in (ckpt_res, sampler_res, upscale_res))
    if all_failed:
        first_err = next((r for r in (ckpt_res, sampler_res, upscale_res) if isinstance(r, Exception)), None)
        raise HTTPException(status_code=502, detail=f"无法连接到 ComfyUI ({base_url}): {first_err}")

    return {
        "checkpoints": checkpoints,
        "samplers": samplers or ["euler", "euler_ancestral", "dpmpp_2m", "dpmpp_sde", "dpmpp_2m_sde"],
        "schedulers": schedulers or ["normal", "karras", "exponential", "sgm_uniform", "simple"],
        "upscale_models": upscale_models,
    }


async def _upload_image_to_comfy(base_url: str, data: bytes, filename: str, mime: str) -> str:
    unique_name = f"sieve_{int(time.time())}_{uuid.uuid4().hex[:6]}_{filename}"
    try:
        async with _make_comfy_client(timeout=30.0) as client:
            resp = await client.post(
                f"{base_url}/upload/image",
                files={"image": (unique_name, data, mime)},
                data={"type": "input", "overwrite": "true"},
            )
    except httpx.HTTPError as e:
        raise HTTPException(status_code=502, detail=f"上传图片到 ComfyUI ({base_url}) 失败: {e}")

    if resp.status_code != 200:
        raise HTTPException(status_code=502, detail=f"ComfyUI 上传图片失败: {_format_comfy_error(resp)}")

    try:
        payload = resp.json()
        name = payload.get("name")
        subfolder = payload.get("subfolder") or ""
        if not name:
            raise ValueError("missing name")
        return f"{subfolder}/{name}" if subfolder else str(name)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"ComfyUI 上传响应异常: {e}")


def _record_job(job: dict[str, Any]) -> None:
    with state._comfyui_jobs_lock:
        state._comfyui_jobs[job["prompt_id"]] = job
        state._comfyui_jobs.move_to_end(job["prompt_id"])
        while len(state._comfyui_jobs) > MAX_TRACKED_JOBS:
            state._comfyui_jobs.popitem(last=False)


def _get_job(prompt_id: str) -> dict[str, Any] | None:
    with state._comfyui_jobs_lock:
        job = state._comfyui_jobs.get(prompt_id)
        return copy.deepcopy(job) if job else None


def _build_view_url(endpoint_id: str, filename: str, subfolder: str, img_type: str) -> str:
    qs = urlencode(
        {
            "endpoint_id": endpoint_id,
            "filename": filename,
            "subfolder": subfolder,
            "type": img_type,
        }
    )
    return f"/api/comfyui/view?{qs}"


# ---------------------------------------------------------------------------
# Request schemas
# ---------------------------------------------------------------------------


class ComfyEndpointInput(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    name: str = Field(..., min_length=1, max_length=64)
    url: str = Field(..., min_length=1, max_length=256)


class ComfyConfigUpdate(BaseModel):
    active_endpoint_id: str | None = None
    endpoints: list[ComfyEndpointInput] | None = None
    default_workflow_id: str | None = None
    default_checkpoint: str | None = None
    default_upscale_model: str | None = None
    default_negative_prompt: str | None = None


class ComfyTestRequest(BaseModel):
    endpoint_id: str | None = None
    url: str | None = None


class CustomWorkflowInput(BaseModel):
    id: str | None = None
    name: str = Field(..., min_length=1, max_length=80)
    description: str = Field("", max_length=300)
    mode: Literal["img2img", "txt2img", "upscale"] = "img2img"
    requires_image: bool | None = None
    auto_patch: bool = True
    workflow_json: dict[str, Any]


class ComfyGenerateRequest(BaseModel):
    endpoint_id: str | None = None
    endpoint_url: str | None = None
    workflow_id: str = "img2img"
    prompt: str = ""
    negative_prompt: str | None = None
    checkpoint: str = ""
    upscale_model: str = ""
    steps: int = Field(24, ge=1, le=150)
    cfg: float = Field(6.5, ge=1.0, le=30.0)
    denoise: float = Field(0.55, ge=0.01, le=1.0)
    width: int = Field(832, ge=128, le=4096)
    height: int = Field(1216, ge=128, le=4096)
    sampler: str = "euler_ancestral"
    scheduler: str = "normal"
    seed: int = -1
    batch_size: int = Field(1, ge=1, le=8)
    upscale_by: float = Field(1.5, ge=1.0, le=4.0)
    image_source: ImageSourceRef | None = None
    source_label: str = ""


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


def _serialize_config_response(cfg: dict[str, Any]) -> dict[str, Any]:
    custom_workflows = []
    for wf in cfg.get("workflows", []):
        if not isinstance(wf, dict):
            continue
        try:
            meta = _inspect_workflow_json(wf.get("workflow_json"))
        except HTTPException:
            meta = {"node_count": 0, "placeholders": [], "has_load_image": False, "has_ksampler": False}
        custom_workflows.append(
            {
                "id": wf["id"],
                "name": wf.get("name", wf["id"]),
                "description": wf.get("description", ""),
                "mode": wf.get("mode", "img2img"),
                "builtin": False,
                "requires_image": bool(
                    wf.get("requires_image")
                    if wf.get("requires_image") is not None
                    else (wf.get("mode") != "txt2img" and (meta["has_load_image"] or "image" in meta["placeholders"]))
                ),
                "auto_patch": bool(wf.get("auto_patch", True)),
                "workflow_json": wf.get("workflow_json", {}),
                "meta": meta,
            }
        )

    return {
        "active_endpoint_id": cfg["active_endpoint_id"],
        "endpoints": [_enrich_endpoint(ep) for ep in cfg["endpoints"]],
        "default_workflow_id": cfg.get("default_workflow_id", "img2img"),
        "default_checkpoint": cfg.get("default_checkpoint", ""),
        "default_upscale_model": cfg.get("default_upscale_model", ""),
        "default_negative_prompt": cfg.get("default_negative_prompt", DEFAULT_NEGATIVE_PROMPT),
        "builtin_workflows": BUILTIN_WORKFLOWS,
        "custom_workflows": custom_workflows,
    }


@router.get("/api/comfyui/config")
async def comfyui_get_config():
    cfg = await asyncio.to_thread(_load_comfyui_config)
    return _serialize_config_response(cfg)


@router.post("/api/comfyui/config")
async def comfyui_update_config(body: ComfyConfigUpdate):
    cfg = await asyncio.to_thread(_load_comfyui_config)

    if body.endpoints is not None:
        if not body.endpoints:
            raise HTTPException(status_code=400, detail="至少需要保留一个 ComfyUI 服务器地址")
        if len(body.endpoints) > MAX_ENDPOINTS:
            raise HTTPException(status_code=400, detail=f"最多支持配置 {MAX_ENDPOINTS} 个服务器地址")
        normalized_eps = []
        seen: set[str] = set()
        for ep in body.endpoints:
            eid = ep.id.strip()
            if not _SAFE_ID_RE.fullmatch(eid):
                raise HTTPException(status_code=400, detail=f"无效的服务器 ID: {eid}")
            if eid in seen:
                raise HTTPException(status_code=400, detail=f"重复的服务器 ID: {eid}")
            seen.add(eid)
            normalized_eps.append(
                {
                    "id": eid,
                    "name": ep.name.strip()[:64],
                    "url": _normalize_comfyui_url(ep.url),
                }
            )
        cfg["endpoints"] = normalized_eps

    if body.active_endpoint_id is not None:
        ep_ids = {ep["id"] for ep in cfg["endpoints"]}
        if body.active_endpoint_id not in ep_ids:
            raise HTTPException(status_code=400, detail=f"未找到服务器 ID: {body.active_endpoint_id}")
        cfg["active_endpoint_id"] = body.active_endpoint_id
    else:
        ep_ids = {ep["id"] for ep in cfg["endpoints"]}
        if cfg["active_endpoint_id"] not in ep_ids:
            cfg["active_endpoint_id"] = cfg["endpoints"][0]["id"]

    if body.default_workflow_id is not None:
        cfg["default_workflow_id"] = body.default_workflow_id.strip() or "img2img"
    if body.default_checkpoint is not None:
        cfg["default_checkpoint"] = body.default_checkpoint.strip()
    if body.default_upscale_model is not None:
        cfg["default_upscale_model"] = body.default_upscale_model.strip()
    if body.default_negative_prompt is not None:
        cfg["default_negative_prompt"] = body.default_negative_prompt

    await asyncio.to_thread(_save_comfyui_config, cfg)
    return _serialize_config_response(cfg)


@router.post("/api/comfyui/test")
async def comfyui_test_connection(body: ComfyTestRequest | None = None):
    cfg = await asyncio.to_thread(_load_comfyui_config)
    req = body or ComfyTestRequest()
    ep_id, base_url = _resolve_endpoint(cfg, endpoint_id=req.endpoint_id, url_override=req.url)

    try:
        async with _make_comfy_client(timeout=8.0) as client:
            stats_resp, queue_resp = await asyncio.gather(
                client.get(f"{base_url}/system_stats"),
                client.get(f"{base_url}/queue"),
                return_exceptions=True,
            )
    except Exception as e:
        return {"ok": False, "endpoint_id": ep_id, "url": base_url, "error": str(e)}

    if isinstance(stats_resp, Exception):
        return {
            "ok": False,
            "endpoint_id": ep_id,
            "url": base_url,
            "scope": _classify_endpoint_scope(base_url),
            "error": f"连接失败: {stats_resp}",
        }
    if stats_resp.status_code != 200:
        return {
            "ok": False,
            "endpoint_id": ep_id,
            "url": base_url,
            "scope": _classify_endpoint_scope(base_url),
            "error": f"ComfyUI 返回 HTTP {stats_resp.status_code}",
        }

    stats_data = stats_resp.json() if stats_resp.content else {}
    system_info = stats_data.get("system", {}) if isinstance(stats_data, dict) else {}
    devices = stats_data.get("devices", []) if isinstance(stats_data, dict) else []
    gpu = devices[0] if devices and isinstance(devices[0], dict) else {}

    vram_total = gpu.get("vram_total") or 0
    vram_free = gpu.get("vram_free") or 0

    queue_running = 0
    queue_pending = 0
    if not isinstance(queue_resp, Exception) and queue_resp.status_code == 200:
        try:
            qdata = queue_resp.json()
            queue_running = len(qdata.get("queue_running", []))
            queue_pending = len(qdata.get("queue_pending", []))
        except Exception:
            pass

    return {
        "ok": True,
        "endpoint_id": ep_id,
        "url": base_url,
        "scope": _classify_endpoint_scope(base_url),
        "comfyui_version": system_info.get("comfyui_version", ""),
        "device_name": gpu.get("name", ""),
        "vram_total_mb": round(vram_total / (1024 * 1024)) if vram_total else None,
        "vram_free_mb": round(vram_free / (1024 * 1024)) if vram_free else None,
        "queue_running": queue_running,
        "queue_pending": queue_pending,
    }


@router.get("/api/comfyui/models")
async def comfyui_get_models(endpoint_id: str | None = Query(None)):
    cfg = await asyncio.to_thread(_load_comfyui_config)
    ep_id, base_url = _resolve_endpoint(cfg, endpoint_id=endpoint_id)
    try:
        info = await _fetch_object_info_options(base_url)
        return {"ok": True, "endpoint_id": ep_id, "url": base_url, **info}
    except HTTPException as e:
        return {
            "ok": False,
            "endpoint_id": ep_id,
            "url": base_url,
            "error": e.detail,
            "checkpoints": [],
            "samplers": ["euler", "euler_ancestral", "dpmpp_2m", "dpmpp_sde", "dpmpp_2m_sde"],
            "schedulers": ["normal", "karras", "exponential", "sgm_uniform", "simple"],
            "upscale_models": [],
        }


@router.post("/api/comfyui/workflows")
async def comfyui_save_workflow(body: CustomWorkflowInput):
    meta = _inspect_workflow_json(body.workflow_json)
    cfg = await asyncio.to_thread(_load_comfyui_config)
    workflows = list(cfg.get("workflows", []))

    wf_id = (body.id or "").strip()
    if wf_id:
        if wf_id in _BUILTIN_WORKFLOW_MAP:
            raise HTTPException(status_code=400, detail="不能覆盖内置工作流 ID")
        if not _SAFE_ID_RE.fullmatch(wf_id):
            raise HTTPException(status_code=400, detail="工作流 ID 只能包含字母、数字、下划线和连字符")
    else:
        wf_id = f"custom_{uuid.uuid4().hex[:8]}"

    requires_image = (
        body.requires_image
        if body.requires_image is not None
        else (body.mode != "txt2img" and (meta["has_load_image"] or "image" in meta["placeholders"]))
    )

    entry = {
        "id": wf_id,
        "name": body.name.strip(),
        "description": body.description.strip(),
        "mode": body.mode,
        "requires_image": bool(requires_image),
        "auto_patch": bool(body.auto_patch),
        "workflow_json": body.workflow_json,
    }

    existing_idx = next((i for i, w in enumerate(workflows) if w.get("id") == wf_id), None)
    if existing_idx is not None:
        workflows[existing_idx] = entry
    else:
        if len(workflows) >= MAX_CUSTOM_WORKFLOWS:
            raise HTTPException(status_code=400, detail=f"最多支持保存 {MAX_CUSTOM_WORKFLOWS} 个自定义工作流")
        workflows.append(entry)

    cfg["workflows"] = workflows
    await asyncio.to_thread(_save_comfyui_config, cfg)
    return {
        "workflow": {**entry, "builtin": False, "meta": meta},
        "config": _serialize_config_response(cfg),
    }


@router.delete("/api/comfyui/workflows/{workflow_id}")
async def comfyui_delete_workflow(workflow_id: str):
    if workflow_id in _BUILTIN_WORKFLOW_MAP:
        raise HTTPException(status_code=400, detail="内置工作流不可删除")
    cfg = await asyncio.to_thread(_load_comfyui_config)
    workflows = [w for w in cfg.get("workflows", []) if w.get("id") != workflow_id]
    if len(workflows) == len(cfg.get("workflows", [])):
        raise HTTPException(status_code=404, detail="未找到指定工作流")
    cfg["workflows"] = workflows
    if cfg.get("default_workflow_id") == workflow_id:
        cfg["default_workflow_id"] = "img2img"
    await asyncio.to_thread(_save_comfyui_config, cfg)
    return {"deleted": workflow_id, "config": _serialize_config_response(cfg)}


@router.post("/api/comfyui/generate")
async def comfyui_generate(body: ComfyGenerateRequest):
    cfg = await asyncio.to_thread(_load_comfyui_config)
    ep_id, base_url = _resolve_endpoint(cfg, endpoint_id=body.endpoint_id, url_override=body.endpoint_url)

    is_builtin = body.workflow_id in _BUILTIN_WORKFLOW_MAP
    custom_wf = None
    if is_builtin:
        wf_def = _BUILTIN_WORKFLOW_MAP[body.workflow_id]
        wf_name = wf_def["name"]
        requires_image = bool(wf_def["requires_image"])
    else:
        custom_wf = next((w for w in cfg.get("workflows", []) if w.get("id") == body.workflow_id), None)
        if custom_wf is None:
            raise HTTPException(status_code=404, detail=f"未找到工作流: {body.workflow_id}")
        wf_name = custom_wf.get("name", body.workflow_id)
        requires_image = bool(custom_wf.get("requires_image", False))

    if requires_image and body.image_source is None:
        raise HTTPException(status_code=400, detail=f"工作流「{wf_name}」需要源图片，请从图片详情中发送")

    seed = body.seed if body.seed >= 0 else random.randint(1, 2**31 - 1)
    negative = body.negative_prompt if body.negative_prompt is not None else cfg.get(
        "default_negative_prompt", DEFAULT_NEGATIVE_PROMPT
    )
    checkpoint = body.checkpoint.strip() or cfg.get("default_checkpoint", "")
    upscale_model = body.upscale_model.strip() or cfg.get("default_upscale_model", "")

    # Auto-resolve default checkpoint or upscale model from ComfyUI when unspecified
    need_ckpt = is_builtin and body.workflow_id in ("img2img", "txt2img", "upscale_refine") and not checkpoint
    need_upscale = is_builtin and body.workflow_id == "model_upscale" and not upscale_model
    if need_ckpt or need_upscale:
        opts = await _fetch_object_info_options(base_url)
        if need_ckpt and opts["checkpoints"]:
            checkpoint = opts["checkpoints"][0]
        if need_upscale and opts["upscale_models"]:
            upscale_model = opts["upscale_models"][0]

    # Upload source image when needed (or provided for custom workflows that might use it)
    uploaded_image: str | None = None
    should_upload = body.image_source is not None and (requires_image or not is_builtin)
    if should_upload and body.image_source is not None:
        img_bytes, img_name, img_mime = await _load_source_image_bytes(body.image_source)
        uploaded_image = await _upload_image_to_comfy(base_url, img_bytes, img_name, img_mime)

    if is_builtin:
        prompt_graph = _build_builtin_workflow(
            body.workflow_id,
            prompt=body.prompt,
            negative_prompt=negative,
            checkpoint=checkpoint,
            upscale_model=upscale_model,
            uploaded_image=uploaded_image,
            seed=seed,
            steps=body.steps,
            cfg_scale=body.cfg,
            denoise=body.denoise,
            width=body.width,
            height=body.height,
            sampler=body.sampler,
            scheduler=body.scheduler,
            batch_size=body.batch_size,
            upscale_by=body.upscale_by,
        )
    else:
        assert custom_wf is not None
        prompt_graph = _render_custom_workflow(
            custom_wf["workflow_json"],
            substitutions={
                "prompt": body.prompt,
                "negative_prompt": negative,
                "image": uploaded_image or "",
                "seed": seed,
                "steps": body.steps,
                "cfg": body.cfg,
                "denoise": body.denoise,
                "width": body.width,
                "height": body.height,
                "checkpoint": checkpoint,
                "sampler": body.sampler,
                "scheduler": body.scheduler,
                "batch_size": body.batch_size,
                "upscale_by": body.upscale_by,
                "upscale_model": upscale_model,
            },
            uploaded_image=uploaded_image,
            auto_patch=bool(custom_wf.get("auto_patch", True)),
            randomize_seed=(body.seed < 0),
        )

    client_id = "sieve"
    try:
        async with _make_comfy_client(timeout=20.0) as client:
            resp = await client.post(
                f"{base_url}/prompt",
                json={"prompt": prompt_graph, "client_id": client_id},
            )
    except httpx.HTTPError as e:
        raise HTTPException(status_code=502, detail=f"发送工作流到 ComfyUI ({base_url}) 失败: {e}")

    if resp.status_code != 200:
        raise HTTPException(status_code=502, detail=f"ComfyUI 拒绝了工作流: {_format_comfy_error(resp)}")

    try:
        res_json = resp.json()
        prompt_id = str(res_json["prompt_id"])
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"ComfyUI 响应缺少 prompt_id: {e}")

    job = {
        "prompt_id": prompt_id,
        "endpoint_id": ep_id,
        "endpoint_url": base_url,
        "workflow_id": body.workflow_id,
        "workflow_name": wf_name,
        "prompt": body.prompt,
        "source_label": body.source_label,
        "seed": seed,
        "checkpoint": checkpoint,
        "uploaded_image": uploaded_image,
        "status": "queued",
        "queue_position": None,
        "outputs": [],
        "error": None,
        "created_at": time.time(),
    }
    _record_job(job)
    return job


@router.get("/api/comfyui/jobs")
async def comfyui_list_jobs():
    with state._comfyui_jobs_lock:
        jobs = [copy.deepcopy(j) for j in reversed(state._comfyui_jobs.values())]
    return {"jobs": jobs}


@router.get("/api/comfyui/jobs/{prompt_id}")
async def comfyui_job_status(prompt_id: str):
    job = _get_job(prompt_id)
    if job is None:
        raise HTTPException(status_code=404, detail="未找到该生成任务")

    if job["status"] in ("completed", "error", "cancelled"):
        return job

    base_url = job["endpoint_url"]
    ep_id = job["endpoint_id"]

    try:
        async with _make_comfy_client(timeout=10.0) as client:
            hist_resp, queue_resp = await asyncio.gather(
                client.get(f"{base_url}/history/{quote(prompt_id, safe='')}"),
                client.get(f"{base_url}/queue"),
                return_exceptions=True,
            )
    except Exception as e:
        return {**job, "poll_error": str(e)}

    if not isinstance(hist_resp, Exception) and hist_resp.status_code == 200:
        hist_data = hist_resp.json()
        entry = hist_data.get(prompt_id) if isinstance(hist_data, dict) else None
        if isinstance(entry, dict):
            status_obj = entry.get("status", {}) if isinstance(entry.get("status"), dict) else {}
            status_str = status_obj.get("status_str", "")
            outputs_list: list[dict[str, Any]] = []
            raw_outputs = entry.get("outputs", {})
            if isinstance(raw_outputs, dict):
                for node_out in raw_outputs.values():
                    if not isinstance(node_out, dict):
                        continue
                    for img in node_out.get("images", []):
                        if not isinstance(img, dict) or not img.get("filename"):
                            continue
                        fname = str(img["filename"])
                        sub = str(img.get("subfolder") or "")
                        itype = str(img.get("type") or "output")
                        outputs_list.append(
                            {
                                "filename": fname,
                                "subfolder": sub,
                                "type": itype,
                                "view_url": _build_view_url(ep_id, fname, sub, itype),
                            }
                        )

            if status_str == "error":
                job["status"] = "error"
                msgs = status_obj.get("messages", [])
                err_text = "ComfyUI 执行失败"
                if isinstance(msgs, list):
                    for m in msgs:
                        if isinstance(m, list) and len(m) >= 2 and m[0] == "execution_error" and isinstance(m[1], dict):
                            err_text = str(m[1].get("exception_message") or err_text)
                            break
                job["error"] = err_text
            else:
                job["status"] = "completed"
                job["outputs"] = outputs_list
                job["queue_position"] = None
            _record_job(job)
            return job

    if not isinstance(queue_resp, Exception) and queue_resp.status_code == 200:
        qdata = queue_resp.json()
        running = qdata.get("queue_running", []) if isinstance(qdata, dict) else []
        pending = qdata.get("queue_pending", []) if isinstance(qdata, dict) else []
        if any(isinstance(item, list) and len(item) >= 2 and item[1] == prompt_id for item in running):
            job["status"] = "running"
            job["queue_position"] = 0
            _record_job(job)
            return job
        for idx, item in enumerate(pending):
            if isinstance(item, list) and len(item) >= 2 and item[1] == prompt_id:
                job["status"] = "queued"
                job["queue_position"] = idx + 1
                _record_job(job)
                return job

    return job


@router.post("/api/comfyui/jobs/{prompt_id}/cancel")
async def comfyui_cancel_job(prompt_id: str):
    job = _get_job(prompt_id)
    if job is None:
        raise HTTPException(status_code=404, detail="未找到该生成任务")

    base_url = job["endpoint_url"]
    try:
        async with _make_comfy_client(timeout=10.0) as client:
            if job["status"] == "running":
                await client.post(f"{base_url}/interrupt")
            else:
                await client.post(f"{base_url}/queue", json={"delete": [prompt_id]})
    except httpx.HTTPError as e:
        raise HTTPException(status_code=502, detail=f"取消 ComfyUI 任务失败: {e}")

    job["status"] = "cancelled"
    job["queue_position"] = None
    _record_job(job)
    return job


@router.get("/api/comfyui/view")
async def comfyui_view_output(
    filename: str = Query(..., min_length=1, max_length=256),
    subfolder: str = Query("", max_length=256),
    type: str = Query("output"),
    endpoint_id: str | None = Query(None),
):
    """Proxy ComfyUI /view output images so LAN browser clients never hit CORS issues."""
    if "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="非法文件名")
    if ".." in subfolder or "\\" in subfolder:
        raise HTTPException(status_code=400, detail="非法子目录")
    if type not in _SAFE_VIEW_TYPE:
        raise HTTPException(status_code=400, detail="非法输出类型")

    cfg = await asyncio.to_thread(_load_comfyui_config)
    base_url: str | None = None
    if endpoint_id:
        for ep in cfg["endpoints"]:
            if ep["id"] == endpoint_id:
                base_url = _normalize_comfyui_url(ep["url"])
                break
        if base_url is None:
            # Also check recorded jobs in case the job used an ad-hoc URL
            with state._comfyui_jobs_lock:
                for j in state._comfyui_jobs.values():
                    if j.get("endpoint_id") == endpoint_id:
                        base_url = j["endpoint_url"]
                        break
    if base_url is None:
        _, base_url = _resolve_endpoint(cfg)

    try:
        async with _make_comfy_client(timeout=20.0) as client:
            resp = await client.get(
                f"{base_url}/view",
                params={"filename": filename, "subfolder": subfolder, "type": type},
            )
    except httpx.HTTPError as e:
        raise HTTPException(status_code=502, detail=f"拉取 ComfyUI 输出图片失败: {e}")

    if resp.status_code != 200:
        raise HTTPException(status_code=resp.status_code if resp.status_code == 404 else 502, detail="ComfyUI 输出图片不可用")

    media_type = resp.headers.get("content-type") or mimetypes.guess_type(filename)[0] or "image/png"
    return Response(
        content=resp.content,
        media_type=media_type,
        headers={"Cache-Control": "public, max-age=3600"},
    )
