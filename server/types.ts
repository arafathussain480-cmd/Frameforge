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

export interface JobResourceLimits {
  maxRuntimeMinutes: number;
  maxMemoryMb: number;
  maxRetries: number;
  estimatedCostUsd: number;
}

export interface RenderJob {
  id: string;
  ownerId?: string | null;
  idempotencyKey?: string | null;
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
  resourceLimits: JobResourceLimits;
  artifactId: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface WorkerEnvironmentReport {
  provider: string;
  os: string | null;
  cpuCores: number | null;
  ramTotalMb: number | null;
  ramAvailableMb: number | null;
  diskTotalMb: number | null;
  diskAvailableMb: number | null;
}

export interface WorkerToolStatus {
  synfigInstalled: boolean | null;
  synfigVersion: string | null;
  ffmpegInstalled: boolean | null;
  ffmpegVersion: string | null;
}

export interface WorkerTestReport {
  schemaVersion: number;
  generatedAt: string;
  action: string;
  status: 'completed' | 'failed' | 'not_tested';
  error: string | null;
  workerEnvironment: WorkerEnvironmentReport;
  tools: WorkerToolStatus;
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

export type ArtifactStorageLocation =
  | 'local'
  | 'cloudinary'
  | 'r2'
  | 'github-actions-artifact'
  | 'unverified';

export interface RenderArtifact {
  id: string;
  jobId: string;
  ownerId?: string | null;
  mode: ProductionMode;
  filename: string;
  localPath: string | null;
  externalUrl: string | null;
  externalStorageKey?: string | null;
  checksumSha256?: string | null;
  expiresAt?: string | null;
  sizeBytes: number;
  codec: string | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  verifiedPlayable: boolean;
  validationNote: string;
  storageLocation: ArtifactStorageLocation;
  createdAt: string;
}

export interface JobRetryRecord {
  id: number;
  jobId: string;
  attemptNumber: number;
  workerProvider: string;
  externalRunId: string | null;
  status: string;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface AuditLogEntry {
  id: number;
  actorUserId: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  ipHash: string | null;
  createdAt: string;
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

export type UserRole = 'admin' | 'operator' | 'viewer';

export interface DashboardUser {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  createdAt: string;
  updatedAt: string;
}

export interface StoredSession {
  tokenHash: string;
  userId: string;
  email: string;
  role: UserRole;
  csrfToken: string;
  createdAt: string;
  expiresAt: string;
}

export interface PlatformState {
  version: number;
  jobs: RenderJob[];
  artifacts: RenderArtifact[];
  providers: ProviderEvaluation[];
  users?: DashboardUser[];
  sessions?: StoredSession[];
  jobRetries?: JobRetryRecord[];
  auditLogs?: AuditLogEntry[];
  lastTestReport: WorkerTestReport | null;
  settings: CostProtectionSettings;
  updatedAt: string;
}
