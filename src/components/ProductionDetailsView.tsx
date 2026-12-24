import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clapperboard,
  Clock,
  CloudUpload,
  Download,
  ExternalLink,
  Film,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Share2,
  ShieldAlert,
  Square,
  Terminal,
  Video,
} from 'lucide-react';
import { api, formatBytes, formatDurationMs, formatTimestamp } from '../lib/api';
import type { PipelineStageId, PipelineStageState, ProductionRun } from '../types';
import { StatusText, jobStatusMeta } from './StatusText';

interface ProductionDetailsViewProps {
  run: ProductionRun;
  canControl: boolean;
  onRunUpdated: (updated: ProductionRun) => void;
}

type DetailTab = 'pipeline' | 'assets' | 'preview' | 'logs';

function stageIcon(id: PipelineStageId) {
  switch (id) {
    case 'voice_generation':
    case 'lip_sync_processing':
    case 'audio_mixing':
      return Mic;
    case 'cloudinary_upload':
      return CloudUpload;
    case 'facebook_publishing':
    case 'youtube_publishing':
      return Share2;
    case 'animation_rendering':
    case 'video_generation':
    case 'video_assembly':
      return Film;
    case 'final_completion':
      return CheckCircle2;
    default:
      return Clapperboard;
  }
}

export function ProductionDetailsView({
  run,
  canControl,
  onRunUpdated,
}: ProductionDetailsViewProps) {
  const [activeTab, setActiveTab] = useState<DetailTab>('pipeline');
  const [selectedStageId, setSelectedStageId] = useState<PipelineStageId | null>(
    run.currentStageId ?? run.stages[0]?.id ?? null,
  );
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const selectedStage: PipelineStageState | null = useMemo(() => {
    if (selectedStageId) {
      const found = run.stages.find((s) => s.id === selectedStageId);
      if (found) return found;
    }
    return (
      run.stages.find((s) => s.id === run.currentStageId) ??
      run.stages[run.stages.length - 1] ??
      null
    );
  }, [run.stages, run.currentStageId, selectedStageId]);

  const completedStages = run.stages.filter((s) => s.status === 'completed').length;
  const totalStages = run.stages.length;
  const statusMeta = jobStatusMeta(run.status);

  const isRunningOrQueued =
    run.status === 'running' || run.status === 'queued' || run.status === 'retrying';
  const isPaused = run.status === 'paused';
  const isRetryable =
    run.status === 'failed' || run.status === 'blocked' || run.status === 'cancelled';

  const handleControl = async (action: 'pause' | 'resume' | 'retry' | 'cancel') => {
    setActionBusy(action);
    setActionError(null);
    try {
      const res =
        action === 'pause'
          ? await api.pauseProductionRun(run.id)
          : action === 'resume'
            ? await api.resumeProductionRun(run.id)
            : action === 'retry'
              ? await api.retryProductionRun(run.id)
              : await api.cancelProductionRun(run.id);
      onRunUpdated(res.run);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to execute run control action.');
    } finally {
      setActionBusy(null);
    }
  };

  const playableVideoUrl =
    run.finalReport?.cloudinaryUrl ??
    run.assets.cloudinary?.secureUrl ??
    (run.assets.localVideoPath ? api.getProductionVideoUrl(run.id) : null);

  return (
    <div className="bg-[#0D121E] border border-[#1C2538] rounded-xl overflow-hidden">
      {/* Run Header */}
      <div className="px-5 py-4 border-b border-[#1C2538] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="text-base lg:text-lg font-semibold text-[#F8FAFC] truncate">
              {run.title}
            </h3>
            <StatusText label={statusMeta.label} tone={statusMeta.tone} />
          </div>
          <p className="text-xs text-[#94A3B8] line-clamp-2">{run.prompt}</p>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums text-[#64748B]">
            <span>{run.id}</span>
            <span>·</span>
            <span>
              {run.mode === '2d_cartoon'
                ? '2D Cartoon (Synfig)'
                : `Cinematic (${run.cinematicProviderId ?? 'Hosted API'})`}
            </span>
            <span>·</span>
            <span>{run.resolution}</span>
            <span>·</span>
            <span>{run.fps} FPS</span>
            <span>·</span>
            <span>{run.durationSeconds}s target</span>
            <span>·</span>
            <span>
              {completedStages}/{totalStages} stages complete
            </span>
          </div>
        </div>

        {canControl && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isRunningOrQueued && (
              <button
                type="button"
                onClick={() => void handleControl('pause')}
                disabled={actionBusy !== null}
                className="min-h-[44px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#E2E8F0] bg-[#141C2E] hover:bg-[#1C2740] border border-[#26334D] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
              >
                <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{actionBusy === 'pause' ? 'Pausing...' : 'Pause'}</span>
              </button>
            )}
            {isPaused && (
              <button
                type="button"
                onClick={() => void handleControl('resume')}
                disabled={actionBusy !== null}
                className="min-h-[44px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{actionBusy === 'resume' ? 'Resuming...' : 'Resume'}</span>
              </button>
            )}
            {isRetryable && (
              <button
                type="button"
                onClick={() => void handleControl('retry')}
                disabled={actionBusy !== null}
                className="min-h-[44px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{actionBusy === 'retry' ? 'Retrying...' : 'Retry Failed Stages'}</span>
              </button>
            )}
            {(isRunningOrQueued || isPaused) && (
              <button
                type="button"
                onClick={() => void handleControl('cancel')}
                disabled={actionBusy !== null}
                className="min-h-[44px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#FCA5A5] bg-[#1F1216] hover:bg-[#2B171D] border border-[#4D222B] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{actionBusy === 'cancel' ? 'Cancelling...' : 'Cancel'}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Action / Blocker Alerts */}
      {actionError && (
        <div className="px-5 py-3 bg-[#1E1216] border-b border-[#4C1D24] text-xs text-[#FCA5A5]">
          {actionError}
        </div>
      )}

      {(run.blockerReason || (run.status === 'failed' && run.errorMessage)) && (
        <div className="px-5 py-3.5 bg-[#1B1318] border-b border-[#4A2229] flex items-start gap-3">
          <ShieldAlert className="w-4 h-4 text-[#F87171] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="text-xs space-y-1">
            <div className="font-semibold text-[#FCA5A5]">
              {run.status === 'blocked' ? 'Production Blocked — Action Required' : 'Stage Failure'}
            </div>
            <div className="text-[#E2E8F0]">{run.blockerReason ?? run.errorMessage}</div>
          </div>
        </div>
      )}

      {/* Navigation Sub-Tabs */}
      <div className="px-5 border-b border-[#1C2538] flex flex-wrap gap-1 bg-[#090D16]">
        {(
          [
            { id: 'pipeline', label: 'Pipeline & Storyboard' },
            { id: 'assets', label: 'Voice, Storage & Assets' },
            { id: 'preview', label: 'Video & Final Report' },
            { id: 'logs', label: `Execution Logs (${run.logs.length})` },
          ] as Array<{ id: DetailTab; label: string }>
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[44px] px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? 'border-[#3B82F6] text-[#F8FAFC]'
                  : 'border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div className="p-5 space-y-6">
        {activeTab === 'pipeline' && (
          <>
            {/* Connected Storyboard Pipeline Graph */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
                  Automated Production Stages
                </h4>
                <span className="text-xs font-mono tabular-nums text-[#64748B]">
                  Started {formatTimestamp(run.startedAt)} · Updated {formatTimestamp(run.updatedAt)}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {run.stages.map((stage, idx) => {
                  const Icon = stageIcon(stage.id);
                  const meta = jobStatusMeta(stage.status);
                  const isSelected = selectedStage?.id === stage.id;
                  const borderClass = isSelected
                    ? 'border-[#3B82F6] bg-[#111A2E]'
                    : stage.status === 'running'
                      ? 'border-[#2563EB]/70 bg-[#0F172A]'
                      : stage.status === 'completed'
                        ? 'border-[#1E3A2F] bg-[#0B141D]'
                        : stage.status === 'blocked' || stage.status === 'failed'
                          ? 'border-[#5B232B] bg-[#171119]'
                          : 'border-[#1C2538] bg-[#0A0F1A] hover:border-[#2C3A57]';

                  return (
                    <button
                      key={stage.id}
                      type="button"
                      onClick={() => setSelectedStageId(stage.id)}
                      className={`text-left p-3.5 rounded-lg border transition-colors relative cursor-pointer ${borderClass}`}
                    >
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <Icon className="w-3.5 h-3.5 text-[#8B5CF6] shrink-0" aria-hidden="true" />
                          <span className="text-xs font-semibold text-[#F1F5F9] truncate">
                            {stage.name}
                          </span>
                        </div>
                        {idx < run.stages.length - 1 && (
                          <ArrowRight
                            className="hidden xl:block w-3.5 h-3.5 text-[#334155] shrink-0"
                            aria-hidden="true"
                          />
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 mb-2">
                        <StatusText label={meta.label} tone={meta.tone} />
                        <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
                          {stage.durationMs !== null ? formatDurationMs(stage.durationMs) : '—'}
                        </span>
                      </div>

                      {stage.progressPercent !== null ? (
                        <div className="space-y-1 mb-2">
                          <div className="h-1 w-full bg-[#182235] rounded-full overflow-hidden">
                            <div
                              className="h-full bg-gradient-to-r from-[#3B82F6] to-[#8B5CF6] transition-all"
                              style={{ width: `${Math.min(100, Math.max(0, stage.progressPercent))}%` }}
                            />
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-[#93C5FD]">
                            {stage.progressPercent}%{stage.progressDetail ? ` · ${stage.progressDetail}` : ''}
                          </div>
                        </div>
                      ) : stage.status === 'running' ? (
                        <div className="text-[11px] text-[#93C5FD] mb-2">
                          {stage.progressDetail ?? 'Provider processing — progress unavailable'}
                        </div>
                      ) : null}

                      <p className="text-[11px] text-[#94A3B8] line-clamp-2">{stage.activityMessage}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Selected Stage Detail Drawer (Hairline Separated, Non-Nested) */}
            {selectedStage && (
              <div className="pt-5 border-t border-[#1C2538] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="text-sm font-semibold text-[#F8FAFC]">
                      Stage Detail: {selectedStage.name}
                    </span>
                    <StatusText
                      label={jobStatusMeta(selectedStage.status).label}
                      tone={jobStatusMeta(selectedStage.status).tone}
                    />
                  </div>
                  <div className="text-xs font-mono tabular-nums text-[#64748B]">
                    Retries: {selectedStage.retryCount}/{selectedStage.maxRetries} · Duration:{' '}
                    {formatDurationMs(selectedStage.durationMs)}
                  </div>
                </div>

                <p className="text-xs text-[#CBD5E1]">{selectedStage.activityMessage}</p>

                {selectedStage.errorDetails && (
                  <div className="p-3 rounded-lg bg-[#1A1217] border border-[#4D222B] text-xs text-[#FCA5A5]">
                    {selectedStage.errorDetails}
                  </div>
                )}

                {selectedStage.outputPreview && (
                  <div className="pt-2 space-y-2">
                    <div className="text-xs text-[#94A3B8]">
                      Output: <span className="text-[#E2E8F0]">{selectedStage.outputPreview.summary}</span>
                    </div>
                    {selectedStage.outputPreview.url && (
                      <a
                        href={selectedStage.outputPreview.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs text-[#60A5FA] hover:text-[#93C5FD]"
                      >
                        <span>Open published output URL</span>
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    )}
                    {selectedStage.outputPreview.items &&
                      selectedStage.outputPreview.items.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1">
                          {selectedStage.outputPreview.items.map((item, i) => (
                            <div
                              key={`${item.label}-${i}`}
                              className="px-3 py-2 rounded-md bg-[#090D16] border border-[#192235] text-xs"
                            >
                              <div className="text-[#64748B] truncate">{item.label}</div>
                              <div className="text-[#E2E8F0] font-mono tabular-nums truncate">
                                {item.value}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                  </div>
                )}
              </div>
            )}

            {/* Generated Storyboard & Scene Cards */}
            {run.storyboard && (
              <div className="pt-5 border-t border-[#1C2538] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
                    Generated Storyboard & Scene Plan ({run.storyboard.sceneCount} scenes)
                  </h4>
                  <span className="text-xs font-mono tabular-nums text-[#64748B]">
                    {run.storyboard.characters.length} characters · {run.storyboard.scriptLines.length}{' '}
                    script lines
                  </span>
                </div>

                <p className="text-xs text-[#CBD5E1]">{run.storyboard.synopsis}</p>

                {run.storyboard.characters.length > 0 && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-[#94A3B8]">
                    {run.storyboard.characters.map((c) => (
                      <span key={c.id}>
                        <strong className="text-[#E2E8F0]">{c.name}</strong> ({c.roleOrStyle} · Voice:{' '}
                        <span className="font-mono">{c.voiceId}</span>)
                      </span>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {run.storyboard.scenes.map((scene) => (
                    <div
                      key={scene.id}
                      className="p-3.5 rounded-lg bg-[#090D16] border border-[#192235] space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#F1F5F9] truncate">
                          Scene {scene.index}: {scene.title}
                        </span>
                        <span className="text-xs font-mono tabular-nums text-[#60A5FA] shrink-0">
                          {scene.durationSeconds.toFixed(1)}s
                        </span>
                      </div>
                      <p className="text-xs text-[#94A3B8] line-clamp-3">{scene.visualSummary}</p>
                      <div className="text-[11px] font-mono text-[#64748B] space-y-0.5">
                        <div>Camera: {scene.cameraSpec}</div>
                        <div>
                          Location: {scene.backgroundOrLocation} · Lines: {scene.dialogueCount}
                        </div>
                        {scene.sfxTags.length > 0 && <div>SFX: {scene.sfxTags.join(', ')}</div>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {activeTab === 'assets' && (
          <div className="space-y-6">
            {/* Voice Assets */}
            <div className="space-y-3">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
                Voice & Lip-Sync Assets
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-[#090D16] border border-[#192235]">
                  <div className="text-[#64748B]">Voice Clips Prepared</div>
                  <div className="text-base font-mono tabular-nums text-[#F1F5F9] mt-0.5">
                    {run.assets.voiceAssets?.length ?? 0}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#090D16] border border-[#192235]">
                  <div className="text-[#64748B]">Lip-Sync Cues Generated</div>
                  <div className="text-base font-mono tabular-nums text-[#F1F5F9] mt-0.5">
                    {run.assets.lipSyncCueCount ?? 0}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#090D16] border border-[#192235]">
                  <div className="text-[#64748B]">Compiled .sif Rig Files</div>
                  <div className="text-base font-mono tabular-nums text-[#F1F5F9] mt-0.5">
                    {run.assets.compiledSifCount ?? 0}
                  </div>
                </div>
              </div>

              {run.assets.voiceAssets && run.assets.voiceAssets.length > 0 && (
                <div className="overflow-x-auto border border-[#192235] rounded-lg">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#090D16] text-[#64748B] border-b border-[#192235]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Speaker</th>
                        <th className="px-3 py-2 font-medium">Dialogue Line</th>
                        <th className="px-3 py-2 font-medium">Model</th>
                        <th className="px-3 py-2 font-medium">Duration</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#161F30]">
                      {run.assets.voiceAssets.map((v) => (
                        <tr key={v.lineId}>
                          <td className="px-3 py-2 font-mono text-[#E2E8F0]">{v.speakerId}</td>
                          <td className="px-3 py-2 text-[#94A3B8] max-w-md truncate">
                            {v.textPreview}
                          </td>
                          <td className="px-3 py-2 font-mono text-[#64748B]">{v.modelUsed ?? '—'}</td>
                          <td className="px-3 py-2 font-mono tabular-nums text-[#CBD5E1]">
                            {v.durationSeconds.toFixed(2)}s
                          </td>
                          <td className="px-3 py-2 font-mono text-[#93C5FD]">
                            {v.cached ? 'cached' : v.status}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Cloudinary Storage Record */}
            <div className="pt-5 border-t border-[#1C2538] space-y-3">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
                Cloudinary Durable Media Storage
              </h4>
              {run.assets.cloudinary?.uploaded ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-lg bg-[#090D16] border border-[#192235] space-y-1">
                    <div className="text-[#64748B]">Cloudinary Secure URL</div>
                    <a
                      href={run.assets.cloudinary.secureUrl ?? '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-[#60A5FA] hover:underline break-all"
                    >
                      <span>{run.assets.cloudinary.secureUrl}</span>
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    </a>
                  </div>
                  <div className="p-3 rounded-lg bg-[#090D16] border border-[#192235] space-y-1 font-mono">
                    <div className="text-[#64748B]">Asset ID · Size · SHA-256</div>
                    <div className="text-[#E2E8F0] truncate">
                      {run.assets.cloudinary.assetId ?? run.assets.cloudinary.publicId} ·{' '}
                      {formatBytes(run.assets.cloudinary.sizeBytes)}
                    </div>
                    <div className="text-[#64748B] truncate">
                      {run.assets.cloudinary.checksumSha256 ?? '—'}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[#94A3B8]">
                  Not uploaded to Cloudinary yet.
                </p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'preview' && (
          <div className="space-y-6">
            {/* Final Video Preview */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
                  Verified Output Video
                </h4>
                {playableVideoUrl && (
                  <a
                    href={playableVideoUrl}
                    download={`${run.id}.mp4`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-[#E2E8F0] bg-[#141C2E] hover:bg-[#1C2740] border border-[#26334D] rounded-lg"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Download MP4</span>
                  </a>
                )}
              </div>

              {playableVideoUrl ? (
                <div className="rounded-xl overflow-hidden bg-black border border-[#1C2538]">
                  <video
                    controls
                    playsInline
                    preload="metadata"
                    src={playableVideoUrl}
                    className="w-full max-h-[420px] bg-black"
                  />
                </div>
              ) : (
                <div className="p-6 rounded-lg bg-[#090D16] border border-[#192235] flex items-center gap-3 text-xs text-[#94A3B8]">
                  <Video className="w-5 h-5 text-[#64748B] shrink-0" aria-hidden="true" />
                  <span>
                    No playable MP4 artifact is available yet. Video playback becomes active only after
                    rendering, assembly, and FFprobe stream verification succeed.
                  </span>
                </div>
              )}
            </div>

            {/* Final Completion Report */}
            <div className="pt-5 border-t border-[#1C2538] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
                  Final Production Completion Report
                </h4>
                {run.finalReport?.completed ? (
                  <StatusText label="Verified Complete" tone="success" />
                ) : (
                  <StatusText label="Pending Completion" tone="muted" />
                )}
              </div>

              {run.finalReport?.completed ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                    <div className="p-3 rounded-lg bg-[#090D16] border border-[#192235]">
                      <div className="text-[#64748B]">Quality Check</div>
                      <div className="text-[#22C55E] font-medium mt-0.5">
                        {run.finalReport.qualityCheckPassed ? 'FFprobe Passed' : 'Failed'}
                      </div>
                      <div className="text-[11px] font-mono text-[#94A3B8] mt-0.5">
                        {run.finalReport.videoCodec ?? '—'} / {run.finalReport.audioCodec ?? 'no-audio'}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-[#090D16] border border-[#192235]">
                      <div className="text-[#64748B]">Format</div>
                      <div className="text-[#F1F5F9] font-mono tabular-nums mt-0.5">
                        {run.finalReport.resolution} · {run.finalReport.fps} FPS
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-[#94A3B8] mt-0.5">
                        {run.finalReport.durationSeconds?.toFixed(2) ?? '—'}s
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-[#090D16] border border-[#192235]">
                      <div className="text-[#64748B]">Cloudinary Storage</div>
                      <div className="text-[#F1F5F9] font-medium mt-0.5">
                        {run.finalReport.cloudinaryUploaded ? 'Uploaded' : 'Not uploaded'}
                      </div>
                      {run.finalReport.cloudinaryUrl && (
                        <a
                          href={run.finalReport.cloudinaryUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] text-[#60A5FA] hover:underline truncate block mt-0.5"
                        >
                          Open Cloudinary Asset
                        </a>
                      )}
                    </div>
                    <div className="p-3 rounded-lg bg-[#090D16] border border-[#192235]">
                      <div className="text-[#64748B]">Total Elapsed Time</div>
                      <div className="text-[#F1F5F9] font-mono tabular-nums mt-0.5 flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-[#8B5CF6]" aria-hidden="true" />
                        <span>{formatDurationMs(run.finalReport.totalProductionTimeMs)}</span>
                      </div>
                      <div className="text-[11px] text-[#94A3B8] mt-0.5">
                        {formatTimestamp(run.finalReport.completedAt)}
                      </div>
                    </div>
                  </div>

                  {/* Publishing Outcomes */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div className="p-3.5 rounded-lg bg-[#090D16] border border-[#192235] space-y-1">
                      <div className="font-medium text-[#CBD5E1]">Facebook Publishing</div>
                      {!run.finalReport.facebookSelected ? (
                        <div className="text-[#64748B]">Not selected for this run.</div>
                      ) : run.finalReport.facebookResult ? (
                        <>
                          <div className="text-[#22C55E] font-mono">
                            Status: {run.finalReport.facebookResult.status}
                            {run.finalReport.facebookResult.pageName
                              ? ` · ${run.finalReport.facebookResult.pageName}`
                              : ''}
                          </div>
                          {run.finalReport.facebookResult.postUrl && (
                            <a
                              href={run.finalReport.facebookResult.postUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[#60A5FA] hover:underline"
                            >
                              <span>View Facebook Post</span>
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          )}
                        </>
                      ) : (
                        <div className="text-[#94A3B8]">Pending</div>
                      )}
                    </div>

                    <div className="p-3.5 rounded-lg bg-[#090D16] border border-[#192235] space-y-1">
                      <div className="font-medium text-[#CBD5E1]">YouTube Publishing</div>
                      {!run.finalReport.youtubeSelected ? (
                        <div className="text-[#64748B]">Not selected for this run.</div>
                      ) : run.finalReport.youtubeResult ? (
                        <>
                          <div className="text-[#22C55E] font-mono">
                            Status: {run.finalReport.youtubeResult.status}
                          </div>
                          {run.finalReport.youtubeResult.postUrl && (
                            <a
                              href={run.finalReport.youtubeResult.postUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[#60A5FA] hover:underline"
                            >
                              <span>View YouTube Video</span>
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          )}
                        </>
                      ) : (
                        <div className="text-[#94A3B8]">Pending</div>
                      )}
                    </div>
                  </div>

                  {run.finalReport.warnings.length > 0 && (
                    <div className="p-3 rounded-lg bg-[#1A1610] border border-[#4B3A1B] text-xs text-[#FCD34D] flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <div>{run.finalReport.warnings.join(' · ')}</div>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-[#94A3B8]">
                  The Final Completion Report is generated strictly after every required stage
                  completes and passes verification.
                </p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'logs' && (
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
              <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Real-Time Stage Execution Log</span>
            </div>
            <div className="max-h-[420px] overflow-y-auto rounded-lg bg-[#070A12] border border-[#192235] divide-y divide-[#121A2B] font-mono text-xs">
              {run.logs.length === 0 ? (
                <div className="p-4 text-[#64748B]">No execution logs recorded yet.</div>
              ) : (
                run.logs
                  .slice()
                  .reverse()
                  .map((entry, idx) => (
                    <div key={`${entry.timestamp}-${idx}`} className="px-3.5 py-2 flex items-start gap-3">
                      <span className="text-[#64748B] tabular-nums shrink-0">
                        {formatTimestamp(entry.timestamp)}
                      </span>
                      <span className="text-[#8B5CF6] shrink-0">{entry.stageId}</span>
                      <span
                        className={
                          entry.level === 'error'
                            ? 'text-[#FCA5A5]'
                            : entry.level === 'warn'
                              ? 'text-[#FCD34D]'
                              : 'text-[#CBD5E1]'
                        }
                      >
                        {entry.message}
                      </span>
                    </div>
                  ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
