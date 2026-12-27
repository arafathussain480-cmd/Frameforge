import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Copy, Download, ShieldAlert } from 'lucide-react';
import { api } from '../lib/api';
import type { MonetizationPolicyReport, PolicyCheckStatus } from '../types';

interface MonetizationPolicyCardProps {
  runId: string;
  report: MonetizationPolicyReport;
  hasSubtitles?: boolean;
  subtitleTimingSource?: string;
  postProcessWarnings?: string[];
}

function statusBadge(status: PolicyCheckStatus) {
  if (status === 'problem') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#FCA5A5]">
        <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
        Problem
      </span>
    );
  }
  if (status === 'warning') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#FCD34D]">
        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
        Warning
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#86EFAC]">
      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
      Pass
    </span>
  );
}

export function MonetizationPolicyCard({
  runId,
  report,
  hasSubtitles,
  subtitleTimingSource,
  postProcessWarnings,
}: MonetizationPolicyCardProps) {
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const copyText = (field: string, value: string) => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1800);
    });
  };

  return (
    <div className="px-5 py-4 border-b border-[#1C2538] bg-[#090D16] space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
            Monetization Policy Check & Upload Metadata
          </h4>
          <p className="text-[11px] text-[#64748B] mt-0.5">{report.disclaimer}</p>
        </div>
        <div className="flex items-center gap-3">
          {hasSubtitles && (
            <a
              href={api.getSubtitleDownloadUrl(runId)}
              download={`${runId}.srt`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[11px] text-[#E2E8F0]"
            >
              <Download className="w-3 h-3" aria-hidden="true" />
              <span>SRT{subtitleTimingSource ? ` (${subtitleTimingSource})` : ''}</span>
            </a>
          )}
          {statusBadge(report.overallStatus)}
        </div>
      </div>

      {postProcessWarnings && postProcessWarnings.length > 0 && (
        <div className="p-2.5 rounded bg-[#F59E0B]/10 border border-[#F59E0B]/30 space-y-1">
          {postProcessWarnings.map((w, i) => (
            <p key={i} className="text-[11px] text-[#FCD34D]">
              {w}
            </p>
          ))}
        </div>
      )}

      <ul className="divide-y divide-[#172033] text-xs">
        {report.checks.map((c) => (
          <li key={c.id} className="py-2 flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-[#E2E8F0]">{c.label}</div>
              <p className="text-[11px] text-[#94A3B8] mt-0.5">{c.reason}</p>
            </div>
            <div className="shrink-0">{statusBadge(c.status)}</div>
          </li>
        ))}
      </ul>

      {/* Copy-ready upload metadata */}
      <div className="p-3 rounded-lg bg-[#0C121E] border border-[#1C2538] space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-[#E2E8F0]">Ready-to-Copy Upload Metadata</span>
          <span className="text-[11px] font-mono text-[#94A3B8]">
            AI disclosure: {report.metadata.aiDisclosureNeeded ? 'YES' : 'NO'} · Made for kids:{' '}
            {report.metadata.madeForKids ? 'YES' : 'NO'}
          </span>
        </div>

        <div className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <span className="text-[10px] uppercase text-[#64748B]">Title</span>
              <p className="text-[#F1F5F9] break-words">{report.metadata.title}</p>
            </div>
            <button
              type="button"
              onClick={() => copyText('title', report.metadata.title)}
              className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[10px] text-[#CBD5E1] cursor-pointer"
            >
              <Copy className="w-3 h-3" aria-hidden="true" />
              {copiedField === 'title' ? 'Copied' : 'Copy'}
            </button>
          </div>

          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <span className="text-[10px] uppercase text-[#64748B]">Description</span>
              <p className="text-[#CBD5E1] whitespace-pre-line break-words">
                {report.metadata.description}
              </p>
            </div>
            <button
              type="button"
              onClick={() => copyText('desc', report.metadata.description)}
              className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[10px] text-[#CBD5E1] cursor-pointer"
            >
              <Copy className="w-3 h-3" aria-hidden="true" />
              {copiedField === 'desc' ? 'Copied' : 'Copy'}
            </button>
          </div>

          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <span className="text-[10px] uppercase text-[#64748B]">Tags</span>
              <p className="text-[#94A3B8] break-words">{report.metadata.tags.join(', ')}</p>
            </div>
            <button
              type="button"
              onClick={() => copyText('tags', report.metadata.tags.join(', '))}
              className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[10px] text-[#CBD5E1] cursor-pointer"
            >
              <Copy className="w-3 h-3" aria-hidden="true" />
              {copiedField === 'tags' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        <div className="pt-2 border-t border-[#1C2538] text-[11px] text-[#64748B] space-y-0.5">
          <p>{report.metadata.youtubeNotes}</p>
          <p>{report.metadata.facebookNotes}</p>
        </div>
      </div>
    </div>
  );
}
