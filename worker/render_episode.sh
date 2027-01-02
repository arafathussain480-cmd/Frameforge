#!/usr/bin/env bash
set -euo pipefail

# FrameForge 2D Cartoon Episode Render Worker (Synfig CLI + FFmpeg + Audio Engine)
# Usage: bash worker/render_episode.sh <manifest.json> [out_dir]
# Env vars:
#   AUDIO_CACHE_DIR - Optional directory for reusable TTS/SFX WAV cache (default: <out_dir>/audio-cache)
#   REQUIRE_TTS     - If "true", fail cleanly when dialogue exists and GEMINI_API_KEY is missing.
# Renders each scene .sif via Synfig CLI (preserving embedded lipSyncCues), verifies motion hashes
# per scene, prepares cached dialogue TTS WAVs + procedural SFX + music bed with anti-clipping
# limiting, assembles episode.mp4 with transitions, and writes episode-report.json.

MANIFEST_PATH="${1:-}"
OUT_DIR="${2:-out}"
AUDIO_CACHE_DIR="${AUDIO_CACHE_DIR:-$OUT_DIR/audio-cache}"
SCENE_CACHE_DIR="${SCENE_CACHE_DIR:-$OUT_DIR/scene-cache}"
PROGRESS_FILE="${PROGRESS_FILE:-$OUT_DIR/progress.json}"
PROGRESS_UPDATE_URL="${PROGRESS_UPDATE_URL:-}"
REQUIRE_TTS="${REQUIRE_TTS:-false}"

MAX_SCENE_RETRIES="${MAX_SCENE_RETRIES:-2}"
SYNFIG_RENDER_THREADS="${SYNFIG_RENDER_THREADS:-}"
LOCK_FILE="$OUT_DIR/.render.lock"

if [[ -z "$MANIFEST_PATH" || ! -f "$MANIFEST_PATH" ]]; then
  echo "ERROR: Episode manifest JSON not found: $MANIFEST_PATH" >&2
  exit 2
fi

mkdir -p "$OUT_DIR/scenes" "$AUDIO_CACHE_DIR" "$SCENE_CACHE_DIR"
LOG_FILE="$OUT_DIR/worker.log"
REPORT_FILE="$OUT_DIR/episode-report.json"
FINAL_MP4="$OUT_DIR/episode.mp4"
touch "$LOG_FILE"

if [[ -f "$LOCK_FILE" ]]; then
  EXISTING_PID="$(cat "$LOCK_FILE" 2>/dev/null || true)"
  if [[ "$EXISTING_PID" =~ ^[0-9]+$ ]] && [[ "$EXISTING_PID" != "$$" ]] && kill -0 "$EXISTING_PID" 2>/dev/null; then
    echo "ERROR: Duplicate render prevented — active render_episode.sh PID $EXISTING_PID holds $LOCK_FILE" >&2
    exit 1
  fi
fi
echo "$$" > "$LOCK_FILE"

# Sweep orphaned partial/tmp files before starting
find "$OUT_DIR/scenes" -type f \( -name "*.tmp" -o -name "*.part" \) -delete 2>/dev/null || true

