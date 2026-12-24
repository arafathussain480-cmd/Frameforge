#!/usr/bin/env bash
set -euo pipefail

# Frameforge Phase 1.1 — Remote Linux Worker Engine Test Script
# Fixed, non-interactive script: executes NO arbitrary user-supplied commands.
# Usage: bash worker/run_test_lab.sh [probe-only|synfig-ffmpeg-smoke-test]

ACTION="${1:-synfig-ffmpeg-smoke-test}"
if [[ "$ACTION" != "probe-only" && "$ACTION" != "synfig-ffmpeg-smoke-test" ]]; then
  echo "ERROR: Invalid test action. Allowed: probe-only, synfig-ffmpeg-smoke-test" >&2
  exit 2
fi

OUT_DIR="${OUT_DIR:-out}"
FRAMES_DIR="$OUT_DIR/frames"
SIF_FILE="$OUT_DIR/test-scene.sif"
VIDEO_FILE="$OUT_DIR/test-animation.mp4"
REPORT_FILE="$OUT_DIR/test-report.json"
LOG_FILE="$OUT_DIR/worker.log"

mkdir -p "$OUT_DIR" "$FRAMES_DIR"
rm -f "$FRAMES_DIR"/frame*.png "$VIDEO_FILE" "$REPORT_FILE"
touch "$LOG_FILE"

log() {
  local ts
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "[$ts] $1" | tee -a "$LOG_FILE"
}

log "Starting Frameforge remote worker action: $ACTION"

OS_INFO="$(uname -srmo 2>/dev/null || echo 'unknown')"
CPU_CORES="$(nproc 2>/dev/null || echo '0')"
RAM_MB="$(free -m 2>/dev/null | awk '/^Mem:/ {print $2}' || echo '0')"
RAM_AVAIL_MB="$(free -m 2>/dev/null | awk '/^Mem:/ {print $7}' || echo '0')"
DISK_AVAIL_MB="$(df -Pm . 2>/dev/null | awk 'NR==2 {print $4}' || echo '0')"
DISK_TOTAL_MB="$(df -Pm . 2>/dev/null | awk 'NR==2 {print $2}' || echo '0')"

SYNFIG_INSTALLED="false"
SYNFIG_VERSION=""
if command -v synfig >/dev/null 2>&1; then
  SYNFIG_INSTALLED="true"
  SYNFIG_VERSION="$(synfig --version 2>&1 | head -n 1 | tr -d '\r' || echo 'installed')"
  log "Synfig detected: $SYNFIG_VERSION"
else
  log "Synfig NOT found on worker."
fi

FFMPEG_INSTALLED="false"
FFMPEG_VERSION=""
if command -v ffmpeg >/dev/null 2>&1; then
  FFMPEG_INSTALLED="true"
  FFMPEG_VERSION="$(ffmpeg -version 2>&1 | head -n 1 | tr -d '\r' || echo 'installed')"
  log "FFmpeg detected: $FFMPEG_VERSION"
else
  log "FFmpeg NOT found on worker."
fi

FFPROBE_INSTALLED="false"
if command -v ffprobe >/dev/null 2>&1; then
  FFPROBE_INSTALLED="true"
fi

PROJECT_CREATED="false"
RENDER_COMPLETED="false"
FRAMES_DIFFER="false"
FRAME_COUNT="0"
VIDEO_VERIFIED="false"
VIDEO_SIZE_BYTES="0"
VIDEO_CODEC=""
VIDEO_WIDTH="0"
VIDEO_HEIGHT="0"
VIDEO_DURATION_SEC="0"
STATUS="completed"
ERROR_MSG=""

