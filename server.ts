import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ARTIFACTS_DIR } from './server/store.ts';
import { defaultMediaSettingsStore } from './server/settings/mediaSettings.ts';
import { getRepository } from './server/db/index.ts';
import {
  checkDbHealth,
  closeDb,
  extractSafeDbError,
  getDbConfigSummary,
  getLastDbErrorStatus,
  recordDbError,
  sanitizeDbError,
} from './server/db/client.ts';
import { isDuplicateKeyError, type StateRepository } from './server/db/repository.ts';
import {
  LoginRateLimiter,
  MIN_PASSWORD_LENGTH,
  SESSION_COOKIE_NAME,
  canAccessArtifact,
  canAccessJob,
  clearSessionCookies,
  constantTimeEqual,
  createRequireAuth,
  createSessionForUser,
  createStoreUser,
  getClientKey,
  getEnvAdminConfig,
  getSanitizedUser,
  hashIp,
  isSetupRequired,
  isValidEmail,
  normalizeEmail,
  parseCookies,
  requireRole,
  resolveSessionFromRequest,
  revokeSessionByToken,
  setSessionCookies,
  verifyCredentials,
  verifySameOrigin,
} from './server/auth.ts';
import type {
  JobActionType,
  JobCheckpoint,
  ProductionMode,
  ProviderEvaluation,
  ProviderTestStatus,
  RenderArtifact,
  RenderJob,
  UserRole,
  WorkerTestReport,
} from './server/types.ts';
import {
  cloudflareAdapter,
  getActiveWorkerAdapter,
  getAdapterForJob,
  getRequestedWorkerProvider,
  listWorkerAdapters,
} from './server/worker/manager.ts';
import type { CloudflareWorkerAdapter } from './server/worker/cloudflareAdapter.ts';
import type { RemoteWorkerAdapter } from './server/worker/types.ts';
import { processArtifactZip } from './server/worker/artifactProcessor.ts';
import { applyRemotePollStatus, AWAITING_VERIFICATION_LOG, isMp4VerificationComplete } from './server/worker/completionGuard.ts';
import { getRequestedStorageProvider, listStorageProviders } from './server/storage/index.ts';
import { planCartoonEpisodeWithAi } from './server/engines/cartoon2d/storyPlanner.ts';
import { compileSceneToSynfigXml } from './server/engines/cartoon2d/rigCompiler.ts';
import { generateLipSyncCues } from './server/engines/cartoon2d/lipSync.ts';
import { mapLibraryProfileToCartoonDesign } from './server/engines/cartoon2d/characterLibraryBridge.ts';
import {
  inspectManualCharacterPackStatus,
  resolveVerifiedManualCharacterAssetPath,
  saveSingleManualCharacterAsset,
  validateAndImportManualPropAsset,
  type ManualArtworkOriginType,
} from './server/engines/cartoon2d/artwork/manualCharacterPackImporter.ts';
import { defaultCloudflareLeonardoProvider } from './server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts';
import { defaultWorkersAiNeuronBudget } from './server/engines/images/workersAiNeuronBudget.ts';
import {
  SogniKreaArtworkProvider,
  defaultSogniKreaProvider,
} from './server/engines/cartoon2d/artwork/sogniKreaProvider.ts';
import {
  ARTWORK_TASKS,
  ArtworkProviderRegistry,
  defaultArtworkProviderRegistry,
  type ArtworkTaskType,
  type RegisteredArtworkProviderId,
} from './server/engines/cartoon2d/artwork/providerRegistry.ts';
import {
  listLibraryAssets,
  reviewLibraryAsset,
  saveCartoonArtworkToLibrary,
} from './server/engines/cartoon2d/artwork/cartoonArtworkLibrary.ts';
import {
  defaultCharacterPackFactory,
} from './server/engines/cartoon2d/artwork/characterPackFactory.ts';
import {
  auditEpisodeAssets,
} from './server/engines/cartoon2d/artwork/assetFirstEpisodePipeline.ts';
import {
  defaultMonthlyProductionManager,
} from './server/engines/cartoon2d/production/monthlyProductionManager.ts';
import type { ArtworkLibraryCategory } from './server/engines/cartoon2d/artwork/artworkFactoryTypes.ts';
import { getStorageAdapter } from './server/storage/index.ts';
import { ALL_PROP_KINDS, getPropAssetPath } from './server/engines/cartoon2d/environments/propLibrary.ts';
import type { CharacterDesign, DialogueLine, EpisodeManifest, SceneSpec } from './server/engines/cartoon2d/types.ts';
import { listCinematicCapabilities } from './server/engines/cinematic/providers.ts';
import { planCinematicProject } from './server/engines/cinematic/orchestrator.ts';
import {
  CharacterReferenceStore,
  defaultCharacterStore,
  type CharacterGender,
  type CharacterRole,
} from './server/engines/cinematic/characterStore.ts';
import {
  computeAutoVoiceCasting,
  normalizeLanguageCode,
} from './server/engines/voice/autoVoiceCasting.ts';
import {
  SpeechifyError,
  clampSpeechifyPitch,
  clampSpeechifySpeed,
  fetchAllSpeechifyVoices,
  fetchSpeechifyBanglaVoicesSplit,
  fetchSpeechifyVoicesForLanguage,
  getSpeechifyUsageStatus,
  inferCharacterGender,
  resolveSpeechifyVoiceForCharacter,
  runSpeechifyDebugCheck,
  runSpeechifyDirectTest,
  splitBanglaVoices,
  synthesizeWithSpeechify,
  type SpeechifyServiceOptions,
} from './server/engines/voice/speechifyTts.ts';
import {
  deletePronunciationEntry,
  listPronunciationEntries,
  upsertPronunciationEntry,
} from './server/engines/voice/pronunciationStore.ts';
import {
  USER_SAFE_VOICE_ERROR,
  getVoiceFallbackDiagnostics,
  recordVoiceFallbackDiagnostic,
} from './server/engines/voice/voiceFallbackDiagnostics.ts';
import { FluxWorkersAiProvider, defaultFluxProvider } from './server/engines/images/fluxProvider.ts';
import {
  ImageQuotaLedger,
  QUOTA_CATEGORIES,
  QuotaPersistenceError,
  UnifiedQuotaGovernance,
  defaultImageQuotaLedger,
  defaultQuotaGovernance,
  type QuotaCategory,
} from './server/engines/images/quotaLedger.ts';
import { listMovementProfiles } from './server/engines/cinematic/movementEngine.ts';
import {
  BANGLA_DEFAULT_LANGUAGE,
  NARRATOR_DEFAULT_VOICE,
} from './server/engines/cinematic/banglaTts.ts';
import {
  BANGLA_VOICE_PROFILES,
  DEFAULT_VOICE_LANGUAGE_BY_MODE,
  ENGLISH_DELIVERY_PROFILES,
  SUPPORTED_GEMINI_VOICES,
  listSupportedVoiceLanguages,
  normalizeVoiceLanguage,
} from './server/engines/voiceLanguage.ts';
import { decodeBase64Image, validateImageBuffer } from './server/engines/images/validation.ts';
import { MAX_REFERENCE_IMAGE_BYTES } from './server/engines/images/types.ts';
import { ThumbnailStudioService, defaultThumbnailService } from './server/engines/thumbnail/service.ts';
import type { ThumbnailStyle } from './server/engines/thumbnail/types.ts';
import type { CinematicProviderId } from './server/engines/cinematic/types.ts';
import { defaultOrchestrationQueue } from './server/orchestration/queue.ts';
import { getPublishingConfiguration, validatePublishRequest, type PublishPlatform } from './server/publishing/adapters.ts';
import {
  META_OAUTH_STATE_COOKIE,
  buildFacebookAuthUrl,
  buildFacebookStateCookieHeader,
  clearFacebookStateCookieHeader,
  consumeMetaOAuthState,
  createMetaOAuthState,
  disconnectFacebookConnection,
  exchangeCodeForFacebookConnection,
  getSanitizedFacebookStatus,
  isMetaOAuthConfigured,
  renderFacebookOAuthCallbackHtml,
  saveFacebookConnection,
  selectFacebookPage,
} from './server/publishing/metaOAuth.ts';
import {
  YOUTUBE_OAUTH_STATE_COOKIE,
  buildYouTubeAuthUrl,
  buildYouTubeStateCookieHeader,
  clearYouTubeStateCookieHeader,
  consumeYouTubeOAuthState,
  createYouTubeOAuthState,
  disconnectYouTubeConnection,
  exchangeCodeForYouTubeConnection,
  getActiveYouTubeConnection,
  getSanitizedYouTubeStatus,
  getYouTubeRedirectUri,
  isYouTubeOAuthConfigured,
  redactYouTubeSecrets,
  renderYouTubeOAuthCallbackHtml,
  saveYouTubeConnection,
} from './server/publishing/youtubeOAuth.ts';
import {
  executePublishJob,
  getPublishJobById,
  listPublishJobs,
  retryFailedPublishDestinations,
} from './server/publishing/service.ts';
import { CloudinaryStorageAdapter } from './server/storage/cloudinaryAdapter.ts';
import {
  calculateCinematicMonthlyCapacity,
  calculateMonthlyCapacity,
} from './server/capacity/calculator.ts';
import {
  getGeminiDiagnostics,
  normalizeGeminiApiKey,
  runGeminiSmokeTest,
  type GeminiSmokeTestOverrides,
  type GeminiSmokeTestResult,
} from './server/engines/geminiDiagnostics.ts';
import { isTtsConfigured } from './server/engines/cartoon2d/audioEngine.ts';
import {
  PipelineEngine,
  StageExecutionError,
  defaultPipelineEngine,
  resolveRunVideoPath,
} from './server/orchestration/pipelineEngine.ts';
import { productionEventBus } from './server/orchestration/productionStore.ts';
import {
  buildManifestWithSignedAssets,
  getRemoteEpisodeRenderConfig,
  verifyManifestAccessToken,
} from './server/orchestration/remoteRender.ts';
import {
  VoiceAutomationManager,
  defaultVoiceManager,
} from './server/engines/voice/voiceManager.ts';
import { defaultVoiceStore } from './server/engines/voice/voiceStore.ts';
import { describeActiveFreeTierChains } from './server/engines/fallback/freeTierChain.ts';
import {
  getDefaultVoiceQualityDir,
  loadLatestVoiceQualityReport,
  runVoiceQualityTest,
} from './scripts/voice/voice-quality-test.ts';
import type { ProductionRun } from './server/orchestration/types.ts';

const PORT = Number(process.env.PORT ?? 3000);
const isProduction = process.env.NODE_ENV === 'production';

