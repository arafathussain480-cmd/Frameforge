import { ArrowRight, FlaskConical } from 'lucide-react';
import { formatBytes, formatTimestamp } from '../lib/api';
import type { NavSection, RenderJob, SystemStatus } from '../types';
import { StatusText, jobStatusMeta } from './StatusText';

interface OverviewPageProps {
  status: SystemStatus | null;
  recentJobs: RenderJob[];
  loading: boolean;
  onNavigate: (section: NavSection) => void;
}

export function OverviewPage({ status, recentJobs, loading, onNavigate }: OverviewPageProps) {
  if (loading && !status) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-24 rounded-lg bg-[#12161B] border border-[#202630] animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const workerConfigured = status?.worker.configured ?? false;
  const cartoonStatusLabel = !workerConfigured
    ? 'Worker not configured'
    : status?.engineStatus.cartoon2d.status === 'verified'
      ? 'Verified'
      : status?.engineStatus.cartoon2d.status === 'failed'
        ? 'Test failed'
        : 'Not tested';
  const cartoonStatusTone = !workerConfigured
    ? 'warning'
    : status?.engineStatus.cartoon2d.status === 'verified'
      ? 'success'
      : status?.engineStatus.cartoon2d.status === 'failed'
        ? 'error'
        : 'muted';

  const storageLabel =
    status?.storage.status === 'measured' && status.storage.diskFreeBytes !== null
      ? `${formatBytes(status.storage.diskFreeBytes)} free`
      : 'Not tested';

  const freeTierLabel =
    status?.freeTierUsage.githubActionsMinutesUsed !== null &&
    status?.freeTierUsage.githubActionsMinutesUsed !== undefined
      ? `${status.freeTierUsage.githubActionsMinutesUsed} min used`
      : 'Not tested';

  return (
    <div className="space-y-8">
      {/* Intro Heading */}
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-[#202630]">
        <div>
          <h2 className="text-xl lg:text-2xl font-semibold tracking-tight text-[#F8FAFC]">
            Platform foundation & engine status
          </h2>
          <p className="mt-1.5 text-sm text-[#94A3B8] max-w-2xl">
            Every metric below reflects live server state. Unmeasured checks display &ldquo;Not tested&rdquo; rather than simulated values.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('test-lab')}
          className="min-h-[44px] px-4 py-2 inline-flex items-center justify-center gap-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <FlaskConical className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Open Engine Test Lab</span>
        </button>
      </section>

      {/* Primary KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-3 gap-4" aria-label="Platform metrics">
        <div className="p-4 lg:p-5 bg-[#12161B] border border-[#202630] rounded-lg">
          <div className="text-xs text-[#94A3B8]">Completed jobs</div>
          <div className="mt-2 text-2xl font-semibold text-[#F8FAFC] tabular-nums font-mono">
            {status ? status.jobCounts.completed : '—'}
          </div>
          <div className="mt-1.5 text-xs text-[#64748B]">Real verified runs only</div>
        </div>

        <div className="p-4 lg:p-5 bg-[#12161B] border border-[#202630] rounded-lg">
          <div className="text-xs text-[#94A3B8]">Running & queued jobs</div>
          <div className="mt-2 text-2xl font-semibold text-[#F8FAFC] tabular-nums font-mono">
            {status ? status.jobCounts.running : '—'}
          </div>
          <div className="mt-1.5 text-xs text-[#64748B]">Active worker queue</div>
        </div>

        <div className="p-4 lg:p-5 bg-[#12161B] border border-[#202630] rounded-lg">
          <div className="text-xs text-[#94A3B8]">Failed or blocked jobs</div>
          <div className="mt-2 text-2xl font-semibold text-[#F8FAFC] tabular-nums font-mono">
            {status ? status.jobCounts.failed : '—'}
          </div>
          <div className="mt-1.5 text-xs text-[#64748B]">Honest error reporting</div>
        </div>

        <div className="p-4 lg:p-5 bg-[#12161B] border border-[#202630] rounded-lg">
          <div className="text-xs text-[#94A3B8]">2D engine status</div>
          <div className="mt-2">
            <StatusText label={cartoonStatusLabel} tone={cartoonStatusTone} className="text-sm" />
          </div>
          <div className="mt-2 text-xs text-[#64748B]">Synfig primary · OpenToonz secondary</div>
        </div>

        <div className="p-4 lg:p-5 bg-[#12161B] border border-[#202630] rounded-lg">
          <div className="text-xs text-[#94A3B8]">Local artifact storage</div>
          <div className="mt-2 text-base font-semibold text-[#F8FAFC] tabular-nums font-mono">
            {storageLabel}
          </div>
          <div className="mt-1.5 text-xs text-[#64748B] tabular-nums">
            {status ? `${status.storage.artifactFileCount} file(s) · ${formatBytes(status.storage.artifactTotalBytes)}` : 'Not tested'}
          </div>
        </div>

        <div className="p-4 lg:p-5 bg-[#12161B] border border-[#202630] rounded-lg">
          <div className="text-xs text-[#94A3B8]">Free-tier resource usage</div>
          <div className="mt-2 text-base font-semibold text-[#F8FAFC] tabular-nums font-mono">
            {freeTierLabel}
          </div>
          <div className="mt-1.5 text-xs text-[#64748B]">No paid API calls enabled</div>
        </div>
      </section>

      {/* Independent Pipelines & Readiness */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="p-5 bg-[#12161B] border border-[#202630] rounded-lg flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-[#F8FAFC]">2D Cartoon Animation</h3>
              <StatusText label={cartoonStatusLabel} tone={cartoonStatusTone} />
            </div>
            <p className="mt-2 text-sm text-[#94A3B8] leading-relaxed">
              Independent vector rigging and keyframe pipeline using Synfig CLI and FFmpeg on a remote Linux worker. Never merged with live-action generation.
            </p>
          </div>
          <div className="pt-3 border-t border-[#202630] flex items-center justify-between text-xs text-[#94A3B8]">
            <span>Synfig · OpenToonz candidate</span>
            <button
              type="button"
              onClick={() => onNavigate('test-lab')}
              className="inline-flex items-center gap-1 text-[#60A5FA] hover:text-[#93C5FD] font-medium whitespace-nowrap cursor-pointer min-h-[36px]"
            >
              <span>Run test</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="p-5 bg-[#12161B] border border-[#202630] rounded-lg flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-[#F8FAFC]">Realistic Cinematic Video</h3>
              <StatusText
                label={
                  status?.engineStatus.realisticCinematic.status === 'provider_verified'
                    ? 'Provider evaluated'
                    : 'Not tested'
                }
                tone={
                  status?.engineStatus.realisticCinematic.status === 'provider_verified'
                    ? 'success'
                    : 'muted'
                }
              />
            </div>
            <p className="mt-2 text-sm text-[#94A3B8] leading-relaxed">
              Separate pipeline for photorealistic human actors, natural motion, and hosted AI video-generation providers. Tracked manually before enabling any API calls.
            </p>
          </div>
          <div className="pt-3 border-t border-[#202630] flex items-center justify-between text-xs text-[#94A3B8]">
            <span className="tabular-nums">
              {status?.engineStatus.realisticCinematic.trackedProviders ?? 0} provider(s) tracked
            </span>
            <button
              type="button"
              onClick={() => onNavigate('modes')}
              className="inline-flex items-center gap-1 text-[#60A5FA] hover:text-[#93C5FD] font-medium whitespace-nowrap cursor-pointer min-h-[36px]"
            >
              <span>View modes</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      {/* Active Guardrails Row */}
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#202630]">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">Cost protection & infrastructure</h3>
          <StatusText label="Free-first locked" tone="success" />
        </div>
        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div>
            <div className="text-[#64748B]">Paid API calls</div>
            <div className="mt-1 text-[#E2E8F0] font-medium">
              {status?.costProtection.paidApiCallsEnabled ? 'Enabled (admin approved)' : 'Blocked by default'}
            </div>
          </div>
          <div>
            <div className="text-[#64748B]">Remote worker adapter</div>
            <div className="mt-1 text-[#E2E8F0] font-medium">
              {status?.worker.configured ? status.worker.displayName : 'Worker not configured'}
            </div>
          </div>
          <div>
            <div className="text-[#64748B]">Firebase Auth / Firestore</div>
            <div className="mt-1 text-[#E2E8F0] font-medium">
              {status?.firebase.configured ? `Connected (${status.firebase.projectId})` : 'Not configured'}
            </div>
          </div>
          <div>
            <div className="text-[#64748B]">Billing protection</div>
            <div className="mt-1 text-[#E2E8F0] font-medium">Auto-upgrade disabled</div>
          </div>
        </div>
      </section>

      {/* Recent Jobs Table */}
      <section className="bg-[#12161B] border border-[#202630] rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-[#202630] flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">Recent job activity</h3>
          <button
            type="button"
            onClick={() => onNavigate('jobs')}
            className="text-xs font-medium text-[#60A5FA] hover:text-[#93C5FD] whitespace-nowrap cursor-pointer min-h-[32px]"
          >
            View full queue
          </button>
        </div>

        {recentJobs.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm text-[#94A3B8]">No jobs have been executed yet.</p>
            <p className="mt-1 text-xs text-[#64748B]">
              Run a probe or render test in the Engine Test Lab to record real worker status.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#202630] text-xs text-[#64748B] font-medium">
                  <th className="py-3 px-5">Job</th>
                  <th className="py-3 px-4">Mode</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#202630] text-sm">
                {recentJobs.slice(0, 5).map((job) => {
                  const meta = jobStatusMeta(job.status);
                  return (
                    <tr key={job.id} className="hover:bg-[#171C23] transition-colors">
                      <td className="py-3 px-5">
                        <div className="font-medium text-[#F1F5F9]">{job.title}</div>
                        <div className="text-xs text-[#64748B] font-mono tabular-nums">{job.id}</div>
                      </td>
                      <td className="py-3 px-4 text-xs text-[#94A3B8] whitespace-nowrap">
                        {job.mode === '2d_cartoon' ? '2D Cartoon' : 'Realistic Video'}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <StatusText label={meta.label} tone={meta.tone} />
                      </td>
                      <td className="py-3 px-5 text-right text-xs text-[#94A3B8] font-mono tabular-nums whitespace-nowrap">
                        {formatTimestamp(job.updatedAt)}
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
  );
}
