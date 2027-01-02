import { useEffect, useMemo, useState, type SyntheticEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CloudUpload,
  Download,
  ExternalLink,
  FileCheck2,
  Loader2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Video,
  XCircle,
} from 'lucide-react';
import { api, formatBytes, formatDurationMs, formatTimestamp } from '../lib/api';
import {
  buildDestinationCards,
  buildHorizontalTimeline,
  type TimelineStepSummary,
} from '../lib/pipelineTimeline';
import {
  appendCacheBustParam,
  describeMediaElementError,
  resolveProductionVideoPreview,
} from '../lib/videoPreview';
import type { ProductionRun } from '../types';
import { EpisodeProgressTracker } from './EpisodeProgressTracker';
import { MonetizationPolicyCard } from './MonetizationPolicyCard';
import { ProductionTimeline } from './ProductionTimeline';
import { SceneSpeechifyPanel } from './SceneSpeechifyPanel';
import { StatusText, jobStatusMeta } from './StatusText';

interface ProductionDetailsViewProps {
  run: ProductionRun;
  canControl: boolean;
  sseState?: 'connecting' | 'live' | 'reconnecting' | 'idle';
  onRunUpdated: (updated: ProductionRun) => void;
}

type InspectorSubTab = 'storyboard' | 'assets' | 'report';

