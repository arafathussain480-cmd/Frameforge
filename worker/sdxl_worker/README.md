# FrameForge SDXL worker

This service is a small authenticated HTTP bridge to a **separately running ComfyUI instance**. It is intended for a temporary GPU session such as Colab, not for Render's CPU web service.

## Start

1. Start ComfyUI and install the SDXL Base checkpoint in its `models/checkpoints` directory. The default filename is `sd_xl_base_1.0.safetensors`; set `SDXL_CHECKPOINT` if yours differs.
2. In this directory, install dependencies:

   ```bash
   pip install -r requirements.txt
   ```

3. Set secrets and endpoint values in the worker environment (do not commit them):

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

5. Expose port 8099 using an HTTPS tunnel. Set the tunnel URL as `SDXL_PUBLIC_BASE_URL` before starting the worker. Configure FrameForge's `SdxlArtworkProvider` with the same URL and bearer token.

## API behavior

- `GET /health` checks ComfyUI and the configured checkpoint.
- `POST /v1/artwork/generate` accepts only SDXL Base requests with both paid fallback and FLUX disabled.
- `GET /v1/artwork/image/{requestId}` serves PNG output through a seven-day HMAC-signed URL.
- ComfyUI stays on localhost; do not expose port 8188 publicly.

## Important limitations

- A GPU session must remain alive during generation. Colab availability and daily access are not guaranteed.
- Output is currently a **single flat PNG**. This is not a rigged character pack and not five-layer environment artwork.
- Reference-image conditioning is rejected in this version, not silently ignored.
- No GPU deployment, real image generation, identity consistency, segmentation, or final MP4 quality has yet been verified.
