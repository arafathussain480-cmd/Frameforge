# SDXL artwork worker contract

FrameForge's cartoon artwork path uses a self-hosted SDXL worker, not a paid hosted image API.

## Runtime policy

- Model: SDXL Base 1.0 with a separately selected, license-checked 2D cartoon LoRA.
- Runtime: ComfyUI on an available self-hosted GPU session (initial target: NVIDIA T4 16 GB).
- Paid fallback: disabled.
- FLUX: disabled for cartoon artwork.
- The existing voice provider and realistic-cinematic mode are outside this integration.

## Worker configuration

Construct `SdxlArtworkProvider` with a worker base URL and optional bearer token. The worker URL is expected to be an HTTPS endpoint. Do not commit session URLs or tokens; Colab tunnel URLs are temporary and should be supplied by deployment configuration.

## HTTP contract

### Health

`GET /health`

Expected JSON:

```json
{
  "ready": true,
  "gpu": "NVIDIA T4",
  "vramMb": 15360
}
```

### Generate

`POST /v1/artwork/generate`

The client sends a JSON request containing `requestId`, `kind`, `prompt`, optional `negativePrompt`, dimensions, seed, scene/character identifiers, reference image URLs, and fixed policy fields:

- `model: "sdxl-base-1.0"`
- `provider: "sdxl-comfyui"`
- `allowPaidFallback: false`
- `allowFlux: false`

Expected response:

```json
{
  "status": "completed",
  "provider": "sdxl-comfyui",
  "model": "sdxl-base-1.0",
  "requestId": "stable-request-id",
  "imageUrl": "https://assets.example/generated/image.png",
  "width": 1024,
  "height": 1024,
  "seed": 123456,
  "sha256": "64-character-lowercase-hex-checksum",
  "costUsd": 0
}
```

The client rejects incomplete responses, non-HTTPS image URLs, mismatched provider/model/request IDs, and any non-zero reported cost.

## Integration boundary

This is the provider-client foundation only. It does not yet convert a single generated image into the separated character body-part, expression, viseme, and five-layer environment assets required by Synfig Rig V2. The worker service, layer extraction/segmentation, storage handoff, pipeline integration, and real MP4 quality gate must be completed before this can be called production-ready.


## Self-hosted worker service (implemented foundation)

The first runnable worker bridge is in `worker/sdxl_worker/`. It exposes the same health and generation routes consumed by `SdxlArtworkProvider` and submits a fixed SDXL Base workflow to an already-running ComfyUI instance.

### Required environment

- `COMFYUI_URL`: ComfyUI API URL, normally `http://127.0.0.1:8188`.
- `SDXL_WORKER_TOKEN`: long random bearer token; required for generation.
- `SDXL_PUBLIC_BASE_URL`: public HTTPS tunnel URL for this worker.
- `SDXL_IMAGE_SIGNING_SECRET`: independent long random secret used to sign temporary image URLs.
- `SDXL_CHECKPOINT`: installed ComfyUI checkpoint filename; defaults to `sd_xl_base_1.0.safetensors`.
- Optional: `SDXL_OUTPUT_DIR`, `COMFY_TIMEOUT_SECONDS`, `COMFY_POLL_INTERVAL_SECONDS`.

Install `worker/sdxl_worker/requirements.txt`, start ComfyUI with the configured SDXL checkpoint, then run:

```bash
uvicorn app:app --host 0.0.0.0 --port 8099
```

Run from `worker/sdxl_worker`. Expose port 8099 through an HTTPS tunnel and set that exact URL as `SDXL_PUBLIC_BASE_URL`. Configure the FrameForge client with the same public URL and bearer token. Never commit tokens or temporary tunnel URLs.

### Safety and current limits

- Worker rejects requests that enable paid fallback or FLUX.
- It verifies the SDXL checkpoint exists before accepting generation.
- Generated PNGs are returned through expiring HMAC-signed HTTPS URLs; the ComfyUI API itself is not exposed publicly.
- Reference-image conditioning is explicitly rejected in this first worker version rather than silently ignored.
- The worker currently creates a single flat SDXL image. It does **not** yet produce separated riggable character parts, expression/viseme assets, or layered environments. It also requires a live GPU/ComfyUI session and is not a guaranteed always-on free service.
- This worker has not yet been deployed to a GPU session or verified with a real generated image. Do not treat it as production artwork until a real image and a complete rendered MP4 pass the visual quality gate.


## Pipeline integration (opt-in)

The Rig V2 asset pipeline now accepts an optional `SdxlArtworkProvider`. The orchestration layer configures it only when both runtime variables are present:

- `SDXL_WORKER_URL`: HTTPS base URL of the currently running SDXL worker.
- `SDXL_WORKER_TOKEN`: the worker bearer token (store only in deployment secrets; never commit it).

When configured, the pipeline generates a scene-specific 1024×1024 environment image and uses it as the environment **far plane**. The existing procedural sky, mid, ground, and foreground planes remain in place. The image is cached locally by prompt hash. If the worker is not configured or generation/download/PNG validation fails, the existing procedural environment remains the fallback; episode preparation does not fail solely because the temporary GPU worker is offline.

This first integration is deliberately limited to environment backgrounds. It does not yet generate identity-consistent characters, riggable body parts, expressions, visemes, or story props. The SDXL worker's temporary Colab tunnel must remain online during generation. The current 1024×1024 worker output is placed into the Synfig environment far-plane import and is not a true five-layer SDXL scene.