export function ProductionDetailsView({
  run,
  canControl,
  sseState = 'idle',
  onRunUpdated,
}: ProductionDetailsViewProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [selectedStepKey, setSelectedStepKey] = useState<TimelineStepSummary['key'] | null>(null);
  const [subTab, setSubTab] = useState<InspectorSubTab>('storyboard');
  const [logFilter, setLogFilter] = useState<'all' | 'issues'>('all');

  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showChangesForm, setShowChangesForm] = useState(false);
  const [changeNote, setChangeNote] = useState('');

  const [videoStatus, setVideoStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [videoError, setVideoError] = useState<string | null>(null);
  const [retryCounter, setRetryCounter] = useState(0);
  const [useFallbackSource, setUseFallbackSource] = useState(false);

  const isActiveRun =
    run.status === 'running' || run.status === 'queued' || run.status === 'retrying';

  // Tick elapsed timers once per second while stages are active
  useEffect(() => {
    setNowMs(Date.now());
    if (!isActiveRun) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isActiveRun, run.id, run.updatedAt]);

  const timelineSteps = useMemo(
    () => buildHorizontalTimeline(run, nowMs),
    [run, nowMs],
  );
  const destinationCards = useMemo(() => buildDestinationCards(run), [run]);

  // Default focused step: currently active, blocked/failed, awaiting approval, or final completed
  useEffect(() => {
    const active =
      timelineSteps.find((s) => s.status === 'waiting_approval') ??
      timelineSteps.find((s) => s.status === 'blocked' || s.status === 'failed') ??
      timelineSteps.find((s) => s.status === 'running' || s.status === 'retrying') ??
      timelineSteps[timelineSteps.length - 1] ??
      null;
    setSelectedStepKey(active?.key ?? null);
    setShowChangesForm(false);
    setChangeNote('');
  }, [run.id]);

  const selectedStep = useMemo(() => {
    if (selectedStepKey) {
      const exact = timelineSteps.find((s) => s.key === selectedStepKey);
      if (exact) return exact;
    }
    return (
      timelineSteps.find((s) => s.status === 'waiting_approval') ??
      timelineSteps.find((s) => s.status === 'blocked' || s.status === 'failed') ??
      timelineSteps.find((s) => s.status === 'running' || s.status === 'retrying') ??
      timelineSteps[timelineSteps.length - 1] ??
      null
    );
  }, [timelineSteps, selectedStepKey]);

  const isAwaitingOwnerApproval =
    run.assets.ownerApproval?.status === 'pending_review' && run.status === 'paused';

  const completedStages = run.stages.filter((s) => s.status === 'completed').length;
  const totalStages = run.stages.length;
  const statusMeta = isAwaitingOwnerApproval
    ? { label: 'Waiting for Owner Approval', tone: 'warning' as const }
    : jobStatusMeta(run.status);

  const isPausedManual = run.status === 'paused' && !isAwaitingOwnerApproval;
  const isRetryable =
    run.status === 'failed' || run.status === 'blocked' || run.status === 'cancelled';

  const previewState = useMemo(
    () => resolveProductionVideoPreview(run, api.getProductionVideoUrl),
    [run],
  );
  const primaryVideoUrl = previewState.kind === 'playable' ? previewState.primaryUrl : null;
  const fallbackVideoUrl = previewState.kind === 'playable' ? previewState.fallbackUrl : null;

  useEffect(() => {
    setVideoStatus('loading');
    setVideoError(null);
    setRetryCounter(0);
    setUseFallbackSource(false);
  }, [run.id, primaryVideoUrl]);

  const activeVideoBaseUrl =
    useFallbackSource && fallbackVideoUrl ? fallbackVideoUrl : primaryVideoUrl;
  const effectiveVideoSrc = activeVideoBaseUrl
    ? appendCacheBustParam(activeVideoBaseUrl, retryCounter)
    : null;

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

  const handleApprovePublishing = async () => {
    setActionBusy('approve');
    setActionError(null);
    try {
      const res = await api.approveProductionRun(run.id);
      onRunUpdated(res.run);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to approve publishing.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleCancelPublishing = async () => {
    setActionBusy('cancel_publishing');
    setActionError(null);
    try {
      const res = await api.cancelPublishing(run.id);
      onRunUpdated(res.run);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to cancel social publishing.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleRequestChanges = async () => {
    setActionBusy('request_changes');
    setActionError(null);
    try {
      const res = await api.requestProductionChanges(run.id, changeNote.trim() || undefined);
      setShowChangesForm(false);
      setChangeNote('');
      onRunUpdated(res.run);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to request production changes.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleRetryDestination = async (platform: 'facebook' | 'youtube') => {
    setActionBusy(`retry_${platform}`);
    setActionError(null);
    try {
      const res = await api.retryPublishPlatform(run.id, platform);
      onRunUpdated(res.run);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : `Unable to retry ${platform} publishing.`,
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleVideoError = async (e: SyntheticEvent<HTMLVideoElement>) => {
    const mediaErrorCode = e.currentTarget.error?.code ?? null;
    if (!useFallbackSource && fallbackVideoUrl) {
      setUseFallbackSource(true);
      setVideoStatus('loading');
      setVideoError(null);
      return;
    }

    let httpStatus: number | null = null;
    let serverMessage: string | null = null;

    if (effectiveVideoSrc && effectiveVideoSrc.startsWith('/api/')) {
      try {
        const probeRes = await fetch(effectiveVideoSrc, {
          method: 'HEAD',
          credentials: 'same-origin',
        });
        httpStatus = probeRes.status;
        if (!probeRes.ok) {
          const msgRes = await fetch(effectiveVideoSrc, {
            method: 'GET',
            headers: { Range: 'bytes=0-0' },
            credentials: 'same-origin',
          }).catch(() => null);
          if (msgRes) {
            httpStatus = msgRes.status;
            const body = (await msgRes.json().catch(() => null)) as { error?: string } | null;
            if (body?.error) serverMessage = body.error;
          }
        }
      } catch {
        // Fall back to HTMLMediaElement error code description.
      }
    }

    setVideoError(describeMediaElementError(mediaErrorCode, httpStatus, serverMessage));
    setVideoStatus('error');
  };

  const handleRetryVideo = async () => {
    setVideoStatus('loading');
    setVideoError(null);
    setUseFallbackSource(false);
    setRetryCounter((c) => c + 1);
    try {
      const latest = await api.getProductionRun(run.id);
      onRunUpdated(latest.run);
    } catch {
      // Keep incremented retry counter.
    }
  };

  const stuckSteps = timelineSteps.filter((s) => s.isStuck);
  const filteredLogs = useMemo(() => {
    const ordered = run.logs.slice().reverse();
    if (logFilter === 'issues') {
      return ordered.filter((l) => l.level === 'warn' || l.level === 'error');
    }
    return ordered;
  }, [run.logs, logFilter]);

  const totalElapsedMs = run.startedAt
    ? (run.completedAt
        ? Math.max(1, Date.parse(run.completedAt) - Date.parse(run.startedAt))
        : Math.max(0, nowMs - Date.parse(run.startedAt)))
    : null;

  return (
    <div className="bg-[#0D121E] border border-[#1C2538] rounded-xl overflow-hidden">
      {/* Top Bar: Production Header & Operational Controls */}
      <div className="px-5 py-4 border-b border-[#1C2538] flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4 bg-[#0B101B]">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="text-base lg:text-lg font-semibold text-[#F8FAFC] truncate">
              {run.title}
            </h3>
            <StatusText label={statusMeta.label} tone={statusMeta.tone} />
            {sseState !== 'idle' && (
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-mono ${
                  sseState === 'live'
                    ? 'text-[#22C55E]'
                    : sseState === 'reconnecting'
                      ? 'text-[#F59E0B]'
                      : 'text-[#64748B]'
                }`}
              >
                <Radio className="w-3 h-3" aria-hidden="true" />
                <span>
                  {sseState === 'live'
                    ? 'Live stream'
                    : sseState === 'reconnecting'
                      ? 'Reconnecting stream'
                      : 'Connecting stream'}
                </span>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-[#64748B]">
            <span>{run.id}</span>
            <span>·</span>
            <span className="text-[#94A3B8]">
              {run.mode === '2d_cartoon'
                ? '2D Cartoon (Synfig)'
                : run.assets.hybridReport
                  ? `Cinematic · ${run.assets.hybridReport.outputGenerationLabel}`
                  : `Cinematic (${run.cinematicProviderId ?? 'Hosted API'})`}
            </span>
            {run.mode === 'realistic_cinematic' && (
              <>
                <span>·</span>
                <span className="text-[#CBD5E1]">
                  {run.costKnown === false || run.estimatedCostUsd === null
                    ? 'Cost: Unknown cost'
                    : `Cost: $${(run.actualCostUsd ?? run.estimatedCostUsd).toFixed(2)}`}
                </span>
              </>
            )}
            {run.assets.hybridReport && run.assets.hybridReport.fallbackReasons.length > 0 && (
              <>
                <span>·</span>
                <span className="text-[#FCD34D]" title={run.assets.hybridReport.fallbackReasons.join(' | ')}>
                  Fallback ({run.assets.hybridReport.aiVideoShots} AI / {run.assets.hybridReport.stillMotionFallbackShots} Still)
                </span>
              </>
            )}
            {run.ttsLanguage && (
              <>
                <span>·</span>
                <span className="text-[#93C5FD]">
                  {run.ttsLanguage === 'en-US' ? 'English (en-US)' : 'Bangla (bn-BD)'}
                </span>
              </>
            )}
            <span>·</span>
            <span>
              {run.resolution} ({run.aspectRatio}) · {run.fps} FPS
            </span>
            <span>·</span>
            <span>{run.durationSeconds}s target</span>
            <span>·</span>
            <span>
              {completedStages}/{totalStages} stages
            </span>
            {totalElapsedMs !== null && (
              <>
                <span>·</span>
                <span>Elapsed {formatDurationMs(totalElapsedMs)}</span>
              </>
            )}
          </div>
        </div>

        {canControl && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isActiveRun && (
              <button
                type="button"
                onClick={() => void handleControl('pause')}
                disabled={actionBusy !== null}
                className="min-h-[40px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#E2E8F0] bg-[#141C2E] hover:bg-[#1C2740] border border-[#26334D] rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
              >
                <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{actionBusy === 'pause' ? 'Pausing...' : 'Pause'}</span>
              </button>
            )}
            {isPausedManual && (
              <button
                type="button"
                onClick={() => void handleControl('resume')}
                disabled={actionBusy !== null}
                className="min-h-[40px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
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
                className="min-h-[40px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{actionBusy === 'retry' ? 'Retrying...' : 'Retry Failed Stages'}</span>
              </button>
            )}
            {(isActiveRun || run.status === 'paused') && (
              <button
                type="button"
                onClick={() => void handleControl('cancel')}
                disabled={actionBusy !== null}
                className="min-h-[40px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#FCA5A5] bg-[#1F1216] hover:bg-[#2B171D] border border-[#4D222B] rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{actionBusy === 'cancel' ? 'Cancelling...' : 'Cancel Run'}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Horizontal Connected Pipeline Timeline */}
      <ProductionTimeline
        steps={timelineSteps}
        selectedKey={selectedStep?.key ?? null}
        onSelectStep={setSelectedStepKey}
      />

      {/* Vertical Episode Scene & Assembly Progress Tracker */}
      {run.assets.episodeProgress && (
        <EpisodeProgressTracker
          progress={run.assets.episodeProgress}
          runStatus={run.status}
          nowMs={nowMs}
        />
      )}

      {/* Advisory Monetization Policy Check & Copy-Ready Upload Metadata */}
      {run.assets.policyReport && (
        <MonetizationPolicyCard
          runId={run.id}
          report={run.assets.policyReport}
          hasSubtitles={Boolean(run.assets.subtitles?.srtContent || run.assets.subtitleSidecarPath)}
          subtitleTimingSource={run.assets.subtitles?.timingSource}
          postProcessWarnings={run.assets.postProcessWarnings}
        />
      )}

      {/* Alerts: Action Errors, Blockers, or Possible Stuck Stage Warnings */}
      {actionError && (
        <div className="px-5 py-3 bg-[#1E1216] border-b border-[#4C1D24] text-xs text-[#FCA5A5]">
          {actionError}
        </div>
      )}

      {(() => {
        const rawAlert = run.blockerReason ?? (run.status === 'failed' ? run.errorMessage : null);
        if (!rawAlert) return null;
        const isVoiceMithiBlocker = /mithi|no eligible mithi voice model|voice automation paused/i.test(rawAlert);
        if (isVoiceMithiBlocker && run.status !== 'failed') return null;
        const displayMessage = isVoiceMithiBlocker
          ? 'Voice generation failed. Please retry.'
          : rawAlert;
        return (
          <div className="px-5 py-3.5 bg-[#1B1318] border-b border-[#4A2229] flex items-start gap-3">
            <ShieldAlert className="w-4 h-4 text-[#F87171] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="text-xs space-y-1">
              <div className="font-semibold text-[#FCA5A5]">
                {run.status === 'blocked' && !isVoiceMithiBlocker
                  ? 'Production Blocked — Action Required'
                  : 'Stage Failure'}
              </div>
              <div className="text-[#E2E8F0]">{displayMessage}</div>
            </div>
          </div>
        );
      })()}

      {stuckSteps.length > 0 && (
        <div className="px-5 py-3 bg-[#1C160C] border-b border-[#5B4218] flex items-start gap-3">
          <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="text-xs space-y-0.5">
            <div className="font-semibold text-[#FDE68A]">
              Possible Stuck Stage Detected ({stuckSteps[0].title})
            </div>
            <div className="text-[#FDE68A]/80">
              {stuckSteps[0].stuckReason ?? 'No recent backend heartbeat detected. Inspect logs or retry stage.'}
            </div>
          </div>
        </div>
      )}

      {/* Main Split Workspace: Main Area (8 cols) + Side Panel (4 cols) */}
      <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT MAIN AREA */}
        <div className="lg:col-span-8 space-y-5 min-w-0">
          {/* Video Preview & Owner Approval Section */}
          <section className="rounded-lg bg-[#090D16] border border-[#1C2538] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1C2538] flex flex-wrap items-center justify-between gap-2 bg-[#0B101B]">
              <div className="flex items-center gap-2">
                <Video className="w-4 h-4 text-[#3B82F6]" aria-hidden="true" />
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[#E2E8F0]">
                  {isAwaitingOwnerApproval
                    ? 'Video Preview & Owner Approval Required'
                    : 'Verified Video Preview'}
                </h4>
              </div>
              <div className="flex items-center gap-3">
                {run.assets.videoProbe?.valid && (
                  <StatusText label="FFprobe Verified MP4" tone="success" />
                )}
                {activeVideoBaseUrl && (
                  <a
                    href={activeVideoBaseUrl}
                    download={`${run.id}.mp4`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[34px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-[#E2E8F0] bg-[#141C2E] hover:bg-[#1C2740] border border-[#26334D] rounded-lg whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Download Video</span>
                  </a>
                )}
              </div>
            </div>

            <div className="p-4 space-y-4">
              {previewState.kind === 'playable' && effectiveVideoSrc ? (
                videoStatus === 'error' ? (
                  <div className="p-5 rounded-lg bg-[#171119] border border-[#5B232B] space-y-3 text-xs">
                    <div className="flex items-start gap-3">
                      <AlertTriangle className="w-5 h-5 text-[#F87171] shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="space-y-1">
                        <div className="font-semibold text-[#FCA5A5]">
                          Video preview could not load
                        </div>
                        <p className="text-[#E2E8F0]">
                          {videoError ?? 'Unable to load or decode this MP4 video stream.'}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pl-8">
                      <button
                        type="button"
                        onClick={() => void handleRetryVideo()}
                        className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Retry Video</span>
                      </button>
                      {activeVideoBaseUrl && (
                        <a
                          href={activeVideoBaseUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-[#93C5FD] bg-[#141C2E] hover:bg-[#1C2740] border border-[#26334D] rounded-lg"
                        >
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Open Direct Video URL</span>
                        </a>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg overflow-hidden bg-[#060910] border border-[#1C2538]">
                    {videoStatus === 'loading' && (
                      <div className="px-4 py-2 bg-[#0D1526] border-b border-[#1C2538] flex items-center gap-2 text-xs text-[#93C5FD]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                        <span>Loading verified MP4 stream...</span>
                      </div>
                    )}
                    <video
                      key={`${run.id}:${effectiveVideoSrc}`}
                      controls
                      playsInline
                      preload="auto"
                      src={effectiveVideoSrc}
                      onLoadedMetadata={() => setVideoError(null)}
                      onLoadedData={() => {
                        setVideoError(null);
                        setVideoStatus('ready');
                      }}
                      onCanPlay={() => {
                        setVideoError(null);
                        setVideoStatus('ready');
                      }}
                      onError={(e) => {
                        void handleVideoError(e);
                      }}
                      className="w-full max-h-[420px] bg-[#060910]"
                    />
                  </div>
                )
              ) : previewState.kind === 'rendering' ? (
                <div className="p-5 rounded-lg bg-[#0B111E] border border-[#1E3354] flex items-start gap-3 text-xs">
                  <Loader2 className="w-5 h-5 text-[#60A5FA] animate-spin shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-1">
                    <div className="font-semibold text-[#E2E8F0]">
                      Rendering &amp; Verification in Progress — {previewState.stageName}
                    </div>
                    <p className="text-[#94A3B8]">{previewState.activityMessage}</p>
                    {previewState.progressDetail && (
                      <div className="font-mono tabular-nums text-[#93C5FD]">
                        {previewState.progressDetail}
                      </div>
                    )}
                  </div>
                </div>
              ) : previewState.kind === 'failed' || previewState.kind === 'unavailable_ephemeral' ? (
                <div className="p-5 rounded-lg bg-[#161117] border border-[#4D222B] flex items-start gap-3 text-xs">
                  <ShieldAlert className="w-5 h-5 text-[#F87171] shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-1">
                    <div className="font-semibold text-[#FCA5A5]">
                      {previewState.kind === 'failed'
                        ? `Video Unavailable (${previewState.statusLabel})`
                        : 'Video Unavailable on Ephemeral Server Storage'}
                    </div>
                    <p className="text-[#CBD5E1]">{previewState.message}</p>
                  </div>
                </div>
              ) : (
                <div className="p-5 rounded-lg bg-[#0B101B] border border-[#192235] flex items-center gap-3 text-xs text-[#94A3B8]">
                  <Video className="w-5 h-5 text-[#64748B] shrink-0" aria-hidden="true" />
                  <span>
                    {previewState.kind === 'empty'
                      ? previewState.message
                      : 'Video preview activates automatically once rendering, audio mixing, FFmpeg assembly, and FFprobe verification complete.'}
                  </span>
                </div>
              )}

              {/* Verified Video Spec Strip */}
              {run.assets.videoProbe?.valid && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
                  <div className="px-3 py-2 rounded-md bg-[#0B101B] border border-[#192235]">
                    <div className="text-[11px] font-sans text-[#64748B]">Duration</div>
                    <div className="text-[#E2E8F0] mt-0.5">
                      {run.assets.videoProbe.durationSeconds?.toFixed(2) ?? run.durationSeconds}s
                    </div>
                  </div>
                  <div className="px-3 py-2 rounded-md bg-[#0B101B] border border-[#192235]">
                    <div className="text-[11px] font-sans text-[#64748B]">Resolution &amp; Aspect</div>
                    <div className="text-[#E2E8F0] mt-0.5">
                      {run.assets.videoProbe.width}x{run.assets.videoProbe.height} ({run.aspectRatio})
                    </div>
                  </div>
                  <div className="px-3 py-2 rounded-md bg-[#0B101B] border border-[#192235]">
                    <div className="text-[11px] font-sans text-[#64748B]">Streams</div>
                    <div className="text-[#E2E8F0] mt-0.5">
                      {run.assets.videoProbe.videoCodec ?? 'h264'} /{' '}
                      {run.assets.videoProbe.audioCodec ?? 'no-audio'}
                    </div>
                  </div>
                  <div className="px-3 py-2 rounded-md bg-[#0B101B] border border-[#192235]">
                    <div className="text-[11px] font-sans text-[#64748B]">Cloudinary Size</div>
                    <div className="text-[#E2E8F0] mt-0.5">
                      {run.assets.cloudinary?.sizeBytes
                        ? formatBytes(run.assets.cloudinary.sizeBytes)
                        : 'Pending upload'}
                    </div>
                  </div>
                </div>
              )}

              {/* Owner Approval Gate Controls */}
              {isAwaitingOwnerApproval && (
                <div className="p-4 rounded-lg bg-[#15120B] border border-[#6B4F14] space-y-3">
                  <div className="flex items-start gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="text-xs space-y-1">
                      <div className="font-semibold text-[#FDE68A]">
                        Owner Video Review &amp; Publishing Approval Required
                      </div>
                      <p className="text-[#CBD5E1]">
                        Review the verified MP4 video above before posting to{' '}
                        {destinationCards.map((c) => c.label).join(' and ')}. Social uploads remain
                        paused until you explicitly approve.
                      </p>
                    </div>
                  </div>

                  {canControl ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleApprovePublishing()}
                          disabled={actionBusy !== null}
                          className="min-h-[42px] px-4 py-2 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
                        >
                          <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                          <span>
                            {actionBusy === 'approve'
                              ? 'Approving...'
                              : 'Approve & Continue Publishing'}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setShowChangesForm((v) => !v)}
                          disabled={actionBusy !== null}
                          className="min-h-[42px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#E2E8F0] bg-[#141C2E] hover:bg-[#1C2740] border border-[#26334D] rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Request Changes / Retry Production</span>
                        </button>

                        {activeVideoBaseUrl && (
                          <a
                            href={activeVideoBaseUrl}
                            download={`${run.id}.mp4`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[42px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#E2E8F0] bg-[#141C2E] hover:bg-[#1C2740] border border-[#26334D] rounded-lg whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Download Video</span>
                          </a>
                        )}

                        <button
                          type="button"
                          onClick={() => void handleCancelPublishing()}
                          disabled={actionBusy !== null}
                          className="min-h-[42px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#FCA5A5] bg-[#1F1216] hover:bg-[#2B171D] border border-[#4D222B] rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>
                            {actionBusy === 'cancel_publishing'
                              ? 'Cancelling...'
                              : 'Cancel Publishing'}
                          </span>
                        </button>
                      </div>

                      {showChangesForm && (
                        <div className="p-3 rounded-lg bg-[#090D16] border border-[#26334D] space-y-2.5">
                          <label htmlFor="owner-change-note" className="block text-xs text-[#CBD5E1]">
                            Revision Instructions (optional — appended cleanly for re-generation)
                          </label>
                          <textarea
                            id="owner-change-note"
                            rows={2}
                            value={changeNote}
                            onChange={(e) => setChangeNote(e.target.value)}
                            placeholder="Example: Brighten Scene 2 lighting and shorten dialogue pacing."
                            className="w-full px-3 py-2 bg-[#0D121E] border border-[#1E2940] rounded-lg text-xs text-[#F8FAFC]"
                          />
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleRequestChanges()}
                              disabled={actionBusy !== null}
                              className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg whitespace-nowrap cursor-pointer disabled:opacity-50"
                            >
                              {actionBusy === 'request_changes'
                                ? 'Restarting Production...'
                                : 'Confirm & Restart Production'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowChangesForm(false)}
                              className="min-h-[38px] px-3 py-1.5 text-xs text-[#94A3B8] hover:text-[#E2E8F0] cursor-pointer"
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-xs text-[#94A3B8]">
                      Viewer role: an operator or administrator must approve publishing.
                    </div>
                  )}
                </div>
              )}

              {run.assets.ownerApproval?.status === 'approved' && (
                <div className="px-3.5 py-2.5 rounded-lg bg-[#0B1715] border border-[#1F4D36] text-xs text-[#86EFAC] flex items-center justify-between gap-2">
                  <span>
                    {run.assets.ownerApproval.mode === 'auto_policy'
                      ? 'Authorized auto-approval policy enabled for social publishing.'
                      : 'Owner approved verified MP4 for social publishing.'}
                  </span>
                  <span className="font-mono tabular-nums text-[#4ADE80]">
                    {formatTimestamp(run.assets.ownerApproval.decidedAt)}
                  </span>
                </div>
              )}

              {run.assets.ownerApproval?.status === 'publishing_cancelled' && (
                <div className="px-3.5 py-2.5 rounded-lg bg-[#0F1522] border border-[#26334D] text-xs text-[#CBD5E1] flex items-center justify-between gap-2">
                  <span>Social publishing cancelled by owner — verified MP4 preserved on Cloudinary.</span>
                  <span className="font-mono tabular-nums text-[#94A3B8]">
                    {formatTimestamp(run.assets.ownerApproval.decidedAt)}
                  </span>
                </div>
              )}
            </div>
          </section>

          {/* Active / Selected Stage Inspector */}
          {selectedStep && (
            <section className="rounded-lg bg-[#090D16] border border-[#1C2538] overflow-hidden">
              <div className="px-4 py-3 border-b border-[#1C2538] flex flex-wrap items-center justify-between gap-2 bg-[#0B101B]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-xs font-mono tabular-nums text-[#64748B]">
                    STEP {String(selectedStep.index).padStart(2, '0')}
                  </span>
                  <h4 className="text-sm font-semibold text-[#F8FAFC] truncate">
                    {selectedStep.title}
                  </h4>
                  <StatusText
                    label={selectedStep.isStuck ? 'Possible Stall' : selectedStep.statusLabel}
                    tone={
                      selectedStep.isStuck
                        ? 'error'
                        : jobStatusMeta(selectedStep.status).tone
                    }
                  />
                </div>
                <span className="text-xs font-mono tabular-nums text-[#64748B]">
                  Retries: {selectedStep.retryCount}/{selectedStep.maxRetries}
                </span>
              </div>

              <div className="p-4 space-y-4">
                {/* Real Progress / Unmeasurable Progress */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-[#CBD5E1]">{selectedStep.activityMessage}</span>
                    <span className="font-mono tabular-nums text-[#93C5FD] shrink-0">
                      {selectedStep.progressText}
                    </span>
                  </div>
                  {selectedStep.progressPercent !== null && (
                    <div className="h-1 w-full bg-[#182235] rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          selectedStep.status === 'completed'
                            ? 'bg-[#22C55E]'
                            : selectedStep.status === 'failed' || selectedStep.status === 'blocked'
                              ? 'bg-[#EF4444]'
                              : 'bg-[#3B82F6]'
                        }`}
                        style={{
                          width: `${Math.min(100, Math.max(0, selectedStep.progressPercent))}%`,
                        }}
                      />
                    </div>
                  )}
                </div>

                {/* Timing & Heartbeat Telemetry */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
                  <div className="px-3 py-2 rounded-md bg-[#0B101B] border border-[#192235]">
                    <div className="text-[11px] font-sans text-[#64748B]">Started</div>
                    <div className="text-[#CBD5E1] mt-0.5">
                      {selectedStep.startedAt ? formatTimestamp(selectedStep.startedAt) : '—'}
                    </div>
                  </div>
                  <div className="px-3 py-2 rounded-md bg-[#0B101B] border border-[#192235]">
                    <div className="text-[11px] font-sans text-[#64748B]">Last Heartbeat</div>
                    <div className="text-[#CBD5E1] mt-0.5">
                      {selectedStep.lastActivityAt
                        ? selectedStep.heartbeatAgeMs !== null
                          ? `${formatDurationMs(selectedStep.heartbeatAgeMs)} ago`
                          : formatTimestamp(selectedStep.lastActivityAt)
                        : '—'}
                    </div>
                  </div>
                  <div className="px-3 py-2 rounded-md bg-[#0B101B] border border-[#192235]">
                    <div className="text-[11px] font-sans text-[#64748B]">Elapsed</div>
                    <div className="text-[#CBD5E1] mt-0.5">
                      {selectedStep.elapsedMs !== null
                        ? formatDurationMs(selectedStep.elapsedMs)
                        : '—'}
                    </div>
                  </div>
                  <div className="px-3 py-2 rounded-md bg-[#0B101B] border border-[#192235]">
                    <div className="text-[11px] font-sans text-[#64748B]">Expected Window</div>
                    <div className="text-[#CBD5E1] mt-0.5">
                      {selectedStep.expectedDurationMs
                        ? formatDurationMs(selectedStep.expectedDurationMs)
                        : 'Manual gate'}
                    </div>
                  </div>
                </div>

                {selectedStep.isSlowActive && !selectedStep.isStuck && (
                  <div className="p-3 rounded-lg bg-[#16130A] border border-[#5C4416] text-xs text-[#FDE68A]">
                    Running longer than initial estimate, but active backend heartbeats confirm work
                    is still progressing.
                  </div>
                )}

                {selectedStep.isStuck && (
                  <div className="p-3 rounded-lg bg-[#1A1015] border border-[#5B232B] text-xs text-[#FCA5A5]">
                    {selectedStep.stuckReason}
                  </div>
                )}

                {selectedStep.errorDetails && (
                  <div className="p-3 rounded-lg bg-[#1A1217] border border-[#4D222B] text-xs text-[#FCA5A5]">
                    {selectedStep.errorDetails}
                  </div>
                )}

                {/* Underlying Granular Stages Table */}
                {selectedStep.stages.length > 0 && (
                  <div className="overflow-x-auto border border-[#192235] rounded-lg">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#0B101B] text-[#64748B] border-b border-[#192235]">
                        <tr>
                          <th className="px-3 py-2 font-medium">Sub-Stage</th>
                          <th className="px-3 py-2 font-medium">Status</th>
                          <th className="px-3 py-2 font-medium">Elapsed</th>
                          <th className="px-3 py-2 font-medium">Activity</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#141D2F]">
                        {selectedStep.stages.map((st) => {
                          const stMeta =
                            st.id === 'owner_approval' &&
                            run.assets.ownerApproval?.status === 'pending_review'
                              ? { label: 'Waiting for Approval', tone: 'warning' as const }
                              : jobStatusMeta(st.status);
                          const stElapsed =
                            st.durationMs !== null
                              ? st.durationMs
                              : st.startedAt && (st.status === 'running' || st.status === 'retrying')
                                ? Math.max(0, nowMs - Date.parse(st.startedAt))
                                : null;

                          return (
                            <tr key={st.id}>
                              <td className="px-3 py-2 font-medium text-[#E2E8F0] whitespace-nowrap">
                                {st.name}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap">
                                <StatusText label={stMeta.label} tone={stMeta.tone} />
                              </td>
                              <td className="px-3 py-2 font-mono tabular-nums text-[#94A3B8] whitespace-nowrap">
                                {stElapsed !== null ? formatDurationMs(stElapsed) : '—'}
                              </td>
                              <td className="px-3 py-2 text-[#94A3B8] max-w-md truncate">
                                {st.activityMessage}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {selectedStep.primaryStage?.outputPreview && (
                  <div className="pt-1 space-y-2 text-xs">
                    <div className="text-[#94A3B8]">
                      Output:{' '}
                      <span className="text-[#E2E8F0]">
                        {selectedStep.primaryStage.outputPreview.summary}
                      </span>
                    </div>
                    {selectedStep.primaryStage.outputPreview.url && (
                      <a
                        href={selectedStep.primaryStage.outputPreview.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-[#60A5FA] hover:underline"
                      >
                        <span>Open output resource</span>
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Detailed Production Artifacts Switcher: Storyboard / Voice & Assets / Final Report */}
          <section className="rounded-lg bg-[#090D16] border border-[#1C2538] overflow-hidden">
            <div className="px-4 border-b border-[#1C2538] flex flex-wrap gap-1 bg-[#0B101B]">
              {(
                [
                  { id: 'storyboard', label: 'Storyboard & Script' },
                  { id: 'assets', label: 'Voice, Lip-Sync & Assets' },
                  { id: 'report', label: 'Final Production Report' },
                ] as Array<{ id: InspectorSubTab; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSubTab(tab.id)}
                  className={`min-h-[42px] px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                    subTab === tab.id
                      ? 'border-[#3B82F6] text-[#F8FAFC]'
                      : 'border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="p-4">
              {subTab === 'storyboard' && (
                <div className="space-y-4">
                  {run.storyboard ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[#E2E8F0]">
                          {run.storyboard.sceneCount} scenes · {run.storyboard.characters.length}{' '}
                          characters · {run.storyboard.scriptLines.length} script cues
                        </span>
                      </div>
                      <p className="text-xs text-[#CBD5E1]">{run.storyboard.synopsis}</p>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {run.storyboard.scenes.map((scene) => (
                          <div
                            key={scene.id}
                            className="p-3 rounded-lg bg-[#0B101B] border border-[#192235] space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-[#F1F5F9] truncate">
                                Scene {scene.index}: {scene.title}
                              </span>
                              <span className="text-xs font-mono tabular-nums text-[#60A5FA] shrink-0">
                                {scene.durationSeconds.toFixed(1)}s
                              </span>
                            </div>
                            <p className="text-xs text-[#94A3B8] line-clamp-3">
                              {scene.visualSummary}
                            </p>
                            <div className="text-[11px] font-mono text-[#64748B]">
                              {scene.cameraSpec} · {scene.backgroundOrLocation}
                            </div>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="text-xs text-[#94A3B8]">
                      Storyboard and script details populate automatically after story planning completes.
                    </p>
                  )}
                </div>
              )}

              {subTab === 'assets' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div className="p-3 rounded-lg bg-[#0B101B] border border-[#192235]">
                      <div className="text-[#64748B]">Voice Clips</div>
                      <div className="text-base font-mono tabular-nums text-[#F1F5F9] mt-0.5">
                        {run.assets.voiceAssets?.length ?? 0}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-[#0B101B] border border-[#192235]">
                      <div className="text-[#64748B]">Lip-Sync Visemes</div>
                      <div className="text-base font-mono tabular-nums text-[#F1F5F9] mt-0.5">
                        {run.assets.lipSyncCueCount ?? 0}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-[#0B101B] border border-[#192235]">
                      <div className="text-[#64748B]">Compiled .sif Rigs</div>
                      <div className="text-base font-mono tabular-nums text-[#F1F5F9] mt-0.5">
                        {run.assets.compiledSifCount ?? 0}
                      </div>
                    </div>
                  </div>

                  {run.assets.characterReferences && run.assets.characterReferences.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold text-[#E2E8F0]">Character Identity References</h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                        {run.assets.characterReferences.map((cr) => (
                          <div
                            key={cr.characterId}
                            className="p-2.5 rounded-lg bg-[#0B101B] border border-[#192235] flex items-center gap-2.5"
                          >
                            {cr.secureUrl ? (
                              <img
                                src={cr.secureUrl}
                                alt={cr.characterName}
                                className="w-10 h-10 rounded object-cover border border-[#243047] shrink-0"
                              />
                            ) : (
                              <div className="w-10 h-10 rounded bg-[#111827] border border-[#243047] flex items-center justify-center text-[10px] text-[#64748B] shrink-0">
                                TXT
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="font-medium text-[#F1F5F9] truncate">{cr.characterName}</div>
                              <div className="text-[11px] text-[#64748B] font-mono truncate">
                                {cr.approved ? `Ref ${cr.referenceId}` : 'Text anchor only'}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {run.assets.sceneImages && run.assets.sceneImages.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold text-[#E2E8F0]">
                        FLUX Scene Images ({run.assets.sceneImages.length})
                      </h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                        {run.assets.sceneImages.map((img) => (
                          <div
                            key={img.shotId}
                            className="rounded-lg bg-[#0B101B] border border-[#192235] overflow-hidden flex flex-col"
                          >
                            {img.secureUrl ? (
                              <div className="aspect-video bg-[#070A12] overflow-hidden">
                                <img
                                  src={img.secureUrl}
                                  alt={`Shot ${img.shotId}`}
                                  className="w-full h-full object-cover"
                                />
                              </div>
                            ) : (
                              <div className="aspect-video bg-[#070A12] flex items-center justify-center p-3 text-center text-[11px] text-[#FCA5A5]">
                                {img.error ?? img.status}
                              </div>
                            )}
                            <div className="p-2.5 space-y-1">
                              <div className="flex items-center justify-between gap-2 font-mono">
                                <span className="text-[#E2E8F0]">{img.shotId}</span>
                                <span className="text-[11px] text-[#93C5FD]">{img.status}</span>
                              </div>
                              <div className="text-[11px] text-[#64748B] font-mono">
                                {img.width}x{img.height} · {img.referenceIdsUsed.length} ref(s)
                              </div>
                              {img.error && img.secureUrl && (
                                <div className="text-[11px] text-[#FCA5A5] truncate" title={img.error}>
                                  {img.error}
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {run.assets.movementPlan && run.assets.movementPlan.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold text-[#E2E8F0]">
                        Cinematic Movement Plan ({run.assets.movementPlan.length})
                      </h4>
                      <div className="overflow-x-auto border border-[#192235] rounded-lg">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#0B101B] text-[#64748B] border-b border-[#192235]">
                            <tr>
                              <th className="px-3 py-2 font-medium">Shot</th>
                              <th className="px-3 py-2 font-medium">Motion Profile</th>
                              <th className="px-3 py-2 font-medium">Transition</th>
                              <th className="px-3 py-2 font-medium">Mode</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#161F30]">
                            {run.assets.movementPlan.map((m) => (
                              <tr key={m.shotId}>
                                <td className="px-3 py-2 font-mono text-[#E2E8F0]">{m.shotId}</td>
                                <td className="px-3 py-2 text-[#CBD5E1]">{m.profileLabel}</td>
                                <td className="px-3 py-2 text-[#94A3B8]">
                                  {m.transitionOut} ({m.transitionDurationSeconds}s)
                                </td>
                                <td className="px-3 py-2 text-[11px] text-[#93C5FD]" title={m.parallaxHonestyNote}>
                                  {m.parallaxMode === 'layered_parallax' ? 'Layered Parallax' : 'Ken Burns (flat)'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {run.assets.qualityReport && (
                    <div className="p-3 rounded-lg bg-[#0B101B] border border-[#192235] space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-xs font-semibold text-[#E2E8F0]">
                          Automated Quality Control
                        </h4>
                        <span
                          className={`text-[11px] font-medium ${
                            run.assets.qualityReport.passed ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'
                          }`}
                        >
                          {run.assets.qualityReport.passed ? 'PASSED' : 'FAILED'}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#94A3B8]">{run.assets.qualityReport.summary}</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                        {run.assets.qualityReport.checks.map((c, idx) => (
                          <div
                            key={`${c.category}-${c.name}-${idx}`}
                            className="flex items-start gap-2 text-[#CBD5E1]"
                          >
                            <span className={c.passed ? 'text-[#34D399]' : 'text-[#F87171]'}>
                              {c.passed ? '✓' : '✕'}
                            </span>
                            <span>
                              <strong className="text-[#E2E8F0]">{c.name}:</strong> {c.detail}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <SceneSpeechifyPanel run={run} />

                  {run.assets.voiceAssets && run.assets.voiceAssets.length > 0 && (
                    <div className="overflow-x-auto border border-[#192235] rounded-lg">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#0B101B] text-[#64748B] border-b border-[#192235]">
                          <tr>
                            <th className="px-3 py-2 font-medium">Speaker</th>
                            <th className="px-3 py-2 font-medium">Voice / Lang</th>
                            <th className="px-3 py-2 font-medium">Dialogue</th>
                            <th className="px-3 py-2 font-medium">Duration</th>
                            <th className="px-3 py-2 font-medium">Cache</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#161F30]">
                          {run.assets.voiceAssets.map((v) => (
                            <tr key={v.lineId}>
                              <td className="px-3 py-2 font-mono text-[#E2E8F0]">{v.speakerId}</td>
                              <td className="px-3 py-2 font-mono text-[#CBD5E1] whitespace-nowrap">
                                {v.voiceId ?? '—'} · {v.language ?? run.ttsLanguage ?? '—'}
                              </td>
                              <td className="px-3 py-2 text-[#94A3B8] max-w-sm truncate">
                                {v.textPreview}
                              </td>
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
              )}

              {subTab === 'report' && (
                <div className="space-y-4">
                  {run.finalReport?.completed ? (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div className="p-3 rounded-lg bg-[#0B101B] border border-[#192235]">
                          <div className="text-[#64748B]">Quality Check</div>
                          <div className="text-[#22C55E] font-medium mt-0.5">
                            {run.finalReport.qualityCheckPassed ? 'FFprobe Passed' : 'Failed'}
                          </div>
                        </div>
                        <div className="p-3 rounded-lg bg-[#0B101B] border border-[#192235]">
                          <div className="text-[#64748B]">Format</div>
                          <div className="text-[#F1F5F9] font-mono tabular-nums mt-0.5">
                            {run.finalReport.resolution} · {run.finalReport.fps} FPS
                          </div>
                        </div>
                        <div className="p-3 rounded-lg bg-[#0B101B] border border-[#192235]">
                          <div className="text-[#64748B]">Cloudinary</div>
                          <div className="text-[#F1F5F9] font-medium mt-0.5">
                            {run.finalReport.cloudinaryUploaded ? 'Uploaded' : 'Not uploaded'}
                          </div>
                        </div>
                        <div className="p-3 rounded-lg bg-[#0B101B] border border-[#192235]">
                          <div className="text-[#64748B]">Total Time</div>
                          <div className="text-[#F1F5F9] font-mono tabular-nums mt-0.5 flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5 text-[#60A5FA]" aria-hidden="true" />
                            <span>{formatDurationMs(run.finalReport.totalProductionTimeMs)}</span>
                          </div>
                        </div>
                      </div>
                      {run.finalReport.warnings.length > 0 && (
                        <div className="p-3 rounded-lg bg-[#1A1610] border border-[#4B3A1B] text-xs text-[#FCD34D]">
                          {run.finalReport.warnings.join(' · ')}
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="text-xs text-[#94A3B8]">
                      The Final Production Report is generated only after every required stage in this
                      workflow completes and passes verification.
                    </p>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* RIGHT SIDE PANEL */}
        <aside className="lg:col-span-4 space-y-4">
          {/* Independent Publishing Destinations */}
          <section className="rounded-lg bg-[#090D16] border border-[#1C2538] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1C2538] flex items-center justify-between gap-2 bg-[#0B101B]">
              <div className="flex items-center gap-2">
                <Share2 className="w-4 h-4 text-[#3B82F6]" aria-hidden="true" />
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[#E2E8F0]">
                  Publishing Destinations
                </h4>
              </div>
              <span className="text-[11px] font-mono text-[#64748B]">
                {destinationCards.length} target{destinationCards.length === 1 ? '' : 's'}
              </span>
            </div>

            <div className="p-4 space-y-3">
              {destinationCards.length === 0 ? (
                <p className="text-xs text-[#94A3B8]">
                  Cloudinary durable storage only — no social publishing destinations configured for
                  this run.
                </p>
              ) : (
                destinationCards.map((card) => (
                  <div
                    key={card.key}
                    className="p-3.5 rounded-lg bg-[#0B101B] border border-[#192235] space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-[#F1F5F9]">{card.label}</div>
                        <div className="text-[11px] text-[#64748B]">{card.sublabel}</div>
                      </div>
                      <StatusText label={card.statusLabel} tone={card.tone} />
                    </div>

                    {card.postUrl && (
                      <a
                        href={card.postUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs text-[#60A5FA] hover:underline break-all"
                      >
                        <span>View published post</span>
                        <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                      </a>
                    )}

                    {card.error && (
                      <div className="p-2 rounded bg-[#1A1015] border border-[#4D222B] text-[11px] text-[#FCA5A5]">
                        {card.error}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1 text-[11px] font-mono tabular-nums text-[#64748B]">
                      <span>Attempts: {card.attempts}</span>
                      {card.publishedAt && <span>{formatTimestamp(card.publishedAt)}</span>}
                    </div>

                    {canControl && card.canRetry && (
                      <button
                        type="button"
                        onClick={() => void handleRetryDestination(card.key)}
                        disabled={actionBusy !== null}
                        className="w-full min-h-[38px] px-3 py-1.5 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {actionBusy === `retry_${card.key}`
                            ? `Retrying ${card.key === 'facebook' ? 'Facebook' : 'YouTube'}...`
                            : `Retry ${card.key === 'facebook' ? 'Facebook' : 'YouTube'} Only`}
                        </span>
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Production Details */}
          <section className="rounded-lg bg-[#090D16] border border-[#1C2538] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1C2538] flex items-center gap-2 bg-[#0B101B]">
              <FileCheck2 className="w-4 h-4 text-[#94A3B8]" aria-hidden="true" />
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[#E2E8F0]">
                Production Details
              </h4>
            </div>
            <div className="p-4 space-y-2.5 text-xs">
              <div>
                <div className="text-[#64748B] mb-0.5">Prompt</div>
                <p className="text-[#CBD5E1] whitespace-pre-wrap break-words line-clamp-4">
                  {run.prompt}
                </p>
              </div>
              <div className="pt-2 border-t border-[#141D2F] flex justify-between gap-2">
                <span className="text-[#64748B]">Approval Policy</span>
                <span className="text-[#E2E8F0] text-right">
                  {run.destinations.length === 0
                    ? 'Storage only'
                    : run.publishConfig.autoApprovePublishing
                      ? 'Auto-approve policy'
                      : 'Manual owner review'}
                </span>
              </div>
              <div className="flex justify-between gap-2 font-mono tabular-nums">
                <span className="font-sans text-[#64748B]">Started</span>
                <span className="text-[#CBD5E1]">{formatTimestamp(run.startedAt)}</span>
              </div>
              <div className="flex justify-between gap-2 font-mono tabular-nums">
                <span className="font-sans text-[#64748B]">Last Updated</span>
                <span className="text-[#CBD5E1]">{formatTimestamp(run.updatedAt)}</span>
              </div>
            </div>
          </section>

          {/* Media & Cloudinary Storage */}
          <section className="rounded-lg bg-[#090D16] border border-[#1C2538] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1C2538] flex items-center gap-2 bg-[#0B101B]">
              <CloudUpload className="w-4 h-4 text-[#94A3B8]" aria-hidden="true" />
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[#E2E8F0]">
                Media &amp; Storage
              </h4>
            </div>
            <div className="p-4 space-y-2.5 text-xs">
              {run.assets.cloudinary?.uploaded ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#64748B]">Cloudinary</span>
                    <StatusText label="Uploaded & Verified" tone="success" />
                  </div>
                  <div className="font-mono tabular-nums text-[#CBD5E1] truncate">
                    ID: {run.assets.cloudinary.assetId ?? run.assets.cloudinary.publicId}
                  </div>
                  <div className="font-mono tabular-nums text-[#94A3B8]">
                    Size: {formatBytes(run.assets.cloudinary.sizeBytes)}
                  </div>
                  {run.assets.cloudinary.checksumSha256 && (
                    <div className="font-mono text-[11px] text-[#64748B] truncate">
                      SHA-256: {run.assets.cloudinary.checksumSha256}
                    </div>
                  )}
                  {run.assets.cloudinary.secureUrl && (
                    <a
                      href={run.assets.cloudinary.secureUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-[#60A5FA] hover:underline"
                    >
                      <span>Open Cloudinary MP4</span>
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    </a>
                  )}
                </>
              ) : (
                <p className="text-[#94A3B8]">
                  Cloudinary upload completes automatically after FFprobe verification passes.
                </p>
              )}
            </div>
          </section>
        </aside>
      </div>

      {/* Bottom Compact Execution Activity & Error Log */}
      <div className="border-t border-[#1C2538] bg-[#070A12] px-5 py-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
            <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Execution Activity &amp; Error Log</span>
            <span className="font-mono tabular-nums text-[#64748B]">({filteredLogs.length})</span>
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setLogFilter('all')}
              className={`min-h-[30px] px-2.5 py-1 rounded border text-xs cursor-pointer ${
                logFilter === 'all'
                  ? 'border-[#3B82F6] bg-[#101C34] text-[#F1F5F9]'
                  : 'border-[#1C2538] bg-[#0B101B] text-[#94A3B8]'
              }`}
            >
              All Events
            </button>
            <button
              type="button"
              onClick={() => setLogFilter('issues')}
              className={`min-h-[30px] px-2.5 py-1 rounded border text-xs cursor-pointer ${
                logFilter === 'issues'
                  ? 'border-[#3B82F6] bg-[#101C34] text-[#F1F5F9]'
                  : 'border-[#1C2538] bg-[#0B101B] text-[#94A3B8]'
              }`}
            >
              Warnings &amp; Errors
            </button>
          </div>
        </div>

        <div className="max-h-[220px] overflow-y-auto rounded-lg bg-[#05080F] border border-[#192235] divide-y divide-[#111827] font-mono text-xs">
          {filteredLogs.length === 0 ? (
            <div className="px-3.5 py-3 text-[#64748B]">
              {logFilter === 'issues'
                ? 'No warnings or errors recorded.'
                : 'No execution logs recorded yet.'}
            </div>
          ) : (
            filteredLogs.map((entry, idx) => (
              <div key={`${entry.timestamp}-${idx}`} className="px-3.5 py-2 flex items-start gap-3">
                <span className="text-[#64748B] tabular-nums shrink-0">
                  {formatTimestamp(entry.timestamp)}
                </span>
                <span className="text-[#60A5FA] shrink-0">{entry.stageId}</span>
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
    </div>
  );
}
