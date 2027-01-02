import { Fragment, useEffect, useState } from 'react';
import { api, formatBytes } from '../lib/api';
import type {
  CinematicCapacityReport,
  QuotaCategorySummary,
  QuotaDiagnosticsReport,
  QuotaGovernanceSummary,
} from '../types';
import { StatusText } from './StatusText';

interface QuotaGovernanceCardProps {
  isAdmin: boolean;
}

interface FallbackChainStep {
  order: number;
  model: string;
  provider: string;
  free: boolean;
  configured: boolean;
  note: string;
}

interface FallbackChainInfo {
  job: string;
  steps: FallbackChainStep[];
  hasMultipleFreeModels: boolean;
  paidModelsBlocked: true;
}

function statusTone(status: string): 'success' | 'warning' | 'error' | 'muted' {
  if (status === 'ok') return 'success';
  if (status === 'warning' || status === 'paused' || status === 'unverified') return 'warning';
  if (status === 'critical' || status === 'blocked') return 'error';
  return 'muted';
}

function formatUnitValue(value: number | null | undefined, unit: string): string {
  // API responses can be older than the dashboard bundle or omit newly added
  // telemetry fields. Never let missing usage data crash the entire Settings page.
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (unit === 'bytes') return formatBytes(value);
  return value.toLocaleString();
}

function isFluxCategory(category: string): boolean {
  return category === 'flux_scene' || category === 'flux_character_ref' || category === 'flux_thumbnail';
}

