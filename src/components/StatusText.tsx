import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Clock,
  PauseCircle,
  XCircle,
} from 'lucide-react';

export type StatusTone = 'success' | 'warning' | 'error' | 'info' | 'muted';

const TONE_CLASSES: Record<StatusTone, string> = {
  success: 'text-[#22C55E]',
  warning: 'text-[#EAB308]',
  error: 'text-[#EF4444]',
  info: 'text-[#60A5FA]',
  muted: 'text-[#94A3B8]',
};

interface StatusTextProps {
  label: string;
  tone: StatusTone;
  className?: string;
}

export function StatusText({ label, tone, className = '' }: StatusTextProps) {
  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'warning'
        ? AlertTriangle
        : tone === 'error'
          ? XCircle
          : tone === 'info'
            ? Clock
            : label.toLowerCase().includes('paused')
              ? PauseCircle
              : CircleDashed;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${TONE_CLASSES[tone]} ${className}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function jobStatusMeta(status: string): { label: string; tone: StatusTone } {
  switch (status) {
    case 'completed':
      return { label: 'Completed', tone: 'success' };
    case 'running':
      return { label: 'Running', tone: 'info' };
    case 'retrying':
      return { label: 'Retrying', tone: 'warning' };
    case 'queued':
      return { label: 'Queued', tone: 'warning' };
    case 'waiting':
      return { label: 'Waiting', tone: 'muted' };
    case 'waiting_approval':
      return { label: 'Waiting for Approval', tone: 'warning' };
    case 'paused':
      return { label: 'Paused', tone: 'muted' };
    case 'blocked':
      return { label: 'Blocked', tone: 'error' };
    case 'failed':
      return { label: 'Failed', tone: 'error' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'muted' };
    default:
      return { label: 'Not tested', tone: 'muted' };
  }
}

export function providerStatusMeta(status: string): { label: string; tone: StatusTone } {
  switch (status) {
    case 'verified_free':
      return { label: 'Verified (free tier)', tone: 'success' };
    case 'evaluating':
      return { label: 'Evaluating', tone: 'info' };
    case 'quota_exhausted':
      return { label: 'Quota exhausted', tone: 'warning' };
    case 'paid_only_blocked':
      return { label: 'Paid only (blocked)', tone: 'error' };
    case 'unavailable':
      return { label: 'Unavailable', tone: 'error' };
    default:
      return { label: 'Not tested', tone: 'muted' };
  }
}
