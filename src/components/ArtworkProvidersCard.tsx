import { Fragment, useEffect, useState } from 'react';
import { api, formatTimestamp } from '../lib/api';
import type {
  ArtworkProviderRegistrySnapshot,
  ArtworkTaskType,
  RegisteredArtworkProviderId,
  RegisteredArtworkProviderView,
} from '../types';
import { StatusText } from './StatusText';

interface ArtworkProvidersCardProps {
  isAdmin: boolean;
  canCheckAccount?: boolean;
}

const TASK_LABELS: Record<ArtworkTaskType, { title: string; subtitle: string; cartoonRestricted: boolean }> = {
  character_generation: {
    title: 'Character Generation',
    subtitle: 'Opaque reference sheets & design concepts (strict alpha gate still governs Synfig rigs)',
    cartoonRestricted: true,
  },
  character_editing: {
    title: 'Character Editing / i2i',
    subtitle: 'Single startingImage reference variation on supported models (Krea 2 Turbo)',
    cartoonRestricted: true,
  },
  environment_artwork: {
    title: 'Environment Artwork',
    subtitle: 'Opaque 2D cartoon episode backgrounds cached to Cloudinary',
    cartoonRestricted: true,
  },
  props_generation: {
    title: 'Props Generation',
    subtitle: 'Scene prop concepts (animated props still require transparent PNG validation)',
    cartoonRestricted: true,
  },
  thumbnails: {
    title: 'Thumbnails (Non-Cartoon)',
    subtitle: 'FLUX 2 Klein 4B allowed here and on realistic_cinematic only',
    cartoonRestricted: false,
  },
};

const ALL_TASKS: ArtworkTaskType[] = [
  'character_generation',
  'character_editing',
  'environment_artwork',
  'props_generation',
  'thumbnails',
];

function statusForProvider(p: RegisteredArtworkProviderView): {
  label: string;
  tone: 'success' | 'warning' | 'error' | 'muted';
} {
  if (!p.enabled) return { label: 'DISABLED', tone: 'muted' };
  if (p.paused) return { label: 'PAUSED', tone: 'warning' };
  if (p.eligibleForRuntime) return { label: 'READY', tone: 'success' };
  return { label: 'BLOCKED', tone: 'warning' };
}

function safeFormatNumber(value: number | null | undefined): string {
  return (typeof value === 'number' && Number.isFinite(value) ? value : 0).toLocaleString();
}

