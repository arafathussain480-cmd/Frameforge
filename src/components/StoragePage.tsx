import { formatBytes, formatTimestamp, type AuthUser } from '../lib/api';
import type { RenderArtifact, StorageStats, SystemStatus } from '../types';
import { StatusText } from './StatusText';
import { PublishingPanel } from './PublishingPanel';

interface StoragePageProps {
  status: SystemStatus | null;
  storage: StorageStats | null;
  artifacts: RenderArtifact[];
  currentUser?: AuthUser | null;
}

export function StoragePage({ status, storage, artifacts, currentUser }: StoragePageProps) {
  const effectiveStorage = storage ?? status?.storage ?? null;

  return (
    <div className="space-y-6">
      <div className="pb-5 border-b border-[#202630]">
        <h2 className="text-xl lg:text-2xl font-semibold tracking-tight text-[#F8FAFC]">
          Storage overview
        </h2>
        <p className="mt-1 text-sm text-[#94A3B8]">
          Tracks server artifact disk space, remote test artifacts, and cloud storage readiness without fake capacity numbers.
        </p>
      </div>

      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-5 bg-[#12161B] border border-[#202630] rounded-lg">
          <div className="text-xs text-[#94A3B8]">Local artifact directory</div>
          <div className="mt-2 text-lg font-semibold text-[#F8FAFC] font-mono tabular-nums">
            {effectiveStorage ? formatBytes(effectiveStorage.artifactTotalBytes) : 'Not tested'}
          </div>
          <div className="mt-1 text-xs text-[#64748B] font-mono">
            {effectiveStorage ? `${effectiveStorage.artifactFileCount} file(s) · ${effectiveStorage.artifactsDirectory}` : 'Not tested'}
          </div>
        </div>

        <div className="p-5 bg-[#12161B] border border-[#202630] rounded-lg">
          <div className="text-xs text-[#94A3B8]">Host disk free / total</div>
          <div className="mt-2 text-lg font-semibold text-[#F8FAFC] font-mono tabular-nums">
            {effectiveStorage?.status === 'measured'
              ? formatBytes(effectiveStorage.diskFreeBytes)
              : 'Not tested'}
          </div>
          <div className="mt-1 text-xs text-[#64748B] font-mono tabular-nums">
            {effectiveStorage?.status === 'measured'
              ? `of ${formatBytes(effectiveStorage.diskTotalBytes)}`
              : 'Filesystem metrics unavailable'}
          </div>
        </div>

        <div className="p-5 bg-[#12161B] border border-[#202630] rounded-lg">
          <div className="text-xs text-[#94A3B8]">Firebase cloud storage</div>
          <div className="mt-2">
            <StatusText
              label={status?.firebase.configured ? 'Config detected' : 'Not configured'}
              tone={status?.firebase.configured ? 'info' : 'muted'}
              className="text-sm"
            />
          </div>
          <div className="mt-2 text-xs text-[#64748B]">No paid storage bucket enabled</div>
        </div>
      </section>

      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-2 text-sm text-[#94A3B8]">
        <h3 className="text-sm font-semibold text-[#F8FAFC]">Temporary artifact retention policy</h3>
        <p>
          GitHub Actions workflow artifacts are retained for <span className="text-[#E2E8F0] font-mono tabular-nums">7 days</span> in Phase 1. GitHub Actions is a temporary test runner, not permanent video storage.
        </p>
      </section>

      <section className="bg-[#12161B] border border-[#202630] rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-[#202630]">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">Stored artifact records</h3>
        </div>
        {artifacts.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-[#94A3B8]">
            No artifacts stored yet.
          </div>
        ) : (
          <div className="divide-y divide-[#202630] text-sm">
            {artifacts.map((art) => (
              <div key={art.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-[#F1F5F9]">{art.filename}</div>
                  <div className="text-xs text-[#64748B] font-mono tabular-nums">
                    {art.storageLocation} · {formatBytes(art.sizeBytes)} · {formatTimestamp(art.createdAt)}
                  </div>
                </div>
                <StatusText
                  label={art.verifiedPlayable ? 'Verified' : 'Unverified'}
                  tone={art.verifiedPlayable ? 'success' : 'warning'}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      <PublishingPanel
        artifacts={artifacts}
        isAdmin={currentUser ? currentUser.role === 'admin' : false}
      />
    </div>
  );
}
