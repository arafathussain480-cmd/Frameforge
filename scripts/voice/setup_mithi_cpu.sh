#!/usr/bin/env bash
# FrameForge — Safe CPU-Only Setup & Diagnostic for Oomni/mithi-tiny (Apache-2.0)
# Never commits model weights or credentials to git.
# Usage:
#   bash scripts/voice/setup_mithi_cpu.sh [--venv-dir .venv-voice] [--model-dir .local/models/mithi-tiny] [--skip-download] [--diagnose]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

PYTHON_BIN="${VOICE_PYTHON_BIN:-python3}"
VENV_DIR="${REPO_ROOT}/.venv-voice"
MODEL_DIR="${VOICE_MITHI_MODEL_DIR:-${REPO_ROOT}/.local/models/mithi-tiny}"
SKIP_DOWNLOAD="false"
RUN_DIAGNOSE="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --python)
      PYTHON_BIN="$2"
      shift 2
      ;;
    --venv-dir)
      VENV_DIR="$2"
      shift 2
      ;;
    --model-dir)
      MODEL_DIR="$2"
      shift 2
      ;;
    --skip-download)
      SKIP_DOWNLOAD="true"
      shift
      ;;
    --diagnose)
      RUN_DIAGNOSE="true"
      shift
      ;;
    -h|--help)
      sed -n '2,8p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if ! command -v "${PYTHON_BIN}" >/dev/null 2>&1; then
  echo "ERROR: Python binary '${PYTHON_BIN}' not found. Install Python 3.10+ first." >&2
  exit 1
fi

"${PYTHON_BIN}" - <<'PY'
import sys
if sys.version_info < (3, 10):
    print(f"ERROR: Python >= 3.10 is required (found {sys.version.split()[0]}).", file=sys.stderr)
    sys.exit(1)
print(f"Verified Python {sys.version.split()[0]}")
PY

if [[ ! -d "${VENV_DIR}" ]]; then
  echo "Creating isolated CPU virtual environment at ${VENV_DIR}..."
  if ! "${PYTHON_BIN}" -m venv "${VENV_DIR}"; then
    echo "ERROR: Failed to create venv. On Debian/Ubuntu install python3-venv and retry." >&2
    exit 1
  fi
fi

VENV_PY="${VENV_DIR}/bin/python"
if [[ ! -x "${VENV_PY}" ]]; then
  echo "ERROR: Virtualenv Python missing at ${VENV_PY}" >&2
  exit 1
fi

echo "Upgrading pip inside ${VENV_DIR}..."
"${VENV_PY}" -m pip install --upgrade pip

echo "Installing CPU-only dependencies from scripts/voice/requirements-mithi-cpu.txt..."
"${VENV_PY}" -m pip install -r "${SCRIPT_DIR}/requirements-mithi-cpu.txt"

echo "Downloading spaCy English G2P pipeline (en_core_web_sm)..."
"${VENV_PY}" -m spacy download en_core_web_sm

if [[ "${SKIP_DOWNLOAD}" != "true" ]]; then
  echo "Downloading Oomni/mithi-tiny (Apache-2.0) weights to untracked directory ${MODEL_DIR}..."
  "${VENV_PY}" "${SCRIPT_DIR}/mithi_worker.py" --download-model --model-dir "${MODEL_DIR}"
fi

echo "Running environment & weight check..."
"${VENV_PY}" "${SCRIPT_DIR}/mithi_worker.py" --check-only --device cpu --model-dir "${MODEL_DIR}"

if [[ "${RUN_DIAGNOSE}" == "true" ]]; then
  echo "Running real Bangla & English WAV synthesis diagnostic..."
  "${VENV_PY}" "${SCRIPT_DIR}/mithi_worker.py" \
    --self-test \
    --device cpu \
    --model-dir "${MODEL_DIR}" \
    --out-dir "${SCRIPT_DIR}/diagnostics-output" \
    --json
fi

cat <<EOF

Setup check completed. Configure FrameForge backend environment variables:
  VOICE_PYTHON_BIN=${VENV_PY}
  VOICE_MITHI_MODEL_DIR=${MODEL_DIR}

(Optional) To run as a remote CPU HTTP worker reachable by FrameForge:
  export VOICE_WORKER_TOKEN="<generate-strong-random-token>"
  "${VENV_PY}" "${SCRIPT_DIR}/mithi_worker.py" --serve --host 0.0.0.0 --port 8099 --device cpu --model-dir "${MODEL_DIR}"
EOF
