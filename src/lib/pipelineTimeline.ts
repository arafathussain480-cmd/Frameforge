import type {
  PipelineStageId,
  PipelineStageState,
  ProductionRun,
  PublishDestinationResult,
  PublishPlatform,
} from '../types';

export type TimelineStageStatus =
  | 'completed'
  | 'running'
  | 'retrying'
  | 'paused'
  | 'queued'
  | 'waiting'
  | 'blocked'
  | 'failed'
  | 'cancelled'
  | 'waiting_approval';

export interface TimelineStepSummary {
  key:
    | 'story_script'
    | 'storyboard'
    | 'voice_generation'
    | 'production_render'
    | 'quality_verification'
    | 'cloudinary_upload'
    | 'owner_approval'
    | 'facebook_publishing'
    | 'youtube_publishing';
  index: number;
  title: string;
  shortTitle: string;
  status: TimelineStageStatus;
  statusLabel: string;
  stageIds: PipelineStageId[];
  stages: PipelineStageState[];
  primaryStage: PipelineStageState | null;
  startedAt: string | null;
  lastActivityAt: string | null;
  completedAt: string | null;
  elapsedMs: number | null;
  expectedDurationMs: number | null;
  heartbeatAgeMs: number | null;
  isSlowActive: boolean;
  isStuck: boolean;
  stuckReason: string | null;
  progressPercent: number | null;
  progressText: string;
  activityMessage: string;
  errorDetails: string | null;
  retryCount: number;
  maxRetries: number;
}

export interface DestinationCardState {
  key: 'facebook' | 'youtube';
  label: string;
  sublabel: string;
  platforms: PublishPlatform[];
  stage: PipelineStageState | null;
  results: PublishDestinationResult[];
  status: PublishDestinationResult['status'];
  statusLabel: string;
  tone: 'success' | 'warning' | 'error' | 'info' | 'muted';
  postUrl: string | null;
  postId: string | null;
  error: string | null;
  attempts: number;
  publishedAt: string | null;
  canRetry: boolean;
}

export const STALE_HEARTBEAT_THRESHOLD_MS = 120_000;

function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function aggregateStatus(
  stages: PipelineStageState[],
  isApprovalGate: boolean,
  run: ProductionRun,
): { status: TimelineStageStatus; label: string } {
  if (isApprovalGate) {
    const approvalStatus = run.assets.ownerApproval?.status;
    if (approvalStatus === 'pending_review') {
      return { status: 'waiting_approval', label: 'Waiting for owner approval' };
    }
    if (approvalStatus === 'publishing_cancelled') {
      return { status: 'completed', label: 'Publishing cancelled (video kept)' };
    }
  }

  if (stages.length === 0) {
    return { status: 'waiting', label: 'Waiting' };
  }
  if (stages.some((s) => s.status === 'blocked')) {
    return { status: 'blocked', label: 'Blocked' };
  }
  if (stages.some((s) => s.status === 'failed')) {
    return { status: 'failed', label: 'Failed' };
  }
  if (stages.some((s) => s.status === 'retrying')) {
    return { status: 'retrying', label: 'Retrying' };
  }
  if (stages.some((s) => s.status === 'running')) {
    return { status: 'running', label: 'In progress' };
  }
  if (stages.some((s) => s.status === 'paused')) {
    return { status: 'paused', label: 'Paused' };
  }
  if (stages.some((s) => s.status === 'queued')) {
    return { status: 'queued', label: 'Queued' };
  }
  if (stages.some((s) => s.status === 'cancelled')) {
    return { status: 'cancelled', label: 'Cancelled' };
  }
  if (stages.every((s) => s.status === 'completed')) {
    return { status: 'completed', label: 'Completed' };
  }
  if (stages.some((s) => s.status === 'completed')) {
    return { status: 'running', label: 'In progress' };
  }
  return { status: 'waiting', label: 'Pending' };
}

