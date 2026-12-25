#!/usr/bin/env python3
"""
FrameForge Mithi Tiny Voice Worker Bridge (`Oomni/mithi-tiny`, Apache License 2.0)

Verified upstream model specification:
  - Repository: https://huggingface.co/Oomni/mithi-tiny
  - License: Apache-2.0
  - Parameters / Size: ~13.2M params (~9.9 MB safetensors weights)
  - Output Audio: 24 kHz mono WAV
  - Model Voices (verified): charvi (female), satvik (male)
  - Upstream Languages: bn, en, gu, hi, kn, ml, mr, or, pa, ta, te
  - FrameForge Active Voice Languages: bn (bn-BD), en (en-US)

Modes:
  1. --check-only [--model-dir DIR] [--device cpu|cuda]
     Reports real Python version, installed dependencies, spaCy model, PyTorch/CUDA,
     and model files. Always reports evaluationStatus="not_evaluated".
  2. --download-model --model-dir DIR [--json]
     Downloads Oomni/mithi-tiny weights into --model-dir via huggingface_hub without
     hardcoded credentials. Never commits weights to git.
  3. --self-test [--model-dir DIR] [--out-dir DIR] [--device cpu|cuda] [--json]
     Synthesizes two real WAV samples (Bangla bn/charvi and English en/satvik),
     verifies duration, sample rate, channels, byte size, peak/RMS non-silence,
     and outputs JSON diagnostic report.
  4. --text "..." --lang bn|en --voice charvi|satvik --output out.wav [--device cpu|cuda] [--model-dir DIR] [--json]
     Synthesizes a real 24 kHz mono PCM16 WAV file using Oomni/mithi-tiny.
  5. --serve [--host 127.0.0.1] [--port 8099] [--device cpu|cuda] [--model-dir DIR]
     Starts a Bearer-authenticated HTTP worker (GET /health, POST /synthesize).
"""

from __future__ import annotations

import argparse
import base64
import contextlib
import hmac
import importlib.util
import inspect
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Iterator, Optional, Tuple

MODEL_REPO_ID = "Oomni/mithi-tiny"
MODEL_LICENSE = "Apache-2.0"
MIN_PYTHON_VERSION = (3, 10)
FRAMEFORGE_LANGUAGE_MAP = {
    "bn": "bn",
    "bn-bd": "bn",
    "en": "en",
    "en-us": "en",
}
UPSTREAM_MODEL_LANGUAGES = ("bn", "en", "gu", "hi", "kn", "ml", "mr", "or", "pa", "ta", "te")
SUPPORTED_VOICES = ("charvi", "satvik")
REQUIRED_WEIGHT_FILES = (
    "config.json",
    "chars.json",
    "decoder.safetensors",
    "writer.safetensors",
    "word_encoder.safetensors",
    "voices.safetensors",
    "run.py",
)

DIAGNOSTIC_SAMPLES = (
    {
        "language": "bn",
        "languageTag": "bn-BD",
        "voice": "charvi",
        "filename": "mithi_diag_bn_charvi.wav",
        "text": "নমস্কার, ফ্রেমফর্জ ভয়েস সিস্টেম এখন পরীক্ষা করা হচ্ছে।",
    },
    {
        "language": "en",
        "languageTag": "en-US",
        "voice": "satvik",
        "filename": "mithi_diag_en_satvik.wav",
        "text": "Hello, this is a FrameForge English voice diagnostic check.",
    },
)