export function QuotaGovernanceCard({ isAdmin }: QuotaGovernanceCardProps) {
  const [governance, setGovernance] = useState<QuotaGovernanceSummary | null>(null);
  const [capacity, setCapacity] = useState<CinematicCapacityReport | null>(null);
  const [diagnostics, setDiagnostics] = useState<QuotaDiagnosticsReport | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [diagBusyCategory, setDiagBusyCategory] = useState<string | null>(null);
  const [diagCategoryMessage, setDiagCategoryMessage] = useState<
    Record<string, { tone: 'success' | 'error'; text: string } | null>
  >({});
  const [diagForms, setDiagForms] = useState<
    Record<
      'gemini_planning' | 'openrouter_planning',
      { dailyLimit: string; monthlyLimit: string; note: string; confirmed: boolean }
    >
  >({
    gemini_planning: { dailyLimit: '50', monthlyLimit: '1000', note: '', confirmed: false },
    openrouter_planning: { dailyLimit: '50', monthlyLimit: '1000', note: '', confirmed: false },
  });
  const [storySteps, setStorySteps] = useState<FallbackChainStep[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyCategory, setBusyCategory] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  // Admin inline verification editor state (never silently auto-checked).
  const [editingCategory, setEditingCategory] = useState<string | null>(null);
  const [editDaily, setEditDaily] = useState<string>('0');
  const [editMonthly, setEditMonthly] = useState<string>('0');
  const [editNote, setEditNote] = useState<string>('');
  const [editConfirmed, setEditConfirmed] = useState<boolean>(false);

  const syncDiagForms = (report: QuotaDiagnosticsReport, resetCategory?: 'gemini_planning' | 'openrouter_planning') => {
    setDiagForms((prev) => {
      const next = { ...prev };
      for (const cat of report.planningCategories) {
        if (!resetCategory || resetCategory === cat.category) {
          next[cat.category] = {
            dailyLimit: String(cat.dailyLimit),
            monthlyLimit: String(cat.monthlyLimit),
            note: cat.note ?? '',
            confirmed: Boolean(cat.verified),
          };
        }
      }
      return next;
    });
  };

  const loadDiagnostics = async (resetCategory?: 'gemini_planning' | 'openrouter_planning') => {
    if (!isAdmin) return;
    setDiagLoading(true);
    setDiagError(null);
    try {
      const report = await api.getQuotaDiagnostics();
      setDiagnostics(report);
      syncDiagForms(report, resetCategory);
    } catch (err) {
      setDiagError(err instanceof Error ? err.message : 'Unable to load diagnostics.');
    } finally {
      setDiagLoading(false);
    }
  };

  const saveDiagnosticVerification = async (
    category: 'gemini_planning' | 'openrouter_planning',
    label: string,
    overrideVerified?: boolean,
  ) => {
    if (!isAdmin) return;
    const form = diagForms[category];
    const dailyLimit = Math.max(0, Math.floor(Number(form.dailyLimit) || 0));
    const monthlyLimit = Math.max(0, Math.floor(Number(form.monthlyLimit) || 0));
    const verified = overrideVerified !== undefined ? overrideVerified : true;

    if (verified) {
      if (!form.confirmed) {
        setDiagCategoryMessage((prev) => ({
          ...prev,
          [category]: {
            tone: 'error',
            text: `Check the confirmation box before verifying ${label}.`,
          },
        }));
        return;
      }
      if (dailyLimit <= 0 && monthlyLimit <= 0) {
        setDiagCategoryMessage((prev) => ({
          ...prev,
          [category]: {
            tone: 'error',
            text: `Enter a positive daily or monthly free-tier cap before verifying ${label}.`,
          },
        }));
        return;
      }
    }

    setDiagBusyCategory(category);
    setDiagCategoryMessage((prev) => ({ ...prev, [category]: null }));
    try {
      await api.updateQuotaGovernance({
        category,
        dailyLimit,
        monthlyLimit,
        verified,
        note: form.note.trim(),
      });
      const [govRes, diagRes] = await Promise.all([
        api.getQuotaGovernance(),
        api.getQuotaDiagnostics(),
      ]);
      setGovernance(govRes);
      setDiagnostics(diagRes);
      syncDiagForms(diagRes, category);
      setDiagCategoryMessage((prev) => ({
        ...prev,
        [category]: {
          tone: 'success',
          text: verified
            ? `Saved & verified ${label} (${(dailyLimit ?? 0).toLocaleString()}/day, ${(monthlyLimit ?? 0).toLocaleString()}/mo).`
            : `Marked ${label} unverified (fail-closed).`,
        },
      }));
    } catch (err) {
      setDiagCategoryMessage((prev) => ({
        ...prev,
        [category]: {
          tone: 'error',
          text: err instanceof Error ? err.message : 'Failed to save verification.',
        },
      }));
      void loadDiagnostics();
    } finally {
      setDiagBusyCategory(null);
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const [govRes, capRes, chainRes] = await Promise.all([
        api.getQuotaGovernance(),
        api.getCinematicCapacity(),
        api.getFallbackChains().catch(() => ({ chains: [] as FallbackChainInfo[] })),
      ]);
      setGovernance(govRes);
      setCapacity(capRes);
      const storyChain = chainRes.chains.find((c) => c.job === 'story_script');
      setStorySteps(storyChain?.steps ?? []);
      if (isAdmin) {
        void loadDiagnostics();
      }
    } catch {
      // Keep UI clean if request fails
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [isAdmin]);

  const openEditor = (item: QuotaCategorySummary) => {
    setEditingCategory(item.config.category);
    setEditDaily(String(item.config.dailyLimit));
    setEditMonthly(String(item.config.monthlyLimit));
    setEditNote(item.config.note);
    setEditConfirmed(Boolean(item.config.verified));
    setMessage(null);
  };

  const closeEditor = () => {
    setEditingCategory(null);
    setEditConfirmed(false);
  };

  const saveCategoryConfig = async (
    item: QuotaCategorySummary,
    overrideVerified?: boolean,
  ) => {
    if (!isAdmin) return;
    const category = item.config.category;
    const dailyLimit = Math.max(0, Math.floor(Number(editDaily) || 0));
    const monthlyLimit = Math.max(0, Math.floor(Number(editMonthly) || 0));
    const verified = overrideVerified !== undefined ? overrideVerified : editConfirmed;

    if (verified && dailyLimit <= 0 && monthlyLimit <= 0) {
      setMessage({
        tone: 'error',
        text: `Cannot verify ${item.config.label} with both daily and monthly limits at 0. Enter a documented positive free-tier limit first.`,
      });
      return;
    }

    setBusyCategory(category);
    setMessage(null);
    try {
      await api.updateQuotaGovernance({
        category,
        dailyLimit,
        monthlyLimit,
        verified,
        note: editNote.trim(),
      });
      // Re-fetch persisted summary (preserving cloudinaryTracked) and fresh diagnostics.
      await load();
      setEditingCategory(null);
      setEditConfirmed(false);
      setMessage({
        tone: 'success',
        text: verified
          ? `Verified ${item.config.label} (${(dailyLimit ?? 0).toLocaleString()}/day, ${(monthlyLimit ?? 0).toLocaleString()}/mo ${item.config.unit}).`
          : `Saved limits for ${item.config.label} (remains unverified / fail-closed).`,
      });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Update failed.' });
      void loadDiagnostics();
    } finally {
      setBusyCategory(null);
    }
  };

  const toggleGlobalPause = async () => {
    if (!governance || !isAdmin) return;
    setBusyCategory('global');
    setMessage(null);
    try {
      const next = await api.updateQuotaGovernance({ globalPaused: !governance.globalPaused });
      await load();
      setMessage({
        tone: 'success',
        text: next.globalPaused
          ? 'Global free-tier safety pause enabled.'
          : 'Global free-tier safety pause lifted.',
      });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Update failed.' });
      void loadDiagnostics();
    } finally {
      setBusyCategory(null);
    }
  };

  const toggleCategoryPause = async (category: string, currentPaused: boolean) => {
    if (!isAdmin) return;
    setBusyCategory(category);
    setMessage(null);
    try {
      await api.updateQuotaGovernance({ category, paused: !currentPaused });
      await load();
      setMessage({ tone: 'success', text: `Updated pause state for ${category}.` });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Update failed.' });
      void loadDiagnostics();
    } finally {
      setBusyCategory(null);
    }
  };

  const geminiSteps = storySteps.filter((s) => s.provider === 'google-gemini-api');
  const openRouterSteps = storySteps.filter((s) => s.provider === 'openrouter-free');

  return (
    <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-[#F8FAFC]">
            Unified Free-Tier Quota Governance ({governance ? governance.categories.length : 11} Categories)
          </h3>
          <p className="text-xs text-[#94A3B8]">
            Fail-closed tracking across FLUX, Google Gemini, OpenRouter Free ($0/$0), GitHub Actions, and Cloudinary. Paid fallbacks stay disabled.
          </p>
        </div>
        {isAdmin && governance && (
          <button
            type="button"
            disabled={busyCategory === 'global'}
            onClick={() => void toggleGlobalPause()}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 ${
              governance.globalPaused
                ? 'bg-[#10B981] hover:bg-[#059669] text-[#052E16]'
                : 'bg-[#DC2626] hover:bg-[#B91C1C] text-white'
            }`}
          >
            {busyCategory === 'global'
              ? 'Updating...'
              : governance.globalPaused
                ? 'Resume All Free-Tier Ops'
                : 'Pause All Metered Ops'}
          </button>
        )}
      </div>

      {storySteps.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-lg bg-[#0D1014] border border-[#202630] space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-medium text-[#E2E8F0]">Gemini Story / Planning (Primary)</span>
              <span className="text-[11px] text-[#94A3B8]">Quota: gemini_planning · PT reset</span>
            </div>
            <div className="text-[11px] text-[#94A3B8]">
              Eligible models:{' '}
              {geminiSteps.map((s) => `${s.model} (${s.configured ? 'key set' : 'key missing'})`).join(', ')}
            </div>
          </div>
          <div className="p-3 rounded-lg bg-[#0D1014] border border-[#202630] space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-medium text-[#E2E8F0]">OpenRouter Free Planning (Fallback)</span>
              <span className="text-[11px] text-[#94A3B8]">Quota: openrouter_planning · UTC reset</span>
            </div>
            <div className="text-[11px] text-[#94A3B8]">
              Verified $0/$0 models:{' '}
              {openRouterSteps.length > 0
                ? `${openRouterSteps.map((s) => s.model).join(', ')} (${openRouterSteps[0].configured ? 'key set' : 'key missing'})`
                : 'None configured'}
            </div>
          </div>
        </div>
      )}

      {message && (
        <p
          className={`text-xs px-3 py-2 rounded border ${
            message.tone === 'success'
              ? 'border-[#10B981]/30 bg-[#10B981]/10 text-[#6EE7B7]'
              : 'border-[#EF4444]/30 bg-[#EF4444]/10 text-[#FCA5A5]'
          }`}
        >
          {message.text}
        </p>
      )}

      {loading ? (
        <p className="text-xs text-[#64748B]">Loading quota governance...</p>
      ) : governance ? (
        <>
          {governance.warnings.length > 0 && (
            <div className="p-3 rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/30 space-y-1">
              {governance.warnings.slice(0, 4).map((w, idx) => (
                <p key={idx} className="text-xs text-[#FCD34D]">
                  {w}
                </p>
              ))}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#202630] text-[#94A3B8]">
                  <th className="py-2 pr-3 font-medium">Category &amp; Provider</th>
                  <th className="py-2 pr-3 font-medium">Daily</th>
                  <th className="py-2 pr-3 font-medium">Monthly</th>
                  <th className="py-2 pr-3 font-medium">Source</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  {isAdmin && <th className="py-2 text-right font-medium">Control</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A2029]">
                {governance.categories.map((item) => {
                  const isEditing = editingCategory === item.config.category;
                  const managedAbove = isFluxCategory(item.config.category);
                  const tzLabel = item.resetTimezone === 'America/Los_Angeles' ? 'PT' : 'UTC';
                  return (
                    <Fragment key={item.config.category}>
                      <tr>
                        <td className="py-2 pr-3">
                          <div className="font-medium text-[#E2E8F0]">{item.config.label}</div>
                          <div className="text-[11px] text-[#64748B]">
                            {item.config.provider} · {item.config.category}
                            {item.hasFreeTier === false ? ' · No free tier (disabled)' : ''}
                          </div>
                          {item.config.verified && item.config.verifiedAt && (
                            <div className="text-[10px] text-[#6EE7B7]">
                              Verified {item.config.verifiedAt.slice(0, 10)}
                              {item.config.verifiedBy ? ` by ${item.config.verifiedBy}` : ''}
                            </div>
                          )}
                        </td>
                        <td className="py-2 pr-3 text-[#CBD5E1] tabular-nums">
                          <div>
                            {formatUnitValue(item.dailyUsed, item.config.unit)}
                            {item.config.dailyLimit > 0
                              ? ` / ${formatUnitValue(item.config.dailyLimit, item.config.unit)}`
                              : ' / unset'}
                          </div>
                          <div className="text-[10px] text-[#64748B]">
                            resets daily ({tzLabel})
                            {(item.dailyTokensUsed ?? 0) > 0
                              ? ` · ${item.dailyTokensUsed?.toLocaleString()} tok`
                              : ''}
                          </div>
                        </td>
                        <td className="py-2 pr-3 text-[#CBD5E1] tabular-nums min-w-[140px]">
                          <div>
                            {formatUnitValue(item.monthlyUsed, item.config.unit)}
                            {item.config.monthlyLimit > 0
                              ? ` / ${formatUnitValue(item.config.monthlyLimit, item.config.unit)}`
                              : ' / unset'}
                          </div>
                          {item.percentOfMonthly !== null && (
                            <div className="mt-1 h-1.5 w-full rounded-full bg-[#1E293B] overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  item.percentOfMonthly >= 100
                                    ? 'bg-[#EF4444]'
                                    : item.percentOfMonthly >= 90
                                      ? 'bg-[#F97316]'
                                      : item.percentOfMonthly >= 70
                                        ? 'bg-[#FACC15]'
                                        : 'bg-[#22C55E]'
                                }`}
                                style={{ width: `${Math.min(100, item.percentOfMonthly)}%` }}
                              />
                            </div>
                          )}
                          <div className="mt-0.5 text-[10px] text-[#64748B]">
                            {item.percentOfMonthly !== null ? `${item.percentOfMonthly}%` : '—'}
                            {(item.monthlyTokensUsed ?? 0) > 0
                              ? ` · ${item.monthlyTokensUsed?.toLocaleString()} tok`
                              : ''}
                            {item.resetsAtMonthly ? ` · resets ${item.resetsAtMonthly.slice(0, 10)}` : ''}
                          </div>
                        </td>
                        <td className="py-2 pr-3 text-[11px] text-[#94A3B8]">
                          {item.providerReportedMonthly > 0
                            ? 'Provider + Est.'
                            : 'Estimated / Tracked'}
                        </td>
                        <td className="py-2 pr-3">
                          <StatusText
                            label={item.status.toUpperCase()}
                            tone={statusTone(item.status)}
                          />
                        </td>
                        {isAdmin && (
                          <td className="py-2 text-right whitespace-nowrap space-x-1.5">
                            {managedAbove ? (
                              <span className="text-[10px] text-[#64748B]">FLUX card above</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => (isEditing ? closeEditor() : openEditor(item))}
                                className={`px-2 py-1 rounded text-[11px] cursor-pointer ${
                                  item.status === 'unverified'
                                    ? 'bg-[#F59E0B]/20 hover:bg-[#F59E0B]/30 text-[#FCD34D] border border-[#F59E0B]/40'
                                    : 'bg-[#1E2530] hover:bg-[#273140] text-[#E2E8F0]'
                                }`}
                              >
                                {isEditing ? 'Close' : item.config.verified ? 'Edit' : 'Verify'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busyCategory === item.config.category}
                              onClick={() => void toggleCategoryPause(item.config.category, item.config.paused)}
                              className="px-2 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[11px] text-[#E2E8F0] cursor-pointer disabled:opacity-50"
                            >
                              {item.config.paused ? 'Resume' : 'Pause'}
                            </button>
                          </td>
                        )}
                      </tr>
                      {isAdmin && isEditing && !managedAbove && (
                        <tr className="bg-[#0D1014]">
                          <td colSpan={6} className="p-3.5 space-y-3 border-t border-[#202630]">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <div className="font-medium text-[#F8FAFC]">
                                  Verify Free-Tier Limits: {item.config.label} ({item.config.provider})
                                </div>
                                <div className="text-[11px] text-[#94A3B8]">{item.config.note}</div>
                              </div>
                              <div className="text-[11px] text-[#64748B]">
                                Unit: {item.config.unit} · Daily reset: {tzLabel}
                              </div>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                              <label className="space-y-1">
                                <span className="block text-[11px] text-[#94A3B8]">
                                  Daily Limit ({item.config.unit})
                                </span>
                                <input
                                  type="number"
                                  min={0}
                                  step={1}
                                  value={editDaily}
                                  onChange={(e) => setEditDaily(e.target.value)}
                                  className="w-full px-2.5 py-1.5 rounded bg-[#12161B] border border-[#2D3748] text-xs text-[#F8FAFC] tabular-nums"
                                />
                              </label>
                              <label className="space-y-1">
                                <span className="block text-[11px] text-[#94A3B8]">
                                  Monthly Limit ({item.config.unit})
                                </span>
                                <input
                                  type="number"
                                  min={0}
                                  step={1}
                                  value={editMonthly}
                                  onChange={(e) => setEditMonthly(e.target.value)}
                                  className="w-full px-2.5 py-1.5 rounded bg-[#12161B] border border-[#2D3748] text-xs text-[#F8FAFC] tabular-nums"
                                />
                              </label>
                              <label className="space-y-1">
                                <span className="block text-[11px] text-[#94A3B8]">
                                  Verification Source Note
                                </span>
                                <input
                                  type="text"
                                  maxLength={400}
                                  value={editNote}
                                  onChange={(e) => setEditNote(e.target.value)}
                                  placeholder="e.g. Verified live AI Studio / OpenRouter dashboard"
                                  className="w-full px-2.5 py-1.5 rounded bg-[#12161B] border border-[#2D3748] text-xs text-[#F8FAFC]"
                                />
                              </label>
                            </div>
                            <label className="flex items-start gap-2 text-[11px] text-[#CBD5E1] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={editConfirmed}
                                onChange={(e) => setEditConfirmed(e.target.checked)}
                                className="mt-0.5 accent-[#10B981]"
                              />
                              <span>
                                I have checked the live {item.config.provider} dashboard/docs and confirm these free-tier caps are accurate. Paid models and automatic upgrades remain blocked.
                              </span>
                            </label>
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={busyCategory === item.config.category}
                                onClick={() => void saveCategoryConfig(item)}
                                className="px-3 py-1.5 rounded-lg bg-[#10B981] hover:bg-[#059669] text-[#052E16] text-xs font-medium cursor-pointer disabled:opacity-50"
                              >
                                {busyCategory === item.config.category
                                  ? 'Saving...'
                                  : editConfirmed
                                    ? 'Save & Verify Cap'
                                    : 'Save Limits (Keep Unverified)'}
                              </button>
                              {item.config.verified && (
                                <button
                                  type="button"
                                  disabled={busyCategory === item.config.category}
                                  onClick={() => void saveCategoryConfig(item, false)}
                                  className="px-3 py-1.5 rounded-lg bg-[#1E2530] hover:bg-[#273140] text-[#FCD34D] text-xs cursor-pointer disabled:opacity-50"
                                >
                                  Mark Unverified
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={closeEditor}
                                className="px-3 py-1.5 rounded-lg bg-[#1E2530] hover:bg-[#273140] text-[#94A3B8] text-xs cursor-pointer"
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

          {governance.cloudinaryTracked && (
            <div className="p-3 rounded-lg bg-[#0D1014] border border-[#202630] grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <div className="text-[#64748B]">Videos Tracked</div>
                <div className="text-[#E2E8F0] font-medium">
                  {governance.cloudinaryTracked.videoCount} ({formatBytes(governance.cloudinaryTracked.videoBytes)})
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">Scene Images</div>
                <div className="text-[#E2E8F0] font-medium">
                  {governance.cloudinaryTracked.sceneImageCount} ({formatBytes(governance.cloudinaryTracked.sceneImageBytes)})
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">Character Refs</div>
                <div className="text-[#E2E8F0] font-medium">
                  {governance.cloudinaryTracked.characterRefCount} ({formatBytes(governance.cloudinaryTracked.characterRefBytes)})
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">Duplicates / Failed</div>
                <div className="text-[#E2E8F0] font-medium">
                  {governance.cloudinaryTracked.duplicateSkipped} / {governance.cloudinaryTracked.failedUploads}
                </div>
              </div>
            </div>
          )}
        </>
      ) : null}

          {isAdmin && (
            <div className="p-3.5 rounded-lg bg-[#0D1014] border border-[#202630] space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-[#F8FAFC]">Admin Quota Diagnostics</h4>
                  <p className="text-[11px] text-[#94A3B8]">
                    Live backend persistence &amp; planning block diagnostics (no secrets, keys, or tokens shown).
                  </p>
                </div>
                <button
                  type="button"
                  disabled={diagLoading}
                  onClick={() => void loadDiagnostics()}
                  className="px-2.5 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[#E2E8F0] text-[11px] cursor-pointer disabled:opacity-50"
                >
                  {diagLoading ? 'Refreshing...' : 'Refresh Diagnostics'}
                </button>
              </div>

              {diagError && (
                <p className="text-[11px] text-[#FCA5A5]">{diagError}</p>
              )}

              {diagnostics && (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-[11px]">
                    <div>
                      <div className="text-[#64748B]">Runtime Environment</div>
                      <div className="text-[#E2E8F0] font-medium uppercase">
                        {diagnostics.runtimeEnvironment}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#64748B]">Active Persistence</div>
                      <div className="text-[#E2E8F0] font-medium uppercase">
                        {diagnostics.persistenceBackend}
                        {diagnostics.persistenceBackend === 'postgres'
                          ? ` (${diagnostics.databaseConnected === true ? 'connected' : diagnostics.databaseConnected === false ? 'error' : 'unchecked'})`
                          : ' (local JSON)'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#64748B]">Config Source</div>
                      <div className="text-[#E2E8F0] font-medium">
                        {diagnostics.databaseConfigured ? 'DATABASE_URL set' : 'No DATABASE_URL'}
                        {diagnostics.pgConfigRowCount !== null ? ` · ${diagnostics.pgConfigRowCount} PG rows` : ''}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#64748B]">Checked At</div>
                      <div className="text-[#CBD5E1] tabular-nums">
                        {diagnostics.checkedAt.replace('T', ' ').slice(0, 19)} UTC
                      </div>
                    </div>
                  </div>

                  {(diagnostics.lastPgReadError || diagnostics.lastPgWriteError) && (
                    <div className="p-2.5 rounded bg-[#EF4444]/10 border border-[#EF4444]/30 text-[11px] text-[#FCA5A5] space-y-1">
                      {diagnostics.lastPgReadError && (
                        <div>Last PostgreSQL read error: {diagnostics.lastPgReadError}</div>
                      )}
                      {diagnostics.lastPgWriteError && (
                        <div>Last PostgreSQL write error: {diagnostics.lastPgWriteError}</div>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {diagnostics.planningCategories.map((cat) => {
                      const form = diagForms[cat.category];
                      const catMsg = diagCategoryMessage[cat.category];
                      const isBusy = diagBusyCategory === cat.category;
                      const tzLabel = cat.resetTimezone === 'America/Los_Angeles' ? 'PT' : 'UTC';
                      return (
                        <div
                          key={cat.category}
                          className="p-3 rounded border border-[#202630] bg-[#12161B] space-y-2 text-[11px]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[#F8FAFC]">{cat.label}</span>
                            <StatusText
                              label={cat.verified ? 'VERIFIED' : 'UNVERIFIED'}
                              tone={cat.verified ? 'success' : 'warning'}
                            />
                          </div>
                          <div className="text-[#CBD5E1] tabular-nums">
                            Runtime caps: {cat.dailyLimit}/day, {cat.monthlyLimit}/mo (used {cat.dailyUsed}/{cat.monthlyUsed})
                          </div>
                          <div className="text-[#94A3B8] tabular-nums">
                            Persisted ({cat.persistedSource}): {cat.persistedVerified ? 'verified' : 'unverified'},{' '}
                            {cat.persistedDailyLimit}/day, {cat.persistedMonthlyLimit}/mo
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[#94A3B8]">
                            <span>
                              Runtime matches persisted:{' '}
                              <span className={cat.runtimeMatchesPersisted ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'}>
                                {cat.runtimeMatchesPersisted ? 'Yes' : 'NO (mismatch)'}
                              </span>
                            </span>
                            <span>
                              API key:{' '}
                              <span className={cat.apiKeyConfigured ? 'text-[#6EE7B7]' : 'text-[#FCD34D]'}>
                                {cat.apiKeyConfigured ? 'configured' : 'missing'}
                              </span>
                            </span>
                          </div>
                          <div className="text-[#64748B]">
                            Last verified:{' '}
                            {cat.verifiedAt
                              ? `${cat.verifiedAt.slice(0, 19).replace('T', ' ')} UTC${cat.verifiedBy ? ` by ${cat.verifiedBy}` : ''}`
                              : 'Never'}
                          </div>
                          <div className={cat.exactBlockReason ? 'text-[#FCD34D]' : 'text-[#6EE7B7]'}>
                            {cat.exactBlockReason
                              ? `Block reason (${cat.exactBlockReason}): ${cat.exactBlockMessage}`
                              : 'Ready: verified quota & API key configured.'}
                          </div>

                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void saveDiagnosticVerification(cat.category, cat.label, true);
                            }}
                            className="pt-2 mt-1 border-t border-[#202630] space-y-2"
                          >
                            <div className="grid grid-cols-2 gap-2">
                              <label className="space-y-0.5">
                                <span className="block text-[10px] text-[#94A3B8]">
                                  Daily cap (req, {tzLabel} reset)
                                </span>
                                <input
                                  type="number"
                                  min={0}
                                  step={1}
                                  aria-label={`${cat.label} daily cap`}
                                  value={form.dailyLimit}
                                  onChange={(e) =>
                                    setDiagForms((prev) => ({
                                      ...prev,
                                      [cat.category]: { ...prev[cat.category], dailyLimit: e.target.value },
                                    }))
                                  }
                                  className="w-full px-2 py-1 rounded bg-[#0D1014] border border-[#2D3748] text-[11px] text-[#F8FAFC] tabular-nums"
                                />
                              </label>
                              <label className="space-y-0.5">
                                <span className="block text-[10px] text-[#94A3B8]">
                                  Monthly cap (req, UTC)
                                </span>
                                <input
                                  type="number"
                                  min={0}
                                  step={1}
                                  aria-label={`${cat.label} monthly cap`}
                                  value={form.monthlyLimit}
                                  onChange={(e) =>
                                    setDiagForms((prev) => ({
                                      ...prev,
                                      [cat.category]: { ...prev[cat.category], monthlyLimit: e.target.value },
                                    }))
                                  }
                                  className="w-full px-2 py-1 rounded bg-[#0D1014] border border-[#2D3748] text-[11px] text-[#F8FAFC] tabular-nums"
                                />
                              </label>
                            </div>
                            <label className="block space-y-0.5">
                              <span className="block text-[10px] text-[#94A3B8]">Source note</span>
                              <input
                                type="text"
                                maxLength={400}
                                aria-label={`${cat.label} source note`}
                                value={form.note}
                                onChange={(e) =>
                                  setDiagForms((prev) => ({
                                    ...prev,
                                    [cat.category]: { ...prev[cat.category], note: e.target.value },
                                  }))
                                }
                                placeholder={`e.g. Checked live ${cat.provider} dashboard`}
                                className="w-full px-2 py-1 rounded bg-[#0D1014] border border-[#2D3748] text-[11px] text-[#F8FAFC]"
                              />
                            </label>
                            <label className="flex items-start gap-1.5 text-[10px] text-[#CBD5E1] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={form.confirmed}
                                onChange={(e) =>
                                  setDiagForms((prev) => ({
                                    ...prev,
                                    [cat.category]: { ...prev[cat.category], confirmed: e.target.checked },
                                  }))
                                }
                                className="mt-0.5 accent-[#10B981]"
                              />
                              <span>
                                I confirmed these free-tier caps in the live {cat.provider} dashboard/docs.
                              </span>
                            </label>
                            {catMsg && (
                              <p
                                className={`text-[10px] ${
                                  catMsg.tone === 'success' ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'
                                }`}
                              >
                                {catMsg.text}
                              </p>
                            )}
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="submit"
                                disabled={isBusy}
                                className="px-2.5 py-1 rounded bg-[#10B981] hover:bg-[#059669] text-[#052E16] text-[11px] font-medium cursor-pointer disabled:opacity-50"
                              >
                                {isBusy ? 'Saving...' : 'Save & Verify'}
                              </button>
                              {cat.verified && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void saveDiagnosticVerification(cat.category, cat.label, false)}
                                  className="px-2.5 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[#FCD34D] text-[11px] cursor-pointer disabled:opacity-50"
                                >
                                  Mark Unverified
                                </button>
                              )}
                            </div>
                          </form>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {capacity && (
        <div className="pt-3 border-t border-[#202630] space-y-3">
          <div>
            <h4 className="text-sm font-semibold text-[#F8FAFC]">
              30 × 10-Min Monthly Capacity (Estimated — Not Yet Live Benchmarked)
            </h4>
            <p className="text-[11px] text-[#FCD34D]">{capacity.benchmarkNote}</p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#202630] text-[#94A3B8]">
                  <th className="py-1.5 pr-3 font-medium">Bitrate Preset</th>
                  <th className="py-1.5 pr-3 font-medium">Per 10-Min Ep</th>
                  <th className="py-1.5 pr-3 font-medium">30 Episodes / Mo</th>
                  <th className="py-1.5 font-medium">~25-Credit Fit (1× egress)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A2029]">
                {capacity.cloudinary.multiBitrateMatrix.map((row) => (
                  <tr key={row.label}>
                    <td className="py-1.5 pr-3 text-[#E2E8F0]">{row.label}</td>
                    <td className="py-1.5 pr-3 text-[#CBD5E1] tabular-nums">{row.sizePer10MinMb} MB</td>
                    <td className="py-1.5 pr-3 text-[#CBD5E1] tabular-nums">{row.storage30EpisodesGb} GB</td>
                    <td className="py-1.5">
                      <StatusText
                        label={row.fitsCloudinary25CreditsIf1xEgress ? 'Est. Fits' : 'Exceeds'}
                        tone={row.fitsCloudinary25CreditsIf1xEgress ? 'success' : 'error'}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-[#64748B]">{capacity.githubActions.planVisibilityCaveat}</p>
        </div>
      )}
    </section>
  );
}