export function computeStageTimingHealth(
  stages: PipelineStageState[],
  nowMs: number,
  isApprovalGate = false,
): {
  startedAt: string | null;
  lastActivityAt: string | null;
  completedAt: string | null;
  elapsedMs: number | null;
  expectedDurationMs: number | null;
  heartbeatAgeMs: number | null;
  isSlowActive: boolean;
  isStuck: boolean;
  stuckReason: string | null;
} {
  const startTimes = stages.map((s) => parseIsoMs(s.startedAt)).filter((v): v is number => v !== null);
  const startedMs = startTimes.length > 0 ? Math.min(...startTimes) : null;
  const startedAt = startedMs !== null ? new Date(startedMs).toISOString() : null;

  const activityTimes = stages
    .map((s) => parseIsoMs(s.lastActivityAt) ?? parseIsoMs(s.startedAt))
    .filter((v): v is number => v !== null);
  const lastActivityMs = activityTimes.length > 0 ? Math.max(...activityTimes) : null;
  const lastActivityAt = lastActivityMs !== null ? new Date(lastActivityMs).toISOString() : null;

  const allCompleted = stages.length > 0 && stages.every((s) => s.status === 'completed');
  const endTimes = stages.map((s) => parseIsoMs(s.completedAt)).filter((v): v is number => v !== null);
  const completedMs = allCompleted && endTimes.length > 0 ? Math.max(...endTimes) : null;
  const completedAt = completedMs !== null ? new Date(completedMs).toISOString() : null;

  const isActive = stages.some((s) => s.status === 'running' || s.status === 'retrying');

  let elapsedMs: number | null = null;
  if (allCompleted) {
    const sumMs = stages.reduce((acc, s) => acc + (s.durationMs ?? 0), 0);
    elapsedMs =
      startedMs !== null && completedMs !== null && completedMs >= startedMs
        ? Math.max(1, completedMs - startedMs)
        : sumMs > 0
          ? sumMs
          : null;
  } else if (startedMs !== null) {
    elapsedMs = Math.max(0, nowMs - startedMs);
  }

  const expectedValues = stages
    .map((s) => s.expectedDurationMs)
    .filter((v): v is number => typeof v === 'number' && v > 0);
  const expectedDurationMs =
    expectedValues.length > 0 ? expectedValues.reduce((a, b) => a + b, 0) : null;

  const heartbeatAgeMs =
    isActive && lastActivityMs !== null ? Math.max(0, nowMs - lastActivityMs) : null;

  let isSlowActive = false;
  let isStuck = false;
  let stuckReason: string | null = null;

  if (isActive && !isApprovalGate && elapsedMs !== null) {
    const exceededExpected = expectedDurationMs !== null && elapsedMs > expectedDurationMs;
    const staleHeartbeat = heartbeatAgeMs !== null && heartbeatAgeMs > STALE_HEARTBEAT_THRESHOLD_MS;

    if (exceededExpected && staleHeartbeat) {
      isStuck = true;
      stuckReason = `Stage exceeded expected ${Math.round(expectedDurationMs! / 1000)}s window with no heartbeat for ${Math.round(heartbeatAgeMs! / 1000)}s.`;
    } else if (staleHeartbeat) {
      isStuck = true;
      stuckReason = `No backend activity heartbeat received for ${Math.round(heartbeatAgeMs! / 1000)}s.`;
    } else if (exceededExpected) {
      isSlowActive = true;
    }
  }

  return {
    startedAt,
    lastActivityAt,
    completedAt,
    elapsedMs,
    expectedDurationMs,
    heartbeatAgeMs,
    isSlowActive,
    isStuck,
    stuckReason,
  };
}