function createJobId(): string {
  return `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function createId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function safeString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function readIdempotencyKey(req: Request): string | null {
  const headerVal = req.headers['idempotency-key'];
  const raw = typeof headerVal === 'string' ? headerVal : req.body?.idempotencyKey;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return null;
  // Restrict to safe URL-token characters to prevent control characters or junk keys.
  if (!/^[A-Za-z0-9._:-]+$/.test(trimmed)) return null;
  return trimmed;
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function isDbConnectivityError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
  return (
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ENOTFOUND' ||
    code === 'ECONNRESET' ||
    code === 'EAI_AGAIN' ||
    code === '57P01' ||
    code === '57014' ||
    code === '08000' ||
    code === '08001' ||
    code === '08003' ||
    code === '08006' ||
    code === '08P01' ||
    code === '28P01' ||
    code === '3D000' ||
    code === '42P01' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID'
  );
}

function isValidHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function getFirebaseConfigStatus(): {
  configured: boolean;
  projectId: string | null;
  authReady: boolean;
  firestoreReady: boolean;
  note: string;
} {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    return {
      configured: false,
      projectId: null,
      authReady: false,
      firestoreReady: false,
      note: 'firebase-applet-config.json is not present. Platform runs in local server-file persistence mode with zero paid billing.',
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
      projectId?: string;
      apiKey?: string;
      firestoreDatabaseId?: string;
    };
    const valid = Boolean(raw.projectId && raw.apiKey && raw.projectId !== 'remixed-project-id');
    return {
      configured: valid,
      projectId: valid ? raw.projectId ?? null : null,
      authReady: valid,
      firestoreReady: valid && Boolean(raw.firestoreDatabaseId),
      note: valid
        ? 'Firebase configuration detected on disk.'
        : 'firebase-applet-config.json is incomplete or contains placeholder values.',
    };
  } catch {
    return {
      configured: false,
      projectId: null,
      authReady: false,
      firestoreReady: false,
      note: 'firebase-applet-config.json could not be parsed.',
    };
  }
}

function getStorageStats(): {
  artifactsDirectory: string;
  artifactFileCount: number;
  artifactTotalBytes: number;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  status: 'measured' | 'not_tested';
} {
  let artifactFileCount = 0;
  let artifactTotalBytes = 0;
  try {
    if (fs.existsSync(ARTIFACTS_DIR)) {
      for (const entry of fs.readdirSync(ARTIFACTS_DIR, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const stat = fs.statSync(path.join(ARTIFACTS_DIR, entry.name));
        artifactFileCount += 1;
        artifactTotalBytes += stat.size;
      }
    }
  } catch {
    // Keep counts at zero if directory cannot be inspected.
  }

  let diskTotalBytes: number | null = null;
  let diskFreeBytes: number | null = null;
  try {
    if (typeof fs.statfsSync === 'function') {
      const statfs = fs.statfsSync(ARTIFACTS_DIR);
      diskTotalBytes = Number(statfs.blocks) * Number(statfs.bsize);
      diskFreeBytes = Number(statfs.bavail) * Number(statfs.bsize);
    }
  } catch {
    diskTotalBytes = null;
    diskFreeBytes = null;
  }

  return {
    artifactsDirectory: 'data/artifacts',
    artifactFileCount,
    artifactTotalBytes,
    diskTotalBytes,
    diskFreeBytes,
    status: diskTotalBytes !== null && diskFreeBytes !== null ? 'measured' : 'not_tested',
  };
}

function buildCheckpointsForAction(action: JobActionType): JobCheckpoint[] {
  if (action === 'probe-only') {
    return [
      { id: 'worker_check', label: 'Verify remote worker configuration', status: 'pending', updatedAt: null, detail: null },
      { id: 'tool_probe', label: 'Check Synfig & FFmpeg installation', status: 'pending', updatedAt: null, detail: null },
      { id: 'resource_probe', label: 'Measure CPU, RAM, and disk space', status: 'pending', updatedAt: null, detail: null },
      { id: 'report_saved', label: 'Save diagnostic report', status: 'pending', updatedAt: null, detail: null },
    ];
  }
  if (action === 'provider-capability-audit') {
    return [
      { id: 'quota_check', label: 'Confirm free-tier policy & cost guardrails', status: 'pending', updatedAt: null, detail: null },
      { id: 'spec_review', label: 'Verify provider documentation manually', status: 'pending', updatedAt: null, detail: null },
      { id: 'record_saved', label: 'Update provider evaluation entry', status: 'pending', updatedAt: null, detail: null },
    ];
  }
  return [
    { id: 'worker_check', label: 'Verify remote Linux worker configured', status: 'pending', updatedAt: null, detail: null },
    { id: 'tool_probe', label: 'Verify Synfig CLI & FFmpeg installed', status: 'pending', updatedAt: null, detail: null },
    { id: 'resource_probe', label: 'Check CPU, RAM, and free disk space', status: 'pending', updatedAt: null, detail: null },
    { id: 'project_created', label: 'Generate original 2D .sif test animation', status: 'pending', updatedAt: null, detail: null },
    { id: 'render_frames', label: 'Render 72 frames via Synfig CLI', status: 'pending', updatedAt: null, detail: null },
    { id: 'encode_video', label: 'Encode H.264 MP4 via FFmpeg', status: 'pending', updatedAt: null, detail: null },
    { id: 'verify_output', label: 'Validate output file exists & is playable', status: 'pending', updatedAt: null, detail: null },
  ];
}

function appendLog(job: RenderJob, level: 'info' | 'warn' | 'error', message: string): void {
  job.logs.push({
    timestamp: new Date().toISOString(),
    level,
    message: message.slice(0, 1200),
  });
  if (job.logs.length > 250) {
    job.logs = job.logs.slice(-250);
  }
}

function applyReportToJob(
  job: RenderJob,
  rawReport: Record<string, unknown>,
  now: string,
): { report: WorkerTestReport; checkpoints: JobCheckpoint[] } {
  const env = (rawReport.workerEnvironment ?? {}) as Record<string, unknown>;
  const tools = (rawReport.tools ?? {}) as Record<string, unknown>;
  const checks = (rawReport.checks ?? {}) as Record<string, unknown>;
  const artifact = (rawReport.artifact ?? {}) as Record<string, unknown>;

  const reportStatus = rawReport.status === 'completed' ? 'completed' : 'failed';
  const report: WorkerTestReport = {
    schemaVersion: typeof rawReport.schemaVersion === 'number' ? rawReport.schemaVersion : 2,
    generatedAt: safeString(rawReport.generatedAt, 64) || now,
    action: safeString(rawReport.action, 64) || job.action,
    status: reportStatus,
    error: safeString(rawReport.error, 500) || null,
    workerEnvironment: {
      provider: safeString(env.provider, 64) || job.workerProvider,
      os: safeString(env.os, 120) || null,
      cpuCores: typeof env.cpuCores === 'number' ? env.cpuCores : null,
      ramTotalMb: typeof env.ramTotalMb === 'number' ? env.ramTotalMb : null,
      ramAvailableMb: typeof env.ramAvailableMb === 'number' ? env.ramAvailableMb : null,
      diskTotalMb: typeof env.diskTotalMb === 'number' ? env.diskTotalMb : null,
      diskAvailableMb: typeof env.diskAvailableMb === 'number' ? env.diskAvailableMb : null,
    },
    tools: {
      synfigInstalled: typeof tools.synfigInstalled === 'boolean' ? tools.synfigInstalled : null,
      synfigVersion: safeString(tools.synfigVersion, 160) || null,
      ffmpegInstalled: typeof tools.ffmpegInstalled === 'boolean' ? tools.ffmpegInstalled : null,
      ffmpegVersion: safeString(tools.ffmpegVersion, 160) || null,
    },
    checks: {
      workerConfigured: true,
      synfigInstalled: typeof tools.synfigInstalled === 'boolean' ? tools.synfigInstalled : null,
      ffmpegInstalled: typeof tools.ffmpegInstalled === 'boolean' ? tools.ffmpegInstalled : null,
      resourcesChecked: typeof env.cpuCores === 'number' && env.cpuCores > 0,
      projectCreated: typeof checks.projectCreated === 'boolean' ? checks.projectCreated : null,
      renderCompleted: typeof checks.renderCompleted === 'boolean' ? checks.renderCompleted : null,
      framesDiffer: typeof checks.framesDiffer === 'boolean' ? checks.framesDiffer : null,
      frameCount: typeof checks.frameCount === 'number' ? checks.frameCount : null,
      outputVerified: typeof checks.outputVerified === 'boolean' ? checks.outputVerified : null,
    },
    artifact: {
      filename: safeString(artifact.filename, 120) || null,
      sizeBytes: typeof artifact.sizeBytes === 'number' ? artifact.sizeBytes : 0,
      codec: safeString(artifact.codec, 40) || null,
      width: typeof artifact.width === 'number' ? artifact.width : 0,
      height: typeof artifact.height === 'number' ? artifact.height : 0,
      durationSeconds: typeof artifact.durationSeconds === 'number' ? artifact.durationSeconds : 0,
    },
  };

  const checkpoints = job.checkpoints.map((c) => ({ ...c }));
  const setCp = (id: string, status: JobCheckpoint['status'], detail: string | null) => {
    const cp = checkpoints.find((c) => c.id === id);
    if (cp) {
      cp.status = status;
      cp.updatedAt = now;
      cp.detail = detail;
    }
  };

  setCp('worker_check', 'completed', 'Remote Linux worker executed and reported back.');
  setCp(
    'tool_probe',
    report.tools.synfigInstalled && report.tools.ffmpegInstalled ? 'completed' : 'failed',
    `Synfig: ${report.tools.synfigInstalled ? report.tools.synfigVersion ?? 'installed' : 'missing'} · FFmpeg: ${report.tools.ffmpegInstalled ? report.tools.ffmpegVersion ?? 'installed' : 'missing'}`,
  );
  setCp(
    'resource_probe',
    report.checks.resourcesChecked ? 'completed' : 'failed',
    `CPU: ${report.workerEnvironment.cpuCores ?? 'unknown'} · RAM: ${report.workerEnvironment.ramTotalMb ?? 'unknown'} MB · Free Disk: ${report.workerEnvironment.diskAvailableMb ?? 'unknown'} MB`,
  );

  if (job.action === 'synfig-ffmpeg-smoke-test') {
    setCp('project_created', report.checks.projectCreated ? 'completed' : 'failed', null);
    setCp(
      'render_frames',
      report.checks.renderCompleted ? 'completed' : 'failed',
      typeof report.checks.frameCount === 'number' && report.checks.frameCount > 0
        ? `${report.checks.frameCount} PNG frames rendered${report.checks.framesDiffer ? ' · motion verified' : ''}`
        : null,
    );
    setCp('encode_video', report.artifact.sizeBytes > 0 ? 'completed' : 'failed', null);
    setCp(
      'verify_output',
      report.checks.outputVerified ? 'completed' : 'failed',
      report.checks.outputVerified
        ? `${report.artifact.codec ?? 'video'} ${report.artifact.width}x${report.artifact.height} (${report.artifact.durationSeconds}s)`
        : report.error,
    );
  } else {
    setCp('report_saved', 'completed', 'Environment probe report saved.');
  }

  return { report, checkpoints };
}

function verifyCallbackToken(req: Request): boolean {
  const configured = (process.env.WORKER_CALLBACK_SECRET ?? '').trim();
  if (!configured) return false;
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) return false;
  const provided = header.slice('Bearer '.length).trim();
  if (!provided) return false;
  return constantTimeEqual(provided, configured);
}

const VALID_MODES = new Set<ProductionMode>(['2d_cartoon', 'realistic_cinematic']);
const VALID_ACTIONS = new Set<JobActionType>([
  'probe-only',
  'synfig-ffmpeg-smoke-test',
  'provider-capability-audit',
]);
const VALID_PROVIDER_STATUSES = new Set<ProviderTestStatus>([
  'not_tested',
  'evaluating',
  'verified_free',
  'quota_exhausted',
  'unavailable',
  'paid_only_blocked',
]);

const VALID_ROLES = new Set<UserRole>(['admin', 'operator', 'viewer']);

export interface CreateAppOptions {
  cloudflareAdapterOverride?: CloudflareWorkerAdapter;
  cloudinaryAdapterOverride?: CloudinaryStorageAdapter;
  geminiSmokeTestOverride?: (overrides?: GeminiSmokeTestOverrides) => Promise<GeminiSmokeTestResult>;
  pipelineEngineOverride?: PipelineEngine;
  fluxProviderOverride?: FluxWorkersAiProvider;
  imageQuotaLedgerOverride?: ImageQuotaLedger;
  characterStoreOverride?: CharacterReferenceStore;
  thumbnailServiceOverride?: ThumbnailStudioService;
  voiceManagerOverride?: VoiceAutomationManager;
  sogniKreaProviderOverride?: SogniKreaArtworkProvider;
  artworkProviderRegistryOverride?: ArtworkProviderRegistry;
  repoOverride?: StateRepository;
  youtubeFetchOverride?: typeof fetch;
  speechifyOptionsOverride?: SpeechifyServiceOptions;
  loginMaxAttempts?: number;
  loginWindowMs?: number;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();
  const repo = options.repoOverride ?? getRepository();
  const requireAuth = createRequireAuth(repo);
  const activeCloudflareAdapter = options.cloudflareAdapterOverride ?? cloudflareAdapter;
  const activeCloudinaryAdapter = options.cloudinaryAdapterOverride ?? new CloudinaryStorageAdapter();
  const activePipelineEngine = options.pipelineEngineOverride ?? defaultPipelineEngine;
  const activeFluxProvider = options.fluxProviderOverride ?? defaultFluxProvider;
  const activeImageQuotaLedger = options.imageQuotaLedgerOverride ?? defaultImageQuotaLedger;
  const activeCharacterStore = options.characterStoreOverride ?? defaultCharacterStore;
  const activeThumbnailService = options.thumbnailServiceOverride ?? defaultThumbnailService;
  const activeVoiceManager = options.voiceManagerOverride ?? defaultVoiceManager;
  const activeSogniProvider = options.sogniKreaProviderOverride ?? defaultSogniKreaProvider;
  const activeArtworkRegistry = options.artworkProviderRegistryOverride ?? defaultArtworkProviderRegistry;
  const activeSpeechifyOptions: SpeechifyServiceOptions = options.speechifyOptionsOverride ?? {};
  const loginLimiter = new LoginRateLimiter(options.loginMaxAttempts ?? 8, options.loginWindowMs ?? 15 * 60_000);

  const safeAudit = async (
    req: Request,
    action: string,
    extra: {
      actorUserId?: string | null;
      actorEmail?: string | null;
      targetType?: string | null;
      targetId?: string | null;
      metadata?: Record<string, unknown>;
    } = {},
  ): Promise<void> => {
    try {
      await repo.appendAuditLog({
        actorUserId: extra.actorUserId ?? req.authSession?.user.id ?? null,
        actorEmail: extra.actorEmail ?? req.authSession?.user.email ?? null,
        action,
        targetType: extra.targetType ?? null,
        targetId: extra.targetId ?? null,
        metadata: extra.metadata ?? {},
        ipHash: hashIp(req),
      });
    } catch {
      // Audit logging must not leak DB internals or break completed actions.
    }
  };

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const mutatingLimiter = new LoginRateLimiter(60, 60_000);
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }
    if (req.path === '/worker/callback') {
      next();
      return;
    }
    const key = `mut:${getClientKey(req)}`;
    const check = mutatingLimiter.check([key]);
    if (!check.allowed) {
      res.setHeader('Retry-After', String(check.retryAfterSeconds));
      res.status(429).json({ error: `Rate limit exceeded. Retry in ${check.retryAfterSeconds}s.` });
      return;
    }
    mutatingLimiter.recordFailure([key]);
    next();
  });
  const defaultJsonParser = express.json({ limit: '512kb' });
  const referenceUploadJsonParser = express.json({ limit: '8mb' });
  const logoUploadJsonParser = express.json({ limit: '4mb' });
  const cartoonPackUploadJsonParser = express.json({ limit: '14mb' });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'POST' && /^\/api\/characters\/[^/]+\/references\/?$/.test(req.path)) {
      referenceUploadJsonParser(req, res, next);
      return;
    }
    if (
      req.method === 'POST' &&
      (/^\/api\/characters\/[^/]+\/cartoon-pack\/asset\/?$/.test(req.path) ||
        /^\/api\/cartoon2d\/props\/import\/?$/.test(req.path))
    ) {
      cartoonPackUploadJsonParser(req, res, next);
      return;
    }
    if (req.method === 'POST' && /^\/api\/settings\/media\/logo\/?$/.test(req.path)) {
      logoUploadJsonParser(req, res, next);
      return;
    }
    defaultJsonParser(req, res, next);
  });

  // ------------------------------------------------------------------
  // Public liveness endpoint (zero secrets or infrastructure details)
  // ------------------------------------------------------------------
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  // ------------------------------------------------------------------
  // Dashboard authentication & session routes
  // ------------------------------------------------------------------
  app.get('/api/auth/session', asyncHandler(async (req: Request, res: Response) => {
    const envAdmin = getEnvAdminConfig();
    const session = await resolveSessionFromRequest(req, repo);
    if (!session) {
      res.json({
        authenticated: false,
        setupRequired: await isSetupRequired(repo),
        envAdminConfigured: envAdmin.configured,
        user: null,
        csrfToken: null,
        expiresAt: null,
      });
      return;
    }
    res.json({
      authenticated: true,
      setupRequired: false,
      envAdminConfigured: envAdmin.configured,
      user: getSanitizedUser(session.user),
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
    });
  }));

  app.post('/api/auth/setup', asyncHandler(async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }
    const envAdmin = getEnvAdminConfig();
    if (envAdmin.configured) {
      res.status(409).json({
        error: 'First-run setup is disabled because DASHBOARD_ADMIN_PASSWORD / DASHBOARD_ADMIN_PASSWORD_HASH is configured.',
      });
      return;
    }
    if (!(await isSetupRequired(repo))) {
      res.status(409).json({ error: 'Administrator account has already been initialized.' });
      return;
    }

    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
      return;
    }

    let created;
    try {
      created = await createStoreUser({ email, password, role: 'admin' }, repo);
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }
      throw err;
    }
    const sessionUser = { id: created.id, email: created.email, role: created.role, source: 'store' as const };
    const session = await createSessionForUser(sessionUser, repo);
    setSessionCookies(req, res, session.rawToken, session.csrfToken, session.ttlMs);
    await safeAudit(req, 'auth.setup.admin', {
      actorUserId: created.id,
      actorEmail: created.email,
      targetType: 'user',
      targetId: created.id,
    });

    res.status(201).json({
      authenticated: true,
      user: getSanitizedUser(sessionUser),
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
    });
  }));

  app.post('/api/auth/login', asyncHandler(async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const rateKeys = [getClientKey(req), email ? `email:${email}` : 'email:empty'];
    const limit = loginLimiter.check(rateKeys);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({
        error: `Too many failed sign-in attempts. Try again in ${limit.retryAfterSeconds} seconds.`,
      });
      return;
    }

    if (!email || !password) {
      loginLimiter.recordFailure(rateKeys);
      await safeAudit(req, 'auth.login.failed', { actorEmail: email || null, metadata: { reason: 'missing_credentials' } });
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const user = await verifyCredentials(email, password, repo);
    if (!user) {
      loginLimiter.recordFailure(rateKeys);
      await safeAudit(req, 'auth.login.failed', { actorEmail: email, metadata: { reason: 'invalid_credentials' } });
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    loginLimiter.reset(rateKeys);
    const session = await createSessionForUser(user, repo);
    setSessionCookies(req, res, session.rawToken, session.csrfToken, session.ttlMs);
    await safeAudit(req, 'auth.login.success', {
      actorUserId: user.id,
      actorEmail: user.email,
      targetType: 'session',
      metadata: { role: user.role },
    });

    res.json({
      authenticated: true,
      user: getSanitizedUser(user),
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
    });
  }));

  app.post('/api/auth/logout', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const cookies = parseCookies(req);
    await revokeSessionByToken(cookies[SESSION_COOKIE_NAME] ?? '', repo);
    await safeAudit(req, 'auth.logout', { targetType: 'session' });
    clearSessionCookies(req, res);
    res.json({ ok: true, authenticated: false });
  }));

  app.get('/api/auth/users', requireAuth, requireRole('admin'), asyncHandler(async (_req: Request, res: Response) => {
    const envAdmin = getEnvAdminConfig();
    const storeUsers = (await repo.listUsers()).map((u) => ({
      id: u.id,
      email: u.email,
      role: u.role,
      createdAt: u.createdAt,
      source: 'store' as const,
    }));
    const users = envAdmin.configured
      ? [{ id: 'env_admin', email: envAdmin.email, role: 'admin' as const, createdAt: null, source: 'env' as const }, ...storeUsers]
      : storeUsers;
    res.json({ users });
  }));

  app.post('/api/auth/users', requireAuth, requireRole('admin'), asyncHandler(async (req: Request, res: Response) => {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const roleRaw = safeString(req.body?.role, 32) as UserRole;
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Valid email address is required.' });
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
      return;
    }
    if (!VALID_ROLES.has(roleRaw)) {
      res.status(400).json({ error: 'Role must be "admin", "operator", or "viewer".' });
      return;
    }
    const existing = await repo.findUserByEmail(email);
    if (existing) {
      res.status(409).json({ error: 'A user with this email already exists.' });
      return;
    }
    let created;
    try {
      created = await createStoreUser({ email, password, role: roleRaw }, repo);
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        res.status(409).json({ error: 'A user with this email already exists.' });
        return;
      }
      throw err;
    }
    await safeAudit(req, 'user.create', {
      targetType: 'user',
      targetId: created.id,
      metadata: { role: created.role },
    });
    res.status(201).json({
      user: {
        id: created.id,
        email: created.email,
        role: created.role,
        createdAt: created.createdAt,
      },
    });
  }));

  app.get('/api/system/status', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const [allJobs, providers, settings, lastTestReport] = await Promise.all([
      repo.listJobs(),
      repo.listProviders(),
      repo.getSettings(),
      repo.getLastTestReport(),
    ]);
    const visibleJobs = allJobs.filter((j) => canAccessJob(user, j));
    const selectedAdapter = getActiveWorkerAdapter();
    const adapter =
      selectedAdapter.providerId === 'cloudflare' ? activeCloudflareAdapter : selectedAdapter;
    const workerConfig = adapter.getConfiguration();
    const firebase = getFirebaseConfigStatus();
    const storage = getStorageStats();

    const completedJobs = visibleJobs.filter((j) => j.status === 'completed').length;
    const runningJobs = visibleJobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
    const failedJobs = visibleJobs.filter((j) => j.status === 'failed' || j.status === 'blocked').length;

    res.json({
      phase: 2,
      serverTime: new Date().toISOString(),
      persistence: { backend: repo.backend },
      jobCounts: {
        total: visibleJobs.length,
        completed: completedJobs,
        running: runningJobs,
        failed: failedJobs,
        paused: visibleJobs.filter((j) => j.status === 'paused').length,
      },
      worker: workerConfig,
      requestedProvider: getRequestedWorkerProvider(),
      cloudflare: activeCloudflareAdapter.getConfiguration(),
      cloudflareDiagnostics: activeCloudflareAdapter.getSafeDiagnostics(),
      availableAdapters: listWorkerAdapters().map((a) => a.getConfiguration()),
      firebase,
      storage: user.role === 'admin'
        ? storage
        : { ...storage, artifactsDirectory: 'restricted' },
      costProtection: settings,
      lastTestReport: user.role === 'admin' ? lastTestReport : null,
      engineStatus: {
        cartoon2d: {
          primaryEngine: 'Synfig',
          secondaryCandidate: 'OpenToonz',
          status: !workerConfig.configured
            ? 'worker_not_configured'
            : lastTestReport?.checks.outputVerified
              ? 'verified'
              : lastTestReport?.status === 'failed'
                ? 'failed'
                : 'not_tested',
        },
        realisticCinematic: {
          engineType: 'Hosted AI video-generation providers (independent)',
          trackedProviders: providers.length,
          status: providers.some((p) => p.testStatus === 'verified_free')
            ? 'provider_verified'
            : 'not_tested',
        },
      },
      freeTierUsage: {
        githubActionsMinutesUsed: null,
        hostedVideoQuotaUsed: null,
        note: 'Not tested — live quota counters require authenticated provider API access.',
      },
    });
  }));

  app.post('/api/worker/check', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (_req: Request, res: Response) => {
    const selected = getActiveWorkerAdapter();
    const adapter = selected.providerId === 'cloudflare' ? activeCloudflareAdapter : selected;
    const result = await adapter.checkAvailability();
    res.json(result);
  }));

  app.post('/api/worker/diagnostics', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (_req: Request, res: Response) => {
    const selected = getActiveWorkerAdapter();
    const adapter = selected.providerId === 'cloudflare' ? activeCloudflareAdapter : selected;
    const report = await adapter.runDiagnostics();
    res.json(report);
  }));

  // ------------------------------------------------------------------
  // Phase 2: Cloudflare Worker -> GitHub Actions proxy routes
  // Secrets (CLOUDFLARE_WORKER_API_KEY, GITHUB_TOKEN) never leave server.
  // ------------------------------------------------------------------
  app.get('/api/cloudflare/status', asyncHandler(async (req: Request, res: Response) => {
    const cfg = activeCloudflareAdapter.getConfiguration();
    const diagnostics = activeCloudflareAdapter.getSafeDiagnostics();
    let session = null;
    try {
      session = await resolveSessionFromRequest(req, repo);
    } catch {
      // Keep public probe safe and sanitized even if persistence backend is temporarily unreachable.
      session = null;
    }
    if (!session) {
      // Public deployment probe: reveal no worker URL, repo, missing env names, or internal notes.
      res.json({
        configured: cfg.configured,
        provider: cfg.configured ? 'cloudflare' : 'unconfigured',
        status: cfg.configured ? 'configured' : 'unconfigured',
        diagnostics,
        timestamp: new Date().toISOString(),
      });
      return;
    }
    res.json({
      worker: cfg,
      diagnostics,
      apiVersion: '2.0.0',
      persistenceMode: 'stateless-github-correlated',
      timestamp: new Date().toISOString(),
    });
  }));

  app.post('/api/cloudflare/health', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (_req: Request, res: Response) => {
    const result = await activeCloudflareAdapter.checkCloudflareHealth();
    res.json(result);
  }));

  app.post('/api/cloudflare/jobs', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const rawAction = safeString(req.body?.action, 64) || 'synfig-ffmpeg-smoke-test';
    if (rawAction !== 'synfig-ffmpeg-smoke-test' && rawAction !== 'probe-only') {
      res.status(400).json({ error: 'Only "synfig-ffmpeg-smoke-test" or "probe-only" are allowed.' });
      return;
    }

    const settings = await repo.getSettings();
    if (!settings.freeFirstOnly) {
      res.status(403).json({ error: 'Free-first policy must remain active.' });
      return;
    }

    const idempotencyKey = readIdempotencyKey(req);
    if (idempotencyKey) {
      const existingByKey = await repo.findJobByIdempotencyKey(idempotencyKey);
      if (existingByKey) {
        if (!canAccessJob(req.authSession!.user, existingByKey)) {
          res.status(409).json({ error: 'Idempotency key is already in use.' });
          return;
        }
        res.status(200).json({
          job: existingByKey,
          dispatched: false,
          deduplicated: true,
          message: 'Duplicate request ignored (idempotency key already used).',
        });
        return;
      }
    }

    const cfg = activeCloudflareAdapter.getConfiguration();
    const now = new Date().toISOString();
    const job: RenderJob = {
      id: createJobId(),
      ownerId: req.authSession!.user.id,
      idempotencyKey,
      title:
        rawAction === 'probe-only'
          ? 'Cloudflare → 2D Worker Probe'
          : 'Cloudflare → Synfig + FFmpeg Test',
      mode: '2d_cartoon',
      action: rawAction,
      engine: 'Synfig CLI + FFmpeg (via Cloudflare → GitHub Actions)',
      status: cfg.configured ? 'queued' : 'blocked',
      retryCount: 0,
      maxRetries: 2,
      resumable: true,
      externalRunId: null,
      externalRunUrl: null,
      workerProvider: cfg.configured ? 'cloudflare' : 'unconfigured',
      quotaNote: 'Free-first Cloudflare Worker + GitHub Actions Ubuntu runner.',
      errorMessage: null,
      checkpoints: buildCheckpointsForAction(rawAction),
      logs: [],
      resourceLimits: {
        maxRuntimeMinutes: 15,
        maxMemoryMb: 4096,
        maxRetries: 2,
        estimatedCostUsd: 0,
      },
      artifactId: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
    };

    appendLog(job, 'info', `Created Cloudflare orchestration job (${rawAction}).`);

    if (!cfg.configured) {
      const diagnostics = activeCloudflareAdapter.getSafeDiagnostics();
      const msg =
        cfg.missingEnvVars.length > 0
          ? `Cloudflare Worker not configured. Missing server env vars: ${cfg.missingEnvVars.join(', ')}.`
          : cfg.notes;
      job.status = 'blocked';
      job.errorMessage = msg;
      job.checkpoints[0].status = 'failed';
      job.checkpoints[0].updatedAt = now;
      job.checkpoints[0].detail = msg;
      appendLog(job, 'error', msg);
      const saved = await repo.createJob(job);
      if (!saved.created) {
        if (!canAccessJob(req.authSession!.user, saved.job)) {
          res.status(409).json({ error: 'Idempotency key is already in use.' });
          return;
        }
        res.status(200).json({ job: saved.job, dispatched: false, deduplicated: true, message: 'Duplicate request ignored.' });
        return;
      }
      res.status(409).json({ job: saved.job, dispatched: false, diagnostics, message: msg });
      return;
    }

    job.checkpoints[0].status = 'completed';
    job.checkpoints[0].updatedAt = now;
    job.checkpoints[0].detail = `Cloudflare Worker target: ${cfg.targetLabel}`;

    const dispatch = await activeCloudflareAdapter.dispatchEngineTest(job, rawAction);
    if (!dispatch.accepted) {
      job.status = 'failed';
      job.errorMessage = dispatch.message;
      appendLog(job, 'error', dispatch.message);
      const saved = await repo.createJob(job);
      await safeAudit(req, 'job.dispatch', {
        targetType: 'job',
        targetId: saved.job.id,
        metadata: { action: rawAction, provider: 'cloudflare', accepted: false },
      });
      res.status(502).json({ job: saved.job, dispatched: false, message: dispatch.message });
      return;
    }

    // HTTP 202/204 only proves dispatch — keep job in queued/running until GitHub confirms completion.
    job.status = dispatch.externalRunId ? 'running' : 'queued';
    job.startedAt = new Date().toISOString();
    job.externalRunId = dispatch.externalRunId;
    job.externalRunUrl = dispatch.externalRunUrl;
    appendLog(job, 'info', dispatch.message);

    const saved = await repo.createJob(job);
    if (!saved.created) {
      if (!canAccessJob(req.authSession!.user, saved.job)) {
        res.status(409).json({ error: 'Idempotency key is already in use.' });
        return;
      }
      res.status(200).json({ job: saved.job, dispatched: false, deduplicated: true, message: 'Duplicate request ignored.' });
      return;
    }
    await safeAudit(req, 'job.dispatch', {
      targetType: 'job',
      targetId: saved.job.id,
      metadata: { action: rawAction, provider: 'cloudflare', accepted: true },
    });

    res.status(202).json({ job: saved.job, dispatched: true, message: dispatch.message });
  }));

  app.post('/api/cloudflare/jobs/:id/poll', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const job = await repo.getJobById(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    const remote = await activeCloudflareAdapter.fetchJobStatus(job);
    const updated = await repo.updateJob(job.id, (target) => {
      const now = new Date().toISOString();
      const transition = applyRemotePollStatus(target, remote, now);
      appendLog(target, transition.logLevel, transition.logMessage);
    });
    res.json({ job: updated, remoteStatus: remote });
  }));

  app.get('/api/cloudflare/jobs/:id/artifacts', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const job = await repo.getJobById(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    const listed = await activeCloudflareAdapter.fetchJobArtifacts(job.id);
    res.status(listed.ok ? 200 : listed.httpStatus).json({
      jobId: job.id,
      ready: listed.ready,
      githubRunId: listed.githubRunId,
      githubRunUrl: listed.githubRunUrl,
      status: listed.status,
      conclusion: listed.conclusion,
      artifacts: listed.artifacts.map((a) => ({
        id: a.id,
        name: a.name,
        sizeBytes: a.sizeBytes,
        expired: a.expired,
        createdAt: a.createdAt,
        expiresAt: a.expiresAt,
        // Never expose direct credentialed links or Worker API keys to browsers.
        downloadAvailable: !a.expired && listed.ready,
      })),
      message: listed.message,
    });
  }));

  app.post('/api/cloudflare/jobs/:id/artifacts', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const job = await repo.getJobById(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }

    const listed = await activeCloudflareAdapter.fetchJobArtifacts(job.id);
    if (!listed.ok || !listed.ready) {
      res.status(listed.ok ? 409 : listed.httpStatus).json({
        error: listed.message,
        ready: false,
        status: listed.status,
        conclusion: listed.conclusion,
        githubRunId: listed.githubRunId,
      });
      return;
    }

    const candidate = listed.artifacts.find((a) => !a.expired);
    if (!candidate) {
      res.status(404).json({
        error: 'Run completed successfully, but no non-expired artifact matching this job ID was found.',
      });
      return;
    }

    const remote = {
      externalRunId: listed.githubRunId,
      externalRunUrl: listed.githubRunUrl,
    };

    const dl = await activeCloudflareAdapter.downloadJobArtifactViaWorker(job.id, candidate.id);
    if (!dl.ok || !dl.data) {
      await repo.updateJob(job.id, (target) => {
        appendLog(target, 'error', dl.message);
        target.updatedAt = new Date().toISOString();
      });
      res.status(502).json({ error: dl.message });
      return;
    }

    const artifactId = job.artifactId ?? createId('art');
    const processed = await processArtifactZip(dl.data, artifactId);
    const now = new Date().toISOString();

    const logLines: Array<{ level: 'info' | 'warn' | 'error'; message: string }> = [];
    if (processed.logTail) {
      for (const line of processed.logTail.split(/\r?\n/).slice(-35)) {
        if (line.trim()) logLines.push({ level: 'info', message: line.trim() });
      }
    }
    const applied = processed.report ? applyReportToJob(job, processed.report, now) : null;
    logLines.push({ level: processed.ok ? 'info' : 'error', message: processed.message });

    const mp4Verified = isMp4VerificationComplete(processed);
    let result;
    if (mp4Verified && processed.mp4StoredFilename && processed.mp4Probe) {
      const storedArtifact: RenderArtifact = {
        id: artifactId,
        jobId: job.id,
        ownerId: job.ownerId ?? null,
        mode: job.mode,
        filename: 'test-animation.mp4',
        localPath: processed.mp4StoredFilename,
        externalUrl: remote.externalRunUrl ?? job.externalRunUrl,
        sizeBytes: processed.mp4SizeBytes,
        codec: processed.mp4Probe.codec,
        width: processed.mp4Probe.width,
        height: processed.mp4Probe.height,
        durationSeconds: processed.mp4Probe.durationSeconds,
        verifiedPlayable: true,
        validationNote: 'Retrieved via Cloudflare Worker proxy and verified with server-side ffprobe.',
        storageLocation: 'local',
        createdAt: now,
      };
      result = await repo.completeJobWithVerifiedArtifact({
        jobId: job.id,
        artifact: storedArtifact,
        externalRunId: remote.externalRunId,
        externalRunUrl: remote.externalRunUrl,
        logLines,
        checkpoints: applied?.checkpoints,
        report: applied?.report,
        now,
      });
    } else {
      // Never mark a render job completed without a downloaded, ffprobe-verified MP4.
      result = await repo.recordUnverifiedArtifactOutcome({
        jobId: job.id,
        errorMessage: processed.message,
        remoteFailed: false,
        externalRunId: remote.externalRunId,
        externalRunUrl: remote.externalRunUrl,
        logLines,
        checkpoints: applied?.checkpoints,
        report: applied?.report,
        now,
      });
    }

    res.json({
      ok: mp4Verified,
      message: processed.message,
      job: result.job,
      artifact: result.artifact,
      mp4Probe: processed.mp4Probe,
    });
  }));

  app.post('/api/worker/test-lab/run', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const rawAction = safeString(req.body?.action, 64) || 'synfig-ffmpeg-smoke-test';
    if (rawAction !== 'probe-only' && rawAction !== 'synfig-ffmpeg-smoke-test') {
      res.status(400).json({ error: 'Only "probe-only" or "synfig-ffmpeg-smoke-test" actions are permitted.' });
      return;
    }

    const settings = await repo.getSettings();
    if (!settings.freeFirstOnly) {
      res.status(403).json({ error: 'Free-first policy must remain active in Phase 1.' });
      return;
    }

    const idempotencyKey = readIdempotencyKey(req);
    if (idempotencyKey) {
      const existingByKey = await repo.findJobByIdempotencyKey(idempotencyKey);
      if (existingByKey) {
        if (!canAccessJob(req.authSession!.user, existingByKey)) {
          res.status(409).json({ error: 'Idempotency key is already in use.' });
          return;
        }
        res.status(200).json({ job: existingByKey, dispatched: false, deduplicated: true, message: 'Duplicate request ignored.' });
        return;
      }
    }

    const adapter =
      options.cloudflareAdapterOverride && getRequestedWorkerProvider() === 'cloudflare'
        ? options.cloudflareAdapterOverride
        : getActiveWorkerAdapter();
    const config = adapter.getConfiguration();
    const now = new Date().toISOString();

    const job: RenderJob = {
      id: createJobId(),
      ownerId: req.authSession!.user.id,
      idempotencyKey,
      title:
        rawAction === 'probe-only'
          ? '2D Worker Environment Probe'
          : '2D Synfig + FFmpeg Render Smoke Test',
      mode: '2d_cartoon',
      action: rawAction,
      engine: 'Synfig CLI + FFmpeg',
      status: config.configured ? 'queued' : 'blocked',
      retryCount: 0,
      maxRetries: 2,
      resumable: true,
      externalRunId: null,
      externalRunUrl: null,
      workerProvider: config.configured ? config.provider : 'unconfigured',
      quotaNote: 'Free-tier Linux worker only ($0.00 estimated cost).',
      errorMessage: null,
      checkpoints: buildCheckpointsForAction(rawAction),
      logs: [],
      resourceLimits: {
        maxRuntimeMinutes: 15,
        maxMemoryMb: 4096,
        maxRetries: 2,
        estimatedCostUsd: 0,
      },
      artifactId: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
    };

    appendLog(job, 'info', `Created Phase 1 Engine Test Lab job (${rawAction}).`);

    if (!config.configured) {
      const msg = `Worker not configured. Missing server env vars: ${config.missingEnvVars.join(', ')}.`;
      job.status = 'blocked';
      job.errorMessage = msg;
      job.checkpoints[0].status = 'failed';
      job.checkpoints[0].updatedAt = now;
      job.checkpoints[0].detail = msg;
      appendLog(job, 'error', msg);
      appendLog(job, 'info', 'No local or simulated rendering was executed. Configure a remote Linux worker to run this test.');
      const saved = await repo.createJob(job);
      res.status(409).json({ job: saved.job, dispatched: false, message: msg });
      return;
    }

    job.checkpoints[0].status = 'completed';
    job.checkpoints[0].updatedAt = now;
    job.checkpoints[0].detail = `Adapter "${config.provider}" configured (${config.targetLabel ?? 'ready'}).`;

    const dispatch = await adapter.dispatchEngineTest(job, rawAction);
    if (!dispatch.accepted) {
      job.status = 'failed';
      job.errorMessage = dispatch.message;
      appendLog(job, 'error', dispatch.message);
      if (dispatch.troubleshooting) {
        appendLog(job, 'info', `Resolution: ${dispatch.troubleshooting}`);
      }
      const saved = await repo.createJob(job);
      await safeAudit(req, 'job.dispatch', {
        targetType: 'job',
        targetId: saved.job.id,
        metadata: { action: rawAction, provider: config.provider, accepted: false },
      });
      res.status(502).json({
        job: saved.job,
        dispatched: false,
        message: dispatch.message,
        errorCode: dispatch.errorCode,
        troubleshooting: dispatch.troubleshooting,
      });
      return;
    }

    job.status = dispatch.externalRunId ? 'running' : 'queued';
    job.startedAt = new Date().toISOString();
    job.externalRunId = dispatch.externalRunId;
    job.externalRunUrl = dispatch.externalRunUrl;
    appendLog(job, 'info', dispatch.message);

    const saved = await repo.createJob(job);
    await safeAudit(req, 'job.dispatch', {
      targetType: 'job',
      targetId: saved.job.id,
      metadata: { action: rawAction, provider: config.provider, accepted: true },
    });

    res.status(202).json({ job: saved.job, dispatched: true, message: dispatch.message });
  }));

  app.post('/api/worker/callback', asyncHandler(async (req: Request, res: Response) => {
    if (!verifyCallbackToken(req)) {
      res.status(401).json({ error: 'Unauthorized worker callback.' });
      return;
    }

    const jobId = safeString(req.body?.jobId, 80);
    if (!jobId) {
      res.status(400).json({ error: 'Missing jobId.' });
      return;
    }

    const existingJob = await repo.getJobById(jobId);
    if (!existingJob) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }

    const externalRunId = safeString(req.body?.externalRunId, 64) || null;
    const externalRunUrl = isValidHttpUrl(safeString(req.body?.externalRunUrl, 500));
    const logTail = safeString(req.body?.logTail, 16000);
    const rawReport = req.body?.report as Record<string, unknown> | undefined;
    const now = new Date().toISOString();

    const logLines = logTail
      ? logTail
          .split(/\r?\n/)
          .slice(-40)
          .map((line) => line.trim())
          .filter(Boolean)
      : [];

    let report: WorkerTestReport | null = null;
    let checkpoints: JobCheckpoint[] | undefined;
    let reportStatus: 'completed' | 'failed' | undefined;
    let artifactRecord: RenderArtifact | null = null;
    let awaitingVerificationLog: string | null = null;

    if (rawReport && typeof rawReport === 'object') {
      const applied = applyReportToJob(existingJob, rawReport, now);
      report = applied.report;
      checkpoints = applied.checkpoints;
      reportStatus = report.status === 'completed' ? 'completed' : 'failed';

      if (report.checks.outputVerified && report.artifact.filename && !existingJob.artifactId) {
        artifactRecord = {
          id: createId('art'),
          jobId: existingJob.id,
          ownerId: existingJob.ownerId ?? null,
          mode: existingJob.mode,
          filename: report.artifact.filename,
          localPath: null,
          externalUrl: externalRunUrl,
          sizeBytes: report.artifact.sizeBytes,
          codec: report.artifact.codec,
          width: report.artifact.width || null,
          height: report.artifact.height || null,
          durationSeconds: report.artifact.durationSeconds || null,
          verifiedPlayable: true,
          validationNote: 'Validated via ffprobe on remote Linux worker. Click "Sync Artifact" to download MP4 for inline playback.',
          storageLocation: 'github-actions-artifact',
          createdAt: now,
        };
      }

      if (existingJob.action === 'synfig-ffmpeg-smoke-test' && reportStatus === 'completed') {
        // Remote webhook alone cannot complete a render job before local MP4 verification.
        awaitingVerificationLog = AWAITING_VERIFICATION_LOG;
      }
    }

    const updated = await repo.recordRemoteReportCallback({
      jobId,
      externalRunId,
      externalRunUrl,
      logLines,
      report,
      reportStatus,
      artifact: artifactRecord,
      awaitingVerificationLog,
      checkpoints,
      now,
    });

    if (!updated) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }

    res.json({ ok: true, jobId: updated.id, status: updated.status });
  }));

  app.get('/api/jobs', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const statusFilter = safeString(req.query.status, 32);
    const modeFilter = safeString(req.query.mode, 32);
    const allJobs = await repo.listJobs({
      status: statusFilter || undefined,
      mode: modeFilter || undefined,
    });
    const jobs = allJobs.filter((j) => canAccessJob(req.authSession!.user, j));
    res.json({ jobs });
  }));

  app.get('/api/jobs/:id', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const job = await repo.getJobById(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    res.json({ job });
  }));

  app.post('/api/jobs', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const title = safeString(req.body?.title, 120);
    const mode = safeString(req.body?.mode, 32) as ProductionMode;
    const action = safeString(req.body?.action, 64) as JobActionType;
    const shouldDispatch = req.body?.dispatch !== false;

    if (!title) {
      res.status(400).json({ error: 'Job title is required.' });
      return;
    }
    if (!VALID_MODES.has(mode)) {
      res.status(400).json({ error: 'Invalid production mode.' });
      return;
    }
    if (!VALID_ACTIONS.has(action)) {
      res.status(400).json({ error: 'Unsupported job action. Arbitrary shell commands are not permitted.' });
      return;
    }
    if (mode === '2d_cartoon' && action === 'provider-capability-audit') {
      res.status(400).json({ error: 'Keep production pipelines independent: provider audits belong to realistic_cinematic.' });
      return;
    }
    if (mode === 'realistic_cinematic' && action !== 'provider-capability-audit') {
      res.status(400).json({ error: 'Keep production pipelines independent: Synfig jobs belong to 2d_cartoon.' });
      return;
    }

    const idempotencyKey = readIdempotencyKey(req);
    if (idempotencyKey) {
      const existingByKey = await repo.findJobByIdempotencyKey(idempotencyKey);
      if (existingByKey) {
        if (!canAccessJob(req.authSession!.user, existingByKey)) {
          res.status(409).json({ error: 'Idempotency key is already in use.' });
          return;
        }
        res.status(200).json({
          job: existingByKey,
          dispatched: false,
          deduplicated: true,
          message: 'Duplicate request ignored (idempotency key already used).',
        });
        return;
      }
    }

    const now = new Date().toISOString();
    const adapter =
      options.cloudflareAdapterOverride && getRequestedWorkerProvider() === 'cloudflare'
        ? options.cloudflareAdapterOverride
        : getActiveWorkerAdapter();
    const config = adapter.getConfiguration();
    const isRemote2DAction =
      mode === '2d_cartoon' &&
      (action === 'synfig-ffmpeg-smoke-test' || action === 'probe-only');

    const job: RenderJob = {
      id: createJobId(),
      ownerId: req.authSession!.user.id,
      idempotencyKey,
      title,
      mode,
      action,
      engine:
        mode === '2d_cartoon'
          ? config.provider === 'cloudflare'
            ? 'Synfig CLI + FFmpeg (via Cloudflare → GitHub Actions)'
            : 'Synfig CLI + FFmpeg'
          : 'Hosted AI Video Provider Tracker',
      status: 'queued',
      retryCount: 0,
      maxRetries: 2,
      resumable: true,
      externalRunId: null,
      externalRunUrl: null,
      workerProvider: mode === '2d_cartoon' ? (config.configured ? config.provider : 'unconfigured') : 'manual-evaluation',
      quotaNote: 'Free-first policy enforced. Paid API calls blocked by default.',
      errorMessage: null,
      checkpoints: buildCheckpointsForAction(action),
      logs: [
        {
          timestamp: now,
          level: 'info',
          message: `Job queued (${mode} · ${action}). No paid resources allocated.`,
        },
      ],
      resourceLimits: {
        maxRuntimeMinutes: 15,
        maxMemoryMb: 4096,
        maxRetries: 2,
        estimatedCostUsd: 0,
      },
      artifactId: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
    };

    // Route Job Queue 2D dispatch through Cloudflare when WORKER_PROVIDER=cloudflare
    // (or active adapter is Cloudflare) and credentials are configured.
    if (isRemote2DAction && adapter.providerId === 'cloudflare' && shouldDispatch) {
      if (!config.configured) {
        const diagnostics = activeCloudflareAdapter.getSafeDiagnostics();
        const msg =
          config.missingEnvVars.length > 0
            ? `Cloudflare Worker not configured. Missing server env vars: ${config.missingEnvVars.join(', ')}.`
            : config.notes;
        job.status = 'blocked';
        job.errorMessage = msg;
        job.checkpoints[0].status = 'failed';
        job.checkpoints[0].updatedAt = now;
        job.checkpoints[0].detail = msg;
        appendLog(job, 'warn', msg);
        const saved = await repo.createJob(job);
        res.status(201).json({ job: saved.job, dispatched: false, diagnostics, message: msg });
        return;
      }

      job.checkpoints[0].status = 'completed';
      job.checkpoints[0].updatedAt = now;
      job.checkpoints[0].detail = `Cloudflare Worker target: ${config.targetLabel}`;
      const dispatch = await adapter.dispatchEngineTest(job, action);
      if (!dispatch.accepted) {
        job.status = 'failed';
        job.errorMessage = dispatch.message;
        appendLog(job, 'error', dispatch.message);
        const saved = await repo.createJob(job);
        await safeAudit(req, 'job.dispatch', {
          targetType: 'job',
          targetId: saved.job.id,
          metadata: { action, provider: adapter.providerId, accepted: false },
        });
        res.status(502).json({ job: saved.job, dispatched: false, message: dispatch.message });
        return;
      }

      job.status = dispatch.externalRunId ? 'running' : 'queued';
      job.startedAt = new Date().toISOString();
      job.externalRunId = dispatch.externalRunId;
      job.externalRunUrl = dispatch.externalRunUrl;
      appendLog(job, 'info', dispatch.message);
      const saved = await repo.createJob(job);
      if (!saved.created) {
        if (!canAccessJob(req.authSession!.user, saved.job)) {
          res.status(409).json({ error: 'Idempotency key is already in use.' });
          return;
        }
        res.status(200).json({ job: saved.job, dispatched: false, deduplicated: true, message: 'Duplicate request ignored.' });
        return;
      }
      await safeAudit(req, 'job.dispatch', {
        targetType: 'job',
        targetId: saved.job.id,
        metadata: { action, provider: adapter.providerId, accepted: true },
      });
      res.status(202).json({ job: saved.job, dispatched: true, message: dispatch.message });
      return;
    }

    const saved = await repo.createJob(job);
    if (!saved.created) {
      if (!canAccessJob(req.authSession!.user, saved.job)) {
        res.status(409).json({ error: 'Idempotency key is already in use.' });
        return;
      }
      res.status(200).json({ job: saved.job, dispatched: false, deduplicated: true, message: 'Duplicate request ignored.' });
      return;
    }
    res.status(201).json({ job: saved.job, dispatched: false });
  }));

  app.post('/api/jobs/:id/refresh', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const job = await repo.getJobById(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    if (job.mode !== '2d_cartoon') {
      res.json({ job, message: 'Manual evaluation job has no remote worker run.' });
      return;
    }

    const status = await (
      job.workerProvider === 'cloudflare' && options.cloudflareAdapterOverride
        ? options.cloudflareAdapterOverride
        : getAdapterForJob(job)
    ).fetchJobStatus(job);
    const updated = await repo.updateJob(job.id, (target) => {
      const now = new Date().toISOString();
      const transition = applyRemotePollStatus(target, status, now);
      appendLog(target, transition.logLevel, transition.logMessage);
    });

    res.json({ job: updated, remoteStatus: status });
  }));

  app.post('/api/jobs/:id/logs', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const job = await repo.getJobById(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    const adapter: RemoteWorkerAdapter =
      job.workerProvider === 'cloudflare' && options.cloudflareAdapterOverride
        ? options.cloudflareAdapterOverride
        : getAdapterForJob(job);
    if (!adapter.fetchJobLogs) {
      res.status(400).json({ error: 'Active worker adapter does not support remote log retrieval.' });
      return;
    }

    let runId = job.externalRunId;
    if (!runId) {
      const status = await adapter.fetchJobStatus(job);
      runId = status.externalRunId;
    }
    if (!runId) {
      res.status(404).json({ error: 'No GitHub Actions run ID found for this job yet.' });
      return;
    }

    const logResult = await adapter.fetchJobLogs(runId);
    const updated = await repo.updateJob(job.id, (target) => {
      target.externalRunId = runId;
      appendLog(target, logResult.ok ? 'info' : 'warn', logResult.message);
      target.updatedAt = new Date().toISOString();
    });

    res.json({
      ok: logResult.ok,
      logs: logResult.logs,
      message: logResult.message,
      job: updated,
    });
  }));

  app.post('/api/jobs/:id/sync-artifacts', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const job = await repo.getJobById(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    if (job.mode !== '2d_cartoon') {
      res.status(400).json({ error: 'Artifacts sync applies to remote 2D worker jobs only.' });
      return;
    }

    const adapter =
      job.workerProvider === 'cloudflare' && options.cloudflareAdapterOverride
        ? options.cloudflareAdapterOverride
        : getAdapterForJob(job);
    let runId = job.externalRunId;
    let externalRunUrl = job.externalRunUrl;
    let remoteStatusLabel: string = job.status;
    let dl: { ok: boolean; data?: Buffer; message: string };

    if (adapter.providerId === 'cloudflare') {
      const listed = await activeCloudflareAdapter.fetchJobArtifacts(job.id);
      runId = listed.githubRunId ?? runId;
      externalRunUrl = listed.githubRunUrl ?? externalRunUrl;
      remoteStatusLabel = listed.status ?? remoteStatusLabel;
      if (!listed.ok || !listed.ready) {
        res.status(listed.ok ? 409 : listed.httpStatus).json({
          error: listed.message,
          ready: false,
          status: listed.status,
          conclusion: listed.conclusion,
          githubRunId: listed.githubRunId,
        });
        return;
      }
      const targetArtifact = listed.artifacts.find((a) => !a.expired);
      if (!targetArtifact) {
        res.status(410).json({ error: 'The GitHub Actions artifact for this run has expired (7-day retention).' });
        return;
      }
      dl = await activeCloudflareAdapter.downloadJobArtifactViaWorker(job.id, targetArtifact.id);
    } else {
      if (!adapter.downloadArtifactArchive) {
        res.status(400).json({ error: 'Active worker adapter does not support artifact archive download.' });
        return;
      }

      const remoteStatus = await adapter.fetchJobStatus(job);
      runId = remoteStatus.externalRunId ?? runId;
      externalRunUrl = remoteStatus.externalRunUrl ?? externalRunUrl;
      remoteStatusLabel = remoteStatus.status;
      if (!remoteStatus.found || remoteStatus.artifacts.length === 0) {
        res.status(404).json({
          error: 'No uploaded artifacts found on GitHub Actions for this job yet.',
          remoteStatus,
        });
        return;
      }

      const targetArtifact = remoteStatus.artifacts.find((a) => !a.expired);
      if (!targetArtifact) {
        res.status(410).json({ error: 'The GitHub Actions artifact for this run has expired (7-day retention).' });
        return;
      }

      dl = await adapter.downloadArtifactArchive(targetArtifact.id);
    }

    if (!dl.ok || !dl.data) {
      await repo.updateJob(job.id, (j) => {
        if (runId) j.externalRunId = runId;
        appendLog(j, 'error', dl.message);
        j.updatedAt = new Date().toISOString();
      });
      res.status(502).json({ error: dl.message });
      return;
    }

    const artifactId = job.artifactId ?? createId('art');
    const processed = await processArtifactZip(dl.data, artifactId);
    const now = new Date().toISOString();

    const logLines: Array<{ level: 'info' | 'warn' | 'error'; message: string }> = [];
    if (processed.logTail) {
      for (const line of processed.logTail.split(/\r?\n/).slice(-35)) {
        if (line.trim()) logLines.push({ level: 'info', message: line.trim() });
      }
    }
    const applied = processed.report ? applyReportToJob(job, processed.report, now) : null;
    logLines.push({ level: processed.ok ? 'info' : 'error', message: processed.message });

    const mp4Verified = isMp4VerificationComplete(processed);
    let result;
    if (mp4Verified && processed.mp4StoredFilename && processed.mp4Probe) {
      const storedArtifact: RenderArtifact = {
        id: artifactId,
        jobId: job.id,
        ownerId: job.ownerId ?? null,
        mode: job.mode,
        filename: 'test-animation.mp4',
        localPath: processed.mp4StoredFilename,
        externalUrl: externalRunUrl ?? job.externalRunUrl,
        sizeBytes: processed.mp4SizeBytes,
        codec: processed.mp4Probe.codec,
        width: processed.mp4Probe.width,
        height: processed.mp4Probe.height,
        durationSeconds: processed.mp4Probe.durationSeconds,
        verifiedPlayable: true,
        validationNote:
          adapter.providerId === 'cloudflare'
            ? 'Retrieved via Cloudflare Worker proxy and independently verified via server-side ffprobe.'
            : 'Downloaded from GitHub Actions and independently verified via server-side ffprobe.',
        storageLocation: 'local',
        createdAt: now,
      };
      result = await repo.completeJobWithVerifiedArtifact({
        jobId: job.id,
        artifact: storedArtifact,
        externalRunId: runId,
        externalRunUrl,
        logLines,
        checkpoints: applied?.checkpoints,
        report: applied?.report,
        now,
      });
    } else {
      result = await repo.recordUnverifiedArtifactOutcome({
        jobId: job.id,
        errorMessage: processed.message,
        remoteFailed: remoteStatusLabel === 'failed',
        externalRunId: runId,
        externalRunUrl,
        logLines,
        checkpoints: applied?.checkpoints,
        report: applied?.report,
        now,
      });
    }

    res.json({
      ok: mp4Verified,
      message: processed.message,
      job: result.job,
      artifact: result.artifact,
      mp4Probe: processed.mp4Probe,
    });
  }));

  app.post('/api/jobs/:id/pause', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const existing = await repo.getJobById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, existing)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    const updated = await repo.updateJob(existing.id, (job) => {
      if (job.status === 'completed' || job.status === 'cancelled') return;
      job.status = 'paused';
      job.updatedAt = new Date().toISOString();
      appendLog(job, 'info', 'Job paused by user. Completed checkpoints are preserved for resume.');
    });
    res.json({ job: updated });
  }));

  app.post('/api/jobs/:id/resume', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const existing = await repo.getJobById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, existing)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    const updated = await repo.updateJob(existing.id, (job) => {
      if (job.status !== 'paused' && job.status !== 'blocked') return;
      job.status = 'queued';
      job.errorMessage = null;
      job.updatedAt = new Date().toISOString();
      const preserved = job.checkpoints.filter((c) => c.status === 'completed').length;
      appendLog(job, 'info', `Job resumed (${preserved} completed checkpoint(s) will be skipped).`);
    });
    res.json({ job: updated });
  }));

  app.post('/api/jobs/:id/retry', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const existing = await repo.getJobById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, existing)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    if (existing.retryCount >= existing.maxRetries) {
      res.status(409).json({ error: `Retry limit reached (${existing.maxRetries}/${existing.maxRetries}).` });
      return;
    }

    const adapter =
      existing.workerProvider === 'cloudflare' && options.cloudflareAdapterOverride
        ? options.cloudflareAdapterOverride
        : getAdapterForJob(existing);
    const config = adapter.getConfiguration();
    const now = new Date().toISOString();

    if (
      existing.mode === '2d_cartoon' &&
      (existing.action === 'probe-only' || existing.action === 'synfig-ffmpeg-smoke-test') &&
      !config.configured
    ) {
      const updated = await repo.updateJob(existing.id, (job) => {
        job.retryCount += 1;
        job.status = 'blocked';
        job.errorMessage = `Worker not configured. Missing: ${config.missingEnvVars.join(', ')}.`;
        job.updatedAt = now;
        appendLog(job, 'error', `Retry blocked — ${job.errorMessage}`);
        return {
          retryRecord: {
            attemptNumber: job.retryCount,
            workerProvider: job.workerProvider,
            externalRunId: null,
            status: 'blocked',
            errorMessage: job.errorMessage,
            startedAt: now,
            finishedAt: now,
          },
        };
      });
      res.status(409).json({ job: updated, error: updated?.errorMessage });
      return;
    }

    const updated = await repo.updateJob(existing.id, (job) => {
      job.retryCount += 1;
      job.errorMessage = null;
      job.status = 'queued';
      job.workerProvider = config.configured ? config.provider : job.workerProvider;
      job.updatedAt = now;
      let skipped = 0;
      for (const cp of job.checkpoints) {
        if (cp.status === 'completed') {
          skipped += 1;
        } else {
          cp.status = 'pending';
          cp.detail = null;
        }
      }
      appendLog(job, 'info', `Retry #${job.retryCount} queued. Preserving ${skipped} completed checkpoint(s).`);
      return {
        retryRecord: {
          attemptNumber: job.retryCount,
          workerProvider: job.workerProvider,
          externalRunId: null,
          status: 'queued',
          errorMessage: null,
          startedAt: now,
          finishedAt: null,
        },
      };
    });

    if (
      updated &&
      updated.mode === '2d_cartoon' &&
      (updated.action === 'probe-only' || updated.action === 'synfig-ffmpeg-smoke-test')
    ) {
      const dispatch = await adapter.dispatchEngineTest(updated, updated.action);
      const finalJob = await repo.updateJob(updated.id, (target) => {
        const finishedNow = new Date().toISOString();
        if (dispatch.accepted) {
          target.status = dispatch.externalRunId ? 'running' : 'queued';
          target.externalRunId = dispatch.externalRunId;
          target.externalRunUrl = dispatch.externalRunUrl;
          appendLog(target, 'info', dispatch.message);
        } else {
          target.status = 'failed';
          target.errorMessage = dispatch.message;
          appendLog(target, 'error', dispatch.message);
        }
        target.updatedAt = finishedNow;
        return {
          retryRecord: {
            attemptNumber: target.retryCount,
            workerProvider: target.workerProvider,
            externalRunId: dispatch.accepted ? dispatch.externalRunId : null,
            status: dispatch.accepted ? target.status : 'failed',
            errorMessage: dispatch.accepted ? null : dispatch.message,
            startedAt: now,
            finishedAt: dispatch.accepted ? null : finishedNow,
          },
        };
      });
      res.json({ job: finalJob, dispatched: dispatch.accepted });
      return;
    }

    res.json({ job: updated, dispatched: false });
  }));

  app.post('/api/jobs/:id/cancel', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const existing = await repo.getJobById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, existing)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    let cancelNote = 'Cancelled locally.';
    if (existing.mode === '2d_cartoon' && existing.externalRunId) {
      const adapter =
        existing.workerProvider === 'cloudflare' && options.cloudflareAdapterOverride
          ? options.cloudflareAdapterOverride
          : getAdapterForJob(existing);
      const result = await adapter.cancelJob(existing);
      cancelNote = result.message;
    }
    const updated = await repo.updateJob(existing.id, (job) => {
      job.status = 'cancelled';
      job.updatedAt = new Date().toISOString();
      job.completedAt = new Date().toISOString();
      appendLog(job, 'warn', cancelNote);
    });
    await safeAudit(req, 'job.cancel', {
      targetType: 'job',
      targetId: existing.id,
    });
    res.json({ job: updated });
  }));

  app.get('/api/artifacts', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const [allArtifacts, allJobs] = await Promise.all([
      repo.listArtifacts(),
      repo.listJobs(),
    ]);
    const jobById = new Map(allJobs.map((j) => [j.id, j]));
    const visibleArtifacts = allArtifacts.filter((art) =>
      canAccessArtifact(user, art, jobById.get(art.jobId)),
    );
    const storage = getStorageStats();
    res.json({
      artifacts: visibleArtifacts,
      storage: user.role === 'admin' ? storage : { ...storage, artifactsDirectory: 'restricted' },
    });
  }));

  app.get('/api/artifacts/:id/video', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const artifact = await repo.getArtifactById(req.params.id);
    if (!artifact) {
      res.status(404).json({ error: 'No local video file stored for this artifact.' });
      return;
    }
    const parentJob = (await repo.getJobById(artifact.jobId)) ?? undefined;
    if (!canAccessArtifact(req.authSession!.user, artifact, parentJob)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this artifact.' });
      return;
    }
    if (!artifact.localPath) {
      res.status(404).json({ error: 'No local video file stored for this artifact.' });
      return;
    }

    const resolved = path.resolve(ARTIFACTS_DIR, path.basename(artifact.localPath));
    if (!resolved.startsWith(ARTIFACTS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Artifact file not found on server.' });
      return;
    }

    const stat = fs.statSync(resolved);
    const total = stat.size;
    const range = req.headers.range;

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) {
        res.status(416).end();
        return;
      }
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        res.status(416).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(resolved, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(resolved).pipe(res);
  }));

  app.get('/api/providers', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    res.json({ providers: await repo.listProviders() });
  }));

  app.post('/api/providers', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const providerName = safeString(req.body?.providerName, 100);
    const modelName = safeString(req.body?.modelName, 120);
    if (!providerName || !modelName) {
      res.status(400).json({ error: 'Provider name and model name are required.' });
      return;
    }
    const statusRaw = (safeString(req.body?.testStatus, 32) || 'not_tested') as ProviderTestStatus;
    const testStatus = VALID_PROVIDER_STATUSES.has(statusRaw) ? statusRaw : 'not_tested';
    const now = new Date().toISOString();

    const record: ProviderEvaluation = {
      id: createId('prv'),
      providerName,
      modelName,
      freeQuota: safeString(req.body?.freeQuota, 160) || 'Not tested',
      maxClipDuration: safeString(req.body?.maxClipDuration, 80) || 'Not tested',
      resolution: safeString(req.body?.resolution, 80) || 'Not tested',
      watermark: safeString(req.body?.watermark, 80) || 'Not tested',
      commercialUsePermission: safeString(req.body?.commercialUsePermission, 120) || 'Not tested',
      apiAvailability: safeString(req.body?.apiAvailability, 120) || 'Not tested',
      testStatus,
      notes: safeString(req.body?.notes, 500),
      lastVerifiedAt: testStatus === 'not_tested' ? null : now,
      createdAt: now,
      updatedAt: now,
    };

    const created = await repo.createProvider(record);
    res.status(201).json({ provider: created });
  }));

  app.patch('/api/providers/:id', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const updated = await repo.updateProvider(req.params.id, (target) => {
      const now = new Date().toISOString();
      if (req.body?.providerName !== undefined) target.providerName = safeString(req.body.providerName, 100) || target.providerName;
      if (req.body?.modelName !== undefined) target.modelName = safeString(req.body.modelName, 120) || target.modelName;
      if (req.body?.freeQuota !== undefined) target.freeQuota = safeString(req.body.freeQuota, 160) || 'Not tested';
      if (req.body?.maxClipDuration !== undefined) target.maxClipDuration = safeString(req.body.maxClipDuration, 80) || 'Not tested';
      if (req.body?.resolution !== undefined) target.resolution = safeString(req.body.resolution, 80) || 'Not tested';
      if (req.body?.watermark !== undefined) target.watermark = safeString(req.body.watermark, 80) || 'Not tested';
      if (req.body?.commercialUsePermission !== undefined) target.commercialUsePermission = safeString(req.body.commercialUsePermission, 120) || 'Not tested';
      if (req.body?.apiAvailability !== undefined) target.apiAvailability = safeString(req.body.apiAvailability, 120) || 'Not tested';
      if (req.body?.notes !== undefined) target.notes = safeString(req.body.notes, 500);
      if (req.body?.testStatus !== undefined) {
        const nextStatus = safeString(req.body.testStatus, 32) as ProviderTestStatus;
        if (VALID_PROVIDER_STATUSES.has(nextStatus)) {
          target.testStatus = nextStatus;
          target.lastVerifiedAt = nextStatus === 'not_tested' ? null : now;
        }
      }
      target.updatedAt = now;
    });

    if (!updated) {
      res.status(404).json({ error: 'Provider entry not found.' });
      return;
    }
    res.json({ provider: updated });
  }));

  app.delete('/api/providers/:id', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const removed = await repo.deleteProvider(req.params.id);
    if (!removed) {
      res.status(404).json({ error: 'Provider entry not found.' });
      return;
    }
    res.json({ deleted: true });
  }));

  app.get('/api/settings', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const settings = await repo.getSettings();
    const isAdmin = req.authSession!.user.role === 'admin';
    res.json({
      settings,
      worker: isAdmin
        ? getActiveWorkerAdapter().getConfiguration()
        : {
            ...getActiveWorkerAdapter().getConfiguration(),
            targetLabel: null,
            missingEnvVars: [],
          },
      firebase: getFirebaseConfigStatus(),
      callbackEndpoint: '/api/worker/callback',
    });
  }));

  app.get('/api/settings/media', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const settings = defaultMediaSettingsStore.load();
    const logoExists = Boolean(defaultMediaSettingsStore.getLogoFilePath());
    res.json({
      ...settings,
      logoExists,
      logoUrl: logoExists ? `/api/settings/media/logo?v=${encodeURIComponent(settings.logo.logo?.sha256.slice(0, 12) ?? '1')}` : null,
    });
  }));

  app.patch('/api/settings/media', requireAuth, requireRole('admin'), asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const updated = defaultMediaSettingsStore.update({
      subtitles: typeof body.subtitles === 'object' && body.subtitles ? body.subtitles as Record<string, unknown> : undefined,
      logo: typeof body.logo === 'object' && body.logo ? body.logo as Record<string, unknown> : undefined,
      policy: typeof body.policy === 'object' && body.policy ? body.policy as Record<string, unknown> : undefined,
    });
    const logoExists = Boolean(defaultMediaSettingsStore.getLogoFilePath());
    res.json({
      ...updated,
      logoExists,
      logoUrl: logoExists ? `/api/settings/media/logo?v=${encodeURIComponent(updated.logo.logo?.sha256.slice(0, 12) ?? '1')}` : null,
    });
  }));

  app.get('/api/settings/media/logo', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const settings = defaultMediaSettingsStore.load();
    const logoPath = defaultMediaSettingsStore.getLogoFilePath();
    if (!logoPath || !settings.logo.logo) {
      res.status(404).json({ error: 'No channel logo has been uploaded yet.' });
      return;
    }
    res.setHeader('Content-Type', settings.logo.logo.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(logoPath);
  }));

  app.post('/api/settings/media/logo', requireAuth, requireRole('admin'), asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawDataUrl = typeof body.dataUrl === 'string' ? body.dataUrl.trim() : '';
    const rawBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';
    let declaredMime = typeof body.mimeType === 'string' ? body.mimeType.trim() : '';
    const originalName = typeof body.originalName === 'string' ? body.originalName : 'channel-logo.png';

    let b64 = rawBase64;
    if (rawDataUrl) {
      const m = /^data:([^;,]+);base64,(.+)$/s.exec(rawDataUrl);
      if (!m) {
        res.status(400).json({ error: 'Invalid image payload. Expected a base64 PNG, JPEG, or WebP image.' });
        return;
      }
      declaredMime = m[1];
      b64 = m[2];
    }

    if (!b64) {
      res.status(400).json({ error: 'Missing image data. Please select a PNG, JPEG, or WebP logo file.' });
      return;
    }

    const position = body.position;
    const size = body.size;
    const opacity = body.opacity;
    const circularCrop = body.circularCrop;

    const buf = Buffer.from(b64, 'base64');
    const saved = defaultMediaSettingsStore.saveLogoBuffer({
      data: buf,
      declaredMimeType: declaredMime,
      originalName,
      position,
      size,
      opacity,
      circularCrop,
    });
    if (!saved.ok) {
      res.status(400).json({ error: saved.error });
      return;
    }

    await safeAudit(req, 'settings.media_logo.upload', {
      targetType: 'channel_logo',
      targetId: saved.settings.logo.logo?.sha256.slice(0, 12) ?? 'logo',
      metadata: {
        mimeType: saved.settings.logo.logo?.mimeType,
        sizeBytes: saved.settings.logo.logo?.sizeBytes,
      },
    });

    res.json({
      ...saved.settings,
      logoExists: true,
      logoUrl: `/api/settings/media/logo?v=${encodeURIComponent(saved.settings.logo.logo?.sha256.slice(0, 12) ?? '1')}`,
    });
  }));

  app.delete('/api/settings/media/logo', requireAuth, requireRole('admin'), asyncHandler(async (_req: Request, res: Response) => {
    const updated = defaultMediaSettingsStore.removeLogo();
    res.json({
      ...updated,
      logoExists: false,
      logoUrl: null,
    });
  }));

  app.patch('/api/settings', requireAuth, requireRole('admin'), asyncHandler(async (req: Request, res: Response) => {
    const wantPaid = req.body?.paidApiCallsEnabled === true;
    const confirmation = safeString(req.body?.adminApprovalConfirmation, 64);

    if (wantPaid && confirmation !== 'APPROVE PAID SERVICES') {
      res.status(403).json({
        error: 'Cost protection blocked enabling paid API calls. Explicit administrator approval text ("APPROVE PAID SERVICES") is required.',
      });
      return;
    }

    const updated = await repo.updateSettings((settings) => {
      if (typeof req.body?.stopOnQuotaExhaustion === 'boolean') {
        settings.stopOnQuotaExhaustion = req.body.stopOnQuotaExhaustion;
      }
      if (typeof req.body?.artifactRetentionDays === 'number') {
        settings.artifactRetentionDays = Math.min(90, Math.max(1, Math.round(req.body.artifactRetentionDays)));
      }
      if (wantPaid && confirmation === 'APPROVE PAID SERVICES') {
        settings.paidApiCallsEnabled = true;
      } else if (req.body?.paidApiCallsEnabled === false) {
        settings.paidApiCallsEnabled = false;
      }
      // Strictly keep safety guardrails locked on in Phase 1.
      settings.freeFirstOnly = true;
      settings.autoUpgradeBlocked = true;
      settings.adminApprovalRequiredForPaid = true;
      settings.singleAccountPolicyEnforced = true;
    });

    await safeAudit(req, 'settings.update', {
      targetType: 'platform_settings',
      targetId: '1',
      metadata: {
        stopOnQuotaExhaustion: updated.stopOnQuotaExhaustion,
        artifactRetentionDays: updated.artifactRetentionDays,
        paidApiCallsEnabled: updated.paidApiCallsEnabled,
      },
    });

    res.json({ settings: updated });
  }));

  app.get('/api/worker/setup-bundle', requireAuth, requireRole('admin'), (_req: Request, res: Response) => {
    res.json({
      workflowPath: '.github/workflows/engine-test-lab.yml',
      scriptPath: 'worker/run_test_lab.sh',
      sifGeneratorPath: 'worker/generate_test_sif.py',
      readmePath: 'worker/README.md',
      requiredServerEnvVars: [
        'GITHUB_TOKEN',
        'GITHUB_REPO_OWNER',
        'GITHUB_REPO_NAME',
      ],
      optionalServerEnvVars: [
        'PERSISTENCE_BACKEND',
        'DATABASE_URL',
        'PG_POOL_MAX',
        'WORKER_PROVIDER',
        'CLOUDFLARE_WORKER_URL',
        'CLOUDFLARE_WORKER_API_KEY',
        'GITHUB_WORKFLOW_FILE',
        'GITHUB_BRANCH',
        'WORKER_CALLBACK_SECRET',
        'WORKER_ENDPOINT_URL',
        'DASHBOARD_ADMIN_EMAIL',
        'DASHBOARD_ADMIN_PASSWORD',
        'DASHBOARD_ADMIN_PASSWORD_HASH',
        'DASHBOARD_SESSION_TTL_MINUTES',
        'ALLOWED_ORIGINS',
      ],
      githubRepoSecrets: [
        'WORKER_CALLBACK_URL',
        'WORKER_CALLBACK_SECRET',
      ],
    });
  });

  // ------------------------------------------------------------------
  // Production Completion Routes (strictly additive & authenticated)
  // ------------------------------------------------------------------
  app.get('/api/admin/db-diagnostics', requireAuth, requireRole('admin'), asyncHandler(async (_req: Request, res: Response) => {
    const config = getDbConfigSummary();
    const backend = repo.backend;
    const envRaw = (process.env.NODE_ENV ?? 'development').trim().toLowerCase();
    const runtimeEnvironment =
      envRaw === 'production' ? 'production' : envRaw === 'test' ? 'test' : 'development';
    const envAdmin = getEnvAdminConfig();

    let connection: 'ok' | 'failed' | 'not_applicable' = 'not_applicable';
    let latencyMs: number | null = null;
    let schemaComplete: boolean | null = null;
    let missingTables: string[] = [];
    let appliedMigrationsCount: number | null = null;
    let checkError: string | null = null;

    if (backend === 'postgres') {
      const health = await checkDbHealth();
      connection = health.ok ? 'ok' : 'failed';
      latencyMs = health.latencyMs;
      schemaComplete = health.ok ? health.schemaComplete : false;
      missingTables = health.missingTables;
      appliedMigrationsCount = health.ok ? health.appliedMigrations.length : null;
      checkError = health.error;
    }

    const last = getLastDbErrorStatus();
    res.json({
      checkedAt: new Date().toISOString(),
      runtimeEnvironment,
      persistenceBackend: backend,
      databaseConfigured: config.databaseConfigured,
      databaseUrlValid: config.databaseUrlValid,
      databaseSslEnabled: config.databaseSslEnabled,
      databaseUrlError: config.databaseUrlError,
      connection,
      latencyMs,
      schemaComplete,
      missingTables,
      appliedMigrationsCount,
      checkError,
      lastDbErrorCode: last.lastDbErrorCode,
      lastDbErrorMessage: last.lastDbErrorMessage,
      lastDbErrorAt: last.lastDbErrorAt,
      lastDbOkAt: last.lastDbOkAt,
      envAdminConfigured: envAdmin.configured,
    });
  }));

  app.get('/api/admin/export-state', requireAuth, requireRole('admin'), asyncHandler(async (req: Request, res: Response) => {
    const includeHashes =
      req.query.includePasswordHashes === 'true' &&
      constantTimeEqual(String(req.headers['x-confirm-export'] ?? ''), 'EXPORT_STATE_BACKUP');
    const [users, jobs, artifacts, providers, settings, lastTestReport, auditLogs] = await Promise.all([
      repo.listUsers(),
      repo.listJobs(),
      repo.listArtifacts(),
      repo.listProviders(),
      repo.getSettings(),
      repo.getLastTestReport(),
      repo.listAuditLogs(200),
    ]);
    await safeAudit(req, 'admin.export_state', {
      targetType: 'platform_state',
      metadata: {
        backend: repo.backend,
        includePasswordHashes: includeHashes,
        userCount: users.length,
        jobCount: jobs.length,
        artifactCount: artifacts.length,
      },
    });
    res.setHeader('Content-Disposition', `attachment; filename="frameforge-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json({
      exportedAt: new Date().toISOString(),
      sourceBackend: repo.backend,
      version: 2,
      passwordHashesIncluded: includeHashes,
      sessionsExcludedForSecurity: true,
      users: users.map((u) =>
        includeHashes
          ? u
          : { id: u.id, email: u.email, role: u.role, createdAt: u.createdAt, updatedAt: u.updatedAt },
      ),
      jobs,
      artifacts,
      providers,
      settings,
      lastTestReport,
      auditLogs,
    });
  }));

  app.get('/api/security/audit', requireAuth, requireRole('admin'), (_req: Request, res: Response) => {
    const envAdmin = getEnvAdminConfig();
    const cfCfg = activeCloudflareAdapter.getConfiguration();
    const storageProviders = listStorageProviders();
    const cloudinaryConfigured = storageProviders.some((s) => s.provider === 'cloudinary' && s.configured);
    const facebookOAuthConfigured = isMetaOAuthConfigured();
    const youtubeOAuthConfigured = isYouTubeOAuthConfigured();
    res.json({
      checkedAt: new Date().toISOString(),
      persistenceBackend: repo.backend,
      checks: {
        envAdminConfigured: envAdmin.configured,
        envAdminUsesScryptHash: Boolean(envAdmin.passwordHash),
        databaseUrlConfigured: Boolean((process.env.DATABASE_URL ?? '').trim()),
        cloudflareConfigured: cfCfg.configured,
        callbackSecretConfigured: Boolean((process.env.WORKER_CALLBACK_SECRET ?? '').trim()),
        geminiKeyConfigured: Boolean(normalizeGeminiApiKey(process.env.GEMINI_API_KEY)),
        durableStorageConfigured: cloudinaryConfigured,
        cloudinaryConfigured,
        facebookOAuthConfigured,
        youtubeOAuthConfigured,
        allowedOriginsConfigured: Boolean((process.env.ALLOWED_ORIGINS ?? '').trim()),
        csrfProtectionEnforced: true,
        rbacEnforced: true,
        ownershipChecksEnforced: true,
        loginRateLimitActive: true,
        mutatingRateLimitActive: true,
        httpOnlySessionCookies: true,
        zeroSecretsReturnedInApi: true,
      },
      warnings: [
        ...(!envAdmin.passwordHash && envAdmin.configured
          ? ['Prefer DASHBOARD_ADMIN_PASSWORD_HASH (scrypt) instead of plaintext DASHBOARD_ADMIN_PASSWORD.']
          : []),
        ...(repo.backend === 'file'
          ? ['PERSISTENCE_BACKEND is currently "file" (ephemeral on Render Free). Activate "postgres" only after Neon schema verification and validated state migration.']
          : []),
        ...(!cloudinaryConfigured
          ? ['Cloudinary durable media storage is not configured yet (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET).']
          : []),
        ...(!facebookOAuthConfigured
          ? ['Meta OAuth for Facebook Page publishing is not configured yet (META_APP_ID, META_APP_SECRET).']
          : []),
        ...(!youtubeOAuthConfigured
          ? ['YouTube OAuth 2.0 is not configured yet (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET).']
          : []),
      ],
    });
  });

  app.get('/api/storage/providers', requireAuth, (_req: Request, res: Response) => {
    res.json({
      requestedProvider: getRequestedStorageProvider(),
      providers: listStorageProviders(),
      autoDeletionEnabled: false,
      note: 'Media binaries are stored in external object storage, never in PostgreSQL. User assets are never automatically deleted.',
    });
  });

  app.post('/api/storage/cloudinary/smoke-test', requireAuth, requireRole('admin'), asyncHandler(async (req: Request, res: Response) => {
    // Strictly read configuration from server-side environment variables; ignore any request body fields.
    const report = await activeCloudinaryAdapter.runSmokeTest();
    await safeAudit(req, 'storage.cloudinary.smoke_test', {
      targetType: 'storage_provider',
      targetId: 'cloudinary',
      metadata: {
        ok: report.ok,
        allEnvVarsConfigured: report.configuration.allEnvVarsConfigured,
        uploadOk: report.upload.ok,
        retrievalOk: report.retrieval.ok,
        checksumMatched: report.retrieval.checksumMatched,
        cleanupOk: report.cleanup.ok,
        cleanupDeleted: report.cleanup.deleted,
      },
    });
    if (!report.configuration.allEnvVarsConfigured) {
      res.status(409).json(report);
      return;
    }
    if (!report.ok) {
      res.status(502).json(report);
      return;
    }
    res.status(200).json(report);
  }));

  app.get('/api/gemini/diagnostics', requireAuth, (_req: Request, res: Response) => {
    res.json(getGeminiDiagnostics());
  });

  app.post('/api/gemini/smoke-test', requireAuth, requireRole('admin'), asyncHandler(async (req: Request, res: Response) => {
    // Strictly read GEMINI_API_KEY from server-side environment variables; ignore any request body fields.
    const report = options.geminiSmokeTestOverride
      ? await options.geminiSmokeTestOverride()
      : await runGeminiSmokeTest();
    await safeAudit(req, 'gemini.smoke_test', {
      targetType: 'ai_provider',
      targetId: 'gemini',
      metadata: {
        ok: report.ok,
        configured: report.diagnostics.configured,
        lengthValid: report.diagnostics.lengthValid,
        textOk: report.textTest.ok,
        textErrorCategory: report.textTest.errorCategory,
        ttsOk: report.ttsTest.ok,
        ttsErrorCategory: report.ttsTest.errorCategory,
      },
    });
    if (!report.diagnostics.configured || !report.diagnostics.lengthValid) {
      res.status(409).json(report);
      return;
    }
    if (!report.ok) {
      res.status(502).json(report);
      return;
    }
    res.status(200).json(report);
  }));

  app.get('/api/capacity/estimate', requireAuth, (req: Request, res: Response) => {
    const report = calculateMonthlyCapacity({
      episodes2dPerMonth: req.query.episodes ? Number(req.query.episodes) : 30,
      episodeDurationMinutes: req.query.durationMinutes ? Number(req.query.durationMinutes) : 10,
      cinematicVideosPerMonth: req.query.cinematicVideos ? Number(req.query.cinematicVideos) : 10,
    });
    res.json(report);
  });

  app.get('/api/capacity/cinematic', requireAuth, (req: Request, res: Response) => {
    const report = calculateCinematicMonthlyCapacity({
      episodesPerMonth: req.query.episodes ? Number(req.query.episodes) : 30,
      episodeDurationMinutes: req.query.durationMinutes ? Number(req.query.durationMinutes) : 10,
      shotsPer10MinEpisode: req.query.shotsPer10Min ? Number(req.query.shotsPer10Min) : 80,
      avgImageSizeKb: req.query.avgImageKb ? Number(req.query.avgImageKb) : 380,
    });
    res.json(report);
  });

  app.get('/api/cinematic/movement-profiles', requireAuth, (_req: Request, res: Response) => {
    res.json({
      profiles: listMovementProfiles(),
      parallaxNote: 'Flat single images use honest Ken Burns motion; true layered parallax activates only when >= 2 separate layer PNGs/masks are supplied.',
    });
  });

  app.get('/api/tts/profiles', requireAuth, (_req: Request, res: Response) => {
    res.json({
      architecture: 'mithi-only',
      geminiTtsEnabled: false,
      providers: ['mithi-v2-flash', 'mithi-tiny'],
      configured: Boolean(
        (process.env.VOICE_MITHI_V2_FLASH_DIR ?? '').trim() ||
          (process.env.VOICE_MITHI_TINY_DIR ?? process.env.VOICE_MITHI_MODEL_DIR ?? '').trim() ||
          (process.env.VOICE_KAGGLE_WORKER_URL ?? '').trim() ||
          (process.env.VOICE_COLAB_WORKER_URL ?? '').trim() ||
          (process.env.VOICE_CPU_WORKER_URL ?? '').trim(),
      ),
      defaultLanguage: BANGLA_DEFAULT_LANGUAGE,
      defaultLanguageByMode: DEFAULT_VOICE_LANGUAGE_BY_MODE,
      supportedLanguages: listSupportedVoiceLanguages(),
      supportedVoices: [...SUPPORTED_GEMINI_VOICES],
      defaultNarratorVoice: 'siddhant',
      equalQualityPolicy: true,
      humanListeningRequired: true,
      models: {
        bengaliPrimary: 'Oomni/mithi-v2-flash',
        englishPrimary: 'Oomni/mithi-tiny',
        standard: 'Oomni/mithi-tiny',
        expressive: 'Oomni/mithi-v2-flash',
      },
      profiles: BANGLA_VOICE_PROFILES,
      banglaProfiles: BANGLA_VOICE_PROFILES,
      englishProfiles: ENGLISH_DELIVERY_PROFILES,
    });
  });

  app.get('/api/voice/status', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const snapshot = await activeVoiceManager.getStatus(activeSpeechifyOptions);
    if (req.authSession?.user.role === 'admin') {
      snapshot.fallbackDiagnostics = getVoiceFallbackDiagnostics(50);
    }
    res.json(snapshot);
  }));

  app.get('/api/admin/voice-diagnostics', requireAuth, requireRole('admin'), asyncHandler(async (_req: Request, res: Response) => {
    const readiness = await activeVoiceManager.checkReadiness(activeSpeechifyOptions);
    res.json({
      checkedAt: new Date().toISOString(),
      readiness: {
        ready: readiness.ready,
        mithiHealthy: readiness.mithiHealthy,
        speechifyHealthy: readiness.speechifyHealthy,
        mithiReason: readiness.mithiReason,
        speechifyReason: readiness.speechifyReason,
      },
      diagnostics: getVoiceFallbackDiagnostics(100),
    });
  }));

  app.get('/api/debug/speechify', requireAuth, requireRole('admin'), asyncHandler(async (_req: Request, res: Response) => {
    const report = await runSpeechifyDebugCheck(activeSpeechifyOptions);
    res.json(report);
  }));

  app.patch('/api/voice/settings', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

    const patch: Parameters<VoiceAutomationManager['updateSettings']>[0] = {};
    if (typeof body.preferredProvider === 'string' && body.preferredProvider.trim()) {
      const candidateProvider = safeString(body.preferredProvider, 48);
      if (candidateProvider === 'gemini-tts') {
        res.status(400).json({
          error:
            'Gemini TTS has been permanently removed from FrameForge voice generation. Use auto, mithi-v2-flash, mithi-tiny, or speechify.',
        });
        return;
      }
      patch.preferredProvider = candidateProvider;
    }
    if (typeof body.speechifyModel === 'string' && body.speechifyModel.trim()) {
      const m = safeString(body.speechifyModel, 48);
      if (m !== 'simba-3.5' && m !== 'simba-english' && m !== 'simba-multilingual') {
        res.status(400).json({
          error: 'Invalid speechifyModel. Use simba-3.5, simba-english, or simba-multilingual.',
        });
        return;
      }
      patch.speechifyModel = m;
    }
    if (typeof body.speechifyLanguage === 'string' && body.speechifyLanguage.trim()) {
      const lang = safeString(body.speechifyLanguage, 16);
      if (lang !== 'bn-BD' && lang !== 'bn') {
        res.status(400).json({
          error: 'Invalid speechifyLanguage. Use bn-BD or bn.',
        });
        return;
      }
      patch.speechifyLanguage = lang;
    }
    if (body.defaultCartoonLanguage === 'bn-BD' || body.defaultCartoonLanguage === 'en-US') {
      patch.defaultCartoonLanguage = body.defaultCartoonLanguage;
    }
    if (body.defaultCinematicLanguage === 'bn-BD' || body.defaultCinematicLanguage === 'en-US') {
      patch.defaultCinematicLanguage = body.defaultCinematicLanguage;
    }
    if (
      body.gpuPolicy === 'prefer_cpu_for_mithi' ||
      body.gpuPolicy === 'prefer_gpu_when_healthy' ||
      body.gpuPolicy === 'cpu_only'
    ) {
      patch.gpuPolicy = body.gpuPolicy;
    }
    if (body.defaultVoices && typeof body.defaultVoices === 'object') {
      const dv = body.defaultVoices as Record<string, unknown>;
      patch.defaultVoices = {
        female: safeString(dv.female, 32) || 'charvi',
        male: safeString(dv.male, 32) || 'satvik',
        narrator: safeString(dv.narrator, 32) || 'siddhant',
      };
    }

    const adminOnlyFieldsRequested =
      typeof body.dailyFreeMinuteCap === 'number' ||
      typeof body.monthlyFreeMinuteCap === 'number' ||
      typeof body.allowCrossModelMithiFallback === 'boolean' ||
      typeof body.allowGeminiOptionalFallback === 'boolean' ||
      typeof body.pauseWhenCapacityUnavailable === 'boolean';

    if (adminOnlyFieldsRequested && user.role !== 'admin') {
      res.status(403).json({
        error: 'Administrator role required to alter voice quota caps or fallback guardrails.',
      });
      return;
    }

    if (body.allowGeminiOptionalFallback === true) {
      res.status(400).json({
        error: 'Gemini TTS fallback is permanently disabled in FrameForge Mithi-only voice architecture.',
      });
      return;
    }

    if (typeof body.dailyFreeMinuteCap === 'number') {
      patch.dailyFreeMinuteCap = body.dailyFreeMinuteCap;
    }
    if (typeof body.monthlyFreeMinuteCap === 'number') {
      patch.monthlyFreeMinuteCap = body.monthlyFreeMinuteCap;
    }
    if (typeof body.allowCrossModelMithiFallback === 'boolean') {
      patch.allowCrossModelMithiFallback = body.allowCrossModelMithiFallback;
    }
    if (typeof body.pauseWhenCapacityUnavailable === 'boolean') {
      patch.pauseWhenCapacityUnavailable = body.pauseWhenCapacityUnavailable;
    }

    const updated = await activeVoiceManager.updateSettings(patch, user.id);
    await safeAudit(req, 'voice.settings.update', {
      targetType: 'voice_settings',
      targetId: 'global',
      metadata: { preferredProvider: updated.preferredProvider, gpuPolicy: updated.gpuPolicy },
    });
    const status = await activeVoiceManager.getStatus();
    res.json(status);
  }));

  app.post('/api/voice/workers/check', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const workers = await activeVoiceManager.probeWorkers();
    await safeAudit(req, 'voice.workers.check', {
      targetType: 'voice_workers',
      metadata: {
        healthyCount: workers.filter((w) => w.healthy).length,
        total: workers.length,
      },
    });
    res.json({ workers, checkedAt: new Date().toISOString() });
  }));

  app.get('/api/voice/jobs', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const jobs = await activeVoiceManager.store.listJobs(30);
    res.json({ jobs });
  }));

  app.get('/api/voice/jobs/:id', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const job = await activeVoiceManager.store.getJobById(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Voice job not found.' });
      return;
    }
    res.json({ job });
  }));

  app.post('/api/voice/jobs/resume-paused', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const voiceSummary = await activeVoiceManager.resumePausedBnJobs({
      cacheDirResolver: (episodeId) => path.join(ARTIFACTS_DIR, 'voice_cache', episodeId),
      speechifyOptionsOverride: activeSpeechifyOptions,
    });
    const pipelineSummary = await defaultPipelineEngine.resumePausedVoiceRunsAutomatically({
      speechifyOptionsOverride: activeSpeechifyOptions,
    });
    await safeAudit(req, 'voice.jobs.resume_paused', {
      targetType: 'voice_jobs',
      metadata: {
        resumedVoiceJobs: voiceSummary.resumed,
        completedVoiceJobs: voiceSummary.completed,
        resumedPipelineRuns: pipelineSummary.resumedRunIds.length,
      },
    });
    res.json({
      voiceJobs: voiceSummary,
      pipelineRuns: pipelineSummary,
    });
  }));

  app.post('/api/voice/jobs/:id/resume', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const existing = await activeVoiceManager.store.getJobById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Voice job not found.' });
      return;
    }
    const resumed = await activeVoiceManager.resumeVoiceJob(existing.voiceJobId, {
      cacheDir: path.join(ARTIFACTS_DIR, 'voice_cache', existing.episodeId),
      speechifyOptionsOverride: activeSpeechifyOptions,
    });
    await safeAudit(req, 'voice.job.resume', {
      targetType: 'voice_job',
      targetId: existing.voiceJobId,
      metadata: { status: resumed?.status ?? 'unknown' },
    });
    res.json({ job: resumed });
  }));

  app.get('/api/voice/profiles', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const profiles = await activeVoiceManager.profileStore.listProfiles();
    res.json({ profiles });
  }));

  app.put('/api/voice/profiles', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = safeString(body.name, 120);
    const defaultVoiceId = safeString(body.defaultVoiceId, 64);
    if (!name || !defaultVoiceId) {
      res.status(400).json({ error: 'name and defaultVoiceId are required.' });
      return;
    }
    const pronunciationMap: Record<string, string> = {};
    if (body.pronunciationMap && typeof body.pronunciationMap === 'object' && !Array.isArray(body.pronunciationMap)) {
      for (const [k, v] of Object.entries(body.pronunciationMap as Record<string, unknown>)) {
        const cleanK = safeString(k, 80);
        const cleanV = safeString(v, 120);
        if (cleanK && cleanV) pronunciationMap[cleanK] = cleanV;
      }
    }
    const saved = await activeVoiceManager.profileStore.upsertProfile({
      profileId: safeString(body.profileId, 120) || undefined,
      characterId: safeString(body.characterId, 120) || null,
      characterProfileId: safeString(body.characterProfileId, 120) || null,
      name,
      defaultVoiceId,
      pitchSemitones: typeof body.pitchSemitones === 'number' ? body.pitchSemitones : undefined,
      speakingSpeed: typeof body.speakingSpeed === 'number' ? body.speakingSpeed : undefined,
      pronunciationMap,
      deliveryNotes: safeString(body.deliveryNotes, 240),
    });
    await safeAudit(req, 'voice.profile.upsert', {
      targetType: 'voice_profile',
      targetId: saved.profileId,
      metadata: { defaultVoiceId: saved.defaultVoiceId, pitchSemitones: saved.pitchSemitones, speakingSpeed: saved.speakingSpeed },
    });
    res.json({ profile: saved });
  }));

  app.get('/api/voice/quality-test/latest', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    res.json({ report: loadLatestVoiceQualityReport() });
  }));

  app.post('/api/voice/quality-test', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const report = await runVoiceQualityTest();
    await safeAudit(req, 'voice.quality_test.run', {
      targetType: 'voice_quality_test',
      metadata: {
        workerReachable: report.workerReachable,
        succeededCount: report.succeededCount,
        totalExpected: report.totalExpected,
      },
    });
    res.json({ report });
  }));

  app.get('/api/voice/quality-test/audio/:filename', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const filename = safeString(req.params.filename, 120);
    if (!filename || !/^[0-9a-zA-Z_-]+\.wav$/.test(filename)) {
      res.status(400).json({ error: 'Invalid audio sample filename.' });
      return;
    }
    const baseDir = path.resolve(getDefaultVoiceQualityDir());
    const target = path.resolve(baseDir, filename);
    if (!target.startsWith(baseDir + path.sep) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'Voice quality sample not found.' });
      return;
    }
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(target);
  }));

  // ------------------------------------------------------------------
  // Speechify Bangladeshi Bangla TTS (server-side proxy only)
  // ------------------------------------------------------------------
  app.get('/api/voices/bangla', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    try {
      const includeAll = String(req.query.all ?? '').toLowerCase() === 'true';
      const usagePromise = getSpeechifyUsageStatus(activeSpeechifyOptions);
      if (includeAll) {
        const [allVoices, usage] = await Promise.all([
          fetchAllSpeechifyVoices(activeSpeechifyOptions),
          usagePromise,
        ]);
        const split = splitBanglaVoices(allVoices);
        res.json({
          male: split.male,
          female: split.female,
          voices: allVoices,
          usage,
        });
        return;
      }
      const [split, usage] = await Promise.all([
        fetchSpeechifyBanglaVoicesSplit(activeSpeechifyOptions),
        usagePromise,
      ]);
      res.json({
        male: split.male,
        female: split.female,
        voices: split.voices,
        usage,
      });
    } catch (err) {
      if (err instanceof SpeechifyError) {
        res.status(err.statusCode).json({
          error: err.message,
          code: err.code,
          retryable: err.retryable,
          ...(err.usage ? { usage: err.usage } : {}),
        });
        return;
      }
      res.status(502).json({
        error: 'Failed to load Bangla voices from Speechify.',
        code: 'speechify_upstream_error',
        retryable: true,
      });
    }
  }));

  app.get('/api/voices/all', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    try {
      const [voices, usage] = await Promise.all([
        fetchAllSpeechifyVoices(activeSpeechifyOptions),
        getSpeechifyUsageStatus(activeSpeechifyOptions),
      ]);
      const countsByLocale: Record<string, number> = {};
      for (const v of voices) {
        countsByLocale[v.locale] = (countsByLocale[v.locale] ?? 0) + 1;
      }
      res.json({ totalVoiceCount: voices.length, countsByLocale, voices, usage });
    } catch (err) {
      if (err instanceof SpeechifyError) {
        res.status(err.statusCode).json({
          error: err.message,
          code: err.code,
          retryable: err.retryable,
          ...(err.usage ? { usage: err.usage } : {}),
        });
        return;
      }
      res.status(502).json({
        error: 'Failed to load voices from Speechify.',
        code: 'speechify_upstream_error',
        retryable: true,
      });
    }
  }));

  app.get('/api/voices/bangla/usage', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const usage = await getSpeechifyUsageStatus(activeSpeechifyOptions);
    res.json({ usage });
  }));

  // ------------------------------------------------------------------
  // Bangla Pronunciation Dictionary (audio-only speech overrides)
  // ------------------------------------------------------------------
  app.get('/api/voices/pronunciation', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const entries = await listPronunciationEntries({
      filePath: activeSpeechifyOptions.pronunciationFilePath,
      usePostgresOverride: activeSpeechifyOptions.usePostgresOverride,
    });
    res.json({ entries });
  }));

  app.post(
    '/api/voices/pronunciation',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const sourceWord = safeString(body.sourceWord, 120).trim();
      const spokenReplacement = safeString(body.spokenReplacement, 200).trim();
      if (!sourceWord || !spokenReplacement) {
        res.status(400).json({ error: 'Both sourceWord and spokenReplacement are required.' });
        return;
      }
      const entry = await upsertPronunciationEntry(
        {
          id: typeof body.id === 'string' ? safeString(body.id, 120).trim() || undefined : undefined,
          ownerUserId: req.authSession!.user.id,
          sourceWord,
          spokenReplacement,
          matchCase: Boolean(body.matchCase),
          enabled: body.enabled !== false,
        },
        {
          filePath: activeSpeechifyOptions.pronunciationFilePath,
          usePostgresOverride: activeSpeechifyOptions.usePostgresOverride,
        },
      );
      await safeAudit(req, 'voice.pronunciation.upsert', {
        targetType: 'bangla_pronunciation',
        targetId: entry.id,
        metadata: { sourceWord: entry.sourceWord, spokenReplacement: entry.spokenReplacement },
      });
      res.status(201).json({ entry });
    }),
  );

  app.delete(
    '/api/voices/pronunciation/:id',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const id = safeString(req.params.id, 120).trim();
      const deleted = await deletePronunciationEntry(id, {
        filePath: activeSpeechifyOptions.pronunciationFilePath,
        usePostgresOverride: activeSpeechifyOptions.usePostgresOverride,
      });
      if (!deleted) {
        res.status(404).json({ error: 'Pronunciation entry not found.' });
        return;
      }
      await safeAudit(req, 'voice.pronunciation.delete', {
        targetType: 'bangla_pronunciation',
        targetId: id,
      });
      res.json({ ok: true });
    }),
  );

  app.post('/api/tts/character-line', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const text = safeString(body.text, 5000).trim();
    const characterId = safeString(body.characterId, 120).trim();
    if (!text || !characterId) {
      res.status(400).json({
        error: 'Both text and characterId are required.',
        code: 'invalid_input',
        retryable: false,
      });
      return;
    }

    const character = await activeCharacterStore.getProfileById(characterId);
    if (!character) {
      res.status(404).json({
        error: `Character "${characterId}" not found.`,
        code: 'character_not_found',
        retryable: false,
      });
      return;
    }

    const user = req.authSession!.user;
    if (user.role !== 'admin' && character.ownerUserId !== user.id) {
      res.status(403).json({
        error: 'Forbidden.',
        code: 'forbidden',
        retryable: false,
      });
      return;
    }

    const requestedVoiceOverride = safeString(body.voiceId, 128).trim();
    const speed =
      typeof body.speed === 'number' && Number.isFinite(body.speed)
        ? clampSpeechifySpeed(body.speed)
        : clampSpeechifySpeed(character.speechifySpeed ?? 0.95);
    let pitch =
      typeof body.pitch === 'number' && Number.isFinite(body.pitch)
        ? clampSpeechifyPitch(body.pitch)
        : clampSpeechifyPitch(character.speechifyPitch ?? 0);

    let resolvedVoiceId = requestedVoiceOverride || (character.speechifyVoiceId ?? '').trim();
    let autoAssigned = false;

    try {
      const voiceSettings = await activeVoiceManager.getSettings();
      if (!resolvedVoiceId) {
        const allVoices = await fetchAllSpeechifyVoices(activeSpeechifyOptions);
        if (allVoices.length === 0) {
          res.status(502).json({
            error: 'Speechify returned no voices for this API key.',
            code: 'no_bangla_voices',
            retryable: true,
          });
          return;
        }
        const targetGender = inferCharacterGender(character);
        const existingProfiles = await activeCharacterStore.listProfiles(character.ownerUserId, user.role === 'admin');
        const usedByOthers = existingProfiles
          .filter((p) => p.id !== character.id && p.speechifyVoiceId)
          .map((p) => p.speechifyVoiceId as string);
        const resolved = await resolveSpeechifyVoiceForCharacter({
          allVoices,
          targetGender,
          avoidVoiceIds: usedByOthers,
          model: voiceSettings.speechifyModel,
          language: voiceSettings.speechifyLanguage,
          options: activeSpeechifyOptions,
        });
        if (resolved.note) {
          console.warn(`[voice-fallback] ${resolved.note}`);
        }
        resolvedVoiceId = resolved.voiceId;
        if (resolved.raisedPitchFallback) {
          pitch = Math.max(pitch, resolved.suggestedPitch);
        }
        autoAssigned = true;
        await activeCharacterStore.updateVoiceSettings(character.id, {
          gender: character.gender ?? (targetGender === 'male' ? 'boy' : 'girl'),
          speechifyVoiceId: resolvedVoiceId,
          speechifySpeed: speed,
          speechifyPitch: pitch,
        });
      }

      const result = await synthesizeWithSpeechify(
        {
          text,
          voiceId: resolvedVoiceId,
          speed,
          pitch,
          model: voiceSettings.speechifyModel,
          language: voiceSettings.speechifyLanguage,
        },
        activeSpeechifyOptions,
      );

      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-TTS-Provider', 'speechify');
      res.setHeader('X-TTS-Model', result.modelUsed);
      res.setHeader('X-TTS-Voice-Id', result.voiceId);
      res.setHeader('X-TTS-Speed', String(result.speed));
      res.setHeader('X-TTS-Language', result.languageUsed);
      res.setHeader('X-TTS-Cache-Hit', result.cached ? 'true' : 'false');
      res.setHeader('X-TTS-Chunks', String(result.chunkCount));
      res.setHeader('X-TTS-Auto-Assigned', autoAssigned ? 'true' : 'false');
      res.setHeader('X-TTS-Usage-Used', String(result.usage.charactersUsed));
      res.setHeader('X-TTS-Usage-Warning', result.usage.warning ? 'true' : 'false');
      res.setHeader('X-TTS-Usage-Blocked', result.usage.blocked ? 'true' : 'false');
      res.setHeader('X-TTS-Usage-Limit', String(result.usage.hardLimit));
      res.status(200).send(result.audioBuffer);
    } catch (err) {
      if (err instanceof SpeechifyError) {
        res.status(err.statusCode).json({
          error: err.message,
          code: err.code,
          retryable: err.retryable,
          ...(err.usage ? { usage: err.usage } : {}),
        });
        return;
      }
      recordVoiceFallbackDiagnostic({
        source: 'tts_route',
        episodeId: null,
        voiceJobId: null,
        segmentId: null,
        characterId: character.id,
        characterName: character.name,
        language: 'bn-BD',
        primaryProvider: 'speechify',
        fallbackProvider: 'speechify',
        reason: 'Direct character line synthesis failed.',
        mithiHealthy: false,
        mithiLatencyMs: null,
        speechifySucceeded: false,
        speechifyError: err instanceof Error ? err.message : String(err),
      });
      res.status(502).json({
        error: USER_SAFE_VOICE_ERROR,
        code: 'speechify_upstream_error',
        retryable: true,
      });
    }
  }));

  app.post('/api/tts/test', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const savedSettings = await activeVoiceManager.getSettings();
    const rawProvider = String(body.provider ?? 'auto').trim().toLowerCase();
    const provider =
      rawProvider === 'speechify'
        ? 'speechify'
        : rawProvider === 'mithi' || rawProvider === 'mithi-v2-flash'
          ? 'mithi'
          : 'auto';
    const rawModel = String(body.model ?? savedSettings.speechifyModel ?? 'simba-3.5').trim();
    const model =
      rawModel === 'simba-3.5' || rawModel === 'simba-english' || rawModel === 'simba-multilingual'
        ? rawModel
        : savedSettings.speechifyModel;
    const rawLanguage = String(body.language ?? savedSettings.speechifyLanguage ?? 'bn-BD').trim();
    const language = rawLanguage === 'bn' || rawLanguage === 'bn-BD' ? rawLanguage : savedSettings.speechifyLanguage;
    const voiceId = typeof body.voiceId === 'string' ? body.voiceId.trim() : '';
    const text = typeof body.text === 'string' ? body.text.trim() : '';

    if (!text) {
      res.status(400).json({
        ok: false,
        providerUsed: provider,
        model,
        voiceId,
        language,
        statusCode: 400,
        responseTimeMs: 0,
        error: 'Test text cannot be empty.',
      });
      return;
    }

    const sendTestAudio = (payload: {
      providerUsed: string;
      model: string;
      voiceId: string;
      language: string;
      statusCode: number;
      responseTimeMs: number;
      contentType: string;
      audioBuffer: Buffer;
      fallbackNote?: string | null;
    }) => {
      res.setHeader('Content-Type', payload.contentType);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-TTS-Provider', payload.providerUsed);
      res.setHeader('X-TTS-Model', payload.model);
      res.setHeader('X-TTS-Voice-Id', payload.voiceId);
      res.setHeader('X-TTS-Language', payload.language);
      res.setHeader('X-TTS-Status', String(payload.statusCode));
      res.setHeader('X-TTS-Response-Time-Ms', String(payload.responseTimeMs));
      if (payload.fallbackNote) {
        res.setHeader('X-TTS-Fallback-Note', encodeURIComponent(payload.fallbackNote.slice(0, 400)));
      }
      res.status(200).send(payload.audioBuffer);
    };

    if (provider === 'speechify') {
      const result = await runSpeechifyDirectTest(
        { text, voiceId, language, model },
        activeSpeechifyOptions,
      );
      if (result.ok) {
        sendTestAudio(result);
        return;
      }
      res.status(result.statusCode >= 400 && result.statusCode <= 599 ? result.statusCode : 502).json(result);
      return;
    }

    if (provider === 'mithi') {
      const mithiRes = await activeVoiceManager.testMithiSynthesis({ text, language, voiceId });
      if (mithiRes.ok) {
        sendTestAudio(mithiRes);
        return;
      }
      res.status(mithiRes.statusCode >= 400 && mithiRes.statusCode <= 599 ? mithiRes.statusCode : 502).json(mithiRes);
      return;
    }

    // Auto fallback: try Mithi first (5s health timeout), then Speechify with selected model/language/voiceId
    const totalStart = Date.now();
    const mithiRes = await activeVoiceManager.testMithiSynthesis({ text, language, voiceId });
    if (mithiRes.ok) {
      sendTestAudio(mithiRes);
      return;
    }

    let resolvedVoiceId = voiceId;
    if (!resolvedVoiceId) {
      try {
        const voices = await fetchAllSpeechifyVoices(activeSpeechifyOptions);
        resolvedVoiceId = voices[0]?.id ?? '';
      } catch (err) {
        const totalMs = Math.max(1, Date.now() - totalStart);
        res.status(502).json({
          ok: false,
          providerUsed: 'speechify',
          model,
          voiceId: '',
          language,
          statusCode: 502,
          responseTimeMs: totalMs,
          error: `Mithi failed (${mithiRes.error}). Speechify voice lookup failed (${err instanceof Error ? err.message : String(err)}).`,
        });
        return;
      }
    }

    const spRes = await runSpeechifyDirectTest(
      { text, voiceId: resolvedVoiceId, language, model },
      activeSpeechifyOptions,
    );
    const totalMs = Math.max(1, Date.now() - totalStart);
    if (spRes.ok) {
      sendTestAudio({
        ...spRes,
        responseTimeMs: totalMs,
        fallbackNote: `Mithi unavailable (${mithiRes.error}); fell back to Speechify.`,
      });
      return;
    }
    res.status(spRes.statusCode >= 400 && spRes.statusCode <= 599 ? spRes.statusCode : 502).json({
      ...spRes,
      responseTimeMs: totalMs,
      error: `Mithi failed: ${mithiRes.error} | Speechify failed (HTTP ${spRes.statusCode}): ${spRes.error}`,
    });
  }));

  app.get('/api/orchestration/queue', requireAuth, (_req: Request, res: Response) => {
    res.json({
      queue: defaultOrchestrationQueue.getSnapshot(),
    });
  });

  app.post('/api/engines/2d/plan', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const prompt = safeString(req.body?.prompt, 1200);
    if (!prompt) {
      res.status(400).json({ error: 'Story prompt is required.' });
      return;
    }
    try {
      const language = normalizeVoiceLanguage(safeString(req.body?.language, 16), '2d_cartoon');
      const manifest = await planCartoonEpisodeWithAi({
        prompt,
        genre: safeString(req.body?.genre, 60) || undefined,
        audience: safeString(req.body?.audience, 60) || undefined,
        language,
        targetDurationSeconds: typeof req.body?.targetDurationSeconds === 'number' ? req.body.targetDurationSeconds : 600,
        sceneCount: typeof req.body?.sceneCount === 'number' ? req.body.sceneCount : undefined,
        width: typeof req.body?.width === 'number' ? Math.min(1920, Math.max(320, Math.round(req.body.width))) : 1280,
        height: typeof req.body?.height === 'number' ? Math.min(1080, Math.max(180, Math.round(req.body.height))) : 720,
        fps: typeof req.body?.fps === 'number' ? Math.min(30, Math.max(12, Math.round(req.body.fps))) : 24,
      });
      await safeAudit(req, 'engine.2d.plan', {
        targetType: 'episode_manifest',
        targetId: manifest.id,
        metadata: { sceneCount: manifest.scenes.length, targetDurationSeconds: manifest.targetDurationSeconds, language },
      });
      res.status(201).json({ manifest });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to plan 2D episode.';
      res.status(502).json({ error: msg });
    }
  }));

  app.post('/api/engines/2d/compile-scene', requireAuth, requireRole('admin', 'operator'), (req: Request, res: Response) => {
    const scene = req.body?.scene as SceneSpec | undefined;
    const characters = req.body?.characters as CharacterDesign[] | undefined;
    if (!scene || !Array.isArray(characters) || characters.length === 0) {
      res.status(400).json({ error: 'Valid scene object and non-empty characters array are required.' });
      return;
    }
    const width = typeof req.body?.width === 'number' ? Math.min(1920, Math.max(320, Math.round(req.body.width))) : 1280;
    const height = typeof req.body?.height === 'number' ? Math.min(1080, Math.max(180, Math.round(req.body.height))) : 720;
    const fps = typeof req.body?.fps === 'number' ? Math.min(30, Math.max(12, Math.round(req.body.fps))) : 24;
    const sifXml = compileSceneToSynfigXml(scene, characters, { width, height, fps });
    res.json({ ok: true, sceneId: scene.id, bytes: Buffer.byteLength(sifXml, 'utf-8'), sifXml });
  });

  app.post('/api/engines/2d/lip-sync', requireAuth, requireRole('admin', 'operator'), (req: Request, res: Response) => {
    const dialogue = req.body?.dialogue as DialogueLine[] | undefined;
    if (!Array.isArray(dialogue)) {
      res.status(400).json({ error: 'dialogue array is required.' });
      return;
    }
    const fps = typeof req.body?.fps === 'number' ? Math.min(30, Math.max(12, Math.round(req.body.fps))) : 24;
    const cues = generateLipSyncCues(dialogue, fps);
    res.json({ ok: true, fps, cueCount: cues.length, cues });
  });

  app.get('/api/engines/cinematic/providers', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const settings = await repo.getSettings();
    res.json({
      pipeline: 'realistic_cinematic',
      separatedFrom2dEngine: true,
      providers: listCinematicCapabilities(settings),
    });
  }));

  app.post('/api/engines/cinematic/plan', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const prompt = safeString(req.body?.prompt, 1200);
    if (!prompt) {
      res.status(400).json({ error: 'Cinematic concept prompt is required.' });
      return;
    }
    const settings = await repo.getSettings();
    try {
      const language = normalizeVoiceLanguage(safeString(req.body?.language, 16), 'realistic_cinematic');
      const manifest = await planCinematicProject({
        prompt,
        providerId: (safeString(req.body?.providerId, 48) || 'gemini-omni-1.2-flash') as CinematicProviderId,
        aspectRatio: req.body?.aspectRatio === '9:16' ? '9:16' : '16:9',
        language,
        targetDurationSeconds: typeof req.body?.targetDurationSeconds === 'number' ? req.body.targetDurationSeconds : 30,
        settings,
      });
      await safeAudit(req, 'engine.cinematic.plan', {
        targetType: 'cinematic_manifest',
        targetId: manifest.id,
        metadata: { providerId: manifest.providerId, shotCount: manifest.shots.length, blocked: Boolean(manifest.blockedReason), language },
      });
      res.status(201).json({ manifest });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to plan cinematic sequence.';
      res.status(502).json({ error: msg });
    }
  }));

  app.get('/api/publishing/providers', requireAuth, (_req: Request, res: Response) => {
    res.json({
      providers: getPublishingConfiguration(),
      autoPublishAllowed: false,
    });
  });

  app.post('/api/publishing/validate', requireAuth, requireRole('admin', 'operator'), (req: Request, res: Response) => {
    const platform = (safeString(req.body?.platform, 32) || 'manual_package') as PublishPlatform;
    if (
      platform !== 'youtube'
      && platform !== 'facebook_page'
      && platform !== 'facebook_reel'
      && platform !== 'manual_package'
    ) {
      res.status(400).json({ error: 'Platform must be "youtube", "facebook_page", "facebook_reel", or "manual_package".' });
      return;
    }
    const validation = validatePublishRequest({
      platform,
      title: safeString(req.body?.title, 260),
      description: safeString(req.body?.description, 6000),
      caption: safeString(req.body?.caption, 3000) || undefined,
      hashtags: Array.isArray(req.body?.hashtags) ? req.body.hashtags.map((t: unknown) => safeString(t, 50)).filter(Boolean).slice(0, 30) : [],
      thumbnailUrl: safeString(req.body?.thumbnailUrl, 500) || undefined,
      scheduledPublishTime: safeString(req.body?.scheduledPublishTime, 64) || null,
      tags: Array.isArray(req.body?.tags) ? req.body.tags.map((t: unknown) => safeString(t, 40)).filter(Boolean).slice(0, 20) : [],
      privacyStatus: req.body?.privacyStatus === 'public' || req.body?.privacyStatus === 'unlisted' ? req.body.privacyStatus : 'private',
      ownerAuthorized: req.body?.ownerAuthorized === true,
      media: {
        videoCodec: safeString(req.body?.media?.videoCodec, 32) || null,
        audioCodec: safeString(req.body?.media?.audioCodec, 32) || null,
        width: typeof req.body?.media?.width === 'number' ? req.body.media.width : null,
        height: typeof req.body?.media?.height === 'number' ? req.body.media.height : null,
        durationSeconds: typeof req.body?.media?.durationSeconds === 'number' ? req.body.media.durationSeconds : null,
        sizeBytes: typeof req.body?.media?.sizeBytes === 'number' ? req.body.media.sizeBytes : 0,
        verifiedPlayable: req.body?.media?.verifiedPlayable === true,
      },
    });
    res.json(validation);
  });

  // ------------------------------------------------------------------
  // Meta / Facebook Page OAuth & Publishing routes
  // Tokens are encrypted server-side and NEVER returned in API responses.
  // ------------------------------------------------------------------
  app.get('/api/auth/facebook/url', requireAuth, requireRole('admin', 'operator'), (req: Request, res: Response) => {
    if (!isMetaOAuthConfigured()) {
      res.status(409).json({
        error: 'Meta OAuth is not configured on this server. Set META_APP_ID and META_APP_SECRET.',
      });
      return;
    }
    const { state, nonce } = createMetaOAuthState(req.authSession!.user.id);
    const url = buildFacebookAuthUrl(state);
    res.setHeader('Set-Cookie', buildFacebookStateCookieHeader(nonce));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ url });
  });

  const handleFacebookOAuthCallback = asyncHandler(async (req: Request, res: Response) => {
    res.setHeader('Set-Cookie', clearFacebookStateCookieHeader());
    res.setHeader('Cache-Control', 'no-store');

    const errorParam = safeString(req.query.error_description ?? req.query.error, 200);
    if (errorParam) {
      res.status(400).type('html').send(renderFacebookOAuthCallbackHtml(false, errorParam));
      return;
    }

    const code = safeString(req.query.code, 1024);
    const state = safeString(req.query.state, 256);
    const cookies = parseCookies(req);
    const nonceCookie = cookies[META_OAUTH_STATE_COOKIE];

    const stateCheck = consumeMetaOAuthState(state || undefined, nonceCookie || undefined);
    if (!stateCheck.ok) {
      res.status(400).type('html').send(renderFacebookOAuthCallbackHtml(false, stateCheck.error));
      return;
    }

    if (!code) {
      res.status(400).type('html').send(renderFacebookOAuthCallbackHtml(false, 'Missing authorization code from Meta.'));
      return;
    }

    try {
      const connection = await exchangeCodeForFacebookConnection({
        code,
        ownerUserId: stateCheck.ownerUserId,
      });
      await saveFacebookConnection(connection);
      await repo.appendAuditLog({
        actorUserId: stateCheck.ownerUserId,
        actorEmail: null,
        action: 'publishing.facebook.connect',
        targetType: 'facebook_connection',
        targetId: connection.selectedPageId,
        ipHash: hashIp(req),
        metadata: {
          pageCount: connection.pages.length,
          publishablePages: connection.pages.filter((p) => p.canPublish).length,
        },
      }).catch(() => undefined);

      res.status(200).type('html').send(renderFacebookOAuthCallbackHtml(true));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to complete Facebook authorization.';
      // Never return 502/503/504 from /auth/callback routes.
      res.status(500).type('html').send(renderFacebookOAuthCallbackHtml(false, msg));
    }
  });

  app.get('/auth/facebook/callback', handleFacebookOAuthCallback);
  app.get('/auth/facebook/callback/', handleFacebookOAuthCallback);

  app.get('/api/publishing/facebook/status', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const status = await getSanitizedFacebookStatus(req.authSession!.user.id);
    res.json(status);
  }));

  app.post('/api/publishing/facebook/select-page', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const pageId = safeString(req.body?.pageId, 128);
    if (!pageId) {
      res.status(400).json({ error: 'pageId is required.' });
      return;
    }
    const result = await selectFacebookPage(req.authSession!.user.id, pageId);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    await safeAudit(req, 'publishing.facebook.select_page', {
      targetType: 'facebook_page',
      targetId: pageId,
    });
    res.json(await getSanitizedFacebookStatus(req.authSession!.user.id));
  }));

  app.post('/api/publishing/facebook/disconnect', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    await disconnectFacebookConnection(req.authSession!.user.id);
    await safeAudit(req, 'publishing.facebook.disconnect', {
      targetType: 'facebook_connection',
      targetId: req.authSession!.user.id,
    });
    res.json(await getSanitizedFacebookStatus(req.authSession!.user.id));
  }));

  // ------------------------------------------------------------------
  // Google / YouTube OAuth 2.0 Web Server routes
  // Refresh tokens are AES-256-GCM encrypted server-side and NEVER returned to clients.
  // ------------------------------------------------------------------
  const isHttpsTransport = (req: Request): boolean => {
    if (req.secure) return true;
    const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
    return proto === 'https' || isProduction;
  };

  app.get('/auth/youtube', requireAuth, requireRole('admin'), (req: Request, res: Response) => {
    if (!isYouTubeOAuthConfigured()) {
      res.status(409).json({
        error: 'YouTube OAuth is not configured on this server. Set YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET.',
      });
      return;
    }
    const { state, nonce } = createYouTubeOAuthState(req.authSession!.user.id);
    const url = buildYouTubeAuthUrl(state);
    const redirectUri = getYouTubeRedirectUri();
    res.setHeader('Set-Cookie', buildYouTubeStateCookieHeader(nonce, isHttpsTransport(req)));
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.format === 'json' || req.query.mode === 'json') {
      res.json({ url, redirectUri });
      return;
    }
    res.redirect(302, url);
  });

  const handleYouTubeOAuthCallback = asyncHandler(async (req: Request, res: Response) => {
    res.setHeader('Set-Cookie', clearYouTubeStateCookieHeader(isHttpsTransport(req)));
    res.setHeader('Cache-Control', 'no-store');

    const errorParam = safeString(req.query.error_description ?? req.query.error, 240);
    if (errorParam) {
      const safeErr = redactYouTubeSecrets(errorParam);
      res.status(400).type('html').send(renderYouTubeOAuthCallbackHtml(false, safeErr));
      return;
    }

    const code = safeString(req.query.code, 2048);
    const state = safeString(req.query.state, 256);
    const cookies = parseCookies(req);
    const nonceCookie = cookies[YOUTUBE_OAUTH_STATE_COOKIE];

    const stateCheck = consumeYouTubeOAuthState(state || undefined, nonceCookie || undefined);
    if (!stateCheck.ok) {
      res.status(400).type('html').send(renderYouTubeOAuthCallbackHtml(false, stateCheck.error));
      return;
    }

    if (!code) {
      res.status(400).type('html').send(renderYouTubeOAuthCallbackHtml(false, 'Missing authorization code from Google.'));
      return;
    }

    if (!isYouTubeOAuthConfigured()) {
      res.status(409).type('html').send(
        renderYouTubeOAuthCallbackHtml(false, 'YouTube OAuth is not configured on this server.'),
      );
      return;
    }

    try {
      const connection = await exchangeCodeForYouTubeConnection({
        code,
        ownerUserId: stateCheck.ownerUserId,
        fetchImpl: options.youtubeFetchOverride,
      });
      await saveYouTubeConnection(connection);
      await repo.appendAuditLog({
        actorUserId: stateCheck.ownerUserId,
        actorEmail: null,
        action: 'publishing.youtube.connect',
        targetType: 'youtube_connection',
        targetId: connection.channelId,
        ipHash: hashIp(req),
        metadata: {
          channelTitle: connection.channelTitle,
          scopeCount: connection.scopes.length,
        },
      }).catch(() => undefined);

      res.status(200).type('html').send(
        renderYouTubeOAuthCallbackHtml(true, undefined, connection.channelTitle),
      );
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Unable to complete YouTube authorization.';
      const safeMsg = redactYouTubeSecrets(rawMsg);
      // Never return 502/503/504 from /auth/callback routes.
      res.status(500).type('html').send(renderYouTubeOAuthCallbackHtml(false, safeMsg));
    }
  });

  app.get('/auth/youtube/callback', handleYouTubeOAuthCallback);
  app.get('/auth/youtube/callback/', handleYouTubeOAuthCallback);

  app.get('/api/publishing/youtube/status', requireAuth, requireRole('admin'), asyncHandler(async (req: Request, res: Response) => {
    const status = await getSanitizedYouTubeStatus(req.authSession!.user.id);
    res.json(status);
  }));

  app.post('/api/publishing/youtube/disconnect', requireAuth, requireRole('admin'), asyncHandler(async (req: Request, res: Response) => {
    const active = await getActiveYouTubeConnection(req.authSession!.user.id);
    await disconnectYouTubeConnection(req.authSession!.user.id);
    if (active && active.ownerUserId !== req.authSession!.user.id) {
      await disconnectYouTubeConnection(active.ownerUserId);
    }
    await safeAudit(req, 'publishing.youtube.disconnect', {
      targetType: 'youtube_connection',
      targetId: active?.channelId ?? req.authSession!.user.id,
    });
    res.json(await getSanitizedYouTubeStatus(req.authSession!.user.id));
  }));

  app.get('/api/publishing/jobs', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const jobs = user.role === 'admin'
      ? await listPublishJobs()
      : await listPublishJobs(user.id);
    res.json({ jobs });
  }));

  app.post('/api/publishing/publish', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const ownerAuthorized = req.body?.ownerAuthorized === true;
    if (!ownerAuthorized) {
      res.status(400).json({ error: 'Explicit owner authorization is required before publishing.' });
      return;
    }

    const rawDestinations = Array.isArray(req.body?.destinations) ? req.body.destinations : [];
    const allowed: Set<string> = new Set(['youtube', 'facebook_page', 'facebook_reel', 'manual_package']);
    const destinations = rawDestinations
      .map((d: unknown) => safeString(d, 32))
      .filter((d: string): d is PublishPlatform => allowed.has(d));

    if (destinations.length === 0) {
      res.status(400).json({ error: 'Select at least one valid publishing destination.' });
      return;
    }

    const artifactId = safeString(req.body?.artifactId, 128) || null;
    let videoUrl = safeString(req.body?.videoUrl, 1000);
    let storageProvider: 'cloudinary' | 'local' = 'cloudinary';
    let verifiedPlayable = req.body?.verifiedPlayable === true;

    if (artifactId) {
      const artifact = await repo.getArtifactById(artifactId);
      if (!artifact) {
        res.status(404).json({ error: 'Artifact not found.' });
        return;
      }
      const parentJob = await repo.getJobById(artifact.jobId);
      if (!canAccessArtifact(user, artifact, parentJob ?? undefined)) {
        res.status(403).json({ error: 'Forbidden: you do not have access to this artifact.' });
        return;
      }
      verifiedPlayable = artifact.verifiedPlayable;
      if (!verifiedPlayable) {
        res.status(400).json({ error: 'Artifact must pass ffprobe playability verification before publishing.' });
        return;
      }
      if (!videoUrl && artifact.externalUrl && /^https:\/\//i.test(artifact.externalUrl) && !artifact.externalUrl.includes('github.com')) {
        videoUrl = artifact.externalUrl;
      }
      // If artifact is stored locally and Cloudinary is configured, upload it first to obtain a durable HTTPS URL.
      if (!videoUrl && artifact.localPath) {
        const cloudinary = new CloudinaryStorageAdapter();
        if (!cloudinary.getConfiguration().configured) {
          res.status(409).json({
            error: 'Cloudinary is not configured yet. Configure CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET or provide a verified HTTPS Cloudinary video URL.',
          });
          return;
        }
        const localFile = path.resolve(ARTIFACTS_DIR, path.basename(artifact.localPath));
        if (!fs.existsSync(localFile)) {
          res.status(404).json({ error: 'Local artifact file is unavailable on this ephemeral instance.' });
          return;
        }
        const data = fs.readFileSync(localFile);
        const upload = await cloudinary.upload({
          key: `frameforge/publish/${artifact.id}.mp4`,
          data,
          contentType: 'video/mp4',
        });
        if (!upload.ok || !upload.publicUrl) {
          res.status(502).json({ error: upload.message || 'Cloudinary upload failed.' });
          return;
        }
        videoUrl = upload.publicUrl;
        storageProvider = 'cloudinary';
      }
    }

    if (!videoUrl || !/^https?:\/\//i.test(videoUrl)) {
      res.status(400).json({ error: 'A verified HTTPS Cloudinary video URL is required.' });
      return;
    }

    const hashtags = Array.isArray(req.body?.hashtags)
      ? req.body.hashtags.map((t: unknown) => safeString(t, 60)).filter(Boolean).slice(0, 30)
      : typeof req.body?.hashtags === 'string'
        ? req.body.hashtags.split(/[\s,]+/).map((t: string) => t.trim()).filter(Boolean).slice(0, 30)
        : [];

    const idempotencyKey = readIdempotencyKey(req) ?? undefined;
    const outcome = await executePublishJob({
      ownerUserId: user.id,
      idempotencyKey,
      artifactId,
      videoUrl,
      storageProvider,
      verifiedPlayable,
      title: safeString(req.body?.title, 255),
      description: safeString(req.body?.description, 5000),
      caption: safeString(req.body?.caption, 3000),
      hashtags,
      thumbnailUrl: safeString(req.body?.thumbnailUrl, 1000) || null,
      scheduledPublishTime: safeString(req.body?.scheduledPublishTime, 64) || null,
      facebookPageId: safeString(req.body?.facebookPageId, 128) || null,
      destinations,
      ownerAuthorized: true,
    });

    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error });
      return;
    }

    await safeAudit(req, 'publishing.execute', {
      targetType: 'publish_job',
      targetId: outcome.job.id,
      metadata: {
        destinations: outcome.job.destinations,
        overallStatus: outcome.job.overallStatus,
        deduplicated: outcome.deduplicated,
      },
    });

    res.status(outcome.deduplicated ? 200 : 201).json({
      job: outcome.job,
      deduplicated: outcome.deduplicated,
    });
  }));

  app.post('/api/publishing/jobs/:id/retry', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const existing = await getPublishJobById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Publish job not found.' });
      return;
    }
    if (user.role !== 'admin' && existing.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this publish job.' });
      return;
    }
    const retried = await retryFailedPublishDestinations({ jobId: existing.id });
    if (!retried.ok) {
      res.status(400).json({ error: retried.error });
      return;
    }
    await safeAudit(req, 'publishing.retry', {
      targetType: 'publish_job',
      targetId: retried.job.id,
      metadata: { retriedPlatforms: retried.retriedPlatforms, overallStatus: retried.job.overallStatus },
    });
    res.json({ job: retried.job, retriedPlatforms: retried.retriedPlatforms });
  }));

  // ------------------------------------------------------------------
  // Automated End-to-End Video Production Pipeline & Real-Time SSE
  // ------------------------------------------------------------------
  const VALID_PIPELINE_RESOLUTIONS = new Set(['640x360', '1280x720', '1920x1080', '720x1280', '1080x1920']);
  const VALID_PIPELINE_FPS = new Set([12, 24, 30]);
  const VALID_CINEMATIC_PROVIDERS = new Set<CinematicProviderId>([
    'runway-api',
    'veo-3.1-fast',
    'luma-api',
    'gemini-omni-1.2-flash',
    'kling-api',
    'pika-api',
  ]);
  const VALID_PIPELINE_DESTINATIONS = new Set<PublishPlatform>([
    'facebook_page',
    'facebook_reel',
    'youtube',
  ]);

  const sanitizeRunForClient = (run: ProductionRun, includeManifest = false): ProductionRun => {
    const resolvedLocalVideo = resolveRunVideoPath(run);
    const localVideoAvailable = Boolean(resolvedLocalVideo);
    return {
      ...run,
      assets: {
        ...run.assets,
        localVideoPath:
          localVideoAvailable && run.assets.localVideoPath
            ? path.basename(run.assets.localVideoPath)
            : null,
        mixedVoiceWavPath: run.assets.mixedVoiceWavPath
          ? path.basename(run.assets.mixedVoiceWavPath)
          : null,
        localVideoAvailable,
        manifest2d: includeManifest ? run.assets.manifest2d : undefined,
        manifestCinematic: includeManifest ? run.assets.manifestCinematic : undefined,
      },
    };
  };

  app.get('/api/pipeline/capabilities', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const settings = await repo.getSettings();
    const facebook = await getSanitizedFacebookStatus(req.authSession!.user.id);
    const youtube = await getSanitizedYouTubeStatus(req.authSession!.user.id);
    const cloudinaryCfg = activeCloudinaryAdapter.getConfiguration();
    const remote2d = getRemoteEpisodeRenderConfig();
    const publishing = getPublishingConfiguration();
    const fluxConfig = activeFluxProvider.getConfiguration();
    const fluxQuota = await activeImageQuotaLedger.getSummary();
    res.json({
      geminiConfigured: Boolean(normalizeGeminiApiKey(process.env.GEMINI_API_KEY)),
      ttsConfigured: isTtsConfigured(),
      remote2dRender: {
        configured: remote2d.configured,
        missingEnvVars: remote2d.missingEnvVars,
        branch: remote2d.branch,
      },
      cloudinary: cloudinaryCfg,
      publishing,
      facebook,
      youtube,
      cinematicProviders: listCinematicCapabilities({
        paidApiCallsEnabled: settings.paidApiCallsEnabled,
        freeFirstOnly: settings.freeFirstOnly,
      }),
      cinematicPriorityOrder: ['runway-api', 'veo-3.1-fast', 'luma-api'],
      fluxImage: {
        config: fluxConfig,
        quota: fluxQuota,
      },
      costProtection: settings,
    });
  }));

  app.get('/api/pipeline/runs', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const modeFilter = safeString(req.query.mode, 32);
    const statusFilter = safeString(req.query.status, 32);
    const search = safeString(req.query.q, 120).toLowerCase();

    let runs = await activePipelineEngine.listRuns(
      user.role === 'admin' ? undefined : { ownerUserId: user.id },
    );
    if (modeFilter === '2d_cartoon' || modeFilter === 'realistic_cinematic') {
      runs = runs.filter((r) => r.mode === modeFilter);
    }
    if (statusFilter) {
      runs = runs.filter((r) => r.status === statusFilter);
    }
    if (search) {
      runs = runs.filter(
        (r) =>
          r.title.toLowerCase().includes(search) ||
          r.prompt.toLowerCase().includes(search) ||
          r.id.toLowerCase().includes(search),
      );
    }
    res.json({ runs: runs.map((r) => sanitizeRunForClient(r, false)) });
  }));

  app.post('/api/pipeline/runs', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const prompt = safeString(req.body?.prompt, 4000);
    if (prompt.length < 5) {
      res.status(400).json({ error: 'Enter a story, topic, or production prompt (at least 5 characters).' });
      return;
    }

    const modeRaw = safeString(req.body?.mode, 32) as ProductionMode;
    if (!VALID_MODES.has(modeRaw)) {
      res.status(400).json({ error: 'Mode must be "2d_cartoon" or "realistic_cinematic".' });
      return;
    }

    const cinematicProviderRaw = safeString(req.body?.cinematicProviderId, 64) as CinematicProviderId;
    const cinematicProviderId: CinematicProviderId | null =
      modeRaw === 'realistic_cinematic'
        ? VALID_CINEMATIC_PROVIDERS.has(cinematicProviderRaw)
          ? cinematicProviderRaw
          : 'runway-api'
        : null;
    const rawMaxCost = req.body?.maxCostPerRunUsd;
    const maxCostPerRunUsd =
      rawMaxCost !== undefined && rawMaxCost !== null && rawMaxCost !== '' && Number.isFinite(Number(rawMaxCost)) && Number(rawMaxCost) >= 0
        ? Number(rawMaxCost)
        : null;

    const rawDuration = Number(req.body?.durationSeconds ?? 30);
    if (!Number.isFinite(rawDuration) || rawDuration < 5 || rawDuration > 600) {
      res.status(400).json({ error: 'Duration must be between 5 and 600 seconds.' });
      return;
    }
    const durationSeconds = Math.round(rawDuration);
    if (durationSeconds > 120 && req.body?.confirmLongRun !== true) {
      res.status(400).json({
        error: 'Long-form productions over 120 seconds require explicit confirmLongRun confirmation before dispatch.',
      });
      return;
    }

    const aspectRatio = req.body?.aspectRatio === '9:16' ? '9:16' : '16:9';
    const resolutionRaw = safeString(req.body?.resolution, 32) || (aspectRatio === '9:16' ? '720x1280' : '1280x720');
    const resolution = VALID_PIPELINE_RESOLUTIONS.has(resolutionRaw)
      ? resolutionRaw
      : aspectRatio === '9:16'
        ? '720x1280'
        : '1280x720';
    const fpsRaw = Number(req.body?.fps ?? 24);
    const fps = VALID_PIPELINE_FPS.has(fpsRaw) ? fpsRaw : 24;

    const rawDestinations = Array.isArray(req.body?.destinations) ? req.body.destinations : [];
    const destinations: PublishPlatform[] = Array.from(
      new Set<PublishPlatform>(
        rawDestinations
          .map((d: unknown) => safeString(d, 32) as PublishPlatform)
          .filter((d: PublishPlatform): d is PublishPlatform => VALID_PIPELINE_DESTINATIONS.has(d)),
      ),
    );

    const rawPublish = (req.body?.publishConfig && typeof req.body.publishConfig === 'object'
      ? req.body.publishConfig
      : {}) as Record<string, unknown>;
    const ownerAuthorized = rawPublish.ownerAuthorized === true;
    if (destinations.length > 0 && !ownerAuthorized) {
      res.status(400).json({
        error: 'Explicit owner authorization is required when publishing destinations are selected.',
      });
      return;
    }

    const hashtags = Array.isArray(rawPublish.hashtags)
      ? rawPublish.hashtags.map((h: unknown) => safeString(h, 60)).filter(Boolean).slice(0, 30)
      : typeof rawPublish.hashtags === 'string'
        ? rawPublish.hashtags.split(/[\s,]+/).map((h: string) => h.trim()).filter(Boolean).slice(0, 30)
        : [];

    const youtubeTags = Array.isArray(rawPublish.youtubeTags)
      ? rawPublish.youtubeTags.map((t: unknown) => safeString(t, 60)).filter(Boolean).slice(0, 30)
      : typeof rawPublish.youtubeTags === 'string'
        ? rawPublish.youtubeTags.split(',').map((t: string) => t.trim()).filter(Boolean).slice(0, 30)
        : hashtags.map((h: string) => h.replace(/^#/, ''));

    const privacyRaw = safeString(rawPublish.privacyStatus, 16);
    const privacyStatus =
      privacyRaw === 'public' || privacyRaw === 'unlisted' || privacyRaw === 'private'
        ? privacyRaw
        : 'private';

    const title = safeString(req.body?.title, 180) || safeString(rawPublish.title, 180) || prompt.slice(0, 96);
    const idempotencyKey = readIdempotencyKey(req) ?? undefined;

    const rawEngine = safeString(req.body?.cinematicEngine, 40);
    const cinematicEngine =
      modeRaw === 'realistic_cinematic'
        ? rawEngine === 'paid_ai_video'
          ? 'paid_ai_video'
          : rawEngine === 'still_image_cinematic'
            ? 'still_image_cinematic'
            : undefined
        : undefined;
    const rawIntensity = safeString(req.body?.movementIntensity, 20);
    const movementIntensity =
      rawIntensity === 'subtle' || rawIntensity === 'dynamic' || rawIntensity === 'balanced'
        ? rawIntensity
        : 'balanced';
    const ttsLanguage = normalizeVoiceLanguage(safeString(req.body?.ttsLanguage, 16), modeRaw);
    const voiceProvider = safeString(req.body?.voiceProvider, 40) || undefined;
    if (voiceProvider === 'gemini-tts') {
      res.status(400).json({
        error:
          'Gemini TTS has been permanently removed from FrameForge voice generation. Use auto, mithi-v2-flash, or mithi-tiny.',
      });
      return;
    }

    const outcome = await activePipelineEngine.startProductionRun({
      ownerUserId: user.id,
      idempotencyKey,
      title,
      prompt,
      mode: modeRaw,
      cinematicProviderId: cinematicProviderId ?? undefined,
      cinematicEngine,
      maxCostPerRunUsd,
      movementIntensity,
      ttsLanguage,
      voiceProvider,
      durationSeconds,
      aspectRatio,
      resolution,
      fps,
      destinations,
      confirmLongRun: req.body?.confirmLongRun === true,
      publishConfig: {
        title: safeString(rawPublish.title, 180) || title,
        description: safeString(rawPublish.description, 5000),
        caption: safeString(rawPublish.caption, 3000),
        hashtags,
        thumbnailUrl: safeString(rawPublish.thumbnailUrl, 1000) || null,
        privacyStatus,
        scheduledPublishTime: safeString(rawPublish.scheduledPublishTime, 64) || null,
        facebookPageId: safeString(rawPublish.facebookPageId, 128) || null,
        youtubeTags,
        youtubeCategoryId: safeString(rawPublish.youtubeCategoryId, 16) || '1',
        youtubePlaylistId: safeString(rawPublish.youtubePlaylistId, 128) || null,
        ownerAuthorized,
        autoPublishSelected: destinations.length > 0,
        autoApprovePublishing: rawPublish.autoApprovePublishing === true,
      },
    });

    const deduplicated = !outcome.created;
    await safeAudit(req, 'pipeline.run.start', {
      targetType: 'production_run',
      targetId: outcome.run.id,
      metadata: {
        mode: outcome.run.mode,
        destinations: outcome.run.destinations,
        durationSeconds: outcome.run.durationSeconds,
        deduplicated,
      },
    });

    res.status(deduplicated ? 200 : 201).json({
      run: sanitizeRunForClient(outcome.run, false),
      deduplicated,
    });
  }));

  app.get('/api/pipeline/runs/:id', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const run = await activePipelineEngine.getRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (user.role !== 'admin' && run.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this production run.' });
      return;
    }
    res.json({ run: sanitizeRunForClient(run, false) });
  }));

  app.get('/api/pipeline/runs/:id/events', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const run = await activePipelineEngine.getRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (user.role !== 'admin' && run.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this production run.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (eventName: string, payload: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    writeEvent('snapshot', {
      type: 'snapshot',
      runId: run.id,
      timestamp: new Date().toISOString(),
      run: sanitizeRunForClient(run, false),
    });

    const unsubscribe = productionEventBus.subscribe(run.id, (evt) => {
      writeEvent(evt.type, {
        ...evt,
        run: sanitizeRunForClient(evt.run, false),
      });
    });

    const keepalive = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keepalive\n\n');
      }
    }, 20_000);

    req.on('close', () => {
      clearInterval(keepalive);
      unsubscribe();
      if (!res.writableEnded) {
        res.end();
      }
    });
  }));

  const authorizePipelineRunnerRequest = async (
    req: Request,
    run: { id: string; ownerUserId?: string | null },
  ): Promise<boolean> => {
    const authHeader = String(req.headers.authorization ?? '').trim();
    const bearer = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    if (bearer) {
      const configuredRunnerToken = (process.env.PIPELINE_ACCESS_TOKEN ?? '').trim();
      if (configuredRunnerToken && constantTimeEqual(bearer, configuredRunnerToken)) {
        return true;
      }
      if (verifyManifestAccessToken(run.id, bearer)) {
        return true;
      }
    }
    const session = await resolveSessionFromRequest(req, repo);
    if (session && (session.user.role === 'admin' || run.ownerUserId === session.user.id)) {
      return true;
    }
    return false;
  };

  app.get('/api/pipeline/runs/:id/manifest', asyncHandler(async (req: Request, res: Response) => {
    const run = await activePipelineEngine.getRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (!(await authorizePipelineRunnerRequest(req, run))) {
      res.status(403).json({ error: 'Forbidden: valid Authorization Bearer token or owner session required.' });
      return;
    }
    if (!run.assets.manifest2d) {
      res.status(404).json({ error: '2D episode manifest has not been generated yet.' });
      return;
    }
    const configuredAppUrl = getRemoteEpisodeRenderConfig().appUrl;
    const reqHost = req.get('host') ?? '';
    const derivedHttpsOrigin =
      configuredAppUrl ?? (req.protocol === 'https' && reqHost ? `https://${reqHost}` : null);
    const enrichedManifest = await buildManifestWithSignedAssets({
      runId: run.id,
      manifest: run.assets.manifest2d,
      voiceJobId: run.assets.voiceJobId ?? null,
      appUrl: derivedHttpsOrigin,
    });
    res.json(enrichedManifest);
  }));

  app.get('/api/pipeline/runs/:id/voice/:segmentId', asyncHandler(async (req: Request, res: Response) => {
    const run = await activePipelineEngine.getRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (!(await authorizePipelineRunnerRequest(req, run))) {
      res.status(403).json({ error: 'Forbidden: valid Authorization Bearer token or owner session required.' });
      return;
    }
    if (!run.assets.voiceJobId) {
      res.status(404).json({ error: 'No voice job linked to this production run.' });
      return;
    }
    const segmentId = safeString(req.params.segmentId, 160);
    if (!segmentId || !/^[A-Za-z0-9._:-]+$/.test(segmentId)) {
      res.status(400).json({ error: 'Invalid voice segment identifier.' });
      return;
    }
    const voiceJob = await defaultVoiceStore.getJobById(run.assets.voiceJobId);
    let wavCandidate: string | null = null;
    if (voiceJob) {
      if (segmentId.startsWith('line:')) {
        const lineKey = segmentId.slice('line:'.length);
        const merged = voiceJob.mergedLineWavPaths?.[lineKey];
        if (merged) wavCandidate = merged;
      }
      if (!wavCandidate) {
        const segment = voiceJob.segments.find(
          (s) => s.segmentId === segmentId && s.status === 'completed' && s.wavPath,
        );
        wavCandidate = segment?.wavPath ?? null;
      }
    }
    if (!wavCandidate) {
      res.status(404).json({ error: 'Completed voice segment not found.' });
      return;
    }
    const resolvedWav = path.resolve(wavCandidate);
    const allowedRoot = path.resolve(ARTIFACTS_DIR) + path.sep;
    if (!resolvedWav.startsWith(allowedRoot) || !fs.existsSync(resolvedWav)) {
      res.status(404).json({ error: 'Voice audio file is not available.' });
      return;
    }
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(resolvedWav);
  }));

  app.get('/api/pipeline/runs/:id/logo', asyncHandler(async (req: Request, res: Response) => {
    const run = await activePipelineEngine.getRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (!(await authorizePipelineRunnerRequest(req, run))) {
      res.status(403).json({ error: 'Forbidden: valid Authorization Bearer token or owner session required.' });
      return;
    }
    const logoPath = defaultMediaSettingsStore.getLogoFilePath();
    if (!logoPath) {
      res.status(404).json({ error: 'Channel logo not configured.' });
      return;
    }
    const resolvedLogo = path.resolve(logoPath);
    const allowedBrandingRoot = path.resolve(defaultMediaSettingsStore.brandingDir) + path.sep;
    if (!resolvedLogo.startsWith(allowedBrandingRoot) || !fs.existsSync(resolvedLogo)) {
      res.status(404).json({ error: 'Channel logo file not available.' });
      return;
    }
    const settings = defaultMediaSettingsStore.load();
    res.setHeader('Content-Type', settings.logo.logo?.mimeType ?? 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(resolvedLogo);
  }));

  app.get('/api/pipeline/runs/:id/progress', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const run = await activePipelineEngine.getRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (user.role !== 'admin' && run.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this production run.' });
      return;
    }
    res.json({ progress: run.assets.episodeProgress ?? null });
  }));

  app.post('/api/pipeline/runs/:id/progress', asyncHandler(async (req: Request, res: Response) => {
    const run = await activePipelineEngine.getRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (!(await authorizePipelineRunnerRequest(req, run))) {
      res.status(403).json({ error: 'Forbidden: valid Authorization Bearer token or owner session required.' });
      return;
    }
    const body = req.body as Record<string, unknown> | null;
    if (!body || !Array.isArray(body.scenes) || !body.assembly || typeof body.assembly !== 'object') {
      res.status(400).json({ error: 'Invalid progress record payload.' });
      return;
    }
    const allowedRunStatuses = new Set(['waiting', 'running', 'completed', 'failed', 'stopped']);
    const allowedSceneStatuses = new Set(['waiting', 'rendering', 'done', 'failed']);
    const allowedAsmStatuses = new Set(['waiting', 'working', 'done', 'failed']);
    const asmRaw = body.assembly as Record<string, Record<string, unknown> | undefined>;
    const normalizeAsm = (id: 'audio' | 'join' | 'final_video', label: string) => {
      const src = asmRaw[id] ?? {};
      const st = safeString(src.status, 24);
      return {
        id,
        label,
        status: (allowedAsmStatuses.has(st) ? st : 'waiting') as 'waiting' | 'working' | 'done' | 'failed',
        startedAt: typeof src.startedAt === 'string' ? src.startedAt.slice(0, 64) : null,
        endedAt: typeof src.endedAt === 'string' ? src.endedAt.slice(0, 64) : null,
        error: typeof src.error === 'string' ? src.error.slice(0, 600) : null,
        filePath: typeof src.filePath === 'string' ? path.basename(src.filePath).slice(0, 160) : null,
        cloudinaryUrl: isValidHttpUrl(typeof src.cloudinaryUrl === 'string' ? src.cloudinaryUrl : null),
        previewUrl: isValidHttpUrl(typeof src.previewUrl === 'string' ? src.previewUrl : null),
      };
    };
    const rawRunStatus = safeString(body.status, 24);
    const sanitizedProgress = {
      schemaVersion: 1 as const,
      episodeId: safeString(body.episodeId, 120) || run.id,
      manifestHash: safeString(body.manifestHash, 64),
      status: (allowedRunStatuses.has(rawRunStatus) ? rawRunStatus : 'running') as 'waiting' | 'running' | 'completed' | 'failed' | 'stopped',
      updatedAt: typeof body.updatedAt === 'string' ? body.updatedAt.slice(0, 64) : new Date().toISOString(),
      startedAt: typeof body.startedAt === 'string' ? body.startedAt.slice(0, 64) : null,
      endedAt: typeof body.endedAt === 'string' ? body.endedAt.slice(0, 64) : null,
      error: typeof body.error === 'string' ? body.error.slice(0, 600) : null,
      scenes: body.scenes.slice(0, 120).map((rawItem) => {
        const s = (rawItem ?? {}) as Record<string, unknown>;
        const st = safeString(s.status, 24);
        return {
          episodeId: safeString(s.episodeId, 120) || run.id,
          manifestHash: safeString(s.manifestHash, 64),
          sceneId: safeString(s.sceneId, 80),
          sceneHash: safeString(s.sceneHash, 64),
          cacheKey: safeString(s.cacheKey, 200),
          status: (allowedSceneStatuses.has(st) ? st : 'waiting') as 'waiting' | 'rendering' | 'done' | 'failed',
          reused: Boolean(s.reused),
          startedAt: typeof s.startedAt === 'string' ? s.startedAt.slice(0, 64) : null,
          endedAt: typeof s.endedAt === 'string' ? s.endedAt.slice(0, 64) : null,
          error: typeof s.error === 'string' ? s.error.slice(0, 600) : null,
          filePath: typeof s.filePath === 'string' ? path.basename(s.filePath).slice(0, 160) : null,
          cloudinaryUrl: isValidHttpUrl(typeof s.cloudinaryUrl === 'string' ? s.cloudinaryUrl : null),
          cloudinaryPublicId: typeof s.cloudinaryPublicId === 'string' ? s.cloudinaryPublicId.slice(0, 240) : null,
        };
      }),
      assembly: {
        audio: normalizeAsm('audio', 'Audio'),
        join: normalizeAsm('join', 'Join'),
        final_video: normalizeAsm('final_video', 'Final Video'),
      },
    };

    const store = (activePipelineEngine as unknown as { deps: { store: { mutate: (id: string, fn: (r: ProductionRun) => void, evt: string) => Promise<ProductionRun | null> } } }).deps.store;
    const updated = await store.mutate(
      run.id,
      (latest) => {
        latest.assets.episodeProgress = sanitizedProgress;
        const doneCount = sanitizedProgress.scenes.filter((s) => s.status === 'done').length;
        const totalCount = sanitizedProgress.scenes.length;
        const animStage = latest.stages.find((s) => s.id === 'animation_rendering');
        if (animStage && totalCount > 0 && animStage.status !== 'completed') {
          animStage.progressPercent = Math.round((doneCount / totalCount) * 100);
          animStage.progressDetail = `${doneCount}/${totalCount} scenes done`;
          animStage.lastActivityAt = new Date().toISOString();
        }
      },
      'stage_update',
    );
    res.json({ ok: true, progress: updated?.assets.episodeProgress ?? sanitizedProgress });
  }));

  app.get('/api/pipeline/runs/:id/subtitles.srt', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const run = await activePipelineEngine.getRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (user.role !== 'admin' && run.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this production run.' });
      return;
    }
    const safeId = run.id.replace(/[^a-zA-Z0-9_-]/g, '');
    const candidatePath = path.resolve(ARTIFACTS_DIR, `${safeId}.srt`);
    let srtText: string | null = null;
    if (candidatePath.startsWith(ARTIFACTS_DIR + path.sep) && fs.existsSync(candidatePath)) {
      srtText = fs.readFileSync(candidatePath, 'utf-8');
    } else if (run.assets.subtitles?.srtContent) {
      srtText = run.assets.subtitles.srtContent;
    }
    if (!srtText) {
      res.status(404).json({ error: 'No sidecar SRT subtitles are available for this run yet.' });
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeId}.srt"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(srtText);
  }));

  app.get('/api/pipeline/runs/:id/video', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const run = await activePipelineEngine.getRun(req.params.id);
    if (!run) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (user.role !== 'admin' && run.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this production run.' });
      return;
    }
    const videoPath = resolveRunVideoPath(run);
    if (!videoPath) {
      res.status(404).json({ error: 'Local video file is unavailable for this production run.' });
      return;
    }
    const qualityStage = run.stages.find((s) => s.id === 'quality_verification');
    const isVerifiedVideo = Boolean(
      run.finalReport?.qualityCheckPassed ||
        (qualityStage?.status === 'completed' && run.assets.videoProbe?.valid),
    );
    if (!isVerifiedVideo) {
      res.status(409).json({ error: 'Video artifact has not passed FFprobe quality verification yet.' });
      return;
    }

    const stat = fs.statSync(videoPath);
    const total = stat.size;
    if (total <= 0) {
      res.status(404).json({ error: 'Local video file is empty.' });
      return;
    }

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="${run.id}.mp4"`);

    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) {
        res.setHeader('Content-Range', `bytes */${total}`);
        res.status(416).end();
        return;
      }
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        res.setHeader('Content-Range', `bytes */${total}`);
        res.status(416).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(videoPath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(videoPath).pipe(res);
  }));

  const handlePipelineControl = (
    action: 'pause' | 'resume' | 'retry' | 'cancel',
  ) => asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const existing = await activePipelineEngine.getRun(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (user.role !== 'admin' && existing.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this production run.' });
      return;
    }
    let updated: ProductionRun | null;
    if (action === 'pause') {
      updated = await activePipelineEngine.pauseRun(existing.id);
    } else if (action === 'resume') {
      updated = await activePipelineEngine.resumeRun(existing.id);
    } else if (action === 'retry') {
      updated = await activePipelineEngine.retryRun(existing.id);
    } else {
      updated = await activePipelineEngine.cancelRun(existing.id);
    }
    if (!updated) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    await safeAudit(req, `pipeline.run.${action}`, {
      targetType: 'production_run',
      targetId: updated.id,
      metadata: { status: updated.status, currentStageId: updated.currentStageId },
    });
    res.json({ run: sanitizeRunForClient(updated, false) });
  });

  app.post('/api/pipeline/runs/:id/pause', requireAuth, requireRole('admin', 'operator'), handlePipelineControl('pause'));
  app.post('/api/pipeline/runs/:id/resume', requireAuth, requireRole('admin', 'operator'), handlePipelineControl('resume'));
  app.post('/api/pipeline/runs/:id/retry', requireAuth, requireRole('admin', 'operator'), handlePipelineControl('retry'));
  app.post('/api/pipeline/runs/:id/cancel', requireAuth, requireRole('admin', 'operator'), handlePipelineControl('cancel'));

  app.post('/api/pipeline/runs/:id/approve', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const existing = await activePipelineEngine.getRun(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (user.role !== 'admin' && existing.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this production run.' });
      return;
    }
    const note = safeString(req.body?.note, 400) || undefined;
    try {
      const updated = await activePipelineEngine.approvePublishing(existing.id, user.id, note);
      if (!updated) {
        res.status(404).json({ error: 'Production run not found.' });
        return;
      }
      await safeAudit(req, 'pipeline.run.approve_publishing', {
        targetType: 'production_run',
        targetId: updated.id,
        metadata: { status: updated.status, approvalStatus: updated.assets.ownerApproval?.status },
      });
      res.json({ run: sanitizeRunForClient(updated, false) });
    } catch (err) {
      if (err instanceof StageExecutionError) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
  }));

  app.post('/api/pipeline/runs/:id/cancel-publishing', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const existing = await activePipelineEngine.getRun(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (user.role !== 'admin' && existing.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this production run.' });
      return;
    }
    const reason = safeString(req.body?.reason, 400) || undefined;
    const updated = await activePipelineEngine.cancelPublishing(existing.id, user.id, reason);
    if (!updated) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    await safeAudit(req, 'pipeline.run.cancel_publishing', {
      targetType: 'production_run',
      targetId: updated.id,
      metadata: { status: updated.status, approvalStatus: updated.assets.ownerApproval?.status },
    });
    res.json({ run: sanitizeRunForClient(updated, false) });
  }));

  app.post('/api/pipeline/runs/:id/request-changes', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const existing = await activePipelineEngine.getRun(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (user.role !== 'admin' && existing.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this production run.' });
      return;
    }
    const note = safeString(req.body?.note, 600) || undefined;
    const updated = await activePipelineEngine.requestChanges(existing.id, user.id, note);
    if (!updated) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    await safeAudit(req, 'pipeline.run.request_changes', {
      targetType: 'production_run',
      targetId: updated.id,
      metadata: { status: updated.status, note: note ?? null },
    });
    res.json({ run: sanitizeRunForClient(updated, false) });
  }));

  app.post('/api/pipeline/runs/:id/publish/:platform/retry', requireAuth, requireRole('admin', 'operator'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const existing = await activePipelineEngine.getRun(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Production run not found.' });
      return;
    }
    if (user.role !== 'admin' && existing.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this production run.' });
      return;
    }
    const rawPlat = safeString(req.params.platform, 32).toLowerCase();
    const targetPlatform =
      rawPlat === 'facebook' || rawPlat === 'facebook_page' || rawPlat === 'facebook_reel'
        ? 'facebook'
        : rawPlat === 'youtube'
          ? 'youtube'
          : null;
    if (!targetPlatform) {
      res.status(400).json({ error: 'Invalid publishing platform. Expected facebook or youtube.' });
      return;
    }
    try {
      const updated = await activePipelineEngine.retryPublishPlatform(existing.id, targetPlatform);
      if (!updated) {
        res.status(404).json({ error: 'Production run not found.' });
        return;
      }
      await safeAudit(req, 'pipeline.run.retry_publish_platform', {
        targetType: 'production_run',
        targetId: updated.id,
        metadata: { platform: targetPlatform, status: updated.status },
      });
      res.json({ run: sanitizeRunForClient(updated, false) });
    } catch (err) {
      if (err instanceof StageExecutionError) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
  }));

  // ------------------------------------------------------------------
  // FLUX Image Generation Status & Quota Protection
  // ------------------------------------------------------------------
  app.get('/api/images/status', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const config = activeFluxProvider.getConfiguration();
    const quota = await activeImageQuotaLedger.getSummary();
    res.json({ config, quota });
  }));

  app.get('/api/images/usage', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const quota = await activeImageQuotaLedger.getSummary();
    res.json(quota);
  }));

  app.patch(
    '/api/images/quota',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const current = await activeImageQuotaLedger.getSettings();
      const settings = await activeImageQuotaLedger.updateSettings({
        budgetVerified:
          typeof body.budgetVerified === 'boolean' ? body.budgetVerified : current.budgetVerified,
        dailyRequestLimit:
          typeof body.dailyRequestLimit === 'number' && Number.isFinite(body.dailyRequestLimit)
            ? Math.max(0, Math.min(10000, Math.floor(body.dailyRequestLimit)))
            : current.dailyRequestLimit,
        monthlyRequestLimit:
          typeof body.monthlyRequestLimit === 'number' && Number.isFinite(body.monthlyRequestLimit)
            ? Math.max(0, Math.min(100000, Math.floor(body.monthlyRequestLimit)))
            : current.monthlyRequestLimit,
        maxConcurrentRequests:
          typeof body.maxConcurrentRequests === 'number' && Number.isFinite(body.maxConcurrentRequests)
            ? Math.max(1, Math.min(8, Math.floor(body.maxConcurrentRequests)))
            : current.maxConcurrentRequests,
        maxRetries:
          typeof body.maxRetries === 'number' && Number.isFinite(body.maxRetries)
            ? Math.max(0, Math.min(4, Math.floor(body.maxRetries)))
            : current.maxRetries,
        verifiedNote: typeof body.notes === 'string' ? safeString(body.notes, 300) : current.verifiedNote,
        actorUserId: req.authSession!.user.id,
      });
      const quota = await activeImageQuotaLedger.getSummary();
      await safeAudit(req, 'images.quota.update', {
        targetType: 'image_quota_settings',
        targetId: 'default',
        metadata: {
          budgetVerified: settings.budgetVerified,
          dailyRequestLimit: settings.dailyRequestLimit,
          monthlyRequestLimit: settings.monthlyRequestLimit,
          maxConcurrentRequests: settings.maxConcurrentRequests,
        },
      });
      res.json({ settings, quota });
    }),
  );

  // ------------------------------------------------------------------
  // Unified Free-Tier Quota Governance (11 Categories)
  // ------------------------------------------------------------------
  app.get('/api/quota/governance', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const governance = defaultQuotaGovernance;
    const summary = await governance.getSummary(40);
    const runs = await activePipelineEngine.listRuns();
    const user = _req.authSession!.user;
    const chars = await activeCharacterStore.listProfiles(user.id, true);
    const thumbs = await defaultThumbnailService.listThumbnails({ ownerUserId: user.id, includeAll: true });

    const cloudinaryTracked = CloudinaryStorageAdapter.summarizeTrackedUsage({
      productionVideos: runs.map((r) => ({
        sizeBytes: r.assets.cloudinary?.sizeBytes ?? 0,
        uploaded: Boolean(r.assets.cloudinary?.uploaded),
      })),
      sceneImages: runs.flatMap((r) =>
        (r.assets.sceneImages ?? []).map((img) => ({
          sizeBytes: img.sizeBytes ?? 0,
          status: img.status,
        })),
      ),
      characterRefs: chars.flatMap((c) =>
        c.references.map((ref) => ({
          sizeBytes: ref.sizeBytes ?? 0,
          status: ref.status,
        })),
      ),
      thumbnails: thumbs.map((t) => ({
        sizeBytes: t.sizeBytes ?? 0,
        hasComposited: Boolean(t.compositedUrl || t.backgroundUrl),
      })),
    });

    res.json({ ...summary, cloudinaryTracked });
  }));

  app.get('/api/quota/fallback-chains', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    res.json({ chains: describeActiveFreeTierChains() });
  }));

  app.get(
    '/api/quota/diagnostics',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (_req: Request, res: Response) => {
      const report = await defaultQuotaGovernance.getDiagnostics({ forceRefresh: true });
      res.json(report);
    }),
  );

  app.patch(
    '/api/quota/governance',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const actorId = req.authSession!.user.id;
      const governance: UnifiedQuotaGovernance = defaultQuotaGovernance;

      try {
        if (typeof body.globalPaused === 'boolean') {
          await governance.setGlobalPaused(body.globalPaused, actorId);
        }

        if (typeof body.category === 'string') {
          const cat = body.category.trim() as QuotaCategory;
          if (!(QUOTA_CATEGORIES as readonly string[]).includes(cat)) {
            res.status(400).json({ error: `Invalid quota category: ${cat}` });
            return;
          }
          const dailyLimit =
            typeof body.dailyLimit === 'number' && Number.isFinite(body.dailyLimit) ? body.dailyLimit : undefined;
          const monthlyLimit =
            typeof body.monthlyLimit === 'number' && Number.isFinite(body.monthlyLimit) ? body.monthlyLimit : undefined;
          const warningThresholdPercent =
            typeof body.warningThresholdPercent === 'number' && Number.isFinite(body.warningThresholdPercent)
              ? body.warningThresholdPercent
              : undefined;
          const verified = typeof body.verified === 'boolean' ? body.verified : undefined;

          if (verified === true) {
            const currentSummary = await governance.getSummary(1, { forceRefresh: true });
            const currentCfg = currentSummary.categories.find((c) => c.config.category === cat)?.config;
            const effDaily = dailyLimit !== undefined ? Math.max(0, Math.floor(dailyLimit)) : (currentCfg?.dailyLimit ?? 0);
            const effMonthly =
              monthlyLimit !== undefined ? Math.max(0, Math.floor(monthlyLimit)) : (currentCfg?.monthlyLimit ?? 0);
            if (effDaily <= 0 && effMonthly <= 0) {
              res.status(400).json({
                error: `Cannot verify ${cat} with both daily and monthly limits set to 0. Set a documented positive free-tier cap first.`,
              });
              return;
            }
          }

          await governance.updateCategoryConfig(
            cat,
            {
              dailyLimit,
              monthlyLimit,
              warningThresholdPercent,
              paused: typeof body.paused === 'boolean' ? body.paused : undefined,
              verified,
              note: typeof body.note === 'string' ? safeString(body.note, 400) : undefined,
            },
            actorId,
          );
        }
      } catch (err) {
        if (err instanceof QuotaPersistenceError) {
          res.status(503).json({
            error: `Quota governance save failed because PostgreSQL persistence failed: ${err.message}`,
            code: err.code,
          });
          return;
        }
        throw err;
      }

      const summary = await governance.getSummary(40, { forceRefresh: true });
      await safeAudit(req, 'quota.governance.update', {
        targetType: 'quota_governance',
        targetId: typeof body.category === 'string' ? safeString(body.category, 64) : 'global',
        metadata: {
          globalPaused: summary.globalPaused,
          category: typeof body.category === 'string' ? safeString(body.category, 64) : null,
          verified: typeof body.verified === 'boolean' ? body.verified : null,
          dailyLimit: typeof body.dailyLimit === 'number' && Number.isFinite(body.dailyLimit) ? Math.floor(body.dailyLimit) : null,
          monthlyLimit: typeof body.monthlyLimit === 'number' && Number.isFinite(body.monthlyLimit) ? Math.floor(body.monthlyLimit) : null,
        },
      });
      res.json(summary);
    }),
  );

  // ------------------------------------------------------------------
  // Persistent Character Reference Library
  // ------------------------------------------------------------------
  app.get('/api/characters', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const profiles = await activeCharacterStore.listProfiles(user.id, user.role === 'admin');
    res.json({ characters: profiles });
  }));

  app.get('/api/characters/:id', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const id = safeString(req.params.id, 120);
    const profile = await activeCharacterStore.getProfileById(id);
    if (!profile) {
      res.status(404).json({ error: 'Character profile not found.' });
      return;
    }
    const user = req.authSession!.user;
    if (user.role !== 'admin' && profile.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    res.json({ character: profile });
  }));

  app.post(
    '/api/characters',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const name = safeString(body.name, 80).trim();
      if (!name) {
        res.status(400).json({ error: 'Character name is required.' });
        return;
      }
      const styleMode = body.styleMode === '2d_cartoon' ? '2d_cartoon' : 'realistic_cinematic';
      const traitsRaw = (body.immutableTraits ?? {}) as Record<string, unknown>;
      const voiceIdRaw = safeString(body.voiceId, 20);
      const validVoices = new Set(['Kore', 'Puck', 'Charon', 'Zephyr', 'Fenrir']);
      const voiceId = (validVoices.has(voiceIdRaw) ? voiceIdRaw : 'Kore') as
        | 'Kore'
        | 'Puck'
        | 'Charon'
        | 'Zephyr'
        | 'Fenrir';

      const validGenders = new Set<CharacterGender>(['boy', 'girl', 'male', 'female', 'neutral']);
      const rawGender = safeString(body.gender, 20).trim().toLowerCase() as CharacterGender;
      const explicitGender = validGenders.has(rawGender) ? rawGender : null;

      const validRoles = new Set<CharacterRole>(['hero', 'villain', 'mother', 'child', 'narrator']);
      const rawRole = safeString(body.role, 24).trim().toLowerCase() as CharacterRole;
      const explicitRole = validRoles.has(rawRole) ? rawRole : null;

      const storyTopic = safeString(body.storyTopic, 240).trim();
      const voiceLanguage = normalizeLanguageCode(safeString(body.language ?? body.voiceLanguage, 24));
      const explicitSpeechifyVoiceId = safeString(body.speechifyVoiceId, 128).trim() || null;
      const hasManualSpeed = typeof body.speechifySpeed === 'number' && Number.isFinite(body.speechifySpeed);
      const hasManualPitch = typeof body.speechifyPitch === 'number' && Number.isFinite(body.speechifyPitch);
      const autoCastEnabled = body.autoCast !== false;

      const immutableTraits = {
        canonicalAppearance: safeString(traitsRaw.canonicalAppearance ?? body.canonicalAppearance, 600),
        facialStructure: safeString(traitsRaw.facialStructure ?? body.facialStructure, 300),
        ageAppearance: safeString(traitsRaw.ageAppearance ?? body.ageAppearance ?? body.age, 120),
        hairstyle: safeString(traitsRaw.hairstyle ?? body.hairstyle, 200),
        eyeDescription: safeString(traitsRaw.eyeDescription ?? body.eyeDescription, 160),
        fixedClothing: safeString(traitsRaw.fixedClothing ?? body.fixedClothing, 300),
        accessories: safeString(traitsRaw.accessories ?? body.accessories, 200),
        visualFeatures: safeString(traitsRaw.visualFeatures ?? body.visualFeatures, 260),
      };

      const profile = await activeCharacterStore.runSerialized(async () => {
        let finalVoiceId = voiceId;
        let finalGender = explicitGender;
        let finalRole = explicitRole;
        let finalEmotion: 'sad' | 'funny' | 'islamic_calm' | 'horror' | 'neutral' | null = null;
        let finalSpeechifyVoiceId = explicitSpeechifyVoiceId;
        let finalSpeed = hasManualSpeed ? clampSpeechifySpeed(body.speechifySpeed) : 0.95;
        let finalPitch = hasManualPitch ? clampSpeechifyPitch(body.speechifyPitch) : 0;
        let voiceCasting: Parameters<typeof activeCharacterStore.createProfile>[0]['voiceCasting'] = null;

        if (autoCastEnabled) {
          const user = req.authSession!.user;
          const existingProfiles = await activeCharacterStore.listProfiles(user.id, user.role === 'admin');
          const avoidVoiceIds = existingProfiles
            .map((p) => p.speechifyVoiceId)
            .filter((v): v is string => Boolean(v));

          let availableVoices: Awaited<ReturnType<typeof fetchAllSpeechifyVoices>> = [];
          try {
            availableVoices = voiceLanguage.toLowerCase().startsWith('bn')
              ? await fetchAllSpeechifyVoices(activeSpeechifyOptions)
              : await fetchSpeechifyVoicesForLanguage(voiceLanguage, activeSpeechifyOptions);
          } catch {
            // Speechify key may not be configured yet; still compute & persist role/emotion/speed/pitch casting.
            availableVoices = [];
          }

          const casted = computeAutoVoiceCasting({
            storyTopic,
            language: voiceLanguage,
            gender: explicitGender,
            age: immutableTraits.ageAppearance,
            role: explicitRole,
            name,
            legacyVoiceId: validVoices.has(voiceIdRaw) ? voiceId : null,
            immutableTraits,
            availableVoices,
            avoidVoiceIds,
          });

          finalVoiceId = validVoices.has(voiceIdRaw) && explicitSpeechifyVoiceId ? voiceId : casted.voiceId;
          finalGender = explicitGender ?? casted.gender;
          finalRole = casted.role;
          finalEmotion = casted.topicEmotion;
          finalSpeechifyVoiceId = explicitSpeechifyVoiceId ?? casted.speechifyVoiceId;
          finalSpeed = hasManualSpeed ? clampSpeechifySpeed(body.speechifySpeed) : casted.speechifySpeed;
          finalPitch = hasManualPitch ? clampSpeechifyPitch(body.speechifyPitch) : casted.speechifyPitch;
          voiceCasting = {
            ...casted.casting,
            manualOverride: Boolean(explicitSpeechifyVoiceId || hasManualSpeed || hasManualPitch),
            speed: finalSpeed,
            pitch: finalPitch,
          };
        }

        return activeCharacterStore.createProfile({
          ownerUserId: req.authSession!.user.id,
          name,
          styleMode,
          voiceId: finalVoiceId,
          gender: finalGender,
          role: finalRole,
          storyTopic: storyTopic || null,
          voiceLanguage,
          voiceEmotion: finalEmotion,
          speechifyVoiceId: finalSpeechifyVoiceId,
          speechifySpeed: finalSpeed,
          speechifyPitch: finalPitch,
          voiceCasting,
          immutableTraits,
        });
      });
      await safeAudit(req, 'character.create', {
        targetType: 'character_profile',
        targetId: profile.id,
        metadata: {
          name: profile.name,
          styleMode: profile.styleMode,
          role: profile.role ?? null,
          voiceEmotion: profile.voiceEmotion ?? null,
          speechifyVoiceId: profile.speechifyVoiceId ?? null,
          voiceLanguage: profile.voiceLanguage ?? 'bn-BD',
          autoAssigned: Boolean(profile.voiceCasting?.autoAssigned),
        },
      });
      res.status(201).json({ character: profile });
    }),
  );

  app.patch(
    '/api/characters/:id/voice',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const charId = safeString(req.params.id, 120);
      const existing = await activeCharacterStore.getProfileById(charId);
      if (!existing) {
        res.status(404).json({ error: 'Character profile not found.' });
        return;
      }
      const user = req.authSession!.user;
      if (user.role !== 'admin' && existing.ownerUserId !== user.id) {
        res.status(403).json({ error: 'Forbidden.' });
        return;
      }
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const validGenders = new Set<CharacterGender>(['boy', 'girl', 'male', 'female', 'neutral']);
      const validRoles = new Set<CharacterRole>(['hero', 'villain', 'mother', 'child', 'narrator']);
      let nextGender: CharacterGender | null | undefined;
      if (body.gender === null || body.gender === '') {
        nextGender = null;
      } else if (typeof body.gender === 'string') {
        const g = body.gender.trim().toLowerCase() as CharacterGender;
        if (!validGenders.has(g)) {
          res.status(400).json({ error: 'Invalid gender value.' });
          return;
        }
        nextGender = g;
      }
      let nextRole: CharacterRole | null | undefined;
      if (body.role === null || body.role === '') {
        nextRole = null;
      } else if (typeof body.role === 'string') {
        const r = body.role.trim().toLowerCase() as CharacterRole;
        if (!validRoles.has(r)) {
          res.status(400).json({ error: 'Invalid character role value.' });
          return;
        }
        nextRole = r;
      }
      const nextStoryTopic =
        body.storyTopic === null
          ? null
          : typeof body.storyTopic === 'string'
            ? safeString(body.storyTopic, 240).trim() || null
            : undefined;
      const nextVoiceLanguage =
        typeof body.voiceLanguage === 'string' && body.voiceLanguage.trim()
          ? normalizeLanguageCode(safeString(body.voiceLanguage, 24))
          : undefined;
      const nextSpeechifyVoiceId =
        body.speechifyVoiceId === null || body.speechifyVoiceId === ''
          ? null
          : typeof body.speechifyVoiceId === 'string'
            ? safeString(body.speechifyVoiceId, 128).trim() || null
            : undefined;
      const nextSpeed =
        typeof body.speechifySpeed === 'number' && Number.isFinite(body.speechifySpeed)
          ? clampSpeechifySpeed(body.speechifySpeed)
          : undefined;
      const nextPitch =
        typeof body.speechifyPitch === 'number' && Number.isFinite(body.speechifyPitch)
          ? clampSpeechifyPitch(body.speechifyPitch)
          : undefined;

      const updatedCasting = existing.voiceCasting
        ? {
            ...existing.voiceCasting,
            manualOverride: true,
            ...(nextRole ? { role: nextRole } : {}),
            ...(nextVoiceLanguage ? { language: nextVoiceLanguage } : {}),
            ...(nextStoryTopic !== undefined ? { storyTopic: nextStoryTopic ?? '' } : {}),
            ...(nextSpeed !== undefined ? { speed: nextSpeed } : {}),
            ...(nextPitch !== undefined ? { pitch: nextPitch } : {}),
            reason: `Manually overridden by user (${new Date().toISOString().slice(0, 10)})`,
          }
        : undefined;

      const updated = await activeCharacterStore.updateVoiceSettings(charId, {
        gender: nextGender,
        role: nextRole,
        storyTopic: nextStoryTopic,
        voiceLanguage: nextVoiceLanguage,
        speechifyVoiceId: nextSpeechifyVoiceId,
        speechifySpeed: nextSpeed,
        speechifyPitch: nextPitch,
        ...(updatedCasting ? { voiceCasting: updatedCasting } : {}),
      });
      if (!updated) {
        res.status(404).json({ error: 'Character profile not found.' });
        return;
      }
      await safeAudit(req, 'character.voice.update', {
        targetType: 'character_profile',
        targetId: updated.id,
        metadata: {
          gender: updated.gender ?? null,
          role: updated.role ?? null,
          speechifyVoiceId: updated.speechifyVoiceId ?? null,
          speechifySpeed: updated.speechifySpeed ?? 0.95,
          speechifyPitch: updated.speechifyPitch ?? 0,
          manualOverride: true,
        },
      });
      res.json({ character: updated });
    }),
  );

  app.post(
    '/api/characters/:id/references',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const charId = safeString(req.params.id, 120);
      const profile = await activeCharacterStore.getProfileById(charId);
      if (!profile) {
        res.status(404).json({ error: 'Character profile not found.' });
        return;
      }
      const user = req.authSession!.user;
      if (user.role !== 'admin' && profile.ownerUserId !== user.id) {
        res.status(403).json({ error: 'Forbidden.' });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const source = body.source === 'flux_generated' ? 'flux_generated' : 'upload';
      const label = safeString(body.label, 80).trim() || (source === 'flux_generated' ? 'FLUX Reference Sheet' : 'Uploaded Reference');
      const setPrimary = Boolean(body.setPrimary);

      let imageBuffer: Buffer;
      let contentType: 'image/png' | 'image/jpeg' | 'image/webp';
      let width = 0;
      let height = 0;
      let promptUsed: string | null = null;

      if (source === 'upload') {
        const rawBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
        if (!rawBase64) {
          res.status(400).json({ error: 'imageBase64 is required for reference uploads.' });
          return;
        }
        const decoded = decodeBase64Image(rawBase64);
        if (!decoded) {
          res.status(400).json({ error: 'Invalid base64 image payload.' });
          return;
        }
        if (decoded.length > MAX_REFERENCE_IMAGE_BYTES) {
          res.status(413).json({ error: `Reference image exceeds maximum size of ${MAX_REFERENCE_IMAGE_BYTES} bytes.` });
          return;
        }
        const declaredMime = typeof body.contentType === 'string' ? body.contentType : undefined;
        const validated = validateImageBuffer(decoded, {
          maxBytes: MAX_REFERENCE_IMAGE_BYTES,
          declaredMimeType: declaredMime,
          requirePositiveDimensions: true,
        });
        if (!validated.ok || !validated.mimeType) {
          res.status(400).json({ error: validated.error ?? 'Invalid reference image format.' });
          return;
        }
        imageBuffer = decoded;
        contentType = validated.mimeType;
        width = validated.width;
        height = validated.height;
      } else {
        const extraPrompt = safeString(body.prompt, 600).trim();
        const traits = profile.immutableTraits;
        const generatedPrompt = [
          profile.styleMode === '2d_cartoon'
            ? 'Clean 2D animated character turnaround reference portrait, neutral studio background, even cel lighting.'
            : 'Photorealistic studio character reference portrait, neutral soft backdrop, even natural lighting, sharp focus, front-facing head and shoulders.',
          `Subject: ${profile.name}.`,
          traits.canonicalAppearance,
          traits.ageAppearance ? `Age appearance: ${traits.ageAppearance}.` : '',
          traits.facialStructure ? `Face: ${traits.facialStructure}.` : '',
          traits.hairstyle ? `Hair: ${traits.hairstyle}.` : '',
          traits.eyeDescription ? `Eyes: ${traits.eyeDescription}.` : '',
          traits.fixedClothing ? `Wearing: ${traits.fixedClothing}.` : '',
          traits.accessories ? `Accessories: ${traits.accessories}.` : '',
          traits.visualFeatures ? `Features: ${traits.visualFeatures}.` : '',
          extraPrompt,
          'NO text, NO labels, NO watermarks.',
        ]
          .filter(Boolean)
          .join(' ')
          .slice(0, 1900);

        promptUsed = generatedPrompt;
        const requestId = `req_cref_${crypto.randomBytes(6).toString('hex')}`;
        const gen = await activeFluxProvider.generateImage({
          requestId,
          idempotencyKey: `charref:${profile.id}:${crypto.createHash('sha256').update(generatedPrompt).digest('hex').slice(0, 16)}:${Date.now()}`,
          actorUserId: user.id,
          characterId: profile.id,
          purpose: 'character_reference',
          prompt: generatedPrompt,
          width: 768,
          height: 768,
        });
        if (!gen.ok || !gen.imageBuffer || !gen.imageInfo) {
          const status = gen.quotaExhausted || gen.rateLimited ? 429 : gen.blocked ? 503 : 502;
          res.status(status).json({ error: gen.error ?? 'FLUX reference generation failed.' });
          return;
        }
        imageBuffer = gen.imageBuffer;
        contentType = gen.imageInfo.mimeType ?? 'image/png';
        width = gen.imageInfo.width;
        height = gen.imageInfo.height;
      }

      const checksumSha256 = crypto.createHash('sha256').update(imageBuffer).digest('hex');
      const existingDup = profile.references.find((r) => r.checksumSha256 === checksumSha256);
      if (existingDup) {
        res.json({ character: profile, reference: existingDup, deduplicated: true });
        return;
      }

      const cloudCfg = activeCloudinaryAdapter.getConfiguration();
      if (!cloudCfg.configured) {
        res.status(503).json({
          error: `Cloudinary is required for persistent character references. Missing: ${cloudCfg.missingEnvVars.join(', ')}`,
        });
        return;
      }

      const ext = contentType === 'image/jpeg' ? 'jpg' : contentType === 'image/webp' ? 'webp' : 'png';
      const refKey = `frameforge/characters/${profile.id}/${checksumSha256.slice(0, 16)}.${ext}`;
      const upload = await activeCloudinaryAdapter.uploadImageAsset({
        namespace: 'characters',
        key: refKey,
        data: imageBuffer,
        contentType,
      });
      if (!upload.ok || !upload.publicUrl) {
        res.status(502).json({ error: upload.message || 'Cloudinary upload failed for character reference.' });
        return;
      }

      const added = await activeCharacterStore.addReference({
        characterId: profile.id,
        ownerUserId: user.id,
        label,
        cloudinaryAssetId: upload.assetId ?? null,
        cloudinaryPublicId: refKey,
        secureUrl: upload.publicUrl,
        checksumSha256,
        contentType,
        width,
        height,
        sizeBytes: imageBuffer.length,
        source,
        promptUsed,
        setPrimary,
      });

      if (!added) {
        res.status(404).json({ error: 'Character profile not found.' });
        return;
      }

      await safeAudit(req, 'character.reference.add', {
        targetType: 'character_reference',
        targetId: added.reference.id,
        metadata: { characterId: profile.id, source, deduplicated: added.deduplicated },
      });

      res.status(added.deduplicated ? 200 : 201).json({
        character: added.profile,
        reference: added.reference,
        deduplicated: added.deduplicated,
      });
    }),
  );

  app.post(
    '/api/characters/:id/references/:refId/approve',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const charId = safeString(req.params.id, 120);
      const refId = safeString(req.params.refId, 120);
      const existing = await activeCharacterStore.getProfileById(charId);
      if (!existing) {
        res.status(404).json({ error: 'Character profile not found.' });
        return;
      }
      const user = req.authSession!.user;
      if (user.role !== 'admin' && existing.ownerUserId !== user.id) {
        res.status(403).json({ error: 'Forbidden.' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const updated = await activeCharacterStore.approveReference({
        characterId: charId,
        referenceId: refId,
        approvedBy: user.id,
        setPrimary: Boolean(body.setPrimary ?? true),
      });
      if (!updated) {
        res.status(404).json({ error: 'Reference image not found.' });
        return;
      }
      await safeAudit(req, 'character.reference.approve', {
        targetType: 'character_reference',
        targetId: refId,
        metadata: { characterId: charId, setPrimary: Boolean(body.setPrimary ?? true) },
      });
      res.json({ character: updated });
    }),
  );

  app.delete(
    '/api/characters/:id/references/:refId',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const charId = safeString(req.params.id, 120);
      const refId = safeString(req.params.refId, 120);
      const existing = await activeCharacterStore.getProfileById(charId);
      if (!existing) {
        res.status(404).json({ error: 'Character profile not found.' });
        return;
      }
      const user = req.authSession!.user;
      if (user.role !== 'admin' && existing.ownerUserId !== user.id) {
        res.status(403).json({ error: 'Forbidden.' });
        return;
      }
      const result = await activeCharacterStore.deleteReference({
        characterId: charId,
        referenceId: refId,
      });
      if (!result.deleted) {
        res.status(result.blockedByRuns.length > 0 ? 409 : 404).json({
          error: result.error ?? 'Unable to delete reference image.',
          blockedByRuns: result.blockedByRuns,
        });
        return;
      }
      await safeAudit(req, 'character.reference.delete', {
        targetType: 'character_reference',
        targetId: refId,
        metadata: { characterId: charId },
      });
      res.json({ ok: true });
    }),
  );

  // ------------------------------------------------------------------
  // 2D Cartoon $0 Readiness, Manual Character Rig Pack & Prop Import
  // ------------------------------------------------------------------
  const CARTOON_ASSET_CACHE_ROOT = path.join(ARTIFACTS_DIR, 'cartoon2d_assets');
  const hasExecutableOnPath = (binary: string): boolean => {
    const rawPath = process.env.PATH ?? '';
    for (const dir of rawPath.split(path.delimiter)) {
      if (!dir) continue;
      const candidate = path.join(dir, binary);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return true;
      } catch {
        // continue
      }
    }
    return false;
  };

  app.get('/api/cartoon2d/readiness', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const cfConfig = defaultCloudflareLeonardoProvider.getConfiguration();
    const neuronBudget = await defaultWorkersAiNeuronBudget.getDailyStatus();
    const sogniConfig = activeSogniProvider.getConfiguration();
    const sparkBudget = await activeSogniProvider.getBudgetStatus();
    const strictModeEnabled = process.env.REQUIRE_AI_RASTER_ARTWORK === 'true';
    const defaultRigVersion =
      process.env.FRAMEFORGE_ENABLE_RIG_V2 === 'true' ? 'synfig-rig-v2' : 'synfig-rig-v1';
    const voiceReadiness = await activeVoiceManager.checkReadiness(activeSpeechifyOptions);

    res.json({
      strictModeEnabled,
      defaultRigVersion,
      voiceReadiness: {
        ready: voiceReadiness.ready,
        mithiHealthy: voiceReadiness.mithiHealthy,
        speechifyHealthy: voiceReadiness.speechifyHealthy,
      },
      providers: {
        cloudflareLeonardo: {
          enabled: cfConfig.enabled,
          configured: cfConfig.configured,
          zeroCostConfirmed: cfConfig.zeroCostConfirmed,
          paidPlanBlocked: cfConfig.paidPlanBlocked,
          eligibleForOpaqueEnvironments: cfConfig.eligibleForLiveGeneration,
          supportsTransparency: false,
          supportsReferenceConditioning: false,
          missingEnvVars: cfConfig.missingEnvVars,
        },
        sogniKreaTurbo: {
          enabled: sogniConfig.enabled,
          configured: sogniConfig.configured,
          zeroCostConfirmed: sogniConfig.zeroCostConfirmed,
          paymentMethodExempt: sogniConfig.paymentMethodExempt,
          paidSparkBlocked: sogniConfig.paidSparkBlocked,
          eligibleForOpaqueEnvironments:
            sogniConfig.eligibleForLiveGeneration && !sparkBudget.pausedQuotaExhausted,
          eligibleForConceptAndReferenceEdits:
            sogniConfig.eligibleForLiveGeneration && !sparkBudget.pausedQuotaExhausted,
          supportsTransparency: false,
          supportsReferenceConditioning: true,
          missingEnvVars: sogniConfig.missingEnvVars,
        },
        fluxCartoonEnabled: false,
        geminiImageEligible: false,
      },
      neuronBudget,
      sparkBudget,
      tools: {
        ffmpeg: hasExecutableOnPath('ffmpeg'),
        ffprobe: hasExecutableOnPath('ffprobe'),
        synfig: hasExecutableOnPath('synfig'),
        rsvgConvert: hasExecutableOnPath('rsvg-convert'),
      },
      supportedPropKinds: [...ALL_PROP_KINDS],
    });
  }));

  const VALID_ARTWORK_PROVIDERS = new Set<RegisteredArtworkProviderId>([
    'sogni-krea-2-turbo',
    'cloudflare-leonardo-phoenix',
    'cloudflare-leonardo-lucid',
    'sensenova-u1.6-lite',
    'flux-2-klein-4b',
  ]);

  app.get('/api/artwork/providers', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const snapshot = await activeArtworkRegistry.getSanitizedSnapshot();
    res.json(snapshot);
  }));

  app.get('/api/artwork/providers/history', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const snapshot = await activeArtworkRegistry.getSanitizedSnapshot();
    res.json({
      checkedAt: snapshot.checkedAt,
      history: snapshot.recentHistory,
      errors: snapshot.recentErrors,
    });
  }));

  app.patch(
    '/api/artwork/providers/:providerId',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (req: Request, res: Response) => {
      const providerId = safeString(req.params.providerId, 80).trim() as RegisteredArtworkProviderId;
      if (!VALID_ARTWORK_PROVIDERS.has(providerId)) {
        res.status(404).json({ error: `Unknown artwork provider: ${providerId}` });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (
        (body.maxDailySpendUsd !== undefined && Number(body.maxDailySpendUsd) !== 0) ||
        (body.maxMonthlySpendUsd !== undefined && Number(body.maxMonthlySpendUsd) !== 0)
      ) {
        res.status(400).json({ error: 'maxDailySpendUsd and maxMonthlySpendUsd must remain $0 under strict $0 policy.' });
        return;
      }
      try {
        const updatedProvider = await activeArtworkRegistry.updateProviderConfig(providerId, {
          enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
          priority: typeof body.priority === 'number' ? Math.trunc(body.priority) : undefined,
          dailyGenerationLimit:
            typeof body.dailyGenerationLimit === 'number' ? Math.trunc(body.dailyGenerationLimit) : undefined,
          monthlyGenerationLimit:
            typeof body.monthlyGenerationLimit === 'number' ? Math.trunc(body.monthlyGenerationLimit) : undefined,
          maxDailySpendUsd: 0,
          maxMonthlySpendUsd: 0,
          defaultWidth: typeof body.defaultWidth === 'number' ? Math.trunc(body.defaultWidth) : undefined,
          defaultHeight: typeof body.defaultHeight === 'number' ? Math.trunc(body.defaultHeight) : undefined,
          defaultSteps: typeof body.defaultSteps === 'number' ? Math.trunc(body.defaultSteps) : undefined,
          paused: typeof body.paused === 'boolean' ? body.paused : undefined,
          pauseReason: typeof body.pauseReason === 'string' ? safeString(body.pauseReason, 300) : undefined,
        });
        await safeAudit(req, 'artwork.provider.update', {
          targetType: 'artwork_provider',
          targetId: providerId,
          metadata: {
            enabled: updatedProvider.enabled,
            priority: updatedProvider.priority,
            dailyGenerationLimit: updatedProvider.dailyGenerationLimit,
            monthlyGenerationLimit: updatedProvider.monthlyGenerationLimit,
            paused: updatedProvider.paused,
          },
        });
        const snapshot = await activeArtworkRegistry.getSanitizedSnapshot();
        res.json({ provider: updatedProvider, snapshot });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update artwork provider.' });
      }
    }),
  );

  app.post(
    '/api/artwork/providers/:providerId/pause',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (req: Request, res: Response) => {
      const providerId = safeString(req.params.providerId, 80).trim() as RegisteredArtworkProviderId;
      if (!VALID_ARTWORK_PROVIDERS.has(providerId)) {
        res.status(404).json({ error: `Unknown artwork provider: ${providerId}` });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const paused = body.paused !== false;
      const reason = safeString(body.reason, 300).trim() || 'Paused manually by administrator.';
      const updatedProvider = paused
        ? await activeArtworkRegistry.pauseOnQuotaExhausted(providerId, reason)
        : await activeArtworkRegistry.resumeProvider(providerId);

      await safeAudit(req, 'artwork.provider.pause_toggle', {
        targetType: 'artwork_provider',
        targetId: providerId,
        metadata: { paused: updatedProvider.paused, pauseReason: updatedProvider.pauseReason },
      });
      const snapshot = await activeArtworkRegistry.getSanitizedSnapshot();
      res.json({ provider: updatedProvider, snapshot });
    }),
  );

  app.patch(
    '/api/artwork/routing',
    requireAuth,
    requireRole('admin'),
    asyncHandler(async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const task = safeString(body.task, 60).trim() as ArtworkTaskType;
      if (!ARTWORK_TASKS.includes(task)) {
        res.status(400).json({ error: `Invalid artwork task: ${task}` });
        return;
      }
      const rawOrder = Array.isArray(body.providerOrder) ? body.providerOrder : [];
      const providerOrder = rawOrder
        .map((item) => safeString(item, 80).trim() as RegisteredArtworkProviderId)
        .filter((pid) => VALID_ARTWORK_PROVIDERS.has(pid));

      try {
        const routing = await activeArtworkRegistry.updateTaskRouting(task, providerOrder);
        await safeAudit(req, 'artwork.routing.update', {
          targetType: 'artwork_routing',
          targetId: task,
          metadata: { providerOrder: routing[task] },
        });
        const snapshot = await activeArtworkRegistry.getSanitizedSnapshot();
        res.json({ routing, snapshot });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid routing update.' });
      }
    }),
  );

  app.post(
    '/api/artwork/providers/sogni-krea-2-turbo/check-account',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const eligibility = await activeSogniProvider.checkAccountEligibility();
      await safeAudit(req, 'artwork.provider.sogni_account_check', {
        targetType: 'artwork_provider',
        targetId: 'sogni-krea-2-turbo',
        metadata: {
          eligibleForFreeGeneration: eligibility.eligibleForFreeGeneration,
          requiresPaymentVerification: eligibility.requiresPaymentVerification,
          freeSparkAvailable: eligibility.freeSparkAvailable,
        },
      });
      const snapshot = await activeArtworkRegistry.getSanitizedSnapshot();
      res.json({ eligibility, snapshot });
    }),
  );

  app.get(
    '/api/artwork/library',
    requireAuth,
    asyncHandler(async (req: Request, res: Response) => {
      const category = safeString(req.query.category, 64) as ArtworkLibraryCategory | undefined;
      const characterIdentityKey = safeString(req.query.characterIdentityKey, 128) || undefined;
      const approvalStatus = safeString(req.query.approvalStatus, 32) || undefined;
      const limit = Number(req.query.limit) || 50;
      const offset = Number(req.query.offset) || 0;

      const result = await listLibraryAssets({
        category,
        characterIdentityKey,
        approvalStatus,
        limit,
        offset,
      });
      res.json(result);
    }),
  );

  app.post(
    '/api/artwork/library/import',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const body = req.body ?? {};
      const kind = safeString(body.kind, 64) || 'character_reference';
      const category = safeString(body.category, 64) as ArtworkLibraryCategory | undefined;
      const prompt = safeString(body.prompt, 12000) || 'Imported library asset';
      const characterIdentityKey = safeString(body.characterIdentityKey, 128) || undefined;
      const environmentType = safeString(body.environmentType, 64) || undefined;
      const base64Data = typeof body.dataBase64 === 'string' ? body.dataBase64 : '';
      if (!base64Data) {
        res.status(400).json({ error: 'dataBase64 is required.' });
        return;
      }

      const buffer = Buffer.from(base64Data.replace(/^data:image\/\w+;base64,/, ''), 'base64');
      if (buffer.length < 32 || buffer.length > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'Asset size must be between 32 bytes and 10 MB.' });
        return;
      }

      const sha = crypto.createHash('sha256').update(buffer).digest('hex');
      const width = Number(body.width) || 1024;
      const height = Number(body.height) || 1024;

      const storage = getStorageAdapter('cloudinary');
      const result = await saveCartoonArtworkToLibrary(storage, {
        kind: kind as any,
        category,
        data: buffer,
        checksumSha256: sha,
        width,
        height,
        prompt,
        characterIdentityKey,
        environmentType,
        tags: Array.isArray(body.tags) ? body.tags.map((t: unknown) => safeString(t, 32)) : [],
        provenance: {
          source: (body.provenance?.source as any) ?? 'artist_created',
          license: safeString(body.provenance?.license, 200) || 'Permissive',
          commercialUseAllowed: true,
          costUsd: 0,
        },
      });

      await safeAudit(req, 'artwork.library.import', {
        targetType: 'artwork_library_asset',
        targetId: result.publicId ?? sha,
        metadata: { kind, category, reused: result.reused },
      });

      res.json(result);
    }),
  );

  app.patch(
    '/api/artwork/library/:id/review',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const assetId = safeString(req.params.id, 128);
      const status = safeString(req.body?.approvalStatus, 32);
      if (status !== 'approved' && status !== 'rejected' && status !== 'pending') {
        res.status(400).json({ error: 'Invalid approval status: must be approved, rejected, or pending.' });
        return;
      }
      const outcome = await reviewLibraryAsset(assetId, status);
      await safeAudit(req, 'artwork.library.review', {
        targetType: 'artwork_library_asset',
        targetId: assetId,
        metadata: { approvalStatus: status },
      });
      res.json(outcome);
    }),
  );

  app.get(
    '/api/artwork/production-plan',
    requireAuth,
    asyncHandler(async (_req: Request, res: Response) => {
      const plan = await defaultMonthlyProductionManager.getProductionStatus();
      res.json(plan);
    }),
  );

  app.post(
    '/api/artwork/episodes/:id/audit-assets',
    requireAuth,
    asyncHandler(async (req: Request, res: Response) => {
      const episodeId = safeString(req.params.id, 128);
      const manifest: EpisodeManifest =
        req.body?.manifest && typeof req.body.manifest === 'object'
          ? req.body.manifest
          : {
              schemaVersion: 1,
              id: episodeId,
              title: `Episode ${episodeId}`,
              synopsis: 'Episode asset audit',
              genre: 'cartoon',
              audience: 'all',
              fps: 24,
              width: 1920,
              height: 1080,
              targetDurationSeconds: 120,
              totalPlannedDurationSeconds: 120,
              characters: Array.isArray(req.body?.characters) ? req.body.characters : [],
              scenes: Array.isArray(req.body?.scenes) ? req.body.scenes : [],
              storyArc: { hook: '', setup: '', conflict: '', climax: '', resolution: '' },
              engine: 'synfig',
              secondaryEngineEvaluated: { name: 'OpenToonz', adopted: false, rationale: 'Synfig chosen' },
            };

      const storage = getStorageAdapter('cloudinary');
      const audit = await auditEpisodeAssets(manifest, storage);
      res.json(audit);
    }),
  );

  app.get(
    '/api/artwork/character-packs',
    requireAuth,
    asyncHandler(async (_req: Request, res: Response) => {
      const packs = await defaultCharacterPackFactory.listPacks();
      res.json({ packs });
    }),
  );

  app.get(
    '/api/artwork/character-packs/:id',
    requireAuth,
    asyncHandler(async (req: Request, res: Response) => {
      const packId = safeString(req.params.id, 128);
      const pack = await defaultCharacterPackFactory.getPack(packId);
      if (!pack) {
        res.status(404).json({ error: 'Character pack not found.' });
        return;
      }
      res.json({ pack });
    }),
  );

  app.patch(
    '/api/artwork/character-packs/:id/review',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const packId = safeString(req.params.id, 128);
      const status = safeString(req.body?.approvalStatus, 32);
      if (status !== 'approved' && status !== 'rejected' && status !== 'pending') {
        res.status(400).json({ error: 'Invalid approval status: must be approved, rejected, or pending.' });
        return;
      }
      const pack = await defaultCharacterPackFactory.reviewPack(packId, status);
      if (!pack) {
        res.status(404).json({ error: 'Character pack not found.' });
        return;
      }
      await safeAudit(req, 'artwork.character_pack.review', {
        targetType: 'character_pack',
        targetId: packId,
        metadata: { approvalStatus: status },
      });
      res.json({ pack });
    }),
  );

  app.get('/api/characters/:id/cartoon-pack', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const charId = safeString(req.params.id, 120);
    const profile = await activeCharacterStore.getProfileById(charId);
    if (!profile) {
      res.status(404).json({ error: 'Character profile not found.' });
      return;
    }
    const user = req.authSession!.user;
    if (user.role !== 'admin' && profile.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const design = mapLibraryProfileToCartoonDesign(profile, { rigVersion: 'synfig-rig-v2' });
    const report = inspectManualCharacterPackStatus(CARTOON_ASSET_CACHE_ROOT, design);
    res.json({
      pack: {
        ...report,
        characterDir: undefined, // Never leak absolute server paths to client.
      },
    });
  }));

  app.post(
    '/api/characters/:id/cartoon-pack/asset',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const charId = safeString(req.params.id, 120);
      const profile = await activeCharacterStore.getProfileById(charId);
      if (!profile) {
        res.status(404).json({ error: 'Character profile not found.' });
        return;
      }
      const user = req.authSession!.user;
      if (user.role !== 'admin' && profile.ownerUserId !== user.id) {
        res.status(403).json({ error: 'Forbidden.' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const slot = safeString(body.slot, 120).trim();
      const rawImage = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
      const originTypeRaw = safeString(body.originType, 40).trim();
      const originType: ManualArtworkOriginType =
        originTypeRaw === 'consumer_web_ai_export' || originTypeRaw === 'offline_cpu_cutout'
          ? originTypeRaw
          : 'manual_artist_png';
      const originTool = safeString(body.originTool, 160).trim();
      const licenseNote = safeString(body.licenseNote, 400).trim();
      const licenseConfirmed = body.licenseConfirmed === true;
      const costUsd = body.costUsd === undefined ? 0 : Number(body.costUsd);
      if (!Number.isFinite(costUsd) || costUsd !== 0) {
        res.status(400).json({ error: 'costUsd must be 0 under the strict $0 policy.' });
        return;
      }

      if (!slot || !rawImage) {
        res.status(400).json({ error: 'slot and imageBase64 are required.' });
        return;
      }
      const cleaned = rawImage.replace(/^data:image\/png;base64,/i, '').trim();
      if (!cleaned || !/^[A-Za-z0-9+/=\s]+$/.test(cleaned)) {
        res.status(400).json({ error: 'Invalid base64 PNG payload.' });
        return;
      }
      const pngBuffer = Buffer.from(cleaned, 'base64');

      const design = mapLibraryProfileToCartoonDesign(profile, { rigVersion: 'synfig-rig-v2' });
      try {
        const saved = saveSingleManualCharacterAsset({
          cacheRootDir: CARTOON_ASSET_CACHE_ROOT,
          character: design,
          slot,
          pngBuffer,
          originType,
          originTool,
          licenseNote,
          licenseConfirmed,
          costUsd,
        });
        await safeAudit(req, 'character.cartoon_pack.upload', {
          targetType: 'character_profile',
          targetId: profile.id,
          metadata: { slot, sha256: saved.sha256, originType, width: saved.width, height: saved.height },
        });
        const report = inspectManualCharacterPackStatus(CARTOON_ASSET_CACHE_ROOT, design);
        res.status(201).json({
          uploaded: saved,
          pack: { ...report, characterDir: undefined },
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Asset validation failed.' });
      }
    }),
  );

  app.get('/api/characters/:id/cartoon-pack/preview', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const charId = safeString(req.params.id, 120);
    const slot = safeString(req.query.slot, 120).trim();
    if (!slot) {
      res.status(400).json({ error: 'slot query parameter is required.' });
      return;
    }
    const profile = await activeCharacterStore.getProfileById(charId);
    if (!profile) {
      res.status(404).json({ error: 'Character profile not found.' });
      return;
    }
    const user = req.authSession!.user;
    if (user.role !== 'admin' && profile.ownerUserId !== user.id) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const design = mapLibraryProfileToCartoonDesign(profile, { rigVersion: 'synfig-rig-v2' });
    const filePath = resolveVerifiedManualCharacterAssetPath(CARTOON_ASSET_CACHE_ROOT, design, slot);
    if (!filePath) {
      res.status(404).json({ error: 'Asset not found.' });
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.sendFile(filePath);
  }));

  app.post(
    '/api/cartoon2d/props/import',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const kind = safeString(body.kind, 60).trim().toLowerCase();
      const tintHex = safeString(body.tintHex, 20).trim() || undefined;
      const rawImage = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
      const originTypeRaw = safeString(body.originType, 40).trim();
      const originType: ManualArtworkOriginType =
        originTypeRaw === 'consumer_web_ai_export' || originTypeRaw === 'offline_cpu_cutout'
          ? originTypeRaw
          : 'manual_artist_png';
      const originTool = safeString(body.originTool, 160).trim();
      const licenseNote = safeString(body.licenseNote, 400).trim();
      const licenseConfirmed = body.licenseConfirmed === true;
      const costUsd = body.costUsd === undefined ? 0 : Number(body.costUsd);
      if (!Number.isFinite(costUsd) || costUsd !== 0) {
        res.status(400).json({ error: 'costUsd must be 0 under the strict $0 policy.' });
        return;
      }

      if (!kind || !rawImage) {
        res.status(400).json({ error: 'kind and imageBase64 are required.' });
        return;
      }
      let targetPath: string;
      try {
        targetPath = getPropAssetPath({
          kind,
          tintHex,
          cacheRootDir: CARTOON_ASSET_CACHE_ROOT,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unsupported prop kind.' });
        return;
      }
      const cleaned = rawImage.replace(/^data:image\/png;base64,/i, '').trim();
      if (!cleaned || !/^[A-Za-z0-9+/=\s]+$/.test(cleaned)) {
        res.status(400).json({ error: 'Invalid base64 PNG payload.' });
        return;
      }
      const pngBuffer = Buffer.from(cleaned, 'base64');
      try {
        const record = validateAndImportManualPropAsset({
          targetSvgOrPngPath: targetPath,
          propKind: kind,
          pngBuffer,
          originType,
          originTool,
          licenseNote,
          licenseConfirmed,
          costUsd,
          cacheRootDir: CARTOON_ASSET_CACHE_ROOT,
        });
        await safeAudit(req, 'cartoon2d.prop.import', {
          targetType: 'cartoon_prop',
          targetId: kind,
          metadata: { sha256: record.sha256, originType, width: record.width, height: record.height },
        });
        res.status(201).json({
          prop: {
            ...record,
            targetPngPath: undefined,
          },
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Prop validation failed.' });
      }
    }),
  );

  // ------------------------------------------------------------------
  // Thumbnail Studio (Gemini Director + FLUX + Separate SVG Overlay)
  // ------------------------------------------------------------------
  app.get('/api/thumbnails', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const productionRunId = safeString(req.query.productionRunId, 120).trim() || undefined;
    const thumbnails = await activeThumbnailService.listThumbnails({
      ownerUserId: user.id,
      productionRunId,
      includeAll: user.role === 'admin',
    });
    res.json({ thumbnails });
  }));

  app.post(
    '/api/thumbnails/plan',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const title = safeString(body.title, 120).trim();
      const prompt = safeString(body.prompt, 1500).trim();
      if (!title || !prompt) {
        res.status(400).json({ error: 'title and prompt are required.' });
        return;
      }
      const style: ThumbnailStyle = body.style === '2d_cartoon' ? '2d_cartoon' : 'realistic_cinematic';
      const thumbnail = await activeThumbnailService.planThumbnail({
        ownerUserId: req.authSession!.user.id,
        productionRunId: safeString(body.productionRunId, 120).trim() || null,
        title,
        prompt,
        synopsis: safeString(body.synopsis, 1000).trim() || undefined,
        style,
        brandLabel: safeString(body.brandLabel, 32).trim() || undefined,
      });
      await safeAudit(req, 'thumbnail.plan', {
        targetType: 'thumbnail_asset',
        targetId: thumbnail.id,
        metadata: { style, productionRunId: thumbnail.productionRunId },
      });
      res.status(201).json({ thumbnail });
    }),
  );

  app.post(
    '/api/thumbnails/generate',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const thumbnailId = safeString(body.thumbnailId, 120).trim() || undefined;
      const style: ThumbnailStyle | undefined =
        body.style === '2d_cartoon'
          ? '2d_cartoon'
          : body.style === 'realistic_cinematic'
            ? 'realistic_cinematic'
            : undefined;
      const result = await activeThumbnailService.generateThumbnail({
        ownerUserId: req.authSession!.user.id,
        thumbnailId,
        productionRunId: safeString(body.productionRunId, 120).trim() || null,
        style,
        headlineOverride: safeString(body.headline, 50).trim() || undefined,
        brandLabel: safeString(body.brandLabel, 32).trim() || undefined,
        promptOverride: safeString(body.prompt, 1800).trim() || undefined,
        seed: typeof body.seed === 'number' && Number.isInteger(body.seed) && body.seed >= 0 ? body.seed : undefined,
      });
      await safeAudit(req, 'thumbnail.generate', {
        targetType: 'thumbnail_asset',
        targetId: result.record.id,
        metadata: { ok: result.ok, status: result.record.status },
      });
      if (!result.ok) {
        const status =
          result.record.status === 'blocked_quota'
            ? 429
            : result.record.status === 'blocked_not_configured'
              ? 503
              : 502;
        res.status(status).json({ error: result.error, thumbnail: result.record });
        return;
      }
      res.json({ thumbnail: result.record });
    }),
  );

  app.post(
    '/api/thumbnails/:id/approve',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const id = safeString(req.params.id, 120);
      const existing = await activeThumbnailService.getThumbnailById(id);
      if (!existing) {
        res.status(404).json({ error: 'Thumbnail not found.' });
        return;
      }
      const user = req.authSession!.user;
      if (user.role !== 'admin' && existing.ownerUserId !== user.id) {
        res.status(403).json({ error: 'Forbidden.' });
        return;
      }
      const approved = await activeThumbnailService.approveThumbnail({ id, approvedBy: user.id });
      await safeAudit(req, 'thumbnail.approve', {
        targetType: 'thumbnail_asset',
        targetId: id,
        metadata: { productionRunId: existing.productionRunId },
      });
      res.json({ thumbnail: approved });
    }),
  );

  app.post(
    '/api/thumbnails/:id/reject',
    requireAuth,
    requireRole('admin', 'operator'),
    asyncHandler(async (req: Request, res: Response) => {
      const id = safeString(req.params.id, 120);
      const existing = await activeThumbnailService.getThumbnailById(id);
      if (!existing) {
        res.status(404).json({ error: 'Thumbnail not found.' });
        return;
      }
      const user = req.authSession!.user;
      if (user.role !== 'admin' && existing.ownerUserId !== user.id) {
        res.status(403).json({ error: 'Forbidden.' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rejected = await activeThumbnailService.rejectThumbnail({
        id,
        rejectedBy: user.id,
        reason: safeString(body.reason, 300),
      });
      await safeAudit(req, 'thumbnail.reject', {
        targetType: 'thumbnail_asset',
        targetId: id,
      });
      res.json({ thumbnail: rejected });
    }),
  );

  app.use('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  // Safe Express 4 error middleware: never leak DATABASE_URL, SQL text, stack traces, or driver errors to clients.
  // Log only sanitized error code and redacted message on the server so Render logs reveal real DB failures.
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    const isDbErr = isDbConnectivityError(err);
    const status = isDbErr
      ? 503
      : isDuplicateKeyError(err)
        ? 409
        : 500;
    const safe = isDbErr ? recordDbError(err) : extractSafeDbError(err);
    console.error(
      `[api] ${req.method} ${req.path} -> ${status}${safe.code ? ` [code=${safe.code}]` : ''}: ${safe.message}`,
    );
    const message = sanitizeDbError(err, 'Internal server error.');
    res.status(status).json({ error: message });
  });

  return app;
}

async function createServer() {
  const app = createApp();

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Frameforge Phase 2 server listening on http://localhost:${PORT}`);
    void defaultPipelineEngine.reconcileOrphanedRuns().catch((err) => {
      const safe = recordDbError(err);
      console.warn(
        `[recovery] Startup reconciliation encountered an unexpected error (server remains healthy)${safe.code ? ` [code=${safe.code}]` : ''}: ${safe.message}`,
      );
    });
    void defaultVoiceManager
      .resumePausedBnJobs({
        cacheDirResolver: (episodeId) => path.join(ARTIFACTS_DIR, 'voice_cache', episodeId),
      })
      .then((res) => {
        if (res.resumed > 0) {
          console.log(`[voice-auto-resume] Resumed ${res.resumed} paused bn-BD voice job(s) (${res.completed} completed, ${res.failed} failed).`);
        }
      })
      .catch((err) => {
        console.warn(`[voice-auto-resume] Voice job auto-resume skipped: ${err instanceof Error ? err.message : String(err)}`);
      });
    void defaultPipelineEngine
      .resumePausedVoiceRunsAutomatically()
      .then((res) => {
        if (res.resumedRunIds.length > 0) {
          console.log(`[voice-auto-resume] Auto-resumed ${res.resumedRunIds.length} paused bn-BD production run(s).`);
        }
      })
      .catch((err) => {
        console.warn(`[voice-auto-resume] Production run auto-resume skipped: ${err instanceof Error ? err.message : String(err)}`);
      });
  });

  const shutdown = () => {
    server.close(() => {
      void closeDb().finally(() => process.exit(0));
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

const isMainModule =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  createServer().catch((err) => {
    console.error('Failed to start server:', sanitizeDbError(err, 'Server startup failed.'));
    process.exit(1);
  });
}
