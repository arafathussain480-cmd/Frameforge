# FrameForge — Mithi Tiny (`Oomni/mithi-tiny`) CPU & Remote Worker Deployment Guide

## 1. Verified Upstream Model Specification
- **Repository:** `https://huggingface.co/Oomni/mithi-tiny`
- **License:** **Apache License 2.0 (`Apache-2.0`)** — commercial use allowed.
- **Architecture & Size:** ~13.2M parameters; compressed `safetensors` weights total ~9.9 MB (`decoder.safetensors`, `writer.safetensors`, `word_encoder.safetensors`, `voices.safetensors`, `config.json`, `chars.json`, `run.py`).
- **Audio Output:** 24 kHz mono 16-bit PCM WAV.
- **Verified Voices (2 total):** `charvi` (female), `satvik` (male). Both voices support all model languages.
- **Supported Languages:** `bn` (Bengali / FrameForge `bn-BD`) and `en` (English / FrameForge `en-US`) among 11 upstream Indian languages (`bn, en, gu, hi, kn, ml, mr, or, pa, ta, te`). FrameForge strictly enforces `bn`/`bn-BD` and `en`/`en-US` and fails explicitly on unsupported languages.
- **Honest Readiness Rule:** Workers always report `evaluationStatus: "not_evaluated"` until real Bangla and English WAVs are synthesized and checked by human listening.

## 2. Infrastructure & Resource Reality Check
| Resource | Minimum / Realistic Requirement |
| --- | --- |
| **Model Weights Disk** | ~10 MB (`Oomni/mithi-tiny` safetensors + JSON + `run.py`) |
| **Python CPU Env Disk** | ~1.2–1.8 GB (CPU-only PyTorch wheel + `transformers>=5.0` + `spacy` `en_core_web_sm` + `misaki`) |
| **Runtime RAM (CPU)** | **1.0–1.5 GB free RAM recommended** (peak ~680 MB–1.1 GB under Python + Torch + spaCy) |
| **CPU** | 2–4 x86_64/ARM64 CPU cores recommended for smooth sentence-by-sentence synthesis |
| **GPU (Optional)** | Not required for Mithi Tiny; Kaggle Free T4 (16 GB VRAM) or Colab Free T4 works via HTTPS worker |

> **Important Free Infrastructure Note:**
> - **Render Free Web Service (512 MB RAM)** will likely **out-of-memory (OOM)** if PyTorch + spaCy runs inside the same container as Node.js.
> - Realistic **$0 free options**:
>   1. **Remote CPU host / Oracle Always Free / personal laptop** (2+ GB RAM) running `scripts/voice/mithi_worker.py --serve` behind an HTTPS tunnel (`VOICE_CPU_WORKER_URL`), OR
>   2. **User-started Kaggle Free GPU (T4) or Google Colab Free** notebook running `scripts/voice/mithi_worker.py --serve --device cuda` behind a temporary HTTPS tunnel (`VOICE_KAGGLE_WORKER_URL` / `VOICE_COLAB_WORKER_URL`), OR
>   3. **Dedicated CPU VPS / Docker host** (>= 2 GB RAM) co-hosting Node + `.venv-voice`.

## 3. Safe CPU-Only Setup & Live WAV Diagnostic (On Target CPU Host)
```bash
# 1. Automated CPU-only setup + model download (outside git tracking)
bash scripts/voice/setup_mithi_cpu.sh --diagnose

# Or manually step-by-step:
python3 -m venv .venv-voice
.venv-voice/bin/python -m pip install --upgrade pip
.venv-voice/bin/python -m pip install -r scripts/voice/requirements-mithi-cpu.txt
.venv-voice/bin/python -m spacy download en_core_web_sm

# 2. Download Oomni/mithi-tiny weights to untracked .local/models/mithi-tiny
.venv-voice/bin/python scripts/voice/mithi_worker.py \
  --download-model --model-dir .local/models/mithi-tiny

# 3. Inspect environment & weights (keeps evaluationStatus="not_evaluated")
VOICE_PYTHON_BIN=.venv-voice/bin/python \
VOICE_MITHI_MODEL_DIR=.local/models/mithi-tiny \
npm run voice:check

# 4. Generate & validate real Bangla + English WAV samples
VOICE_PYTHON_BIN=.venv-voice/bin/python \
VOICE_MITHI_MODEL_DIR=.local/models/mithi-tiny \
npm run voice:diagnose
```

Direct single-utterance WAV commands:
```bash
# Bangla (bn) sample
.venv-voice/bin/python scripts/voice/mithi_worker.py \
  --model-dir .local/models/mithi-tiny \
  --device cpu \
  --lang bn \
  --voice charvi \
  --text "নমস্কার, ফ্রেমফর্জ ভয়েস পরীক্ষা সফল হয়েছে।" \
  --output out_bn.wav \
  --json

# English (en) sample
.venv-voice/bin/python scripts/voice/mithi_worker.py \
  --model-dir .local/models/mithi-tiny \
  --device cpu \
  --lang en \
  --voice satvik \
  --text "Hello from FrameForge, Mithi Tiny English check." \
  --output out_en.wav \
  --json
```

## 4. Controlling Setup from Your Android Phone (Zero Local Model Load)
Your Android phone does **not** run the Python PyTorch model locally. Instead, control the remote CPU/GPU environment from your phone browser + optional **Termux** (`pkg install openssh`):

1. **Option A — Termux SSH to a Remote CPU Host (Oracle/VPS/Home PC):**
   - Open **Termux** on Android -> run `ssh <user>@<remote-host-ip>`.
   - Inside the SSH shell, clone/pull the repo and run `bash scripts/voice/setup_mithi_cpu.sh --diagnose`.
   - Generate a random token: `export VOICE_WORKER_TOKEN="$(openssl rand -hex 24)"`.
   - Start the worker: `.venv-voice/bin/python scripts/voice/mithi_worker.py --serve --host 127.0.0.1 --port 8099 --device cpu --model-dir .local/models/mithi-tiny` and expose it over HTTPS (e.g., Cloudflare Quick Tunnel / reverse proxy).
2. **Option B — Mobile Browser + Kaggle/Colab Free Notebook:**
   - Open Kaggle/Colab in Chrome on Android, create a notebook, pull `scripts/voice/requirements-mithi-cpu.txt` and `scripts/voice/mithi_worker.py`, run `--download-model` and `--serve --device cuda`, and expose an HTTPS tunnel URL + Bearer token.
3. **Wire into FrameForge Render Backend & Verify on Phone:**
   - In Render Dashboard (mobile Chrome), set `VOICE_CPU_WORKER_URL` (or `VOICE_KAGGLE_WORKER_URL`) and matching `*_TOKEN`. Never share tokens in client code.
   - Open FrameForge on Android Chrome -> **Settings -> Voice Automation & Smart CPU/GPU Manager** -> tap **Check CPU/GPU Workers** to verify live `/health` and manage provider/quota settings cleanly from your phone.
