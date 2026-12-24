import { ExternalLink } from 'lucide-react';
import { formatBytes, formatTimestamp } from '../lib/api';
import type { RenderArtifact, RenderJob } from '../types';
import { StatusText, jobStatusMeta } from './StatusText';

interface RenderHistoryPageProps {
  jobs: RenderJob[];
  artifacts: RenderArtifact[];
}

export function RenderHistoryPage({ jobs, artifacts }: RenderHistoryPageProps) {
  const finishedJobs = jobs.filter(
    (j) => j.status === 'completed' || j.status === 'failed' || j.status === 'blocked' || j.status === 'cancelled',
  );

  return (
    <div className="space-y-6">
      <div className="pb-5 border-b border-[#202630]">
        <h2 className="text-xl lg:text-2xl font-semibold tracking-tight text-[#F8FAFC]">
          Render history
        </h2>
        <p className="mt-1 text-sm text-[#94A3B8]">
          Permanent log of completed, failed, blocked, and cancelled runs along with validated output metadata.
        </p>
      </div>

      {/* Verified Artifacts */}
      <section className="bg-[#12161B] border border-[#202630] rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-[#202630]">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">Verified video artifacts</h3>
        </div>
        {artifacts.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm text-[#94A3B8]">No verified render outputs exist yet.</p>
            <p className="mt-1 text-xs text-[#64748B]">
              Outputs appear here only after remote rendering and ffprobe validation succeed.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#202630]">
            {artifacts.map((art) => (
              <div key={art.id} className="p-5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-[#F1F5F9]">{art.filename}</div>
                    <div className="mt-1 text-xs text-[#94A3B8] font-mono tabular-nums">
                      {art.codec ?? 'unknown'} · {art.width ?? '?'}×{art.height ?? '?'} ·{' '}
                      {art.durationSeconds?.toFixed(2) ?? '?'}s · {formatBytes(art.sizeBytes)} · {formatTimestamp(art.createdAt)}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <StatusText
                      label={art.verifiedPlayable ? 'Verified playable' : 'Unverified'}
                      tone={art.verifiedPlayable ? 'success' : 'warning'}
                    />
                    {art.externalUrl && (
                      <a
                        href={art.externalUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#60A5FA] hover:text-[#93C5FD]"
                      >
                        <span>GitHub Run</span>
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
                {art.localPath && (
                  <video
                    controls
                    playsInline
                    preload="metadata"
                    className="w-full max-w-xl aspect-video bg-black rounded-lg border border-[#262E3A]"
                    src={`/api/artifacts/${encodeURIComponent(art.id)}/video`}
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Finished Jobs */}
      <section className="bg-[#12161B] border border-[#202630] rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-[#202630]">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">Completed & failed jobs</h3>
        </div>
        {finishedJobs.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm text-[#94A3B8]">No historical jobs recorded yet.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#202630] text-xs text-[#64748B] font-medium">
                  <th className="py-3 px-5">Job</th>
                  <th className="py-3 px-4">Engine</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Notes</th>
                  <th className="py-3 px-5 text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#202630] text-xs">
                {finishedJobs.map((job) => {
                  const meta = jobStatusMeta(job.status);
                  return (
                    <tr key={job.id} className="hover:bg-[#171C23]">
                      <td className="py-3 px-5">
                        <div className="text-sm font-medium text-[#F1F5F9]">{job.title}</div>
                        <div className="text-[#64748B] font-mono tabular-nums">{job.id}</div>
                      </td>
                      <td className="py-3 px-4 text-[#CBD5E1] whitespace-nowrap">{job.engine}</td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <StatusText label={meta.label} tone={meta.tone} />
                      </td>
                      <td className="py-3 px-4 text-[#94A3B8] max-w-xs truncate">
                        {job.errorMessage ?? 'Completed normally'}
                      </td>
                      <td className="py-3 px-5 text-right text-[#94A3B8] font-mono tabular-nums whitespace-nowrap">
                        {formatTimestamp(job.completedAt ?? job.updatedAt)}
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
