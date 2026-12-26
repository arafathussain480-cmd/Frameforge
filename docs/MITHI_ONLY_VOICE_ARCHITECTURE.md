# FrameForge — Final Mithi-Only Bilingual Voice Architecture Deployment Runbook

Models (Apache-2.0, zero paid TTS APIs, Gemini TTS permanently disabled):
- **Bengali Cartoon Voice (`mithi-v2-flash`)**: `Oomni/mithi-v2-flash` at `./mithi-v2-flash` (`VOICE_MITHI_V2_FLASH_DIR`), primary for `bn-BD` (10 voices: `satvik`, `anirban`, `nakul`, `vasant`, `siddhant`, `charvi`, `ahana`, `vaidehi`, `malini`, `jahnavi`).
- **English Cinematic Voice (`mithi-tiny`)**: `Oomni/mithi-tiny` at `./mithi-tiny-weights` (`VOICE_MITHI_TINY_DIR` / `VOICE_MITHI_MODEL_DIR`), primary for `en-US` (2 voices: `charvi`, `satvik`).

Worker script: `scripts/voice/mithi_worker.py`  
Endpoints: `GET /health`, `POST /synthesize` (Bearer auth via `VOICE_WORKER_TOKEN` / `VOICE_KAGGLE_WORKER_TOKEN`)

## 1. Kaggle Notebook Setup & Model Download (Python 3.12 via `uv`)
```python
%cd /kaggle/working/Frameforge
!git pull --ff-only origin main

# Provision Python 3.12 venv via uv, install deps, and download BOTH Mithi models:
!python3 scripts/voice/deploy_notebook_gpu.py
```

## 2. Start Dual-Model Worker
```bash
export VOICE_MITHI_V2_FLASH_DIR="./mithi-v2-flash"
export VOICE_MITHI_TINY_DIR="./mithi-tiny-weights"
export VOICE_MITHI_MODEL_DIR="./mithi-tiny-weights"
export VOICE_WORKER_TOKEN="<your-secure-random-token>"
.venv-voice-312/bin/python scripts/voice/mithi_worker.py \
  --serve --host 0.0.0.0 --port 8099 --device cuda \
  --flash-model-dir ./mithi-v2-flash \
  --tiny-model-dir ./mithi-tiny-weights
```

Expose port `8099` over HTTPS (e.g., Cloudflare Quick Tunnel), then configure on Render:
- `VOICE_KAGGLE_WORKER_URL`: `https://<tunnel-host>`
- `VOICE_KAGGLE_WORKER_TOKEN`: `<matching-VOICE_WORKER_TOKEN>`
