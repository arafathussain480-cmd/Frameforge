import os, subprocess, modal
app = modal.App("frameforge-voice")
image = modal.Image.from_dockerfile("Dockerfile.voice", context_dir=".")
secret = modal.Secret.from_dict({"VOICE_WORKER_TOKEN": os.environ["VOICE_WORKER_TOKEN"], "PORT": "8099"})
@app.function(image=image, memory=4096, cpu=2.0, timeout=3600, scaledown_window=300, secrets=[secret])
@modal.web_server(8099, startup_timeout=300)
def serve():
    subprocess.Popen(["python","mithi_worker.py","--serve","--host","0.0.0.0","--port","8099","--device","cpu","--flash-model-dir","/app/mithi-v2-flash","--tiny-model-dir","/app/mithi-tiny-weights"], cwd="/app")
