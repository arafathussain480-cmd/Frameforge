import type {
  CharacterGender,
  CharacterImmutableTraits,
  CharacterProfile,
  CharacterRole,
  CinematicCapabilityReport,
  CinematicProviderId,
  CostProtectionSettings,
  FirebaseStatus,
  FluxProviderConfigStatus,
  ImageQuotaSettings,
  ImageUsageSummary,
  SpeechifyBanglaVoice,
  SpeechifyUsageStatus,
  JobActionType,
  PipelinePublishConfig,
  ProductionMode,
  ProductionRun,
  ProviderEvaluation,
  ProviderTestStatus,
  RenderArtifact,
  RenderJob,
  SetupBundle,
  StorageStats,
  ThumbnailAssetRecord,
  ThumbnailStyle,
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
  YouTubeConnectionStatus,
} from '../types';

export interface CartoonCharacterPackStatus {
  characterId: string;
  characterName: string;
  characterIdentityKey: string;
  readyForStrictRasterRender: boolean;
  verifiedLocalFullBody: boolean;
  summary: {
    fullBodyReady: boolean;
    partsReady: number;
    partsTotal: number;
    expressionsReady: number;
    expressionsTotal: number;
    visemesReady: number;
    visemesTotal: number;
    viewsReady: Record<string, { ready: number; total: number }>;
  };
  missingParts: string[];
  missingExpressions: string[];
  missingVisemes: string[];
  missingViewParts: Record<string, string[]>;
  provenance: {
    originType: string;
    originTool: string;
    licenseNote: string;
    licenseConfirmed: boolean;
    costUsd: number;
    importedAt: string;
    assetChecksumsSha256: Record<string, string>;
  } | null;
  slots: Array<{
    slot: string;
    destRelativePath: string;
    category: 'reference' | 'part' | 'view_part' | 'expression' | 'viseme';
    present: boolean;
    validTransparentPng: boolean;
    width?: number;
    height?: number;
    sizeBytes?: number;
    sha256?: string;
  }>;
  specTemplate: Record<string, unknown>;
}

export interface PipelineCapabilities {
  geminiConfigured: boolean;
  ttsConfigured: boolean;
  remote2dRender: {
    configured: boolean;
    missingEnvVars: string[];
    branch: string;
  };
  cloudinary: {
    configured: boolean;
    missingEnvVars: string[];
    provider: string;
  };
  publishing: {
    providers: PublishingProviderSummary[];
    autoPublishAllowed: boolean;
  };
  facebook: FacebookConnectionStatus;
  youtube?: YouTubeConnectionStatus;
  cinematicProviders: CinematicCapabilityReport[];
  cinematicPriorityOrder?: CinematicProviderId[];
  fluxImage?: {
    config: FluxProviderConfigStatus;
    quota: ImageUsageSummary;
  };
  costProtection: CostProtectionSettings;
}

