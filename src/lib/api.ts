import type {
  CostProtectionSettings,
  FirebaseStatus,
  JobActionType,
  ProductionMode,
  ProviderEvaluation,
  ProviderTestStatus,
  RenderArtifact,
  RenderJob,
  SetupBundle,
  StorageStats,
  CloudflareHealthResult,
  SystemStatus,
  WorkerAvailabilityResult,
  WorkerConfigurationSummary,
  WorkerDiagnosticsReport,
} from '../types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const message =
      typeof body.error === 'string'
        ? body.error
        : typeof body.message === 'string'
          ? body.message
          : `Request failed (HTTP ${res.status})`;
    const err = new Error(message) as Error & { status?: number; payload?: unknown };
    err.status = res.status;
    err.payload = body;
    throw err;
  }
  return body as T;
}

export const api = {
  getSystemStatus: () => requestJson<SystemStatus>('/api/system/status'),
  checkWorker: () =>
    requestJson<WorkerAvailabilityResult>('/api/worker/check', { method: 'POST' }),
  runDiagnostics: () =>
    requestJson<WorkerDiagnosticsReport>('/api/worker/diagnostics', { method: 'POST' }),
  runEngineTest: (action: 'probe-only' | 'synfig-ffmpeg-smoke-test') =>
    requestJson<{ job: RenderJob; dispatched: boolean; message: string; troubleshooting?: string | null }>(
      '/api/worker/test-lab/run',
      { method: 'POST', body: JSON.stringify({ action }) },
    ),
  fetchJobLogs: (id: string) =>
    requestJson<{ ok: boolean; logs: string; message: string; job: RenderJob }>(
      `/api/jobs/${encodeURIComponent(id)}/logs`,
      { method: 'POST' },
    ),
  syncJobArtifacts: (id: string) =>
    requestJson<{
      ok: boolean;
      message: string;
      job: RenderJob;
      artifact: RenderArtifact | null;
    }>(`/api/jobs/${encodeURIComponent(id)}/sync-artifacts`, { method: 'POST' }),
  checkCloudflareHealth: () =>
    requestJson<CloudflareHealthResult>('/api/cloudflare/health', { method: 'POST' }),
  submitCloudflareJob: (action: 'synfig-ffmpeg-smoke-test' | 'probe-only' = 'synfig-ffmpeg-smoke-test') =>
    requestJson<{ job: RenderJob; dispatched: boolean; message: string }>(
      '/api/cloudflare/jobs',
      { method: 'POST', body: JSON.stringify({ action }) },
    ),
  pollCloudflareJob: (id: string) =>
    requestJson<{
      job: RenderJob;
      remoteStatus: {
        found: boolean;
        externalRunId: string | null;
        status: string;
        conclusion: string | null;
        externalRunUrl: string | null;
        message: string;
        artifacts: Array<{ id: string; name: string; sizeBytes: number; expired: boolean }>;
      };
    }>(`/api/cloudflare/jobs/${encodeURIComponent(id)}/poll`, { method: 'POST' }),
  retrieveCloudflareArtifacts: (id: string) =>
    requestJson<{
      ok: boolean;
      message: string;
      job: RenderJob;
      artifact: RenderArtifact | null;
    }>(`/api/cloudflare/jobs/${encodeURIComponent(id)}/artifacts`, { method: 'POST' }),
  getJobs: (params?: { status?: string; mode?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.mode) qs.set('mode', params.mode);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<{ jobs: RenderJob[] }>(`/api/jobs${suffix}`);
  },
  createJob: (payload: { title: string; mode: ProductionMode; action: JobActionType }) =>
    requestJson<{ job: RenderJob }>('/api/jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  refreshJob: (id: string) =>
    requestJson<{ job: RenderJob; remoteStatus?: { message: string } }>(
      `/api/jobs/${encodeURIComponent(id)}/refresh`,
      { method: 'POST' },
    ),
  pauseJob: (id: string) =>
    requestJson<{ job: RenderJob }>(`/api/jobs/${encodeURIComponent(id)}/pause`, {
      method: 'POST',
    }),
  resumeJob: (id: string) =>
    requestJson<{ job: RenderJob }>(`/api/jobs/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
    }),
  retryJob: (id: string) =>
    requestJson<{ job: RenderJob; dispatched?: boolean }>(
      `/api/jobs/${encodeURIComponent(id)}/retry`,
      { method: 'POST' },
    ),
  cancelJob: (id: string) =>
    requestJson<{ job: RenderJob }>(`/api/jobs/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),
  getArtifacts: () =>
    requestJson<{ artifacts: RenderArtifact[]; storage: StorageStats }>('/api/artifacts'),
  getProviders: () => requestJson<{ providers: ProviderEvaluation[] }>('/api/providers'),
  createProvider: (payload: {
    providerName: string;
    modelName: string;
    freeQuota?: string;
    maxClipDuration?: string;
    resolution?: string;
    watermark?: string;
    commercialUsePermission?: string;
    apiAvailability?: string;
    testStatus?: ProviderTestStatus;
    notes?: string;
  }) =>
    requestJson<{ provider: ProviderEvaluation }>('/api/providers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateProvider: (id: string, payload: Partial<ProviderEvaluation>) =>
    requestJson<{ provider: ProviderEvaluation }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteProvider: (id: string) =>
    requestJson<{ deleted: boolean }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getSettings: () =>
    requestJson<{
      settings: CostProtectionSettings;
      worker: WorkerConfigurationSummary;
      firebase: FirebaseStatus;
      callbackEndpoint: string;
    }>('/api/settings'),
  updateSettings: (payload: {
    stopOnQuotaExhaustion?: boolean;
    artifactRetentionDays?: number;
    paidApiCallsEnabled?: boolean;
    adminApprovalConfirmation?: string;
  }) =>
    requestJson<{ settings: CostProtectionSettings }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  getSetupBundle: () => requestJson<SetupBundle>('/api/worker/setup-bundle'),
};

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return 'Not tested';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i += 1;
  }
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Not tested';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Not tested';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
