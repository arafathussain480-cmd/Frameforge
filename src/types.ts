export type NavSection =
  | 'overview'
  | 'modes'
  | 'test-lab'
  | 'jobs'
  | 'history'
  | 'storage'
  | 'settings';

export type ProductionMode = '2d_cartoon' | 'realistic_cinematic';

export type JobActionType =
  | 'probe-only'
  | 'synfig-ffmpeg-smoke-test'
  | 'provider-capability-audit';

export type JobStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'cancelled';

export type CheckpointStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface JobCheckpoint {
  id: string;
  label: string;
  status: CheckpointStatus;
  updatedAt: string | null;
  detail: string | null;
}

export interface JobLogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface RenderJob {
  id: string;
  title: string;
  mode: ProductionMode;
  action: JobActionType;
  engine: string;
  status: JobStatus;
  retryCount: number;
  maxRetries: number;
  resumable: boolean;
  externalRunId: string | null;
  externalRunUrl: string | null;
  workerProvider: string;
  quotaNote: string;
  errorMessage: string | null;
  checkpoints: JobCheckpoint[];
  logs: JobLogEntry[];
  resourceLimits: {
    maxRuntimeMinutes: number;
    maxMemoryMb: number;
    maxRetries: number;
    estimatedCostUsd: number;
  };
  artifactId: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface WorkerConfigurationSummary {
  provider: 'cloudflare' | 'github-actions' | 'custom-http' | 'unconfigured';
  configured: boolean;
  displayName: string;
  isTemporaryCandidate: boolean;
  missingEnvVars: string[];
  targetLabel: string | null;
  callbackConfigured: boolean;
  notes: string;
}

export interface CloudflareConfigDiagnostics {
  configured: boolean;
  lengthValid: boolean;
  workerUrlValid: boolean;
  providerSelected: boolean;
}

export interface CloudflareHealthResult {
  configured: boolean;
  reachable: boolean;
  status: 'connected' | 'not_configured' | 'configuration_incomplete' | 'unreachable' | 'degraded';
  message: string;
  checkedAt: string;
  apiVersion: string | null;
  githubConfigured: boolean | null;
  authConfigured: boolean | null;
  corsConfigured: boolean | null;
  missingOnWorker: string[];
  target: {
    owner: string;
    repo: string;
    workflow_file: string;
    branch: string;
  } | null;
  persistenceMode: string | null;
  durableStorageConfigured: boolean | null;
  diagnostics?: CloudflareConfigDiagnostics;
}

export interface WorkerAvailabilityResult {
  configured: boolean;
  reachable: boolean;
  status: 'ready' | 'worker_not_configured' | 'unreachable' | 'auth_error';
  message: string;
  checkedAt: string;
  details: {
    repository?: string;
    workflowFile?: string;
    workflowState?: string;
    latestRunId?: string | null;
    latestRunStatus?: string | null;
    latestRunConclusion?: string | null;
    latestRunUrl?: string | null;
  };
}

export type DiagnosticOverallStatus =
  | 'not_configured'
  | 'configuration_incomplete'
  | 'connected'
  | 'workflow_unavailable'
  | 'running'
  | 'completed'
  | 'failed';

export interface DiagnosticCheckItem {
  id:
    | 'config'
    | 'auth'
    | 'repository'
    | 'workflow'
    | 'dispatch_permission'
    | 'execution'
    | 'artifacts';
  label: string;
  status: 'passed' | 'warning' | 'failed' | 'not_configured' | 'not_tested';
  detail: string;
  resolution?: string | null;
}

export interface WorkerDiagnosticsReport {
  overallStatus: DiagnosticOverallStatus;
  statusLabel: string;
  message: string;
  checkedAt: string;
  checks: DiagnosticCheckItem[];
  rateLimit: {
    remaining: number | null;
    limit: number | null;
    resetAt: string | null;
  };
  usage: {
    available: boolean;
    totalMinutesUsed: number | null;
    includedMinutes: number | null;
    note: string;
  };
  latestRun: {
    id: string | null;
    status: string | null;
    conclusion: string | null;
    url: string | null;
    artifactCount: number;
  } | null;
  troubleshooting: string | null;
}

export interface WorkerTestReport {
  schemaVersion: number;
  generatedAt: string;
  action: string;
  status: 'completed' | 'failed' | 'not_tested';
  error: string | null;
  workerEnvironment: {
    provider: string;
    os: string | null;
    cpuCores: number | null;
    ramTotalMb: number | null;
    ramAvailableMb: number | null;
    diskTotalMb: number | null;
    diskAvailableMb: number | null;
  };
  tools: {
    synfigInstalled: boolean | null;
    synfigVersion: string | null;
    ffmpegInstalled: boolean | null;
    ffmpegVersion: string | null;
  };
  checks: {
    workerConfigured: boolean;
    synfigInstalled: boolean | null;
    ffmpegInstalled: boolean | null;
    resourcesChecked: boolean;
    projectCreated: boolean | null;
    renderCompleted: boolean | null;
    framesDiffer?: boolean | null;
    frameCount?: number | null;
    outputVerified: boolean | null;
  };
  artifact: {
    filename: string | null;
    sizeBytes: number;
    codec: string | null;
    width: number;
    height: number;
    durationSeconds: number;
  };
}

export interface RenderArtifact {
  id: string;
  jobId: string;
  mode: ProductionMode;
  filename: string;
  localPath: string | null;
  externalUrl: string | null;
  sizeBytes: number;
  codec: string | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  verifiedPlayable: boolean;
  validationNote: string;
  storageLocation: 'local' | 'github-actions-artifact' | 'unverified';
  createdAt: string;
}

export interface StorageStats {
  artifactsDirectory: string;
  artifactFileCount: number;
  artifactTotalBytes: number;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  status: 'measured' | 'not_tested';
}

export interface FirebaseStatus {
  configured: boolean;
  projectId: string | null;
  authReady: boolean;
  firestoreReady: boolean;
  note: string;
}

export interface CostProtectionSettings {
  freeFirstOnly: boolean;
  paidApiCallsEnabled: boolean;
  autoUpgradeBlocked: boolean;
  adminApprovalRequiredForPaid: boolean;
  stopOnQuotaExhaustion: boolean;
  singleAccountPolicyEnforced: boolean;
  monthlyPaidBudgetCapUsd: number;
  artifactRetentionDays: number;
}

export interface SystemStatus {
  phase: number;
  serverTime: string;
  jobCounts: {
    total: number;
    completed: number;
    running: number;
    failed: number;
    paused: number;
  };
  worker: WorkerConfigurationSummary;
  cloudflare?: WorkerConfigurationSummary;
  cloudflareDiagnostics?: CloudflareConfigDiagnostics;
  availableAdapters: WorkerConfigurationSummary[];
  firebase: FirebaseStatus;
  storage: StorageStats;
  costProtection: CostProtectionSettings;
  lastTestReport: WorkerTestReport | null;
  engineStatus: {
    cartoon2d: {
      primaryEngine: string;
      secondaryCandidate: string;
      status: 'worker_not_configured' | 'verified' | 'failed' | 'not_tested';
    };
    realisticCinematic: {
      engineType: string;
      trackedProviders: number;
      status: 'provider_verified' | 'not_tested';
    };
  };
  freeTierUsage: {
    githubActionsMinutesUsed: number | null;
    hostedVideoQuotaUsed: number | null;
    note: string;
  };
}

export type ProviderTestStatus =
  | 'not_tested'
  | 'evaluating'
  | 'verified_free'
  | 'quota_exhausted'
  | 'unavailable'
  | 'paid_only_blocked';

export interface ProviderEvaluation {
  id: string;
  providerName: string;
  modelName: string;
  freeQuota: string;
  maxClipDuration: string;
  resolution: string;
  watermark: string;
  commercialUsePermission: string;
  apiAvailability: string;
  testStatus: ProviderTestStatus;
  notes: string;
  lastVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SetupBundle {
  workflowPath: string;
  scriptPath: string;
  sifGeneratorPath: string;
  readmePath: string;
  requiredServerEnvVars: string[];
  optionalServerEnvVars: string[];
  githubRepoSecrets: string[];
}

export interface StorageProviderSummary {
  provider: 'cloudinary' | 'local';
  configured: boolean;
  durable: boolean;
  freeTierSummary: string;
  missingEnvVars: string[];
  notes: string;
}

export type PublishPlatform = 'youtube' | 'facebook_page' | 'facebook_reel' | 'manual_package';

export interface PublishingProviderSummary {
  platform: PublishPlatform;
  configured: boolean;
  missingEnvVars: string[];
  requiresExplicitOwnerAuthorization: boolean;
  notes: string;
}

export interface FacebookPageInfo {
  id: string;
  name: string;
  category: string | null;
  tasks: string[];
  canPublish: boolean;
}

export interface FacebookConnectionStatus {
  configured: boolean;
  connected: boolean;
  needsReauthorization: boolean;
  expiresAt: string | null;
  expiresInSeconds: number | null;
  selectedPageId: string | null;
  pages: FacebookPageInfo[];
  missingEnvVars: string[];
  requiredScopes: string[];
  callbackPath: string;
  encryptionConfigured: boolean;
  graphApiVersion: string;
  note: string;
}

export interface PublishDestinationResult {
  platform: PublishPlatform;
  status: 'pending' | 'published' | 'scheduled' | 'failed' | 'skipped';
  pageId: string | null;
  pageName: string | null;
  postId: string | null;
  postUrl: string | null;
  attempts: number;
  error: string | null;
  publishedAt: string | null;
}

export interface PublishJobRecord {
  id: string;
  idempotencyKey: string;
  ownerUserId: string;
  artifactId: string | null;
  videoUrl: string;
  storageProvider: 'cloudinary' | 'local';
  title: string;
  description: string;
  caption: string;
  hashtags: string[];
  thumbnailUrl: string | null;
  scheduledPublishTime: string | null;
  facebookPageId: string | null;
  destinations: PublishPlatform[];
  results: PublishDestinationResult[];
  overallStatus: 'pending' | 'completed' | 'partial_failed' | 'failed';
  retryCount: number;
  ownerAuthorized: boolean;
  createdAt: string;
  updatedAt: string;
}

