import { useEffect, useState } from 'react';
import { api, formatBytes } from '../lib/api';
import type { CinematicCapacityReport, QuotaGovernanceSummary } from '../types';
import { StatusText } from './StatusText';

interface QuotaGovernanceCardProps {
  isAdmin: boolean;
}

function statusTone(status: string): 'success' | 'warning' | 'error' | 'muted' {
  if (status === 'ok') return 'success';
  if (status === 'warning' || status === 'paused' || status === 'unverified') return 'warning';
  if (status === 'critical' || status === 'blocked') return 'error';
  return 'muted';
}

function formatUnitValue(value: number, unit: string): string {
  if (unit === 'bytes') return formatBytes(value);
  return value.toLocaleString();
}

export function QuotaGovernanceCard({ isAdmin }: QuotaGovernanceCardProps) {
  const [governance, setGovernance] = useState<QuotaGovernanceSummary | null>(null);
  const [capacity, setCapacity] = useState<CinematicCapacityReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyCategory, setBusyCategory] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [govRes, capRes] = await Promise.all([
        api.getQuotaGovernance(),
        api.getCinematicCapacity(),
      ]);
      setGovernance(govRes);
      setCapacity(capRes);
    } catch {
      // Keep UI clean if request fails
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const toggleGlobalPause = async () => {
    if (!governance || !isAdmin) return;
    setBusyCategory('global');
    setMessage(null);
    try {
      const next = await api.updateQuotaGovernance({ globalPaused: !governance.globalPaused });
      setGovernance(next);
      setMessage({
        tone: 'success',
        text: next.globalPaused
          ? 'Global free-tier safety pause enabled.'
          : 'Global free-tier safety pause lifted.',
      });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Update failed.' });
    } finally {
      setBusyCategory(null);
    }
  };

  const toggleCategoryPause = async (category: string, currentPaused: boolean) => {
    if (!isAdmin) return;
    setBusyCategory(category);
    setMessage(null);
    try {
      const next = await api.updateQuotaGovernance({ category, paused: !currentPaused });
      setGovernance(next);
      setMessage({ tone: 'success', text: `Updated pause state for ${category}.` });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Update failed.' });
    } finally {
      setBusyCategory(null);
    }
  };

  return (
    <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-[#F8FAFC]">
            Unified Free-Tier Quota Governance (10 Categories)
          </h3>
          <p className="text-xs text-[#94A3B8]">
            Fail-closed tracking across FLUX, Gemini, GitHub Actions, and Cloudinary. Paid fallbacks stay disabled.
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
                  <th className="py-2 pr-3 font-medium">Category</th>
                  <th className="py-2 pr-3 font-medium">Daily</th>
                  <th className="py-2 pr-3 font-medium">Monthly</th>
                  <th className="py-2 pr-3 font-medium">Source</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  {isAdmin && <th className="py-2 text-right font-medium">Control</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A2029]">
                {governance.categories.map((item) => (
                  <tr key={item.config.category}>
                    <td className="py-2 pr-3">
                      <div className="font-medium text-[#E2E8F0]">{item.config.label}</div>
                      <div className="text-[11px] text-[#64748B]">
                        {item.config.provider}
                        {item.hasFreeTier === false ? ' · No free tier (disabled)' : ''}
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-[#CBD5E1] tabular-nums">
                      <div>
                        {formatUnitValue(item.dailyUsed, item.config.unit)}
                        {item.config.dailyLimit > 0
                          ? ` / ${formatUnitValue(item.config.dailyLimit, item.config.unit)}`
                          : ' / unset'}
                      </div>
                      {(item.dailyTokensUsed ?? 0) > 0 && (
                        <div className="text-[10px] text-[#64748B]">
                          {item.dailyTokensUsed?.toLocaleString()} tok
                        </div>
                      )}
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
                      <td className="py-2 text-right">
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
                ))}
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
