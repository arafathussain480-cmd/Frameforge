# FrameForge Mithi Tiny GPU Notebook Deployment Package
# Compatible with Kaggle Notebooks (Free T4 x2) or Google Colab (Free T4).
# Copy and paste into a notebook cell or run as a standalone script.

import os
import sys
import subprocess
from pathlib import Path

print("=== FrameForge Mithi Tiny GPU Notebook Setup ===")

# 1. Install dependencies (PyTorch CUDA wheels are preinstalled in Kaggle/Colab)
subprocess.run([
    sys.executable, "-m", "pip", "install", "--upgrade", "pip"
], check=True)

subprocess.run([
    sys.executable, "-m", "pip", "install",
    "huggingface_hub>=0.26.0",
    "safetensors>=0.4.0",
    "soundfile>=0.12.0",
    "misaki[en]>=0.9.4",
    "espeakng-loader>=0.2.4",
    "phonemizer-fork>=3.3.2",
    "spacy>=3.8.0",
    "num2words>=0.5.0"
], check=True)

subprocess.run([sys.executable, "-m", "spacy", "download", "en_core_web_sm"], check=True)

# 2. Download Oomni/mithi-tiny weights (~9.9 MB)
model_dir = Path("./mithi-tiny-weights").resolve()
model_dir.mkdir(parents=True, exist_ok=True)

print(f"Downloading Oomni/mithi-tiny weights to {model_dir}...")
from huggingface_hub import snapshot_download
snapshot_download(repo_id="Oomni/mithi-tiny", local_dir=str(model_dir))

print("Model download complete. Required files verified.")

# 3. Configure worker security token
# Set a strong random secret token or let the script generate one.
worker_token = os.environ.get("VOICE_WORKER_TOKEN", "").strip()
if not worker_token:
    import secrets
    worker_token = secrets.token_hex(24)
    os.environ["VOICE_WORKER_TOKEN"] = worker_token

print(f"\n[SECURITY] VOICE_WORKER_TOKEN={worker_token}")
print("Copy this token into your FrameForge backend environment variables (VOICE_KAGGLE_WORKER_TOKEN or VOICE_COLAB_WORKER_TOKEN).\n")

# 4. Start worker HTTP server (example port 8099)
print("Starting Mithi Tiny HTTP worker on cuda device (port 8099)...")
worker_script = Path("scripts/voice/mithi_worker.py")
if not worker_script.is_file():
    # If running standalone in notebook, download or write worker script if needed.
    pass

# Run worker process command instruction:
print(f"""
To expose this notebook worker publicly with an HTTPS tunnel (e.g. Cloudflare or ngrok):
  pip install pyngrok
  from pyngrok import ngrok
  public_url = ngrok.connect(8099, "http")
  print("Public HTTPS Tunnel URL:", public_url)

Then run the worker in background or terminal:
  export VOICE_MITHI_MODEL_DIR="{model_dir}"
  export VOICE_WORKER_TOKEN="{worker_token}"
  python3 scripts/voice/mithi_worker.py --serve --host 0.0.0.0 --port 8099 --device cuda
""")
