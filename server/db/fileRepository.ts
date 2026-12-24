import { loadState, updateState } from '../store.ts';
import type {
  AuditLogEntry,
  CostProtectionSettings,
  DashboardUser,
  JobLogEntry,
  JobRetryRecord,
  ProviderEvaluation,
  RenderArtifact,
  RenderJob,
  StoredSession,
  WorkerTestReport,
} from '../types.ts';
import type {
  CreateAuditLogInput,
  JobMutationResult,
  RecordJobFailureAfterArtifactInput,
  StateRepository,
  UpsertVerifiedArtifactInput,
} from './repository.ts';

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function appendBoundedLogs(job: RenderJob, entries: JobLogEntry[]): void {
  if (!entries.length) return;
  for (const entry of entries) {
    job.logs.push({
      timestamp: entry.timestamp,
      level: entry.level,
      message: entry.message.slice(0, 1200),
    });
  }
  if (job.logs.length > 250) {
    job.logs = job.logs.slice(-250);
  }
}

export class FileRepository implements StateRepository {
  public readonly backend = 'file' as const;

  public async hasAnyAdminUser(): Promise<boolean> {
    const users = loadState().users ?? [];
    return users.some((u) => u.role === 'admin');
  }

  public async findUserByEmail(email: string): Promise<DashboardUser | null> {
    const target = normalizeEmail(email);
    return (loadState().users ?? []).find((u) => normalizeEmail(u.email) === target) ?? null;
  }

  public async findUserById(id: string): Promise<DashboardUser | null> {
    return (loadState().users ?? []).find((u) => u.id === id) ?? null;
  }

  public async listUsers(): Promise<DashboardUser[]> {
    return loadState().users ?? [];
  }

  public async createUser(user: DashboardUser): Promise<DashboardUser> {
    const normalized: DashboardUser = { ...user, email: normalizeEmail(user.email) };
    updateState((s) => {
      const list = s.users ?? [];
      if (list.some((u) => normalizeEmail(u.email) === normalized.email)) {
        const err = new Error('Duplicate user email') as Error & { code?: string };
        err.code = '23505';
        throw err;
      }
      list.push(normalized);
      s.users = list;
    });
    return normalized;
  }

  public async createSession(session: StoredSession): Promise<void> {
    const nowMs = Date.now();
    updateState((s) => {
      const kept = (s.sessions ?? []).filter((item) => {
        const exp = Date.parse(item.expiresAt);
        return Number.isFinite(exp) && exp > nowMs;
      });
      kept.push(session);
      s.sessions = kept.slice(-100);
    });
  }

  public async findSessionByTokenHash(tokenHash: string): Promise<StoredSession | null> {
    return (loadState().sessions ?? []).find((s) => s.tokenHash === tokenHash) ?? null;
  }

  public async revokeSessionByTokenHash(tokenHash: string): Promise<void> {
    const nowMs = Date.now();
    updateState((s) => {
      s.sessions = (s.sessions ?? []).filter((item) => {
        if (item.tokenHash === tokenHash) return false;
        const exp = Date.parse(item.expiresAt);
        return Number.isFinite(exp) && exp > nowMs;
      });
    });
  }

  public async pruneExpiredSessions(nowIso?: string): Promise<void> {
    const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
    updateState((s) => {
      s.sessions = (s.sessions ?? []).filter((item) => {
        const exp = Date.parse(item.expiresAt);
        return Number.isFinite(exp) && exp > nowMs;
      });
    });
  }

  public async listJobs(filter?: { status?: string; mode?: string }): Promise<RenderJob[]> {
    let jobs = loadState().jobs;
    if (filter?.status && filter.status !== 'all') {
      jobs = jobs.filter((j) => j.status === filter.status);
    }
    if (filter?.mode && filter.mode !== 'all') {
      jobs = jobs.filter((j) => j.mode === filter.mode);
    }
    return jobs;
  }

  public async getJobById(id: string): Promise<RenderJob | null> {
    return loadState().jobs.find((j) => j.id === id) ?? null;
  }

