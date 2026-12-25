# FrameForge — Live Mithi Tiny Worker Deployment & Connection Guide

## 1. Environment Variables Required (Backend / Render)
When connecting a remote CPU worker or temporary Kaggle/Colab GPU worker to FrameForge, set these environment variables on your backend:
- `VOICE_KAGGLE_WORKER_URL` (or `VOICE_COLAB_WORKER_URL` or `VOICE_CPU_WORKER_URL`): `https://<tunnel-subdomain>.trycloudflare.com` (must be HTTPS unless `VOICE_ALLOW_LOCALHOST_WORKERS=true`).
- `VOICE_KAGGLE_WORKER_TOKEN` (or `VOICE_COLAB_WORKER_TOKEN` or `VOICE_CPU_WORKER_TOKEN`): `<shared-secret-bearer-token>` matching `VOICE_WORKER_TOKEN` on the worker.

## 2. Safe Worker Health-Check Command (No Audio / Quota Consumption)
You can test the remote worker health endpoint (`GET /health`) directly using `curl` with Bearer authentication:
```bash
curl -i -X GET \
  -H "Authorization: Bearer <your-shared-secret-token>" \
  "https://<your-worker-https-url>/health"
```
*Expected successful response (`HTTP 200 OK`):*
```json
{
  "ok": true,
  "provider": "mithi-tiny",
  "modelRepo": "Oomni/mithi-tiny",
  "license": "Apache-2.0",
  "evaluationStatus": "not_evaluated",
  "deviceUsed": "cuda",
  "modelLoaded": true,
  "supportedLanguages": ["bn", "en"],
  "supportedVoices": ["charvi", "satvik"]
}
```

## 3. Separate Live Synthesis Test Command (Real WAV Generation)
To test speech generation (`POST /synthesize`) from the backend or CLI without running full video pipelines:
```bash
# Bangla (bn) test
python3 scripts/voice/mithi_worker.py \
  --model-dir .local/models/mithi-tiny \
  --device cuda \
  --lang bn \
  --voice charvi \
  --text "নমস্কার, ফ্রেমফর্জ লাইভ ভয়েস পরীক্ষা সফল।" \
  --output test_live_bn.wav \
  --json

# English (en) test
python3 scripts/voice/mithi_worker.py \
  --model-dir .local/models/mithi-tiny \
  --device cuda \
  --lang en \
  --voice satvik \
  --text "Hello, FrameForge live voice synthesis check." \
  --output test_live_en.wav \
  --json
```

## 4. Kaggle / Colab GPU Notebook Deployment Package (`scripts/voice/deploy_notebook_gpu.py`)
1. Open a new Kaggle or Colab notebook (GPU T4 enabled).
2. Run the deployment script to install dependencies and download `Oomni/mithi-tiny`:
   ```python
   !python3 scripts/voice/deploy_notebook_gpu.py
   ```
3. Start the HTTP worker server behind an HTTPS tunnel:
   ```bash
   export VOICE_MITHI_MODEL_DIR="./mithi-tiny-weights"
   export VOICE_WORKER_TOKEN="<your-secure-random-token>"
   python3 scripts/voice/mithi_worker.py --serve --host 0.0.0.0 --port 8099 --device cuda &
   ```
4. Expose via Cloudflare Quick Tunnel (`cloudflared tunnel --url http://localhost:8099`) or `pyngrok`.
5. Paste the resulting HTTPS URL into `VOICE_KAGGLE_WORKER_URL` and the token into `VOICE_KAGGLE_WORKER_TOKEN`.
