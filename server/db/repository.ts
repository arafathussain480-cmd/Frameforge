import type {
  AuditLogEntry,
  CostProtectionSettings,
  DashboardUser,
  JobCheckpoint,
  JobLogEntry,
  JobRetryRecord,
  ProviderEvaluation,
  RenderArtifact,
  RenderJob,
  StoredSession,
  UserRole,
  WorkerTestReport,
} from '../types.ts';

export interface CreateAuditLogInput {
  actorUserId?: string | null;
  actorEmail?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
  ipHash?: string | null;
}

export interface UpsertVerifiedArtifactInput {
  jobId: string;
  artifact: RenderArtifact;
  externalRunId?: string | null;
  externalRunUrl?: string | null;
  logLines?: Array<{ level: JobLogEntry['level']; message: string }>;
  checkpoints?: JobCheckpoint[];
  report?: WorkerTestReport | null;
  now: string;
}

export interface RecordJobFailureAfterArtifactInput {
  jobId: string;
  errorMessage: string;
  remoteFailed: boolean;
  externalRunId?: string | null;
  externalRunUrl?: string | null;
  logLines?: Array<{ level: JobLogEntry['level']; message: string }>;
  checkpoints?: JobCheckpoint[];
  report?: WorkerTestReport | null;
  now: string;
}

export interface JobMutationResult {
  job: RenderJob | null;
  artifact: RenderArtifact | null;
}

export interface StateRepository {
  readonly backend: 'file' | 'postgres';

  // Users
  hasAnyAdminUser(): Promise<boolean>;
  findUserByEmail(email: string): Promise<DashboardUser | null>;
  findUserById(id: string): Promise<DashboardUser | null>;
  listUsers(): Promise<DashboardUser[]>;
  createUser(user: DashboardUser): Promise<DashboardUser>;

  // Sessions
  createSession(session: StoredSession): Promise<void>;
  findSessionByTokenHash(tokenHash: string): Promise<StoredSession | null>;
  revokeSessionByTokenHash(tokenHash: string): Promise<void>;
  pruneExpiredSessions(nowIso?: string): Promise<void>;

  // Jobs
  listJobs(filter?: { status?: string; mode?: string }): Promise<RenderJob[]>;
  getJobById(id: string): Promise<RenderJob | null>;
  findJobByIdempotencyKey(key: string): Promise<RenderJob | null>;
  createJob(job: RenderJob): Promise<{ job: RenderJob; created: boolean }>;
  updateJob(
    id: string,
    mutator: (job: RenderJob) => {
      appendedLogs?: JobLogEntry[];
      report?: WorkerTestReport | null;
      retryRecord?: Omit<JobRetryRecord, 'id' | 'jobId'> | null;
    } | void,
  ): Promise<RenderJob | null>;
  appendJobLogs(id: string, entries: JobLogEntry[]): Promise<void>;
  listJobRetries(jobId: string): Promise<JobRetryRecord[]>;

  // Artifacts & transactional completion gating
  listArtifacts(): Promise<RenderArtifact[]>;
  getArtifactById(id: string): Promise<RenderArtifact | null>;
  completeJobWithVerifiedArtifact(input: UpsertVerifiedArtifactInput): Promise<JobMutationResult>;
  recordUnverifiedArtifactOutcome(input: RecordJobFailureAfterArtifactInput): Promise<JobMutationResult>;
  recordRemoteReportCallback(input: {
    jobId: string;
    externalRunId?: string | null;
    externalRunUrl?: string | null;
    logLines: string[];
    report?: WorkerTestReport | null;
    reportStatus?: 'completed' | 'failed';
    artifact?: RenderArtifact | null;
    awaitingVerificationLog?: string | null;
    checkpoints?: JobCheckpoint[];
    now: string;
  }): Promise<RenderJob | null>;

  // Providers
  listProviders(): Promise<ProviderEvaluation[]>;
  createProvider(provider: ProviderEvaluation): Promise<ProviderEvaluation>;
  updateProvider(
    id: string,
    mutator: (provider: ProviderEvaluation) => void,
  ): Promise<ProviderEvaluation | null>;
  deleteProvider(id: string): Promise<boolean>;

  // Settings & Last Report
  getSettings(): Promise<CostProtectionSettings>;
  updateSettings(
    mutator: (settings: CostProtectionSettings) => void,
  ): Promise<CostProtectionSettings>;
  getLastTestReport(): Promise<WorkerTestReport | null>;

  // Audit logs
  appendAuditLog(entry: CreateAuditLogInput): Promise<void>;
  listAuditLogs(limit?: number): Promise<AuditLogEntry[]>;
}

export function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      String((err as { code?: unknown }).code) === '23505',
  );
}

export type { UserRole };