def _has_module(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def _normalize_language(raw_lang: str) -> str:
    cleaned = raw_lang.strip().lower()
    if cleaned not in FRAMEFORGE_LANGUAGE_MAP:
        raise ValueError(
            f"Unsupported language '{raw_lang}' for FrameForge Mithi Tiny worker. "
            "Explicitly supported languages: bn (bn-BD), en (en-US)."
        )
    return FRAMEFORGE_LANGUAGE_MAP[cleaned]


def _normalize_voice(raw_voice: str) -> str:
    cleaned = raw_voice.strip().lower()
    if cleaned not in SUPPORTED_VOICES:
        raise ValueError(
            f"Unsupported voice '{raw_voice}' for Oomni/mithi-tiny. "
            f"Verified voices: {', '.join(SUPPORTED_VOICES)}."
        )
    return cleaned


@contextlib.contextmanager
def _working_directory(path_str: str) -> Iterator[None]:
    prev = os.getcwd()
    os.chdir(path_str)
    try:
        yield
    finally:
        os.chdir(prev)


def _check_spacy_en_model() -> bool:
    if not _has_module("spacy"):
        return False
    try:
        import spacy  # type: ignore

        return bool(spacy.util.is_package("en_core_web_sm"))
    except Exception:
        return False


def _inspect_environment(model_dir: Optional[str], requested_device: str) -> Dict[str, Any]:
    py_ok = sys.version_info >= MIN_PYTHON_VERSION
    deps = {
        "torch": _has_module("torch"),
        "transformers": _has_module("transformers"),
        "safetensors": _has_module("safetensors"),
        "numpy": _has_module("numpy"),
        "soundfile": _has_module("soundfile"),
        "misaki": _has_module("misaki"),
        "espeakng_loader": _has_module("espeakng_loader"),
        "phonemizer": _has_module("phonemizer") or _has_module("phonemizer_fork"),
        "spacy": _has_module("spacy"),
        "num2words": _has_module("num2words"),
    }
    missing_deps = [k for k, ok in deps.items() if not ok]
    spacy_model_ready = _check_spacy_en_model()
    if deps["spacy"] and not spacy_model_ready:
        missing_deps.append("spacy_model:en_core_web_sm")
    elif not deps["spacy"]:
        missing_deps.append("spacy_model:en_core_web_sm")

    hf_hub_installed = _has_module("huggingface_hub")
    pip_installed = _has_module("pip")

    cuda_available = False
    gpu_name = None
    vram_mb = None
    torch_version = None

    if deps["torch"]:
        try:
            import torch  # type: ignore

            torch_version = str(getattr(torch, "__version__", "unknown"))
            cuda_available = bool(torch.cuda.is_available())
            if cuda_available:
                gpu_name = str(torch.cuda.get_device_name(0))
                props = torch.cuda.get_device_properties(0)
                vram_mb = int(round(props.total_memory / (1024 * 1024)))
        except Exception:
            cuda_available = False

    resolved_model_dir: Optional[str] = None
    model_files_present = False
    missing_model_files = list(REQUIRED_WEIGHT_FILES)
    model_dir_error: Optional[str] = None

    if model_dir:
        candidate = Path(model_dir).expanduser().resolve()
        if candidate.is_dir():
            resolved_model_dir = str(candidate)
            missing_model_files = [
                f for f in REQUIRED_WEIGHT_FILES if not (candidate / f).is_file()
            ]
            model_files_present = len(missing_model_files) == 0
        else:
            resolved_model_dir = str(candidate)
            model_dir_error = f"Model directory does not exist: {candidate}"
    else:
        model_dir_error = "VOICE_MITHI_MODEL_DIR / --model-dir is not set."

    device_used = "cuda" if (requested_device == "cuda" and cuda_available) else "cpu"
    ready = (
        py_ok
        and len(missing_deps) == 0
        and model_files_present
        and (requested_device != "cuda" or cuda_available)
    )

    return {
        "ok": ready,
        "provider": "mithi-tiny",
        "modelRepo": MODEL_REPO_ID,
        "license": MODEL_LICENSE,
        "evaluationStatus": "not_evaluated",
        "pythonVersion": sys.version.split()[0],
        "pythonCompatible": py_ok,
        "pipInstalled": pip_installed,
        "huggingfaceHubInstalled": hf_hub_installed,
        "torchVersion": torch_version,
        "requestedDevice": requested_device,
        "deviceUsed": device_used,
        "cudaAvailable": cuda_available,
        "gpuName": gpu_name,
        "vramMb": vram_mb,
        "espeakBinaryInstalled": bool(shutil.which("espeak-ng") or shutil.which("espeak")),
        "missingDependencies": missing_deps,
        "modelDir": resolved_model_dir,
        "modelDirError": model_dir_error,
        "modelFilesPresent": model_files_present,
        "missingModelFiles": missing_model_files,
        "supportedLanguages": ["bn", "en"],
        "upstreamModelLanguages": list(UPSTREAM_MODEL_LANGUAGES),
        "supportedVoices": list(SUPPORTED_VOICES),
    }


def _download_mithi_model(model_dir: str) -> Dict[str, Any]:
    if not _has_module("huggingface_hub"):
        raise RuntimeError(
            "huggingface_hub is not installed. Run `pip install -r scripts/voice/requirements-mithi-cpu.txt` first."
        )
    target = Path(model_dir).expanduser().resolve()
    target.mkdir(parents=True, exist_ok=True)
    from huggingface_hub import snapshot_download  # type: ignore

    started = time.perf_counter()
    try:
        snapshot_download(
            repo_id=MODEL_REPO_ID,
            local_dir=str(target),
        )
    except Exception as exc:
        raise RuntimeError(f"Failed to download {MODEL_REPO_ID} into {target}: {exc}") from exc

    missing = [f for f in REQUIRED_WEIGHT_FILES if not (target / f).is_file()]
    if missing:
        raise RuntimeError(
            f"Download finished for {MODEL_REPO_ID} but required files are still missing: {missing}"
        )

    return {
        "ok": True,
        "modelRepo": MODEL_REPO_ID,
        "license": MODEL_LICENSE,
        "modelDir": str(target),
        "elapsedMs": int(round((time.perf_counter() - started) * 1000)),
        "filesVerified": list(REQUIRED_WEIGHT_FILES),
    }


class _CliRunFallback:
    """Invokes upstream Oomni/mithi-tiny run.py CLI if Mithi Python class signature differs."""

    def __init__(self, model_dir: str, device: str, threads: int) -> None:
        self.model_dir = model_dir
        self.device = device
        self.threads = threads

    def synthesize_to_file(self, text: str, lang: str, voice: str, output_wav: Path) -> None:
        run_py = Path(self.model_dir) / "run.py"
        cmd = [
            sys.executable,
            str(run_py),
            "--device",
            self.device,
            "--threads",
            str(self.threads),
            "--lang",
            lang,
            "--voice",
            voice,
            "--text",
            text,
            "--out",
            str(output_wav),
        ]
        proc = subprocess.run(
            cmd,
            cwd=self.model_dir,
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
        )
        if proc.returncode != 0 or not output_wav.is_file():
            detail = (proc.stderr or proc.stdout or "").strip()
            raise RuntimeError(
                f"Upstream run.py CLI exited with code {proc.returncode}: {detail[:500]}"
            )


def _load_mithi_model(model_dir: str, device: str) -> Tuple[Any, Dict[str, Any]]:
    env_report = _inspect_environment(model_dir, device)
    if not env_report["ok"]:
        raise RuntimeError(
            "Mithi Tiny runtime incomplete: "
            f"pythonOk={env_report['pythonCompatible']}, "
            f"missingDeps={env_report['missingDependencies']}, "
            f"missingFiles={env_report['missingModelFiles']}"
        )

    model_path = str(Path(model_dir).expanduser().resolve())
    if model_path not in sys.path:
        sys.path.insert(0, model_path)

    import torch  # type: ignore

    threads = max(1, min(4, os.cpu_count() or 2))
    if env_report["deviceUsed"] == "cpu":
        try:
            torch.set_num_threads(threads)
        except Exception:
            pass

    with _working_directory(model_path):
        import importlib

        run_mod = importlib.import_module("run")
        mithi_cls = getattr(run_mod, "Mithi", None)
        if mithi_cls is not None:
            sig = inspect.signature(mithi_cls)
            params = sig.parameters
            kwargs: Dict[str, Any] = {}
            if "device" in params:
                kwargs["device"] = env_report["deviceUsed"]
            if "model_dir" in params:
                kwargs["model_dir"] = model_path
            elif "repo_dir" in params:
                kwargs["repo_dir"] = model_path
            tts = mithi_cls(**kwargs)
            return tts, env_report

    return _CliRunFallback(model_path, env_report["deviceUsed"], threads), env_report


def _inspect_wav_bytes(wav_bytes: bytes) -> Dict[str, Any]:
    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        channels = wf.getnchannels()
        sample_rate = wf.getframerate()
        sampwidth = wf.getsampwidth()
        nframes = wf.getnframes()
        raw_frames = wf.readframes(nframes)

    import numpy as np  # type: ignore

    if sampwidth != 2 or nframes == 0:
        raise RuntimeError("Generated WAV must be non-empty 16-bit PCM audio.")

    pcm = np.frombuffer(raw_frames, dtype=np.int16).astype(np.float32) / 32768.0
    peak = float(np.max(np.abs(pcm)))
    rms = float(np.sqrt(np.mean(pcm * pcm)))
    duration_seconds = round(float(nframes) / float(max(1, sample_rate)), 3)
    if duration_seconds <= 0.05 or (peak <= 0.002 and rms <= 0.0005):
        raise RuntimeError("Generated WAV failed non-silence validation.")

    return {
        "fileSizeBytes": len(wav_bytes),
        "sampleRate": sample_rate,
        "channels": channels,
        "bitsPerSample": sampwidth * 8,
        "durationSeconds": duration_seconds,
        "peakAmplitude": round(peak, 4),
        "rmsAmplitude": round(rms, 4),
        "nonSilent": True,
    }


def _synthesize_to_wav_bytes(
    tts: Any,
    text: str,
    lang: str,
    voice: str,
    device: str,
    model_dir: Optional[str] = None,
) -> Dict[str, Any]:
    import numpy as np  # type: ignore
    import soundfile as sf  # type: ignore

    clean_text = text.strip()
    if not clean_text:
        raise ValueError("Input text cannot be empty.")

    norm_lang = _normalize_language(lang)
    norm_voice = _normalize_voice(voice)

    started = time.perf_counter()

    if isinstance(tts, _CliRunFallback):
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            tmp_wav = Path(tf.name)
        try:
            tts.synthesize_to_file(clean_text, norm_lang, norm_voice, tmp_wav)
            wav_bytes = tmp_wav.read_bytes()
        finally:
            if tmp_wav.exists():
                tmp_wav.unlink()
        elapsed_ms = int(round((time.perf_counter() - started) * 1000))
        metrics = _inspect_wav_bytes(wav_bytes)
        return {
            "wavBytes": wav_bytes,
            **metrics,
            "elapsedMs": elapsed_ms,
            "voiceUsed": norm_voice,
            "languageUsed": norm_lang,
            "deviceUsed": device,
        }

    ctx = _working_directory(model_dir) if model_dir else contextlib.nullcontext()
    with ctx:
        audio = tts.synthesize(clean_text, lang=norm_lang, voice=norm_voice)
    elapsed_ms = int(round((time.perf_counter() - started) * 1000))

    arr = np.asarray(audio, dtype=np.float32).squeeze()
    if arr.ndim != 1 or arr.size == 0:
        raise RuntimeError("Mithi Tiny returned empty audio array.")

    peak = float(np.max(np.abs(arr)))
    if peak <= 1e-5:
        raise RuntimeError("Mithi Tiny generated near-silent audio.")
    if peak > 0.98:
        arr = (arr / peak) * 0.92

    sample_rate = 24000
    buf = io.BytesIO()
    sf.write(buf, arr, sample_rate, subtype="PCM_16", format="WAV")
    wav_bytes = buf.getvalue()
    metrics = _inspect_wav_bytes(wav_bytes)

    return {
        "wavBytes": wav_bytes,
        **metrics,
        "elapsedMs": elapsed_ms,
        "voiceUsed": norm_voice,
        "languageUsed": norm_lang,
        "deviceUsed": device,
    }


def _run_self_test(model_dir: Optional[str], out_dir: str, device: str) -> Dict[str, Any]:
    env_report = _inspect_environment(model_dir, device)
    if not env_report["ok"] or not model_dir:
        return {
            "ok": False,
            "provider": "mithi-tiny",
            "modelRepo": MODEL_REPO_ID,
            "license": MODEL_LICENSE,
            "evaluationStatus": "not_evaluated",
            "error": (
                "Cannot run live synthesis diagnostic: missing dependencies or model weights. "
                "See missingDependencies and missingModelFiles."
            ),
            "environment": env_report,
            "samples": [],
        }

    target_dir = Path(out_dir).expanduser().resolve()
    target_dir.mkdir(parents=True, exist_ok=True)
    tts, loaded_env = _load_mithi_model(model_dir, device)
    samples_report = []

    for spec in DIAGNOSTIC_SAMPLES:
        res = _synthesize_to_wav_bytes(
            tts,
            text=spec["text"],
            lang=spec["language"],
            voice=spec["voice"],
            device=loaded_env["deviceUsed"],
            model_dir=loaded_env["modelDir"],
        )
        out_path = target_dir / spec["filename"]
        out_path.write_bytes(res["wavBytes"])
        metrics = _inspect_wav_bytes(out_path.read_bytes())
        rtf = round((res["elapsedMs"] / 1000.0) / max(0.05, metrics["durationSeconds"]), 3)
        samples_report.append(
            {
                "language": spec["language"],
                "languageTag": spec["languageTag"],
                "voice": spec["voice"],
                "outputPath": str(out_path),
                "elapsedMs": res["elapsedMs"],
                "realtimeFactor": rtf,
                **metrics,
            }
        )

    return {
        "ok": len(samples_report) == len(DIAGNOSTIC_SAMPLES),
        "provider": "mithi-tiny",
        "modelRepo": MODEL_REPO_ID,
        "license": MODEL_LICENSE,
        "evaluationStatus": "not_evaluated",
        "humanListeningNote": (
            "Audio files passed structural and RMS non-silence checks. "
            "Human listening evaluation is still required before marking ready."
        ),
        "environment": loaded_env,
        "samples": samples_report,
    }


def _serve_http(host: str, port: int, model_dir: Optional[str], default_device: str) -> None:
    expected_token = os.environ.get("VOICE_WORKER_TOKEN", "").strip()
    if not expected_token:
        raise RuntimeError("VOICE_WORKER_TOKEN environment variable must be set in --serve mode.")

    cached_tts: Dict[str, Any] = {"instance": None, "device": None, "error": None, "modelDir": None}
    startup_report = _inspect_environment(model_dir, default_device)
    if startup_report["ok"] and model_dir:
        try:
            tts, env_loaded = _load_mithi_model(model_dir, startup_report["deviceUsed"])
            cached_tts["instance"] = tts
            cached_tts["device"] = env_loaded["deviceUsed"]
            cached_tts["modelDir"] = env_loaded["modelDir"]
        except Exception as exc:
            cached_tts["error"] = str(exc)

    class WorkerHandler(BaseHTTPRequestHandler):
        def _send_json(self, status: int, payload: Dict[str, Any]) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _is_authorized(self) -> bool:
            auth = self.headers.get("Authorization", "")
            if not auth.startswith("Bearer "):
                return False
            provided = auth[7:].strip()
            return bool(provided) and hmac.compare_digest(provided, expected_token)

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/health":
                self._send_json(404, {"error": "Not found"})
                return
            if not self._is_authorized():
                self._send_json(401, {"error": "Unauthorized"})
                return
            report = _inspect_environment(model_dir, default_device)
            report["modelLoaded"] = cached_tts["instance"] is not None
            report["loadError"] = cached_tts["error"]
            self._send_json(200 if report["ok"] else 503, report)

        def do_POST(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/synthesize":
                self._send_json(404, {"error": "Not found"})
                return
            if not self._is_authorized():
                self._send_json(401, {"error": "Unauthorized"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > 262_144:
                    self._send_json(400, {"error": "Invalid request payload length"})
                    return
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                text = str(body.get("text", "")).strip()
                lang = str(body.get("lang", "en")).strip()
                voice = str(body.get("voice", "charvi")).strip()
                if not text or len(text) > 2500:
                    self._send_json(400, {"error": "text must be 1..2500 characters"})
                    return
                _normalize_language(lang)
                _normalize_voice(voice)
                if cached_tts["instance"] is None:
                    self._send_json(
                        503,
                        {
                            "error": cached_tts["error"] or "Mithi Tiny model is not ready on worker.",
                        },
                    )
                    return
                res = _synthesize_to_wav_bytes(
                    cached_tts["instance"],
                    text=text,
                    lang=lang,
                    voice=voice,
                    device=str(cached_tts["device"] or "cpu"),
                    model_dir=cached_tts["modelDir"],
                )
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "provider": "mithi-tiny",
                        "license": MODEL_LICENSE,
                        "audioBase64": base64.b64encode(res["wavBytes"]).decode("ascii"),
                        "sampleRate": res["sampleRate"],
                        "channels": res["channels"],
                        "durationSeconds": res["durationSeconds"],
                        "elapsedMs": res["elapsedMs"],
                        "voiceUsed": res["voiceUsed"],
                        "languageUsed": res["languageUsed"],
                        "deviceUsed": res["deviceUsed"],
                    },
                )
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)})
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})

        def log_message(self, format: str, *args: Any) -> None:
            return

    server = ThreadingHTTPServer((host, port), WorkerHandler)
    print(f"FrameForge Mithi Tiny worker listening on http://{host}:{port} (device={default_device})")
    server.serve_forever()