  public async findJobByIdempotencyKey(key: string): Promise<RenderJob | null> {
    if (!key) return null;
    return loadState().jobs.find((j) => j.idempotencyKey === key) ?? null;
  }

  public async createJob(job: RenderJob): Promise<{ job: RenderJob; created: boolean }> {
    let result: { job: RenderJob; created: boolean } = { job, created: true };
    updateState((s) => {
      if (job.idempotencyKey) {
        const existing = s.jobs.find((j) => j.idempotencyKey === job.idempotencyKey);
        if (existing) {
          result = { job: existing, created: false };
          return;
        }
      }
      s.jobs.unshift(job);
    });
    return result;
  }

  public async updateJob(
    id: string,
    mutator: (job: RenderJob) => {
      appendedLogs?: JobLogEntry[];
      report?: WorkerTestReport | null;
      retryRecord?: Omit<JobRetryRecord, 'id' | 'jobId'> | null;
    } | void,
  ): Promise<RenderJob | null> {
    return updateState((s) => {
      const target = s.jobs.find((j) => j.id === id);
      if (!target) return null;
      const sideEffects = mutator(target);
      if (sideEffects?.appendedLogs) {
        appendBoundedLogs(target, sideEffects.appendedLogs);
      }
      if (sideEffects?.report) {
        s.lastTestReport = sideEffects.report;
      }
      if (sideEffects?.retryRecord) {
        const list = s.jobRetries ?? [];
        list.push({
          id: list.length + 1,
          jobId: target.id,
          ...sideEffects.retryRecord,
        });
        s.jobRetries = list.slice(-500);
      }
      return target;
    });
  }

  public async appendJobLogs(id: string, entries: JobLogEntry[]): Promise<void> {
    if (!entries.length) return;
    updateState((s) => {
      const target = s.jobs.find((j) => j.id === id);
      if (!target) return;
      appendBoundedLogs(target, entries);
    });
  }

  public async listJobRetries(jobId: string): Promise<JobRetryRecord[]> {
    return (loadState().jobRetries ?? []).filter((r) => r.jobId === jobId);
  }

  public async listArtifacts(): Promise<RenderArtifact[]> {
    return loadState().artifacts;
  }

  public async getArtifactById(id: string): Promise<RenderArtifact | null> {
    return loadState().artifacts.find((a) => a.id === id) ?? null;
  }

  public async completeJobWithVerifiedArtifact(
    input: UpsertVerifiedArtifactInput,
  ): Promise<JobMutationResult> {
    return updateState((s) => {
      const target = s.jobs.find((j) => j.id === input.jobId);
      if (!target) return { job: null, artifact: null };

      if (input.externalRunId) target.externalRunId = input.externalRunId;
      if (input.externalRunUrl) target.externalRunUrl = input.externalRunUrl;
      if (input.checkpoints) target.checkpoints = input.checkpoints;
      if (input.report) s.lastTestReport = input.report;
      if (input.logLines?.length) {
        appendBoundedLogs(
          target,
          input.logLines.map((l) => ({ timestamp: input.now, level: l.level, message: l.message })),
        );
      }

      const existingIdx = s.artifacts.findIndex(
        (a) => a.id === input.artifact.id || a.jobId === target.id,
      );
      if (existingIdx >= 0) s.artifacts[existingIdx] = input.artifact;
      else s.artifacts.unshift(input.artifact);

      target.artifactId = input.artifact.id;
      target.status = 'completed';
      target.errorMessage = null;
      target.completedAt = input.now;
      target.updatedAt = input.now;

      return { job: target, artifact: input.artifact };
    });
  }

  public async recordUnverifiedArtifactOutcome(
    input: RecordJobFailureAfterArtifactInput,
  ): Promise<JobMutationResult> {
    return updateState((s) => {
      const target = s.jobs.find((j) => j.id === input.jobId);
      if (!target) return { job: null, artifact: null };

      if (input.externalRunId) target.externalRunId = input.externalRunId;
      if (input.externalRunUrl) target.externalRunUrl = input.externalRunUrl;
      if (input.checkpoints) target.checkpoints = input.checkpoints;
      if (input.report) s.lastTestReport = input.report;
      if (input.logLines?.length) {
        appendBoundedLogs(
          target,
          input.logLines.map((l) => ({ timestamp: input.now, level: l.level, message: l.message })),
        );
      }

      target.errorMessage = input.errorMessage;
      if (input.remoteFailed) {
        target.status = 'failed';
        target.completedAt = input.now;
      } else if (target.status === 'completed') {
        target.status = 'running';
        target.completedAt = null;
      }
      target.updatedAt = input.now;

      return { job: target, artifact: null };
    });
  }

