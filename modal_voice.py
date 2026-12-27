"""
FrameForge Mithi-Only Dual-Model Voice Worker — Modal Serverless Deployment

- Hosts BOTH Apache-2.0 Mithi models inside one container built from Dockerfile.voice:
  1. mithi-v2-flash (Oomni/mithi-v2-flash, ~199 MB) — primary for Bangla (bn-BD)
  2. mithi-tiny     (Oomni/mithi-tiny, ~9.9 MB)     — primary for English (en-US)
- Scale-to-zero (scaledown_window=60) so idle time costs $0.
- Bearer token auth required on GET /health and POST /synthesize via VOICE_WORKER_TOKEN.
- Stable HTTPS URL printed by `modal deploy modal_voice.py`.
- Never prints secret values.
"""

import os
import subprocess
import modal

token = os.environ.get("VOICE_WORKER_TOKEN", "").strip()
if not token:
    raise RuntimeError(
        "VOICE_WORKER_TOKEN must be set in the deploy environment before running `modal deploy modal_voice.py`. "
        "In GitHub Actions, set repository secret VOICE_WORKER_TOKEN."
    )

app = modal.App("frameforge-voice")

image = modal.Image.from_dockerfile("Dockerfile.voice", context_dir=".")

secret = modal.Secret.from_dict(
    {
        "VOICE_WORKER_TOKEN": token,
        "PORT": "8099",
        "OMP_NUM_THREADS": "1",
        "MKL_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "PYTHONUNBUFFERED": "1",
    }
)


@app.function(
    image=image,
    memory=4096,
    cpu=2.0,
    timeout=3600,
    scaledown_window=60,
    min_containers=0,
    secrets=[secret],
)
@modal.web_server(8099, startup_timeout=300)
def serve():
    print("Starting FrameForge Mithi-only bilingual worker (mithi-v2-flash + mithi-tiny) on port 8099...")
    subprocess.Popen(
        [
            "python",
            "mithi_worker.py",
            "--serve",
            "--host",
            "0.0.0.0",
            "--port",
            "8099",
            "--device",
            "cpu",
            "--flash-model-dir",
            "/app/mithi-v2-flash",
            "--tiny-model-dir",
            "/app/mithi-tiny-weights",
        ],
        cwd="/app",
    )