if [[ "$ACTION" == "synfig-ffmpeg-smoke-test" ]]; then
  if [[ "$SYNFIG_INSTALLED" != "true" || "$FFMPEG_INSTALLED" != "true" || "$FFPROBE_INSTALLED" != "true" ]]; then
    STATUS="failed"
    ERROR_MSG="Missing required tools (synfig=$SYNFIG_INSTALLED, ffmpeg=$FFMPEG_INSTALLED, ffprobe=$FFPROBE_INSTALLED)"
    log "ERROR: $ERROR_MSG"
  else
    log "Checkpoint: generating original 2D vector .sif project (640x360, 24 fps, 72 frames)..."
    if python3 worker/generate_test_sif.py "$SIF_FILE" >>"$LOG_FILE" 2>&1 && [[ -s "$SIF_FILE" ]]; then
      PROJECT_CREATED="true"
      log "Project created: $SIF_FILE"
    else
      STATUS="failed"
      ERROR_MSG="Failed to generate Synfig .sif test project."
      log "ERROR: $ERROR_MSG"
    fi

    if [[ "$STATUS" == "completed" ]]; then
      log "Checkpoint: rendering 72 frames (24 fps, 640x360) via Synfig CLI..."
      if synfig -t png -w 640 -h 360 --start-time 0f --end-time 71f -o "$FRAMES_DIR/frame.png" "$SIF_FILE" >>"$LOG_FILE" 2>&1; then
        FRAME_COUNT="$(find "$FRAMES_DIR" -maxdepth 1 -name 'frame*.png' | wc -l | tr -d ' ')"
        log "Synfig rendered $FRAME_COUNT PNG frames."
        if [[ "$FRAME_COUNT" -ge 60 ]]; then
          RENDER_COMPLETED="true"
          # Verify genuine animation movement across frames using SHA-256 hashes
          FIRST_F="$(find "$FRAMES_DIR" -maxdepth 1 -name 'frame*.png' | sort | head -n 1)"
          MID_F="$(find "$FRAMES_DIR" -maxdepth 1 -name 'frame*.png' | sort | sed -n "$((FRAME_COUNT / 2))p")"
          LAST_F="$(find "$FRAMES_DIR" -maxdepth 1 -name 'frame*.png' | sort | tail -n 1)"
          if [[ -n "$FIRST_F" && -n "$MID_F" && -n "$LAST_F" ]]; then
            H1="$(sha256sum "$FIRST_F" | awk '{print $1}')"
            H2="$(sha256sum "$MID_F" | awk '{print $1}')"
            H3="$(sha256sum "$LAST_F" | awk '{print $1}')"
            if [[ "$H1" != "$H2" && "$H2" != "$H3" ]]; then
              FRAMES_DIFFER="true"
              log "Motion check passed: first, middle, and final frames have distinct pixel hashes."
            else
              STATUS="failed"
              ERROR_MSG="Rendered frames appear static (identical checksums)."
              log "ERROR: $ERROR_MSG"
            fi
          fi
        else
          STATUS="failed"
          ERROR_MSG="Synfig rendered too few frames ($FRAME_COUNT; expected at least 60 for 3s @ 24fps)."
          log "ERROR: $ERROR_MSG"
        fi
      else
        STATUS="failed"
        ERROR_MSG="Synfig CLI rendering failed. Inspect worker.log for details."
        log "ERROR: $ERROR_MSG"
      fi
    fi

    if [[ "$STATUS" == "completed" ]]; then
      log "Checkpoint: encoding H.264 MP4 via FFmpeg..."
      FIRST_FRAME="$(find "$FRAMES_DIR" -maxdepth 1 -name 'frame*.png' | sort | head -n 1)"
      if [[ -z "$FIRST_FRAME" ]]; then
        STATUS="failed"
        ERROR_MSG="No rendered PNG frames found for FFmpeg encoding."
        log "ERROR: $ERROR_MSG"
      else
        # Auto-detect Synfig frame naming pattern and starting frame number (0 vs 1)
        START_NUM="0"
        if [[ "$FIRST_FRAME" =~ frame\.([0-9]+)\.png$ ]]; then
          NUM_STR="${BASH_REMATCH[1]}"
          PAD_LEN="${#NUM_STR}"
          START_NUM="$((10#$NUM_STR))"
          PATTERN="$FRAMES_DIR/frame.%0${PAD_LEN}d.png"
        elif [[ "$FIRST_FRAME" =~ frame([0-9]+)\.png$ ]]; then
          NUM_STR="${BASH_REMATCH[1]}"
          PAD_LEN="${#NUM_STR}"
          START_NUM="$((10#$NUM_STR))"
          PATTERN="$FRAMES_DIR/frame%0${PAD_LEN}d.png"
        else
          PATTERN="$FRAMES_DIR/frame.%04d.png"
        fi
        log "Detected frame pattern: $PATTERN (start_number=$START_NUM)"

        if ffmpeg -y -framerate 24 -start_number "$START_NUM" -i "$PATTERN" \
          -c:v libx264 -pix_fmt yuv420p -movflags +faststart \
          -crf 23 -preset medium "$VIDEO_FILE" >>"$LOG_FILE" 2>&1; then
          log "FFmpeg encoded: $VIDEO_FILE"
        else
          STATUS="failed"
          ERROR_MSG="FFmpeg encoding failed. Inspect worker.log for details."
          log "ERROR: $ERROR_MSG"
        fi
      fi
    fi

    if [[ "$STATUS" == "completed" && -s "$VIDEO_FILE" ]]; then
      log "Checkpoint: validating output video via ffprobe..."
      VIDEO_SIZE_BYTES="$(wc -c < "$VIDEO_FILE" | tr -d ' ')"
      PROBE_OUT="$(ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,duration -of default=noprint_wrappers=1 "$VIDEO_FILE" 2>>"$LOG_FILE" || true)"
      VIDEO_CODEC="$(echo "$PROBE_OUT" | awk -F= '/^codec_name=/ {print $2}' | head -n 1)"
      VIDEO_WIDTH="$(echo "$PROBE_OUT" | awk -F= '/^width=/ {print $2}' | head -n 1)"
      VIDEO_HEIGHT="$(echo "$PROBE_OUT" | awk -F= '/^height=/ {print $2}' | head -n 1)"
      VIDEO_DURATION_SEC="$(echo "$PROBE_OUT" | awk -F= '/^duration=/ {print $2}' | head -n 1)"
      DURATION_OK="$(python3 -c "import sys; print('1' if float(sys.argv[1] or 0) >= 1.5 else '0')" "${VIDEO_DURATION_SEC:-0}")"
      if [[ -n "$VIDEO_CODEC" && "${VIDEO_WIDTH:-0}" -gt 0 && "${VIDEO_HEIGHT:-0}" -gt 0 && "${VIDEO_SIZE_BYTES:-0}" -gt 1024 && "$DURATION_OK" == "1" ]]; then
        VIDEO_VERIFIED="true"
        log "Video validated: codec=$VIDEO_CODEC ${VIDEO_WIDTH}x${VIDEO_HEIGHT} duration=${VIDEO_DURATION_SEC}s size=${VIDEO_SIZE_BYTES}B"
      else
        STATUS="failed"
        ERROR_MSG="Output video failed ffprobe validation (codec=$VIDEO_CODEC, ${VIDEO_WIDTH}x${VIDEO_HEIGHT}, duration=${VIDEO_DURATION_SEC}s, size=${VIDEO_SIZE_BYTES}B)."
        log "ERROR: $ERROR_MSG"
      fi
    fi
  fi
