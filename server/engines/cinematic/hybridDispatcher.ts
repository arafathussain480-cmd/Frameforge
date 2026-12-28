import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SceneImageAssetSummary } from '../../orchestration/types.ts';
import type { FullMediaProbe } from '../../worker/artifactProcessor.ts';
import {
  buildShotMovementPlan,
  renderCinematicShotClip,
  type MovementIntensity,
  type ShotMovementPlan,
} from './movementEngine.ts';
import {
  createCinematicProviders,
  getCinematicProviderPriorityOrder,
  writeBase64VideoFile,
} from './providers.ts';
import type {
  CinematicFailureKind,
  CinematicOutputGenerationMode,
  CinematicProjectManifest,
  CinematicProviderAdapter,
  CinematicProviderId,
  CinematicProviderSettings,
  CinematicShotAttempt,
  CinematicShotPlan,
  HybridCinematicReport,
} from './types.ts';

export interface DispatchedClipSegment {
  shotId: string;
  clipPath: string;
  durationSeconds: number;
  transitionOut: ShotMovementPlan['transitionOut'];
  transitionDurationSeconds: number;
  providerUsed: CinematicProviderId | 'still_image_cinematic';
  generationMode: 'ai_video' | 'still_image_motion';
  reused: boolean;
}

export interface HybridDispatchResult {
  ok: boolean;
  blocked: boolean;
  transient: boolean;
  segments: DispatchedClipSegment[];
  movementPlan: ShotMovementPlan[];
  report: HybridCinematicReport;
  error: string | null;
}

export interface HybridDispatchOptions {
  manifest: CinematicProjectManifest;
  workDir: string;
  width: number;
  height: number;
  fps: number;
  resolution?: '720p' | '1080p';
  settings: CinematicProviderSettings;
  engineMode: 'still_image_cinematic' | 'paid_ai_video';
  movementIntensity?: MovementIntensity;
  movementPlan?: ShotMovementPlan[];
  sceneImages?: SceneImageAssetSummary[];
  /** Optional provider order override for deterministic testing. */
  providerOrder?: CinematicProviderId[];
  /** Optional custom provider adapter list (e.g. mocked HTTP fetch or test stubs). */
  providers?: CinematicProviderAdapter[];
  /** Optional custom fetch implementation passed to default adapters. */
  fetchImpl?: typeof fetch;
  /** Max USD budget for paid AI video calls in this run (null/undefined = check env or unlimited). */
  maxCostPerRunUsd?: number | null;
  /** Download helper for Cloudinary/remote FLUX keyframe images. */
  downloadImage: (input: {
    secureUrl: string;
    publicId: string;
    expectedSha256?: string | null;
  }) => Promise<{ ok: boolean; data: Buffer | null; contentType: string | null; error: string | null }>;
  /** FFprobe validator verifying downloaded or rendered clips are real playable MP4s. */
  probeMedia: (filePath: string) => Promise<FullMediaProbe>;
  /** Optional callback persisted after every shot or externalJobId assignment for crash-safe resume. */
  onProgress?: (info: {
    shotIndex: number;
    totalShots: number;
    shot: CinematicShotPlan;
    message: string;
  }) => Promise<void> | void;
  shouldAbort?: () => boolean;
  /** Tunables for deterministic/fast tests. */
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  retryDelayMs?: number;
  maxTransientRetries?: number;
  /** Disable FFmpeg still fallback only when explicitly testing AI failure propagation. */
  allowStillImageFallback?: boolean;
}

