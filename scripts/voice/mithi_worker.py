#!/usr/bin/env python3
"""
FrameForge Mithi-Only Bilingual Voice Worker Bridge

Active Models (Apache License 2.0, zero paid APIs, zero Gemini TTS):
  1. Model A — Bengali Cartoon Voice (`mithi-v2-flash`)
     - Repository: https://huggingface.co/Oomni/mithi-v2-flash
     - License: Apache-2.0
     - Language primary: bn (bn-BD); secondary: en (en-US)
     - Env dir: VOICE_MITHI_V2_FLASH_DIR (default: ./mithi-v2-flash)
     - Verified voices (10): satvik, anirban, nakul, vasant, siddhant (male),
                             charvi, ahana, vaidehi, malini, jahnavi (female)

  2. Model B — English Cinematic Voice (`mithi-tiny`)
     - Repository: https://huggingface.co/Oomni/mithi-tiny
     - License: Apache-2.0
     - Parameters / Size: ~13.2M params (~9.9 MB safetensors weights)
     - Language primary: en (en-US); secondary: bn (bn-BD)
     - Env dir: VOICE_MITHI_TINY_DIR or VOICE_MITHI_MODEL_DIR (default: ./mithi-tiny-weights)
     - Verified voices (2): charvi (female), satvik (male)

Modes:
  1. --check-only [--model mithi-tiny|mithi-v2-flash|all] [--model-dir DIR]
                  [--flash-model-dir DIR] [--tiny-model-dir DIR] [--device cpu|cuda]
     Reports real Python version, installed dependencies, spaCy model, PyTorch/CUDA,
     and per-model weight file status. Always reports evaluationStatus="not_evaluated".
  2. --download-model [--model mithi-tiny|mithi-v2-flash] --model-dir DIR [--json]
     Downloads the selected Mithi model weights via huggingface_hub without hardcoded credentials.
  3. --self-test [--model mithi-tiny|mithi-v2-flash] [--model-dir DIR] [--out-dir DIR] [--device cpu|cuda] [--json]
     Synthesizes real Bangla and English diagnostic WAV samples and validates structure + non-silence.
  4. --text "..." --lang bn|en --voice VOICE --output out.wav [--model mithi-tiny|mithi-v2-flash]
     [--model-dir DIR] [--device cpu|cuda] [--json]
     Synthesizes a real 24 kHz mono PCM16 WAV file using the selected Mithi model.
  5. --serve [--host 127.0.0.1] [--port 8099] [--device cpu|cuda]
             [--model-dir DIR] [--flash-model-dir DIR] [--tiny-model-dir DIR]
     Starts a Bearer-authenticated HTTP worker (GET /health, POST /synthesize) supporting BOTH models.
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
import threading
import time
import urllib.parse
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple

# Backward-compatible default constants for Mithi Tiny
MODEL_REPO_ID = "Oomni/mithi-tiny"
MODEL_LICENSE = "Apache-2.0"
FLASH_MODEL_REPO_ID = "Oomni/mithi-v2-flash"
MIN_PYTHON_VERSION = (3, 10)

FRAMEFORGE_LANGUAGE_MAP = {
    "bn": "bn",
    "bn-bd": "bn",
    "en": "en",
    "en-us": "en",
}
UPSTREAM_MODEL_LANGUAGES = ("bn", "en", "gu", "hi", "kn", "ml", "mr", "or", "pa", "ta", "te")

SUPPORTED_VOICES = ("charvi", "satvik")
FLASH_SUPPORTED_VOICES = (
    "satvik",
    "anirban",
    "nakul",
    "vasant",
    "siddhant",
    "charvi",
    "ahana",
    "vaidehi",
    "malini",
    "jahnavi",
)

REQUIRED_WEIGHT_FILES = (
    "config.json",
    "chars.json",
    "decoder.safetensors",
    "writer.safetensors",
    "word_encoder.safetensors",
    "voices.safetensors",
    "run.py",
)

FLASH_REQUIRED_FILES = (
    "config.json",
    "run.py",
)

MODEL_REGISTRY: Dict[str, Dict[str, Any]] = {
    "mithi-v2-flash": {
        "modelId": "mithi-v2-flash",
        "repoId": FLASH_MODEL_REPO_ID,
        "license": MODEL_LICENSE,
        "primaryForLanguage": "bn",
        "supportedLanguages": ("bn", "en"),
        "supportedVoices": FLASH_SUPPORTED_VOICES,
        "defaultVoiceByLang": {"bn": "charvi", "en": "satvik"},
        "envVars": ("VOICE_MITHI_V2_FLASH_DIR",),
        "defaultDirName": "mithi-v2-flash",
        "requiredFiles": FLASH_REQUIRED_FILES,
        "requiresAnySafetensors": True,
    },
    "mithi-tiny": {
        "modelId": "mithi-tiny",
        "repoId": MODEL_REPO_ID,
        "license": MODEL_LICENSE,
        "primaryForLanguage": "en",
        "supportedLanguages": ("bn", "en"),
        "supportedVoices": SUPPORTED_VOICES,
        "defaultVoiceByLang": {"bn": "charvi", "en": "satvik"},
        "envVars": ("VOICE_MITHI_TINY_DIR", "VOICE_MITHI_MODEL_DIR"),
        "defaultDirName": "mithi-tiny-weights",
        "requiredFiles": REQUIRED_WEIGHT_FILES,
        "requiresAnySafetensors": False,
    },
}

MODEL_ID_ALIASES = {
    "mithi-v2-flash": "mithi-v2-flash",
    "oomni/mithi-v2-flash": "mithi-v2-flash",
    "flash": "mithi-v2-flash",
    "mithi-tiny": "mithi-tiny",
    "oomni/mithi-tiny": "mithi-tiny",
    "tiny": "mithi-tiny",
}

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

_MODEL_LOAD_LOCK = threading.Lock()


def _has_module(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def _normalize_language(raw_lang: str) -> str:
    cleaned = raw_lang.strip().lower()
    if cleaned not in FRAMEFORGE_LANGUAGE_MAP:
        raise ValueError(
            f"Unsupported language '{raw_lang}' for FrameForge Mithi worker. "
            "Explicitly supported languages: bn (bn-BD), en (en-US)."
        )
    return FRAMEFORGE_LANGUAGE_MAP[cleaned]


def _normalize_model_id(raw_model: str) -> str:
    cleaned = raw_model.strip().lower()
    if cleaned == "gemini-tts" or "gemini" in cleaned:
        raise ValueError(
            f"Unsupported provider '{raw_model}': Gemini TTS is permanently disabled in FrameForge's "
            "Mithi-only voice architecture. Use 'mithi-v2-flash' or 'mithi-tiny'."
        )
    if cleaned not in MODEL_ID_ALIASES:
        raise ValueError(
            f"Unsupported model '{raw_model}' for FrameForge Mithi worker. "
            "Supported models: mithi-v2-flash, mithi-tiny."
        )
    return MODEL_ID_ALIASES[cleaned]


def _normalize_voice(raw_voice: str, model_id: str = "mithi-tiny") -> str:
    norm_model = _normalize_model_id(model_id)
    spec = MODEL_REGISTRY[norm_model]
    allowed_voices = spec["supportedVoices"]
    cleaned = raw_voice.strip().lower()
    if cleaned not in allowed_voices:
        raise ValueError(
            f"Unsupported voice '{raw_voice}' for {spec['repoId']}. "
            f"Verified voices: {', '.join(allowed_voices)}."
        )
    return cleaned


def _primary_model_for_language(lang_code: str) -> Tuple[str, str]:
    if lang_code == "bn":
        return ("mithi-v2-flash", "mithi-tiny")
    return ("mithi-tiny", "mithi-v2-flash")


def _resolve_model_dirs(
    explicit_model_dir: Optional[str] = None,
    explicit_flash_dir: Optional[str] = None,
    explicit_tiny_dir: Optional[str] = None,
    target_model: Optional[str] = None,
) -> Dict[str, Optional[str]]:
    flash_dir = (explicit_flash_dir or "").strip() or os.environ.get("VOICE_MITHI_V2_FLASH_DIR", "").strip() or None
    tiny_dir = (
        (explicit_tiny_dir or "").strip()
        or os.environ.get("VOICE_MITHI_TINY_DIR", "").strip()
        or os.environ.get("VOICE_MITHI_MODEL_DIR", "").strip()
        or None
    )
    if explicit_model_dir and explicit_model_dir.strip():
        cleaned = explicit_model_dir.strip()
        if target_model == "mithi-v2-flash":
            flash_dir = cleaned
        else:
            tiny_dir = cleaned
    return {
        "mithi-v2-flash": flash_dir,
        "mithi-tiny": tiny_dir,
    }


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


def _inspect_model_files(model_id: str, model_dir: Optional[str]) -> Dict[str, Any]:
    spec = MODEL_REGISTRY[model_id]
    required_files = list(spec["requiredFiles"])
    requires_any_sf = bool(spec.get("requiresAnySafetensors", False))

    resolved_dir: Optional[str] = None
    missing_files = list(required_files)
    if requires_any_sf:
        missing_files.append("*.safetensors")
    model_dir_error: Optional[str] = None
    present = False

    if model_dir:
        candidate = Path(model_dir).expanduser().resolve()
        resolved_dir = str(candidate)
        if candidate.is_dir():
            missing_files = [f for f in required_files if not (candidate / f).is_file()]
            if requires_any_sf and not any(candidate.glob("*.safetensors")):
                missing_files.append("*.safetensors")
            present = len(missing_files) == 0
        else:
            model_dir_error = f"Model directory does not exist: {candidate}"
    else:
        env_hint = " / ".join(spec["envVars"])
        model_dir_error = f"{env_hint} is not set."

    return {
        "modelId": model_id,
        "modelRepo": spec["repoId"],
        "license": spec["license"],
        "primaryForLanguage": spec["primaryForLanguage"],
        "supportedLanguages": list(spec["supportedLanguages"]),
        "supportedVoices": list(spec["supportedVoices"]),
        "modelDir": resolved_dir,
        "modelDirError": model_dir_error,
        "modelFilesPresent": present,
        "missingModelFiles": missing_files,
    }


def _inspect_environment(
    model_dir: Optional[str],
    requested_device: str,
    model_id: str = "mithi-tiny",
    model_dirs: Optional[Dict[str, Optional[str]]] = None,
) -> Dict[str, Any]:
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
    if not spacy_model_ready:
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

    norm_focus_model = "all" if model_id == "all" else _normalize_model_id(model_id)
    resolved_dirs = model_dirs or _resolve_model_dirs(
        explicit_model_dir=model_dir,
        target_model=None if norm_focus_model == "all" else norm_focus_model,
    )

    device_used = "cuda" if (requested_device == "cuda" and cuda_available) else "cpu"
    deps_and_device_ok = (
        py_ok
        and len(missing_deps) == 0
        and (requested_device != "cuda" or cuda_available)
    )

    models_report: Dict[str, Dict[str, Any]] = {}
    ready_providers: List[str] = []
    for mid in ("mithi-v2-flash", "mithi-tiny"):
        info = _inspect_model_files(mid, resolved_dirs.get(mid))
        model_ok = deps_and_device_ok and bool(info["modelFilesPresent"])
        info["ok"] = model_ok
        models_report[mid] = info
        if model_ok:
            ready_providers.append(mid)

    if norm_focus_model == "all":
        primary_info = models_report["mithi-tiny"]
        ready = len(ready_providers) > 0
        focus_provider = ready_providers[0] if ready_providers else "mithi-tiny"
    else:
        primary_info = models_report[norm_focus_model]
        ready = bool(primary_info["ok"])
        focus_provider = norm_focus_model

    return {
        "ok": ready,
        "provider": focus_provider,
        "modelRepo": primary_info["modelRepo"],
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
        "modelDir": primary_info["modelDir"],
        "modelDirError": primary_info["modelDirError"],
        "modelFilesPresent": primary_info["modelFilesPresent"],
        "missingModelFiles": primary_info["missingModelFiles"],
        "supportedLanguages": ["bn", "en"],
        "upstreamModelLanguages": list(UPSTREAM_MODEL_LANGUAGES),
        "supportedVoices": list(primary_info["supportedVoices"]),
        "supportedProviders": ready_providers,
        "models": models_report,
    }


def _download_mithi_model(model_dir: str, model_id: str = "mithi-tiny") -> Dict[str, Any]:
    norm_model = _normalize_model_id(model_id)
    spec = MODEL_REGISTRY[norm_model]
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
            repo_id=spec["repoId"],
            local_dir=str(target),
        )
    except Exception as exc:
        raise RuntimeError(f"Failed to download {spec['repoId']} into {target}: {exc}") from exc

    info = _inspect_model_files(norm_model, str(target))
    if not info["modelFilesPresent"]:
        raise RuntimeError(
            f"Download finished for {spec['repoId']} but required files are still missing: {info['missingModelFiles']}"
        )

    return {
        "ok": True,
        "provider": norm_model,
        "modelRepo": spec["repoId"],
        "license": MODEL_LICENSE,
        "modelDir": str(target),
        "elapsedMs": int(round((time.perf_counter() - started) * 1000)),
        "filesVerified": list(spec["requiredFiles"]),
    }


class _CliRunFallback:
    """Invokes upstream Mithi run.py CLI if Mithi Python class signature differs."""

    def __init__(self, model_dir: str, device: str, threads: int, model_id: str = "mithi-tiny") -> None:
        self.model_dir = model_dir
        self.device = device
        self.threads = threads
        self.model_id = model_id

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
                f"Upstream {self.model_id} run.py CLI exited with code {proc.returncode}: {detail[:500]}"
            )


def _load_mithi_model(model_dir: str, device: str, model_id: str = "mithi-tiny") -> Tuple[Any, Dict[str, Any]]:
    norm_model = _normalize_model_id(model_id)
    env_report = _inspect_environment(model_dir, device, model_id=norm_model)
    model_info = env_report["models"][norm_model]
    if not model_info["ok"]:
        raise RuntimeError(
            f"{MODEL_REGISTRY[norm_model]['repoId']} runtime incomplete: "
            f"pythonOk={env_report['pythonCompatible']}, "
            f"missingDeps={env_report['missingDependencies']}, "
            f"missingFiles={model_info['missingModelFiles']}"
        )

    model_path = str(Path(model_dir).expanduser().resolve())
    run_py_path = Path(model_path) / "run.py"
    # Both upstream run.py embed package "mithi_tts"; loading both in-process
    # makes tiny reuse flash code (plain load_file vs tiny load_q). Isolate tiny.
    if norm_model == "mithi-tiny":
        threads = max(1, min(4, os.cpu_count() or 2))
        return _CliRunFallback(model_path, env_report["deviceUsed"], threads, model_id=norm_model), env_report

    import torch  # type: ignore

    threads = max(1, min(4, os.cpu_count() or 2))
    if env_report["deviceUsed"] == "cpu":
        try:
            torch.set_num_threads(threads)
        except Exception:
            pass

    # Load each model's run.py under a unique module name so mithi-v2-flash and mithi-tiny never collide.
    unique_mod_name = f"frameforge_mithi_run_{norm_model.replace('-', '_')}"
    with _MODEL_LOAD_LOCK:
        added_path = False
        if model_path not in sys.path:
            sys.path.insert(0, model_path)
            added_path = True
        try:
            with _working_directory(model_path):
                spec = importlib.util.spec_from_file_location(unique_mod_name, str(run_py_path))
                if spec is None or spec.loader is None:
                    raise RuntimeError(f"Could not load module spec from {run_py_path}")
                run_mod = importlib.util.module_from_spec(spec)
                sys.modules[unique_mod_name] = run_mod
                spec.loader.exec_module(run_mod)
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
        finally:
            if added_path and model_path in sys.path:
                sys.path.remove(model_path)

    return _CliRunFallback(model_path, env_report["deviceUsed"], threads, model_id=norm_model), env_report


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
    model_id: str = "mithi-tiny",
) -> Dict[str, Any]:
    import numpy as np  # type: ignore
    import soundfile as sf  # type: ignore

    clean_text = text.strip()
    if not clean_text:
        raise ValueError("Input text cannot be empty.")

    norm_model = _normalize_model_id(model_id)
    norm_lang = _normalize_language(lang)
    norm_voice = _normalize_voice(voice, model_id=norm_model)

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
            "provider": norm_model,
            "modelUsed": MODEL_REGISTRY[norm_model]["repoId"],
        }

    ctx = _working_directory(model_dir) if model_dir else contextlib.nullcontext()
    with ctx:
        audio = tts.synthesize(clean_text, lang=norm_lang, voice=norm_voice)
    elapsed_ms = int(round((time.perf_counter() - started) * 1000))

    arr = np.asarray(audio, dtype=np.float32).squeeze()
    if arr.ndim != 1 or arr.size == 0:
        raise RuntimeError(f"{norm_model} returned empty audio array.")

    peak = float(np.max(np.abs(arr)))
    if peak <= 1e-5:
        raise RuntimeError(f"{norm_model} generated near-silent audio.")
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
        "provider": norm_model,
        "modelUsed": MODEL_REGISTRY[norm_model]["repoId"],
    }


def _run_self_test(model_dir: Optional[str], out_dir: str, device: str, model_id: str = "mithi-tiny") -> Dict[str, Any]:
    norm_model = _normalize_model_id(model_id)
    spec = MODEL_REGISTRY[norm_model]
    env_report = _inspect_environment(model_dir, device, model_id=norm_model)
    if not env_report["ok"] or not model_dir:
        return {
            "ok": False,
            "provider": norm_model,
            "modelRepo": spec["repoId"],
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
    tts, loaded_env = _load_mithi_model(model_dir, device, model_id=norm_model)
    samples_report = []

    for sample in DIAGNOSTIC_SAMPLES:
        res = _synthesize_to_wav_bytes(
            tts,
            text=sample["text"],
            lang=sample["language"],
            voice=sample["voice"],
            device=loaded_env["deviceUsed"],
            model_dir=loaded_env["modelDir"],
            model_id=norm_model,
        )
        out_path = target_dir / f"{norm_model}_{sample['filename']}"
        out_path.write_bytes(res["wavBytes"])
        metrics = _inspect_wav_bytes(out_path.read_bytes())
        rtf = round((res["elapsedMs"] / 1000.0) / max(0.05, metrics["durationSeconds"]), 3)
        samples_report.append(
            {
                "language": sample["language"],
                "languageTag": sample["languageTag"],
                "voice": sample["voice"],
                "provider": norm_model,
                "modelUsed": spec["repoId"],
                "outputPath": str(out_path),
                "elapsedMs": res["elapsedMs"],
                "realtimeFactor": rtf,
                **metrics,
            }
        )

    return {
        "ok": len(samples_report) == len(DIAGNOSTIC_SAMPLES),
        "provider": norm_model,
        "modelRepo": spec["repoId"],
        "license": MODEL_LICENSE,
        "evaluationStatus": "not_evaluated",
        "humanListeningNote": (
            "Audio files passed structural and RMS non-silence checks. "
            "Human listening evaluation is still required before marking ready."
        ),
        "environment": loaded_env,
        "samples": samples_report,
    }


def _build_health_payload(
    model_dirs: Dict[str, Optional[str]],
    default_device: str,
    model_pool: Dict[str, Dict[str, Any]],
) -> Dict[str, Any]:
    report = _inspect_environment(None, default_device, model_id="all", model_dirs=model_dirs)
    loaded_providers: List[str] = []
    for mid in ("mithi-v2-flash", "mithi-tiny"):
        entry = model_pool.get(mid, {})
        loaded = entry.get("instance") is not None
        disk_ok = bool(report["models"][mid]["ok"])
        report["models"][mid]["modelLoaded"] = loaded
        report["models"][mid]["loadError"] = entry.get("error")
        report["models"][mid]["ok"] = bool(disk_ok and loaded)
        if loaded and disk_ok:
            loaded_providers.append(mid)

    report["modelLoaded"] = len(loaded_providers) > 0
    report["supportedProviders"] = loaded_providers
    report["ok"] = len(loaded_providers) > 0
    if loaded_providers:
        report["provider"] = loaded_providers[0]
        report["modelRepo"] = MODEL_REGISTRY[loaded_providers[0]]["repoId"]
    report["loadError"] = None if loaded_providers else (
        "; ".join(
            f"{mid}: {model_pool[mid]['error']}"
            for mid in ("mithi-v2-flash", "mithi-tiny")
            if model_pool.get(mid, {}).get("error")
        )
        or "No Mithi voice models loaded in worker memory."
    )
    return report


def _serve_http(
    host: str,
    port: int,
    model_dirs: Dict[str, Optional[str]],
    default_device: str,
) -> None:
    expected_token = os.environ.get("VOICE_WORKER_TOKEN", "").strip()
    if not expected_token:
        raise RuntimeError("VOICE_WORKER_TOKEN environment variable must be set in --serve mode.")

    model_pool: Dict[str, Dict[str, Any]] = {
        "mithi-v2-flash": {"instance": None, "device": None, "error": None, "modelDir": None},
        "mithi-tiny": {"instance": None, "device": None, "error": None, "modelDir": None},
    }

    startup = _inspect_environment(None, default_device, model_id="all", model_dirs=model_dirs)
    for mid in ("mithi-v2-flash", "mithi-tiny"):
        mdir = model_dirs.get(mid)
        if startup["models"][mid]["ok"] and mdir:
            try:
                tts, env_loaded = _load_mithi_model(mdir, startup["deviceUsed"], model_id=mid)
                model_pool[mid]["instance"] = tts
                model_pool[mid]["device"] = env_loaded["deviceUsed"]
                model_pool[mid]["modelDir"] = env_loaded["models"][mid]["modelDir"]
            except Exception as exc:
                model_pool[mid]["error"] = str(exc)
        else:
            model_pool[mid]["error"] = startup["models"][mid].get("modelDirError") or "Model prerequisites incomplete."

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
            report = _build_health_payload(model_dirs, default_device, model_pool)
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
                raw_voice = str(body.get("voice", "")).strip()
                raw_model = str(body.get("model") or body.get("provider") or "auto").strip()
                if not text or len(text) > 2500:
                    self._send_json(400, {"error": "text must be 1..2500 characters"})
                    return

                norm_lang = _normalize_language(lang)

                if raw_model.lower() == "auto":
                    primary, secondary = _primary_model_for_language(norm_lang)
                    if model_pool[primary]["instance"] is not None:
                        selected_model = primary
                    elif model_pool[secondary]["instance"] is not None:
                        selected_model = secondary
                    else:
                        self._send_json(
                            503,
                            {
                                "error": (
                                    f"Neither {primary} nor {secondary} is loaded on worker "
                                    f"(errors: {primary}={model_pool[primary]['error']}; {secondary}={model_pool[secondary]['error']})."
                                ),
                            },
                        )
                        return
                else:
                    selected_model = _normalize_model_id(raw_model)
                    if model_pool[selected_model]["instance"] is None:
                        self._send_json(
                            503,
                            {
                                "error": model_pool[selected_model]["error"]
                                or f"Model {selected_model} is not loaded on worker.",
                            },
                        )
                        return

                voice = raw_voice or MODEL_REGISTRY[selected_model]["defaultVoiceByLang"][norm_lang]
                _normalize_voice(voice, model_id=selected_model)

                res = _synthesize_to_wav_bytes(
                    model_pool[selected_model]["instance"],
                    text=text,
                    lang=norm_lang,
                    voice=voice,
                    device=str(model_pool[selected_model]["device"] or "cpu"),
                    model_dir=model_pool[selected_model]["modelDir"],
                    model_id=selected_model,
                )
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "provider": selected_model,
                        "modelId": selected_model,
                        "modelUsed": res["modelUsed"],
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

    loaded_names = [m for m, e in model_pool.items() if e["instance"] is not None]
    server = ThreadingHTTPServer((host, port), WorkerHandler)
    print(
        f"FrameForge Mithi-only bilingual worker listening on http://{host}:{port} "
        f"(device={default_device}, loaded={loaded_names})"
    )
    server.serve_forever()


def main() -> int:
    parser = argparse.ArgumentParser(description="FrameForge Mithi-Only Bilingual Voice Worker Bridge")
    parser.add_argument("--check-only", action="store_true", help="Inspect environment and weights")
    parser.add_argument("--download-model", action="store_true", help="Download selected Mithi model weights")
    parser.add_argument("--self-test", action="store_true", help="Synthesize and validate Bangla & English WAVs")
    parser.add_argument("--serve", action="store_true", help="Run HTTP worker server for both Mithi models")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8099)
    parser.add_argument("--model", default="mithi-tiny", help="mithi-v2-flash | mithi-tiny | all")
    parser.add_argument("--model-dir", default="")
    parser.add_argument("--flash-model-dir", default="")
    parser.add_argument("--tiny-model-dir", default="")
    parser.add_argument("--out-dir", default="scripts/voice/diagnostics-output")
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--text", default="")
    parser.add_argument("--lang", default="en")
    parser.add_argument("--voice", default="")
    parser.add_argument("--output", default="")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    raw_model = args.model.strip().lower()
    target_model_for_dirs = None if raw_model == "all" else _normalize_model_id(raw_model) if raw_model in MODEL_ID_ALIASES else "mithi-tiny"
    model_dirs = _resolve_model_dirs(
        explicit_model_dir=args.model_dir,
        explicit_flash_dir=args.flash_model_dir,
        explicit_tiny_dir=args.tiny_model_dir,
        target_model=target_model_for_dirs,
    )

    if args.check_only:
        check_model = "all" if raw_model == "all" else _normalize_model_id(raw_model)
        report = _inspect_environment(
            args.model_dir.strip() or None,
            args.device,
            model_id=check_model,
            model_dirs=model_dirs,
        )
        print(json.dumps(report))
        return 0 if report["ok"] else 2

    if args.download_model:
        try:
            dl_model = _normalize_model_id(raw_model)
        except ValueError as exc:
            print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
            return 1
        dl_dir = args.model_dir.strip() or model_dirs.get(dl_model)
        if not dl_dir:
            env_hint = " / ".join(MODEL_REGISTRY[dl_model]["envVars"])
            print(
                json.dumps({"ok": False, "error": f"--model-dir or {env_hint} is required."}),
                file=sys.stderr,
            )
            return 1
        try:
            res = _download_mithi_model(dl_dir, model_id=dl_model)
            print(json.dumps(res))
            return 0
        except Exception as exc:
            print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
            return 1

    if args.self_test:
        test_model = _normalize_model_id(raw_model)
        report = _run_self_test(model_dirs.get(test_model), args.out_dir, args.device, model_id=test_model)
        print(json.dumps(report))
        return 0 if report["ok"] else 2

    if args.serve:
        _serve_http(args.host, args.port, model_dirs, args.device)
        return 0

    try:
        cli_model = _normalize_model_id(raw_model)
    except ValueError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
        return 1

    cli_model_dir = model_dirs.get(cli_model)
    if not args.text.strip() or not args.output.strip() or not cli_model_dir:
        err = {"ok": False, "error": "--model-dir (or model env dir), --text, and --output are required for synthesis."}
        print(json.dumps(err), file=sys.stderr)
        return 1

    try:
        norm_lang = _normalize_language(args.lang)
        voice = args.voice.strip() or MODEL_REGISTRY[cli_model]["defaultVoiceByLang"][norm_lang]
        _normalize_voice(voice, model_id=cli_model)
        tts, env_report = _load_mithi_model(cli_model_dir, args.device, model_id=cli_model)
        res = _synthesize_to_wav_bytes(
            tts,
            text=args.text,
            lang=norm_lang,
            voice=voice,
            device=env_report["deviceUsed"],
            model_dir=env_report["models"][cli_model]["modelDir"],
            model_id=cli_model,
        )
        out_path = Path(args.output).expanduser().resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(res["wavBytes"])

        meta = {
            "ok": True,
            "provider": cli_model,
            "modelId": cli_model,
            "modelUsed": res["modelUsed"],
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
