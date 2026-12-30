"""Authenticated SDXL/ComfyUI worker for FrameForge cartoon artwork.

Run beside a ComfyUI server. This service never enables paid fallback or FLUX.
The ComfyUI checkpoint must be installed separately by the operator.
"""
from __future__ import annotations

import hashlib
import ipaddress
import json
import hmac
import os
import re
import secrets
import socket
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import requests
from fastapi import FastAPI, Header, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

try:
    from rembg import remove as remove_background
except ImportError:
    remove_background = None

COMFY_URL = os.getenv("COMFYUI_URL", "http://127.0.0.1:8188").rstrip("/")
WORKER_TOKEN = os.getenv("SDXL_WORKER_TOKEN", "")
PUBLIC_BASE_URL = os.getenv("SDXL_PUBLIC_BASE_URL", "").rstrip("/")
IMAGE_SIGNING_SECRET = os.getenv("SDXL_IMAGE_SIGNING_SECRET", "")
CHECKPOINT = os.getenv("SDXL_CHECKPOINT", "sd_xl_base_1.0.safetensors")
OUTPUT_DIR = Path(os.getenv("SDXL_OUTPUT_DIR", "./sdxl-output")).resolve()
COMFY_TIMEOUT = max(120, int(os.getenv("COMFY_TIMEOUT_SECONDS", "900")))
POLL_INTERVAL = max(1.0, float(os.getenv("COMFY_POLL_INTERVAL_SECONDS", "2")))
WORKER_BUILD = "cutout-rgba-v2"
app = FastAPI(title="FrameForge SDXL Worker", version="1.1.0")
session = requests.Session()


class ArtworkRequest(BaseModel):
    requestId: str = Field(min_length=1, max_length=128)
    kind: str
    prompt: str = Field(min_length=1, max_length=12000)
    negativePrompt: str | None = Field(default=None, max_length=12000)
    width: int = 1024
    height: int = 1024
    seed: int | None = None
    sceneId: str | None = None
    characterId: str | None = None
    characterPart: str | None = None
    characterIdentityKey: str | None = None
    referenceImageUrls: list[str] = Field(default_factory=list, max_length=1)
    referenceDenoiseStrength: float = Field(default=0.42, ge=0.15, le=0.75)
    provider: str
    model: str
    allowPaidFallback: bool
    allowFlux: bool


def _authorized(value: str | None) -> None:
    if not WORKER_TOKEN or not value or not secrets.compare_digest(value, f"Bearer {WORKER_TOKEN}"):
        raise HTTPException(status_code=401, detail="Worker authentication failed")


def _safe_id(value: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9_-]", "_", value)[:100]
    if not safe:
        raise HTTPException(status_code=400, detail="Invalid requestId")
    return safe


def _signature(request_id: str, expires: int) -> str:
    message = f"{request_id}:{expires}".encode()
    return hmac.new(IMAGE_SIGNING_SECRET.encode(), message, hashlib.sha256).hexdigest()


def _download_reference_image(url: str, safe_id: str) -> str:
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise HTTPException(status_code=400, detail="Reference image must be a credential-free HTTPS URL")
    host = parsed.hostname.lower()
    if host in {"localhost", "metadata.google.internal"} or host.endswith((".local", ".internal")):
        raise HTTPException(status_code=400, detail="Reference image host is not allowed")
    try:
        addresses = {item[4][0] for item in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)}
        if not addresses or any(not ipaddress.ip_address(addr).is_global for addr in addresses):
            raise HTTPException(status_code=400, detail="Reference image host must resolve to public IP addresses")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Reference image host could not be verified") from exc
    try:
        response = session.get(url, timeout=30, allow_redirects=False, stream=True)
        if response.status_code != 200:
            raise HTTPException(status_code=400, detail="Reference image download failed")
        content_type = response.headers.get("content-type", "").split(";")[0].lower()
        if content_type not in {"image/png", "image/jpeg", "image/webp"}:
            raise HTTPException(status_code=400, detail="Reference must be PNG, JPEG, or WebP")
        raw = response.content
        if not raw or len(raw) > 15 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="Reference image is empty or exceeds 15 MB")
        uploaded = session.post(
            f"{COMFY_URL}/upload/image",
            files={"image": (f"frameforge-{safe_id}.png", raw, content_type)},
            data={"type": "input", "overwrite": "true"},
            timeout=60,
        )
        uploaded.raise_for_status()
        data = uploaded.json()
        name = data.get("name")
        if not isinstance(name, str) or not name:
            raise RuntimeError("ComfyUI did not return an uploaded image name")
        return f"{data.get('subfolder', '')}/{name}".lstrip("/")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Reference image could not be loaded by ComfyUI") from exc


