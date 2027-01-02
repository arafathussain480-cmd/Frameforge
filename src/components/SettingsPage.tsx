import { useEffect, useState } from 'react';
import { api, type AuthUser } from '../lib/api';
import type {
  FluxProviderConfigStatus,
  GpuResourcePolicy,
  ImageUsageSummary,
  SetupBundle,
  SpeechifyDebugReport,
  SystemStatus,
  VoiceSystemStatusSnapshot,
} from '../types';
import { ArtworkProvidersCard } from './ArtworkProvidersCard';
import { ChannelMediaSettingsCard } from './ChannelMediaSettingsCard';
import { GitHubSetupGuide } from './GitHubSetupGuide';
import { QuotaGovernanceCard } from './QuotaGovernanceCard';
import { StatusText } from './StatusText';
import { VoiceProviderTestPanel } from './VoiceProviderTestPanel';

interface SettingsPageProps {
  status: SystemStatus | null;
  currentUser?: AuthUser | null;
  onDataChanged: () => Promise<void>;
}

export function SettingsPage({ status, currentUser, onDataChanged }: SettingsPageProps) {
  const isAdmin = currentUser?.role === 'admin';
  const [setup, setSetup] = useState<SetupBundle | null>(null);
  const [fluxConfig, setFluxConfig] = useState<FluxProviderConfigStatus | null>(null);
  const [fluxQuota, setFluxQuota] = useState<ImageUsageSummary | null>(null);
  const [budgetVerified, setBudgetVerified] = useState(false);
  const [dailyLimit, setDailyLimit] = useState(0);
  const [monthlyLimit, setMonthlyLimit] = useState(0);
  const [maxConcurrent, setMaxConcurrent] = useState(1);
  const [savingQuota, setSavingQuota] = useState(false);
  const [retentionDays, setRetentionDays] = useState<number>(
    status?.costProtection.artifactRetentionDays ?? 7,
  );
  const [stopOnQuota, setStopOnQuota] = useState<boolean>(
    status?.costProtection.stopOnQuotaExhaustion ?? true,
  );
  const [saving, setSaving] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoiceSystemStatusSnapshot | null>(null);
  const [savingVoice, setSavingVoice] = useState(false);
  const [checkingVoiceWorkers, setCheckingVoiceWorkers] = useState(false);
  const [runningVoiceQuality, setRunningVoiceQuality] = useState(false);
  const [voiceQualityReport, setVoiceQualityReport] = useState<
    Awaited<ReturnType<typeof api.getLatestVoiceQualityTest>>['report']
  >(null);
  const [resumingVoiceJobId, setResumingVoiceJobId] = useState<string | null>(null);
  const [speechifyDebugLoading, setSpeechifyDebugLoading] = useState(false);
  const [speechifyDebugError, setSpeechifyDebugError] = useState<string | null>(null);
  const [speechifyDebugReport, setSpeechifyDebugReport] = useState<SpeechifyDebugReport | null>(null);
  const [speechifyDebugCopied, setSpeechifyDebugCopied] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'success'; message: string } | null>(null);

  const handleRunSpeechifyDebug = async () => {
    setSpeechifyDebugLoading(true);
    setSpeechifyDebugError(null);
    setSpeechifyDebugCopied(false);
    try {
      const report = await api.runSpeechifyDebug();
      setSpeechifyDebugReport(report);
    } catch (err) {
      setSpeechifyDebugError(err instanceof Error ? err.message : 'Unable to run Speechify debug check.');
    } finally {
      setSpeechifyDebugLoading(false);
    }
  };

  const handleCopySpeechifyDebug = async () => {
    if (!speechifyDebugReport) return;
    const text = JSON.stringify(speechifyDebugReport, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setSpeechifyDebugCopied(true);
      setTimeout(() => setSpeechifyDebugCopied(false), 2000);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        setSpeechifyDebugCopied(true);
        setTimeout(() => setSpeechifyDebugCopied(false), 2000);
      } finally {
        document.body.removeChild(ta);
      }
    }
  };

  useEffect(() => {
    api.getSetupBundle().then(setSetup).catch(() => {});
    api.getVoiceStatus().then(setVoiceStatus).catch(() => {});
    api.getLatestVoiceQualityTest().then((res) => setVoiceQualityReport(res.report)).catch(() => {});
    api.getImageStatus().then((res) => {
      setFluxConfig(res.config);
      setFluxQuota(res.quota);
      setBudgetVerified(res.quota.settings.budgetVerified);
      setDailyLimit(res.quota.settings.dailyRequestLimit);
      setMonthlyLimit(res.quota.settings.monthlyRequestLimit);
      setMaxConcurrent(res.quota.settings.maxConcurrentRequests);
    }).catch(() => {});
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

      {/* Cloudflare FLUX 2 Klein 4B & Image Quota Protection */}
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#202630]">
          <div>
            <h3 className="text-base font-semibold text-[#F8FAFC]">FLUX 2 Klein 4B Image Engine &amp; Quota</h3>
            <p className="text-xs text-[#64748B] font-mono mt-0.5">
              @cf/black-forest-labs/flux-2-klein-4b · Paid Imagen 3 fallback disabled
            </p>
          </div>
          <StatusText
            label={fluxConfig?.configured ? `Configured (${fluxConfig.mode})` : 'Not configured'}
            tone={fluxConfig?.configured ? 'success' : 'warning'}
          />
        </div>

        <p className="text-xs text-[#94A3B8]">
          {fluxConfig?.notes ?? 'Loading FLUX provider configuration...'}
        </p>

        {fluxQuota && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B]">
              <div className="text-[#64748B]">Daily Requests</div>
              <div className="text-sm font-mono text-[#F1F5F9] mt-0.5">
                {fluxQuota.dailyUsed} / {fluxQuota.settings.dailyRequestLimit}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B]">
              <div className="text-[#64748B]">Monthly Requests</div>
              <div className="text-sm font-mono text-[#F1F5F9] mt-0.5">
                {fluxQuota.monthlyUsed} / {fluxQuota.settings.monthlyRequestLimit}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B]">
              <div className="text-[#64748B]">In-Flight</div>
              <div className="text-sm font-mono text-[#F1F5F9] mt-0.5">
                {fluxQuota.inFlightRequests} / {fluxQuota.settings.maxConcurrentRequests}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B]">
              <div className="text-[#64748B]">Reported Neurons (Mo)</div>
              <div className="text-sm font-mono text-[#F1F5F9] mt-0.5">
                {fluxQuota.providerReportedNeuronsMonthly}
                {fluxQuota.unreportedRequestCountMonthly > 0 && (
                  <span className="text-[#64748B] text-[10px]"> (+{fluxQuota.unreportedRequestCountMonthly} est.)</span>
                )}
              </div>
            </div>
          </div>
        )}

        {isAdmin ? (
          <div className="pt-3 border-t border-[#202630] space-y-3">
            <label className="flex items-start gap-2.5 text-xs text-[#CBD5E1] cursor-pointer">
              <input
                type="checkbox"
                checked={budgetVerified}
                onChange={(e) => setBudgetVerified(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I have verified my Cloudflare Workers AI free-tier allowance and want to enable FLUX image generation within the caps below (fail-closed when unchecked).
              </span>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="block space-y-1">
                <span className="text-[#CBD5E1]">Daily Request Cap</span>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={dailyLimit}
                  onChange={(e) => setDailyLimit(Number(e.target.value) || 0)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[#CBD5E1]">Monthly Request Cap</span>
                <input
                  type="number"
                  min={0}
                  max={100000}
                  value={monthlyLimit}
                  onChange={(e) => setMonthlyLimit(Number(e.target.value) || 0)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[#CBD5E1]">Max Concurrent</span>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={maxConcurrent}
                  onChange={(e) => setMaxConcurrent(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] font-mono"
                />
              </label>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={savingQuota}
                onClick={async () => {
                  setSavingQuota(true);
                  setFeedback(null);
                  try {
                    const updated = await api.updateImageQuota({
                      budgetVerified,
                      dailyRequestLimit: dailyLimit,
                      monthlyRequestLimit: monthlyLimit,
                      maxConcurrentRequests: maxConcurrent,
                    });
                    setFluxQuota(updated.quota);
                    setFeedback({ tone: 'success', message: 'Image quota limits updated.' });
                  } catch (err) {
                    setFeedback({
                      tone: 'error',
                      message: err instanceof Error ? err.message : 'Failed to update image quota.',
                    });
                  } finally {
                    setSavingQuota(false);
                  }
                }}
                className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-xs font-medium text-white cursor-pointer"
              >
                {savingQuota ? 'Saving...' : 'Save Image Quota'}
              </button>
            </div>
          </div>
        ) : (
          <p className="text-xs text-[#64748B]">
            Administrator role required to verify budgets or adjust FLUX request caps.
          </p>
        )}
      </section>

      {/* Multi-Provider AI Artwork & Sogni Krea 2 Turbo ($0 Governance) */}
      <ArtworkProvidersCard
        isAdmin={isAdmin}
        canCheckAccount={Boolean(currentUser && currentUser.role !== 'viewer')}
      />

      {/* Automatic Subtitles, Channel Logo Watermark & Policy Defaults */}
      <ChannelMediaSettingsCard isAdmin={isAdmin} />

      {/* Unified 10-Category Free-Tier Quota Governance & Capacity */}
      <QuotaGovernanceCard isAdmin={isAdmin} />

      {/* Voice Automation & Smart CPU/GPU Resource Manager */}
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#202630]">
          <div>
            <h3 className="text-base font-semibold text-[#F8FAFC]">Voice Automation &amp; Smart CPU/GPU Manager</h3>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Provider-agnostic $0 speech pipeline (Mithi Tiny Apache-2.0 CPU/GPU + optional Gemini TTS free tier). Paid fallback blocked.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <StatusText
              label={
                voiceStatus?.readiness?.ready ||
                voiceStatus?.bnReady ||
                voiceStatus?.providers.some((p) => p.available)
                  ? 'Voice Ready'
                  : 'Worker Setup Required'
              }
              tone={
                voiceStatus?.readiness?.ready ||
                voiceStatus?.bnReady ||
                voiceStatus?.providers.some((p) => p.available)
                  ? 'success'
                  : 'warning'
              }
            />
            <button
              type="button"
              disabled={checkingVoiceWorkers || !currentUser || currentUser.role === 'viewer'}
              onClick={async () => {
                setCheckingVoiceWorkers(true);
                try {
                  await api.checkVoiceWorkers();
                  const next = await api.getVoiceStatus();
                  setVoiceStatus(next);
                } catch (err) {
                  setFeedback({
                    tone: 'error',
                    message: err instanceof Error ? err.message : 'Failed to probe voice workers.',
                  });
                } finally {
                  setCheckingVoiceWorkers(false);
                }
              }}
              className="px-3 py-1.5 rounded-lg border border-[#2A3342] bg-[#0B0F1A] hover:border-[#3B82F6] text-xs text-[#E2E8F0] disabled:opacity-50 cursor-pointer"
            >
              {checkingVoiceWorkers ? 'Checking...' : 'Check CPU/GPU Workers'}
            </button>
            <button
              type="button"
              disabled={runningVoiceQuality || !currentUser || currentUser.role === 'viewer'}
              onClick={async () => {
                setRunningVoiceQuality(true);
                try {
                  const res = await api.runVoiceQualityTest();
                  setVoiceQualityReport(res.report);
                  setFeedback({
                    tone: res.report.succeededCount > 0 ? 'success' : 'error',
                    message: res.report.workerNote,
                  });
                } catch (err) {
                  setFeedback({
                    tone: 'error',
                    message: err instanceof Error ? err.message : 'Failed to run voice quality test.',
                  });
                } finally {
                  setRunningVoiceQuality(false);
                }
              }}
              className="px-3 py-1.5 rounded-lg border border-[#2A3342] bg-[#0B0F1A] hover:border-[#3B82F6] text-xs text-[#E2E8F0] disabled:opacity-50 cursor-pointer"
            >
              {runningVoiceQuality ? 'Generating 12 WAVs...' : 'Run 6-Line Voice Quality Test'}
            </button>
          </div>
        </div>

        {voiceQualityReport && (
          <div className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B] space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-[#E2E8F0]">
                Voice Quality Samples ({voiceQualityReport.succeededCount}/{voiceQualityReport.totalExpected} playable)
              </span>
              <span className="text-[#64748B]">{new Date(voiceQualityReport.generatedAt).toLocaleString()}</span>
            </div>
            <p className="text-[#94A3B8]">{voiceQualityReport.workerNote}</p>
            <p className="text-[#F59E0B]">{voiceQualityReport.emotionControlHonestyNote}</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
              {voiceQualityReport.samples.map((sample) => (
                <div key={`${sample.id}_${sample.modelId}`} className="p-2 rounded border border-[#202630] bg-[#12161B] space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[#E2E8F0]">
                      {sample.id} · {sample.modelId}
                    </span>
                    <span className="text-[#64748B]">
                      {sample.language} · {sample.emotion}
                    </span>
                  </div>
                  <div className="text-[#94A3B8] line-clamp-2">{sample.text}</div>
                  {sample.ok ? (
                    <audio
                      controls
                      preload="none"
                      className="w-full h-8"
                      src={`/api/voice/quality-test/audio/${encodeURIComponent(sample.filename)}`}
                    />
                  ) : (
                    <div className="text-[#FCA5A5]">{sample.error ?? 'Not generated yet'}</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {voiceStatus && (
          <>
            {/* Quota & Telemetry Summary */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B]">
                <div className="text-[#64748B]">Daily Voice Used</div>
                <div className="text-sm font-mono text-[#F1F5F9] mt-0.5">
                  {voiceStatus.quota.dailyMinutesUsed.toFixed(2)} / {voiceStatus.quota.dailyFreeMinuteCap} min
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B]">
                <div className="text-[#64748B]">Monthly Voice Used</div>
                <div className="text-sm font-mono text-[#F1F5F9] mt-0.5">
                  {voiceStatus.quota.monthlyMinutesUsed.toFixed(2)} / {voiceStatus.quota.monthlyFreeMinuteCap} min
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B]">
                <div className="text-[#64748B]">Avg Gen Latency / Seg</div>
                <div className="text-sm font-mono text-[#F1F5F9] mt-0.5">
                  {voiceStatus.telemetry.avgGenerationMsPerSegment !== null
                    ? `${voiceStatus.telemetry.avgGenerationMsPerSegment} ms`
                    : 'Not measured'}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B]">
                <div className="text-[#64748B]">Jobs (Done / Paused)</div>
                <div className="text-sm font-mono text-[#F1F5F9] mt-0.5">
                  {voiceStatus.telemetry.totalCompletedJobs} / {voiceStatus.telemetry.totalPausedJobs}
                </div>
              </div>
            </div>

            {/* Settings Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-2">
              <label className="block space-y-1">
                <span className="text-[#CBD5E1]">Preferred Voice Provider</span>
                <select
                  value={voiceStatus.settings.preferredProvider}
                  disabled={!currentUser || currentUser.role === 'viewer' || savingVoice}
                  onChange={async (e) => {
                    setSavingVoice(true);
                    try {
                      const next = await api.updateVoiceSettings({ preferredProvider: e.target.value });
                      setVoiceStatus(next);
                      setFeedback({ tone: 'success', message: 'Voice provider preference saved.' });
                    } catch (err) {
                      setFeedback({
                        tone: 'error',
                        message: err instanceof Error ? err.message : 'Failed to update voice provider.',
                      });
                    } finally {
                      setSavingVoice(false);
                    }
                  }}
                  className="w-full min-h-[40px] px-2.5 bg-[#0B0F1A] border border-[#243047] rounded-lg text-[#F1F5F9]"
                >
                  <option value="auto">Auto (Mithi → Speechify fallback)</option>
                  <option value="mithi-v2-flash">Mithi only (v2 Flash)</option>
                  <option value="mithi-tiny">Mithi Tiny (English Primary, Apache-2.0)</option>
                  <option value="speechify">Speechify only</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[#CBD5E1]">CPU / GPU Resource Policy</span>
                <select
                  value={voiceStatus.settings.gpuPolicy}
                  disabled={!currentUser || currentUser.role === 'viewer' || savingVoice}
                  onChange={async (e) => {
                    setSavingVoice(true);
                    try {
                      const next = await api.updateVoiceSettings({
                        gpuPolicy: e.target.value as GpuResourcePolicy,
                      });
                      setVoiceStatus(next);
                      setFeedback({ tone: 'success', message: 'CPU/GPU execution policy saved.' });
                    } catch (err) {
                      setFeedback({
                        tone: 'error',
                        message: err instanceof Error ? err.message : 'Failed to update CPU/GPU policy.',
                      });
                    } finally {
                      setSavingVoice(false);
                    }
                  }}
                  className="w-full min-h-[40px] px-2.5 bg-[#0B0F1A] border border-[#243047] rounded-lg text-[#F1F5F9]"
                >
                  <option value="prefer_cpu_for_mithi">Prefer CPU for Mithi Tiny (Recommended)</option>
                  <option value="prefer_gpu_when_healthy">Prefer Healthy Kaggle/Colab GPU Worker</option>
                  <option value="cpu_only">CPU Only (Never Dispatch GPU)</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[#CBD5E1]">Default Female / Male / Narrator</span>
                <div className="grid grid-cols-3 gap-1.5">
                  <input
                    type="text"
                    value={voiceStatus.settings.defaultVoices.female}
                    readOnly
                    className="px-2 py-2 bg-[#0B0F1A] border border-[#1E293B] rounded text-[#CBD5E1] font-mono text-[11px]"
                    title="Female default voice"
                  />
                  <input
                    type="text"
                    value={voiceStatus.settings.defaultVoices.male}
                    readOnly
                    className="px-2 py-2 bg-[#0B0F1A] border border-[#1E293B] rounded text-[#CBD5E1] font-mono text-[11px]"
                    title="Male default voice"
                  />
                  <input
                    type="text"
                    value={voiceStatus.settings.defaultVoices.narrator}
                    readOnly
                    className="px-2 py-2 bg-[#0B0F1A] border border-[#1E293B] rounded text-[#CBD5E1] font-mono text-[11px]"
                    title="Narrator default voice"
                  />
                </div>
              </label>
            </div>

            {/* Providers (License + Honest Evaluation Status) */}
            <div className="space-y-2 pt-2">
              <div className="text-xs font-medium text-[#E2E8F0]">Voice Providers &amp; Evaluation Status</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                {voiceStatus.providers.map((p) => (
                  <div key={p.providerId} className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B] space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#F1F5F9]">{p.displayName}</span>
                      <StatusText
                        label={p.available ? 'Available' : 'Not Ready'}
                        tone={p.available ? 'success' : 'warning'}
                      />
                    </div>
                    <div className="text-[#94A3B8] font-mono text-[11px]">
                      {p.modelName} · License: {p.license.spdx} · Eval: {p.evaluationStatus}
                    </div>
                    <div className="text-[#94A3B8]">
                      Languages: {p.supportedLanguages.join(', ')} · Voices: {p.voices.map((v) => v.id).join(', ')}
                    </div>
                    <div className="text-[11px] text-[#64748B]">
                      {p.qualityBenchmark.sampleCount > 0
                        ? `${p.qualityBenchmark.sampleCount} sample(s) (bn:${p.qualityBenchmark.banglaSampleCount}, en:${p.qualityBenchmark.englishSampleCount}), RTF ${p.qualityBenchmark.avgRealtimeFactor ?? '?'} — ${p.qualityBenchmark.humanListeningVerified ? 'Listening verified' : 'Listening pending'}`
                        : p.qualityBenchmark.notes}
                    </div>
                    {!p.available && p.missingPrerequisites.length > 0 && (
                      <div className="text-[11px] text-[#FCD34D]">{p.missingPrerequisites[0]}</div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* CPU & Temporary GPU Notebook Workers */}
            <div className="space-y-2 pt-2">
              <div className="text-xs font-medium text-[#E2E8F0]">CPU &amp; Optional Temporary GPU Workers</div>
              <div className="divide-y divide-[#1E293B] border border-[#1E293B] rounded-lg bg-[#0B0F1A] text-xs">
                {voiceStatus.workers.map((w) => (
                  <div key={w.workerId} className="p-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-[#F1F5F9]">
                        {w.displayName}{' '}
                        <span className="font-mono text-[10px] text-[#94A3B8]">
                          [{w.device.toUpperCase()}{w.gpuName ? ` · ${w.gpuName}` : ''}]
                        </span>
                      </div>
                      <div className="text-[11px] text-[#64748B] mt-0.5">{w.error ?? w.lifecycleNote}</div>
                    </div>
                    <StatusText
                      label={w.healthy ? 'Healthy' : w.configured ? 'Unreachable' : 'Not Configured'}
                      tone={w.healthy ? 'success' : w.configured ? 'error' : 'muted'}
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Recent Voice Jobs & Checkpoints */}
            {voiceStatus.recentJobs.length > 0 && (
              <div className="space-y-2 pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-medium text-[#E2E8F0]">Recent Voice Jobs &amp; Checkpoints</div>
                  {currentUser && currentUser.role !== 'viewer' && voiceStatus.telemetry.totalPausedJobs > 0 && (
                    <button
                      type="button"
                      disabled={resumingVoiceJobId === '__all__'}
                      onClick={async () => {
                        setResumingVoiceJobId('__all__');
                        try {
                          const res = await api.resumePausedVoiceJobs();
                          const next = await api.getVoiceStatus();
                          setVoiceStatus(next);
                          setFeedback({
                            tone: 'success',
                            message: `Resumed ${res.voiceJobs.resumed} voice job(s) and ${res.pipelineRuns.resumedRunIds.length} production run(s).`,
                          });
                        } catch (err) {
                          setFeedback({
                            tone: 'error',
                            message: err instanceof Error ? err.message : 'Failed to resume paused jobs.',
                          });
                        } finally {
                          setResumingVoiceJobId(null);
                        }
                      }}
                      className="px-2.5 py-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-[11px] cursor-pointer"
                    >
                      {resumingVoiceJobId === '__all__' ? 'Resuming Paused...' : 'Resume Paused Jobs'}
                    </button>
                  )}
                </div>
                <div className="divide-y divide-[#1E293B] border border-[#1E293B] rounded-lg bg-[#0B0F1A] text-xs">
                  {voiceStatus.recentJobs.slice(0, 5).map((job) => (
                    <div key={job.voiceJobId} className="p-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-mono text-[#F1F5F9]">
                          {job.voiceJobId} · {job.language} · {job.completedSegments}/{job.totalSegments} segs
                        </div>
                        <div className="text-[11px] text-[#94A3B8]">
                          Audio: {job.actualAudioDurationSeconds.toFixed(1)}s · Gen: {job.totalGenerationMs}ms · Retries: {job.retryCount}
                          {job.pauseReason ? ` · ${job.pauseReason}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusText
                          label={job.status}
                          tone={
                            job.status === 'completed'
                              ? 'success'
                              : job.status === 'paused'
                                ? 'warning'
                                : 'muted'
                          }
                        />
                        {job.status === 'paused' && currentUser && currentUser.role !== 'viewer' && (
                          <button
                            type="button"
                            disabled={resumingVoiceJobId === job.voiceJobId}
                            onClick={async () => {
                              setResumingVoiceJobId(job.voiceJobId);
                              try {
                                await api.resumeVoiceJob(job.voiceJobId);
                                const next = await api.getVoiceStatus();
                                setVoiceStatus(next);
                              } finally {
                                setResumingVoiceJobId(null);
                              }
                            }}
                            className="px-2.5 py-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] cursor-pointer"
                          >
                            {resumingVoiceJobId === job.voiceJobId ? 'Resuming...' : 'Resume'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Voice Provider Test Panel */}
            <VoiceProviderTestPanel
              voiceStatus={voiceStatus}
              canEdit={Boolean(currentUser && currentUser.role !== 'viewer')}
              onVoiceStatusChange={setVoiceStatus}
              onFeedback={setFeedback}
            />

            {/* Admin-only Silent Voice Fallback Diagnostics */}
            {currentUser?.role === 'admin' && (
              <div className="space-y-2 pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-medium text-[#E2E8F0]">
                    Admin Diagnostics: Silent Voice Fallback Events (Mithi → Speechify)
                  </div>
                  {voiceStatus.readiness && (
                    <span className="text-[11px] font-mono text-[#94A3B8]">
                      Mithi: {voiceStatus.readiness.mithiHealthy ? 'healthy' : 'unhealthy'} · Speechify:{' '}
                      {voiceStatus.readiness.speechifyHealthy ? 'healthy' : 'unavailable'}
                    </span>
                  )}
                </div>
                {voiceStatus.fallbackDiagnostics && voiceStatus.fallbackDiagnostics.length > 0 ? (
                  <div className="divide-y divide-[#1E293B] border border-[#1E293B] rounded-lg bg-[#0B0F1A] text-[11px] max-h-60 overflow-y-auto">
                    {voiceStatus.fallbackDiagnostics.slice(0, 20).map((entry) => (
                      <div key={entry.id} className="p-2.5 space-y-0.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
                          <span className="text-[#E2E8F0]">
                            {entry.primaryProvider} → {entry.fallbackProvider} ({entry.language})
                          </span>
                          <span className={entry.speechifySucceeded ? 'text-[#86EFAC]' : 'text-[#FCA5A5]'}>
                            {entry.speechifySucceeded ? 'fallback ok' : 'both failed'} ·{' '}
                            {new Date(entry.timestamp).toLocaleTimeString()}
                          </span>
                        </div>
                        <div className="text-[#94A3B8]">{entry.reason}</div>
                        {entry.speechifyError && (
                          <div className="text-[#FCA5A5]">Speechify: {entry.speechifyError}</div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B] text-[11px] text-[#64748B]">
                    No silent fallback events recorded yet.
                  </div>
                )}

                <div className="pt-3 space-y-2 border-t border-[#1E293B]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-medium text-[#E2E8F0]">
                      Speechify Live Debug Check (GET /api/debug/speechify)
                    </div>
                    <div className="flex items-center gap-2">
                      {speechifyDebugReport && (
                        <button
                          type="button"
                          onClick={() => void handleCopySpeechifyDebug()}
                          className="px-2.5 py-1 rounded bg-[#1E293B] hover:bg-[#334155] text-[#E2E8F0] text-[11px] cursor-pointer"
                        >
                          {speechifyDebugCopied ? 'Copied!' : 'Copy Debug JSON'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={speechifyDebugLoading}
                        onClick={() => void handleRunSpeechifyDebug()}
                        className="px-2.5 py-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-[11px] cursor-pointer"
                      >
                        {speechifyDebugLoading ? 'Testing Speechify...' : 'Run Speechify Debug'}
                      </button>
                    </div>
                  </div>
                  {speechifyDebugError && (
                    <div className="p-2.5 rounded-lg bg-[#2B1418] border border-[#7F1D1D] text-[11px] text-[#FCA5A5]">
                      {speechifyDebugError}
                    </div>
                  )}
                  {speechifyDebugReport && (
                    <pre className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B] text-[11px] text-[#CBD5E1] font-mono overflow-x-auto max-h-80 overflow-y-auto whitespace-pre-wrap break-words select-all">
                      {JSON.stringify(speechifyDebugReport, null, 2)}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </>
        )}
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