dump_log_on_failure() {
  local rc=$?
  rm -f "$LOCK_FILE" 2>/dev/null || true
  if [[ "$rc" -ne 0 && -f "$LOG_FILE" ]]; then
    echo "ERROR: render_episode.sh failed (exit code $rc). Last 80 lines of $LOG_FILE:" >&2
    tail -n 80 "$LOG_FILE" >&2 || true
  fi
}
trap dump_log_on_failure EXIT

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
node --import tsx --input-type=module -e "
import fs from 'node:fs';
import path from 'node:path';
import { validateAndRepairEpisodeContinuity } from './server/engines/cartoon2d/continuityValidator.ts';
import { CartoonAssetPipeline } from './server/engines/cartoon2d/assetPipeline.ts';
import { planEpisodeAnimalInteractions } from './server/engines/cartoon2d/animals/sceneActionPlanner.ts';
import { rasterizeManifestAssetsToPng } from './server/engines/cartoon2d/svgRasterizer.ts';
import { compileSceneToSynfigXml } from './server/engines/cartoon2d/rigCompiler.ts';
import { defaultCloudflareLeonardoProvider } from './server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts';
import { CloudflareLeonardoCharacterAdapter, SenseNovaCharacterAdapter, SogniKreaCharacterAdapter } from './server/engines/cartoon2d/artwork/characterArtworkPipeline.ts';
import { SenseNovaArtworkProvider } from './server/engines/cartoon2d/artwork/sensenovaArtworkProvider.ts';
import { SogniKreaArtworkProvider } from './server/engines/cartoon2d/artwork/sogniKreaProvider.ts';
import { CloudinaryStorageAdapter } from './server/storage/cloudinaryAdapter.ts';
(async () => {
  const rawManifest = JSON.parse(fs.readFileSync(process.argv[1], 'utf-8'));
  const { manifest, report: continuity } = validateAndRepairEpisodeContinuity(rawManifest, { applyRepairs: true });
  const defaultRigVersion = process.env.RIG_COMPILER_VERSION === 'synfig-rig-v2' ? 'synfig-rig-v2' : 'synfig-rig-v1';
  if (!manifest.rigCompilerVersion) {
    manifest.rigCompilerVersion = defaultRigVersion;
  }
  const usesV2 =
    manifest.rigCompilerVersion === 'synfig-rig-v2' ||
    manifest.characters.some((c) => c.rigVersion === 'synfig-rig-v2') ||
    manifest.scenes.some((s) => s.rigCompilerVersion === 'synfig-rig-v2');
  const strictRaster = process.env.REQUIRE_AI_RASTER_ARTWORK === 'true';
  const outDir = process.argv[2];
  if (usesV2 || strictRaster) {
    if (!Array.isArray(manifest.animals) || manifest.animals.length === 0) {
      const animalPlan = planEpisodeAnimalInteractions(manifest);
      if (Number(animalPlan.animalCount || 0) > 0) {
        manifest.animals = animalPlan.manifest.animals || [];
        manifest.scenes = animalPlan.manifest.scenes || manifest.scenes;
        console.log('Phase G planned ' + animalPlan.animalCount + ' animal(s) for episode.');
      }
    }
    // Strict $0 no-GPU artwork routes: verified manual transparent PNG packs + Cloudflare Leonardo opaque environments only.
    const cloudinary = new CloudinaryStorageAdapter();
    const cloudinaryReady = cloudinary.getConfiguration().configured;
    const cfConfig = defaultCloudflareLeonardoProvider.getConfiguration();
    console.log(
      'Artwork preflight: strictRaster=' + strictRaster +
      ', rigVersion=' + manifest.rigCompilerVersion +
      ', Cloudinary=' + cloudinaryReady +
      ', CloudflareLeonardoOpaque=' + cfConfig.eligibleForLiveGeneration +
      ', paidFallback=false, FLUX=false'
    );
    // Wire every existing character adapter into the production runner. The generation pipeline
    // independently rejects providers that cannot satisfy transparent-alpha/reference/identity
    // requirements or verified $0 quota; wiring must never weaken those capability gates.
    const characterArtworkAdapters = [
      new CloudflareLeonardoCharacterAdapter(defaultCloudflareLeonardoProvider),
      new SogniKreaCharacterAdapter(new SogniKreaArtworkProvider()),
      new SenseNovaCharacterAdapter(new SenseNovaArtworkProvider()),
    ];
    const assetPipeline = new CartoonAssetPipeline({
      cacheRootDir: path.join(outDir, 'v2-assets'),
      cloudinary: cloudinaryReady ? cloudinary : undefined,
      syncCloudinary: cloudinaryReady,
      enableOptionalFlux: false,
      cloudflareLeonardoProvider: defaultCloudflareLeonardoProvider,
      characterArtworkAdapters,
    });
    const readiness = assetPipeline.evaluateReadiness(manifest);
    if (strictRaster && !readiness.strictModeEnabled) {
      throw new Error('Strict raster preflight mismatch: REQUIRE_AI_RASTER_ARTWORK must remain enabled.');
    }
    const prepared = await assetPipeline.prepareEpisodeAssets(manifest);
    for (const character of manifest.characters) {
      const pack = prepared.characterPacks?.[character.id];
      if (pack && character.rigVersion === 'synfig-rig-v2') {
        character.rigAssetPack = {
          ...(character.rigAssetPack ?? {}),
          ...pack,
        };
      }
    }
    for (const scene of manifest.scenes) {
      const meta = prepared.environmentMetaByScene?.[scene.id];
      if (meta && (scene.rigCompilerVersion === 'synfig-rig-v2' || manifest.rigCompilerVersion === 'synfig-rig-v2')) {
        scene.environmentSpec = {
          ...(scene.environmentSpec ?? {}),
          environmentType: scene.environmentSpec?.environmentType ?? meta.environmentType,
          packId: meta.packId,
          packHash: meta.packHash,
          layerAssetUrls: {
            ...(scene.environmentSpec?.layerAssetUrls ?? {}),
            ...meta.layers,
          },
        };
      }
      const propMap = prepared.propAssetsByScene?.[scene.id];
      if (propMap && Array.isArray(scene.environmentSpec?.props)) {
        for (const prop of scene.environmentSpec.props) {
          if (!prop.assetUrl && propMap[prop.id]?.filePath) {
            prop.assetUrl = propMap[prop.id].filePath;
          }
        }
      }
    }
    if (Array.isArray(manifest.animals)) {
      for (const animal of manifest.animals) {
        const aPack = prepared.animalPacks?.[animal.id];
        if (aPack) {
          animal.rigAssetPack = aPack;
          animal.identityHash = aPack.hash;
        }
      }
    }
    if (strictRaster) {
      console.log('Strict raster mode active: skipping SVG->PNG fallback rasterizer.');
    } else {
      const rasterStats = rasterizeManifestAssetsToPng(manifest);
      console.log('SVG->PNG rasterizer=' + (rasterStats.tool || 'NONE') + ' total=' + rasterStats.totalUniqueSvgs + ' converted=' + rasterStats.converted + ' cached=' + rasterStats.cached + ' failed=' + rasterStats.failed);
    }
  }
  fs.writeFileSync(path.join(outDir, 'manifest.resolved.json'), JSON.stringify(manifest, null, 2), 'utf-8');
  let totalLipSync = 0;
  for (const scene of manifest.scenes) {
    totalLipSync += Array.isArray(scene.lipSyncCues) ? scene.lipSyncCues.length : 0;
    const xml = compileSceneToSynfigXml(scene, manifest.characters, {
      width: manifest.width || 1280,
      height: manifest.height || 720,
      fps: manifest.fps || 24,
      rigCompilerVersion: manifest.rigCompilerVersion,
      animals: manifest.animals,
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
  console.log('Compiled ' + manifest.scenes.length + ' Synfig scene(s) with ' + totalLipSync + ' preserved lipSyncCue(s). Continuity: ' + continuity.summary);
})();
" "$MANIFEST_PATH" "$OUT_DIR" >>"$LOG_FILE" 2>&1
if [[ -f "$OUT_DIR/manifest.resolved.json" ]]; then
  MANIFEST_PATH="$OUT_DIR/manifest.resolved.json"
fi

WIDTH="$(node -e "const m=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(m.width||1280);" "$MANIFEST_PATH")"
HEIGHT="$(node -e "const m=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(m.height||720);" "$MANIFEST_PATH")"
FPS="$(node -e "const m=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(m.fps||24);" "$MANIFEST_PATH")"

SCENE_IDS="$(node -e "const l=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(l.map(x=>x.id).join(' '));" "$OUT_DIR/scene-list.json")"

log "Initializing episode progress notebook: $PROGRESS_FILE"
node --import tsx --input-type=module -e "
import fs from 'node:fs';
import { initOrLoadEpisodeProgress, reportProgressRemoteSafe } from './server/engines/cartoon2d/episodeProgress.ts';
(async () => {
  const manifest = JSON.parse(fs.readFileSync(process.argv[1], 'utf-8'));
  const progressPath = process.argv[2];
  const sceneCacheDir = process.argv[3];
  const progressUrl = process.argv[4] || '';
  const record = initOrLoadEpisodeProgress({ manifest, progressPath, sceneCacheDir });
  await reportProgressRemoteSafe(progressUrl, record);
})();
" "$MANIFEST_PATH" "$PROGRESS_FILE" "$SCENE_CACHE_DIR" "$PROGRESS_UPDATE_URL" >>"$LOG_FILE" 2>&1 || log "WARN: Progress initialization failed (continuing safely)."

for SCENE_ID in $SCENE_IDS; do
  SCENE_DIR="$OUT_DIR/scenes/$SCENE_ID"
  FRAMES_DIR="$SCENE_DIR/frames"
  mkdir -p "$FRAMES_DIR"

  # Check local scene cache and optional Cloudinary store before rendering.
  CHECK_RESULT="$(node --import tsx --input-type=module -e "
import fs from 'node:fs';
import path from 'node:path';
import { EpisodeProgressTracker, buildSceneCacheFilePath, buildSceneStoragePublicId, initOrLoadEpisodeProgress, isValidLocalVideoFile } from './server/engines/cartoon2d/episodeProgress.ts';
import { createCloudinarySceneClient } from './server/engines/cartoon2d/episodeRunner.ts';
(async () => {
  const manifest = JSON.parse(fs.readFileSync(process.argv[1], 'utf-8'));
  const outDir = process.argv[2];
  const sceneCacheDir = process.argv[3];
  const progressPath = process.argv[4];
  const progressUrl = process.argv[5] || '';
  const sceneId = process.argv[6];

  const record = initOrLoadEpisodeProgress({ manifest, progressPath, sceneCacheDir });
  const tracker = new EpisodeProgressTracker(record, progressPath, progressUrl);
  const entry = tracker.getScene(sceneId);
  const sceneHash = entry?.sceneHash ?? 'unknown';
  const sceneMp4 = path.join(outDir, 'scenes', sceneId, 'scene.mp4');
  const cachedMp4 = buildSceneCacheFilePath(sceneCacheDir, manifest.id, sceneId, sceneHash);
  const publicId = buildSceneStoragePublicId(manifest.id, sceneId, sceneHash);
  const cloudKey = publicId + '.mp4';

  const localCandidates = [cachedMp4, entry?.status === 'done' && entry.filePath ? entry.filePath : null].filter(Boolean);
  for (const c of localCandidates) {
    if (isValidLocalVideoFile(c)) {
      fs.mkdirSync(path.dirname(sceneMp4), { recursive: true });
      if (path.resolve(c) !== path.resolve(sceneMp4)) fs.copyFileSync(c, sceneMp4);
      if (!isValidLocalVideoFile(cachedMp4) && path.resolve(c) !== path.resolve(cachedMp4)) {
        fs.mkdirSync(path.dirname(cachedMp4), { recursive: true });
        fs.copyFileSync(c, cachedMp4);
      }
      await tracker.markSceneReused(sceneId, { filePath: sceneMp4, cloudinaryUrl: entry?.cloudinaryUrl ?? null, cloudinaryPublicId: entry?.cloudinaryPublicId ?? null });
      console.log('REUSED_LOCAL');
      return;
    }
  }

  const cloud = createCloudinarySceneClient();
  if (cloud.isConfigured()) {
    try {
      const exists = await cloud.checkExists(cloudKey);
      if (exists.exists) {
        const dl = await cloud.downloadScene(cloudKey);
        if (dl.ok && dl.data && dl.data.length > 0) {
          fs.mkdirSync(path.dirname(cachedMp4), { recursive: true });
          fs.writeFileSync(cachedMp4, dl.data);
          fs.mkdirSync(path.dirname(sceneMp4), { recursive: true });
          fs.copyFileSync(cachedMp4, sceneMp4);
          await tracker.markSceneReused(sceneId, { filePath: sceneMp4, cloudinaryUrl: exists.url, cloudinaryPublicId: publicId });
          console.log('REUSED_CLOUDINARY');
          return;
        }
      }
    } catch (err) {
      console.error('WARN: Cloudinary scene check failed:', err instanceof Error ? err.message : String(err));
    }
  }

  await tracker.markSceneRendering(sceneId);
  console.log('RENDER');
})().catch((err) => {
  console.error('WARN: Scene resume check failed (rendering anyway):', err instanceof Error ? err.message : String(err));
  console.log('RENDER');
});
" "$MANIFEST_PATH" "$OUT_DIR" "$SCENE_CACHE_DIR" "$PROGRESS_FILE" "$PROGRESS_UPDATE_URL" "$SCENE_ID" 2>>"$LOG_FILE" | tail -n 1)"

  if [[ "$CHECK_RESULT" == "REUSED_LOCAL" ]]; then
    rm -rf "$FRAMES_DIR"
    log "Scene $SCENE_ID: reused (local cache)."
    continue
  elif [[ "$CHECK_RESULT" == "REUSED_CLOUDINARY" ]]; then
    rm -rf "$FRAMES_DIR"
    log "Scene $SCENE_ID: reused (cloudinary)."
    continue
  fi

  DUR="$(node -e "const l=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(l.find(x=>x.id===process.argv[2]).durationSeconds);" "$OUT_DIR/scene-list.json" "$SCENE_ID")"
  END_FRAME="$(node -e "console.log(Math.max(12, Math.round(Number(process.argv[1])*Number(process.argv[2]))-1));" "$DUR" "$FPS")"

  SCENE_ATTEMPT=0
  SCENE_RENDER_OK=0
  while [[ "$SCENE_ATTEMPT" -le "$MAX_SCENE_RETRIES" ]]; do
    rm -rf "$FRAMES_DIR"
    rm -f "$SCENE_DIR/scene.tmp.mp4"
    mkdir -p "$FRAMES_DIR"

    if [[ "$SCENE_ATTEMPT" -eq 0 ]]; then
      log "Scene $SCENE_ID: rendering ($END_FRAME end-frame @ ${FPS}fps, ${WIDTH}x${HEIGHT})..."
    else
      log "Scene $SCENE_ID: retry attempt $SCENE_ATTEMPT/$MAX_SCENE_RETRIES after partial cleanup..."
    fi

    SCENE_T0="$(date +%s)"
    SYNFIG_THREAD_ARGS=()
    if [[ -n "$SYNFIG_RENDER_THREADS" && "$SYNFIG_RENDER_THREADS" =~ ^[0-9]+$ && "$SYNFIG_RENDER_THREADS" -ge 1 ]]; then
      SYNFIG_THREAD_ARGS=(-T "$SYNFIG_RENDER_THREADS")
    fi
    if ! synfig "${SYNFIG_THREAD_ARGS[@]}" -t png -w "$WIDTH" -h "$HEIGHT" --start-time 0f --end-time "${END_FRAME}f" \
      -o "$FRAMES_DIR/frame.png" "$SCENE_DIR/scene.sif" >>"$LOG_FILE" 2>&1; then
      log "WARN: Synfig render error for $SCENE_ID (attempt $((SCENE_ATTEMPT+1)))"
      SCENE_ATTEMPT=$((SCENE_ATTEMPT+1))
      continue
    fi
    SCENE_ELAPSED="$(( $(date +%s) - SCENE_T0 ))"
    log "Scene $SCENE_ID: Synfig completed in ${SCENE_ELAPSED}s."

    FIRST_F="$(find "$FRAMES_DIR" -maxdepth 1 -name 'frame*.png' | sort | head -n 1)"
    if [[ -z "$FIRST_F" ]]; then
      log "WARN: Synfig produced no frames for $SCENE_ID (attempt $((SCENE_ATTEMPT+1)))"
      SCENE_ATTEMPT=$((SCENE_ATTEMPT+1))
      continue
    fi

    MOTION_CHECK_OUT="$(node --import tsx --input-type=module -e "
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { analyzeSceneFrameHashes } from './server/engines/cartoon2d/episodeProgress.ts';
const dir = process.argv[1];
const files = fs.readdirSync(dir).filter((f) => /^frame.*\.png$/i.test(f)).sort().map((f) => path.join(dir, f));
const maxSamples = 7;
const sampledFiles = [];
if (files.length <= maxSamples) {
  sampledFiles.push(...files);
} else {
  const seen = new Set();
  for (let s = 0; s < maxSamples; s += 1) {
    const idx = Math.round((s / (maxSamples - 1)) * (files.length - 1));
    if (!seen.has(idx)) {
      seen.add(idx);
      sampledFiles.push(files[idx]);
    }
  }
}
const hashes = sampledFiles.map((fp) => crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex'));
const report = analyzeSceneFrameHashes(hashes, { maxSamples });
console.log(JSON.stringify({ ...report, totalFrames: files.length }));
" "$FRAMES_DIR" 2>>"$LOG_FILE" || echo '{"status":"broken","reason":"Motion hash analysis failed."}')"

    MOTION_STATUS="$(node -e "const r=JSON.parse(process.argv[1]); console.log(r.status||'broken');" "$MOTION_CHECK_OUT")"
    MOTION_SUMMARY="$(node -e "const r=JSON.parse(process.argv[1]); console.log('frames='+(r.totalFrames||0)+' sampled='+(r.sampledCount||0)+' unique='+(r.uniqueSampledHashes||0)+' maxRun='+(r.maxConsecutiveDuplicateRun||0));" "$MOTION_CHECK_OUT")"
    if [[ "$MOTION_STATUS" == "frozen" || "$MOTION_STATUS" == "broken" ]]; then
      MOTION_REASON="$(node -e "const r=JSON.parse(process.argv[1]); console.log(r.reason||'Rendered frames appear static.');" "$MOTION_CHECK_OUT")"
      log "WARN: Scene $SCENE_ID motion check ($MOTION_SUMMARY): $MOTION_REASON (attempt $((SCENE_ATTEMPT+1)))"
      SCENE_ATTEMPT=$((SCENE_ATTEMPT+1))
      continue
    elif [[ "$MOTION_STATUS" == "suspect_stalled" ]]; then
      MOTION_REASON="$(node -e "const r=JSON.parse(process.argv[1]); console.log(r.reason||'');" "$MOTION_CHECK_OUT")"
      log "WARN: Scene $SCENE_ID motion check ($MOTION_SUMMARY): $MOTION_REASON"
    else
      log "Scene $SCENE_ID motion check OK ($MOTION_SUMMARY)."
    fi

    START_NUM="0"
    PATTERN="$FRAMES_DIR/frame.%04d.png"
    if [[ "$FIRST_F" =~ frame\.([0-9]+)\.png$ ]]; then
      NUM_STR="${BASH_REMATCH[1]}"
      START_NUM="$((10#$NUM_STR))"
      PATTERN="$FRAMES_DIR/frame.%0${#NUM_STR}d.png"
    fi

    if ! ffmpeg -y -framerate "$FPS" -start_number "$START_NUM" -i "$PATTERN" \
      -c:v libx264 -pix_fmt yuv420p -crf 22 -preset medium -movflags +faststart \
      "$SCENE_DIR/scene.tmp.mp4" >>"$LOG_FILE" 2>&1; then
      log "WARN: FFmpeg encode failed for $SCENE_ID (attempt $((SCENE_ATTEMPT+1)))"
      rm -f "$SCENE_DIR/scene.tmp.mp4"
      SCENE_ATTEMPT=$((SCENE_ATTEMPT+1))
      continue
    fi

    mv -f "$SCENE_DIR/scene.tmp.mp4" "$SCENE_DIR/scene.mp4"
    SCENE_RENDER_OK=1
    break
  done

  if [[ "$SCENE_RENDER_OK" -ne 1 ]]; then
    node --import tsx --input-type=module -e "
import { EpisodeProgressTracker, loadProgressRecord } from './server/engines/cartoon2d/episodeProgress.ts';
(async () => {
  const r = loadProgressRecord(process.argv[1]);
  if (r) await new EpisodeProgressTracker(r, process.argv[1], process.argv[2] || '').markSceneFailed(process.argv[3], 'Scene render failed after retries.');
})();
" "$PROGRESS_FILE" "$PROGRESS_UPDATE_URL" "$SCENE_ID" >>"$LOG_FILE" 2>&1 || true
    log "ERROR: Scene $SCENE_ID failed after $((MAX_SCENE_RETRIES+1)) attempt(s)."
    exit 1
  fi

  # Free intermediate PNG frames to keep runner disk usage bounded during 10-minute renders.
  rm -rf "$FRAMES_DIR"

  # Cache finished scene locally and optionally upload once to Cloudinary (fail-safe).
  node --import tsx --input-type=module -e "
import fs from 'node:fs';
import path from 'node:path';
import { EpisodeProgressTracker, buildSceneCacheFilePath, buildSceneStoragePublicId, initOrLoadEpisodeProgress } from './server/engines/cartoon2d/episodeProgress.ts';
import { createCloudinarySceneClient } from './server/engines/cartoon2d/episodeRunner.ts';
(async () => {
  const manifest = JSON.parse(fs.readFileSync(process.argv[1], 'utf-8'));
  const outDir = process.argv[2];
  const sceneCacheDir = process.argv[3];
  const progressPath = process.argv[4];
  const progressUrl = process.argv[5] || '';
  const sceneId = process.argv[6];

  const record = initOrLoadEpisodeProgress({ manifest, progressPath, sceneCacheDir });
  const tracker = new EpisodeProgressTracker(record, progressPath, progressUrl);
  const entry = tracker.getScene(sceneId);
  const sceneHash = entry?.sceneHash ?? 'unknown';
  const sceneMp4 = path.join(outDir, 'scenes', sceneId, 'scene.mp4');
  const cachedMp4 = buildSceneCacheFilePath(sceneCacheDir, manifest.id, sceneId, sceneHash);
  fs.mkdirSync(path.dirname(cachedMp4), { recursive: true });
  fs.copyFileSync(sceneMp4, cachedMp4);

  let cloudUrl = entry?.cloudinaryUrl ?? null;
  let cloudPublicId = entry?.cloudinaryPublicId ?? null;
  const publicId = buildSceneStoragePublicId(manifest.id, sceneId, sceneHash);
  const cloudKey = publicId + '.mp4';
  const cloud = createCloudinarySceneClient();
  if (cloud.isConfigured() && !cloudUrl) {
    try {
      const exists = await cloud.checkExists(cloudKey);
      if (exists.exists && exists.url) {
        cloudUrl = exists.url;
        cloudPublicId = publicId;
      } else {
        const bytes = fs.readFileSync(sceneMp4);
        const up = await cloud.uploadVideo({ key: cloudKey, data: bytes });
        if (up.ok && up.secureUrl) {
          cloudUrl = up.secureUrl;
          cloudPublicId = up.publicId ?? publicId;
        } else {
          console.log('WARN: Scene Cloudinary upload skipped/failed for ' + sceneId + ': ' + up.message);
        }
      }
    } catch (err) {
      console.log('WARN: Scene Cloudinary upload error for ' + sceneId + ': ' + (err instanceof Error ? err.message : String(err)));
    }
  }
  await tracker.markSceneDone(sceneId, { filePath: sceneMp4, cloudinaryUrl: cloudUrl, cloudinaryPublicId: cloudPublicId });
})().catch((err) => console.log('WARN: Scene post-save failed (continuing safely):', err instanceof Error ? err.message : String(err)));
" "$MANIFEST_PATH" "$OUT_DIR" "$SCENE_CACHE_DIR" "$PROGRESS_FILE" "$PROGRESS_UPDATE_URL" "$SCENE_ID" >>"$LOG_FILE" 2>&1 || true

  log "Scene $SCENE_ID encoded."
done

log "Preparing cached dialogue TTS + procedural SFX and assembling final episode MP4..."
node --import tsx --input-type=module -e "
import fs from 'node:fs';
import path from 'node:path';
import { mixSceneAudioTrack, prepareEpisodeAudioAssets, validateSceneAudioAlignment } from './server/engines/cartoon2d/audioEngine.ts';
import { assembleEpisodeMp4, computeSceneTimeline, validateFinalEpisodeQuality } from './server/engines/cartoon2d/episodeAssembler.ts';
import { runEpisodeQualityControl } from './server/engines/cartoon2d/episodeQualityControl.ts';
import { EpisodeProgressTracker, initOrLoadEpisodeProgress, sanitizeIdSegment } from './server/engines/cartoon2d/episodeProgress.ts';
import { createCloudinarySceneClient } from './server/engines/cartoon2d/episodeRunner.ts';
import { CloudinaryStorageAdapter } from './server/storage/cloudinaryAdapter.ts';

(async () => {
  const manifestPath = process.argv[1];
  const outDir = process.argv[2];
  const cacheDir = process.argv[3];
  const requireTts = process.argv[4] === 'true';
  const progressPath = process.argv[5];
  const progressUrl = process.argv[6] || '';
  const sceneCacheDir = process.argv[7];

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  const sceneList = JSON.parse(fs.readFileSync(path.join(outDir, 'scene-list.json'), 'utf-8'));
  const record = initOrLoadEpisodeProgress({ manifest, progressPath, sceneCacheDir });
  const tracker = new EpisodeProgressTracker(record, progressPath, progressUrl);

  const allowGeminiFallback = process.env.ALLOW_GEMINI_TTS_FALLBACK === 'true';

  function isSafeHttpsDownloadUrl(raw) {
    if (!raw || typeof raw !== 'string') return false;
    try {
      const u = new URL(raw);
      if (u.protocol !== 'https:') return false;
      const host = u.hostname.toLowerCase();
      if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
      if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
      if (host === '[::1]' || host.startsWith('[fc') || host.startsWith('[fd') || host.startsWith('[fe80:')) return false;
      return true;
    } catch {
      return false;
    }
  }

  async function downloadBoundedBytes(url, maxBytes) {
    if (!isSafeHttpsDownloadUrl(url)) {
      throw new Error('Blocked non-HTTPS or disallowed download host.');
    }
    const headers = {};
    const bearer = (process.env.PIPELINE_ACCESS_TOKEN || '').trim();
    if (bearer) {
      headers.Authorization = 'Bearer ' + bearer;
    }
    const resp = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!resp.ok) {
      throw new Error('HTTP ' + resp.status);
    }
    const contentLen = Number(resp.headers.get('content-length') || '0');
    if (Number.isFinite(contentLen) && contentLen > maxBytes) {
      throw new Error('Download exceeds max allowed size (' + maxBytes + ' bytes).');
    }
    const ab = await resp.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length === 0 || buf.length > maxBytes) {
      throw new Error('Download empty or exceeds max allowed size (' + maxBytes + ' bytes).');
    }
    return buf;
  }

  // Assembly Step 1: Audio (Design 1: download & reuse app-generated Mithi WAVs; zero Gemini calls by default)
  await tracker.markAssemblyWorking('audio');
  let audioPlan;
  let maxPeakAmplitude = 0;
  let totalClippedSamples = 0;
  const segments = [];
  try {
    const suppliedDir = path.join(cacheDir, 'supplied');
    fs.mkdirSync(suppliedDir, { recursive: true });
    let downloadedCount = 0;
    let reusedSuppliedCount = 0;
    for (const scene of manifest.scenes || []) {
      for (const line of scene.dialogue || []) {
        if (line.audioFilePath && fs.existsSync(line.audioFilePath)) {
          reusedSuppliedCount++;
          continue;
        }
        const safeLine = sanitizeIdSegment(line.id, 'line');
        const destWav = path.join(suppliedDir, safeLine + '.wav');
        if (fs.existsSync(destWav) && fs.statSync(destWav).size > 44) {
          const head = fs.readFileSync(destWav).subarray(0, 12);
          if (head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WAVE') {
            line.audioFilePath = destWav;
            reusedSuppliedCount++;
            continue;
          }
        }
        if (line.audioUrl) {
          try {
            const wavBuf = await downloadBoundedBytes(line.audioUrl, 10 * 1024 * 1024);
            if (wavBuf.length < 44 || wavBuf.subarray(0, 4).toString('ascii') !== 'RIFF' || wavBuf.subarray(8, 12).toString('ascii') !== 'WAVE') {
              throw new Error('Invalid WAV/RIFF header');
            }
            const tmpWav = destWav + '.tmp';
            fs.writeFileSync(tmpWav, wavBuf);
            fs.renameSync(tmpWav, destWav);
            line.audioFilePath = destWav;
            downloadedCount++;
          } catch (dlErr) {
            console.log('WARN: Failed to download pre-rendered Mithi WAV for line ' + line.id + ':', dlErr instanceof Error ? dlErr.message : String(dlErr));
          }
        }
      }
    }
    if (downloadedCount > 0 || reusedSuppliedCount > 0) {
      console.log('Mithi pre-rendered WAVs ready: downloaded=' + downloadedCount + ', reused=' + reusedSuppliedCount);
    }

    audioPlan = await prepareEpisodeAudioAssets(manifest, {
      cacheDir,
      requireTts,
      allowGeminiFallback,
    });
    fs.writeFileSync(path.join(outDir, 'audio-plan.json'), JSON.stringify(audioPlan, null, 2));

    if (requireTts && audioPlan.ttsStatus !== 'ready' && audioPlan.ttsStatus !== 'no_dialogue') {
      throw new Error('Required TTS audio unavailable: ' + (audioPlan.blockerReason || audioPlan.ttsStatus));
    }

    for (const s of sceneList) {
      const sceneDir = path.join(outDir, 'scenes', s.id);
      const wavPath = path.join(sceneDir, 'audio.wav');
      const planScene = audioPlan.scenes.find((p) => p.sceneId === s.id);
      const manifestScene = (manifest.scenes || []).find((ms) => ms.id === s.id);
      const dialogueClipInputs = (planScene?.dialogueClips || []).map((c) => ({
        filePath: c.filePath,
        startOffsetSeconds: c.startOffsetSeconds,
      }));

      const mixMetrics = await mixSceneAudioTrack({
        workDir: path.join(sceneDir, 'audio_work'),
        outputWavPath: wavPath,
        sceneDurationSeconds: s.durationSeconds,
        musicMood: planScene?.musicMood || s.mood || 'calm',
        sfxCues: planScene?.sfxCues || [],
        dialogueClips: dialogueClipInputs,
        environmentAmbience: manifestScene
          ? { envSpec: manifestScene.environmentSpec || null, timeOfDay: manifestScene.timeOfDay }
          : null,
        boundaryFadeSeconds: 0.02,
      });

      const alignment = validateSceneAudioAlignment({
        sceneId: s.id,
        plannedDurationSeconds: s.durationSeconds,
        dialogueClips: dialogueClipInputs,
        mixedMetrics: mixMetrics,
      });
      if (!alignment.valid) {
        console.log('WARN: Scene audio alignment check failed for ' + s.id + ': ' + alignment.errors.join('; '));
      } else if (alignment.warnings.length > 0) {
        console.log('WARN: Scene audio alignment notice for ' + s.id + ': ' + alignment.warnings.join('; '));
      }

      if (mixMetrics.peakAmplitude > maxPeakAmplitude) maxPeakAmplitude = mixMetrics.peakAmplitude;
      totalClippedSamples += mixMetrics.clippedSamples;

      segments.push({
        videoPath: path.join(sceneDir, 'scene.mp4'),
        audioPath: wavPath,
        durationSeconds: s.durationSeconds,
        transitionOut: s.transitionOut || 'fade',
        transitionDurationSeconds: s.transitionDurationSeconds ?? 0.45,
      });
    }
    await tracker.markAssemblyDone('audio');
  } catch (err) {
    await tracker.markAssemblyFailed('audio', err instanceof Error ? err.message : String(err));
    throw err;
  }

  // Assembly Step 2: Join scenes
  const finalPath = path.join(outDir, 'episode.mp4');
  await tracker.markAssemblyWorking('join');
  const usesV2Encode =
    manifest.rigCompilerVersion === 'synfig-rig-v2' ||
    (manifest.characters || []).some((c) => c.rigVersion === 'synfig-rig-v2') ||
    (manifest.scenes || []).some((s) => s.rigCompilerVersion === 'synfig-rig-v2');
  const qualityProfile = usesV2Encode ? 'v2_cinematic' : 'standard';
  try {
    await assembleEpisodeMp4({
      segments,
      outputMp4Path: finalPath,
      width: sceneList[0]?.width || 1280,
      height: sceneList[0]?.height || 720,
      fps: sceneList[0]?.fps || 24,
      qualityProfile,
    });
    await tracker.markAssemblyDone('join', { filePath: finalPath });
  } catch (err) {
    await tracker.markAssemblyFailed('join', err instanceof Error ? err.message : String(err));
    throw err;
  }

  // Assembly Step 2b (fail-safe): Burn Bangla subtitles + optional channel logo ONLY in final assembly (never cached scenes).
  let subtitleTimingSource = 'estimated_script';
  let subtitleSrtPath = null;
  let subtitlesBurned = false;
  let logoApplied = false;
  const postProcessWarnings = [];
  try {
    const { buildSubtitleBundle, resolveSubtitleLanguageForMode, writeSubtitleSidecars } = await import('./server/engines/media/subtitleEngine.ts');
    const { applyFinalSubtitlesAndLogo } = await import('./server/engines/media/finalPostProcessor.ts');
    const { defaultMediaSettingsStore, detectImageFormatFromBytes } = await import('./server/settings/mediaSettings.ts');

    const localSettings = defaultMediaSettingsStore.load();
    const mSettings = manifest.mediaSettings || null;
    const mediaSettings = {
      subtitles: mSettings?.subtitles
        ? {
            enabled: Boolean(mSettings.subtitles.enabled),
            style: mSettings.subtitles.style === 'full_line' ? 'full_line' : 'word_highlight',
            textSize: mSettings.subtitles.textSize === 'small' || mSettings.subtitles.textSize === 'large' ? mSettings.subtitles.textSize : 'medium',
          }
        : localSettings.subtitles,
      logo: mSettings?.logo
        ? {
            enabled: Boolean(mSettings.logo.enabled),
            position: ['top_right', 'top_left', 'bottom_right', 'bottom_left'].includes(mSettings.logo.position) ? mSettings.logo.position : localSettings.logo.position,
            size: ['small', 'medium', 'large'].includes(mSettings.logo.size) ? mSettings.logo.size : localSettings.logo.size,
            opacity: Number.isFinite(Number(mSettings.logo.opacity)) ? Math.max(0.15, Math.min(1.0, Number(mSettings.logo.opacity))) : localSettings.logo.opacity,
            circularCrop: typeof mSettings.logo.circularCrop === 'boolean' ? mSettings.logo.circularCrop : Boolean(localSettings.logo.circularCrop),
            logo: localSettings.logo.logo,
          }
        : localSettings.logo,
    };

    const outWidth = sceneList[0]?.width || manifest.width || 1280;
    const outHeight = sceneList[0]?.height || manifest.height || 720;
    const subLang = resolveSubtitleLanguageForMode('2d_cartoon', manifest.language || 'bn-BD');

    const sceneTimeline = computeSceneTimeline(
      segments.map((seg) => ({
        durationSeconds: seg.durationSeconds,
        transitionOut: seg.transitionOut,
        transitionDurationSeconds: seg.transitionDurationSeconds,
      })),
    );
    const rawCues = [];
    const scenesArr = manifest.scenes || [];
    for (let si = 0; si < scenesArr.length; si += 1) {
      const scene = scenesArr[si];
      const tl = sceneTimeline[si];
      const sceneStart = tl ? tl.startSeconds : 0;
      const planScene = audioPlan.scenes.find((p) => p.sceneId === scene.id);
      const clipByLineId = new Map((planScene?.dialogueClips || []).map((c) => [c.lineId, c]));
      for (const line of scene.dialogue || []) {
        const clip = clipByLineId.get(line.id);
        const startSec = sceneStart + Math.max(0, clip?.startOffsetSeconds ?? line.startOffsetSeconds ?? 0);
        const durSec = Math.max(
          0.35,
          clip?.actualDurationSeconds ?? line.actualDurationSeconds ?? line.estimatedDurationSeconds ?? 2.0,
        );
        const timingSource = clip?.actualDurationSeconds
          ? 'tts_timestamps'
          : line.actualDurationSeconds
            ? 'audio_wav_duration'
            : 'estimated_script';
        rawCues.push({
          startSeconds: startSec,
          endSeconds: startSec + durSec,
          text: String(line.text || ''),
          speakerName: line.speakerId === 'narrator' ? undefined : line.speakerId,
          timingSource,
        });
      }
    }

    const assPath = path.join(outDir, 'episode.ass');
    const srtPath = path.join(outDir, 'episode.srt');
    let hasAss = false;
    if (rawCues.length > 0) {
      const bundle = buildSubtitleBundle({
        rawCues,
        language: subLang,
        width: outWidth,
        height: outHeight,
        settings: mediaSettings.subtitles,
      });
      subtitleTimingSource = bundle.timingSource;
      writeSubtitleSidecars({ srtPath, assPath, bundle });
      subtitleSrtPath = srtPath;
      hasAss = true;
    }

    let logoPath = defaultMediaSettingsStore.getLogoFilePath();
    if (mediaSettings.logo.enabled && mSettings?.logo?.logoUrl) {
      try {
        const logoBuf = await downloadBoundedBytes(mSettings.logo.logoUrl, 2 * 1024 * 1024);
        const fmt = detectImageFormatFromBytes(logoBuf);
        if (!fmt) {
          throw new Error('Logo download is not a valid PNG/JPEG/WebP image');
        }
        const brandDir = path.join(outDir, 'branding');
        fs.mkdirSync(brandDir, { recursive: true });
        const destLogo = path.join(brandDir, 'channel-logo.' + fmt.ext);
        fs.writeFileSync(destLogo, logoBuf);
        logoPath = destLogo;
      } catch (logoErr) {
        const msg = 'Remote channel logo download skipped safely: ' + (logoErr instanceof Error ? logoErr.message : String(logoErr));
        postProcessWarnings.push(msg);
        console.log('WARN:', msg);
      }
    }

    const { detectAvailableBengaliFont, hasBengaliScript } = await import('./server/engines/media/subtitleEngine.ts');
    const needsBengaliFont = subLang === 'bn-BD' || rawCues.some((c) => hasBengaliScript(c.text));
    const bnFontCheck = needsBengaliFont ? detectAvailableBengaliFont() : { fontFamily: 'DejaVu Sans', installed: true };
    const effectiveSubSettings =
      needsBengaliFont && !bnFontCheck.installed && mediaSettings.subtitles.enabled
        ? (() => {
            postProcessWarnings.push('Bangla font missing via fc-list; keeping clean sidecar SRT/ASS without tofu burn-in.');
            return { ...mediaSettings.subtitles, enabled: false };
          })()
        : mediaSettings.subtitles;

    const pp = await applyFinalSubtitlesAndLogo({
      inputMp4Path: finalPath,
      outputMp4Path: finalPath,
      width: outWidth,
      height: outHeight,
      assPath: hasAss ? assPath : null,
      subtitleSettings: effectiveSubSettings,
      logoPath,
      logoSettings: mediaSettings.logo,
    });
    subtitlesBurned = pp.subtitlesBurned;
    logoApplied = pp.logoApplied;
    postProcessWarnings.push(...pp.warnings);
    if (pp.warnings.length > 0) {
      console.log('WARN: Final subtitle/logo post-processing:', pp.warnings.join(' | '));
    }
  } catch (ppErr) {
    const msg = 'Subtitle/logo post-processing skipped safely: ' + (ppErr instanceof Error ? ppErr.message : String(ppErr));
    postProcessWarnings.push(msg);
    console.log('WARN:', msg);
  }

  // Assembly Step 3: Final Video QC (FFprobe + FFmpeg black/freeze/silence + subtitle checks)
  await tracker.markAssemblyWorking('final_video');
  let qa;
  let episodeQcReport = null;
  try {
    qa = await validateFinalEpisodeQuality(finalPath, { requireAudio: true });
    if (!qa.valid) {
      throw new Error('Episode QA failed: ' + qa.errors.join('; '));
    }
    const srtText = subtitleSrtPath && fs.existsSync(subtitleSrtPath) ? fs.readFileSync(subtitleSrtPath, 'utf-8') : null;
    episodeQcReport = await runEpisodeQualityControl({
      videoPath: finalPath,
      manifest,
      srtContent: srtText,
      requireAudio: true,
    });
    if (!episodeQcReport.automatedChecksPassed) {
      throw new Error('Automated Episode QC failed: ' + episodeQcReport.errors.join('; '));
    }
  } catch (err) {
    await tracker.markAssemblyFailed('final_video', err instanceof Error ? err.message : String(err));
    fs.writeFileSync(path.join(outDir, 'episode-report.json'), JSON.stringify({
      schemaVersion: 3,
      generatedAt: new Date().toISOString(),
      action: 'render-2d-episode',
      status: 'failed',
      error: err instanceof Error ? err.message : String(err),
      episodeQcReport,
    }, null, 2));
    throw err;
  }

  let cloudinaryUrl = null;
  let previewUrl = null;
  const cloud = createCloudinarySceneClient();
  if (cloud.isConfigured()) {
    try {
      const epSeg = sanitizeIdSegment(manifest.id, 'ep');
      const finalKey = 'frameforge/productions/' + epSeg + '/episode-' + tracker.record.manifestHash + '.mp4';
      const exists = await cloud.checkExists(finalKey);
      if (exists.exists && exists.url) {
        cloudinaryUrl = exists.url;
        console.log('Final episode MP4 already on Cloudinary (upload skipped).');
      } else {
        const bytes = fs.readFileSync(finalPath);
        const up = await cloud.uploadVideo({ key: finalKey, data: bytes });
        if (up.ok && up.secureUrl) {
          cloudinaryUrl = up.secureUrl;
          console.log('Final episode MP4 uploaded to Cloudinary (' + bytes.length + ' bytes).');
        } else {
          console.log('WARN: Final Cloudinary upload skipped/failed (keeping local MP4): ' + up.message);
        }
      }
      previewUrl = CloudinaryStorageAdapter.buildPreviewVideoUrl(cloudinaryUrl);
    } catch (err) {
      console.log('WARN: Final Cloudinary upload error (keeping local MP4): ' + (err instanceof Error ? err.message : String(err)));
    }
  }

  fs.writeFileSync(path.join(outDir, 'episode-report.json'), JSON.stringify({
    schemaVersion: 3,
    generatedAt: new Date().toISOString(),
    action: 'render-2d-episode',
    status: 'completed',
    error: null,
    cloudinaryUrl,
    previewUrl,
    subtitlesBurned,
    subtitleTimingSource,
    subtitleSrtPath,
    logoApplied,
    postProcessWarnings,
    qualityReport: qa,
    episodeQcReport,
    audioSummary: {
      ttsStatus: audioPlan.ttsStatus,
      ttsModel: audioPlan.ttsModel,
      blockerReason: audioPlan.blockerReason,
      dialogueLineCount: audioPlan.dialogueLineCount,
      synthesizedCount: audioPlan.synthesizedCount,
      cacheHitCount: audioPlan.cacheHitCount,
      failedLineCount: audioPlan.failedLineCount,
      preservedLipSyncCueCount: audioPlan.preservedLipSyncCueCount,
      sfxCueCount: audioPlan.sfxCueCount,
      maxSyncDriftSeconds: audioPlan.maxSyncDriftSeconds,
      maxPeakAmplitude,
      totalClippedSamples,
    },
  }, null, 2));

  await tracker.markCompleted({ filePath: finalPath, cloudinaryUrl, previewUrl });

  console.log(
    'Episode QA passed:',
    qa.width + 'x' + qa.height,
    qa.videoDurationSeconds + 's',
    qa.sizeBytes + 'B',
    'tts=' + audioPlan.ttsStatus,
    'sfx=' + audioPlan.sfxCueCount,
    'lipSync=' + audioPlan.preservedLipSyncCueCount,
    'clipped=' + totalClippedSamples,
    'subs=' + subtitlesBurned + '(' + subtitleTimingSource + ')',
    'logo=' + logoApplied
  );
})().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
" "$MANIFEST_PATH" "$OUT_DIR" "$AUDIO_CACHE_DIR" "$REQUIRE_TTS" "$PROGRESS_FILE" "$PROGRESS_UPDATE_URL" "$SCENE_CACHE_DIR" >>"$LOG_FILE" 2>&1

log "Episode render complete: $FINAL_MP4"