function sha256File(filePath: string): string | null {
  try {
    const buf = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch {
    return null;
  }
}

function resolveMaxCostCap(explicit?: number | null): number | null {
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit >= 0) {
    return explicit;
  }
  const envVal = (process.env.CINEMATIC_MAX_COST_USD_PER_RUN ?? '').trim();
  if (!envVal) return null;
  const parsed = Number(envVal);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function isImmediateTripFailure(kind: CinematicFailureKind | null): boolean {
  return (
    kind === 'auth_failed' ||
    kind === 'missing_credentials' ||
    kind === 'disabled_by_config' ||
    kind === 'paid_approval_required' ||
    kind === 'deprecated_unsupported' ||
    kind === 'budget_exceeded'
  );
}

async function resolveShotKeyframe(
  shot: CinematicShotPlan,
  manifest: CinematicProjectManifest,
  sceneImages: SceneImageAssetSummary[],
  workDir: string,
  downloadImage: HybridDispatchOptions['downloadImage'],
): Promise<{
  imageUrl: string | null;
  localPath: string | null;
  bytes: Buffer | null;
  mimeType: string | null;
  conditioned: boolean;
  error: string | null;
}> {
  const fromShot = shot.generatedImage;
  const fromSummary = sceneImages.find((img) => img.shotId === shot.id);
  const secureUrl = fromShot?.secureUrl ?? fromSummary?.secureUrl ?? null;
  const publicId = fromShot?.cloudinaryPublicId ?? fromSummary?.publicId ?? null;
  const expectedSha256 = fromShot?.checksumSha256 ?? fromSummary?.checksumSha256 ?? null;

  // Check if local still image already cached on disk in workDir
  for (const ext of ['png', 'jpg', 'webp']) {
    const cachedPath = path.join(workDir, `${shot.id}.${ext}`);
    if (fs.existsSync(cachedPath) && fs.statSync(cachedPath).size > 256) {
      const bytes = fs.readFileSync(cachedPath);
      const mimeType = ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
      return {
        imageUrl: secureUrl,
        localPath: cachedPath,
        bytes,
        mimeType,
        conditioned: true,
        error: null,
      };
    }
  }

  if (!secureUrl && !publicId) {
    return {
      imageUrl: null,
      localPath: null,
      bytes: null,
      mimeType: null,
      conditioned: false,
      error: `Missing photorealistic keyframe image for ${shot.id}.`,
    };
  }

  const dl = await downloadImage({
    secureUrl: secureUrl ?? '',
    publicId: publicId ?? `${manifest.id}/${shot.id}`,
    expectedSha256,
  });
  if (!dl.ok || !dl.data) {
    return {
      imageUrl: secureUrl,
      localPath: null,
      bytes: null,
      mimeType: null,
      conditioned: false,
      error: dl.error ?? `Failed to download FLUX image for ${shot.id}.`,
    };
  }

  const ext = dl.contentType === 'image/jpeg' ? 'jpg' : dl.contentType === 'image/webp' ? 'webp' : 'png';
  const localPath = path.join(workDir, `${shot.id}.${ext}`);
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  fs.writeFileSync(localPath, dl.data);

  return {
    imageUrl: secureUrl,
    localPath,
    bytes: dl.data,
    mimeType: dl.contentType ?? 'image/png',
    conditioned: true,
    error: null,
  };
}

async function pollAndDownloadFromAdapter(params: {
  adapter: CinematicProviderAdapter;
  externalJobId: string;
  destPath: string;
  settings: CinematicProviderSettings;
  probeMedia: (filePath: string) => Promise<FullMediaProbe>;
  pollIntervalMs: number;
  maxPollAttempts: number;
  shouldAbort?: () => boolean;
}): Promise<{
  ok: boolean;
  filePath: string | null;
  checksumSha256: string | null;
  actualCostUsd: number | null;
  costKnown: boolean;
  failureKind: CinematicFailureKind | null;
  httpStatus: number | null;
  error: string | null;
}> {
  if (!params.adapter.pollShot || !params.adapter.downloadShot) {
    return {
      ok: false,
      filePath: null,
      checksumSha256: null,
      actualCostUsd: null,
      costKnown: false,
      failureKind: 'deprecated_unsupported',
      httpStatus: null,
      error: `${params.adapter.providerId} does not support async polling.`,
    };
  }

  for (let attempt = 0; attempt < params.maxPollAttempts; attempt += 1) {
    if (params.shouldAbort?.()) {
      return {
        ok: false,
        filePath: null,
        checksumSha256: null,
        actualCostUsd: null,
        costKnown: false,
        failureKind: 'timeout_network',
        httpStatus: null,
        error: 'Aborted while polling external video job.',
      };
    }

    if (attempt > 0 && params.pollIntervalMs > 0) {
      await new Promise((r) => setTimeout(r, params.pollIntervalMs));
    }

    const poll = await params.adapter.pollShot(params.externalJobId, params.settings);
    if (!poll.ok) {
      return {
        ok: false,
        filePath: null,
        checksumSha256: null,
        actualCostUsd: poll.actualCostUsd,
        costKnown: poll.costKnown,
        failureKind: poll.failureKind ?? 'provider_error',
        httpStatus: poll.httpStatus,
        error: poll.error ?? `${params.adapter.providerId} poll failed.`,
      };
    }

    if (poll.status === 'completed') {
      const dl = poll.outputVideoBase64
        ? writeBase64VideoFile(poll.outputVideoBase64, params.destPath)
        : poll.outputVideoUrl
          ? await params.adapter.downloadShot(poll.outputVideoUrl, params.destPath, params.settings)
          : {
              ok: false,
              filePath: null,
              sizeBytes: 0,
              checksumSha256: null,
              failureKind: 'invalid_output' as CinematicFailureKind,
              httpStatus: poll.httpStatus,
              error: `${params.adapter.providerId} returned completed status with empty output.`,
            };

      if (!dl.ok || !dl.filePath) {
        return {
          ok: false,
          filePath: null,
          checksumSha256: null,
          actualCostUsd: poll.actualCostUsd,
          costKnown: poll.costKnown,
          failureKind: dl.failureKind ?? 'invalid_output',
          httpStatus: dl.httpStatus,
          error: dl.error ?? 'Failed to download generated clip.',
        };
      }

      const probe = await params.probeMedia(dl.filePath);
      if (!probe.valid || !probe.videoCodec) {
        try {
          fs.unlinkSync(dl.filePath);
        } catch {
          // ignore cleanup failure
        }
        return {
          ok: false,
          filePath: null,
          checksumSha256: null,
          actualCostUsd: poll.actualCostUsd,
          costKnown: poll.costKnown,
          failureKind: 'invalid_video_file',
          httpStatus: dl.httpStatus,
          error: probe.error ?? `Downloaded file from ${params.adapter.providerId} failed FFprobe MP4 verification.`,
        };
      }

      return {
        ok: true,
        filePath: dl.filePath,
        checksumSha256: dl.checksumSha256 ?? sha256File(dl.filePath),
        actualCostUsd: poll.actualCostUsd,
        costKnown: poll.costKnown,
        failureKind: null,
        httpStatus: dl.httpStatus,
        error: null,
      };
    }
  }

  return {
    ok: false,
    filePath: null,
    checksumSha256: null,
    actualCostUsd: null,
    costKnown: false,
    failureKind: 'timeout_network',
    httpStatus: null,
    error: `${params.adapter.providerId} job ${params.externalJobId} timed out waiting for completion.`,
  };
}

export async function runHybridCinematicDispatch(options: HybridDispatchOptions): Promise<HybridDispatchResult> {
  const { manifest, workDir, settings } = options;
  fs.mkdirSync(workDir, { recursive: true });

  const movementPlan =
    options.movementPlan?.length === manifest.shots.length
      ? options.movementPlan
      : buildShotMovementPlan(manifest.shots, { intensity: options.movementIntensity ?? 'balanced' });

  const adapters = options.providers ?? createCinematicProviders(options.fetchImpl ?? fetch);
  const adapterMap = new Map<CinematicProviderId, CinematicProviderAdapter>(
    adapters.map((a) => [a.providerId, a]),
  );

  const priorityOrder =
    options.providerOrder && options.providerOrder.length > 0
      ? options.providerOrder
      : manifest.providerFallbackOrder && manifest.providerFallbackOrder.length > 0
        ? manifest.providerFallbackOrder
        : getCinematicProviderPriorityOrder(manifest.providerId);

  const pollIntervalMs = options.pollIntervalMs ?? 3000;
  const maxPollAttempts = options.maxPollAttempts ?? 60;
  const retryDelayMs = options.retryDelayMs ?? 1200;
  const maxTransientRetries = Math.min(2, Math.max(0, options.maxTransientRetries ?? 2));
  const maxCostPerRunUsd = resolveMaxCostCap(options.maxCostPerRunUsd ?? manifest.maxCostPerRunUsd ?? null);
  const allowStillFallback = options.allowStillImageFallback !== false;

  const circuitBreaker = new Map<string, { failureKind: CinematicFailureKind; reason: string }>();
  const providerUsageCounts: Record<string, number> = {};
  const fallbackReasons = new Set<string>();
  const warnings: string[] = [];

  let reusedShots = 0;
  let aiVideoShots = 0;
  let stillMotionFallbackShots = 0;
  let failedShots = 0;
  let accumulatedKnownCostUsd = 0;
  let unknownCostShotCount = 0;
  let anyCostKnown = true;
  let budgetExceeded = false;

  const segments: DispatchedClipSegment[] = [];

  for (let i = 0; i < manifest.shots.length; i += 1) {
    if (options.shouldAbort?.()) {
      return buildFailureReturn('Production paused/cancelled during cinematic video dispatch.');
    }

    const shot = manifest.shots[i];
    const plan = movementPlan[i];
    if (!Array.isArray(shot.attemptHistory)) {
      shot.attemptHistory = [];
    }

    const clipPath = path.join(workDir, `${shot.id}.mp4`);

    // 1. Resume check: reuse already verified shot clip MP4 without calling any API or re-billing.
    if (shot.outputClipPath && fs.existsSync(shot.outputClipPath)) {
      const existingProbe = await options.probeMedia(shot.outputClipPath);
      if (existingProbe.valid && existingProbe.videoCodec) {
        reusedShots += 1;
        const usedProvider = shot.providerUsed ?? (options.engineMode === 'still_image_cinematic' ? 'still_image_cinematic' : manifest.providerId);
        const genMode = shot.generationMode ?? (usedProvider === 'still_image_cinematic' ? 'still_image_motion' : 'ai_video');
        providerUsageCounts[usedProvider] = (providerUsageCounts[usedProvider] ?? 0) + 1;
        if (genMode === 'ai_video') aiVideoShots += 1;
        else stillMotionFallbackShots += 1;

        if (shot.costKnown && typeof shot.costUsd === 'number') {
          accumulatedKnownCostUsd += shot.costUsd;
        } else if (genMode === 'ai_video') {
          anyCostKnown = false;
          unknownCostShotCount += 1;
        }

        shot.status = 'generated';
        shot.checksumSha256 = shot.checksumSha256 ?? sha256File(shot.outputClipPath);
        segments.push({
          shotId: shot.id,
          clipPath: shot.outputClipPath,
          durationSeconds: plan.durationSeconds,
          transitionOut: plan.transitionOut,
          transitionDurationSeconds: plan.transitionDurationSeconds,
          providerUsed: usedProvider,
          generationMode: genMode,
          reused: true,
        });
        await options.onProgress?.({
          shotIndex: i,
          totalShots: manifest.shots.length,
          shot,
          message: `Reused verified clip for ${shot.id} (${usedProvider})`,
        });
        continue;
      }
    }

    // Resolve photorealistic keyframe image for I2V conditioning &/or still-motion fallback.
    const keyframe = await resolveShotKeyframe(
      shot,
      manifest,
      options.sceneImages ?? [],
      workDir,
      options.downloadImage,
    );
    const nextShot = manifest.shots[i + 1];
    const nextSummary = nextShot
      ? (options.sceneImages ?? []).find((img) => img.shotId === nextShot.id)
      : undefined;
    const endKeyframeUrl = nextShot?.generatedImage?.secureUrl ?? nextSummary?.secureUrl ?? null;

    let clipProduced = false;
    let lastProviderError: string | null = null;

    // 2. Resume check for pending remote async job ID before attempting new submissions.
    if (options.engineMode === 'paid_ai_video' && shot.externalJobId && shot.externalJobProviderId) {
      const pendingAdapter = adapterMap.get(shot.externalJobProviderId);
      if (pendingAdapter && pendingAdapter.pollShot && pendingAdapter.downloadShot) {
        const cap = pendingAdapter.getCapability(settings);
        if (cap.availability === 'ready_paid_approved') {
          const startedAt = new Date().toISOString();
          const t0 = Date.now();
          const resumed = await pollAndDownloadFromAdapter({
            adapter: pendingAdapter,
            externalJobId: shot.externalJobId,
            destPath: clipPath,
            settings,
            probeMedia: options.probeMedia,
            pollIntervalMs,
            maxPollAttempts,
            shouldAbort: options.shouldAbort,
          });
          const endedAt = new Date().toISOString();
          if (resumed.ok && resumed.filePath) {
            const estCost =
              resumed.actualCostUsd !== null
                ? resumed.actualCostUsd
                : cap.estimatedCostPerSecondUsd !== null
                  ? Number((cap.estimatedCostPerSecondUsd * Math.max(1, shot.durationSeconds)).toFixed(4))
                  : null;
            const costKnown = resumed.costKnown || cap.estimatedCostPerSecondUsd !== null;
            shot.attemptHistory.push({
              providerId: pendingAdapter.providerId,
              modelName: cap.modelName,
              status: 'succeeded',
              failureKind: null,
              httpStatus: resumed.httpStatus,
              externalJobId: shot.externalJobId,
              reason: 'Resumed existing external job without duplicate submission',
              startedAt,
              endedAt,
              durationMs: Date.now() - t0,
              costUsd: estCost,
              costKnown,
            });
            shot.outputClipPath = resumed.filePath;
            shot.status = 'generated';
            shot.providerUsed = pendingAdapter.providerId;
            shot.generationMode = 'ai_video';
            shot.checksumSha256 = resumed.checksumSha256;
            shot.referenceImageConditioned = keyframe.conditioned;
            shot.costUsd = estCost;
            shot.costKnown = costKnown;
            shot.errorMessage = null;
            shot.externalJobId = null;
            shot.externalJobProviderId = null;

            aiVideoShots += 1;
            providerUsageCounts[pendingAdapter.providerId] = (providerUsageCounts[pendingAdapter.providerId] ?? 0) + 1;
            if (costKnown && estCost !== null) accumulatedKnownCostUsd += estCost;
            else {
              anyCostKnown = false;
              unknownCostShotCount += 1;
            }
            segments.push({
              shotId: shot.id,
              clipPath: resumed.filePath,
              durationSeconds: plan.durationSeconds,
              transitionOut: plan.transitionOut,
              transitionDurationSeconds: plan.transitionDurationSeconds,
              providerUsed: pendingAdapter.providerId,
              generationMode: 'ai_video',
              reused: false,
            });
            clipProduced = true;
            await options.onProgress?.({
              shotIndex: i,
              totalShots: manifest.shots.length,
              shot,
              message: `Resumed & downloaded ${shot.id} from ${pendingAdapter.providerId}`,
            });
          } else {
            shot.attemptHistory.push({
              providerId: pendingAdapter.providerId,
              modelName: cap.modelName,
              status: 'failed',
              failureKind: resumed.failureKind,
              httpStatus: resumed.httpStatus,
              externalJobId: shot.externalJobId,
              reason: resumed.error,
              startedAt,
              endedAt,
              durationMs: Date.now() - t0,
              costUsd: resumed.actualCostUsd,
              costKnown: resumed.costKnown,
            });
            lastProviderError = resumed.error;
            if (resumed.failureKind) fallbackReasons.add(`${pendingAdapter.providerId}: ${resumed.error}`);
            shot.externalJobId = null;
            shot.externalJobProviderId = null;
          }
        }
      }
    }

    // 3. Try paid AI video providers in priority order (when engineMode === 'paid_ai_video').
    if (!clipProduced && options.engineMode === 'paid_ai_video') {
      for (const providerId of priorityOrder) {
        if (options.shouldAbort?.()) {
          return buildFailureReturn('Production paused/cancelled during AI provider dispatch.');
        }
        const adapter = adapterMap.get(providerId);
        if (!adapter) continue;
        const cap = adapter.getCapability(settings);
        const startedAt = new Date().toISOString();

        const tripped = circuitBreaker.get(providerId);
        if (tripped) {
          shot.attemptHistory.push({
            providerId,
            modelName: cap.modelName,
            status: 'skipped',
            failureKind: tripped.failureKind,
            httpStatus: null,
            externalJobId: null,
            reason: `Circuit breaker active: ${tripped.reason}`,
            startedAt,
            endedAt: startedAt,
            durationMs: 0,
            costUsd: null,
            costKnown: false,
          });
          continue;
        }

        if (cap.availability === 'disabled_by_config') {
          const reason = `${cap.displayName} disabled by configuration.`;
          circuitBreaker.set(providerId, { failureKind: 'disabled_by_config', reason });
          fallbackReasons.add(reason);
          shot.attemptHistory.push({
            providerId, modelName: cap.modelName, status: 'skipped', failureKind: 'disabled_by_config',
            httpStatus: null, externalJobId: null, reason, startedAt, endedAt: startedAt, durationMs: 0,
            costUsd: null, costKnown: false,
          });
          lastProviderError = reason;
          continue;
        }
        if (cap.availability === 'not_configured') {
          const reason = `${cap.displayName} credentials missing (${cap.missingEnvVars.join(', ')}).`;
          circuitBreaker.set(providerId, { failureKind: 'missing_credentials', reason });
          fallbackReasons.add(reason);
          shot.attemptHistory.push({
            providerId, modelName: cap.modelName, status: 'blocked', failureKind: 'missing_credentials',
            httpStatus: null, externalJobId: null, reason, startedAt, endedAt: startedAt, durationMs: 0,
            costUsd: null, costKnown: false,
          });
          lastProviderError = reason;
          continue;
        }
        if (cap.availability === 'paid_only_blocked') {
          const reason = `${cap.displayName} blocked (paidApiCallsEnabled=false).`;
          circuitBreaker.set(providerId, { failureKind: 'paid_approval_required', reason });
          fallbackReasons.add(reason);
          shot.attemptHistory.push({
            providerId, modelName: cap.modelName, status: 'blocked', failureKind: 'paid_approval_required',
            httpStatus: null, externalJobId: null, reason, startedAt, endedAt: startedAt, durationMs: 0,
            costUsd: null, costKnown: false,
          });
          lastProviderError = reason;
          continue;
        }
        if (cap.availability === 'unsupported' || !adapter.submitShot || !adapter.pollShot || !adapter.downloadShot) {
          const reason = `${cap.displayName} is unavailable or unsupported for automated dispatch.`;
          circuitBreaker.set(providerId, { failureKind: 'deprecated_unsupported', reason });
          fallbackReasons.add(reason);
          shot.attemptHistory.push({
            providerId, modelName: cap.modelName, status: 'skipped', failureKind: 'deprecated_unsupported',
            httpStatus: null, externalJobId: null, reason, startedAt, endedAt: startedAt, durationMs: 0,
            costUsd: null, costKnown: false,
          });
          lastProviderError = reason;
          continue;
        }

        // Per-run budget guardrail before submitting.
        const projectedShotCost =
          cap.estimatedCostPerSecondUsd !== null
            ? Number((cap.estimatedCostPerSecondUsd * Math.max(1, shot.durationSeconds)).toFixed(4))
            : null;
        if (
          maxCostPerRunUsd !== null &&
          projectedShotCost !== null &&
          accumulatedKnownCostUsd + projectedShotCost > maxCostPerRunUsd
        ) {
          const reason = `Run spending cap ($${maxCostPerRunUsd.toFixed(2)}) reached before ${providerId} on ${shot.id}.`;
          budgetExceeded = true;
          fallbackReasons.add(reason);
          shot.attemptHistory.push({
            providerId, modelName: cap.modelName, status: 'blocked', failureKind: 'budget_exceeded',
            httpStatus: null, externalJobId: null, reason, startedAt, endedAt: startedAt, durationMs: 0,
            costUsd: null, costKnown: false,
          });
          lastProviderError = reason;
          continue;
        }

        // Execute submit + poll + download with bounded transient retry.
        for (let tryNum = 0; tryNum <= maxTransientRetries; tryNum += 1) {
          const attemptStart = new Date().toISOString();
          const t0 = Date.now();
          if (tryNum > 0 && retryDelayMs > 0) {
            await new Promise((r) => setTimeout(r, retryDelayMs * tryNum));
          }

          const submit = await adapter.submitShot(
            {
              shot,
              characters: manifest.characters,
              aspectRatio: manifest.aspectRatio,
              resolution: options.resolution ?? '720p',
              keyframeImageUrl: keyframe.imageUrl,
              keyframeBytes: keyframe.bytes,
              keyframeMimeType: keyframe.mimeType,
              endKeyframeImageUrl: endKeyframeUrl,
              lightingBible: manifest.lightingBible,
              idempotencyKey: `run:${manifest.id}:shot:${shot.id}:${providerId}`,
            },
            settings,
          );

          if (!submit.ok || !submit.externalJobId) {
            const failKind = submit.failureKind ?? 'provider_error';
            const reason = submit.error ?? `${providerId} submit failed.`;
            shot.attemptHistory.push({
              providerId,
              modelName: cap.modelName,
              status: 'failed',
              failureKind: failKind,
              httpStatus: submit.httpStatus,
              externalJobId: null,
              reason,
              startedAt: attemptStart,
              endedAt: new Date().toISOString(),
              durationMs: Date.now() - t0,
              costUsd: null,
              costKnown: false,
            });
            lastProviderError = reason;
            fallbackReasons.add(`${providerId}: ${reason}`);

            if (isImmediateTripFailure(failKind) || failKind === 'quota_rate_limit') {
              circuitBreaker.set(providerId, { failureKind: failKind, reason });
              break;
            }
            if (failKind === 'missing_keyframe' || failKind === 'invalid_output') {
              break; // switch to next provider without retrying missing keyframe
            }
            // transient (timeout_network / 5xx): retry up to maxTransientRetries
            continue;
          }

          // Persist externalJobId immediately so crashes don't duplicate-bill on resume.
          shot.externalJobId = submit.externalJobId;
          shot.externalJobProviderId = providerId;
          await options.onProgress?.({
            shotIndex: i,
            totalShots: manifest.shots.length,
            shot,
            message: `Submitted ${shot.id} to ${cap.displayName} (job ${submit.externalJobId})`,
          });

          const completed = await pollAndDownloadFromAdapter({
            adapter,
            externalJobId: submit.externalJobId,
            destPath: clipPath,
            settings,
            probeMedia: options.probeMedia,
            pollIntervalMs,
            maxPollAttempts,
            shouldAbort: options.shouldAbort,
          });

          if (completed.ok && completed.filePath) {
            const shotCostUsd =
              completed.actualCostUsd !== null
                ? completed.actualCostUsd
                : submit.estimatedCostUsd;
            const shotCostKnown = completed.costKnown || submit.costKnown;

            shot.attemptHistory.push({
              providerId,
              modelName: cap.modelName,
              status: 'succeeded',
              failureKind: null,
              httpStatus: completed.httpStatus,
              externalJobId: submit.externalJobId,
              reason: null,
              startedAt: attemptStart,
              endedAt: new Date().toISOString(),
              durationMs: Date.now() - t0,
              costUsd: shotCostUsd,
              costKnown: shotCostKnown,
            });

            shot.outputClipPath = completed.filePath;
            shot.status = 'generated';
            shot.providerUsed = providerId;
            shot.generationMode = 'ai_video';
            shot.checksumSha256 = completed.checksumSha256;
            shot.referenceImageConditioned = keyframe.conditioned;
            shot.costUsd = shotCostUsd;
            shot.costKnown = shotCostKnown;
            shot.fallbackReason =
              providerId === priorityOrder[0]
                ? null
                : `Fell back to ${providerId} after earlier provider failures (${Array.from(fallbackReasons).slice(-1)[0] ?? 'unavailable'})`;
            shot.errorMessage = null;
            shot.externalJobId = null;
            shot.externalJobProviderId = null;

            aiVideoShots += 1;
            providerUsageCounts[providerId] = (providerUsageCounts[providerId] ?? 0) + 1;
            if (shotCostKnown && shotCostUsd !== null) accumulatedKnownCostUsd += shotCostUsd;
            else {
              anyCostKnown = false;
              unknownCostShotCount += 1;
            }

            segments.push({
              shotId: shot.id,
              clipPath: completed.filePath,
              durationSeconds: plan.durationSeconds,
              transitionOut: plan.transitionOut,
              transitionDurationSeconds: plan.transitionDurationSeconds,
              providerUsed: providerId,
              generationMode: 'ai_video',
              reused: false,
            });
            clipProduced = true;
            await options.onProgress?.({
              shotIndex: i,
              totalShots: manifest.shots.length,
              shot,
              message: `Generated AI video clip for ${shot.id} via ${cap.displayName}`,
            });
            break;
          }

          // Poll or validation failed.
          const failKind = completed.failureKind ?? 'provider_error';
          const reason = completed.error ?? `${providerId} failed.`;
          shot.attemptHistory.push({
            providerId,
            modelName: cap.modelName,
            status: 'failed',
            failureKind: failKind,
            httpStatus: completed.httpStatus,
            externalJobId: submit.externalJobId,
            reason,
            startedAt: attemptStart,
            endedAt: new Date().toISOString(),
            durationMs: Date.now() - t0,
            costUsd: completed.actualCostUsd,
            costKnown: completed.costKnown,
          });
          lastProviderError = reason;
          fallbackReasons.add(`${providerId}: ${reason}`);
          shot.externalJobId = null;
          shot.externalJobProviderId = null;

          if (isImmediateTripFailure(failKind) || failKind === 'quota_rate_limit') {
            circuitBreaker.set(providerId, { failureKind: failKind, reason });
            break;
          }
          if (failKind === 'invalid_output' || failKind === 'invalid_video_file') {
            break; // Immediately move to next provider on bad MP4/empty output.
          }
        }

        if (clipProduced) break;
      }
    }

    // 4. Emergency fallback: photorealistic FLUX still image + FFmpeg Ken Burns / parallax motion.
    //    NEVER switches to 2D cartoon, anime, Blender, or 3D animation.
    if (!clipProduced && allowStillFallback) {
      if (keyframe.localPath && fs.existsSync(keyframe.localPath)) {
        const startedAt = new Date().toISOString();
        const t0 = Date.now();
        const rendered = await renderCinematicShotClip({
          imagePath: keyframe.localPath,
          outputMp4Path: clipPath,
          width: options.width,
          height: options.height,
          fps: options.fps,
          plan,
          skipIfValidExisting: true,
        });
        const probe = rendered.ok ? await options.probeMedia(rendered.outputMp4Path) : null;

        if (rendered.ok && probe?.valid) {
          const fallbackNote =
            options.engineMode === 'still_image_cinematic'
              ? 'Photorealistic still-image motion mode selected'
              : `Emergency fallback to photorealistic FLUX still motion after AI video providers unavailable: ${lastProviderError ?? 'all providers failed/blocked'}`;
          shot.attemptHistory.push({
            providerId: 'still_image_cinematic',
            modelName: 'flux-still-ffmpeg-ken-burns',
            status: 'succeeded',
            failureKind: null,
            httpStatus: null,
            externalJobId: null,
            reason: fallbackNote,
            startedAt,
            endedAt: new Date().toISOString(),
            durationMs: Date.now() - t0,
            costUsd: 0,
            costKnown: true,
          });
          shot.outputClipPath = rendered.outputMp4Path;
          shot.status = 'generated';
          shot.providerUsed = 'still_image_cinematic';
          shot.generationMode = 'still_image_motion';
          shot.fallbackReason = options.engineMode === 'paid_ai_video' ? fallbackNote : null;
          shot.referenceImageConditioned = true;
          shot.checksumSha256 = sha256File(rendered.outputMp4Path);
          shot.costUsd = 0;
          shot.costKnown = true;
          shot.errorMessage = null;

          stillMotionFallbackShots += 1;
          providerUsageCounts['still_image_cinematic'] = (providerUsageCounts['still_image_cinematic'] ?? 0) + 1;
          if (options.engineMode === 'paid_ai_video') {
            warnings.push(`${shot.id} rendered via photorealistic FLUX still-image motion fallback.`);
          }
          segments.push({
            shotId: shot.id,
            clipPath: rendered.outputMp4Path,
            durationSeconds: plan.durationSeconds,
            transitionOut: plan.transitionOut,
            transitionDurationSeconds: plan.transitionDurationSeconds,
            providerUsed: 'still_image_cinematic',
            generationMode: 'still_image_motion',
            reused: Boolean(rendered.reused),
          });
          clipProduced = true;
          await options.onProgress?.({
            shotIndex: i,
            totalShots: manifest.shots.length,
            shot,
            message: `Rendered photorealistic still-motion fallback for ${shot.id}`,
          });
        } else {
          lastProviderError = rendered.error ?? probe?.error ?? 'FFmpeg still-motion fallback failed.';
        }
      } else {
        lastProviderError =
          lastProviderError
            ? `${lastProviderError}; also missing photorealistic FLUX still image (${keyframe.error ?? 'not available'}).`
            : keyframe.error ?? `Missing photorealistic FLUX still image for ${shot.id}.`;
      }
    }

    if (!clipProduced) {
      failedShots += 1;
      shot.status = 'failed';
      shot.errorMessage = lastProviderError ?? `Failed to produce clip for ${shot.id}.`;
      return buildFailureReturn(shot.errorMessage);
    }
  }

  const outputMode: CinematicOutputGenerationMode =
    aiVideoShots > 0 && stillMotionFallbackShots > 0
      ? 'hybrid_ai_and_still_motion'
      : aiVideoShots > 0
        ? 'ai_video'
        : 'photorealistic_still_image_motion';

  const outputLabel: HybridCinematicReport['outputGenerationLabel'] =
    outputMode === 'ai_video'
      ? 'AI Generated Video'
      : outputMode === 'hybrid_ai_and_still_motion'
        ? 'Hybrid (AI Video + Photorealistic Still-Image Motion)'
        : 'Photorealistic Still-Image Motion';

  const report = buildReport(outputMode, outputLabel);
  return {
    ok: true,
    blocked: false,
    transient: false,
    segments,
    movementPlan,
    report,
    error: null,
  };

  function buildReport(
    mode: CinematicOutputGenerationMode,
    label: HybridCinematicReport['outputGenerationLabel'],
  ): HybridCinematicReport {
    const breakerRecord: HybridCinematicReport['circuitBreakerTripped'] = {};
    for (const [k, v] of circuitBreaker.entries()) {
      breakerRecord[k] = v;
    }
    const estCost = anyCostKnown ? Number(accumulatedKnownCostUsd.toFixed(4)) : null;
    return {
      generatedAt: new Date().toISOString(),
      outputGenerationMode: mode,
      outputGenerationLabel: label,
      providerPriorityOrder: priorityOrder,
      primaryProviderId: priorityOrder[0] ?? manifest.providerId,
      totalShots: manifest.shots.length,
      completedShots: segments.length,
      reusedShots,
      aiVideoShots,
      stillMotionFallbackShots,
      failedShots,
      providerUsageCounts,
      fallbackReasons: Array.from(fallbackReasons),
      circuitBreakerTripped: breakerRecord,
      cost: {
        estimatedTotalUsd: estCost,
        actualTotalUsd: estCost,
        unknownCostShotCount,
        costKnown: anyCostKnown,
        maxCostPerRunUsd,
        budgetExceeded,
        currency: 'USD',
      },
      warnings,
    };
  }

  function buildFailureReturn(errorMsg: string): HybridDispatchResult {
    const allBlocked =
      circuitBreaker.size > 0 &&
      Array.from(circuitBreaker.values()).every(
        (v) =>
          v.failureKind === 'missing_credentials' ||
          v.failureKind === 'paid_approval_required' ||
          v.failureKind === 'auth_failed' ||
          v.failureKind === 'disabled_by_config' ||
          v.failureKind === 'budget_exceeded',
      );
    const report = buildReport('photorealistic_still_image_motion', 'Photorealistic Still-Image Motion');
    return {
      ok: false,
      blocked: allBlocked,
      transient: !allBlocked,
      segments,
      movementPlan,
      report,
      error: errorMsg,
    };
  }
}
