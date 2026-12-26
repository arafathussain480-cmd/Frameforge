# FrameForge Mithi-Only Bilingual GPU Notebook Deployment Package (Python 3.12 via uv)
# Downloads BOTH primary voice models:
#   1. Mithi v2 Flash ("Oomni/mithi-v2-flash" -> ./mithi-v2-flash) for Bengali Cartoon/narration.
#   2. Mithi Tiny ("Oomni/mithi-tiny" -> ./mithi-tiny-weights) for English Cinematic/narration.

import os
import sys
import shutil
import subprocess
from pathlib import Path

print("=== FrameForge Mithi-Only Bilingual GPU Notebook Setup ===")

if not shutil.which("uv"):
    print("Installing uv package manager...")
    subprocess.run([sys.executable, "-m", "pip", "install", "--upgrade", "uv"], check=True)

venv_dir = Path(".venv-voice-312").resolve()
venv_python = venv_dir / ("Scripts" if os.name == "nt" else "bin") / "python"

if not venv_python.is_file():
    print("Provisioning Python 3.12 environment via uv...")
    subprocess.run(["uv", "venv", "--python", "3.12", str(venv_dir)], check=True)

print("Bootstrapping pip via uv pip...")
subprocess.run(["uv", "pip", "install", "--python", str(venv_python), "pip", "setuptools", "wheel"], check=True)

print("Installing voice dependencies (torch, transformers, misaki[en], spacy, sentencepiece)...")
deps = [
    "torch>=2.4.0",
    "transformers>=5.0.0",
    "safetensors>=0.4.0",
    "sentencepiece>=0.2.0",
    "numpy>=1.26.0",
    "soundfile>=0.12.0",
    "misaki[en]>=0.9.4",
    "espeakng-loader>=0.2.4",
    "phonemizer-fork>=3.3.2",
    "spacy>=3.8.0",
    "num2words>=0.5.0",
    "huggingface_hub>=0.26.0"
]
subprocess.run(["uv", "pip", "install", "--python", str(venv_python), *deps], check=True)
subprocess.run([str(venv_python), "-m", "spacy", "download", "en_core_web_sm"], check=True)
print("[PASS] Python 3.12 venv and dependencies installed.")

# Reuse existing complete model folders; download only if files are missing.
from huggingface_hub import snapshot_download

models = [
    ("Mithi v2 Flash (Bengali)", "Oomni/mithi-v2-flash",
     Path("./mithi-v2-flash"), ["voices.safetensors", "config.json", "run.py"]),
    ("Mithi Tiny (English)", "Oomni/mithi-tiny",
     Path("./mithi-tiny-weights"), ["voices.safetensors", "chars.json", "word_encoder.safetensors"]),
]

for label, repo, model_dir, required in models:
    missing = [name for name in required if not (model_dir / name).is_file()]
    if not missing:
        print(f"[REUSE] {label}: existing model files verified.")
        continue
    print(f"[DOWNLOAD] {label}: missing {missing}")
    model_dir.mkdir(parents=True, exist_ok=True)
    snapshot_download(repo_id=repo, local_dir=str(model_dir))
    missing = [name for name in required if not (model_dir / name).is_file()]
    if missing:
        raise RuntimeError(f"{label} incomplete after download: {missing}")

print("[PASS] Both Mithi model folders verified.")

worker_token = os.environ.get("VOICE_WORKER_TOKEN", "").strip()
if not worker_token:
    import secrets
    worker_token = secrets.token_hex(24)
    os.environ["VOICE_WORKER_TOKEN"] = worker_token

masked_token = worker_token[:6] + "..." + worker_token[-4:] if len(worker_token) > 10 else "********"
print(f"\n[SECURITY] VOICE_WORKER_TOKEN configured securely (masked: {masked_token})")
print("Set VOICE_KAGGLE_WORKER_TOKEN on Render to this token.\n")

print("""
=== MITHI-ONLY BILINGUAL WORKER READY ===
To start the dual-model live worker (Mithi v2 Flash for Bengali + Mithi Tiny for English):
  export VOICE_MITHI_V2_FLASH_DIR="./mithi-v2-flash"
  export VOICE_MITHI_TINY_DIR="./mithi-tiny-weights"
  export VOICE_MITHI_MODEL_DIR="./mithi-tiny-weights"
  export VOICE_WORKER_TOKEN="<your-token>"
  .venv-voice-312/bin/python scripts/voice/mithi_worker.py --serve --host 0.0.0.0 --port 8099 --device cuda --flash-model-dir ./mithi-v2-flash --tiny-model-dir ./mithi-tiny-weights
""")
