import fs from 'node:fs';
import path from 'node:path';
import { CloudinaryStorageAdapter } from '../../storage/cloudinaryAdapter.ts';
import type { EpisodeManifest, QualityValidationReport, SceneSpec } from './types.ts';
import {
  EpisodeProgressTracker,
  buildSceneCacheFilePath,
  buildSceneStoragePublicId,
  initOrLoadEpisodeProgress,
  isValidLocalVideoFile,
  sanitizeIdSegment,
  type EpisodeProgressRecord,
} from './episodeProgress.ts';

export interface SceneCloudinaryClient {
  isConfigured(): boolean;
  checkExists(key: string): Promise<{ exists: boolean; url: string | null }>;
  downloadScene(key: string): Promise<{ ok: boolean; data: Buffer | null; message: string }>;
  uploadVideo(params: {
    key: string;
    data: Buffer;
  }): Promise<{ ok: boolean; publicId: string | null; secureUrl: string | null; message: string }>;
}

export function createCloudinarySceneClient(
  adapter: CloudinaryStorageAdapter = new CloudinaryStorageAdapter(),
): SceneCloudinaryClient {
  return {
    isConfigured: () => adapter.getConfiguration().configured,
    checkExists: (key) => adapter.checkExists(key, 'video'),
    downloadScene: async (key) => {
      const res = await adapter.download(key, undefined, { resourceType: 'video' });
      return { ok: res.ok && Boolean(res.data), data: res.data, message: res.message };
    },
    uploadVideo: async ({ key, data }) => {
      const res = await adapter.upload({
        key,
        data,
        contentType: 'video/mp4',
      });
      return {
        ok: res.ok && Boolean(res.publicUrl),
        publicId: res.ok ? res.key : null,
        secureUrl: res.publicUrl,
        message: res.message,
      };
    },
  };
}

export interface RunEpisodePipelineOptions {
  manifest: EpisodeManifest;
  outDir: string;
  sceneCacheDir?: string;
  progressPath?: string;
  progressUrl?: string | null;
  cloudinary?: SceneCloudinaryClient | null;
  maxSceneRetries?: number;
  logger?: (message: string) => void;
  renderScene: (scene: SceneSpec, targetMp4Path: string) => Promise<void>;
  runAudio: (params: {
    manifest: EpisodeManifest;
    outDir: string;
  }) => Promise<{
    segments: Array<{
      videoPath: string;
      audioPath: string;
      durationSeconds: number;
      transitionOut: SceneSpec['transitionOut'];
      transitionDurationSeconds: number;
    }>;
    audioSummary: Record<string, unknown>;
  }>;
  joinScenes: (params: {
    segments: Array<{
      videoPath: string;
      audioPath: string;
      durationSeconds: number;
      transitionOut: SceneSpec['transitionOut'];
      transitionDurationSeconds: number;
    }>;
    outputMp4Path: string;
    width: number;
    height: number;
    fps: number;
  }) => Promise<void>;
  validateFinalVideo: (finalMp4Path: string) => Promise<QualityValidationReport>;
}

export interface RunEpisodePipelineResult {
  progress: EpisodeProgressRecord;
  finalMp4Path: string;
  qualityReport: QualityValidationReport;
  audioSummary: Record<string, unknown>;
  cloudinaryUrl: string | null;
  previewUrl: string | null;
  reusedScenes: string[];
  renderedScenes: string[];
}

function copyFileSafe(src: string, dest: string): boolean {
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.${process.pid}.tmp`;
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dest);
    return true;
  } catch {
    return false;
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

export function acquireEpisodeRenderLock(outDir: string, runLabel = 'episode'): string {
  fs.mkdirSync(outDir, { recursive: true });
  const lockPath = path.join(outDir, '.render.lock');
  if (fs.existsSync(lockPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as { pid?: number; createdAt?: string; runLabel?: string };
      if (typeof parsed.pid === 'number' && parsed.pid !== process.pid && isPidAlive(parsed.pid)) {
        throw new Error(`Duplicate render prevented: active render lock held by PID ${parsed.pid} (${parsed.runLabel ?? 'render'}) at ${lockPath}`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Duplicate render prevented:')) {
        throw err;
      }
      // Stale or corrupt lockfile: safe to replace.
    }
  }
  const tmpLock = `${lockPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpLock, JSON.stringify({ pid: process.pid, runLabel, createdAt: new Date().toISOString() }), 'utf-8');
  fs.renameSync(tmpLock, lockPath);
  return lockPath;
}

