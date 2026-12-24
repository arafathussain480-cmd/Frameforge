import { useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import { api, formatTimestamp } from '../lib/api';
import type { JobActionType, ProductionMode, RenderJob } from '../types';
import { StatusText, jobStatusMeta } from './StatusText';

interface JobQueuePageProps {
  jobs: RenderJob[];
  onDataChanged: () => Promise<void>;
}

const FILTER_OPTIONS = [
  { id: 'all', label: 'All' },
  { id: 'queued', label: 'Queued' },
  { id: 'running', label: 'Running' },
  { id: 'paused', label: 'Paused' },
  { id: 'completed', label: 'Completed' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'failed', label: 'Failed' },
];

export function JobQueuePage({ jobs, onDataChanged }: JobQueuePageProps) {
  const [filter, setFilter] = useState('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<ProductionMode>('2d_cartoon');
  const [action, setAction] = useState<JobActionType>('probe-only');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'success' | 'info'; message: string } | null>(null);

  const visibleJobs = filter === 'all' ? jobs : jobs.filter((j) => j.status === filter);

  const handleModeChange = (nextMode: ProductionMode) => {
    setMode(nextMode);
    setAction(nextMode === '2d_cartoon' ? 'probe-only' : 'provider-capability-audit');
  };

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setFeedback(null);
    try {
      await api.createJob({ title: title.trim(), mode, action });
      setTitle('');
      setCreateOpen(false);
      setFeedback({ tone: 'success', message: 'Job queued with checkpoints and free-tier resource limits.' });
      await onDataChanged();
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Failed to create job.',
      });
    }
  };

  const runJobAction = async (
    jobId: string,
    fn: () => Promise<unknown>,
    successMsg: string,
  ) => {
    setBusyId(jobId);
    setFeedback(null);
    try {
      await fn();
      setFeedback({ tone: 'info', message: successMsg });
      await onDataChanged();
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Job action failed.',
      });
      await onDataChanged();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#202630]">
        <div>
          <h2 className="text-xl lg:text-2xl font-semibold tracking-tight text-[#F8FAFC]">
            Resumable job queue
          </h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Completed checkpoints are preserved on pause and retry so verified work is never regenerated unnecessarily.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="min-h-[44px] px-4 py-2 inline-flex items-center justify-center gap-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Queue Job</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 rounded-lg border text-sm ${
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

      {/* Filter Bar */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {FILTER_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => setFilter(opt.id)}
            className={`min-h-[38px] px-3 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              filter === opt.id
                ? 'bg-[#1E2633] border-[#334155] text-[#F8FAFC]'
                : 'bg-transparent border-transparent text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#141920]'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* Job List */}
      <div className="bg-[#12161B] border border-[#202630] rounded-lg overflow-hidden">
        {visibleJobs.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm text-[#94A3B8]">No jobs match this filter.</p>
            <p className="mt-1 text-xs text-[#64748B]">
              Queue a safe predefined job or trigger a test from the Engine Test Lab.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#202630]">
            {visibleJobs.map((job) => {
              const meta = jobStatusMeta(job.status);
              const expanded = expandedId === job.id;
              const completedCount = job.checkpoints.filter((c) => c.status === 'completed').length;
              const isBusy = busyId === job.id;

              return (
                <div key={job.id} className="p-4 lg:p-5 space-y-4">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? null : job.id)}
                      className="text-left flex-1 min-w-0 cursor-pointer"
                    >
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="text-sm font-semibold text-[#F8FAFC]">{job.title}</span>
                        <StatusText label={meta.label} tone={meta.tone} />
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#64748B] font-mono tabular-nums">
                        <span>{job.id}</span>
                        <span aria-hidden="true">·</span>
                        <span>{job.mode === '2d_cartoon' ? '2D Cartoon' : 'Realistic Video'}</span>
                        <span aria-hidden="true">·</span>
                        <span>{completedCount}/{job.checkpoints.length} checkpoints</span>
                        <span aria-hidden="true">·</span>
                        <span>Retries {job.retryCount}/{job.maxRetries}</span>
                      </div>
                    </button>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {job.mode === '2d_cartoon' && (job.status === 'running' || job.status === 'queued') && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            runJobAction(
                              job.id,
                              () =>
                                job.workerProvider === 'cloudflare'
                                  ? api.pollCloudflareJob(job.id)
                                  : api.refreshJob(job.id),
                              job.workerProvider === 'cloudflare'
                                ? 'Polled status via Cloudflare Worker.'
                                : 'Polled remote worker status.',
                            )
                          }
                          className="min-h-[38px] px-2.5 inline-flex items-center gap-1 text-xs text-[#CBD5E1] bg-[#181E26] border border-[#2A3340] rounded-lg cursor-pointer"
                        >
                          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Poll</span>
                        </button>
                      )}
                      {(job.status === 'queued' || job.status === 'running') && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => runJobAction(job.id, () => api.pauseJob(job.id), 'Job paused.')}
                          className="min-h-[38px] px-2.5 inline-flex items-center gap-1 text-xs text-[#CBD5E1] bg-[#181E26] border border-[#2A3340] rounded-lg cursor-pointer"
                        >
                          <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Pause</span>
                        </button>
                      )}
                      {(job.status === 'paused' || job.status === 'blocked') && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => runJobAction(job.id, () => api.resumeJob(job.id), 'Job moved back to queue.')}
                          className="min-h-[38px] px-2.5 inline-flex items-center gap-1 text-xs text-[#CBD5E1] bg-[#181E26] border border-[#2A3340] rounded-lg cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Resume</span>
                        </button>
                      )}
                      {(job.status === 'failed' || job.status === 'blocked') && job.retryCount < job.maxRetries && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => runJobAction(job.id, () => api.retryJob(job.id), 'Retry attempted.')}
                          className="min-h-[38px] px-2.5 inline-flex items-center gap-1 text-xs text-[#60A5FA] bg-[#181E26] border border-[#2A3340] rounded-lg cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Retry</span>
                        </button>
                      )}
                      {job.status !== 'completed' && job.status !== 'cancelled' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => runJobAction(job.id, () => api.cancelJob(job.id), 'Job cancelled.')}
                          className="min-h-[38px] px-2.5 text-xs text-[#94A3B8] hover:text-[#EF4444] cursor-pointer"
                        >
                          Cancel
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setExpandedId(expanded ? null : job.id)}
                        className="min-h-[38px] min-w-[38px] flex items-center justify-center text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                        aria-label={expanded ? 'Collapse job details' : 'Expand job details'}
                      >
                        {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {job.errorMessage && (
                    <div className="text-xs text-[#FCA5A5] bg-[#1E1214] border border-[#472024] rounded-lg px-3 py-2">
                      {job.errorMessage}
                    </div>
                  )}

                  {expanded && (
                    <div className="pt-3 border-t border-[#202630] grid grid-cols-1 lg:grid-cols-2 gap-5">
                      <div>
                        <div className="text-xs font-medium text-[#94A3B8] mb-2">Checkpoints (resumable)</div>
                        <ul className="space-y-2 text-xs">
                          {job.checkpoints.map((cp) => (
                            <li key={cp.id} className="flex items-start justify-between gap-3 py-1 border-b border-[#1A2029]">
                              <div>
                                <div className="text-[#E2E8F0]">{cp.label}</div>
                                {cp.detail && <div className="text-[#64748B] mt-0.5">{cp.detail}</div>}
                              </div>
                              <StatusText
                                label={
                                  cp.status === 'completed'
                                    ? 'Done'
                                    : cp.status === 'failed'
                                      ? 'Failed'
                                      : cp.status === 'running'
                                        ? 'Running'
                                        : 'Pending'
                                }
                                tone={
                                  cp.status === 'completed'
                                    ? 'success'
                                    : cp.status === 'failed'
                                      ? 'error'
                                      : cp.status === 'running'
                                        ? 'info'
                                        : 'muted'
                                }
                              />
                            </li>
                          ))}
                        </ul>
                      </div>

                      <div className="space-y-3">
                        <div className="text-xs font-medium text-[#94A3B8]">Resource limits & quota</div>
                        <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums text-[#CBD5E1]">
                          <div>Max runtime: {job.resourceLimits.maxRuntimeMinutes} min</div>
                          <div>Max memory: {job.resourceLimits.maxMemoryMb} MB</div>
                          <div>Est. cost: ${job.resourceLimits.estimatedCostUsd.toFixed(2)}</div>
                          <div>Updated: {formatTimestamp(job.updatedAt)}</div>
                        </div>
                        <div className="text-xs text-[#94A3B8]">{job.quotaNote}</div>
                        {job.externalRunUrl && (
                          <a
                            href={job.externalRunUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#60A5FA] hover:text-[#93C5FD]"
                          >
                            <span>View external run</span>
                            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                          </a>
                        )}
                        <div className="text-xs font-medium text-[#94A3B8] pt-1">Execution logs</div>
                        <pre className="p-3 bg-[#090B0E] border border-[#1E242E] rounded-lg text-[11px] font-mono text-[#CBD5E1] overflow-x-auto max-h-40 whitespace-pre-wrap break-words">
                          {job.logs.map((l) => `[${l.level.toUpperCase()}] ${l.message}`).join('\n')}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Safe Job Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Queue new job"
        >
          <div className="w-full max-w-md bg-[#12161C] border border-[#262E3A] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#202630]">
              <h3 className="text-base font-semibold text-[#F8FAFC]">Queue new job</h3>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="space-y-4 text-sm">
              <label className="block">
                <span className="text-xs text-[#94A3B8]">Job title *</span>
                <input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                  placeholder="e.g. Synfig Linux probe check"
                />
              </label>
              <label className="block">
                <span className="text-xs text-[#94A3B8]">Production mode</span>
                <select
                  value={mode}
                  onChange={(e) => handleModeChange(e.target.value as ProductionMode)}
                  className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                >
                  <option value="2d_cartoon">2D Cartoon Animation (Synfig)</option>
                  <option value="realistic_cinematic">Realistic Cinematic Video (Provider Lab)</option>
                </select>
              </label>
              <label className="block">
                <span className="text-xs text-[#94A3B8]">Predefined safe action</span>
                <select
                  value={action}
                  onChange={(e) => setAction(e.target.value as JobActionType)}
                  className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9]"
                >
                  {mode === '2d_cartoon' ? (
                    <>
                      <option value="probe-only">Worker environment probe (Synfig/FFmpeg/CPU/RAM)</option>
                      <option value="synfig-ffmpeg-smoke-test">2D Synfig + FFmpeg smoke test render</option>
                    </>
                  ) : (
                    <option value="provider-capability-audit">Provider capability & free-quota audit</option>
                  )}
                </select>
              </label>
              <p className="text-xs text-[#64748B]">
                Arbitrary shell commands are strictly disallowed. Jobs run only fixed, audited tasks.
              </p>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="min-h-[42px] px-4 text-xs font-medium text-[#CBD5E1] bg-[#181E26] border border-[#2A3340] rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[42px] px-4 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg cursor-pointer"
                >
                  Add to Queue
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