function formatUtcResetDay(resetsAtUtc?: string | null, dayUtc?: string | null): string {
  if (typeof resetsAtUtc === 'string' && resetsAtUtc.length >= 10) {
    return resetsAtUtc.slice(0, 10);
  }
  if (typeof dayUtc === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dayUtc)) {
    const parsed = new Date(`${dayUtc}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime())) {
      parsed.setUTCDate(parsed.getUTCDate() + 1);
      return parsed.toISOString().slice(0, 10);
    }
  }
  return '00:00';
}

export function ArtworkProvidersCard({ isAdmin, canCheckAccount = isAdmin }: ArtworkProvidersCardProps) {
  const [snapshot, setSnapshot] = useState<ArtworkProviderRegistrySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [editingProviderId, setEditingProviderId] = useState<RegisteredArtworkProviderId | null>(null);
  const [editForm, setEditForm] = useState<{
    enabled: boolean;
    priority: string;
    dailyGenerationLimit: string;
    monthlyGenerationLimit: string;
    defaultWidth: string;
    defaultHeight: string;
    defaultSteps: string;
  } | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [productionPlan, setProductionPlan] = useState<import('../types').MonthlyProductionPacingStatus | null>(null);
  const [characterPacks, setCharacterPacks] = useState<import('../types').CharacterPackRecord[]>([]);

  const load = async () => {
    setLoading(true);
    try {
      const [data, planData, packsData] = await Promise.all([
        api.getArtworkProviders(),
        api.getProductionPlan().catch(() => null),
        api.getCharacterPacks().catch(() => ({ packs: [] })),
      ]);
      setSnapshot(data);
      if (planData) setProductionPlan(planData);
      if (packsData?.packs) setCharacterPacks(packsData.packs);
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to load artwork provider registry.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openEditor = (p: RegisteredArtworkProviderView) => {
    setEditingProviderId(p.providerId);
    setEditForm({
      enabled: p.enabled,
      priority: String(p.priority),
      dailyGenerationLimit: String(p.dailyGenerationLimit),
      monthlyGenerationLimit: String(p.monthlyGenerationLimit),
      defaultWidth: String(p.defaultWidth),
      defaultHeight: String(p.defaultHeight),
      defaultSteps: String(p.defaultSteps),
    });
    setFeedback(null);
  };

  const handleSaveProvider = async (providerId: RegisteredArtworkProviderId) => {
    if (!isAdmin || !editForm) return;
    setBusyKey(`save:${providerId}`);
    setFeedback(null);
    try {
      const res = await api.updateArtworkProvider(providerId, {
        enabled: editForm.enabled,
        priority: Math.max(1, Math.min(100, Math.trunc(Number(editForm.priority) || 1))),
        dailyGenerationLimit: Math.max(0, Math.trunc(Number(editForm.dailyGenerationLimit) || 0)),
        monthlyGenerationLimit: Math.max(0, Math.trunc(Number(editForm.monthlyGenerationLimit) || 0)),
        maxDailySpendUsd: 0,
        maxMonthlySpendUsd: 0,
        defaultWidth: Math.max(256, Math.trunc(Number(editForm.defaultWidth) || 1024)),
        defaultHeight: Math.max(256, Math.trunc(Number(editForm.defaultHeight) || 1024)),
        defaultSteps: Math.max(1, Math.min(50, Math.trunc(Number(editForm.defaultSteps) || 8))),
      });
      setSnapshot(res.snapshot);
      setEditingProviderId(null);
      setEditForm(null);
      setFeedback({ tone: 'success', text: `Updated ${res.provider.displayName} ($0 limit enforced).` });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to update artwork provider.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleTogglePause = async (p: RegisteredArtworkProviderView) => {
    if (!isAdmin) return;
    setBusyKey(`pause:${p.providerId}`);
    setFeedback(null);
    try {
      const nextPaused = !p.paused;
      const res = await api.toggleArtworkProviderPause(
        p.providerId,
        nextPaused,
        nextPaused ? 'Paused manually in Settings by administrator.' : undefined,
      );
      setSnapshot(res.snapshot);
      setFeedback({
        tone: 'success',
        text: nextPaused
          ? `Paused ${res.provider.displayName}.`
          : `Resumed ${res.provider.displayName}.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to toggle provider pause state.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleEnableQuick = async (p: RegisteredArtworkProviderView) => {
    if (!isAdmin) return;
    setBusyKey(`enable:${p.providerId}`);
    setFeedback(null);
    try {
      const res = await api.updateArtworkProvider(p.providerId, {
        enabled: !p.enabled,
        maxDailySpendUsd: 0,
        maxMonthlySpendUsd: 0,
      });
      setSnapshot(res.snapshot);
      setFeedback({
        tone: 'success',
        text: `${res.provider.displayName} ${res.provider.enabled ? 'enabled' : 'disabled'}.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to toggle provider.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleMoveRoute = async (
    task: ArtworkTaskType,
    currentOrder: RegisteredArtworkProviderId[],
    index: number,
    direction: -1 | 1,
  ) => {
    if (!isAdmin) return;
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= currentOrder.length) return;
    const nextOrder = [...currentOrder];
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(targetIndex, 0, moved);

    setBusyKey(`route:${task}`);
    setFeedback(null);
    try {
      const res = await api.updateArtworkRouting(task, nextOrder);
      setSnapshot(res.snapshot);
      setFeedback({
        tone: 'success',
        text: `Updated fallback priority order for ${TASK_LABELS[task].title}.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to update task routing.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleTaskCandidate = async (
    task: ArtworkTaskType,
    providerId: RegisteredArtworkProviderId,
    currentOrder: RegisteredArtworkProviderId[],
  ) => {
    if (!isAdmin) return;
    const exists = currentOrder.includes(providerId);
    if (exists && currentOrder.length <= 1) {
      setFeedback({
        tone: 'error',
        text: `Each task must keep at least one configured provider in its routing chain.`,
      });
      return;
    }
    const nextOrder = exists
      ? currentOrder.filter((id) => id !== providerId)
      : [...currentOrder, providerId];

    setBusyKey(`route:${task}`);
    setFeedback(null);
    try {
      const res = await api.updateArtworkRouting(task, nextOrder);
      setSnapshot(res.snapshot);
      setFeedback({
        tone: 'success',
        text: `${exists ? 'Removed' : 'Added'} ${providerId} in ${TASK_LABELS[task].title} routing.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to update task routing.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCheckSogniAccount = async () => {
    if (!canCheckAccount) return;
    setBusyKey('check-sogni');
    setFeedback(null);
    try {
      const res = await api.checkSogniAccount();
      setSnapshot(res.snapshot);
      setFeedback({
        tone: res.eligibility.eligibleForFreeGeneration ? 'success' : 'error',
        text: res.eligibility.eligibleForFreeGeneration
          ? `Sogni free account verified (${res.eligibility.freeSparkAvailable.toFixed(1)} free Spark available; paid Spark isolated).`
          : res.eligibility.blockingReason ?? 'Sogni account failed free-tier eligibility check.',
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to check Sogni account eligibility.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const sogniBudget = snapshot?.budgets.sogniSpark ?? null;
  const cfBudget = snapshot?.budgets.cloudflareNeurons ?? null;
  const sogniPct =
    sogniBudget && sogniBudget.effectiveMonthlyLimitSpark > 0
      ? Math.min(100, Math.round((sogniBudget.monthlyAccountedSpark / sogniBudget.effectiveMonthlyLimitSpark) * 100))
      : 0;
  const cfLimit = typeof cfBudget?.effectiveDailyLimitNeurons === 'number' ? cfBudget.effectiveDailyLimitNeurons : 0;
  const cfUsed = typeof cfBudget?.totalAccountedNeurons === 'number' ? cfBudget.totalAccountedNeurons : 0;
  const cfPct = cfLimit > 0 ? Math.min(100, Math.round((cfUsed / cfLimit) * 100)) : 0;

  return (
    <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#202630]">
        <div>
          <h3 className="text-base font-semibold text-[#F8FAFC]">
            AI Artwork Providers &amp; $0 Multi-Provider Routing
          </h3>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Sogni Krea 2 Turbo (400 free Spark/mo), Cloudflare Leonardo Phoenix/Lucid (10,000 Neurons/day), and SenseNova. Max Spend locked at $0; paid fallback blocked.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusText label="Max Spend: $0.00" tone="success" />
          <StatusText label="Paid Fallback: Blocked" tone="success" />
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            className="px-2.5 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-xs text-[#E2E8F0] disabled:opacity-50 cursor-pointer"
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {feedback && (
        <p
          className={`text-xs px-3 py-2 rounded border ${
            feedback.tone === 'success'
              ? 'border-[#10B981]/30 bg-[#10B981]/10 text-[#6EE7B7]'
              : 'border-[#EF4444]/30 bg-[#EF4444]/10 text-[#FCA5A5]'
          }`}
        >
          {feedback.text}
        </p>
      )}

      {loading && !snapshot ? (
        <p className="text-xs text-[#64748B]">Loading multi-provider artwork registry...</p>
      ) : snapshot ? (
        <>
          {/* Shared Free Quota Meters */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {/* Sogni Free Spark Meter */}
            <div className="p-3.5 rounded-lg bg-[#0D1014] border border-[#202630] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#F8FAFC]">Sogni Free Monthly Spark</span>
                <StatusText
                  label={
                    sogniBudget?.pausedQuotaExhausted
                      ? 'QUOTA PAUSED'
                      : sogniBudget?.accountSnapshot?.eligibleForFreeGeneration
                        ? 'ACCOUNT ELIGIBLE'
                        : 'FREE SPARK ONLY'
                  }
                  tone={
                    sogniBudget?.pausedQuotaExhausted
                      ? 'warning'
                      : sogniBudget?.accountSnapshot?.eligibleForFreeGeneration
                        ? 'success'
                        : 'muted'
                  }
                />
              </div>
              {sogniBudget && (
                <>
                  <div className="flex items-baseline justify-between text-[#CBD5E1] tabular-nums">
                    <span>
                      {sogniBudget.monthlyAccountedSpark.toFixed(1)} / {sogniBudget.effectiveMonthlyLimitSpark} Spark used ({sogniBudget.monthUtc})
                    </span>
                    <span className="text-[11px] text-[#94A3B8]">
                      Remaining: {sogniBudget.remainingMonthlySpark.toFixed(1)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[#1E293B] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        sogniPct >= 100
                          ? 'bg-[#EF4444]'
                          : sogniPct >= 85
                            ? 'bg-[#F97316]'
                            : 'bg-[#22C55E]'
                      }`}
                      style={{ width: `${sogniPct}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
                    <span>
                      Hard limit: {sogniBudget.hardFreeMonthlyLimitSpark} Spark/mo · Resets {sogniBudget.resetsAtMonthlyUtc.slice(0, 10)} UTC
                    </span>
                    <span>
                      Settled: {sogniBudget.monthlySettledSpark.toFixed(1)} · In-flight: {sogniBudget.inFlightCount}
                    </span>
                  </div>
                  {sogniBudget.reservePolicy && (
                    <div className="p-2 rounded bg-[#131922] border border-[#1E2530] text-[11px] space-y-1">
                      <div className="flex items-center justify-between text-[#E2E8F0] font-medium">
                        <span>70% Conservative Reserve Policy</span>
                        <span className="text-[#38BDF8]">
                          {sogniBudget.reservePolicy.reservedSpark.toFixed(1)} Spark Reserved
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-x-2 text-[10px] text-[#94A3B8]">
                        <span>Spendable: <strong className="text-[#A7F3D0]">{sogniBudget.reservePolicy.spendableSpark.toFixed(1)}</strong> Spark</span>
                        <span>Daily Allowance: <strong className="text-[#FDE047]">{sogniBudget.reservePolicy.sustainableDailyAllowance.toFixed(2)}</strong> Spark/day</span>
                        <span>Cycle Left: {sogniBudget.reservePolicy.remainingDaysInCycle} days</span>
                      </div>
                      <p className="text-[10px] text-[#64748B]">
                        70% of monthly free spark is reserved for reference-conditioned turnaround views; daily pacing prevents premature quota exhaustion.
                      </p>
                    </div>
                  )}
                  {sogniBudget.accountSnapshot ? (
                    <div className="pt-2 border-t border-[#1E2530] text-[11px] space-y-1">
                      <div className="flex flex-wrap gap-x-3 text-[#94A3B8] tabular-nums">
                        <span>Free Spark: <strong className="text-[#E2E8F0]">{sogniBudget.accountSnapshot.freeSparkAvailable.toFixed(1)}</strong></span>
                        <span>Paid Spark (Locked/$0): <strong className="text-[#64748B]">{sogniBudget.accountSnapshot.premiumSparkBalance.toFixed(1)}</strong></span>
                        <span>
                          Payment Gate:{' '}
                          <strong className={sogniBudget.accountSnapshot.paymentVerifiedOrExempt ? 'text-[#6EE7B7]' : 'text-[#FCD34D]'}>
                            {sogniBudget.accountSnapshot.paymentVerifiedOrExempt ? 'Verified / Exempt' : 'Verification Required'}
                          </strong>
                        </span>
                      </div>
                      {sogniBudget.accountSnapshot.blockingReason && (
                        <p className="text-[#FCD34D]">{sogniBudget.accountSnapshot.blockingReason}</p>
                      )}
                    </div>
                  ) : (
                    <p className="text-[11px] text-[#64748B]">
                      Account verification not yet polled on this node. Run check when Sogni API key is configured.
                    </p>
                  )}
                  <div className="pt-1">
                    <button
                      type="button"
                      disabled={!canCheckAccount || busyKey === 'check-sogni'}
                      onClick={() => void handleCheckSogniAccount()}
                      className="px-2.5 py-1 rounded border border-[#2A3342] bg-[#0B0F1A] hover:border-[#3B82F6] text-[11px] text-[#E2E8F0] disabled:opacity-50 cursor-pointer"
                    >
                      {busyKey === 'check-sogni' ? 'Checking Sogni Account...' : 'Verify Sogni Account & Free Balance'}
                    </button>
                  </div>
                </>
              )}
            </div>

            {/* Cloudflare Free Neurons Meter */}
            <div className="p-3.5 rounded-lg bg-[#0D1014] border border-[#202630] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#F8FAFC]">Cloudflare Workers AI Free Daily Neurons</span>
                <StatusText
                  label={cfBudget && (cfBudget.remainingNeurons ?? 0) > 0 ? 'WITHIN FREE CAP' : 'CAP REACHED'}
                  tone={cfBudget && (cfBudget.remainingNeurons ?? 0) > 0 ? 'success' : 'warning'}
                />
              </div>
              {cfBudget && (
                <>
                  <div className="flex items-baseline justify-between text-[#CBD5E1] tabular-nums">
                    <span>
                      {safeFormatNumber(cfBudget.totalAccountedNeurons)} / {safeFormatNumber(cfBudget.effectiveDailyLimitNeurons)} Neurons ({cfBudget.dayUtc ?? '—'})
                    </span>
                    <span className="text-[11px] text-[#94A3B8]">
                      Remaining: {safeFormatNumber(cfBudget.remainingNeurons)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[#1E293B] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        cfPct >= 100
                          ? 'bg-[#EF4444]'
                          : cfPct >= 85
                            ? 'bg-[#F97316]'
                            : 'bg-[#3B82F6]'
                      }`}
                      style={{ width: `${cfPct}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
                    <span>
                      Hard limit: {safeFormatNumber(cfBudget.hardFreeLimitNeurons ?? cfBudget.hardFreeDailyLimitNeurons)} Neurons/day · Resets {formatUtcResetDay(cfBudget.resetsAtUtc, cfBudget.dayUtc)} UTC
                    </span>
                    <span>
                      Today: {cfBudget.recordCountToday ?? 0} reqs · Blocked: {cfBudget.quotaBlockedCountToday ?? 0}
                    </span>
                  </div>
                  <p className="pt-2 border-t border-[#1E2530] text-[11px] text-[#94A3B8]">
                    Shared across Leonardo Phoenix 1.0, Leonardo Lucid Origin, and non-cartoon FLUX 2 Klein 4B thumbnails.
                  </p>
                </>
              )}
            </div>
          </div>

          {/* Registered Providers Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#202630] text-[#94A3B8]">
                  <th className="py-2 pr-3 font-medium">Provider &amp; Model</th>
                  <th className="py-2 pr-3 font-medium">Capabilities &amp; Policy</th>
                  <th className="py-2 pr-3 font-medium">Caps / Usage</th>
                  <th className="py-2 pr-3 font-medium">Resolution / Steps</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  {isAdmin && <th className="py-2 text-right font-medium">Controls</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A2029]">
                {snapshot.providers.map((p) => {
                  const st = statusForProvider(p);
                  const isEditing = editingProviderId === p.providerId;
                  return (
                    <Fragment key={p.providerId}>
                      <tr>
                        <td className="py-2.5 pr-3 align-top">
                          <div className="font-medium text-[#E2E8F0]">
                            #{p.priority} · {p.displayName}
                          </div>
                          <div className="text-[11px] text-[#94A3B8] font-mono">{p.modelId}</div>
                          <div className="text-[10px] text-[#64748B] mt-0.5">{p.freeTierSummary}</div>
                          {p.runtimeBlockReasons.length > 0 && (
                            <div className="mt-1 text-[10px] text-[#FCD34D]">
                              {p.runtimeBlockReasons[0]}
                              {p.runtimeBlockReasons.length > 1 ? ` (+${p.runtimeBlockReasons.length - 1} more)` : ''}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 align-top text-[11px] text-[#CBD5E1] space-y-0.5">
                          <div>
                            T2I: {p.capabilities.supportsTextToImage ? 'Yes' : 'No'} · i2i:{' '}
                            {p.capabilities.supportsImageToImage ? 'Yes' : 'No'} · Native Alpha:{' '}
                            {p.capabilities.supportsTransparency ? 'Yes' : 'No (opaque)'}
                          </div>
                          <div className="text-[10px] text-[#64748B]">
                            Max Spend: $0/day · $0/mo
                            {p.capabilities.forbiddenForCartoonArtwork
                              ? ' · Cartoon Tasks Strictly Blocked'
                              : ''}
                          </div>
                          <div className="text-[10px] text-[#64748B] max-w-[280px]">
                            {p.commercialLicenseNote}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 align-top text-[11px] text-[#CBD5E1] tabular-nums whitespace-nowrap">
                          <div>
                            Day: {p.dailyUsedCount} / {p.dailyGenerationLimit}
                          </div>
                          <div>
                            Month: {p.monthlyUsedCount} / {p.monthlyGenerationLimit}
                          </div>
                          <div className="text-[10px] text-[#64748B]">
                            Env: {p.configuredInEnv ? 'Configured' : 'Key Missing'}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 align-top text-[11px] text-[#CBD5E1] tabular-nums whitespace-nowrap">
                          <div>
                            {p.defaultWidth} × {p.defaultHeight}
                          </div>
                          <div className="text-[10px] text-[#64748B]">{p.defaultSteps} steps</div>
                        </td>
                        <td className="py-2.5 pr-3 align-top whitespace-nowrap">
                          <StatusText label={st.label} tone={st.tone} />
                        </td>
                        {isAdmin && (
                          <td className="py-2.5 align-top text-right whitespace-nowrap space-x-1.5">
                            <button
                              type="button"
                              disabled={busyKey === `enable:${p.providerId}`}
                              onClick={() => void handleToggleEnableQuick(p)}
                              className="px-2 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[11px] text-[#E2E8F0] cursor-pointer disabled:opacity-50"
                            >
                              {p.enabled ? 'Disable' : 'Enable'}
                            </button>
                            <button
                              type="button"
                              disabled={busyKey === `pause:${p.providerId}`}
                              onClick={() => void handleTogglePause(p)}
                              className="px-2 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[11px] text-[#FCD34D] cursor-pointer disabled:opacity-50"
                            >
                              {p.paused ? 'Resume' : 'Pause'}
                            </button>
                            <button
                              type="button"
                              onClick={() => (isEditing ? setEditingProviderId(null) : openEditor(p))}
                              className="px-2 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[11px] text-[#93C5FD] cursor-pointer"
                            >
                              {isEditing ? 'Close' : 'Configure'}
                            </button>
                          </td>
                        )}
                      </tr>
                      {isAdmin && isEditing && editForm && (
                        <tr className="bg-[#0D1014]">
                          <td colSpan={6} className="p-3.5 space-y-3 border-t border-[#202630]">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-medium text-[#F8FAFC]">
                                Configure {p.displayName} ($0 Max Spend Locked)
                              </span>
                              <label className="flex items-center gap-2 text-xs text-[#E2E8F0] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={editForm.enabled}
                                  onChange={(e) =>
                                    setEditForm((prev) => (prev ? { ...prev, enabled: e.target.checked } : prev))
                                  }
                                  className="accent-[#10B981]"
                                />
                                <span>Enabled</span>
                              </label>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
                              <label className="space-y-1">
                                <span className="block text-[10px] text-[#94A3B8]">Priority (1=highest)</span>
                                <input
                                  type="number"
                                  min={1}
                                  max={100}
                                  value={editForm.priority}
                                  onChange={(e) =>
                                    setEditForm((prev) => (prev ? { ...prev, priority: e.target.value } : prev))
                                  }
                                  className="w-full px-2 py-1 rounded bg-[#12161B] border border-[#2D3748] text-xs text-[#F8FAFC] tabular-nums"
                                />
                              </label>
                              <label className="space-y-1">
                                <span className="block text-[10px] text-[#94A3B8]">Daily Cap</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={10000}
                                  value={editForm.dailyGenerationLimit}
                                  onChange={(e) =>
                                    setEditForm((prev) =>
                                      prev ? { ...prev, dailyGenerationLimit: e.target.value } : prev,
                                    )
                                  }
                                  className="w-full px-2 py-1 rounded bg-[#12161B] border border-[#2D3748] text-xs text-[#F8FAFC] tabular-nums"
                                />
                              </label>
                              <label className="space-y-1">
                                <span className="block text-[10px] text-[#94A3B8]">Monthly Cap</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={100000}
                                  value={editForm.monthlyGenerationLimit}
                                  onChange={(e) =>
                                    setEditForm((prev) =>
                                      prev ? { ...prev, monthlyGenerationLimit: e.target.value } : prev,
                                    )
                                  }
                                  className="w-full px-2 py-1 rounded bg-[#12161B] border border-[#2D3748] text-xs text-[#F8FAFC] tabular-nums"
                                />
                              </label>
                              <label className="space-y-1">
                                <span className="block text-[10px] text-[#94A3B8]">Width (px)</span>
                                <input
                                  type="number"
                                  min={256}
                                  max={2560}
                                  step={8}
                                  value={editForm.defaultWidth}
                                  onChange={(e) =>
                                    setEditForm((prev) =>
                                      prev ? { ...prev, defaultWidth: e.target.value } : prev,
                                    )
                                  }
                                  className="w-full px-2 py-1 rounded bg-[#12161B] border border-[#2D3748] text-xs text-[#F8FAFC] tabular-nums"
                                />
                              </label>
                              <label className="space-y-1">
                                <span className="block text-[10px] text-[#94A3B8]">Height (px)</span>
                                <input
                                  type="number"
                                  min={256}
                                  max={2560}
                                  step={8}
                                  value={editForm.defaultHeight}
                                  onChange={(e) =>
                                    setEditForm((prev) =>
                                      prev ? { ...prev, defaultHeight: e.target.value } : prev,
                                    )
                                  }
                                  className="w-full px-2 py-1 rounded bg-[#12161B] border border-[#2D3748] text-xs text-[#F8FAFC] tabular-nums"
                                />
                              </label>
                              <label className="space-y-1">
                                <span className="block text-[10px] text-[#94A3B8]">Default Steps</span>
                                <input
                                  type="number"
                                  min={1}
                                  max={50}
                                  value={editForm.defaultSteps}
                                  onChange={(e) =>
                                    setEditForm((prev) =>
                                      prev ? { ...prev, defaultSteps: e.target.value } : prev,
                                    )
                                  }
                                  className="w-full px-2 py-1 rounded bg-[#12161B] border border-[#2D3748] text-xs text-[#F8FAFC] tabular-nums"
                                />
                              </label>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={busyKey === `save:${p.providerId}`}
                                onClick={() => void handleSaveProvider(p.providerId)}
                                className="px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-medium text-white cursor-pointer disabled:opacity-50"
                              >
                                {busyKey === `save:${p.providerId}` ? 'Saving...' : 'Save Provider Config ($0 Limit)'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingProviderId(null)}
                                className="px-3 py-1.5 rounded-lg bg-[#1E2530] hover:bg-[#273140] text-xs text-[#94A3B8] cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Per-Task Routing Order */}
          <div className="pt-3 border-t border-[#202630] space-y-3">
            <div>
              <h4 className="text-sm font-semibold text-[#F8FAFC]">Per-Task Priority &amp; Free Fallback Routing</h4>
              <p className="text-[11px] text-[#94A3B8]">
                Automatic fallback switches only between enabled $0 free providers when free quotas exhaust or pause. FLUX 2 Klein 4B is permanently blocked from all 2D cartoon tasks.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              {ALL_TASKS.map((task) => {
                const order = snapshot.routing[task] ?? [];
                const eligibleProviders = snapshot.providers.filter((p) =>
                  p.supportedTasks.includes(task),
                );
                const meta = TASK_LABELS[task];
                return (
                  <div key={task} className="p-3 rounded-lg bg-[#0D1014] border border-[#202630] space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-medium text-[#E2E8F0]">{meta.title}</div>
                        <div className="text-[10px] text-[#64748B]">{meta.subtitle}</div>
                      </div>
                      {meta.cartoonRestricted && (
                        <span className="text-[10px] text-[#94A3B8] shrink-0">FLUX Blocked</span>
                      )}
                    </div>
                    <div className="space-y-1">
                      {order.map((pid, idx) => (
                        <div
                          key={pid}
                          className="flex items-center justify-between gap-2 px-2.5 py-1 rounded bg-[#12161B] border border-[#202630]"
                        >
                          <span className="text-[11px] text-[#CBD5E1] font-mono">
                            {idx + 1}. {pid}
                          </span>
                          {isAdmin && (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={idx === 0 || busyKey === `route:${task}`}
                                onClick={() => void handleMoveRoute(task, order, idx, -1)}
                                className="px-1.5 py-0.5 rounded bg-[#1E2530] hover:bg-[#273140] text-[10px] text-[#CBD5E1] disabled:opacity-40 cursor-pointer"
                                title="Move higher priority"
                              >
                                Up
                              </button>
                              <button
                                type="button"
                                disabled={idx === order.length - 1 || busyKey === `route:${task}`}
                                onClick={() => void handleMoveRoute(task, order, idx, 1)}
                                className="px-1.5 py-0.5 rounded bg-[#1E2530] hover:bg-[#273140] text-[10px] text-[#CBD5E1] disabled:opacity-40 cursor-pointer"
                                title="Move lower priority"
                              >
                                Down
                              </button>
                              {order.length > 1 && (
                                <button
                                  type="button"
                                  disabled={busyKey === `route:${task}`}
                                  onClick={() => void handleToggleTaskCandidate(task, pid, order)}
                                  className="px-1.5 py-0.5 rounded bg-[#1E2530] hover:bg-[#7F1D1D] text-[10px] text-[#FCA5A5] disabled:opacity-40 cursor-pointer"
                                  title="Remove from chain"
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                    {isAdmin && eligibleProviders.some((p) => !order.includes(p.providerId)) && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-[10px] text-[#64748B]">Add candidate:</span>
                        {eligibleProviders
                          .filter((p) => !order.includes(p.providerId))
                          .map((p) => (
                            <button
                              key={p.providerId}
                              type="button"
                              disabled={busyKey === `route:${task}`}
                              onClick={() => void handleToggleTaskCandidate(task, p.providerId, order)}
                              className="px-2 py-0.5 rounded border border-[#2A3342] bg-[#0B0F1A] hover:border-[#3B82F6] text-[10px] text-[#CBD5E1] cursor-pointer disabled:opacity-40"
                            >
                              + {p.providerId}
                            </button>
                          ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Reusable Production Artwork Factory & Monthly Video Capacity */}
          <div className="pt-3 border-t border-[#202630] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold text-[#F8FAFC]">
                  Reusable Artwork Factory &amp; Monthly Production Pacing
                </h4>
                <p className="text-[11px] text-[#94A3B8]">
                  Target: 10 minutes/day of 2D cartoon video over 30 days (300 min monthly capacity under strict $0 budget).
                </p>
              </div>
              <div className="flex items-center gap-2">
                <StatusText
                  label={productionPlan ? `${productionPlan.libraryReuseRatePercentage}% Library Reuse` : 'Asset-First Reuse'}
                  tone="success"
                />
                <StatusText
                  label="Rig Engine: synfig-rig-v1"
                  tone="muted"
                />
              </div>
            </div>

            {productionPlan && (
              <div className="p-3.5 rounded-lg bg-[#0D1014] border border-[#202630] space-y-2 text-xs">
                <div className="flex items-baseline justify-between text-[#CBD5E1] tabular-nums">
                  <span>
                    Produced: <strong className="text-[#38BDF8]">{productionPlan.currentCompletedMinutes.toFixed(1)}</strong> / {productionPlan.targetMonthlyMinutes} minutes ({productionPlan.pacingPercentage}% of day {productionPlan.daysPassedInMonth} target)
                  </span>
                  <span className="text-[11px] text-[#94A3B8]">
                    {productionPlan.daysRemainingInMonth} days remaining in cycle
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[#1E293B] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#38BDF8]"
                    style={{ width: `${Math.min(100, Math.max(0, productionPlan.pacingPercentage))}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
                  <span>Library Assets: <strong className="text-[#E2E8F0]">{productionPlan.libraryAssetCount}</strong> indexed in Neon/Cloudinary</span>
                  <span>Avg Daily Rate: <strong className="text-[#E2E8F0]">{productionPlan.averageDailyMinutesProduced.toFixed(1)}</strong> min/day</span>
                  <span>Projected Output: <strong className="text-[#E2E8F0]">{productionPlan.sustainableProjectedMinutes.toFixed(1)}</strong> min</span>
                </div>
                <p className="text-[11px] text-[#CBD5E1] pt-1 border-t border-[#1E2530]">
                  💡 <em>{productionPlan.realisticCapacityNote}</em>
                </p>
              </div>
            )}

            {/* Character Pack Factory Staged Status */}
            <div className="p-3 rounded-lg bg-[#0D1014] border border-[#202630] space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#F8FAFC]">Multi-Source Character Pack Factory ({characterPacks.length} packs)</span>
                <span className="text-[11px] text-[#94A3B8]">Sources: AI Generated · Artist Manual · Licensed Free</span>
              </div>
              {characterPacks.length > 0 ? (
                <div className="space-y-2">
                  {characterPacks.map((pack) => (
                    <div key={pack.packId} className="p-2.5 rounded bg-[#131922] border border-[#1E2530] space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-[#E2E8F0]">{pack.characterName}</span>
                          <span className="text-[10px] font-mono text-[#64748B]">({pack.characterId})</span>
                          <span className="px-1.5 py-0.5 rounded text-[10px] bg-[#1E293B] text-[#94A3B8] uppercase">
                            {pack.source}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <StatusText
                            label={pack.completeness.isAnimationReady ? 'ANIMATION READY' : `${pack.completeness.overallPercentage}% COMPLETE`}
                            tone={pack.completeness.isAnimationReady ? 'success' : 'warning'}
                          />
                          <span className="text-[10px] font-medium text-[#38BDF8] uppercase">
                            Stage: {pack.stage.replace(/_/g, ' ')}
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2 text-[10px] text-[#94A3B8]">
                        <span>Master Ref: <strong className={pack.completeness.hasMasterReference ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'}>{pack.completeness.hasMasterReference ? 'YES' : 'NO'}</strong></span>
                        <span>Views: <strong className="text-[#CBD5E1]">{pack.completeness.viewsCount}/4</strong></span>
                        <span>Rig Parts: <strong className="text-[#CBD5E1]">{pack.completeness.rigPartsCount}/26</strong></span>
                        <span>Expressions: <strong className="text-[#CBD5E1]">{pack.completeness.expressionsCount}/9</strong></span>
                        <span>Visemes: <strong className="text-[#CBD5E1]">{pack.completeness.visemesCount}/8</strong></span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-[#64748B]">
                  No character packs registered yet. Packs can be created via AI generation, artist pack import, or licensed CC0/free sources.
                </p>
              )}
            </div>
          </div>

          {!isAdmin && (
            <p className="text-[11px] text-[#64748B]">
              Administrator role required to enable/disable providers, adjust free caps, pause/resume providers, or modify routing chains.
            </p>
          )}

          {/* Generation History & Error Log */}
          <div className="pt-2 border-t border-[#202630] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#CBD5E1]">
                Recent Artwork Generations ({snapshot.recentHistory.length}) &amp; Errors ({snapshot.recentErrors.length})
              </span>
              <button
                type="button"
                onClick={() => setShowHistory((v) => !v)}
                className="px-2.5 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[11px] text-[#CBD5E1] cursor-pointer"
              >
                {showHistory ? 'Hide Logs' : 'Show Logs'}
              </button>
            </div>

            {showHistory && (
              <div className="space-y-3 text-[11px]">
                {snapshot.recentHistory.length > 0 ? (
                  <div className="overflow-x-auto rounded border border-[#202630] bg-[#0D1014]">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#202630] text-[#94A3B8]">
                          <th className="py-1.5 px-2.5 font-medium">Time</th>
                          <th className="py-1.5 px-2.5 font-medium">Provider / Model</th>
                          <th className="py-1.5 px-2.5 font-medium">Task</th>
                          <th className="py-1.5 px-2.5 font-medium">Usage ($0)</th>
                          <th className="py-1.5 px-2.5 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1A2029]">
                        {snapshot.recentHistory.slice(0, 15).map((entry) => (
                          <tr key={entry.id}>
                            <td className="py-1.5 px-2.5 text-[#94A3B8] whitespace-nowrap">
                              {formatTimestamp(entry.createdAt)}
                            </td>
                            <td className="py-1.5 px-2.5 text-[#CBD5E1] font-mono">
                              {entry.providerId} ({entry.modelId})
                            </td>
                            <td className="py-1.5 px-2.5 text-[#CBD5E1]">{entry.task}</td>
                            <td className="py-1.5 px-2.5 text-[#94A3B8] tabular-nums">
                              {entry.sparkUsed !== null
                                ? `${entry.sparkUsed} Spark · $0`
                                : entry.neuronsUsed !== null
                                  ? `${entry.neuronsUsed} Neurons · $0`
                                  : '$0'}
                            </td>
                            <td className="py-1.5 px-2.5">
                              <StatusText
                                label={entry.status.toUpperCase()}
                                tone={
                                  entry.status === 'succeeded'
                                    ? 'success'
                                    : entry.status === 'quota_blocked'
                                      ? 'warning'
                                      : 'error'
                                }
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-[#64748B]">No artwork generation events recorded yet.</p>
                )}

                {snapshot.recentErrors.length > 0 && (
                  <div className="p-2.5 rounded border border-[#EF4444]/30 bg-[#EF4444]/5 space-y-1">
                    <div className="font-medium text-[#FCA5A5]">Recent Redacted Provider Errors</div>
                    {snapshot.recentErrors.slice(0, 8).map((err) => (
                      <div key={err.id} className="text-[#FCA5A5]/90">
                        [{formatTimestamp(err.occurredAt)}] {err.providerId} ({err.task}): {err.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}
