import { CheckCircle2, Circle, ExternalLink, XCircle } from 'lucide-react';
import { formatDurationMs } from '../lib/api';
import type { EpisodeProgressRecord, ProductionRun } from '../types';

export const PROGRESS_STALE_MS = 120_000;

interface TrackerRow {
  id: string;
  label: string;
  sublabel: string | null;
  status: 'waiting' | 'working' | 'done' | 'failed';
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  url: string | null;
  reused?: boolean;
}

interface EpisodeProgressTrackerProps {
  progress: EpisodeProgressRecord;
  runStatus: ProductionRun['status'];
  nowMs: number;
}

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const v = Date.parse(iso);
  return Number.isFinite(v) ? v : null;
}

/**
 * Computes whether the running light animation is allowed to play.
 * Strictly FALSE when run is failed/stopped/cancelled/paused/completed OR when progress
 * updates have stopped arriving (stale heartbeat).
 */
export function shouldShowRunningLight(
  progress: EpisodeProgressRecord,
  runStatus: ProductionRun['status'],
  nowMs: number,
): boolean {
  const runActive =
    runStatus === 'running' || runStatus === 'queued' || runStatus === 'retrying';
  if (!runActive || progress.status !== 'running') {
    return false;
  }
  const updatedMs = parseMs(progress.updatedAt);
  if (updatedMs === null) return false;
  return nowMs - updatedMs <= PROGRESS_STALE_MS;
}

