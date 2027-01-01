import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EpisodeManifest, SceneSpec } from './types.ts';

export type SceneProgressStatus = 'waiting' | 'rendering' | 'done' | 'failed';
export type AssemblyStepStatus = 'waiting' | 'working' | 'done' | 'failed';
export type AssemblyStepId = 'audio' | 'join' | 'final_video';
export type EpisodeRunStatus = 'waiting' | 'running' | 'completed' | 'failed' | 'stopped';

export interface SceneProgressEntry {
  episodeId: string;
  manifestHash: string;
  sceneId: string;
  sceneHash: string;
  cacheKey: string;
  status: SceneProgressStatus;
  reused: boolean;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  filePath: string | null;
  cloudinaryUrl: string | null;
  cloudinaryPublicId: string | null;
}

export interface AssemblyStepProgressEntry {
  id: AssemblyStepId;
  label: string;
  status: AssemblyStepStatus;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  filePath: string | null;
  cloudinaryUrl: string | null;
  previewUrl: string | null;
}

export interface EpisodeProgressRecord {
  schemaVersion: 1;
  episodeId: string;
  manifestHash: string;
  status: EpisodeRunStatus;
  updatedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  scenes: SceneProgressEntry[];
  assembly: {
    audio: AssemblyStepProgressEntry;
    join: AssemblyStepProgressEntry;
    final_video: AssemblyStepProgressEntry;
  };
}

