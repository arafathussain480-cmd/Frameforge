import { useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { api, formatBytes, formatTimestamp } from '../lib/api';
import type {
  ProviderEvaluation,
  ProviderTestStatus,
  RenderArtifact,
  RenderJob,
  SystemStatus,
  WorkerDiagnosticsReport,
} from '../types';
import { CloudflareAutomationPanel } from './CloudflareAutomationPanel';
import { GitHubSetupGuide } from './GitHubSetupGuide';
import { StatusText, jobStatusMeta, providerStatusMeta, type StatusTone } from './StatusText';

interface EngineTestLabPageProps {
  initialTab: '2d' | 'realistic';
  onTabChange: (tab: '2d' | 'realistic') => void;
  status: SystemStatus | null;
  jobs: RenderJob[];
  artifacts: RenderArtifact[];
  providers: ProviderEvaluation[];
  onDataChanged: () => Promise<void>;
}

const EMPTY_PROVIDER_FORM = {
  providerName: '',
  modelName: '',
  freeQuota: 'Not tested',
  maxClipDuration: 'Not tested',
  resolution: 'Not tested',
  watermark: 'Not tested',
  commercialUsePermission: 'Not tested',
  apiAvailability: 'Not tested',
  testStatus: 'not_tested' as ProviderTestStatus,
  notes: '',
};

function diagTone(status: string): StatusTone {
  switch (status) {
    case 'connected':
    case 'completed':
    case 'passed':
      return 'success';
    case 'running':
      return 'info';
    case 'warning':
    case 'configuration_incomplete':
    case 'not_configured':
    case 'workflow_unavailable':
      return 'warning';
    case 'failed':
      return 'error';
    default:
      return 'muted';
  }
}

export function EngineTestLabPage({
  initialTab,
  onTabChange,
  status,
  jobs,
  artifacts,
  providers,
  onDataChanged,
}: EngineTestLabPageProps) {
  const [diagnostics, setDiagnostics] = useState<WorkerDiagnosticsReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const [syncingJob, setSyncingJob] = useState(false);
  const [fetchingLogs, setFetchingLogs] = useState(false);
  const [remoteLogs, setRemoteLogs] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'info' | 'error' | 'success';
    message: string;
    detail?: string | null;
  } | null>(null);

  const [providerModalOpen, setProviderModalOpen] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [providerForm, setProviderForm] = useState({ ...EMPTY_PROVIDER_FORM });
  const [savingProvider, setSavingProvider] = useState(false);

  const workerConfigured = status?.worker.configured ?? false;
  const report = status?.lastTestReport ?? null;
  const testJobs = jobs.filter((j) => j.mode === '2d_cartoon');
  const latestTestJob = testJobs[0] ?? null;
  const latestVideoArtifact = artifacts.find(
    (a) => a.mode === '2d_cartoon' && a.verifiedPlayable,
  );

  const handleRunDiagnostics = async () => {
    setChecking(true);
    setFeedback(null);
    try {
      const result = await api.runDiagnostics();
      setDiagnostics(result);
      setFeedback({
        tone:
          result.overallStatus === 'connected' || result.overallStatus === 'completed'
            ? 'success'
            : result.overallStatus === 'running'
              ? 'info'
              : 'error',
        message: `${result.statusLabel}: ${result.message}`,
        detail: result.troubleshooting,
      });
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Failed to run GitHub diagnostics.',
      });
    } finally {
      setChecking(false);
    }
  };

  const handleRunTest = async (action: 'probe-only' | 'synfig-ffmpeg-smoke-test') => {
    setRunningAction(action);
    setFeedback(null);
    setRemoteLogs(null);
    try {
      const res = await api.runEngineTest(action);
      setFeedback({
        tone: res.dispatched ? 'success' : 'error',
        message: res.message,
        detail: res.troubleshooting,
      });
      await onDataChanged();
    } catch (error) {
      const err = error as Error & { payload?: { troubleshooting?: string } };
      setFeedback({
        tone: 'error',
        message: err.message || 'Unable to start engine test.',
        detail: err.payload?.troubleshooting ?? null,
      });
      await onDataChanged();
    } finally {
      setRunningAction(null);
    }
  };

  const handlePollJob = async (jobId: string) => {
    setSyncingJob(true);
    setFeedback(null);
    try {
      const res = await api.refreshJob(jobId);
      setFeedback({
        tone: 'info',
        message: res.remoteStatus?.message ?? 'Polled remote GitHub Actions status.',
      });
      await onDataChanged();
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Failed to poll workflow status.',
      });
    } finally {
      setSyncingJob(false);
    }
  };

  const handleSyncArtifact = async (jobId: string) => {
    setSyncingJob(true);
    setFeedback(null);
    try {
      const res = await api.syncJobArtifacts(jobId);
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
      setSyncingJob(false);
    }
  };

  const handleFetchLogs = async (jobId: string) => {
    setFetchingLogs(true);
    setFeedback(null);
    try {
      const res = await api.fetchJobLogs(jobId);
      setRemoteLogs(res.logs || null);
      setFeedback({
        tone: res.ok ? 'info' : 'error',
        message: res.message,
      });
      await onDataChanged();
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Could not fetch remote execution logs.',
      });
    } finally {
      setFetchingLogs(false);
    }
  };

  const openNewProvider = () => {
    setEditingProviderId(null);
    setProviderForm({ ...EMPTY_PROVIDER_FORM });
    setProviderModalOpen(true);
  };

  const openEditProvider = (provider: ProviderEvaluation) => {
    setEditingProviderId(provider.id);
    setProviderForm({
      providerName: provider.providerName,
      modelName: provider.modelName,
      freeQuota: provider.freeQuota,
      maxClipDuration: provider.maxClipDuration,
      resolution: provider.resolution,
      watermark: provider.watermark,
      commercialUsePermission: provider.commercialUsePermission,
      apiAvailability: provider.apiAvailability,
      testStatus: provider.testStatus,
      notes: provider.notes,
    });
    setProviderModalOpen(true);
  };

  const handleSaveProvider = async (event: FormEvent) => {
    event.preventDefault();
    setSavingProvider(true);
    setFeedback(null);
    try {
      if (editingProviderId) {
        await api.updateProvider(editingProviderId, providerForm);
        setFeedback({ tone: 'success', message: 'Provider evaluation updated.' });
      } else {
        await api.createProvider(providerForm);
        setFeedback({ tone: 'success', message: 'Provider evaluation added.' });
      }
      setProviderModalOpen(false);
      await onDataChanged();
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Failed to save provider.',
      });
    } finally {
      setSavingProvider(false);
    }
  };

  const handleDeleteProvider = async (id: string) => {
    try {
      await api.deleteProvider(id);
      setFeedback({ tone: 'info', message: 'Provider evaluation removed.' });
      await onDataChanged();
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Failed to delete provider.',
      });
    }
  };

  const currentWorkerLabel = diagnostics
    ? diagnostics.statusLabel
    : workerConfigured
      ? 'Configured (not verified yet)'
      : status?.worker.missingEnvVars.length && status.worker.missingEnvVars.length < 3
        ? 'Configuration incomplete'
        : 'Not configured';

  const currentWorkerTone: StatusTone = diagnostics
    ? diagTone(diagnostics.overallStatus)
    : workerConfigured
      ? 'info'
      : 'warning';

  const checkRows = [
    {
      step: '1',
      label: 'Remote rendering worker configured',
      status: workerConfigured
        ? { label: 'Configured', tone: 'success' as const }
        : { label: 'Not configured', tone: 'error' as const },
      detail: workerConfigured
        ? status?.worker.targetLabel ?? status?.worker.displayName ?? 'Ready'
        : `Missing server env vars: ${(status?.worker.missingEnvVars ?? ['GITHUB_TOKEN', 'GITHUB_REPO_OWNER', 'GITHUB_REPO_NAME']).join(', ')}`,
    },
    {
      step: '2',
      label: 'Synfig CLI installed on remote worker',
      status:
        report?.tools.synfigInstalled === true
          ? { label: 'Installed', tone: 'success' as const }
          : report?.tools.synfigInstalled === false
            ? { label: 'Missing', tone: 'error' as const }
            : { label: 'Not tested', tone: 'muted' as const },
      detail: report?.tools.synfigVersion ?? 'Requires remote worker probe',
    },
    {
      step: '3',
      label: 'FFmpeg installed on remote worker',
      status:
        report?.tools.ffmpegInstalled === true
          ? { label: 'Installed', tone: 'success' as const }
          : report?.tools.ffmpegInstalled === false
            ? { label: 'Missing', tone: 'error' as const }
            : { label: 'Not tested', tone: 'muted' as const },
      detail: report?.tools.ffmpegVersion ?? 'Requires remote worker probe',
    },
    {
      step: '4',
      label: 'CPU, RAM, and disk resources measured',
      status: report?.checks.resourcesChecked
        ? { label: 'Measured', tone: 'success' as const }
        : { label: 'Not tested', tone: 'muted' as const },
      detail: report?.checks.resourcesChecked
        ? `${report.workerEnvironment.cpuCores ?? '?'} CPU · ${report.workerEnvironment.ramTotalMb ?? '?'} MB RAM · ${report.workerEnvironment.diskAvailableMb ?? '?'} MB free disk`
        : 'Reported by remote Linux worker during probe',
    },
    {
      step: '5',
      label: 'Original 2D animation project (.sif) created',
      status:
        report?.checks.projectCreated === true
          ? { label: 'Created', tone: 'success' as const }
          : report?.checks.projectCreated === false
            ? { label: 'Failed', tone: 'error' as const }
            : { label: 'Not tested', tone: 'muted' as const },
      detail: 'Generated by worker/generate_test_sif.py (72 frames @ 24 fps, 640×360)',
    },
    {
      step: '6',
      label: 'Short 2D test animation rendered & motion verified',
      status:
        report?.checks.renderCompleted === true
          ? {
              label: report.checks.framesDiffer === false ? 'Static frames' : 'Rendered',
              tone: report.checks.framesDiffer === false ? ('error' as const) : ('success' as const),
            }
          : report?.checks.renderCompleted === false
            ? { label: 'Failed', tone: 'error' as const }
            : { label: 'Not tested', tone: 'muted' as const },
      detail:
        typeof report?.checks.frameCount === 'number' && report.checks.frameCount > 0
          ? `${report.checks.frameCount} PNG frames rendered${report.checks.framesDiffer ? ' · distinct frame hashes confirmed' : ''}`
          : 'Synfig CLI frame-by-frame vector rasterization + SHA-256 motion check',
    },
    {
      step: '7',
      label: 'Output file exists and is playable',
      status:
        report?.checks.outputVerified === true
          ? { label: 'Verified', tone: 'success' as const }
          : report?.checks.outputVerified === false
            ? { label: 'Failed', tone: 'error' as const }
            : { label: 'Not tested', tone: 'muted' as const },
      detail:
        report?.artifact.filename
          ? `${report.artifact.filename} · ${report.artifact.codec ?? 'unknown'} · ${formatBytes(report.artifact.sizeBytes)}`
          : 'Validated via ffprobe on worker and re-checked on server',
    },
    {
      step: '8',
      label: 'Output video & structured test report displayed',
      status: latestVideoArtifact
        ? { label: 'Available', tone: 'success' as const }
        : { label: 'Not tested', tone: 'muted' as const },
      detail: latestVideoArtifact
        ? latestVideoArtifact.validationNote
        : 'Shown below only after a real verified render completes',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Mode Tab Selector */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#202630]">
        <div>
          <h2 className="text-xl lg:text-2xl font-semibold tracking-tight text-[#F8FAFC]">
            Engine Test Lab
          </h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Phase 1.1 goal: connect GitHub Actions and verify the first real 3-second Synfig + FFmpeg animated MP4.
          </p>
        </div>

        <div className="inline-flex p-1 bg-[#12161B] border border-[#202630] rounded-lg self-start">
          <button
            type="button"
            onClick={() => onTabChange('2d')}
            className={`min-h-[40px] px-3.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              initialTab === '2d'
                ? 'bg-[#222B38] text-[#F8FAFC]'
                : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            2D Synfig Worker
          </button>
          <button
            type="button"
            onClick={() => onTabChange('realistic')}
            className={`min-h-[40px] px-3.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              initialTab === 'realistic'
                ? 'bg-[#222B38] text-[#F8FAFC]'
                : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            Realistic Providers
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`px-4 py-3 rounded-lg border text-sm space-y-1 ${
            feedback.tone === 'error'
              ? 'bg-[#231416] border-[#5C2328] text-[#FCA5A5]'
              : feedback.tone === 'success'
                ? 'bg-[#102017] border-[#1F4A31] text-[#86EFAC]'
                : 'bg-[#121821] border-[#263244] text-[#CBD5E1]'
          }`}
        >
          <div>{feedback.message}</div>
          {feedback.detail && <div className="text-xs opacity-90">{feedback.detail}</div>}
        </div>
      )}

      {initialTab === '2d' ? (
        <div className="space-y-6">
          {/* Phase 2: Cloudflare Worker -> GitHub Actions Orchestration */}
          <CloudflareAutomationPanel
            status={status}
            jobs={jobs}
            artifacts={artifacts}
            onDataChanged={onDataChanged}
          />

          {/* Worker Connection Banner & Primary CTA */}
          <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
              <div>
                <div className="text-xs text-[#64748B]">Remote Linux test worker (temporary free GitHub Actions runner)</div>
                <div className="mt-1 flex flex-wrap items-center gap-3">
                  <h3 className="text-base font-semibold text-[#F8FAFC]">
                    {workerConfigured ? status?.worker.displayName : 'GitHub Actions Worker'}
                  </h3>
                  <StatusText label={currentWorkerLabel} tone={currentWorkerTone} />
                </div>
                <p className="mt-1.5 text-sm text-[#94A3B8] max-w-2xl">
                  {workerConfigured
                    ? `Target: ${status?.worker.targetLabel}. Tap Run Diagnostics to confirm live GitHub API authentication before dispatching.`
                    : 'Never shows "Connected" until the real GitHub API verifies your token, repository, and workflow file.'}
                </p>
              </div>

              <div className="flex flex-col sm:flex-row flex-wrap gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleRunDiagnostics}
                  disabled={checking}
                  className="min-h-[44px] px-3.5 py-2 inline-flex items-center justify-center gap-2 text-xs font-medium text-[#E2E8F0] bg-[#181E26] hover:bg-[#222A35] border border-[#2A3340] rounded-lg transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span>{checking ? 'Checking...' : 'Run Diagnostics'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleRunTest('probe-only')}
                  disabled={runningAction !== null}
                  className="min-h-[44px] px-3.5 py-2 inline-flex items-center justify-center gap-2 text-xs font-medium text-[#E2E8F0] bg-[#181E26] hover:bg-[#222A35] border border-[#2A3340] rounded-lg transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer"
                >
                  <span>{runningAction === 'probe-only' ? 'Dispatching...' : 'Probe Only'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleRunTest('synfig-ffmpeg-smoke-test')}
                  disabled={runningAction !== null}
                  className="min-h-[44px] px-4 py-2 inline-flex items-center justify-center gap-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {runningAction === 'synfig-ffmpeg-smoke-test'
                      ? 'Dispatching...'
                      : 'RUN FIRST 2D ANIMATION TEST'}
                  </span>
                </button>
              </div>
            </div>

            {diagnostics && (
              <div className="pt-4 border-t border-[#202630] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
                  <span>7-step GitHub connection diagnostics ({formatTimestamp(diagnostics.checkedAt)})</span>
                  {diagnostics.rateLimit.remaining !== null && (
                    <span className="font-mono tabular-nums">
                      API rate limit: {diagnostics.rateLimit.remaining}/{diagnostics.rateLimit.limit ?? '?'}
                    </span>
                  )}
                </div>

                <div className="divide-y divide-[#1D242E] text-xs">
                  {diagnostics.checks.map((chk) => (
                    <div key={chk.id} className="py-2.5 flex flex-col sm:flex-row sm:items-start justify-between gap-1.5">
                      <div className="min-w-0">
                        <div className="font-medium text-[#E2E8F0]">{chk.label}</div>
                        <div className="text-[#94A3B8] mt-0.5 break-words">{chk.detail}</div>
                        {chk.resolution && (
                          <div className="text-[#FCD34D] mt-0.5">Fix: {chk.resolution}</div>
                        )}
                      </div>
                      <StatusText
                        label={
                          chk.status === 'passed'
                            ? 'Passed'
                            : chk.status === 'warning'
                              ? 'Warning'
                              : chk.status === 'failed'
                                ? 'Failed'
                                : chk.status === 'not_configured'
                                  ? 'Not configured'
                                  : 'Not tested'
                        }
                        tone={diagTone(chk.status)}
                      />
                    </div>
                  ))}
                </div>

                <div className="pt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B]">
                  <span>
                    Runner usage:{' '}
                    {diagnostics.usage.available
                      ? `${diagnostics.usage.totalMinutesUsed ?? 0} / ${diagnostics.usage.includedMinutes ?? '?'} min`
                      : diagnostics.usage.note}
                  </span>
                  {diagnostics.latestRun?.url && (
                    <a
                      href={diagnostics.latestRun.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[#60A5FA] hover:text-[#93C5FD] font-medium"
                    >
                      <span>Open run #{diagnostics.latestRun.id}</span>
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Phone-Friendly GitHub Setup Guide */}
          <GitHubSetupGuide defaultOpen={!workerConfigured} />

          {/* Latest Test Job Monitor */}
          {latestTestJob && (
            <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="text-sm font-semibold text-[#F8FAFC]">{latestTestJob.title}</h3>
                    <StatusText
                      label={jobStatusMeta(latestTestJob.status).label}
                      tone={jobStatusMeta(latestTestJob.status).tone}
                    />
                  </div>
                  <div className="text-xs text-[#64748B] font-mono tabular-nums mt-0.5">
                    {latestTestJob.id}
                    {latestTestJob.externalRunId ? ` · Run #${latestTestJob.externalRunId}` : ''}
                    {` · ${formatTimestamp(latestTestJob.updatedAt)}`}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={syncingJob || !workerConfigured}
                    onClick={() => handlePollJob(latestTestJob.id)}
                    className="min-h-[40px] px-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#E2E8F0] bg-[#181E26] border border-[#2A3340] rounded-lg disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingJob ? 'animate-spin' : ''}`} />
                    <span>Poll Status</span>
                  </button>
                  <button
                    type="button"
                    disabled={fetchingLogs || !workerConfigured}
                    onClick={() => handleFetchLogs(latestTestJob.id)}
                    className="min-h-[40px] px-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#E2E8F0] bg-[#181E26] border border-[#2A3340] rounded-lg disabled:opacity-50 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>{fetchingLogs ? 'Loading...' : 'Fetch Logs'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={syncingJob || !workerConfigured}
                    onClick={() => handleSyncArtifact(latestTestJob.id)}
                    className="min-h-[40px] px-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#60A5FA] bg-[#181E26] border border-[#2A3340] rounded-lg disabled:opacity-50 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Sync Logs & MP4</span>
                  </button>
                </div>
              </div>

              {latestTestJob.externalRunUrl && (
                <a
                  href={latestTestJob.externalRunUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#60A5FA] hover:text-[#93C5FD]"
                >
                  <span>View workflow run on GitHub</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}

              <pre className="p-3.5 bg-[#090B0E] border border-[#1E242E] rounded-lg text-xs font-mono text-[#CBD5E1] overflow-x-auto max-h-56 whitespace-pre-wrap break-words">
                {remoteLogs ??
                  latestTestJob.logs
                    .map((entry) => `[${entry.timestamp}] [${entry.level.toUpperCase()}] ${entry.message}`)
                    .join('\n')}
              </pre>
            </section>
          )}

          {/* 8-Step Diagnostic Checklist */}
          <section className="bg-[#12161B] border border-[#202630] rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-[#202630]">
              <h3 className="text-sm font-semibold text-[#F8FAFC]">2D engine verification checklist</h3>
              <p className="mt-0.5 text-xs text-[#64748B]">
                Every check shows real reported state or &ldquo;Not tested&rdquo;.
              </p>
            </div>
            <div className="divide-y divide-[#202630]">
              {checkRows.map((row) => (
                <div
                  key={row.step}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[#F1F5F9]">
                      <span className="font-mono text-[#64748B] mr-2 tabular-nums">0{row.step}.</span>
                      {row.label}
                    </div>
                    <div className="mt-0.5 text-xs text-[#94A3B8] sm:pl-7 break-words">
                      {row.detail}
                    </div>
                  </div>
                  <div className="sm:pl-4 shrink-0">
                    <StatusText label={row.status.label} tone={row.status.tone} />
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Hardware Telemetry & Video Output */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
            <div className="p-5 bg-[#12161B] border border-[#202630] rounded-lg flex flex-col gap-4">
              <div>
                <h3 className="text-sm font-semibold text-[#F8FAFC]">Remote worker resources</h3>
                <p className="mt-0.5 text-xs text-[#64748B]">
                  Measured on the Linux worker via nproc, free, and df.
                </p>
              </div>
              <dl className="divide-y divide-[#1D242E] text-sm">
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-[#94A3B8]">Operating system</dt>
                  <dd className="text-[#F1F5F9] font-mono text-xs text-right">
                    {report?.workerEnvironment.os ?? 'Not tested'}
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-[#94A3B8]">CPU cores</dt>
                  <dd className="text-[#F1F5F9] font-mono tabular-nums">
                    {report?.workerEnvironment.cpuCores ?? 'Not tested'}
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-[#94A3B8]">RAM (available / total)</dt>
                  <dd className="text-[#F1F5F9] font-mono tabular-nums">
                    {report?.workerEnvironment.ramTotalMb
                      ? `${report.workerEnvironment.ramAvailableMb ?? '?'} / ${report.workerEnvironment.ramTotalMb} MB`
                      : 'Not tested'}
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-[#94A3B8]">Disk (free / total)</dt>
                  <dd className="text-[#F1F5F9] font-mono tabular-nums">
                    {report?.workerEnvironment.diskTotalMb
                      ? `${report.workerEnvironment.diskAvailableMb ?? '?'} / ${report.workerEnvironment.diskTotalMb} MB`
                      : 'Not tested'}
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-[#94A3B8]">Last report generated</dt>
                  <dd className="text-[#F1F5F9] font-mono text-xs tabular-nums">
                    {formatTimestamp(report?.generatedAt)}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="p-5 bg-[#12161B] border border-[#202630] rounded-lg flex flex-col gap-4">
              <div>
                <h3 className="text-sm font-semibold text-[#F8FAFC]">Rendered output preview</h3>
                <p className="mt-0.5 text-xs text-[#64748B]">
                  Displays only a real, ffprobe-validated 3s / 640×360 / 24 fps MP4 from Synfig CLI + FFmpeg.
                </p>
              </div>

              {latestVideoArtifact?.localPath ? (
                <div className="space-y-3">
                  <video
                    controls
                    playsInline
                    preload="metadata"
                    className="w-full aspect-video bg-black rounded-lg border border-[#262E3A]"
                    src={`/api/artifacts/${encodeURIComponent(latestVideoArtifact.id)}/video`}
                  />
                  <div className="text-xs text-[#94A3B8] font-mono tabular-nums">
                    {latestVideoArtifact.filename} · {latestVideoArtifact.codec ?? 'unknown'} ·{' '}
                    {latestVideoArtifact.width ?? '?'}×{latestVideoArtifact.height ?? '?'} ·{' '}
                    {latestVideoArtifact.durationSeconds?.toFixed(2) ?? '?'}s ·{' '}
                    {formatBytes(latestVideoArtifact.sizeBytes)}
                  </div>
                </div>
              ) : latestVideoArtifact?.externalUrl ? (
                <div className="flex-1 flex flex-col justify-center gap-3 p-4 bg-[#0E1217] border border-[#202630] rounded-lg">
                  <div className="flex items-center gap-2 text-sm font-medium text-[#86EFAC]">
                    <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Remote artifact verified ({latestVideoArtifact.filename})</span>
                  </div>
                  <p className="text-xs text-[#94A3B8]">
                    {latestVideoArtifact.codec ?? 'video'} · {latestVideoArtifact.width ?? '?'}×{latestVideoArtifact.height ?? '?'} ·{' '}
                    {latestVideoArtifact.durationSeconds?.toFixed(2) ?? '?'}s · {formatBytes(latestVideoArtifact.sizeBytes)}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {latestTestJob && (
                      <button
                        type="button"
                        disabled={syncingJob}
                        onClick={() => handleSyncArtifact(latestTestJob.id)}
                        className="min-h-[40px] px-3 inline-flex items-center gap-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Download MP4 for playback</span>
                      </button>
                    )}
                    <a
                      href={latestVideoArtifact.externalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="min-h-[40px] px-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#60A5FA] hover:text-[#93C5FD] border border-[#263244] rounded-lg"
                    >
                      <span>Open on GitHub</span>
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    </a>
                  </div>
                </div>
              ) : (
                <div className="flex-1 min-h-[180px] flex flex-col items-center justify-center text-center p-6 bg-[#0E1217] border border-[#202630] rounded-lg">
                  <p className="text-sm text-[#94A3B8]">No verified output video yet.</p>
                  <p className="mt-1 text-xs text-[#64748B] max-w-xs">
                    {workerConfigured
                      ? 'Tap "RUN FIRST 2D ANIMATION TEST" to dispatch a real Synfig + FFmpeg job.'
                      : 'Complete the GitHub Worker Setup steps above, then run the first 2D animation test.'}
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>
      ) : (
        /* Realistic Cinematic Video Provider Evaluation Interface (Preserved) */
        <div className="space-y-6">
          <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-[#F8FAFC]">
                Hosted AI video provider evaluation
              </h3>
              <p className="mt-1 text-sm text-[#94A3B8] max-w-2xl">
                Record only verified capabilities and free-tier quotas directly from provider documentation. Credits are never purchased automatically and no quotas are invented here.
              </p>
            </div>
            <button
              type="button"
              onClick={openNewProvider}
              className="min-h-[44px] px-4 py-2 inline-flex items-center justify-center gap-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Add Provider</span>
            </button>
          </section>

          <section className="bg-[#12161B] border border-[#202630] rounded-lg overflow-hidden">
            {providers.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm text-[#94A3B8]">No realistic video providers logged yet.</p>
                <p className="mt-1.5 text-xs text-[#64748B] max-w-md mx-auto">
                  Add candidate providers to evaluate free quotas, clip duration, resolution, watermarking, commercial rights, and API availability without fabricating specs.
                </p>
                <button
                  type="button"
                  onClick={openNewProvider}
                  className="mt-5 min-h-[44px] px-4 py-2 inline-flex items-center gap-2 text-xs font-medium text-[#E2E8F0] bg-[#181E26] hover:bg-[#222A35] border border-[#2A3340] rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Log First Provider</span>
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[820px]">
                  <thead>
                    <tr className="border-b border-[#202630] text-xs text-[#64748B] font-medium">
                      <th className="py-3 px-4">Provider / Model</th>
                      <th className="py-3 px-3">Free quota</th>
                      <th className="py-3 px-3">Max duration</th>
                      <th className="py-3 px-3">Resolution</th>
                      <th className="py-3 px-3">Watermark</th>
                      <th className="py-3 px-3">Commercial use</th>
                      <th className="py-3 px-3">API</th>
                      <th className="py-3 px-3">Test status</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#202630] text-xs">
                    {providers.map((p) => {
                      const meta = providerStatusMeta(p.testStatus);
                      return (
                        <tr key={p.id} className="hover:bg-[#171C23] transition-colors">
                          <td className="py-3.5 px-4">
                            <div className="text-sm font-medium text-[#F1F5F9]">{p.providerName}</div>
                            <div className="text-xs text-[#64748B] font-mono">{p.modelName}</div>
                          </td>
                          <td className="py-3.5 px-3 text-[#CBD5E1]">{p.freeQuota}</td>
                          <td className="py-3.5 px-3 text-[#CBD5E1] font-mono tabular-nums">{p.maxClipDuration}</td>
                          <td className="py-3.5 px-3 text-[#CBD5E1] font-mono tabular-nums">{p.resolution}</td>
                          <td className="py-3.5 px-3 text-[#CBD5E1]">{p.watermark}</td>
                          <td className="py-3.5 px-3 text-[#CBD5E1]">{p.commercialUsePermission}</td>
                          <td className="py-3.5 px-3 text-[#CBD5E1]">{p.apiAvailability}</td>
                          <td className="py-3.5 px-3">
                            <StatusText label={meta.label} tone={meta.tone} />
                          </td>
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => openEditProvider(p)}
                              className="px-2.5 py-1.5 text-xs font-medium text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteProvider(p.id)}
                              className="p-1.5 text-[#94A3B8] hover:text-[#EF4444] cursor-pointer align-middle"
                              aria-label={`Delete ${p.providerName}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Provider Evaluation Modal */}
      {providerModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label={editingProviderId ? 'Edit provider evaluation' : 'Add provider evaluation'}
        >
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-[#12161C] border border-[#262E3A] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#202630]">
              <h3 className="text-base font-semibold text-[#F8FAFC]">
                {editingProviderId ? 'Edit provider evaluation' : 'Add realistic video provider'}
              </h3>
              <button
                type="button"
                onClick={() => setProviderModalOpen(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProvider} className="space-y-3.5 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs text-[#94A3B8]">Provider name *</span>
                  <input
                    required
                    value={providerForm.providerName}
                    onChange={(e) => setProviderForm((f) => ({ ...f, providerName: e.target.value }))}
                    className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                    placeholder="e.g. Provider name"
                  />
                </label>
                <label className="block">
                  <span className="text-xs text-[#94A3B8]">Model name *</span>
                  <input
                    required
                    value={providerForm.modelName}
                    onChange={(e) => setProviderForm((f) => ({ ...f, modelName: e.target.value }))}
                    className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                    placeholder="e.g. Model identifier"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs text-[#94A3B8]">Free quota</span>
                  <input
                    value={providerForm.freeQuota}
                    onChange={(e) => setProviderForm((f) => ({ ...f, freeQuota: e.target.value }))}
                    className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs text-[#94A3B8]">Max clip duration</span>
                  <input
                    value={providerForm.maxClipDuration}
                    onChange={(e) => setProviderForm((f) => ({ ...f, maxClipDuration: e.target.value }))}
                    className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs text-[#94A3B8]">Resolution</span>
                  <input
                    value={providerForm.resolution}
                    onChange={(e) => setProviderForm((f) => ({ ...f, resolution: e.target.value }))}
                    className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs text-[#94A3B8]">Watermark</span>
                  <input
                    value={providerForm.watermark}
                    onChange={(e) => setProviderForm((f) => ({ ...f, watermark: e.target.value }))}
                    className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs text-[#94A3B8]">Commercial-use permission</span>
                  <input
                    value={providerForm.commercialUsePermission}
                    onChange={(e) => setProviderForm((f) => ({ ...f, commercialUsePermission: e.target.value }))}
                    className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs text-[#94A3B8]">API availability</span>
                  <input
                    value={providerForm.apiAvailability}
                    onChange={(e) => setProviderForm((f) => ({ ...f, apiAvailability: e.target.value }))}
                    className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                  />
                </label>
              </div>

              <label className="block">
                <span className="text-xs text-[#94A3B8]">Test status</span>
                <select
                  value={providerForm.testStatus}
                  onChange={(e) =>
                    setProviderForm((f) => ({ ...f, testStatus: e.target.value as ProviderTestStatus }))
                  }
                  className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                >
                  <option value="not_tested">Not tested</option>
                  <option value="evaluating">Evaluating</option>
                  <option value="verified_free">Verified (free tier)</option>
                  <option value="quota_exhausted">Quota exhausted</option>
                  <option value="paid_only_blocked">Paid only (blocked)</option>
                  <option value="unavailable">Unavailable</option>
                </select>
              </label>

              <label className="block">
                <span className="text-xs text-[#94A3B8]">Notes</span>
                <textarea
                  rows={2}
                  value={providerForm.notes}
                  onChange={(e) => setProviderForm((f) => ({ ...f, notes: e.target.value }))}
                  className="mt-1 w-full px-3 py-2 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                  placeholder="Record verification links or constraints"
                />
              </label>

              <div className="pt-3 flex justify-end gap-2 border-t border-[#202630]">
                <button
                  type="button"
                  onClick={() => setProviderModalOpen(false)}
                  className="min-h-[42px] px-4 text-xs font-medium text-[#CBD5E1] bg-[#181E26] border border-[#2A3340] rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingProvider}
                  className="min-h-[42px] px-4 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg disabled:opacity-60 cursor-pointer"
                >
                  {savingProvider ? 'Saving...' : 'Save Provider'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
