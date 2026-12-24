#!/usr/bin/env bash
set -euo pipefail

# FrameForge 2D Cartoon Episode Render Worker (Synfig CLI + FFmpeg)
# Usage: bash worker/render_episode.sh <manifest.json> [out_dir]
# Renders each scene .sif via Synfig CLI, verifies motion hashes per scene,
# mixes procedural music bed (+ optional pre-rendered dialogue WAVs), assembles
# episode.mp4 with transitions, and writes episode-report.json.

MANIFEST_PATH="${1:-}"
OUT_DIR="${2:-out}"

if [[ -z "$MANIFEST_PATH" || ! -f "$MANIFEST_PATH" ]]; then
  echo "ERROR: Episode manifest JSON not found: $MANIFEST_PATH" >&2
  exit 2
fi

mkdir -p "$OUT_DIR/scenes"
LOG_FILE="$OUT_DIR/worker.log"
REPORT_FILE="$OUT_DIR/episode-report.json"
FINAL_MP4="$OUT_DIR/episode.mp4"
touch "$LOG_FILE"

log() {
  local ts
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "[$ts] $1" | tee -a "$LOG_FILE"
}

for cmd in synfig ffmpeg ffprobe node; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    log "ERROR: Required tool missing: $cmd"
    exit 1
  fi
done

log "Compiling Synfig .sif scenes from manifest: $MANIFEST_PATH"
node --import tsx -e "
import fs from 'node:fs';
import path from 'node:path';
import { compileSceneToSynfigXml } from './server/engines/cartoon2d/rigCompiler.ts';
const manifest = JSON.parse(fs.readFileSync(process.argv[1], 'utf-8'));
const outDir = process.argv[2];
for (const scene of manifest.scenes) {
  const xml = compileSceneToSynfigXml(scene, manifest.characters, {
    width: manifest.width || 1280,
    height: manifest.height || 720,
    fps: manifest.fps || 24,
  });
  const sceneDir = path.join(outDir, 'scenes', scene.id);
  fs.mkdirSync(sceneDir, { recursive: true });
  fs.writeFileSync(path.join(sceneDir, 'scene.sif'), xml, 'utf-8');
}
fs.writeFileSync(path.join(outDir, 'scene-list.json'), JSON.stringify(manifest.scenes.map(s => ({
  id: s.id,
  durationSeconds: s.durationSeconds,
  transitionOut: s.transitionOut || 'fade',
  transitionDurationSeconds: s.transitionDurationSeconds ?? 0.45,
  mood: (s.musicCues && s.musicCues[0] && s.musicCues[0].mood) || 'calm',
  width: manifest.width || 1280,
  height: manifest.height || 720,
  fps: manifest.fps || 24,
}))), 'utf-8');
console.log('Compiled ' + manifest.scenes.length + ' Synfig scene(s).');
" "$MANIFEST_PATH" "$OUT_DIR" >>"$LOG_FILE" 2>&1

WIDTH="$(node -e "const m=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(m.width||1280);" "$MANIFEST_PATH")"
HEIGHT="$(node -e "const m=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(m.height||720);" "$MANIFEST_PATH")"
FPS="$(node -e "const m=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(m.fps||24);" "$MANIFEST_PATH")"

SCENE_IDS="$(node -e "const l=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(l.map(x=>x.id).join(' '));" "$OUT_DIR/scene-list.json")"