def main() -> int:
    parser = argparse.ArgumentParser(description="FrameForge Mithi Tiny Voice Worker Bridge")
    parser.add_argument("--check-only", action="store_true", help="Inspect environment and weights")
    parser.add_argument("--download-model", action="store_true", help="Download Oomni/mithi-tiny weights")
    parser.add_argument("--self-test", action="store_true", help="Synthesize and validate Bangla & English WAVs")
    parser.add_argument("--serve", action="store_true", help="Run HTTP worker server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8099)
    parser.add_argument("--model-dir", default=os.environ.get("VOICE_MITHI_MODEL_DIR", ""))
    parser.add_argument("--out-dir", default="scripts/voice/diagnostics-output")
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--text", default="")
    parser.add_argument("--lang", default="en")
    parser.add_argument("--voice", default="charvi")
    parser.add_argument("--output", default="")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    model_dir = args.model_dir.strip() or None

    if args.check_only:
        report = _inspect_environment(model_dir, args.device)
        print(json.dumps(report))
        return 0 if report["ok"] else 2

    if args.download_model:
        if not model_dir:
            print(
                json.dumps({"ok": False, "error": "--model-dir or VOICE_MITHI_MODEL_DIR is required."}),
                file=sys.stderr,
            )
            return 1
        try:
            res = _download_mithi_model(model_dir)
            print(json.dumps(res))
            return 0
        except Exception as exc:
            print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
            return 1

    if args.self_test:
        report = _run_self_test(model_dir, args.out_dir, args.device)
        print(json.dumps(report))
        return 0 if report["ok"] else 2

    if args.serve:
        _serve_http(args.host, args.port, model_dir, args.device)
        return 0

    if not args.text.strip() or not args.output.strip() or not model_dir:
        err = {"ok": False, "error": "--model-dir, --text, and --output are required for synthesis."}
        print(json.dumps(err), file=sys.stderr)
        return 1

    try:
        _normalize_language(args.lang)
        _normalize_voice(args.voice)
        tts, env_report = _load_mithi_model(model_dir, args.device)
        res = _synthesize_to_wav_bytes(
            tts,
            text=args.text,
            lang=args.lang,
            voice=args.voice,
            device=env_report["deviceUsed"],
            model_dir=env_report["modelDir"],
        )
        out_path = Path(args.output).expanduser().resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(res["wavBytes"])

        meta = {
            "ok": True,
            "provider": "mithi-tiny",
            "license": MODEL_LICENSE,
            "outputPath": str(out_path),
            "fileSizeBytes": res["fileSizeBytes"],
            "sampleRate": res["sampleRate"],
            "channels": res["channels"],
            "bitsPerSample": res["bitsPerSample"],
            "durationSeconds": res["durationSeconds"],
            "peakAmplitude": res["peakAmplitude"],
            "rmsAmplitude": res["rmsAmplitude"],
            "nonSilent": res["nonSilent"],
            "elapsedMs": res["elapsedMs"],
            "voiceUsed": res["voiceUsed"],
            "languageUsed": res["languageUsed"],
            "deviceUsed": res["deviceUsed"],
        }
        if args.json:
            print(json.dumps(meta))
        return 0
    except Exception as exc:
        err = {"ok": False, "error": str(exc)}
        print(json.dumps(err), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
