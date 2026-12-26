# FrameForge — Final Mithi-Only Bilingual Voice Architecture Deployment Runbook
# Models:
#   - Bengali Cartoon Voice: Mithi v2 Flash ("Oomni/mithi-v2-flash" at /kaggle/working/Frameforge/mithi-v2-flash, Apache-2.0)
#   - English Cinematic Voice: Mithi Tiny ("Oomni/mithi-tiny" at /kaggle/working/Frameforge/mithi-tiny-weights, Apache-2.0)
#
# Worker Path: scripts/voice/mithi_worker.py
# Local Worker: http://127.0.0.1:8099 (Endpoints: /health, /synthesize)
# Authentication: Bearer token (VOICE_WORKER_TOKEN / VOICE_KAGGLE_WORKER_TOKEN)

## 1. Kaggle Notebook One-Command Setup & Model Download Cell
# Run this in Kaggle GPU (T4) notebook:
%cd /kaggle/working/Frameforge
!git pull --ff-only origin main

# Provision Python 3.12 via uv, bootstrap pip, install dependencies, and download BOTH Mithi models:
!python3 scripts/voice/deploy_notebook_v2.py