export function buildHorizontalTimeline(
  run: ProductionRun,
  nowMs: number = Date.now(),
): TimelineStepSummary[] {
  const byId = new Map(run.stages.map((s) => [s.id, s]));
  const pick = (ids: PipelineStageId[]): PipelineStageState[] =>
    ids.map((id) => byId.get(id)).filter((s): s is PipelineStageState => Boolean(s));

  const hasFacebook = run.destinations.includes('facebook_page') || run.destinations.includes('facebook_reel');
  const hasYouTube = run.destinations.includes('youtube');
  const hasSocial = hasFacebook || hasYouTube || byId.has('owner_approval');

  const specs: Array<{
    key: TimelineStepSummary['key'];
    title: string;
    shortTitle: string;
    ids: PipelineStageId[];
    isApprovalGate?: boolean;
  }> = [
    {
      key: 'story_script',
      title: 'Story & Script',
      shortTitle: 'Story & Script',
      ids: ['prompt_received', 'story_generation', 'script_preparation'],
    },
    {
      key: 'storyboard',
      title: 'Storyboard',
      shortTitle: 'Storyboard',
      ids: ['storyboard_creation', 'scene_planning'],
    },
    {
      key: 'voice_generation',
      title: run.mode === '2d_cartoon' ? 'Voice & Lip-Sync' : 'Character Refs & Voiceover',
      shortTitle: 'Voice Generation',
      ids:
        run.mode === '2d_cartoon'
          ? ['character_asset_prep', 'voice_generation', 'lip_sync_processing']
          : ['character_reference_prep', 'voice_generation'],
    },
    {
      key: 'production_render',
      title: run.mode === '2d_cartoon' ? '2D Rendering & Assembly' : 'Cinematic Generation & Assembly',
      shortTitle: run.mode === '2d_cartoon' ? '2D Rendering' : 'Cinematic Gen',
      ids:
        run.mode === '2d_cartoon'
          ? ['animation_rendering', 'audio_mixing', 'video_assembly']
          : ['image_generation', 'cinematic_movement', 'video_generation', 'audio_mixing', 'video_assembly'],
    },
    {
      key: 'quality_verification',
      title: 'Quality Verification',
      shortTitle: 'QA Check',
      ids: ['quality_verification'],
    },
    {
      key: 'cloudinary_upload',
      title: 'Cloudinary Upload',
      shortTitle: 'Cloudinary',
      ids: ['cloudinary_upload'],
    },
  ];

  if (hasSocial) {
    specs.push({
      key: 'owner_approval',
      title: 'Video Preview & Owner Approval',
      shortTitle: 'Owner Approval',
      ids: ['owner_approval'],
      isApprovalGate: true,
    });
  }
  if (hasFacebook) {
    specs.push({
      key: 'facebook_publishing',
      title: 'Facebook Publishing',
      shortTitle: 'Facebook',
      ids: ['facebook_publishing'],
    });
  }
  if (hasYouTube) {
    specs.push({
      key: 'youtube_publishing',
      title: 'YouTube Publishing',
      shortTitle: 'YouTube',
      ids: ['youtube_publishing'],
    });
  }

  return specs.map((spec, idx) => {
    const stages = pick(spec.ids);
    const { status, label } = aggregateStatus(stages, Boolean(spec.isApprovalGate), run);
    const timing = computeStageTimingHealth(stages, nowMs, Boolean(spec.isApprovalGate));

    const activeStage =
      stages.find((s) => s.status === 'blocked' || s.status === 'failed') ??
      stages.find((s) => s.status === 'running' || s.status === 'retrying' || s.status === 'paused') ??
      stages.find((s) => s.status === 'queued') ??
      stages[stages.length - 1] ??
      null;

    // Measurable progress ONLY if sub-stages report explicit numeric percent or all complete
    let progressPercent: number | null = null;
    let progressText = '';
    if (status === 'completed') {
      progressPercent = 100;
      progressText = '100%';
    } else if (stages.length > 1) {
      const done = stages.filter((s) => s.status === 'completed').length;
      const numeric = stages.filter((s) => typeof s.progressPercent === 'number');
      if (done > 0 || numeric.length === stages.length) {
        progressPercent = Math.round(
          stages.reduce(
            (sum, s) => sum + (s.status === 'completed' ? 100 : (s.progressPercent ?? 0)),
            0,
          ) / stages.length,
        );
        progressText = `${done}/${stages.length} sub-stages (${progressPercent}%)`;
      } else if (status === 'running') {
        progressText = 'Processing — progress unavailable';
      } else {
        progressText = label;
      }
    } else if (activeStage && typeof activeStage.progressPercent === 'number') {
      progressPercent = activeStage.progressPercent;
      progressText = `${progressPercent}%${activeStage.progressDetail ? ` · ${activeStage.progressDetail}` : ''}`;
    } else if (status === 'running' || status === 'retrying') {
      progressText = activeStage?.progressDetail || 'Processing — progress unavailable';
    } else {
      progressText = label;
    }

    const errorDetails = stages.map((s) => s.errorDetails).find(Boolean) ?? null;
    const retryCount = stages.reduce((max, s) => Math.max(max, s.retryCount), 0);
    const maxRetries = stages.reduce((max, s) => Math.max(max, s.maxRetries), 2);

    return {
      key: spec.key,
      index: idx + 1,
      title: spec.title,
      shortTitle: spec.shortTitle,
      status,
      statusLabel: label,
      stageIds: spec.ids,
      stages,
      primaryStage: activeStage,
      startedAt: timing.startedAt,
      lastActivityAt: timing.lastActivityAt,
      completedAt: timing.completedAt,
      elapsedMs: timing.elapsedMs,
      expectedDurationMs: timing.expectedDurationMs,
      heartbeatAgeMs: timing.heartbeatAgeMs,
      isSlowActive: timing.isSlowActive,
      isStuck: timing.isStuck,
      stuckReason: timing.stuckReason,
      progressPercent,
      progressText,
      activityMessage:
        activeStage?.activityMessage ??
        (spec.isApprovalGate ? 'Waiting for verified MP4 before owner review' : 'Waiting for prerequisite stages'),
      errorDetails,
      retryCount,
      maxRetries,
    };
  });
}

