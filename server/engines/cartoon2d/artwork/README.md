# SDXL artwork worker contract

FrameForge's 2D cartoon artwork pipeline uses a self-hosted SDXL Base 1.0 worker through ComfyUI. It does not call a paid hosted image API.

## Runtime and safety policy

- Model: SDXL Base 1.0.
- Runtime: ComfyUI on an available self-hosted GPU session (T4 is the current target).
- Paid fallback: disabled.
- FLUX: disabled for 2D cartoon production.
- Voice generation and the separate realistic-cinematic mode are outside this integration.
- The worker reports a generation cost of $0; GPU availability is temporary and is not guaranteed.

## Worker configuration

The render runner reads these deployment secrets/environment variables:

- `SDXL_WORKER_URL`: current HTTPS worker/tunnel URL.
- `SDXL_WORKER_TOKEN`: bearer token shared with the worker.
- `SDXL_WORKER_TIMEOUT_MS`: render-side request timeout.

The Kaggle notebook starts ComfyUI and the FastAPI worker. The worker process also requires:

- `COMFYUI_URL`: normally `http://127.0.0.1:8188`.
- `SDXL_WORKER_TOKEN`: long random bearer token.
- `SDXL_PUBLIC_BASE_URL`: public HTTPS tunnel URL used for signed image delivery.
- `SDXL_IMAGE_SIGNING_SECRET`: independent signing secret.
- `SDXL_CHECKPOINT`: defaults to `sd_xl_base_1.0.safetensors`.

Never commit tokens, signing secrets, or temporary tunnel URLs. Update the GitHub `SDXL_WORKER_URL` secret whenever the Kaggle quick-tunnel URL changes.

## Health and compatibility gate

`GET /health` reports readiness, GPU/checkpoint information, and policy/build fields. Strict rendering requires all of the following:

- `ready: true`
- `provider: "sdxl-comfyui"`
- `model: "sdxl-base-1.0"`
- `workerBuild: "cutout-rgba-v2"`
- `cutoutFormatVersion: 2`
- `backgroundRemovalAvailable: true`
- `paidFallbackEnabled: false`
- `fluxEnabled: false`

The render runner checks this before artwork generation. An unavailable, unhealthy, or outdated worker stops the render before generation starts.

## Artwork generation contract

`POST /v1/artwork/generate` accepts the supported artwork kinds:

- `character_reference`
- `character_pose`
- `character_part`
- `character_expression`
- `environment_background`
- `story_prop`

Requests are fixed to `provider: "sdxl-comfyui"`, `model: "sdxl-base-1.0"`, `allowPaidFallback: false`, and `allowFlux: false`. The worker rejects requests that violate this policy. Character artwork is processed by the local background-removal runtime and must return a PNG with real transparent pixels. Reference-image conditioning is supported for identity and view consistency.

## Rig V2 pipeline integration

The Rig V2 asset pipeline can generate and cache:

- A full-body transparent character identity reference.
- Transparent character turnaround references for the camera views required by the episode.
- The 26 articulated character body-part PNG assets for each required view.
- Requested facial-expression overlays and all eight mouth visemes.
- A scene-specific SDXL environment background image.

The existing Synfig Rig V2, motion, timing, camera, lip-sync, and FFmpeg assembly systems remain responsible for animation and video assembly. SDXL supplies artwork; it does not replace the animation engine.

## Strict production mode

The GitHub Actions render workflow sets `REQUIRE_SDXL_ARTWORK=true`.

In this mode:

- The worker must pass the live compatibility gate before generation.
- Missing or invalid transparent character references, body parts, required views, expression layers, or visemes fail episode preparation. Procedural SVG character fallback is rejected.
- Each scene must have a verified SDXL environment image. The strict branch uses that image as the environment background and does not materialize or restore the legacy procedural SVG sky/mid/ground/foreground planes.
- A failed SDXL environment request is fatal in strict mode; the non-strict procedural environment fallback is not accepted.
- Paid APIs and FLUX remain disabled.

Outside strict mode, legacy procedural assets may still be used for development/compatibility. Do not interpret a non-strict render as proof that the SDXL-only production path passed.

## Background and production limitations

An SDXL environment background is currently a single generated image, not a true independently generated five-layer parallax environment. Synfig supplies the existing rigging and animation; this integration does not claim automatic depth segmentation of the SDXL background.

The worker needs an active Kaggle GPU/ComfyUI session during generation. It is not an always-on service. A passing code gate or worker health check alone does not establish production readiness: the strict worker health check, a real SDXL render, MP4 inspection, and the visual/technical QA gate must all pass before the cartoon pipeline is called production-ready.