  public async recordRemoteReportCallback(input: {
    jobId: string;
    externalRunId?: string | null;
    externalRunUrl?: string | null;
    logLines: string[];
    report?: WorkerTestReport | null;
    reportStatus?: 'completed' | 'failed';
    artifact?: RenderArtifact | null;
    awaitingVerificationLog?: string | null;
    checkpoints?: RenderJob['checkpoints'];
    now: string;
  }): Promise<RenderJob | null> {
    return updateState((s) => {
      const job = s.jobs.find((j) => j.id === input.jobId);
      if (!job) return null;

      job.updatedAt = input.now;
      if (input.externalRunId) job.externalRunId = input.externalRunId;
      if (input.externalRunUrl) job.externalRunUrl = input.externalRunUrl;
      if (input.checkpoints) job.checkpoints = input.checkpoints;
      if (input.logLines.length) {
        appendBoundedLogs(
          job,
          input.logLines.map((message) => ({ timestamp: input.now, level: 'info', message })),
        );
      }
      if (input.report) {
        s.lastTestReport = input.report;
        if (input.artifact && !job.artifactId) {
          s.artifacts.unshift(input.artifact);
          job.artifactId = input.artifact.id;
        }
        if (input.awaitingVerificationLog) {
          job.status = 'running';
          job.completedAt = null;
          appendBoundedLogs(job, [
            { timestamp: input.now, level: 'info', message: input.awaitingVerificationLog },
          ]);
        } else if (input.reportStatus) {
          job.status = input.reportStatus;
          job.errorMessage = input.report.error;
          job.completedAt = input.now;
        }
      }
      return job;
    });
  }

  public async listProviders(): Promise<ProviderEvaluation[]> {
    return loadState().providers;
  }

  public async createProvider(provider: ProviderEvaluation): Promise<ProviderEvaluation> {
    updateState((s) => {
      s.providers.unshift(provider);
    });
    return provider;
  }

  public async updateProvider(
    id: string,
    mutator: (provider: ProviderEvaluation) => void,
  ): Promise<ProviderEvaluation | null> {
    return updateState((s) => {
      const target = s.providers.find((p) => p.id === id);
      if (!target) return null;
      mutator(target);
      return target;
    });
  }

  public async deleteProvider(id: string): Promise<boolean> {
    return updateState((s) => {
      const idx = s.providers.findIndex((p) => p.id === id);
      if (idx === -1) return false;
      s.providers.splice(idx, 1);
      return true;
    });
  }

  public async getSettings(): Promise<CostProtectionSettings> {
    return loadState().settings;
  }

  public async updateSettings(
    mutator: (settings: CostProtectionSettings) => void,
  ): Promise<CostProtectionSettings> {
    return updateState((s) => {
      mutator(s.settings);
      return s.settings;
    });
  }

  public async getLastTestReport(): Promise<WorkerTestReport | null> {
    return loadState().lastTestReport;
  }

  public async appendAuditLog(entry: CreateAuditLogInput): Promise<void> {
    updateState((s) => {
      const list = s.auditLogs ?? [];
      list.unshift({
        id: list.length + 1,
        actorUserId: entry.actorUserId ?? null,
        actorEmail: entry.actorEmail ?? null,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        metadata: entry.metadata ?? {},
        ipHash: entry.ipHash ?? null,
        createdAt: new Date().toISOString(),
      });
      s.auditLogs = list.slice(0, 500);
    });
  }

  public async listAuditLogs(limit = 50): Promise<AuditLogEntry[]> {
    return (loadState().auditLogs ?? []).slice(0, Math.max(1, Math.min(200, limit)));
  }
}
