import type { RenderJob } from '../types.ts';
import type { ExtractedArtifactResult } from './artifactProcessor.ts';
import type { WorkerRunStatusResult } from './types.ts';

export const AWAITING_VERIFICATION_LOG =
  'GitHub run succeeded; awaiting artifact download and ffprobe verification';

/**
 * Pure check confirming that an extracted artifact archive produced a stored,
 * ffprobe-validated MP4 before a render job may ever transition to "completed".
 */
export function isMp4VerificationComplete(
  processed: Pick<ExtractedArtifactResult, 'ok' | 'mp4StoredFilename' | 'mp4Probe'>,
): boolean {
  return Boolean(
    processed.ok &&
      processed.mp4StoredFilename &&
      processed.mp4Probe &&
      processed.mp4Probe.valid === true,
  );
}

/**
 * Applies a remote worker poll status onto a RenderJob WITHOUT ever marking
 * the job as "completed" merely because GitHub Actions finished with success.
 *
 * Completion requires downloading the artifact and passing server-side ffprobe
 * verification in the artifact retrieval routes.
 */
export function applyRemotePollStatus(
  target: RenderJob,
  remote: Pick<WorkerRunStatusResult, 'found' | 'externalRunId' | 'externalRunUrl' | 'status' | 'message'>,
  now: string,
): { logLevel: 'info' | 'error'; logMessage: string; awaitingVerification: boolean } {
  if (remote.externalRunId) target.externalRunId = remote.externalRunId;
  if (remote.externalRunUrl) target.externalRunUrl = remote.externalRunUrl;
  target.updatedAt = now;

  if (remote.found && remote.status !== 'unknown') {
    if (remote.status === 'completed') {
      // Do NOT mark job as completed from remote workflow status alone.
      // Keep it awaiting verification unless already completed with verified MP4.
      if (target.status !== 'completed') {
        target.status = 'running';
        target.completedAt = null;
        return {
          logLevel: 'info',
          logMessage: AWAITING_VERIFICATION_LOG,
          awaitingVerification: true,
        };
      }
      return {
        logLevel: 'info',
        logMessage: remote.message,
        awaitingVerification: false,
      };
    }

    target.status = remote.status;
    if (remote.status === 'failed' || remote.status === 'cancelled') {
      target.completedAt = now;
      if (remote.status === 'failed') {
        target.errorMessage = remote.message;
      }
      return {
        logLevel: remote.status === 'failed' ? 'error' : 'info',
        logMessage: remote.message,
        awaitingVerification: false,
      };
    }
  }

  return {
    logLevel: 'info',
    logMessage: remote.message,
    awaitingVerification: false,
  };
}
