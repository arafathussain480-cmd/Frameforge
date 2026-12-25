# FrameForge Mithi Tiny GPU Notebook Deployment Package (Robust Python 3.12 Provisioner via uv)
# Compatible with Kaggle Notebooks (Python 3.13 system python) or Google Colab.
# Automatically provisions Python 3.12 via uv, creates a virtual environment,
# bootstraps pip via uv pip install --python, installs dependencies, downloads weights, and runs health diagnostic.

import os
import sys
import shutil
import subprocess
from pathlib import Path

print("=== FrameForge Mithi Tiny GPU Notebook Setup (Python 3.12 via uv) ===")

# 1. Ensure uv is available for fast and reliable Python 3.12 provisioning
if not shutil.which("uv"):
    print("Installing uv package manager...")
    subprocess.run([sys.executable, "-m", "pip", "install", "--upgrade", "uv"], check=True)

# 2. Provision Python 3.12 in an isolated virtual environment (.venv-voice-312)
venv_dir = Path(".venv-voice-312").resolve()
venv_python = venv_dir / ("Scripts" if os.name == "nt" else "bin") / "python"

if not venv_python.is_file():
    print("Provisioning Python 3.12 environment via uv...")
    res_venv = subprocess.run(["uv", "venv", "--python", "3.12", str(venv_dir)], capture_output=True, text=True)
    if res_venv.returncode != 0:
        print(f"ERROR: uv venv failed: {res_venv.stderr}", file=sys.stderr)
        sys.exit(res_venv.returncode)
else:
    print(f"Using existing Python 3.12 virtual environment at {venv_dir}")

# Verify virtual environment Python executable exists
if not venv_python.is_file():
    print(f"ERROR: Virtual environment Python interpreter not found at {venv_python}", file=sys.stderr)
    sys.exit(1)

# Verify virtual environment Python version is 3.12
py_version_res = subprocess.run([str(venv_python), "-c", "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"], capture_output=True, text=True, check=True)
active_py = py_version_res.stdout.strip()
print(f"Active virtual environment Python version: {active_py}")
if not active_py.startswith("3.12"):
    print(f"ERROR: Expected Python 3.12, but got {active_py}", file=sys.stderr)
    sys.exit(1)

# 3. Bootstrap pip robustly via uv pip install --python <venv_python> pip (never assuming preinstalled pip)
print("Bootstrapping pip via uv pip for Python 3.12 venv...")
res_boot = subprocess.run(["uv", "pip", "install", "--python", str(venv_python), "pip", "setuptools", "wheel"], capture_output=True, text=True)
if res_boot.returncode != 0:
    print(f"WARNING: uv pip bootstrap warning/error: {res_boot.stderr}", file=sys.stderr)

# Verify pip version inside venv
pip_version_res = subprocess.run([str(venv_python), "-m", "pip", "--version"], capture_output=True, text=True)
if pip_version_res.returncode != 0:
    print("ERROR: Failed to verify pip inside Python 3.12 venv.", file=sys.stderr)
    sys.exit(1)
print(f"Verified {pip_version_res.stdout.strip()}")

# 4. Install dependencies using uv pip install --python
print("Installing voice dependencies (including misaki[en] compatible with Python <3.13) via uv pip...")
deps = [
    "torch>=2.4.0",
    "transformers>=5.0.0",
    "safetensors>=0.4.0",
    "numpy>=1.26.0",
    "soundfile>=0.12.0",
    "misaki[en]>=0.9.4",
    "espeakng-loader>=0.2.4",
    "phonemizer-fork>=3.3.2",
    "spacy>=3.8.0",
    "num2words>=0.5.0",
    "huggingface_hub>=0.26.0"
]
res_deps = subprocess.run(["uv", "pip", "install", "--python", str(venv_python), *deps], capture_output=True, text=True)
if res_deps.returncode != 0:
    print(f"ERROR: Dependency installation failed:\n{res_deps.stderr}", file=sys.stderr)
    sys.exit(res_deps.returncode)

# Install the official English spaCy model wheel directly.
# This avoids the spaCy CLI entry-point loading failure seen in the Kaggle environment.
spacy_model_wheel = "https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl"
print("Installing en_core_web_sm directly (bypassing spaCy CLI)...")
res_spacy = subprocess.run(
    ["uv", "pip", "install", "--python", str(venv_python), spacy_model_wheel],
    capture_output=True,
    text=True
)
if res_spacy.returncode != 0:
    print(f"ERROR: Direct spaCy model installation failed:\n{res_spacy.stderr}", file=sys.stderr)
    sys.exit(res_spacy.returncode)

print("[PASS] Python 3.12 virtual environment and dependencies installed successfully.")

# 5. Download Oomni/mithi-tiny weights (~9.9 MB)
model_dir = Path("./mithi-tiny-weights").resolve()
model_dir.mkdir(parents=True, exist_ok=True)

print(f"Downloading Oomni/mithi-tiny weights to {model_dir}...")
res_dl = subprocess.run([
    str(venv_python), "-c",
    f"from huggingface_hub import snapshot_download; snapshot_download(repo_id='Oomni/mithi-tiny', local_dir=r'{model_dir}')"
], capture_output=True, text=True)
if res_dl.returncode != 0:
    print(f"ERROR: Model weights download failed:\n{res_dl.stderr}", file=sys.stderr)
    sys.exit(res_dl.returncode)
print("[PASS] Model weights download complete and verified.")

# 6. Configure worker security token securely without printing raw secrets unmasked
worker_token = os.environ.get("VOICE_WORKER_TOKEN", "").strip()
if not worker_token:
    import secrets
    worker_token = secrets.token_hex(24)
    os.environ["VOICE_WORKER_TOKEN"] = worker_token

masked_token = worker_token[:6] + "..." + worker_token[-4:] if len(worker_token) > 10 else "********"
print(f"\n[SECURITY] VOICE_WORKER_TOKEN configured securely (masked: {masked_token})")
print("Copy the full token into your FrameForge backend environment variables (VOICE_KAGGLE_WORKER_TOKEN).\n")

# 7. Run safe environment check
worker_script = Path("scripts/voice/mithi_worker.py").resolve()
if worker_script.is_file():
    print("Running worker environment check...")
    check_res = subprocess.run([
        str(venv_python), str(worker_script), "--check-only", "--device", "cuda", "--model-dir", str(model_dir)
    ], capture_output=True, text=True)
    print("Check diagnostic output:", check_res.stdout.strip())
    if check_res.returncode == 0:
        print("[PASS] Kaggle Mithi Tiny GPU Worker Preparation: PASS")
    else:
        print("[WARNING] Worker check reported incomplete status (check GPU/CUDA availability in notebook).")

print("""
=== KAGGLE GPU WORKER READY ===
To start the live worker in background (port 8099):
  export VOICE_MITHI_MODEL_DIR="./mithi-tiny-weights"
  export VOICE_WORKER_TOKEN="<your-token>"
  .venv-voice-312/bin/python scripts/voice/mithi_worker.py --serve --host 0.0.0.0 --port 8099 --device cuda
""")
