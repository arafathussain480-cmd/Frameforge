import type { ProductionRun } from '../types';

export type VideoPreviewAvailability =
  | { kind: 'playable'; primaryUrl: string; fallbackUrl: string | null; sourceType: 'cloudinary' | 'local' }
  | { kind: 'rendering'; stageName: string; activityMessage: string; progressDetail: string | null }
  | { kind: 'failed'; statusLabel: string; message: string }
  | { kind: 'unavailable_ephemeral'; message: string }
  | { kind: 'empty'; message: string };

export function resolveProductionVideoPreview(
  run: ProductionRun,
  getLocalVideoUrl: (runId: string) => string,
): VideoPreviewAvailability {
  const qualityStage = run.stages.find((s) => s.id === 'quality_verification');
  const isQualityVerified = Boolean(
    run.finalReport?.qualityCheckPassed ||
      (qualityStage?.status === 'completed' && run.assets.videoProbe?.valid !== false),
  );

  const cloudinaryFullUrl =
    run.finalReport?.cloudinaryUrl ?? run.assets.cloudinary?.secureUrl ?? null;
  const cloudinaryPreviewUrl =
    run.assets.cloudinary?.previewUrl ??
    run.assets.episodeProgress?.assembly.final_video.previewUrl ??
    null;
  const cloudinaryUrl = cloudinaryPreviewUrl ?? cloudinaryFullUrl;

  const hasLocalFile =
    Boolean(run.assets.localVideoPath) && run.assets.localVideoAvailable !== false;
  const localUrl = hasLocalFile ? getLocalVideoUrl(run.id) : null;

  if (isQualityVerified && (cloudinaryUrl || localUrl)) {
    const primaryUrl = cloudinaryUrl ?? localUrl!;
    const fallbackUrl =
      cloudinaryPreviewUrl && cloudinaryFullUrl && cloudinaryPreviewUrl !== cloudinaryFullUrl
        ? cloudinaryFullUrl
        : cloudinaryUrl && localUrl
          ? localUrl
          : null;
    return {
      kind: 'playable',
      primaryUrl,
      fallbackUrl,
      sourceType: cloudinaryUrl ? 'cloudinary' : 'local',
    };
  }

  const isActive =
    run.status === 'queued' ||
    run.status === 'running' ||
    run.status === 'retrying' ||
    run.status === 'paused';

  if (isActive) {
    const currentStage =
      run.stages.find((s) => s.id === run.currentStageId) ??
      run.stages.find((s) => s.status === 'running' || s.status === 'retrying' || s.status === 'queued') ??
      run.stages[0];
    return {
      kind: 'rendering',
      stageName: currentStage?.name ?? 'Pipeline Processing',
      activityMessage:
        currentStage?.activityMessage ??
        'Rendering, audio assembly, and FFprobe verification are in progress.',
      progressDetail: currentStage?.progressDetail ?? null,
    };
  }

  if (isQualityVerified && !cloudinaryUrl && !localUrl) {
    return {
      kind: 'unavailable_ephemeral',
      message:
        'This run passed quality verification, but its local server MP4 file is no longer available on ephemeral disk and no Cloudinary video URL is stored.',
    };
  }

  if (run.status === 'failed' || run.status === 'blocked' || run.status === 'cancelled') {
    const statusLabel =
      run.status === 'blocked'
        ? 'Blocked'
        : run.status === 'cancelled'
          ? 'Cancelled'
          : 'Failed';
    return {
      kind: 'failed',
      statusLabel,
      message:
        run.blockerReason ??
        run.errorMessage ??
        `Production ended (${statusLabel.toLowerCase()}) before a verified MP4 video was produced.`,
    };
  }

  return {
    kind: 'empty',
    message:
      'No playable MP4 artifact is available yet. Video playback becomes active only after rendering, assembly, and FFprobe stream verification succeed.',
  };
}

export function describeMediaElementError(code: number | null | undefined, httpStatus?: number | null, serverMessage?: string | null): string {
  if (httpStatus === 401) {
    return 'Session authentication expired (HTTP 401). Sign in again to stream this protected video.';
  }
  if (httpStatus === 403) {
    return 'Access denied (HTTP 403). Your account does not have permission to view this production video.';
  }
  if (httpStatus === 404) {
    return serverMessage || 'Video file was not found on the server (HTTP 404).';
  }
  if (httpStatus === 409) {
    return serverMessage || 'Video has not passed stream verification yet (HTTP 409).';
  }
  if (httpStatus && httpStatus >= 500) {
    return serverMessage || `Server error while streaming video (HTTP ${httpStatus}).`;
  }

  switch (code) {
    case 1: // MEDIA_ERR_ABORTED
      return 'Video loading was interrupted before playback completed.';
    case 2: // MEDIA_ERR_NETWORK
      return 'A network error occurred while downloading the MP4 stream.';
    case 3: // MEDIA_ERR_DECODE
      return 'The browser could not decode this MP4 stream (corrupt or unsupported frame data).';
    case 4: // MEDIA_ERR_SRC_NOT_SUPPORTED
      return 'The video stream is unavailable, unauthorized, or uses an unsupported format.';
    default:
      return serverMessage || 'Unable to load or play this MP4 video stream.';
  }
}

export function appendCacheBustParam(url: string, retryCount: number): string {
  if (retryCount <= 0) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}retry=${retryCount}`;
}
