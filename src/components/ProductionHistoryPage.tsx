import { useEffect, useState } from 'react';
import { ExternalLink, Search } from 'lucide-react';
import { api, formatTimestamp, type AuthUser } from '../lib/api';
import type { ProductionRun } from '../types';
import { ProductionDetailsView } from './ProductionDetailsView';
import { StatusText, jobStatusMeta } from './StatusText';

interface ProductionHistoryPageProps {
  currentUser: AuthUser;
  selectedRunId?: string | null;
  onSelectRunId?: (id: string | null) => void;
}

export function ProductionHistoryPage({
  currentUser,
  selectedRunId,
  onSelectRunId,
}: ProductionHistoryPageProps) {
  const [runs, setRuns] = useState<ProductionRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modeFilter, setModeFilter] = useState<'all' | '2d_cartoon' | 'realistic_cinematic'>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [activeRun, setActiveRun] = useState<ProductionRun | null>(null);
  const [sseState, setSseState] = useState<'connecting' | 'live' | 'reconnecting' | 'idle'>('idle');

  const canControl = currentUser.role === 'admin' || currentUser.role === 'operator';

  const selectRun = (run: ProductionRun | null) => {
    setActiveRun(run);
    if (typeof window !== 'undefined') {
      if (run?.id) {
        window.sessionStorage.setItem('ff_history_active_run_id', run.id);
      } else {
        window.sessionStorage.removeItem('ff_history_active_run_id');
      }
    }
  };

  const loadRuns = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getProductionRuns({
        mode: modeFilter === 'all' ? undefined : modeFilter,
        status: statusFilter === 'all' ? undefined : statusFilter,
        q: search.trim() || undefined,
      });
      setRuns(res.runs);
      const storedId =
        typeof window !== 'undefined'
          ? window.sessionStorage.getItem('ff_history_active_run_id')
          : null;
      const preferredId = selectedRunId ?? activeRun?.id ?? storedId;
      if (preferredId) {
        const match = res.runs.find((r) => r.id === preferredId);
        if (match) {
          selectRun(match);
        } else if (res.runs.length > 0) {
          selectRun(res.runs[0]);
        }
      } else if (res.runs.length > 0) {
        selectRun(res.runs[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load production history.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRuns();
  }, [modeFilter, statusFilter]);

  useEffect(() => {
    if (!activeRun) {
      setSseState('idle');
      return;
    }
    const isTerminal =
      activeRun.status === 'completed' ||
      activeRun.status === 'failed' ||
      activeRun.status === 'blocked' ||
      activeRun.status === 'cancelled';

    const unsubscribe = api.subscribeToProductionRun(activeRun.id, {
      onConnectionState: setSseState,
      onRun: (updated) => {
        selectRun(updated);
        setRuns((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      },
    });
    if (isTerminal) return () => unsubscribe();

    const timer = window.setInterval(() => {
      void api
        .getProductionRun(activeRun.id)
        .then((res) => {
          selectRun(res.run);
          setRuns((prev) => prev.map((r) => (r.id === res.run.id ? res.run : r)));
        })
        .catch(() => undefined);
    }, 5000);
    return () => {
      unsubscribe();
      window.clearInterval(timer);
    };
  }, [activeRun?.id, activeRun?.status]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[#F8FAFC]">Production History</h2>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Inspect every automated video workflow, storyboard, rendered artifact, and publishing record.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadRuns();
          }}
          className="flex flex-wrap items-center gap-2"
        >
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search prompt or title..."
              className="min-h-[44px] pl-8 pr-3 bg-[#0D121E] border border-[#1C2538] rounded-lg text-xs text-[#F1F5F9] placeholder-[#64748B]"
            />
          </div>
          <select
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value as typeof modeFilter)}
            aria-label="Filter by mode"
            className="min-h-[44px] px-3 bg-[#0D121E] border border-[#1C2538] rounded-lg text-xs text-[#F1F5F9]"
          >
            <option value="all">All modes</option>
            <option value="2d_cartoon">2D Cartoon</option>
            <option value="realistic_cinematic">Realistic Cinematic</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
            className="min-h-[44px] px-3 bg-[#0D121E] border border-[#1C2538] rounded-lg text-xs text-[#F1F5F9]"
          >
            <option value="all">All statuses</option>
            <option value="running">Running</option>
            <option value="completed">Completed</option>
            <option value="blocked">Blocked</option>
            <option value="failed">Failed</option>
            <option value="paused">Paused</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </form>
      </div>

      {error && (
        <div className="px-4 py-3 rounded-lg bg-[#1F1216] border border-[#4D222B] text-xs text-[#FCA5A5]">
          {error}
        </div>
      )}

      {loading ? (
        <div className="p-6 rounded-xl bg-[#0D121E] border border-[#1C2538] text-xs text-[#94A3B8]">
          Loading production runs...
        </div>
      ) : runs.length === 0 ? (
        <div className="p-6 rounded-xl bg-[#0D121E] border border-[#1C2538] text-xs text-[#94A3B8]">
          No automated production runs match your current filters.
        </div>
      ) : (
        <div className="overflow-x-auto bg-[#0D121E] border border-[#1C2538] rounded-xl">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#090D16] text-[#64748B] border-b border-[#1C2538]">
              <tr>
                <th className="px-4 py-3 font-medium">Production</th>
                <th className="px-4 py-3 font-medium">Mode</th>
                <th className="px-4 py-3 font-medium">Format</th>
                <th className="px-4 py-3 font-medium">Progress</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Outputs</th>
                <th className="px-4 py-3 font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#161F30]">
              {runs.map((run) => {
                const done = run.stages.filter((s) => s.status === 'completed').length;
                const meta =
                  run.assets.ownerApproval?.status === 'pending_review' && run.status === 'paused'
                    ? jobStatusMeta('waiting_approval')
                    : jobStatusMeta(run.status);
                const selected = activeRun?.id === run.id;
                return (
                  <tr
                    key={run.id}
                    onClick={() => {
                      selectRun(run);
                      onSelectRunId?.(run.id);
                    }}
                    className={`cursor-pointer transition-colors ${
                      selected ? 'bg-[#121B30]' : 'hover:bg-[#101727]'
                    }`}
                  >
                    <td className="px-4 py-3 max-w-[260px]">
                      <div className="font-medium text-[#F1F5F9] truncate">{run.title}</div>
                      <div className="text-[11px] text-[#64748B] truncate">{run.prompt}</div>
                    </td>
                    <td className="px-4 py-3 text-[#CBD5E1] whitespace-nowrap">
                      {run.mode === '2d_cartoon' ? '2D Cartoon' : 'Realistic Cinematic'}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-[#94A3B8] whitespace-nowrap">
                      {run.durationSeconds}s · {run.resolution}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-[#CBD5E1] whitespace-nowrap">
                      {done}/{run.stages.length}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <StatusText label={meta.label} tone={meta.tone} />
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        {run.assets.cloudinary?.secureUrl ? (
                          <a
                            href={run.assets.cloudinary.secureUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 text-[#60A5FA] hover:underline"
                          >
                            <span>Cloudinary</span>
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </a>
                        ) : (
                          <span className="text-[#64748B]">—</span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-[#64748B] whitespace-nowrap">
                      {formatTimestamp(run.createdAt)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {activeRun && (
        <ProductionDetailsView
          run={activeRun}
          canControl={canControl}
          sseState={sseState}
          onRunUpdated={(updated) => {
            selectRun(updated);
            setRuns((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
          }}
        />
      )}
    </div>
  );
}