export function EpisodeProgressTracker({
  progress,
  runStatus,
  nowMs,
}: EpisodeProgressTrackerProps) {
  const runIsHalted =
    runStatus === 'failed' ||
    runStatus === 'blocked' ||
    runStatus === 'cancelled' ||
    runStatus === 'paused' ||
    progress.status === 'failed' ||
    progress.status === 'stopped';

  const lightAllowed = shouldShowRunningLight(progress, runStatus, nowMs);
  const updatedMs = parseMs(progress.updatedAt);
  const isStale =
    !runIsHalted &&
    progress.status === 'running' &&
    updatedMs !== null &&
    nowMs - updatedMs > PROGRESS_STALE_MS;

  const rows: TrackerRow[] = [
    ...progress.scenes.map((scene) => ({
      id: `scene:${scene.sceneId}`,
      label: scene.sceneId,
      sublabel: scene.reused ? 'reused' : null,
      status:
        scene.status === 'rendering'
          ? ('working' as const)
          : scene.status === 'done'
            ? ('done' as const)
            : scene.status === 'failed'
              ? ('failed' as const)
              : ('waiting' as const),
      startedAt: scene.startedAt,
      endedAt: scene.endedAt,
      error: scene.error,
      url: scene.cloudinaryUrl,
      reused: scene.reused,
    })),
    {
      id: 'assembly:audio',
      label: 'Audio',
      sublabel: 'TTS + SFX + Music mix',
      status: progress.assembly.audio.status,
      startedAt: progress.assembly.audio.startedAt,
      endedAt: progress.assembly.audio.endedAt,
      error: progress.assembly.audio.error,
      url: null,
    },
    {
      id: 'assembly:join',
      label: 'Join',
      sublabel: 'FFmpeg scene assembly',
      status: progress.assembly.join.status,
      startedAt: progress.assembly.join.startedAt,
      endedAt: progress.assembly.join.endedAt,
      error: progress.assembly.join.error,
      url: null,
    },
    {
      id: 'assembly:final_video',
      label: 'Final Video',
      sublabel: 'QA verification & upload',
      status: progress.assembly.final_video.status,
      startedAt: progress.assembly.final_video.startedAt,
      endedAt: progress.assembly.final_video.endedAt,
      error: progress.assembly.final_video.error,
      url: progress.assembly.final_video.previewUrl ?? progress.assembly.final_video.cloudinaryUrl,
    },
  ];

  const doneScenes = progress.scenes.filter((s) => s.status === 'done').length;
  const reusedScenes = progress.scenes.filter((s) => s.reused).length;

  return (
    <div className="px-5 py-4 border-b border-[#1C2538] bg-[#080C15]">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
          Episode Progress Tracker
        </span>
        <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
          {doneScenes}/{progress.scenes.length} scenes
          {reusedScenes > 0 ? ` · ${reusedScenes} reused` : ''}
          {isStale ? ' · updates paused' : ''}
        </span>
      </div>

      <ol className="space-y-0" aria-label="Episode scene and assembly progress">
        {rows.map((row, idx) => {
          const isLast = idx === rows.length - 1;
          const prevDone = idx > 0 && rows[idx - 1].status === 'done';
          const showLightIntoThisNode =
            lightAllowed && row.status === 'working' && (idx === 0 || prevDone);

          const startMs = parseMs(row.startedAt);
          const endMs = parseMs(row.endedAt);
          const elapsedMs =
            startMs !== null
              ? endMs !== null && endMs >= startMs
                ? endMs - startMs
                : row.status === 'working' && lightAllowed
                  ? Math.max(0, nowMs - startMs)
                  : null
              : null;

          // Segment below the current node (connects current -> next)
          const nextRow = !isLast ? rows[idx + 1] : null;
          const connectorIsGreen = row.status === 'done';
          const connectorIsRed = row.status === 'failed' || (nextRow?.status === 'failed' && runIsHalted);
          const connectorHasLight = lightAllowed && nextRow?.status === 'working';

          return (
            <li key={row.id} className="flex items-stretch gap-3 min-h-[36px]">
              {/* Vertical rail + node */}
              <div className="flex flex-col items-center w-5 shrink-0">
                <div className="relative flex items-center justify-center w-5 h-5 mt-1 shrink-0">
                  {row.status === 'done' ? (
                    <CheckCircle2
                      className="w-4 h-4 text-[#22C55E]"
                      aria-label="Done"
                    />
                  ) : row.status === 'working' ? (
                    <span
                      aria-label="Working"
                      className={`block w-3.5 h-3.5 rounded-full border-2 border-[#FACC15] bg-[#FACC15]/25 ${
                        showLightIntoThisNode ? 'shadow-[0_0_8px_rgba(250,204,21,0.55)]' : ''
                      }`}
                    />
                  ) : row.status === 'failed' ? (
                    <XCircle
                      className="w-4 h-4 text-[#EF4444]"
                      aria-label="Failed"
                    />
                  ) : (
                    <Circle
                      className="w-3.5 h-3.5 text-[#475569]"
                      aria-label="Waiting"
                    />
                  )}
                </div>

                {!isLast && (
                  <div
                    aria-hidden="true"
                    className={`relative w-0.5 flex-1 min-h-[16px] overflow-hidden rounded-full ${
                      connectorIsGreen
                        ? 'bg-[#22C55E]'
                        : connectorIsRed
                          ? 'bg-[#EF4444]/60'
                          : 'bg-[#1E293B]'
                    }`}
                  >
                    {connectorHasLight && (
                      <span
                        data-testid="running-light"
                        className="ff-running-light motion-reduce:hidden absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-transparent via-[#FACC15] to-[#FEF08A]"
                      />
                    )}
                  </div>
                )}
              </div>

              {/* Row content */}
              <div className="flex-1 min-w-0 pb-2.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs font-medium ${
                        row.status === 'done'
                          ? 'text-[#E2E8F0]'
                          : row.status === 'working'
                            ? 'text-[#FEF08A]'
                            : row.status === 'failed'
                              ? 'text-[#FCA5A5]'
                              : 'text-[#64748B]'
                      }`}
                    >
                      {row.label}
                    </span>
                    {row.sublabel && (
                      <span
                        className={`text-[10px] font-mono ${
                          row.reused ? 'text-[#22C55E]' : 'text-[#64748B]'
                        }`}
                      >
                        {row.sublabel}
                      </span>
                    )}
                  </div>
                  {row.error && (
                    <p className="text-[11px] text-[#FCA5A5] mt-0.5 break-words">
                      {row.error}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2 text-[10px] font-mono tabular-nums text-[#64748B] shrink-0">
                  {row.url && (
                    <a
                      href={row.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[#60A5FA] hover:underline"
                    >
                      <span>Link</span>
                      <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
                    </a>
                  )}
                  <span
                    className={
                      row.status === 'done'
                        ? 'text-[#22C55E]'
                        : row.status === 'working'
                          ? 'text-[#FACC15]'
                          : row.status === 'failed'
                            ? 'text-[#F87171]'
                            : 'text-[#475569]'
                    }
                  >
                    {row.status === 'done'
                      ? 'done'
                      : row.status === 'working'
                        ? lightAllowed
                          ? 'working'
                          : 'paused'
                        : row.status === 'failed'
                          ? 'failed'
                          : 'waiting'}
                  </span>
                  {elapsedMs !== null && <span>{formatDurationMs(elapsedMs)}</span>}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