def _workflow(req: ArtworkRequest, filename_prefix: str) -> dict[str, Any]:
    seed = req.seed if req.seed is not None else secrets.randbelow(2**31 - 1)
    positive = req.prompt
    if req.characterIdentityKey:
        positive += f"\nConsistent character identity reference key: {req.characterIdentityKey}."
    workflow = {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": CHECKPOINT}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": positive, "clip": ["1", 1]}},
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": req.negativePrompt or "low quality, blurry, malformed anatomy, extra limbs, text, watermark, photorealism, 3d render", "clip": ["1", 1]}},
        "6": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}},
        "7": {"class_type": "SaveImage", "inputs": {"filename_prefix": filename_prefix, "images": ["6", 0]}},
    }
    if req.referenceImageUrls:
        workflow["4"] = {"class_type": "LoadImage", "inputs": {"image": req.referenceImageUrls[0]}}
        workflow["8"] = {"class_type": "ImageScale", "inputs": {"image": ["4", 0], "upscale_method": "lanczos", "width": req.width, "height": req.height, "crop": "center"}}
        workflow["9"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["8", 0], "vae": ["1", 2]}}
        latent = ["9", 0]
        denoise = req.referenceDenoiseStrength
    else:
        workflow["4"] = {"class_type": "EmptyLatentImage", "inputs": {"width": req.width, "height": req.height, "batch_size": 1}}
        latent = ["4", 0]
        denoise = 1.0
    workflow["5"] = {"class_type": "KSampler", "inputs": {"seed": seed, "steps": 28, "cfg": 7.0, "sampler_name": "dpmpp_2m", "scheduler": "karras", "denoise": denoise, "model": ["1", 0], "positive": ["2", 0], "negative": ["3", 0], "latent_image": latent}}
    return workflow


def _comfy_ready() -> tuple[bool, str | None, int | None]:
    try:
        response = session.get(f"{COMFY_URL}/system_stats", timeout=8)
        response.raise_for_status()
        data = response.json()
        devices = data.get("devices") or []
        gpu = devices[0].get("name") if devices else None
        vram = devices[0].get("vram_total") if devices else None
        models = session.get(f"{COMFY_URL}/object_info/CheckpointLoaderSimple", timeout=8)
        models.raise_for_status()
        choices = models.json().get("CheckpointLoaderSimple", {}).get("input", {}).get("required", {}).get("ckpt_name", [[]])[0]
        return CHECKPOINT in choices, gpu, int(vram / (1024 * 1024)) if isinstance(vram, (int, float)) else None
    except Exception:
        return False, None, None


@app.get("/health")
def health() -> dict[str, Any]:
    ready, gpu, vram = _comfy_ready()
    configured = bool(WORKER_TOKEN and PUBLIC_BASE_URL.startswith("https://") and IMAGE_SIGNING_SECRET)
    return {"ready": ready and configured, "gpu": gpu, "vramMb": vram, "provider": "sdxl-comfyui", "model": "sdxl-base-1.0", "workerBuild": WORKER_BUILD, "cutoutFormatVersion": 2, "backgroundRemovalAvailable": remove_background is not None, "paidFallbackEnabled": False, "fluxEnabled": False, "checkpointAvailable": ready, "publicImageDeliveryConfigured": bool(PUBLIC_BASE_URL.startswith("https://") and IMAGE_SIGNING_SECRET)}