fi

python3 - <<PY "$REPORT_FILE" "$ACTION" "$STATUS" "$ERROR_MSG" "$OS_INFO" "$CPU_CORES" "$RAM_MB" "$RAM_AVAIL_MB" "$DISK_AVAIL_MB" "$DISK_TOTAL_MB" "$SYNFIG_INSTALLED" "$SYNFIG_VERSION" "$FFMPEG_INSTALLED" "$FFMPEG_VERSION" "$PROJECT_CREATED" "$RENDER_COMPLETED" "$FRAMES_DIFFER" "$FRAME_COUNT" "$VIDEO_VERIFIED" "$VIDEO_SIZE_BYTES" "$VIDEO_CODEC" "$VIDEO_WIDTH" "$VIDEO_HEIGHT" "$VIDEO_DURATION_SEC"
import json, sys, datetime
(
    report_path, action, status, error_msg, os_info, cpu_cores, ram_mb,
    ram_avail_mb, disk_avail_mb, disk_total_mb, synfig_inst, synfig_ver,
    ffmpeg_inst, ffmpeg_ver, proj_created, render_done, frames_diff, frame_cnt,
    video_ok, video_bytes, video_codec, video_w, video_h, video_dur
) = sys.argv[1:]

report = {
    "schemaVersion": 2,
    "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "action": action,
    "status": status,
    "error": error_msg or None,
    "workerEnvironment": {
        "provider": "github-actions",
        "os": os_info,
        "cpuCores": int(cpu_cores or 0),
        "ramTotalMb": int(ram_mb or 0),
        "ramAvailableMb": int(ram_avail_mb or 0),
        "diskTotalMb": int(disk_total_mb or 0),
        "diskAvailableMb": int(disk_avail_mb or 0),
    },
    "tools": {
        "synfigInstalled": synfig_inst == "true",
        "synfigVersion": synfig_ver or None,
        "ffmpegInstalled": ffmpeg_inst == "true",
        "ffmpegVersion": ffmpeg_ver or None,
    },
    "checks": {
        "projectCreated": proj_created == "true",
        "renderCompleted": render_done == "true",
        "framesDiffer": frames_diff == "true",
        "frameCount": int(frame_cnt or 0),
        "outputVerified": video_ok == "true",
    },
    "artifact": {
        "filename": "test-animation.mp4" if video_ok == "true" else None,
        "sizeBytes": int(video_bytes or 0),
        "codec": video_codec or None,
        "width": int(video_w or 0),
        "height": int(video_h or 0),
        "durationSeconds": float(video_dur) if video_dur else 0.0,
    },
}

with open(report_path, "w", encoding="utf-8") as fh:
    json.dump(report, fh, indent=2)
print(f"Wrote test report: {report_path}")
PY

if [[ "$STATUS" != "completed" ]]; then
  exit 1
fi
