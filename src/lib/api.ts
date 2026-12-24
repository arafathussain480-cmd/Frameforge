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
  FacebookConnectionStatus,
  PublishJobRecord,
  PublishPlatform,
  PublishingProviderSummary,
  StorageProviderSummary,
  SystemStatus,
  WorkerAvailabilityResult,
  WorkerConfigurationSummary,
  WorkerDiagnosticsReport,
} from '../types';

export type UserRole = 'admin' | 'operator' | 'viewer';

export interface AuthUser {
  id: string;
  email: string;
  role: UserRole;
}

export interface AuthSessionState {
  authenticated: boolean;
  setupRequired: boolean;
  envAdminConfigured: boolean;
  user: AuthUser | null;
  csrfToken: string | null;
  expiresAt: string | null;
}

let inMemoryCsrfToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setCsrfToken(token: string | null): void {
  inMemoryCsrfToken = token;
}

export function onUnauthorized(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (MUTATING_METHODS.has(method) && inMemoryCsrfToken) {
    headers['X-CSRF-Token'] = inMemoryCsrfToken;
  }

  const res = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/login') && !url.startsWith('/api/auth/setup')) {
      inMemoryCsrfToken = null;
      unauthorizedHandler?.();
    }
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
  getSession: async () => {
    const session = await requestJson<AuthSessionState>('/api/auth/session');
    setCsrfToken(session.csrfToken ?? null);
    return session;
  },
  setupAdmin: async (email: string, password: string) => {
    const res = await requestJson<{
      authenticated: boolean;
      user: AuthUser;
      csrfToken: string;
      expiresAt: string;
    }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setCsrfToken(res.csrfToken);
    return res;
  },
  login: async (email: string, password: string) => {
    const res = await requestJson<{
      authenticated: boolean;
      user: AuthUser;
      csrfToken: string;
      expiresAt: string;
    }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setCsrfToken(res.csrfToken);
    return res;
  },
  logout: async () => {
    const res = await requestJson<{ ok: boolean; authenticated: boolean }>('/api/auth/logout', {
      method: 'POST',
    });
    setCsrfToken(null);
    return res;
  },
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
  getStorageProviders: () =>
    requestJson<{
      requestedProvider: string;
      providers: StorageProviderSummary[];
      autoDeletionEnabled: boolean;
      note: string;
    }>('/api/storage/providers'),
  getPublishingProviders: () =>
    requestJson<{ providers: PublishingProviderSummary[]; autoPublishAllowed: boolean }>(
      '/api/publishing/providers',
    ),
  getFacebookStatus: () =>
    requestJson<FacebookConnectionStatus>('/api/publishing/facebook/status'),
  getFacebookAuthUrl: () =>
    requestJson<{ url: string }>('/api/auth/facebook/url'),
  selectFacebookPage: (pageId: string) =>
    requestJson<FacebookConnectionStatus>('/api/publishing/facebook/select-page', {
      method: 'POST',
      body: JSON.stringify({ pageId }),
    }),
  disconnectFacebook: () =>
    requestJson<FacebookConnectionStatus>('/api/publishing/facebook/disconnect', {
      method: 'POST',
    }),
  getPublishJobs: () =>
    requestJson<{ jobs: PublishJobRecord[] }>('/api/publishing/jobs'),
  executePublish: (payload: {
    idempotencyKey?: string;
    artifactId?: string | null;
    videoUrl?: string;
    verifiedPlayable?: boolean;
    title: string;
    description?: string;
    caption?: string;
    hashtags?: string[];
    thumbnailUrl?: string | null;
    scheduledPublishTime?: string | null;
    facebookPageId?: string | null;
    destinations: PublishPlatform[];
    ownerAuthorized: boolean;
  }) =>
    requestJson<{ job: PublishJobRecord; deduplicated: boolean }>('/api/publishing/publish', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  retryPublishJob: (id: string) =>
    requestJson<{ job: PublishJobRecord; retriedPlatforms: PublishPlatform[] }>(
      `/api/publishing/jobs/${encodeURIComponent(id)}/retry`,
      { method: 'POST' },
    ),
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