export function sanitizeIdSegment(raw: string, fallback = 'item'): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 64);
  return cleaned || fallback;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`);
  return `{${entries.join(',')}}`;
}

function sha256Short(payload: unknown): string {
  return crypto.createHash('sha256').update(stableStringify(payload), 'utf-8').digest('hex').slice(0, 16);
}

function stripVolatileSceneFields(scene: SceneSpec): unknown {
  return {
    ...scene,
    dialogue: (scene.dialogue ?? []).map(({ audioFilePath: _afp, audioUrl: _au, voiceSegmentId: _vsi, ...stable }) => stable),
  };
}

export const RIG_COMPILER_ENGINE_VERSION = '2026.12-phase2-3';

export interface RenderHashOptions {
  compilerVersionOverride?: string;
  assetPackHashOverride?: string;
}

function resolveSceneRigCompilerVersion(
  manifest: EpisodeManifest,
  scene: SceneSpec,
  override?: string,
): string {
  if (override && override.trim()) return override.trim();
  if (scene.rigCompilerVersion) return scene.rigCompilerVersion;
  if (manifest.rigCompilerVersion) return manifest.rigCompilerVersion;

  const usedIds = new Set<string>((scene.characters ?? []).map((c) => c.characterId));
  const hasV2Placement = (scene.characters ?? []).some((p) => p.rigVersion === 'synfig-rig-v2');
  const hasV2Character = (manifest.characters ?? []).some(
    (c) => usedIds.has(c.id) && c.rigVersion === 'synfig-rig-v2',
  );
  return hasV2Placement || hasV2Character ? 'synfig-rig-v2' : 'synfig-rig-v1';
}

function collectSceneAssetPackHashes(
  manifest: EpisodeManifest,
  scene: SceneSpec,
  override?: string,
): {
  sceneAssetPackHash: string | null;
  characterAssetPackHashes: Record<string, string>;
} {
  const sceneAssetPackHash =
    (override && override.trim()) ||
    scene.assetPackHash ||
    scene.environmentSpec?.packHash ||
    manifest.assetPackHash ||
    null;
  const usedIds = new Set<string>((scene.characters ?? []).map((c) => c.characterId));
  const characterAssetPackHashes: Record<string, string> = {};

  for (const char of (manifest.characters ?? []).slice().sort((a, b) => a.id.localeCompare(b.id))) {
    if (!usedIds.has(char.id)) continue;
    const h = char.rigAssetPack?.hash ?? char.rigAssetPack?.version ?? null;
    if (h) characterAssetPackHashes[char.id] = h;
  }
  for (const p of (scene.characters ?? []).slice().sort((a, b) => a.characterId.localeCompare(b.characterId))) {
    if (p.assetPackHash) {
      characterAssetPackHashes[`placement:${p.characterId}`] = p.assetPackHash;
    }
  }
  if (scene.environmentSpec?.packHash) {
    characterAssetPackHashes['environment:pack'] = scene.environmentSpec.packHash;
  }
  return { sceneAssetPackHash, characterAssetPackHashes };
}

/**
 * Computes a stable hash of the episode manifest content (excluding timestamps and transient signed URLs),
 * including rig compiler version and asset pack hash so renderer upgrades invalidate stale caches.
 */
export function computeManifestHash(
  manifest: EpisodeManifest,
  options: RenderHashOptions = {},
): string {
  const compilerVersion =
    (options.compilerVersionOverride && options.compilerVersionOverride.trim()) ||
    manifest.rigCompilerVersion ||
    ((manifest.scenes ?? []).some((s) => resolveSceneRigCompilerVersion(manifest, s) === 'synfig-rig-v2')
      ? 'synfig-rig-v2'
      : 'synfig-rig-v1');
  const assetPackHash =
    (options.assetPackHashOverride && options.assetPackHashOverride.trim()) ||
    manifest.assetPackHash ||
    null;

  return sha256Short({
    id: manifest.id,
    width: manifest.width ?? 1280,
    height: manifest.height ?? 720,
    fps: manifest.fps ?? 24,
    language: manifest.language ?? 'en-US',
    rigCompilerEngineVersion: RIG_COMPILER_ENGINE_VERSION,
    rigCompilerVersion: compilerVersion,
    assetPackHash,
    characters: manifest.characters ?? [],
    scenes: (manifest.scenes ?? []).map(stripVolatileSceneFields),
  });
}

/**
 * Computes a stable hash of a single scene's render inputs (including characters used by it,
 * resolution, fps, rig compiler version, and asset pack hashes) so editing one scene or
 * upgrading the renderer/assets invalidates only affected cached scenes.
 */
export function computeSceneContentHash(
  manifest: EpisodeManifest,
  scene: SceneSpec,
  options: RenderHashOptions = {},
): string {
  const usedIds = new Set<string>([
    ...(scene.characters ?? []).map((c) => c.characterId),
    ...(scene.dialogue ?? []).map((d) => d.speakerId),
  ]);
  const relevantChars = (manifest.characters ?? [])
    .filter((c) => usedIds.has(c.id))
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id));
  const rigCompilerVersion = resolveSceneRigCompilerVersion(
    manifest,
    scene,
    options.compilerVersionOverride,
  );
  const { sceneAssetPackHash, characterAssetPackHashes } = collectSceneAssetPackHashes(
    manifest,
    scene,
    options.assetPackHashOverride,
  );

  return sha256Short({
    width: manifest.width ?? 1280,
    height: manifest.height ?? 720,
    fps: manifest.fps ?? 24,
    rigCompilerEngineVersion: RIG_COMPILER_ENGINE_VERSION,
    rigCompilerVersion,
    assetPackHash: sceneAssetPackHash,
    characterAssetPackHashes,
    scene: stripVolatileSceneFields(scene),
    characters: relevantChars,
  });
}

/**
 * Deterministic cache key combining episode ID, manifest hash, and scene content hash.
 * For actual per-scene file/Cloudinary reuse we also expose buildSceneStorageKey()
 * which uses episodeId + sceneId + sceneHash so an unrelated scene edit does not
 * force re-rendering unchanged scenes, while different episodes can never collide.
 */
export function buildSceneCacheKey(episodeId: string, manifestHash: string, sceneHash: string): string {
  return `${sanitizeIdSegment(episodeId, 'ep')}:${manifestHash}:${sceneHash}`;
}

export function buildSceneStoragePublicId(episodeId: string, sceneId: string, sceneHash: string): string {
  const ep = sanitizeIdSegment(episodeId, 'ep');
  const sc = sanitizeIdSegment(sceneId, 'scene');
  return `frameforge/productions/${ep}/scenes/${sc}-${sceneHash}`;
}

export function buildSceneCacheFilePath(
  sceneCacheDir: string,
  episodeId: string,
  sceneId: string,
  sceneHash: string,
): string {
  const ep = sanitizeIdSegment(episodeId, 'ep');
  const sc = sanitizeIdSegment(sceneId, 'scene');
  return path.join(sceneCacheDir, ep, `${sc}-${sceneHash}.mp4`);
}

function createAssemblyEntry(id: AssemblyStepId, label: string): AssemblyStepProgressEntry {
  return {
    id,
    label,
    status: 'waiting',
    startedAt: null,
    endedAt: null,
    error: null,
    filePath: null,
    cloudinaryUrl: null,
    previewUrl: null,
  };
}

export function loadProgressRecord(progressPath: string): EpisodeProgressRecord | null {
  try {
    if (!fs.existsSync(progressPath)) return null;
    const raw = fs.readFileSync(progressPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<EpisodeProgressRecord>;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.scenes) || !parsed.assembly) {
      return null;
    }
    return parsed as EpisodeProgressRecord;
  } catch {
    return null;
  }
}

export function writeProgressAtomic(progressPath: string, record: EpisodeProgressRecord): boolean {
  try {
    fs.mkdirSync(path.dirname(progressPath), { recursive: true });
    const tmpPath = `${progressPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2), 'utf-8');
    fs.renameSync(tmpPath, progressPath);
    return true;
  } catch (err) {
    console.warn(
      '[progress] Failed to write progress.json (continuing safely):',
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}

export async function reportProgressRemoteSafe(
  progressUrl: string | null | undefined,
  record: EpisodeProgressRecord,
  fetchImpl: typeof fetch = fetch,
  bearerToken?: string | null,
): Promise<void> {
  if (!progressUrl) return;
  try {
    const parsed = new URL(progressUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
    // Never transmit bearer/access tokens inside URL query parameters.
    const token = (bearerToken ?? process.env.PIPELINE_ACCESS_TOKEN ?? '').trim();
    parsed.searchParams.delete('token');
    parsed.searchParams.delete('access_token');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    await fetchImpl(parsed.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify(record),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Fail safe: remote progress reporting must never interrupt rendering.
  }
}

export function isValidLocalVideoFile(filePath: string | null | undefined): boolean {
  if (!filePath) return false;
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/**
 * Initializes or loads a progress record for the given episode manifest.
 * Preserves previously completed scenes whose episodeId + sceneId + sceneHash still match.
 * Different episodes never reuse each other's scene entries.
 */
export function initOrLoadEpisodeProgress(params: {
  manifest: EpisodeManifest;
  progressPath: string;
  sceneCacheDir?: string;
  now?: string;
}): EpisodeProgressRecord {
  const now = params.now ?? new Date().toISOString();
  const episodeId = params.manifest.id;
  const manifestHash = computeManifestHash(params.manifest);
  const existing = loadProgressRecord(params.progressPath);
  const sameEpisode = existing?.episodeId === episodeId;
  const sameManifest = sameEpisode && existing?.manifestHash === manifestHash;

  const existingBySceneId = new Map<string, SceneProgressEntry>();
  if (sameEpisode && Array.isArray(existing?.scenes)) {
    for (const s of existing.scenes) {
      existingBySceneId.set(s.sceneId, s);
    }
  }

  const scenes: SceneProgressEntry[] = params.manifest.scenes.map((scene) => {
    const sceneHash = computeSceneContentHash(params.manifest, scene);
    const cacheKey = buildSceneCacheKey(episodeId, manifestHash, sceneHash);
    const prev = existingBySceneId.get(scene.id);
    const canPreserve =
      prev &&
      prev.episodeId === episodeId &&
      prev.sceneId === scene.id &&
      prev.sceneHash === sceneHash &&
      prev.status === 'done';

    if (canPreserve) {
      return {
        ...prev,
        manifestHash,
        cacheKey,
      };
    }

    return {
      episodeId,
      manifestHash,
      sceneId: scene.id,
      sceneHash,
      cacheKey,
      status: 'waiting',
      reused: false,
      startedAt: null,
      endedAt: null,
      error: null,
      filePath: null,
      cloudinaryUrl: null,
      cloudinaryPublicId: null,
    };
  });

  // Preserve done assembly state only when manifest is completely unchanged and all scenes are done.
  const allScenesDone = scenes.length > 0 && scenes.every((s) => s.status === 'done');
  const prevAudio = sameManifest && allScenesDone ? existing?.assembly?.audio : undefined;
  const prevJoin = sameManifest && allScenesDone ? existing?.assembly?.join : undefined;
  const prevFinal = sameManifest && allScenesDone ? existing?.assembly?.final_video : undefined;

  const record: EpisodeProgressRecord = {
    schemaVersion: 1,
    episodeId,
    manifestHash,
    status: 'running',
    updatedAt: now,
    startedAt: sameEpisode && existing?.startedAt ? existing.startedAt : now,
    endedAt: null,
    error: null,
    scenes,
    assembly: {
      audio: prevAudio?.status === 'done' ? prevAudio : createAssemblyEntry('audio', 'Audio'),
      join: prevJoin?.status === 'done' ? prevJoin : createAssemblyEntry('join', 'Join'),
      final_video:
        prevFinal?.status === 'done' ? prevFinal : createAssemblyEntry('final_video', 'Final Video'),
    },
  };

  writeProgressAtomic(params.progressPath, record);
  return record;
}

export class EpisodeProgressTracker {
  public readonly record: EpisodeProgressRecord;
  public readonly progressPath: string;
  private readonly progressUrl: string | null;
  private readonly bearerToken: string | null;

  constructor(
    record: EpisodeProgressRecord,
    progressPath: string,
    progressUrl?: string | null,
    bearerToken?: string | null,
  ) {
    this.record = record;
    this.progressPath = progressPath;
    this.progressUrl = progressUrl ?? null;
    this.bearerToken = bearerToken ?? null;
  }

  private async persist(): Promise<void> {
    this.record.updatedAt = new Date().toISOString();
    writeProgressAtomic(this.progressPath, this.record);
    await reportProgressRemoteSafe(this.progressUrl, this.record, fetch, this.bearerToken);
  }

  public getScene(sceneId: string): SceneProgressEntry | undefined {
    return this.record.scenes.find((s) => s.sceneId === sceneId);
  }

  public async markSceneRendering(sceneId: string): Promise<void> {
    const entry = this.getScene(sceneId);
    if (!entry) return;
    entry.status = 'rendering';
    entry.reused = false;
    entry.startedAt = new Date().toISOString();
    entry.endedAt = null;
    entry.error = null;
    this.record.status = 'running';
    await this.persist();
  }

  public async markSceneReused(
    sceneId: string,
    info: { filePath: string; cloudinaryUrl?: string | null; cloudinaryPublicId?: string | null },
  ): Promise<void> {
    const entry = this.getScene(sceneId);
    if (!entry) return;
    const now = new Date().toISOString();
    entry.status = 'done';
    entry.reused = true;
    entry.startedAt = entry.startedAt ?? now;
    entry.endedAt = now;
    entry.error = null;
    entry.filePath = info.filePath;
    if (info.cloudinaryUrl !== undefined) entry.cloudinaryUrl = info.cloudinaryUrl;
    if (info.cloudinaryPublicId !== undefined) entry.cloudinaryPublicId = info.cloudinaryPublicId;
    await this.persist();
  }

  public async markSceneDone(
    sceneId: string,
    info: { filePath: string; cloudinaryUrl?: string | null; cloudinaryPublicId?: string | null },
  ): Promise<void> {
    const entry = this.getScene(sceneId);
    if (!entry) return;
    entry.status = 'done';
    entry.reused = false;
    entry.endedAt = new Date().toISOString();
    entry.error = null;
    entry.filePath = info.filePath;
    if (info.cloudinaryUrl !== undefined) entry.cloudinaryUrl = info.cloudinaryUrl;
    if (info.cloudinaryPublicId !== undefined) entry.cloudinaryPublicId = info.cloudinaryPublicId;
    await this.persist();
  }

  public async markSceneFailed(sceneId: string, errorMessage: string): Promise<void> {
    const entry = this.getScene(sceneId);
    if (entry) {
      entry.status = 'failed';
      entry.endedAt = new Date().toISOString();
      entry.error = errorMessage.slice(0, 600);
    }
    this.record.status = 'failed';
    this.record.endedAt = new Date().toISOString();
    this.record.error = errorMessage.slice(0, 600);
    await this.persist();
  }

  public async markAssemblyWorking(stepId: AssemblyStepId): Promise<void> {
    const step = this.record.assembly[stepId];
    step.status = 'working';
    step.startedAt = new Date().toISOString();
    step.endedAt = null;
    step.error = null;
    this.record.status = 'running';
    await this.persist();
  }

  public async markAssemblyDone(
    stepId: AssemblyStepId,
    info: { filePath?: string | null; cloudinaryUrl?: string | null; previewUrl?: string | null } = {},
  ): Promise<void> {
    const step = this.record.assembly[stepId];
    step.status = 'done';
    step.endedAt = new Date().toISOString();
    step.error = null;
    if (info.filePath !== undefined) step.filePath = info.filePath;
    if (info.cloudinaryUrl !== undefined) step.cloudinaryUrl = info.cloudinaryUrl;
    if (info.previewUrl !== undefined) step.previewUrl = info.previewUrl;
    await this.persist();
  }

  public async markAssemblyFailed(stepId: AssemblyStepId, errorMessage: string): Promise<void> {
    const step = this.record.assembly[stepId];
    step.status = 'failed';
    step.endedAt = new Date().toISOString();
    step.error = errorMessage.slice(0, 600);
    this.record.status = 'failed';
    this.record.endedAt = new Date().toISOString();
    this.record.error = errorMessage.slice(0, 600);
    await this.persist();
  }

  public async markCompleted(info: {
    filePath: string;
    cloudinaryUrl?: string | null;
    previewUrl?: string | null;
  }): Promise<void> {
    const now = new Date().toISOString();
    this.record.status = 'completed';
    this.record.endedAt = now;
    this.record.error = null;
    this.record.assembly.final_video.status = 'done';
    this.record.assembly.final_video.endedAt = this.record.assembly.final_video.endedAt ?? now;
    this.record.assembly.final_video.filePath = info.filePath;
    if (info.cloudinaryUrl !== undefined) {
      this.record.assembly.final_video.cloudinaryUrl = info.cloudinaryUrl;
    }
    if (info.previewUrl !== undefined) {
      this.record.assembly.final_video.previewUrl = info.previewUrl;
    }
    await this.persist();
  }

  public async markFailed(errorMessage: string): Promise<void> {
    this.record.status = 'failed';
    this.record.endedAt = new Date().toISOString();
    this.record.error = errorMessage.slice(0, 600);
    await this.persist();
  }
}

export interface SceneFrameMotionReport {
  status: 'ok' | 'suspect_stalled' | 'frozen' | 'broken';
  totalFrames: number;
  sampledIndices: number[];
  sampledCount: number;
  uniqueSampledHashes: number;
  maxConsecutiveDuplicateRun: number;
  allIdentical: boolean;
  reason: string | null;
}

/**
 * Multi-frame static detection using evenly spaced representative frame hashes
 * (up to 7 samples across the timeline instead of only first/last).
 * - Rejects empty/broken renders (`totalFrames === 0`) and completely frozen scenes
 *   where every sampled frame is byte-for-byte identical (unless `allowStaticScene`).
 * - Warns (`suspect_stalled`) on long repeated runs inside an animated scene without
 *   falsely rejecting legitimate scenes that contain intentional still holds.
 */
export function analyzeSceneFrameHashes(
  frameHashes: string[],
  options: { maxSamples?: number; allowStaticScene?: boolean; stallRunWarningThreshold?: number } = {},
): SceneFrameMotionReport {
  const totalFrames = frameHashes.length;
  if (totalFrames === 0) {
    return {
      status: 'broken',
      totalFrames: 0,
      sampledIndices: [],
      sampledCount: 0,
      uniqueSampledHashes: 0,
      maxConsecutiveDuplicateRun: 0,
      allIdentical: false,
      reason: 'No rendered frames found.',
    };
  }

  const maxSamples = Math.max(2, Math.min(15, options.maxSamples ?? 7));
  const indices: number[] = [];
  if (totalFrames <= maxSamples) {
    for (let i = 0; i < totalFrames; i += 1) indices.push(i);
  } else {
    const seen = new Set<number>();
    for (let s = 0; s < maxSamples; s += 1) {
      const idx = Math.round((s / (maxSamples - 1)) * (totalFrames - 1));
      if (!seen.has(idx)) {
        seen.add(idx);
        indices.push(idx);
      }
    }
  }

  const sampledHashes = indices.map((i) => frameHashes[i]);
  const uniqueSampledHashes = new Set(sampledHashes).size;
  let maxRun = 1;
  let curRun = 1;
  for (let i = 1; i < sampledHashes.length; i += 1) {
    if (sampledHashes[i] === sampledHashes[i - 1]) {
      curRun += 1;
      if (curRun > maxRun) maxRun = curRun;
    } else {
      curRun = 1;
    }
  }

  const allIdentical = totalFrames >= 2 && uniqueSampledHashes === 1;
  if (allIdentical && !options.allowStaticScene) {
    return {
      status: 'frozen',
      totalFrames,
      sampledIndices: indices,
      sampledCount: sampledHashes.length,
      uniqueSampledHashes,
      maxConsecutiveDuplicateRun: maxRun,
      allIdentical: true,
      reason: `Completely frozen scene: all ${sampledHashes.length}/${sampledHashes.length} sampled frames share identical hash.`,
    };
  }

  const stallThreshold = Math.max(3, options.stallRunWarningThreshold ?? Math.min(5, Math.max(4, sampledHashes.length - 1)));
  if (!allIdentical && maxRun >= stallThreshold) {
    return {
      status: 'suspect_stalled',
      totalFrames,
      sampledIndices: indices,
      sampledCount: sampledHashes.length,
      uniqueSampledHashes,
      maxConsecutiveDuplicateRun: maxRun,
      allIdentical: false,
      reason: `Scene contains a run of ${maxRun}/${sampledHashes.length} identical consecutive sampled frames (possible stall or intentional hold).`,
    };
  }

  return {
    status: 'ok',
    totalFrames,
    sampledIndices: indices,
    sampledCount: sampledHashes.length,
    uniqueSampledHashes,
    maxConsecutiveDuplicateRun: maxRun,
    allIdentical,
    reason: null,
  };
}

