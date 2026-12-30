# FrameForge SDXL worker

This authenticated HTTP bridge runs beside a separately hosted ComfyUI instance (for example, a temporary Colab GPU session). It is not intended to run the GPU model inside Render's CPU web service.

## Start

1. Start ComfyUI and install the SDXL Base checkpoint in its `models/checkpoints` directory. The default filename is `sd_xl_base_1.0.safetensors`; set `SDXL_CHECKPOINT` if yours differs.
2. Install worker dependencies, including the optional CPU background-removal runtime:

   ```bash
   pip install -r requirements.txt
   ```

   The first character-cutout request may need to download rembg model weights. Keep the worker network available for that first run.
3. Set secrets and endpoint values in the worker environment (never commit them):

   ```bash
   export COMFYUI_URL=http://127.0.0.1:8188
   export SDXL_WORKER_TOKEN='[long-random-bearer-token]'
   export SDXL_IMAGE_SIGNING_SECRET='[different-long-random-secret]'
   export SDXL_PUBLIC_BASE_URL='https://[your-current-https-tunnel-host]'
   export SDXL_CHECKPOINT='sd_xl_base_1.0.safetensors'
   ```

4. Start the API:

   ```bash
   uvicorn app:app --host 0.0.0.0 --port 8099
   ```

5. Expose port 8099 using an HTTPS tunnel. Set the tunnel URL as `SDXL_PUBLIC_BASE_URL` before starting the worker. Configure FrameForge's SDXL provider with the same URL and bearer token.

## API behavior

- `GET /health` checks ComfyUI, the configured checkpoint, and public image delivery configuration.
- `POST /v1/artwork/generate` accepts only SDXL Base requests with paid fallback and FLUX disabled.
- Optional reference-image conditioning downloads one credential-free public HTTPS image and feeds it to ComfyUI; private IPs, redirects, unsupported media types, and oversized inputs are rejected.
- `character_reference` and `character_part` requests enter background removal. The worker uses the open-source `rembg[cpu]` package, verifies that output contains transparent pixels, and fails closed if the runtime is unavailable or segmentation produces an opaque result.
- `character_part` requires a `characterPart` identifier from the supported 26-part rig vocabulary and may use one HTTPS full-character reference image for SDXL image conditioning. The caller must prompt for one isolated part and preserve its intended pivot/alignment.
- Background removal only removes the generated image background; it does **not** split a full-body image into limbs or guarantee that the requested part is isolated, correctly aligned, or animation-ready. Those properties must be checked before any part is adopted by the Synfig rig.
- Other artwork kinds remain ordinary PNGs and do not run segmentation.
- `GET /v1/artwork/image/{requestId}` serves PNG output through a seven-day HMAC-signed URL.
- ComfyUI should stay on localhost; do not expose port 8188 publicly.

## Important limitations

- A GPU session must remain alive during generation. Colab availability and daily access are not guaranteed; this worker does not keep a GPU alive.
- Background removal runs on CPU and may be slow. Its visual quality has not yet been validated on real FrameForge character generations.
- Output is still a single PNG reference/cutout per request, not an articulated character rig or proof of natural limb animation. This change adds the request contract only; the episode pipeline does not yet generate, validate, cache, or connect all 26 part assets.
- Cloudinary persistence, production deployment, identity consistency across a full episode, and final MP4 quality require live end-to-end verification.
- No paid provider or FLUX fallback is enabled.
