# FrameForge — Live Mithi-Only Dual-Model Worker Deployment & Connection Guide

FrameForge uses **only** two Apache-2.0 Mithi models for voice generation (Gemini TTS is permanently disabled):
- **Bengali Primary (`mithi-v2-flash`):** `Oomni/mithi-v2-flash` (`bn-BD` primary, 10 voices)
- **English Primary (`mithi-tiny`):** `Oomni/mithi-tiny` (`en-US` primary, 2 voices: `charvi`, `satvik`)

## 1. Environment Variables Required (Backend / Render)
- `VOICE_KAGGLE_WORKER_URL` (or `VOICE_COLAB_WORKER_URL` / `VOICE_CPU_WORKER_URL`): `https://<tunnel-subdomain>.trycloudflare.com` (HTTPS required unless `VOICE_ALLOW_LOCALHOST_WORKERS=true`).
- `VOICE_KAGGLE_WORKER_TOKEN` (or `VOICE_COLAB_WORKER_TOKEN` / `VOICE_CPU_WORKER_TOKEN`): `<shared-secret-bearer-token>` matching `VOICE_WORKER_TOKEN` on the worker.
- Optional local CPU directories: `VOICE_MITHI_V2_FLASH_DIR`, `VOICE_MITHI_TINY_DIR` (or `VOICE_MITHI_MODEL_DIR`).

## 2. Safe Worker Health-Check Command (No Audio / Quota Consumption)
```bash
curl -i -X GET \
  -H "Authorization: Bearer <your-shared-secret-token>" \
  "https://<your-worker-https-url>/health"
```
Expected `HTTP 200 OK` includes `ok: true`, `supportedProviders: ["mithi-v2-flash", "mithi-tiny"]`, `models` per-model status, `cudaAvailable`, `gpuName`, `vramMb`, `evaluationStatus: "not_evaluated"`.

## 3. Separate Live Synthesis Test Commands (Real WAV Generation)
```bash
# Bangla (bn) using Mithi v2 Flash
.venv-voice-312/bin/python scripts/voice/mithi_worker.py \
  --model mithi-v2-flash \
  --model-dir ./mithi-v2-flash \
  --device cuda \
  --lang bn \
  --voice charvi \
  --text "নমস্কার, ফ্রেমফর্জ লাইভ ভয়েস পরীক্ষা সফল।" \
  --output test_live_bn.wav \
  --json

# English (en) using Mithi Tiny
.venv-voice-312/bin/python scripts/voice/mithi_worker.py \
  --model mithi-tiny \
  --model-dir ./mithi-tiny-weights \
  --device cuda \
  --lang en \
  --voice satvik \
  --text "Hello, FrameForge live voice synthesis check." \
  --output test_live_en.wav \
  --json
```

## 4. Kaggle / Colab GPU Notebook Deployment (`scripts/voice/deploy_notebook_gpu.py`)
1. Open a Kaggle or Colab notebook with GPU T4 enabled.
2. Run:
   ```python
   !python3 scripts/voice/deploy_notebook_gpu.py
   ```
3. Start the dual-model HTTP worker:
   ```bash
   export VOICE_MITHI_V2_FLASH_DIR="./mithi-v2-flash"
   export VOICE_MITHI_TINY_DIR="./mithi-tiny-weights"
   export VOICE_MITHI_MODEL_DIR="./mithi-tiny-weights"
   export VOICE_WORKER_TOKEN="<your-secure-random-token>"
   .venv-voice-312/bin/python scripts/voice/mithi_worker.py \
     --serve --host 0.0.0.0 --port 8099 --device cuda \
     --flash-model-dir ./mithi-v2-flash \
     --tiny-model-dir ./mithi-tiny-weights &
   ```
4. Expose port `8099` via HTTPS tunnel (`cloudflared tunnel --url http://localhost:8099` or `pyngrok`).
5. Set `VOICE_KAGGLE_WORKER_URL` and `VOICE_KAGGLE_WORKER_TOKEN` on Render.