export function releaseEpisodeRenderLock(lockPath: string | null | undefined): void {
  if (!lockPath) return;
  try {
    if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
  } catch {
    // Non-fatal lock cleanup failure.
  }
}

export function cleanOrphanedTempFiles(rootDir: string): number {
  let removed = 0;
  if (!fs.existsSync(rootDir)) return 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'scene-cache' || entry.name === 'audio-cache') continue;
        walk(full, depth + 1);
      } else if (entry.isFile() && /\.(tmp|part)$/i.test(entry.name)) {
        try {
          fs.unlinkSync(full);
          removed += 1;
        } catch {
          // Ignore locked/transient temp delete failure.
        }
      }
    }
  };
  try {
    walk(rootDir, 0);
  } catch {
    // Ignore scan failure.
  }
  return removed;
}

function cleanScenePartialArtifacts(sceneMp4Path: string): void {
  const sceneDir = path.dirname(sceneMp4Path);
  const framesDir = path.join(sceneDir, 'frames');
  try {
    if (fs.existsSync(sceneMp4Path) && !isValidLocalVideoFile(sceneMp4Path)) {
      fs.unlinkSync(sceneMp4Path);
    }
    if (fs.existsSync(framesDir)) {
      fs.rmSync(framesDir, { recursive: true, force: true });
    }
    if (fs.existsSync(sceneDir)) {
      for (const f of fs.readdirSync(sceneDir)) {
        if (/\.(tmp|part)$/i.test(f)) {
          fs.unlinkSync(path.join(sceneDir, f));
        }
      }
    }
  } catch {
    // Best-effort cleanup before retry.
  }
}

/**
 * Ensures each scene is prepared once (reusing local cache or Cloudinary when unchanged),
 * retries transient scene render failures cleanly with temp cleanup,
 * updates progress.json immediately at every transition, and fails safely if progress
 * tracking or Cloudinary is unavailable.
 */
