import { useCallback, useEffect, useState } from 'react';
import { Download, ExternalLink, Play, RefreshCw } from 'lucide-react';
import { api, formatTimestamp } from '../lib/api';
import type { CloudflareHealthResult, RenderArtifact, RenderJob, SystemStatus } from '../types';
import { StatusText, jobStatusMeta, type StatusTone } from './StatusText';

interface CloudflareAutomationPanelProps {
  status: SystemStatus | null;
  jobs: RenderJob[];
  artifacts: RenderArtifact[];
  onDataChanged: () => Promise<void>;
}

export function CloudflareAutomationPanel({
  status,
  jobs,
  artifacts,
  onDataChanged,
}: CloudflareAutomationPanelProps) {
  const [health, setHealth] = useState<CloudflareHealthResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [polling, setPolling] = useState(false);
  const [fetchingArtifact, setFetchingArtifact] = useState(false);
  const [autoPoll, setAutoPoll] = useState(true);
  const [artifactCount, setArtifactCount] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'info' | 'success' | 'error'; message: string } | null>(null);

  const cfConfig = status?.cloudflare;
  const cfConfigured = cfConfig?.configured ?? false;

  const cfJobs = jobs.filter((j) => j.workerProvider === 'cloudflare');
  const latestCfJob = cfJobs[0] ?? null;
  const latestCfArtifact = latestCfJob
    ? artifacts.find((a) => a.jobId === latestCfJob.id) ?? null
    : null;

  const isJobActive =
    latestCfJob !== null &&
    (latestCfJob.status === 'queued' || latestCfJob.status === 'running');

  const handleCheckHealth = async () => {
    setChecking(true);
    setFeedback(null);
    try {
      const res = await api.checkCloudflareHealth();
      setHealth(res);
      setFeedback({
        tone: res.status === 'connected' ? 'success' : 'error',
        message: res.message,
      });
      await onDataChanged();
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Unable to reach Cloudflare health check.',
      });
    } finally {
      setChecking(false);
    }
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    setFeedback(null);
    setArtifactCount(null);
    try {
      const res = await api.submitCloudflareJob('synfig-ffmpeg-smoke-test');
      setFeedback({
        tone: res.dispatched ? 'success' : 'error',
        message: res.message,
      });
      await onDataChanged();
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Failed to submit job to Cloudflare Worker.',
      });
      await onDataChanged();
    } finally {
      setSubmitting(false);
    }
  };

  const handlePoll = useCallback(
    async (jobId: string, silent = false) => {
      if (!silent) {
        setPolling(true);
        setFeedback(null);
      }
      try {
        const res = await api.pollCloudflareJob(jobId);
        setArtifactCount(res.remoteStatus.artifacts.length);
        if (!silent) {
          setFeedback({
            tone:
              res.remoteStatus.status === 'completed'
                ? 'success'
                : res.remoteStatus.status === 'failed'
                  ? 'error'
                  : 'info',
            message: res.remoteStatus.message,
          });
        }
        await onDataChanged();
      } catch (error) {
        if (!silent) {
          setFeedback({
            tone: 'error',
            message: error instanceof Error ? error.message : 'Failed to poll Cloudflare Worker.',
          });
        }
      } finally {
        if (!silent) setPolling(false);
      }
    },
    [onDataChanged],
  );

  // Bounded live status polling when a real Cloudflare job is queued/running
  useEffect(() => {
    if (!autoPoll || !cfConfigured || !isJobActive || !latestCfJob) return;
    let ticks = 0;
    const maxTicks = 45; // stops automatically after ~9 minutes
    const timer = window.setInterval(() => {
      ticks += 1;
      if (ticks > maxTicks) {
        window.clearInterval(timer);
        return;
      }
      void handlePoll(latestCfJob.id, true);
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [autoPoll, cfConfigured, isJobActive, latestCfJob, handlePoll]);

  const handleRetrieveArtifact = async (jobId: string) => {
    setFetchingArtifact(true);
    setFeedback(null);
    try {
      const res = await api.retrieveCloudflareArtifacts(jobId);
      setFeedback({
        tone: res.ok ? 'success' : 'error',
        message: res.message,
      });
      await onDataChanged();
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Artifact retrieval failed.',
      });
      await onDataChanged();
    } finally {
      setFetchingArtifact(false);
    }
  };

  let statusLabel = 'Not configured';
  let statusTone: StatusTone = 'warning';
  if (health) {
    if (health.status === 'connected') {
      statusLabel = 'Connected';
      statusTone = 'success';
    } else if (health.status === 'degraded') {
      statusLabel = 'Configuration incomplete';
      statusTone = 'warning';
    } else if (health.status === 'unreachable') {
      statusLabel = 'Unreachable';
      statusTone = 'error';
    } else if (health.status === 'configuration_incomplete') {
      statusLabel = 'Configuration incomplete';
      statusTone = 'warning';
    }
  } else if (cfConfigured) {
    statusLabel = 'Configured (check health)';
    statusTone = 'info';
  } else if (cfConfig?.missingEnvVars.length === 1) {
    statusLabel = 'Configuration incomplete';
    statusTone = 'warning';
  }

  return (
    <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="text-xs text-[#64748B]">
            Phase 2 orchestration · Cloudflare Worker &rarr; GitHub Actions (arafathussain480-cmd/Frameforge)
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <h3 className="text-base font-semibold text-[#F8FAFC]">
              Cloudflare Worker Automation
            </h3>
            <StatusText label={statusLabel} tone={statusTone} />
          </div>
          <p className="mt-1.5 text-sm text-[#94A3B8] max-w-2xl">
            Submits the existing <span className="font-mono text-[#E2E8F0]">synfig-ffmpeg-smoke-test</span> workflow directly via your deployed Cloudflare Worker. All credentials stay strictly server-side.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row flex-wrap gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCheckHealth}
            disabled={checking}
            className="min-h-[44px] px-3.5 py-2 inline-flex items-center justify-center gap-2 text-xs font-medium text-[#E2E8F0] bg-[#181E26] hover:bg-[#222A35] border border-[#2A3340] rounded-lg whitespace-nowrap disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{checking ? 'Checking...' : 'Check Cloudflare Health'}</span>
          </button>

          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting}
            className="min-h-[44px] px-4 py-2 inline-flex items-center justify-center gap-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg whitespace-nowrap disabled:opacity-60 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {submitting ? 'Submitting...' : 'Run Synfig Test via Cloudflare'}
            </span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`px-3.5 py-2.5 rounded-lg border text-xs ${
            feedback.tone === 'error'
              ? 'bg-[#231416] border-[#5C2328] text-[#FCA5A5]'
              : feedback.tone === 'success'
                ? 'bg-[#102017] border-[#1F4A31] text-[#86EFAC]'
                : 'bg-[#121821] border-[#263244] text-[#CBD5E1]'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* Health Details */}
      {health && (
        <dl className="pt-3 border-t border-[#202630] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <dt className="text-[#64748B]">API version</dt>
            <dd className="mt-0.5 text-[#F1F5F9] font-mono tabular-nums">
              {health.apiVersion ?? 'Not tested'}
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B]">GitHub config on Worker</dt>
            <dd className="mt-0.5 text-[#F1F5F9]">
              {health.githubConfigured === true
                ? 'Configured'
                : health.githubConfigured === false
                  ? 'Incomplete'
                  : 'Not tested'}
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B]">Worker auth secret</dt>
            <dd className="mt-0.5 text-[#F1F5F9]">
              {health.authConfigured === true
                ? 'Configured'
                : health.authConfigured === false
                  ? 'Missing'
                  : 'Not tested'}
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B]">Persistence mode</dt>
            <dd className="mt-0.5 text-[#F1F5F9] font-mono">
              {health.persistenceMode ?? 'stateless-github-correlated'}
            </dd>
          </div>
        </dl>
      )}

      {(health?.diagnostics ?? status?.cloudflareDiagnostics) && (
        <dl className="pt-3 border-t border-[#202630] grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {(() => {
            const diag = health?.diagnostics ?? status?.cloudflareDiagnostics!;
            return (
              <>
                <div>
                  <dt className="text-[#64748B]">configured</dt>
                  <dd className="mt-0.5 text-[#F1F5F9] font-mono">{String(diag.configured)}</dd>
                </div>
                <div>
                  <dt className="text-[#64748B]">lengthValid</dt>
                  <dd className="mt-0.5 text-[#F1F5F9] font-mono">{String(diag.lengthValid)}</dd>
                </div>
                <div>
                  <dt className="text-[#64748B]">workerUrlValid</dt>
                  <dd className="mt-0.5 text-[#F1F5F9] font-mono">{String(diag.workerUrlValid)}</dd>
                </div>
                <div>
                  <dt className="text-[#64748B]">providerSelected</dt>
                  <dd className="mt-0.5 text-[#F1F5F9] font-mono">{String(diag.providerSelected)}</dd>
                </div>
              </>
            );
          })()}
        </dl>
      )}

      {!cfConfigured && (
        <div className="pt-3 border-t border-[#202630] text-xs text-[#94A3B8] space-y-1">
          <div className="font-medium text-[#E2E8F0]">Required server environment variables (never in frontend):</div>
          <div className="font-mono text-[#CBD5E1]">
            CLOUDFLARE_WORKER_URL · CLOUDFLARE_WORKER_API_KEY
          </div>
          <div className="text-[#64748B]">
            Deploy <span className="font-mono">cloudflare/worker.ts</span> using <span className="font-mono">cloudflare/README.md</span>, then configure the variables on your FrameForge backend server.
          </div>
        </div>
      )}

      {/* Active / Latest Cloudflare Job Tracking */}
      {latestCfJob && (
        <div className="pt-4 border-t border-[#202630] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-sm font-medium text-[#F8FAFC]">{latestCfJob.title}</span>
                <StatusText
                  label={jobStatusMeta(latestCfJob.status).label}
                  tone={jobStatusMeta(latestCfJob.status).tone}
                />
              </div>
              <div className="mt-0.5 text-xs text-[#64748B] font-mono tabular-nums break-all">
                Job: {latestCfJob.id} · GitHub Run: {latestCfJob.externalRunId ?? 'Pending correlation'} · Updated: {formatTimestamp(latestCfJob.updatedAt)}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label className="inline-flex items-center gap-1.5 text-xs text-[#94A3B8] pr-1 cursor-pointer min-h-[38px]">
                <input
                  type="checkbox"
                  checked={autoPoll}
                  onChange={(e) => setAutoPoll(e.target.checked)}
                  className="w-3.5 h-3.5 accent-[#2563EB]"
                />
                <span>Auto-poll</span>
              </label>
              <button
                type="button"
                disabled={polling || !cfConfigured}
                onClick={() => void handlePoll(latestCfJob.id, false)}
                className="min-h-[38px] px-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#E2E8F0] bg-[#181E26] border border-[#2A3340] rounded-lg disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${polling ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Poll</span>
              </button>
              <button
                type="button"
                disabled={fetchingArtifact || !cfConfigured || latestCfJob.status !== 'completed'}
                onClick={() => void handleRetrieveArtifact(latestCfJob.id)}
                className="min-h-[38px] px-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#60A5FA] bg-[#181E26] border border-[#2A3340] rounded-lg disabled:opacity-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{fetchingArtifact ? 'Validating...' : 'Retrieve & Validate MP4'}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
            <span>
              Artifacts:{' '}
              {latestCfArtifact?.localPath
                ? 'Validated MP4 stored locally & ready to play below'
                : artifactCount !== null
                  ? `${artifactCount} available on GitHub Actions`
                  : 'Not checked yet'}
            </span>
            {latestCfJob.externalRunUrl && (
              <a
                href={latestCfJob.externalRunUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[#60A5FA] hover:text-[#93C5FD]"
              >
                <span>Open GitHub Run</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