@app.post("/v1/artwork/generate")
def generate(req: ArtworkRequest, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _authorized(authorization)
    if req.provider != "sdxl-comfyui" or req.model != "sdxl-base-1.0" or req.allowPaidFallback or req.allowFlux:
        raise HTTPException(status_code=403, detail="Only free-first SDXL generation is permitted")
    if req.kind not in {"character_reference", "character_expression", "character_pose", "character_part", "environment_background", "story_prop"}:
        raise HTTPException(status_code=400, detail="Unsupported artwork kind")
    allowed_parts = {"head", "face", "hair_back", "hair_front", "eyes", "eyebrows", "eyelids", "nose", "mouth", "neck", "torso", "pelvis", "left_upper_arm", "left_forearm", "left_hand", "right_upper_arm", "right_forearm", "right_hand", "left_thigh", "left_shin", "left_foot", "right_thigh", "right_shin", "right_foot", "clothing", "accessories"}
    if req.kind == "character_part" and req.characterPart not in allowed_parts:
        raise HTTPException(status_code=400, detail="character_part requires a supported characterPart identifier")
    if req.kind != "character_part" and req.characterPart is not None:
        raise HTTPException(status_code=400, detail="characterPart is only valid for character_part requests")
    if not (512 <= req.width <= 1536 and 512 <= req.height <= 1536 and req.width % 64 == 0 and req.height % 64 == 0):
        raise HTTPException(status_code=400, detail="Dimensions must be multiples of 64 between 512 and 1536")
    ready, _, _ = _comfy_ready()
    if not ready:
        raise HTTPException(status_code=503, detail=f"ComfyUI or checkpoint {CHECKPOINT} is not ready")
    safe_id = _safe_id(req.requestId)
    output = OUTPUT_DIR / f"{safe_id}.png"
    metadata_path = OUTPUT_DIR / f"{safe_id}.json"
    cached_seed: int | None = None
    cached_background_removed = False
    if output.is_file() and metadata_path.is_file() and output.stat().st_size > 0:
        try:
            cached_metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            cached_seed = int(cached_metadata["seed"])
            cached_background_removed = cached_metadata.get("backgroundRemoved") is True
        except (ValueError, KeyError, TypeError, json.JSONDecodeError):
            cached_seed = None
    actual_seed = cached_seed if cached_seed is not None else (req.seed if req.seed is not None else secrets.randbelow(2**31 - 1))
    req = req.model_copy(update={"seed": actual_seed})
    if cached_seed is not None:
        raw = output.read_bytes()
    else:
        client_id = secrets.token_hex(16)
        if req.referenceImageUrls:
            uploaded_name = _download_reference_image(req.referenceImageUrls[0], safe_id)
            req = req.model_copy(update={"referenceImageUrls": [uploaded_name]})
        workflow = _workflow(req, safe_id)
        try:
            queued = session.post(f"{COMFY_URL}/prompt", json={"prompt": workflow, "client_id": client_id}, timeout=20)
            queued.raise_for_status()
            prompt_id = queued.json()["prompt_id"]
            deadline = time.monotonic() + COMFY_TIMEOUT
            history: dict[str, Any] = {}
            while time.monotonic() < deadline:
                check = session.get(f"{COMFY_URL}/history/{prompt_id}", timeout=15)
                check.raise_for_status()
                history = check.json().get(prompt_id, {})
                if history.get("status", {}).get("completed"):
                    break
                if history.get("status", {}).get("status_str") == "error":
                    raise RuntimeError("ComfyUI reported a generation error")
                time.sleep(POLL_INTERVAL)
            else:
                raise TimeoutError("ComfyUI generation timed out")
            outputs = history.get("outputs", {}).get("7", {}).get("images", [])
            if not outputs:
                raise RuntimeError("ComfyUI completed without a saved image")
            item = outputs[0]
            image_response = session.get(f"{COMFY_URL}/view", params={"filename": item["filename"], "subfolder": item.get("subfolder", ""), "type": item.get("type", "output")}, timeout=60)
            image_response.raise_for_status()
            raw = image_response.content
            if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
                raise RuntimeError("ComfyUI returned a non-PNG image")
            OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
            temp = output.with_suffix(".tmp")
            temp.write_bytes(raw)
            temp.replace(output)
            metadata_temp = metadata_path.with_suffix(".json.tmp")
            metadata_temp.write_text(json.dumps({"seed": actual_seed}), encoding="utf-8")
            metadata_temp.replace(metadata_path)
        except TimeoutError as exc:
            raise HTTPException(status_code=504, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"ComfyUI generation failed: {type(exc).__name__}") from exc
    # Full-character references and isolated articulated-part requests must be transparent cutouts.
    # Fail closed if the local open-source segmentation runtime is absent.
    if req.kind in {"character_reference", "character_pose", "character_part", "character_expression"} and not cached_background_removed:
        if remove_background is None:
            raise HTTPException(status_code=503, detail="Local background-removal runtime is not installed; character cutout generation is paused")
        try:
            from io import BytesIO
            from PIL import Image
            source = Image.open(BytesIO(raw)).convert("RGBA")
            cutout = remove_background(source)
            if not isinstance(cutout, Image.Image):
                cutout = Image.open(BytesIO(cutout)).convert("RGBA")
            else:
                cutout = cutout.convert("RGBA")
            if cutout.getchannel("A").getextrema()[0] >= 255:
                raise RuntimeError("Segmentation returned no transparent pixels")
            output_buffer = BytesIO()
            # Emit a canonical, non-interlaced 8-bit RGBA PNG. The render
            # pipeline validates alpha pixels directly from PNG scanlines.
            cutout.save(output_buffer, format="PNG", optimize=False, compress_level=6, interlace=0)
            raw = output_buffer.getvalue()
            if not raw.startswith(b"\x89PNG\r\n\x1a\n") or len(raw) > 15 * 1024 * 1024:
                raise RuntimeError("Transparent cutout output failed PNG validation")
            # Verify the encoded bytes, not just the in-memory segmentation result.
            encoded = Image.open(BytesIO(raw)).convert("RGBA")
            if encoded.getchannel("A").getextrema()[0] >= 255:
                raise RuntimeError("Encoded PNG lost its transparent alpha channel")
            OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
            temp = output.with_suffix(".tmp")
            temp.write_bytes(raw)
            temp.replace(output)
            metadata_temp = metadata_path.with_suffix(".json.tmp")
            metadata_temp.write_text(json.dumps({"seed": actual_seed, "backgroundRemoved": True}), encoding="utf-8")
            metadata_temp.replace(metadata_path)
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Local character segmentation failed: {type(exc).__name__}") from exc

    expires = int(time.time()) + 7 * 24 * 60 * 60
    signature = _signature(safe_id, expires)
    image_url = f"{PUBLIC_BASE_URL}/v1/artwork/image/{safe_id}?expires={expires}&sig={signature}"
    return {"status": "completed", "provider": "sdxl-comfyui", "model": "sdxl-base-1.0", "requestId": req.requestId, "imageUrl": image_url, "width": req.width, "height": req.height, "seed": actual_seed, "sha256": hashlib.sha256(raw).hexdigest(), "costUsd": 0}


@app.get("/v1/artwork/image/{request_id}")
def get_image(request_id: str, expires: int = Query(...), sig: str = Query(...)) -> Response:
    if not IMAGE_SIGNING_SECRET or expires < int(time.time()) or expires > int(time.time()) + 7 * 24 * 60 * 60:
        raise HTTPException(status_code=403, detail="Image link expired or invalid")
    safe_id = _safe_id(request_id)
    expected = _signature(safe_id, expires)
    if not hmac.compare_digest(expected, sig):
        raise HTTPException(status_code=403, detail="Invalid image signature")
    file_path = OUTPUT_DIR / f"{safe_id}.png"
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="Artwork not found on this worker session")
    return Response(file_path.read_bytes(), media_type="image/png", headers={"cache-control": "public, max-age=86400"})