export async function prepareOrRenderScene(params: {
  tracker: EpisodeProgressTracker;
  manifest: EpisodeManifest;
  scene: SceneSpec;
  outDir: string;
  sceneCacheDir: string;
  cloudinary: SceneCloudinaryClient | null;
  maxSceneRetries?: number;
  logger: (msg: string) => void;
  renderScene: (scene: SceneSpec, targetMp4Path: string) => Promise<void>;
}): Promise<{ reused: boolean; sceneMp4Path: string; cloudinaryUrl: string | null; cloudinaryPublicId: string | null }> {
  const { tracker, manifest, scene, outDir, sceneCacheDir, cloudinary, logger, renderScene } = params;
  const maxRetries = Math.max(0, Math.min(4, params.maxSceneRetries ?? 0));
  const entry = tracker.getScene(scene.id);
  const sceneHash = entry?.sceneHash ?? 'unknown';
  const sceneMp4Path = path.join(outDir, 'scenes', scene.id, 'scene.mp4');
  const cachedMp4Path = buildSceneCacheFilePath(sceneCacheDir, manifest.id, scene.id, sceneHash);
  const publicId = buildSceneStoragePublicId(manifest.id, scene.id, sceneHash);
  const cloudKey = `${publicId}.mp4`;

  fs.mkdirSync(path.dirname(sceneMp4Path), { recursive: true });

  // 1. Check local scene cache / previously saved done file (fastest, zero bandwidth).
  const candidateLocalPaths = [
    cachedMp4Path,
    entry?.status === 'done' && entry.filePath ? entry.filePath : null,
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidateLocalPaths) {
    if (isValidLocalVideoFile(candidate)) {
      if (path.resolve(candidate) !== path.resolve(sceneMp4Path)) {
        copyFileSafe(candidate, sceneMp4Path);
      }
      if (!isValidLocalVideoFile(cachedMp4Path) && path.resolve(candidate) !== path.resolve(cachedMp4Path)) {
        copyFileSafe(candidate, cachedMp4Path);
      }
      const existingUrl = entry?.cloudinaryUrl ?? null;
      const existingPublicId = entry?.cloudinaryPublicId ?? null;
      await tracker.markSceneReused(scene.id, {
        filePath: sceneMp4Path,
        cloudinaryUrl: existingUrl,
        cloudinaryPublicId: existingPublicId,
      });
      logger(`Scene ${scene.id}: reused (local cache)`);
      return {
        reused: true,
        sceneMp4Path,
        cloudinaryUrl: existingUrl,
        cloudinaryPublicId: existingPublicId,
      };
    }
  }

  // 2. Check Cloudinary durable scene store before re-rendering (only if configured).
  if (cloudinary && cloudinary.isConfigured()) {
    try {
      const existsRes = await cloudinary.checkExists(cloudKey);
      if (existsRes.exists) {
        const dlRes = await cloudinary.downloadScene(cloudKey);
        if (dlRes.ok && dlRes.data && dlRes.data.length > 0) {
          fs.mkdirSync(path.dirname(cachedMp4Path), { recursive: true });
          fs.writeFileSync(cachedMp4Path, dlRes.data);
          copyFileSafe(cachedMp4Path, sceneMp4Path);
          await tracker.markSceneReused(scene.id, {
            filePath: sceneMp4Path,
            cloudinaryUrl: existsRes.url,
            cloudinaryPublicId: publicId,
          });
          logger(`Scene ${scene.id}: reused (cloudinary)`);
          return {
            reused: true,
            sceneMp4Path,
            cloudinaryUrl: existsRes.url,
            cloudinaryPublicId: publicId,
          };
        }
      }
    } catch (err) {
      logger(
        `WARN: Cloudinary check/download failed for ${scene.id}, falling back to render (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
  }

  // 3. Render the scene cleanly with bounded per-scene retry & partial artifact cleanup.
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    cleanScenePartialArtifacts(sceneMp4Path);
    await tracker.markSceneRendering(scene.id);
    logger(
      attempt === 0
        ? `Scene ${scene.id}: rendering`
        : `Scene ${scene.id}: retry attempt ${attempt}/${maxRetries} after cleanup`,
    );
    try {
      await renderScene(scene, sceneMp4Path);
      if (!isValidLocalVideoFile(sceneMp4Path)) {
        throw new Error(`Rendered scene file missing or empty: ${sceneMp4Path}`);
      }
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      cleanScenePartialArtifacts(sceneMp4Path);
      const msg = err instanceof Error ? err.message : String(err);
      logger(`WARN: Scene ${scene.id} attempt ${attempt + 1}/${maxRetries + 1} failed: ${msg}`);
      if (attempt >= maxRetries) {
        await tracker.markSceneFailed(scene.id, msg);
        throw err;
      }
    }
  }
  if (lastErr) throw lastErr;

  // Save finished scene into local content-addressed cache (fail-safe).
  copyFileSafe(sceneMp4Path, cachedMp4Path);

  // Upload finished scene ONCE to Cloudinary if configured (never uploads temp files, fail-safe).
  let cloudinaryUrl: string | null = entry?.cloudinaryUrl ?? null;
  let cloudinaryPublicId: string | null = entry?.cloudinaryPublicId ?? null;
  if (cloudinary && cloudinary.isConfigured() && !cloudinaryUrl) {
    try {
      const existsRes = await cloudinary.checkExists(cloudKey);
      if (existsRes.exists && existsRes.url) {
        cloudinaryUrl = existsRes.url;
        cloudinaryPublicId = publicId;
        logger(`Scene ${scene.id}: already on Cloudinary (upload skipped).`);
      } else {
        const bytes = fs.readFileSync(sceneMp4Path);
        const up = await cloudinary.uploadVideo({ key: cloudKey, data: bytes });
        if (up.ok && up.secureUrl) {
          cloudinaryUrl = up.secureUrl;
          cloudinaryPublicId = up.publicId ?? publicId;
          logger(`Scene ${scene.id}: uploaded to Cloudinary (${bytes.length} bytes).`);
        } else {
          logger(`WARN: Cloudinary upload skipped/failed for ${scene.id} (continuing locally): ${up.message}`);
        }
      }
    } catch (err) {
      logger(
        `WARN: Cloudinary upload error for ${scene.id} (continuing locally): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  await tracker.markSceneDone(scene.id, {
    filePath: sceneMp4Path,
    cloudinaryUrl,
    cloudinaryPublicId,
  });

  return { reused: false, sceneMp4Path, cloudinaryUrl, cloudinaryPublicId };
}

/**
 * Full resumable episode pipeline orchestrator (scenes -> audio -> join -> final_video).
 * Never loses finished scenes when tracking or Cloudinary fails.
 */
export async function runEpisodePipeline(
  options: RunEpisodePipelineOptions,
): Promise<RunEpisodePipelineResult> {
  const { manifest, outDir } = options;
  const sceneCacheDir = options.sceneCacheDir ?? path.join(outDir, 'scene-cache');
  const progressPath = options.progressPath ?? path.join(outDir, 'progress.json');
  const logger = options.logger ?? ((msg: string) => console.log(msg));
  const cloudinary = options.cloudinary === undefined ? createCloudinarySceneClient() : options.cloudinary;

  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(sceneCacheDir, { recursive: true });

  const lockPath = acquireEpisodeRenderLock(outDir, manifest.id);
  cleanOrphanedTempFiles(outDir);

  try {
    const initialRecord = initOrLoadEpisodeProgress({
      manifest,
      progressPath,
      sceneCacheDir,
    });
    const tracker = new EpisodeProgressTracker(initialRecord, progressPath, options.progressUrl);

    const reusedScenes: string[] = [];
    const renderedScenes: string[] = [];

    for (const scene of manifest.scenes) {
      const res = await prepareOrRenderScene({
        tracker,
        manifest,
        scene,
        outDir,
        sceneCacheDir,
        cloudinary,
        maxSceneRetries: options.maxSceneRetries,
        logger,
        renderScene: options.renderScene,
      });
      if (res.reused) reusedScenes.push(scene.id);
      else renderedScenes.push(scene.id);
    }

    // Assembly Step 1: Audio
    await tracker.markAssemblyWorking('audio');
    let audioOut: Awaited<ReturnType<RunEpisodePipelineOptions['runAudio']>>;
    try {
      audioOut = await options.runAudio({ manifest, outDir });
      await tracker.markAssemblyDone('audio');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await tracker.markAssemblyFailed('audio', msg);
      throw err;
    }

    // Assembly Step 2: Join
    const finalMp4Path = path.join(outDir, 'episode.mp4');
    await tracker.markAssemblyWorking('join');
    try {
      await options.joinScenes({
        segments: audioOut.segments,
        outputMp4Path: finalMp4Path,
        width: manifest.width || 1280,
        height: manifest.height || 720,
        fps: manifest.fps || 24,
      });
      await tracker.markAssemblyDone('join', { filePath: finalMp4Path });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await tracker.markAssemblyFailed('join', msg);
      throw err;
    }

    // Assembly Step 3: Final Video (QA + optional Cloudinary upload + smaller preview URL)
    await tracker.markAssemblyWorking('final_video');
    let qa: QualityValidationReport;
    try {
      qa = await options.validateFinalVideo(finalMp4Path);
      if (!qa.valid) {
        throw new Error(`Episode QA failed: ${qa.errors.join('; ')}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await tracker.markAssemblyFailed('final_video', msg);
      throw err;
    }

    let finalCloudinaryUrl: string | null = null;
    let finalPreviewUrl: string | null = null;
    if (cloudinary && cloudinary.isConfigured()) {
      try {
        const epSeg = sanitizeIdSegment(manifest.id, 'ep');
        const finalKey = `frameforge/productions/${epSeg}/episode-${tracker.record.manifestHash}.mp4`;
        const existsRes = await cloudinary.checkExists(finalKey);
        if (existsRes.exists && existsRes.url) {
          finalCloudinaryUrl = existsRes.url;
          logger('Final episode MP4 already on Cloudinary (upload skipped).');
        } else {
          const bytes = fs.readFileSync(finalMp4Path);
          const up = await cloudinary.uploadVideo({ key: finalKey, data: bytes });
          if (up.ok && up.secureUrl) {
            finalCloudinaryUrl = up.secureUrl;
            logger(`Final episode MP4 uploaded to Cloudinary (${bytes.length} bytes).`);
          } else {
            logger(`WARN: Final Cloudinary upload failed (keeping local MP4): ${up.message}`);
          }
        }
        finalPreviewUrl = CloudinaryStorageAdapter.buildPreviewVideoUrl(finalCloudinaryUrl);
      } catch (err) {
        logger(
          `WARN: Final Cloudinary upload error (keeping local MP4): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    await tracker.markCompleted({
      filePath: finalMp4Path,
      cloudinaryUrl: finalCloudinaryUrl,
      previewUrl: finalPreviewUrl,
    });
    cleanOrphanedTempFiles(outDir);

    return {
      progress: tracker.record,
      finalMp4Path,
      qualityReport: qa,
      audioSummary: audioOut.audioSummary,
      cloudinaryUrl: finalCloudinaryUrl,
      previewUrl: finalPreviewUrl,
      reusedScenes,
      renderedScenes,
    };
  } finally {
    releaseEpisodeRenderLock(lockPath);
  }
}
