import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { SetupBundle, SystemStatus } from '../types';
import { GitHubSetupGuide } from './GitHubSetupGuide';
import { StatusText } from './StatusText';

interface SettingsPageProps {
  status: SystemStatus | null;
  onDataChanged: () => Promise<void>;
}

export function SettingsPage({ status, onDataChanged }: SettingsPageProps) {
  const [setup, setSetup] = useState<SetupBundle | null>(null);
  const [retentionDays, setRetentionDays] = useState<number>(
    status?.costProtection.artifactRetentionDays ?? 7,
  );
  const [stopOnQuota, setStopOnQuota] = useState<boolean>(
    status?.costProtection.stopOnQuotaExhaustion ?? true,
  );
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'success'; message: string } | null>(null);

  useEffect(() => {
    api.getSetupBundle().then(setSetup).catch(() => {});
  }, []);

  useEffect(() => {
    if (status) {
      setRetentionDays(status.costProtection.artifactRetentionDays);
      setStopOnQuota(status.costProtection.stopOnQuotaExhaustion);
    }
  }, [status]);

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      await api.updateSettings({
        artifactRetentionDays: retentionDays,
        stopOnQuotaExhaustion: stopOnQuota,
      });
      setFeedback({ tone: 'success', message: 'Settings saved.' });
      await onDataChanged();
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Failed to save settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="pb-5 border-b border-[#202630]">
        <h2 className="text-xl lg:text-2xl font-semibold tracking-tight text-[#F8FAFC]">
          Settings & cost protection
        </h2>
        <p className="mt-1 text-sm text-[#94A3B8]">
          All API keys stay strictly on the server. Billing activation and paid API calls are blocked by default.
        </p>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 rounded-lg border text-sm ${
            feedback.tone === 'error'
              ? 'bg-[#231416] border-[#5C2328] text-[#FCA5A5]'
              : 'bg-[#102017] border-[#1F4A31] text-[#86EFAC]'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* Cost Protection Guardrails */}
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#202630]">
          <h3 className="text-base font-semibold text-[#F8FAFC]">Cost protection rules</h3>
          <StatusText label="Enforced server-side" tone="success" />
        </div>

        <dl className="divide-y divide-[#1D242E] text-sm">
          <div className="py-2.5 flex justify-between gap-4">
            <dt className="text-[#CBD5E1]">Free-first architecture</dt>
            <dd><StatusText label="Locked on" tone="success" /></dd>
          </div>
          <div className="py-2.5 flex justify-between gap-4">
            <dt className="text-[#CBD5E1]">Paid API calls by default</dt>
            <dd>
              <StatusText
                label={status?.costProtection.paidApiCallsEnabled ? 'Enabled' : 'Blocked'}
                tone={status?.costProtection.paidApiCallsEnabled ? 'warning' : 'success'}
              />
            </dd>
          </div>
          <div className="py-2.5 flex justify-between gap-4">
            <dt className="text-[#CBD5E1]">Automatic plan upgrades</dt>
            <dd><StatusText label="Blocked" tone="success" /></dd>
          </div>
          <div className="py-2.5 flex justify-between gap-4">
            <dt className="text-[#CBD5E1]">Admin approval required for paid services</dt>
            <dd><StatusText label="Required" tone="success" /></dd>
          </div>
          <div className="py-2.5 flex justify-between gap-4">
            <dt className="text-[#CBD5E1]">Multi-account quota evasion</dt>
            <dd><StatusText label="Prohibited" tone="success" /></dd>
          </div>
        </dl>

        <div className="pt-3 border-t border-[#202630] grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
          <label className="flex items-center gap-3 min-h-[44px] text-sm text-[#E2E8F0] cursor-pointer">
            <input
              type="checkbox"
              checked={stopOnQuota}
              onChange={(e) => setStopOnQuota(e.target.checked)}
              className="w-4 h-4 accent-[#2563EB]"
            />
            <span>Pause jobs when free quotas run out</span>
          </label>
          <label className="block">
            <span className="text-xs text-[#94A3B8]">Local artifact retention (days)</span>
            <input
              type="number"
              min={1}
              max={90}
              value={retentionDays}
              onChange={(e) => setRetentionDays(Number(e.target.value) || 7)}
              className="mt-1 w-full min-h-[42px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-sm text-[#F1F5F9] font-mono tabular-nums"
            />
          </label>
        </div>

        <div className="pt-2">
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="min-h-[42px] px-4 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg disabled:opacity-60 cursor-pointer"
          >
            {saving ? 'Saving...' : 'Save Preferences'}
          </button>
        </div>
      </section>

      {/* Remote Worker Adapters */}
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#202630]">
          <div>
            <h3 className="text-base font-semibold text-[#F8FAFC]">Remote worker integration</h3>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Swap GitHub Actions for a dedicated Linux VM or Cloud Run Job via RemoteWorkerAdapter without rebuilding the UI.
            </p>
          </div>
          <StatusText
            label={status?.worker.configured ? 'Configured' : 'Worker not configured'}
            tone={status?.worker.configured ? 'success' : 'warning'}
          />
        </div>

        <div className="space-y-2 text-xs text-[#94A3B8]">
          <div>
            Active adapter: <span className="text-[#F1F5F9] font-medium">{status?.worker.displayName ?? 'Unconfigured'}</span>
          </div>
          <div>
            Callback endpoint: <span className="text-[#F1F5F9] font-mono">POST /api/worker/callback</span>{' '}
            ({status?.worker.callbackConfigured ? 'secret set' : 'secret not set'})
          </div>
        </div>

        {setup && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-[#202630] text-xs">
            <div>
              <div className="font-medium text-[#E2E8F0] mb-1.5">Server env vars (required)</div>
              <ul className="space-y-1 font-mono text-[#CBD5E1]">
                {setup.requiredServerEnvVars.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
              <div className="font-medium text-[#E2E8F0] mt-3 mb-1.5">Server env vars (optional)</div>
              <ul className="space-y-1 font-mono text-[#94A3B8]">
                {setup.optionalServerEnvVars.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
            </div>
            <div>
              <div className="font-medium text-[#E2E8F0] mb-1.5">GitHub Actions repository secrets</div>
              <ul className="space-y-1 font-mono text-[#CBD5E1]">
                {setup.githubRepoSecrets.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
              <div className="font-medium text-[#E2E8F0] mt-3 mb-1.5">Worker files in repo</div>
              <ul className="space-y-1 font-mono text-[#94A3B8]">
                <li>{setup.workflowPath}</li>
                <li>{setup.scriptPath}</li>
                <li>{setup.sifGeneratorPath}</li>
                <li>{setup.readmePath}</li>
              </ul>
            </div>
          </div>
        )}
      </section>

      {/* Phase 2: Cloudflare Worker Coordinator Status */}
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-[#F8FAFC]">Cloudflare Worker Coordinator</h3>
          <StatusText
            label={status?.cloudflare?.configured ? 'Configured' : 'Not configured'}
            tone={status?.cloudflare?.configured ? 'success' : 'warning'}
          />
        </div>
        <p className="text-xs text-[#94A3B8]">
          {status?.cloudflare?.configured
            ? `Endpoint: ${status.cloudflare.targetLabel} (server-side Bearer authentication enabled).`
            : 'Set CLOUDFLARE_WORKER_URL and CLOUDFLARE_WORKER_API_KEY on your deployed FrameForge backend server. See cloudflare/README.md for exact Wrangler deployment steps.'}
        </p>
      </section>

      {/* Mobile-Friendly Setup Guide */}
      <GitHubSetupGuide defaultOpen={!status?.worker.configured} />

      {/* Firebase Status */}
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-[#F8FAFC]">Firebase Auth & Firestore</h3>
          <StatusText
            label={status?.firebase.configured ? 'Configured' : 'Not configured'}
            tone={status?.firebase.configured ? 'success' : 'muted'}
          />
        </div>
        <p className="text-sm text-[#94A3B8]">
          {status?.firebase.note ??
            'Firebase is integrated only when properly configured. Current Phase 1 records persist locally on the server with zero paid billing.'}
        </p>
      </section>
    </div>
  );
}