export function formatPublishStatusMeta(status: PublishDestinationResult['status'] | string): {
  label: string;
  tone: 'success' | 'warning' | 'error' | 'info' | 'muted';
} {
  switch (status) {
    case 'published':
      return { label: 'Published successfully', tone: 'success' };
    case 'scheduled':
      return { label: 'Scheduled on platform', tone: 'success' };
    case 'uploading':
      return { label: 'Uploading', tone: 'info' };
    case 'processing':
      return { label: 'Processing remotely', tone: 'info' };
    case 'retrying':
      return { label: 'Retrying', tone: 'warning' };
    case 'ready':
      return { label: 'Ready to publish', tone: 'info' };
    case 'waiting_approval':
      return { label: 'Waiting for approval', tone: 'warning' };
    case 'failed':
      return { label: 'Failed', tone: 'error' };
    case 'skipped':
      return { label: 'Cancelled by owner', tone: 'muted' };
    default:
      return { label: 'Waiting for video', tone: 'muted' };
  }
}

export function buildDestinationCards(run: ProductionRun): DestinationCardState[] {
  const cards: DestinationCardState[] = [];
  const results = run.assets.publishResults ?? {};
  const approvalStatus = run.assets.ownerApproval?.status;
  const videoVerified = Boolean(run.assets.videoProbe?.valid && run.assets.cloudinary?.secureUrl);

  const fbPlatforms = run.destinations.filter(
    (d): d is 'facebook_page' | 'facebook_reel' => d === 'facebook_page' || d === 'facebook_reel',
  );
  if (fbPlatforms.length > 0) {
    const stage = run.stages.find((s) => s.id === 'facebook_publishing') ?? null;
    const fbResults = fbPlatforms
      .map((p) => results[p])
      .filter((r): r is PublishDestinationResult => Boolean(r));

    let status: PublishDestinationResult['status'] = 'pending';
    if (fbResults.some((r) => r.status === 'failed')) {
      status = 'failed';
    } else if (fbResults.some((r) => r.status === 'retrying') || stage?.status === 'retrying') {
      status = 'retrying';
    } else if (fbResults.some((r) => r.status === 'uploading') || stage?.status === 'running') {
      status = 'uploading';
    } else if (fbResults.some((r) => r.status === 'processing')) {
      status = 'processing';
    } else if (fbResults.length === fbPlatforms.length && fbResults.every((r) => r.status === 'published')) {
      status = 'published';
    } else if (fbResults.length === fbPlatforms.length && fbResults.every((r) => r.status === 'scheduled')) {
      status = 'scheduled';
    } else if (approvalStatus === 'publishing_cancelled' || fbResults.some((r) => r.status === 'skipped')) {
      status = 'skipped';
    } else if (approvalStatus === 'pending_review') {
      status = 'waiting_approval';
    } else if (approvalStatus === 'approved' || run.publishConfig.autoApprovePublishing) {
      status = videoVerified ? 'ready' : 'pending';
    } else if (stage?.status === 'failed' || stage?.status === 'blocked') {
      status = 'failed';
    }

    const meta = formatPublishStatusMeta(status);
    const primaryRes = fbResults.find((r) => r.postUrl) ?? fbResults[0] ?? null;
    const errText = fbResults.map((r) => r.error).find(Boolean) ?? stage?.errorDetails ?? null;
    const canRetry =
      videoVerified &&
      (approvalStatus === 'approved' || run.publishConfig.autoApprovePublishing === true) &&
      (status === 'failed' || status === 'skipped' || stage?.status === 'failed' || stage?.status === 'blocked') &&
      fbResults.some((r) => r.status !== 'published' && r.status !== 'scheduled');

    cards.push({
      key: 'facebook',
      label: fbPlatforms.includes('facebook_reel') && fbPlatforms.includes('facebook_page')
        ? 'Facebook Page + Reel'
        : fbPlatforms.includes('facebook_reel')
          ? 'Facebook Page Reel'
          : 'Facebook Page Video',
      sublabel: primaryRes?.pageName ? `Page: ${primaryRes.pageName}` : 'Meta Graph API',
      platforms: fbPlatforms,
      stage,
      results: fbResults,
      status,
      statusLabel: meta.label,
      tone: meta.tone,
      postUrl: primaryRes?.postUrl ?? null,
      postId: primaryRes?.postId ?? null,
      error: errText,
      attempts: fbResults.reduce((max, r) => Math.max(max, r.attempts), 0),
      publishedAt: primaryRes?.publishedAt ?? null,
      canRetry,
    });
  }

  if (run.destinations.includes('youtube')) {
    const stage = run.stages.find((s) => s.id === 'youtube_publishing') ?? null;
    const ytRes = results.youtube ?? null;

    let status: PublishDestinationResult['status'] = ytRes?.status ?? 'pending';
    if (!ytRes) {
      if (approvalStatus === 'publishing_cancelled') {
        status = 'skipped';
      } else if (approvalStatus === 'pending_review') {
        status = 'waiting_approval';
      } else if (stage?.status === 'running') {
        status = 'uploading';
      } else if (stage?.status === 'retrying') {
        status = 'retrying';
      } else if (stage?.status === 'failed' || stage?.status === 'blocked') {
        status = 'failed';
      } else if ((approvalStatus === 'approved' || run.publishConfig.autoApprovePublishing) && videoVerified) {
        status = 'ready';
      }
    }

    const meta = formatPublishStatusMeta(status);
    const canRetry =
      videoVerified &&
      (approvalStatus === 'approved' || run.publishConfig.autoApprovePublishing === true) &&
      status !== 'published' &&
      status !== 'scheduled' &&
      status !== 'uploading' &&
      status !== 'processing' &&
      (status === 'failed' || stage?.status === 'failed' || stage?.status === 'blocked');

    cards.push({
      key: 'youtube',
      label: 'YouTube Video',
      sublabel: `YouTube Data API v3 · ${run.publishConfig.privacyStatus}`,
      platforms: ['youtube'],
      stage,
      results: ytRes ? [ytRes] : [],
      status,
      statusLabel: meta.label,
      tone: meta.tone,
      postUrl: ytRes?.postUrl ?? null,
      postId: ytRes?.postId ?? null,
      error: ytRes?.error ?? stage?.errorDetails ?? null,
      attempts: ytRes?.attempts ?? 0,
      publishedAt: ytRes?.publishedAt ?? null,
      canRetry,
    });
  }

  return cards;
}
