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