export interface StartProductionRunPayload {
  idempotencyKey?: string;
  title?: string;
  prompt: string;
  mode: ProductionMode;
  cinematicProviderId?: CinematicProviderId | null;
  cinematicEngine?: 'still_image_cinematic' | 'paid_ai_video';
  maxCostPerRunUsd?: number | null;
  movementIntensity?: 'subtle' | 'balanced' | 'dynamic';
  ttsLanguage?: string;
  voiceProvider?: string;
  durationSeconds: number;
  aspectRatio: '16:9' | '9:16';
  resolution: string;
  fps: number;
  destinations: PublishPlatform[];
  confirmLongRun?: boolean;
  publishConfig: Partial<PipelinePublishConfig> & {
    ownerAuthorized: boolean;
  };
}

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
  getYouTubeStatus: () =>
    requestJson<YouTubeConnectionStatus>('/api/publishing/youtube/status'),
  getYouTubeAuthUrl: () =>
    requestJson<{ url: string; redirectUri: string }>('/auth/youtube?format=json'),
  disconnectYouTube: () =>
    requestJson<YouTubeConnectionStatus>('/api/publishing/youtube/disconnect', {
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
  getPipelineCapabilities: () =>
    requestJson<PipelineCapabilities>('/api/pipeline/capabilities'),
  getProductionRuns: (params?: { mode?: string; status?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.mode) qs.set('mode', params.mode);
    if (params?.status) qs.set('status', params.status);
    if (params?.q) qs.set('q', params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<{ runs: ProductionRun[] }>(`/api/pipeline/runs${suffix}`);
  },
  startProductionRun: (payload: StartProductionRunPayload) =>
    requestJson<{ run: ProductionRun; deduplicated: boolean }>('/api/pipeline/runs', {
      method: 'POST',
      headers: payload.idempotencyKey ? { 'Idempotency-Key': payload.idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    }),
  getProductionRun: (id: string) =>
    requestJson<{ run: ProductionRun }>(`/api/pipeline/runs/${encodeURIComponent(id)}`),
  getProductionProgress: (id: string) =>
    requestJson<{ progress: ProductionRun['assets']['episodeProgress'] }>(
      `/api/pipeline/runs/${encodeURIComponent(id)}/progress`,
    ),
  pauseProductionRun: (id: string) =>
    requestJson<{ run: ProductionRun }>(`/api/pipeline/runs/${encodeURIComponent(id)}/pause`, {
      method: 'POST',
    }),
  resumeProductionRun: (id: string) =>
    requestJson<{ run: ProductionRun }>(`/api/pipeline/runs/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
    }),
  retryProductionRun: (id: string) =>
    requestJson<{ run: ProductionRun }>(`/api/pipeline/runs/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
    }),
  cancelProductionRun: (id: string) =>
    requestJson<{ run: ProductionRun }>(`/api/pipeline/runs/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),
  approveProductionRun: (id: string, note?: string) =>
    requestJson<{ run: ProductionRun }>(`/api/pipeline/runs/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),
  cancelPublishing: (id: string, reason?: string) =>
    requestJson<{ run: ProductionRun }>(
      `/api/pipeline/runs/${encodeURIComponent(id)}/cancel-publishing`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      },
    ),
  requestProductionChanges: (id: string, note?: string) =>
    requestJson<{ run: ProductionRun }>(
      `/api/pipeline/runs/${encodeURIComponent(id)}/request-changes`,
      {
        method: 'POST',
        body: JSON.stringify({ note }),
      },
    ),
  retryPublishPlatform: (id: string, platform: 'facebook' | 'youtube') =>
    requestJson<{ run: ProductionRun }>(
      `/api/pipeline/runs/${encodeURIComponent(id)}/publish/${encodeURIComponent(platform)}/retry`,
      {
        method: 'POST',
      },
    ),
  getProductionVideoUrl: (id: string) => `/api/pipeline/runs/${encodeURIComponent(id)}/video`,
  subscribeToProductionRun: (
    id: string,
    handlers: {
      onRun: (run: ProductionRun) => void;
      onError?: () => void;
      onConnectionState?: (state: 'connecting' | 'live' | 'reconnecting') => void;
    },
  ): (() => void) => {
    let closed = false;
    let hadError = false;
    handlers.onConnectionState?.('connecting');

    const source = new EventSource(`/api/pipeline/runs/${encodeURIComponent(id)}/events`, {
      withCredentials: true,
    });
    const handleEvent = (evt: MessageEvent) => {
      if (closed) return;
      if (hadError) {
        hadError = false;
        void api
          .getProductionRun(id)
          .then((res) => {
            if (!closed) handlers.onRun(res.run);
          })
          .catch(() => undefined);
      }
      handlers.onConnectionState?.('live');
      try {
        const parsed = JSON.parse(evt.data) as { run?: ProductionRun };
        if (parsed?.run) {
          handlers.onRun(parsed.run);
        }
      } catch {
        // Ignore malformed frame.
      }
    };
    source.onopen = () => {
      if (closed) return;
      if (hadError) {
        hadError = false;
        void api
          .getProductionRun(id)
          .then((res) => {
            if (!closed) handlers.onRun(res.run);
          })
          .catch(() => undefined);
      }
      handlers.onConnectionState?.('live');
    };
    source.addEventListener('snapshot', handleEvent as EventListener);
    source.addEventListener('stage_update', handleEvent as EventListener);
    source.addEventListener('run_update', handleEvent as EventListener);
    source.addEventListener('log', handleEvent as EventListener);
    source.onerror = () => {
      if (closed) return;
      hadError = true;
      handlers.onConnectionState?.('reconnecting');
      handlers.onError?.();
    };
    return () => {
      closed = true;
      source.close();
    };
  },

  // FLUX image status & quota ledger
  getImageStatus: () =>
    requestJson<{ config: FluxProviderConfigStatus; quota: ImageUsageSummary }>('/api/images/status'),
  updateImageQuota: (patch: Partial<Pick<ImageQuotaSettings, 'budgetVerified' | 'dailyRequestLimit' | 'monthlyRequestLimit' | 'maxConcurrentRequests' | 'maxRetries'>> & { notes?: string }) =>
    requestJson<{ settings: ImageQuotaSettings; quota: ImageUsageSummary }>('/api/images/quota', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  // Persistent Character Reference Library
  listCharacters: () => requestJson<{ characters: CharacterProfile[] }>('/api/characters'),
  createCharacter: (payload: {
    name: string;
    styleMode: 'realistic_cinematic' | '2d_cartoon';
    voiceId?: CharacterProfile['voiceId'];
    gender?: CharacterGender | null;
    role?: CharacterRole | null;
    storyTopic?: string | null;
    language?: string | null;
    autoCast?: boolean;
    speechifyVoiceId?: string | null;
    speechifySpeed?: number;
    speechifyPitch?: number;
    immutableTraits: Partial<CharacterImmutableTraits>;
  }) =>
    requestJson<{ character: CharacterProfile }>('/api/characters', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateCharacterVoice: (
    characterId: string,
    payload: {
      gender?: CharacterGender | null;
      role?: CharacterRole | null;
      storyTopic?: string | null;
      voiceLanguage?: string | null;
      speechifyVoiceId?: string | null;
      speechifySpeed?: number;
      speechifyPitch?: number;
      voiceId?: CharacterProfile['voiceId'];
    },
  ) =>
    requestJson<{ character: CharacterProfile }>(
      `/api/characters/${encodeURIComponent(characterId)}/voice`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  listBanglaVoices: () =>
    requestJson<{
      male: SpeechifyBanglaVoice[];
      female: SpeechifyBanglaVoice[];
      voices: SpeechifyBanglaVoice[];
      usage: SpeechifyUsageStatus;
    }>('/api/voices/bangla'),
  getSpeechifyUsage: () =>
    requestJson<{ usage: SpeechifyUsageStatus }>('/api/voices/bangla/usage'),
  listPronunciationEntries: () =>
    requestJson<{ entries: import('../types').BanglaPronunciationEntry[] }>('/api/voices/pronunciation'),
  upsertPronunciationEntry: (payload: {
    id?: string;
    sourceWord: string;
    spokenReplacement: string;
    matchCase?: boolean;
    enabled?: boolean;
  }) =>
    requestJson<{ entry: import('../types').BanglaPronunciationEntry }>('/api/voices/pronunciation', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deletePronunciationEntry: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/voices/pronunciation/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  synthesizeCharacterLine: async (payload: {
    text: string;
    characterId: string;
    voiceId?: string;
    speed?: number;
    pitch?: number;
  }): Promise<{
    blob: Blob;
    voiceId: string;
    speed: number;
    language: string;
    cached: boolean;
    chunks: number;
    autoAssigned: boolean;
    usageUsed: number;
    usageWarning: boolean;
    usageBlocked: boolean;
    usageLimit: number;
  }> => {
    const res = await fetch('/api/tts/character-line', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FrameForge',
      },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      let message = `Speechify voice synthesis failed (HTTP ${res.status}).`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data?.error) message = data.error;
      } catch {
        // Keep generic message
      }
      throw new Error(message);
    }
    const blob = await res.blob();
    return {
      blob,
      voiceId: res.headers.get('X-TTS-Voice-Id') ?? '',
      speed: Number(res.headers.get('X-TTS-Speed') ?? '0.95'),
      language: res.headers.get('X-TTS-Language') ?? 'bn-BD',
      cached: res.headers.get('X-TTS-Cache-Hit') === 'true',
      chunks: Number(res.headers.get('X-TTS-Chunks') ?? '1'),
      autoAssigned: res.headers.get('X-TTS-Auto-Assigned') === 'true',
      usageUsed: Number(res.headers.get('X-TTS-Usage-Used') ?? '0'),
      usageWarning: res.headers.get('X-TTS-Usage-Warning') === 'true',
      usageBlocked: res.headers.get('X-TTS-Usage-Blocked') === 'true',
      usageLimit: Number(res.headers.get('X-TTS-Usage-Limit') ?? '330000'),
    };
  },
  addCharacterReference: (
    characterId: string,
    payload:
      | { source: 'upload'; label: string; imageBase64: string; contentType: string; setPrimary?: boolean }
      | { source: 'flux_generated'; label: string; prompt?: string; setPrimary?: boolean },
  ) =>
    requestJson<{ character: CharacterProfile; deduplicated: boolean }>(
      `/api/characters/${encodeURIComponent(characterId)}/references`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  approveCharacterReference: (characterId: string, refId: string, setPrimary = true) =>
    requestJson<{ character: CharacterProfile }>(
      `/api/characters/${encodeURIComponent(characterId)}/references/${encodeURIComponent(refId)}/approve`,
      { method: 'POST', body: JSON.stringify({ setPrimary }) },
    ),
  deleteCharacterReference: (characterId: string, refId: string) =>
    requestJson<{ ok: boolean }>(
      `/api/characters/${encodeURIComponent(characterId)}/references/${encodeURIComponent(refId)}`,
      { method: 'DELETE' },
    ),

  // 2D Cartoon $0 Readiness, Manual Character Rig Pack & Prop Import
  getCartoonReadiness: () =>
    requestJson<{
      strictModeEnabled: boolean;
      defaultRigVersion: 'synfig-rig-v1' | 'synfig-rig-v2';
      providers: {
        cloudflareLeonardo: {
          enabled: boolean;
          configured: boolean;
          zeroCostConfirmed: boolean;
          paidPlanBlocked: boolean;
          eligibleForOpaqueEnvironments: boolean;
          supportsTransparency: false;
          supportsReferenceConditioning: false;
          missingEnvVars: string[];
        };
        fluxCartoonEnabled: false;
        geminiImageEligible: false;
      };
      neuronBudget: {
        dayUtc: string;
        hardFreeLimitNeurons: number;
        effectiveDailyLimitNeurons: number;
        reportedNeuronsUsed: number;
        estimatedUnreportedNeurons: number;
        totalAccountedNeurons: number;
        remainingNeurons: number;
        paidPlanBlocked: boolean;
        usageIsFullyConfirmed: boolean;
      };
      tools: {
        ffmpeg: boolean;
        ffprobe: boolean;
        synfig: boolean;
        rsvgConvert: boolean;
      };
      supportedPropKinds: string[];
    }>('/api/cartoon2d/readiness'),
  getCharacterCartoonPack: (characterId: string) =>
    requestJson<{ pack: CartoonCharacterPackStatus }>(
      `/api/characters/${encodeURIComponent(characterId)}/cartoon-pack`,
    ),
  uploadCharacterCartoonPackAsset: (
    characterId: string,
    payload: {
      slot: string;
      imageBase64: string;
      originType: 'manual_artist_png' | 'consumer_web_ai_export' | 'offline_cpu_cutout';
      originTool: string;
      licenseNote: string;
      licenseConfirmed: boolean;
      costUsd: 0;
    },
  ) =>
    requestJson<{
      uploaded: { slot: string; destRelativePath: string; width: number; height: number; sha256: string };
      pack: CartoonCharacterPackStatus;
    }>(`/api/characters/${encodeURIComponent(characterId)}/cartoon-pack/asset`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getCharacterCartoonPackPreviewUrl: (characterId: string, slot: string) =>
    `/api/characters/${encodeURIComponent(characterId)}/cartoon-pack/preview?slot=${encodeURIComponent(slot)}`,
  importCartoonProp: (payload: {
    kind: string;
    tintHex?: string;
    imageBase64: string;
    originType: 'manual_artist_png' | 'consumer_web_ai_export' | 'offline_cpu_cutout';
    originTool: string;
    licenseNote: string;
    licenseConfirmed: boolean;
    costUsd: 0;
  }) =>
    requestJson<{
      prop: {
        propKind: string;
        width: number;
        height: number;
        sha256: string;
        originType: string;
        importedAt: string;
      };
    }>('/api/cartoon2d/props/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Thumbnail Studio
  listThumbnails: (productionRunId?: string) =>
    requestJson<{ thumbnails: ThumbnailAssetRecord[] }>(
      productionRunId
        ? `/api/thumbnails?productionRunId=${encodeURIComponent(productionRunId)}`
        : '/api/thumbnails',
    ),
  planThumbnail: (payload: {
    title: string;
    prompt: string;
    synopsis?: string;
    style: ThumbnailStyle;
    productionRunId?: string;
    brandLabel?: string;
  }) =>
    requestJson<{ thumbnail: ThumbnailAssetRecord }>('/api/thumbnails/plan', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  generateThumbnail: (payload: {
    thumbnailId?: string;
    productionRunId?: string;
    style?: ThumbnailStyle;
    headline?: string;
    brandLabel?: string;
    prompt?: string;
    seed?: number;
  }) =>
    requestJson<{ thumbnail: ThumbnailAssetRecord }>('/api/thumbnails/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  approveThumbnail: (id: string) =>
    requestJson<{ thumbnail: ThumbnailAssetRecord }>(`/api/thumbnails/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  rejectThumbnail: (id: string, reason?: string) =>
    requestJson<{ thumbnail: ThumbnailAssetRecord }>(`/api/thumbnails/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  getQuotaGovernance: () =>
    requestJson<import('../types').QuotaGovernanceSummary>('/api/quota/governance'),
  updateQuotaGovernance: (payload: {
    globalPaused?: boolean;
    category?: string;
    dailyLimit?: number;
    monthlyLimit?: number;
    warningThresholdPercent?: number;
    paused?: boolean;
    verified?: boolean;
    note?: string;
  }) =>
    requestJson<import('../types').QuotaGovernanceSummary>('/api/quota/governance', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  getQuotaDiagnostics: () =>
    requestJson<import('../types').QuotaDiagnosticsReport>('/api/quota/diagnostics'),
  getCinematicCapacity: () =>
    requestJson<import('../types').CinematicCapacityReport>('/api/capacity/cinematic'),
  getFallbackChains: () =>
    requestJson<{
      chains: Array<{
        job: string;
        steps: Array<{
          order: number;
          model: string;
          provider: string;
          free: boolean;
          configured: boolean;
          note: string;
        }>;
        hasMultipleFreeModels: boolean;
        paidModelsBlocked: true;
      }>;
    }>('/api/quota/fallback-chains'),

  // Voice Automation & Smart CPU/GPU Manager
  getVoiceStatus: () =>
    requestJson<import('../types').VoiceSystemStatusSnapshot>('/api/voice/status'),
  updateVoiceSettings: (
    patch: Partial<import('../types').VoiceAutomationSettings>,
  ) =>
    requestJson<import('../types').VoiceSystemStatusSnapshot>('/api/voice/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  getAllSpeechifyVoices: () =>
    requestJson<{
      totalVoiceCount: number;
      countsByLocale: Record<string, number>;
      voices: Array<{
        id: string;
        display_name: string;
        gender: 'male' | 'female' | 'neutral';
        locale: string;
      }>;
    }>('/api/voices/all'),
  testTtsProvider: async (input: {
    provider: 'auto' | 'mithi' | 'speechify';
    model: string;
    language: string;
    voiceId: string;
    text: string;
  }): Promise<
    | {
        ok: true;
        providerUsed: string;
        model: string;
        voiceId: string;
        language: string;
        statusCode: number;
        responseTimeMs: number;
        fallbackNote: string | null;
        audioBlob: Blob;
      }
    | {
        ok: false;
        providerUsed: string;
        model: string;
        voiceId: string;
        language: string;
        statusCode: number;
        responseTimeMs: number;
        error: string;
      }
  > => {
    const start = Date.now();
    const reqHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'FrameForge',
    };
    if (inMemoryCsrfToken) {
      reqHeaders['X-CSRF-Token'] = inMemoryCsrfToken;
    }
    const res = await fetch('/api/tts/test', {
      method: 'POST',
      headers: reqHeaders,
      credentials: 'include',
      body: JSON.stringify(input),
    });
    const clientMs = Math.max(1, Date.now() - start);
    if (!res.ok) {
      const textBody = await res.text().catch(() => '');
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(textBody) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
      return {
        ok: false,
        providerUsed: String(parsed?.providerUsed ?? input.provider),
        model: String(parsed?.model ?? input.model),
        voiceId: String(parsed?.voiceId ?? input.voiceId),
        language: String(parsed?.language ?? input.language),
        statusCode: typeof parsed?.statusCode === 'number' ? parsed.statusCode : res.status,
        responseTimeMs:
          typeof parsed?.responseTimeMs === 'number' ? parsed.responseTimeMs : clientMs,
        error: String(parsed?.error ?? (textBody || res.statusText || `HTTP ${res.status}`)),
      };
    }
    const audioBlob = await res.blob();
    const rawNote = res.headers.get('X-TTS-Fallback-Note');
    let fallbackNote: string | null = null;
    if (rawNote) {
      try {
        fallbackNote = decodeURIComponent(rawNote);
      } catch {
        fallbackNote = rawNote;
      }
    }
    return {
      ok: true,
      providerUsed: res.headers.get('X-TTS-Provider') ?? input.provider,
      model: res.headers.get('X-TTS-Model') ?? input.model,
      voiceId: res.headers.get('X-TTS-Voice-Id') ?? input.voiceId,
      language: res.headers.get('X-TTS-Language') ?? input.language,
      statusCode: Number(res.headers.get('X-TTS-Status') ?? res.status) || res.status,
      responseTimeMs: Number(res.headers.get('X-TTS-Response-Time-Ms') ?? clientMs) || clientMs,
      fallbackNote,
      audioBlob,
    };
  },
  checkVoiceWorkers: () =>
    requestJson<{ workers: import('../types').VoiceWorkerHealth[]; checkedAt: string }>(
      '/api/voice/workers/check',
      { method: 'POST' },
    ),
  resumeVoiceJob: (voiceJobId: string) =>
    requestJson<{ job: import('../types').VoiceJobRecord }>(
      `/api/voice/jobs/${encodeURIComponent(voiceJobId)}/resume`,
      { method: 'POST' },
    ),
  resumePausedVoiceJobs: () =>
    requestJson<{
      voiceJobs: { resumed: number; completed: number; failed: number; jobIds: string[] };
      pipelineRuns: { resumedRunIds: string[] };
    }>('/api/voice/jobs/resume-paused', { method: 'POST' }),
  getAdminVoiceDiagnostics: () =>
    requestJson<{
      checkedAt: string;
      readiness: {
        ready: boolean;
        mithiHealthy: boolean;
        speechifyHealthy: boolean;
        mithiReason: string | null;
        speechifyReason: string | null;
      };
      diagnostics: import('../types').VoiceFallbackDiagnosticEntry[];
    }>('/api/admin/voice-diagnostics'),
  runSpeechifyDebug: () =>
    requestJson<import('../types').SpeechifyDebugReport>('/api/debug/speechify'),
  getLatestVoiceQualityTest: () =>
    requestJson<{
      report: {
        generatedAt: string;
        workerReachable: boolean;
        workerNote: string;
        emotionControlHonestyNote: string;
        totalExpected: number;
        succeededCount: number;
        failedCount: number;
        samples: Array<{
          id: string;
          language: 'bn-BD' | 'en-US';
          emotion: 'normal' | 'angry' | 'sad';
          voice: string;
          modelId: string;
          text: string;
          filename: string;
          ok: boolean;
          durationSeconds: number | null;
          elapsedMs: number | null;
          error: string | null;
        }>;
      } | null;
    }>('/api/voice/quality-test/latest'),
  runVoiceQualityTest: () =>
    requestJson<{
      report: {
        generatedAt: string;
        workerReachable: boolean;
        workerNote: string;
        emotionControlHonestyNote: string;
        totalExpected: number;
        succeededCount: number;
        failedCount: number;
        samples: Array<{
          id: string;
          language: 'bn-BD' | 'en-US';
          emotion: 'normal' | 'angry' | 'sad';
          voice: string;
          modelId: string;
          text: string;
          filename: string;
          ok: boolean;
          durationSeconds: number | null;
          elapsedMs: number | null;
          error: string | null;
        }>;
      };
    }>('/api/voice/quality-test', { method: 'POST' }),
  getMediaSettings: () =>
    requestJson<import('../types').ChannelMediaSettings>('/api/settings/media'),
  updateMediaSettings: (patch: {
    subtitles?: Partial<import('../types').ChannelMediaSettings['subtitles']>;
    logo?: Partial<Omit<import('../types').ChannelMediaSettings['logo'], 'logo'>>;
    policy?: Partial<import('../types').ChannelMediaSettings['policy']>;
  }) =>
    requestJson<import('../types').ChannelMediaSettings>('/api/settings/media', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  uploadChannelLogo: (input: {
    dataUrl: string;
    originalName: string;
    position?: import('../types').LogoPosition;
    size?: import('../types').LogoSize;
    opacity?: number;
  }) =>
    requestJson<import('../types').ChannelMediaSettings>('/api/settings/media/logo', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteChannelLogo: () =>
    requestJson<import('../types').ChannelMediaSettings>('/api/settings/media/logo', {
      method: 'DELETE',
    }),
  getSubtitleDownloadUrl: (runId: string) =>
    `/api/pipeline/runs/${encodeURIComponent(runId)}/subtitles.srt`,

  // Multi-Provider AI Artwork Registry & Sogni Spark Governance ($0 Only)
  getArtworkProviders: () =>
    requestJson<import('../types').ArtworkProviderRegistrySnapshot>('/api/artwork/providers'),
  getArtworkHistory: () =>
    requestJson<{
      checkedAt: string;
      history: import('../types').ArtworkGenerationHistoryEntry[];
      errors: import('../types').ArtworkErrorLogEntry[];
    }>('/api/artwork/providers/history'),
  updateArtworkProvider: (
    providerId: import('../types').RegisteredArtworkProviderId,
    patch: {
      enabled?: boolean;
      priority?: number;
      dailyGenerationLimit?: number;
      monthlyGenerationLimit?: number;
      maxDailySpendUsd?: 0;
      maxMonthlySpendUsd?: 0;
      defaultWidth?: number;
      defaultHeight?: number;
      defaultSteps?: number;
      paused?: boolean;
      pauseReason?: string | null;
    },
  ) =>
    requestJson<{
      provider: import('../types').RegisteredArtworkProviderView;
      snapshot: import('../types').ArtworkProviderRegistrySnapshot;
    }>(`/api/artwork/providers/${encodeURIComponent(providerId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  toggleArtworkProviderPause: (
    providerId: import('../types').RegisteredArtworkProviderId,
    paused: boolean,
    reason?: string,
  ) =>
    requestJson<{
      provider: import('../types').RegisteredArtworkProviderView;
      snapshot: import('../types').ArtworkProviderRegistrySnapshot;
    }>(`/api/artwork/providers/${encodeURIComponent(providerId)}/pause`, {
      method: 'POST',
      body: JSON.stringify({ paused, reason }),
    }),
  updateArtworkRouting: (
    task: import('../types').ArtworkTaskType,
    providerOrder: import('../types').RegisteredArtworkProviderId[],
  ) =>
    requestJson<{
      routing: Record<
        import('../types').ArtworkTaskType,
        import('../types').RegisteredArtworkProviderId[]
      >;
      snapshot: import('../types').ArtworkProviderRegistrySnapshot;
    }>('/api/artwork/routing', {
      method: 'PATCH',
      body: JSON.stringify({ task, providerOrder }),
    }),
  checkSogniAccount: () =>
    requestJson<{
      eligibility: import('../types').SogniAccountEligibilitySnapshot;
      snapshot: import('../types').ArtworkProviderRegistrySnapshot;
    }>('/api/artwork/providers/sogni-krea-2-turbo/check-account', {
      method: 'POST',
    }),
  getLibraryAssets: (filter: { category?: string; characterIdentityKey?: string; approvalStatus?: string; limit?: number; offset?: number } = {}) => {
    const params = new URLSearchParams();
    if (filter.category) params.set('category', filter.category);
    if (filter.characterIdentityKey) params.set('characterIdentityKey', filter.characterIdentityKey);
    if (filter.approvalStatus) params.set('approvalStatus', filter.approvalStatus);
    if (filter.limit) params.set('limit', String(filter.limit));
    if (filter.offset) params.set('offset', String(filter.offset));
    const qs = params.toString();
    return requestJson<{ assets: import('../types').ReusableAssetRecord[]; total: number }>(
      `/api/artwork/library${qs ? `?${qs}` : ''}`,
    );
  },
  reviewLibraryAsset: (id: string, approvalStatus: 'approved' | 'rejected' | 'pending') =>
    requestJson<{ ok: boolean; message: string }>(`/api/artwork/library/${encodeURIComponent(id)}/review`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalStatus }),
    }),
  getProductionPlan: () =>
    requestJson<import('../types').MonthlyProductionPacingStatus>('/api/artwork/production-plan'),
  auditEpisodeAssets: (episodeId: string, manifest?: unknown) =>
    requestJson<import('../types').EpisodeAssetAuditResult>(
      `/api/artwork/episodes/${encodeURIComponent(episodeId)}/audit-assets`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ manifest }),
      },
    ),
  getCharacterPacks: () =>
    requestJson<{ packs: import('../types').CharacterPackRecord[] }>('/api/artwork/character-packs'),
  reviewCharacterPack: (id: string, approvalStatus: 'approved' | 'rejected' | 'pending') =>
    requestJson<{ pack: import('../types').CharacterPackRecord }>(
      `/api/artwork/character-packs/${encodeURIComponent(id)}/review`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalStatus }),
      },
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

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${secs}s`;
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