for SCENE_ID in $SCENE_IDS; do
  SCENE_DIR="$OUT_DIR/scenes/$SCENE_ID"
  FRAMES_DIR="$SCENE_DIR/frames"
  mkdir -p "$FRAMES_DIR"
  DUR="$(node -e "const l=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(l.find(x=>x.id===process.argv[2]).durationSeconds);" "$OUT_DIR/scene-list.json" "$SCENE_ID")"
  END_FRAME="$(node -e "console.log(Math.max(12, Math.round(Number(process.argv[1])*Number(process.argv[2]))-1));" "$DUR" "$FPS")"

  log "Rendering $SCENE_ID ($END_FRAME frames @ ${FPS}fps, ${WIDTH}x${HEIGHT})..."
  synfig -t png -w "$WIDTH" -h "$HEIGHT" --start-time 0f --end-time "${END_FRAME}f" \
    -o "$FRAMES_DIR/frame.png" "$SCENE_DIR/scene.sif" >>"$LOG_FILE" 2>&1

  FIRST_F="$(find "$FRAMES_DIR" -maxdepth 1 -name 'frame*.png' | sort | head -n 1)"
  LAST_F="$(find "$FRAMES_DIR" -maxdepth 1 -name 'frame*.png' | sort | tail -n 1)"
  if [[ -z "$FIRST_F" || -z "$LAST_F" ]]; then
    log "ERROR: Synfig produced no frames for $SCENE_ID"
    exit 1
  fi
  if [[ "$(sha256sum "$FIRST_F" | awk '{print $1}')" == "$(sha256sum "$LAST_F" | awk '{print $1}')" ]]; then
    log "ERROR: Rendered frames for $SCENE_ID appear static."
    exit 1
  fi

  START_NUM="0"
  PATTERN="$FRAMES_DIR/frame.%04d.png"
  if [[ "$FIRST_F" =~ frame\.([0-9]+)\.png$ ]]; then
    NUM_STR="${BASH_REMATCH[1]}"
    START_NUM="$((10#$NUM_STR))"
    PATTERN="$FRAMES_DIR/frame.%0${#NUM_STR}d.png"
  fi

  ffmpeg -y -framerate "$FPS" -start_number "$START_NUM" -i "$PATTERN" \
    -c:v libx264 -pix_fmt yuv420p -crf 22 -preset medium -movflags +faststart \
    "$SCENE_DIR/scene.mp4" >>"$LOG_FILE" 2>&1

  # Free intermediate PNG frames to keep runner disk usage bounded during 10-minute renders.
  rm -rf "$FRAMES_DIR"
  log "Scene $SCENE_ID encoded."
done

log "Assembling final episode MP4 with audio & transitions..."
node --import tsx -e "
import fs from 'node:fs';
import path from 'node:path';
import { mixSceneAudioTrack } from './server/engines/cartoon2d/audioEngine.ts';
import { assembleEpisodeMp4, validateFinalEpisodeQuality } from './server/engines/cartoon2d/episodeAssembler.ts';
const outDir = process.argv[1];
const sceneList = JSON.parse(fs.readFileSync(path.join(outDir, 'scene-list.json'), 'utf-8'));
const segments = [];
for (const s of sceneList) {
  const sceneDir = path.join(outDir, 'scenes', s.id);
  const wavPath = path.join(sceneDir, 'audio.wav');
  await mixSceneAudioTrack({
    workDir: path.join(sceneDir, 'audio_work'),
    outputWavPath: wavPath,
    sceneDurationSeconds: s.durationSeconds,
    musicMood: s.mood || 'calm',
    dialogueClips: [],
  });
  segments.push({
    videoPath: path.join(sceneDir, 'scene.mp4'),
    audioPath: wavPath,
    durationSeconds: s.durationSeconds,
    transitionOut: s.transitionOut || 'fade',
    transitionDurationSeconds: s.transitionDurationSeconds ?? 0.45,
  });
}
const finalPath = path.join(outDir, 'episode.mp4');
await assembleEpisodeMp4({
  segments,
  outputMp4Path: finalPath,
  width: sceneList[0]?.width || 1280,
  height: sceneList[0]?.height || 720,
  fps: sceneList[0]?.fps || 24,
});
const qa = await validateFinalEpisodeQuality(finalPath, { requireAudio: true });
fs.writeFileSync(path.join(outDir, 'episode-report.json'), JSON.stringify({
  schemaVersion: 2,
  generatedAt: new Date().toISOString(),
  action: 'render-2d-episode',
  status: qa.valid ? 'completed' : 'failed',
  error: qa.errors.join('; ') || null,
  qualityReport: qa,
}, null, 2));
if (!qa.valid) {
  console.error('Episode QA failed:', qa.errors);
  process.exit(1);
}
console.log('Episode QA passed:', qa.width + 'x' + qa.height, qa.videoDurationSeconds + 's', qa.sizeBytes + 'B');
" "$OUT_DIR" >>"$LOG_FILE" 2>&1

log "Episode render complete: $FINAL_MP4"
