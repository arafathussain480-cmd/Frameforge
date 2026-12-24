import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Clock,
  PauseCircle,
  RotateCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { formatDurationMs } from '../lib/api';
import type { TimelineStageStatus, TimelineStepSummary } from '../lib/pipelineTimeline';

interface ProductionTimelineProps {
  steps: TimelineStepSummary[];
  selectedKey: TimelineStepSummary['key'] | null;
  onSelectStep: (key: TimelineStepSummary['key']) => void;
}

function getNodeVisuals(step: TimelineStepSummary): {
  icon: typeof CheckCircle2;
  accentText: string;
  nodeBorder: string;
  nodeBg: string;
  connectorColor: string;
} {
  const status: TimelineStageStatus = step.status;
  if (step.isStuck) {
    return {
      icon: AlertTriangle,
      accentText: 'text-[#F87171]',
      nodeBorder: 'border-[#7F1D1D]',
      nodeBg: 'bg-[#191015]',
      connectorColor: 'bg-[#7F1D1D]',
    };
  }
  switch (status) {
    case 'completed':
      return {
        icon: CheckCircle2,
        accentText: 'text-[#22C55E]',
        nodeBorder: 'border-[#1F4D36]',
        nodeBg: 'bg-[#0B1715]',
        connectorColor: 'bg-[#22C55E]/60',
      };
    case 'running':
      return {
        icon: Clock,
        accentText: 'text-[#60A5FA]',
        nodeBorder: 'border-[#2563EB]',
        nodeBg: 'bg-[#0F1B33]',
        connectorColor: 'bg-[#3B82F6]/60',
      };
    case 'retrying':
      return {
        icon: RotateCw,
        accentText: 'text-[#FACC15]',
        nodeBorder: 'border-[#6B4F14]',
        nodeBg: 'bg-[#19150B]',
        connectorColor: 'bg-[#EAB308]/50',
      };
    case 'waiting_approval':
      return {
        icon: ShieldCheck,
        accentText: 'text-[#FBBF24]',
        nodeBorder: 'border-[#785314]',
        nodeBg: 'bg-[#19140A]',
        connectorColor: 'bg-[#F59E0B]/50',
      };
    case 'blocked':
    case 'failed':
      return {
        icon: XCircle,
        accentText: 'text-[#F87171]',
        nodeBorder: 'border-[#6D242C]',
        nodeBg: 'bg-[#1A1016]',
        connectorColor: 'bg-[#EF4444]/50',
      };
    case 'paused':
      return {
        icon: PauseCircle,
        accentText: 'text-[#94A3B8]',
        nodeBorder: 'border-[#334155]',
        nodeBg: 'bg-[#0F1522]',
        connectorColor: 'bg-[#334155]',
      };
    case 'queued':
      return {
        icon: Clock,
        accentText: 'text-[#93C5FD]',
        nodeBorder: 'border-[#293B5F]',
        nodeBg: 'bg-[#0D1628]',
        connectorColor: 'bg-[#334155]',
      };
    default:
      return {
        icon: CircleDashed,
        accentText: 'text-[#64748B]',
        nodeBorder: 'border-[#1C2538]',
        nodeBg: 'bg-[#090D16]',
        connectorColor: 'bg-[#1C2538]',
      };
  }
}

export function ProductionTimeline({
  steps,
  selectedKey,
  onSelectStep,
}: ProductionTimelineProps) {
  return (
    <div className="px-5 py-4 border-b border-[#1C2538] bg-[#080C15]">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
          Production Pipeline Timeline
        </span>
        <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
          Click any stage to inspect live telemetry, timing &amp; sub-steps
        </span>
      </div>

      {/* Desktop & Tablet Horizontal Connected Timeline */}
      <div className="hidden md:block overflow-x-auto pb-1">
        <div className="flex items-stretch min-w-max">
          {steps.map((step, idx) => {
            const visuals = getNodeVisuals(step);
            const Icon = visuals.icon;
            const isSelected = selectedKey === step.key;
            const hasConnector = idx < steps.length - 1;

            return (
              <div key={step.key} className="flex items-center">
                <button
                  type="button"
                  onClick={() => onSelectStep(step.key)}
                  aria-current={step.status === 'running' || step.status === 'waiting_approval' ? 'step' : undefined}
                  className={`w-[164px] min-h-[84px] p-2.5 rounded-lg border text-left transition-colors cursor-pointer flex flex-col justify-between ${
                    isSelected
                      ? 'border-[#3B82F6] bg-[#101C34] ring-1 ring-[#3B82F6]/40'
                      : `${visuals.nodeBorder} ${visuals.nodeBg} hover:border-[#334568]`
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[10px] font-mono tabular-nums text-[#64748B]">
                      {String(step.index).padStart(2, '0')}
                    </span>
                    <Icon className={`w-3.5 h-3.5 shrink-0 ${visuals.accentText}`} aria-hidden="true" />
                  </div>

                  <div className="mt-1">
                    <div className="text-xs font-semibold text-[#F1F5F9] truncate" title={step.title}>
                      {step.shortTitle}
                    </div>
                    <div className={`text-[11px] mt-0.5 truncate ${visuals.accentText}`}>
                      {step.isStuck
                        ? 'Possible stall'
                        : step.isSlowActive
                          ? 'Slow · Active'
                          : step.statusLabel}
                    </div>
                  </div>

                  <div className="mt-1.5 flex items-center justify-between gap-1.5 text-[10px] font-mono tabular-nums text-[#64748B]">
                    <span>
                      {step.elapsedMs !== null ? formatDurationMs(step.elapsedMs) : '—'}
                    </span>
                    <span>
                      {step.progressPercent !== null
                        ? `${step.progressPercent}%`
                        : step.status === 'running'
                          ? 'Active'
                          : '—'}
                    </span>
                  </div>
                </button>

                {hasConnector && (
                  <div
                    aria-hidden="true"
                    className={`w-4 h-px shrink-0 ${visuals.connectorColor}`}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Mobile Compact Vertical Connected Timeline */}
      <div className="md:hidden space-y-2">
        {steps.map((step) => {
          const visuals = getNodeVisuals(step);
          const Icon = visuals.icon;
          const isSelected = selectedKey === step.key;
          return (
            <button
              key={step.key}
              type="button"
              onClick={() => onSelectStep(step.key)}
              className={`w-full min-h-[48px] px-3 py-2.5 rounded-lg border text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                isSelected
                  ? 'border-[#3B82F6] bg-[#101C34]'
                  : `${visuals.nodeBorder} ${visuals.nodeBg}`
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Icon className={`w-4 h-4 shrink-0 ${visuals.accentText}`} aria-hidden="true" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#F1F5F9] truncate">
                    {String(step.index).padStart(2, '0')}. {step.title}
                  </div>
                  <div className={`text-[11px] truncate ${visuals.accentText}`}>
                    {step.isStuck ? 'Possible stall' : step.statusLabel}
                  </div>
                </div>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-[#94A3B8] shrink-0">
                {step.elapsedMs !== null ? formatDurationMs(step.elapsedMs) : '—'}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
