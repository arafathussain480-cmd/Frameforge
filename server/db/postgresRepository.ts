import type { Pool, PoolClient } from 'pg';
import { DEFAULT_COST_SETTINGS } from '../store.ts';
import type {
  ArtifactStorageLocation,
  AuditLogEntry,
  CostProtectionSettings,
  DashboardUser,
  JobActionType,
  JobCheckpoint,
  JobLogEntry,
  JobResourceLimits,
  JobRetryRecord,
  JobStatus,
  ProductionMode,
  ProviderEvaluation,
  ProviderTestStatus,
  RenderArtifact,
  RenderJob,
  StoredSession,
  UserRole,
  WorkerTestReport,
} from '../types.ts';
import { getPool, queryDb, withTransaction } from './client.ts';
import type {
  CreateAuditLogInput,
  JobMutationResult,
  RecordJobFailureAfterArtifactInput,
  StateRepository,
  UpsertVerifiedArtifactInput,
} from './repository.ts';

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

function toIsoOrNull(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return null;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeOwnerUserIdForDb(ownerId: string | null | undefined): string | null {
  if (!ownerId || ownerId === 'env_admin') return null;
  return ownerId;
}

function mapUserRow(row: Record<string, unknown>): DashboardUser {
  return {
    id: String(row.id),
    email: String(row.email),
    passwordHash: String(row.password_hash),
    role: String(row.role) as UserRole,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapSessionRow(row: Record<string, unknown>): StoredSession {
  return {
    tokenHash: String(row.token_hash),
    userId: String(row.principal_id ?? row.user_id ?? ''),
    email: String(row.email),
    role: String(row.role) as UserRole,
    csrfToken: String(row.csrf_token),
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
  };
}

function mapArtifactRow(row: Record<string, unknown>): RenderArtifact {
  return {
    id: String(row.id),
    jobId: String(row.job_id),
    ownerId: row.owner_user_id ? String(row.owner_user_id) : null,
    mode: String(row.mode) as ProductionMode,
    filename: String(row.filename),
    localPath: row.local_path ? String(row.local_path) : null,
    externalUrl: row.external_url ? String(row.external_url) : null,
    externalStorageKey: row.external_storage_key ? String(row.external_storage_key) : null,
    checksumSha256: row.checksum_sha256 ? String(row.checksum_sha256) : null,
    expiresAt: toIsoOrNull(row.expires_at),
    sizeBytes: Number(row.size_bytes ?? 0),
    codec: row.codec ? String(row.codec) : null,
    width: row.width !== null && row.width !== undefined ? Number(row.width) : null,
    height: row.height !== null && row.height !== undefined ? Number(row.height) : null,
    durationSeconds:
      row.duration_seconds !== null && row.duration_seconds !== undefined
        ? Number(row.duration_seconds)
        : null,
    verifiedPlayable: Boolean(row.verified_playable),
    validationNote: String(row.validation_note ?? ''),
    storageLocation: String(row.storage_provider ?? 'local') as ArtifactStorageLocation,
    createdAt: toIso(row.created_at),
  };
}

function mapProviderRow(row: Record<string, unknown>): ProviderEvaluation {
  return {
    id: String(row.id),
    providerName: String(row.provider_name),
    modelName: String(row.model_name),
    freeQuota: String(row.free_quota ?? 'Not tested'),
    maxClipDuration: String(row.max_clip_duration ?? 'Not tested'),
    resolution: String(row.resolution ?? 'Not tested'),
    watermark: String(row.watermark ?? 'Not tested'),
    commercialUsePermission: String(row.commercial_use_permission ?? 'Not tested'),
    apiAvailability: String(row.api_availability ?? 'Not tested'),
    testStatus: String(row.test_status) as ProviderTestStatus,
    notes: String(row.notes ?? ''),
    lastVerifiedAt: toIsoOrNull(row.last_verified_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapSettingsRow(row: Record<string, unknown> | undefined): CostProtectionSettings {
  if (!row) return { ...DEFAULT_COST_SETTINGS };
  return {
    freeFirstOnly: Boolean(row.free_first_only),
    paidApiCallsEnabled: Boolean(row.paid_api_calls_enabled),
    autoUpgradeBlocked: Boolean(row.auto_upgrade_blocked),
    adminApprovalRequiredForPaid: Boolean(row.admin_approval_required_for_paid),
    stopOnQuotaExhaustion: Boolean(row.stop_on_quota_exhaustion),
    singleAccountPolicyEnforced: Boolean(row.single_account_policy_enforced),
    monthlyPaidBudgetCapUsd: Number(row.monthly_paid_budget_cap_usd ?? 0),
    artifactRetentionDays: Number(row.artifact_retention_days ?? 7),
  };
}

function mapJobBase(
  row: Record<string, unknown>,
  checkpoints: JobCheckpoint[],
  logs: JobLogEntry[],
): RenderJob {
  const limits = (row.resource_limits_json ?? {}) as Partial<JobResourceLimits>;
  return {
    id: String(row.id),
    ownerId: row.owner_user_id ? String(row.owner_user_id) : null,
    idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
    title: String(row.title),
    mode: String(row.mode) as ProductionMode,
    action: String(row.action) as JobActionType,
    engine: String(row.engine),
    status: String(row.status) as JobStatus,
    retryCount: Number(row.retry_count ?? 0),
    maxRetries: Number(row.max_retries ?? 2),
    resumable: Boolean(row.resumable),
    externalRunId: row.external_run_id ? String(row.external_run_id) : null,
    externalRunUrl: row.external_run_url ? String(row.external_run_url) : null,
    workerProvider: String(row.worker_provider),
    quotaNote: String(row.quota_note ?? ''),
    errorMessage: row.error_message ? String(row.error_message) : null,
    checkpoints,
    logs,
    resourceLimits: {
      maxRuntimeMinutes: Number(limits.maxRuntimeMinutes ?? 15),
      maxMemoryMb: Number(limits.maxMemoryMb ?? 4096),
      maxRetries: Number(limits.maxRetries ?? 2),
      estimatedCostUsd: Number(limits.estimatedCostUsd ?? 0),
    },
    artifactId: row.active_artifact_id ? String(row.active_artifact_id) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    startedAt: toIsoOrNull(row.started_at),
    completedAt: toIsoOrNull(row.completed_at),
  };
}

async function hydrateCheckpoints(
  client: PoolClient | Pool,
  jobIds: string[],
): Promise<Map<string, JobCheckpoint[]>> {
  const map = new Map<string, JobCheckpoint[]>();
  if (jobIds.length === 0) return map;
  const res = await client.query(
    `SELECT job_id, checkpoint_id, label, status, detail, position, updated_at
     FROM job_checkpoints
     WHERE job_id = ANY($1::text[])
     ORDER BY position ASC, checkpoint_id ASC`,
    [jobIds],
  );
  for (const row of res.rows) {
    const jobId = String(row.job_id);
    const list = map.get(jobId) ?? [];
    list.push({
      id: String(row.checkpoint_id),
      label: String(row.label),
      status: String(row.status) as JobCheckpoint['status'],
      detail: row.detail ? String(row.detail) : null,
      updatedAt: toIsoOrNull(row.updated_at),
    });
    map.set(jobId, list);
  }
  return map;
}

async function hydrateLogs(
  client: PoolClient | Pool,
  jobIds: string[],
  limitPerJob = 250,
): Promise<Map<string, JobLogEntry[]>> {
  const map = new Map<string, JobLogEntry[]>();
  if (jobIds.length === 0) return map;
  const res = await client.query(
    `SELECT job_id, level, message, created_at
     FROM (
       SELECT job_id, level, message, created_at, id,
              ROW_NUMBER() OVER (PARTITION BY job_id ORDER BY id DESC) AS rn
       FROM job_logs
       WHERE job_id = ANY($1::text[])
     ) ranked
     WHERE rn <= $2
     ORDER BY id ASC`,
    [jobIds, limitPerJob],
  );
  for (const row of res.rows) {
    const jobId = String(row.job_id);
    const list = map.get(jobId) ?? [];
    list.push({
      timestamp: toIso(row.created_at),
      level: String(row.level) as JobLogEntry['level'],
      message: String(row.message),
    });
    map.set(jobId, list);
  }
  return map;
}

async function upsertCheckpointsTx(
  client: PoolClient,
  jobId: string,
  checkpoints: JobCheckpoint[],
): Promise<void> {
  for (let i = 0; i < checkpoints.length; i += 1) {
    const cp = checkpoints[i];
    await client.query(
      `INSERT INTO job_checkpoints (job_id, checkpoint_id, label, status, detail, position, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (job_id, checkpoint_id)
       DO UPDATE SET
         label = EXCLUDED.label,
         status = EXCLUDED.status,
         detail = EXCLUDED.detail,
         position = EXCLUDED.position,
         updated_at = EXCLUDED.updated_at`,
      [jobId, cp.id, cp.label, cp.status, cp.detail ?? null, i, cp.updatedAt ?? null],
    );
  }
}

async function insertLogsTx(
  client: PoolClient,
  jobId: string,
  entries: JobLogEntry[],
): Promise<void> {
  for (const entry of entries) {
    await client.query(
      `INSERT INTO job_logs (job_id, level, message, created_at)
       VALUES ($1, $2, $3, $4)`,
      [jobId, entry.level, entry.message.slice(0, 1200), entry.timestamp || new Date().toISOString()],
    );
  }
}

async function upsertArtifactTx(client: PoolClient, artifact: RenderArtifact): Promise<void> {
  await client.query(
    `INSERT INTO artifacts (
       id, job_id, owner_user_id, mode, filename, storage_provider,
       external_storage_key, external_url, local_path, size_bytes,
       codec, width, height, duration_seconds, verified_playable,
       validation_note, checksum_sha256, created_at, expires_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10,
       $11, $12, $13, $14, $15,
       $16, $17, $18, $19
     )
     ON CONFLICT (id)
     DO UPDATE SET
       storage_provider = EXCLUDED.storage_provider,
       external_storage_key = EXCLUDED.external_storage_key,
       external_url = EXCLUDED.external_url,
       local_path = EXCLUDED.local_path,
       size_bytes = EXCLUDED.size_bytes,
       codec = EXCLUDED.codec,
       width = EXCLUDED.width,
       height = EXCLUDED.height,
       duration_seconds = EXCLUDED.duration_seconds,
       verified_playable = EXCLUDED.verified_playable,
       validation_note = EXCLUDED.validation_note,
       checksum_sha256 = EXCLUDED.checksum_sha256,
       expires_at = EXCLUDED.expires_at`,
    [
      artifact.id,
      artifact.jobId,
      normalizeOwnerUserIdForDb(artifact.ownerId),
      artifact.mode,
      artifact.filename,
      artifact.storageLocation,
      artifact.externalStorageKey ?? null,
      artifact.externalUrl ?? null,
      artifact.localPath ?? null,
      artifact.sizeBytes,
      artifact.codec ?? null,
      artifact.width ?? null,
      artifact.height ?? null,
      artifact.durationSeconds ?? null,
      artifact.verifiedPlayable,
      artifact.validationNote,
      artifact.checksumSha256 ?? null,
      artifact.createdAt,
      artifact.expiresAt ?? null,
    ],
  );
}

async function setLastTestReportTx(client: PoolClient, report: WorkerTestReport): Promise<void> {
  await client.query(
    `INSERT INTO platform_settings (id, last_test_report_json, updated_at)
     VALUES (1, $1::jsonb, now())
     ON CONFLICT (id)
     DO UPDATE SET last_test_report_json = EXCLUDED.last_test_report_json, updated_at = now()`,
    [JSON.stringify(report)],
  );
}

export class PostgresRepository implements StateRepository {
  public readonly backend = 'postgres' as const;
  private readonly poolOverride?: Pool;

  constructor(poolOverride?: Pool) {
    this.poolOverride = poolOverride;
  }

  public async hasAnyAdminUser(): Promise<boolean> {
    const res = await queryDb<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND is_active = TRUE) AS exists`,
      [],
      this.poolOverride,
    );
    return Boolean(res.rows[0]?.exists);
  }

  public async findUserByEmail(email: string): Promise<DashboardUser | null> {
    const res = await queryDb(
      `SELECT id, email, password_hash, role, created_at, updated_at
       FROM users WHERE email = $1 AND is_active = TRUE LIMIT 1`,
      [normalizeEmail(email)],
      this.poolOverride,
    );
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  public async findUserById(id: string): Promise<DashboardUser | null> {
    const res = await queryDb(
      `SELECT id, email, password_hash, role, created_at, updated_at
       FROM users WHERE id = $1 AND is_active = TRUE LIMIT 1`,
      [id],
      this.poolOverride,
    );
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  public async listUsers(): Promise<DashboardUser[]> {
    const res = await queryDb(
      `SELECT id, email, password_hash, role, created_at, updated_at
       FROM users WHERE is_active = TRUE ORDER BY created_at ASC`,
      [],
      this.poolOverride,
    );
    return res.rows.map(mapUserRow);
  }

  public async createUser(user: DashboardUser): Promise<DashboardUser> {
    const res = await queryDb(
      `INSERT INTO users (id, email, password_hash, role, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, email, password_hash, role, created_at, updated_at`,
      [user.id, normalizeEmail(user.email), user.passwordHash, user.role, user.createdAt, user.updatedAt],
      this.poolOverride,
    );
    return mapUserRow(res.rows[0]);
  }

  public async createSession(session: StoredSession): Promise<void> {
    const isEnvAdmin = session.userId === 'env_admin';
    await withTransaction(async (client) => {
      await client.query(`DELETE FROM sessions WHERE expires_at <= now() OR revoked_at IS NOT NULL`);
      await client.query(
        `INSERT INTO sessions (token_hash, user_id, principal_id, email, role, csrf_token, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          session.tokenHash,
          isEnvAdmin ? null : session.userId,
          session.userId,
          normalizeEmail(session.email),
          session.role,
          session.csrfToken,
          session.createdAt,
          session.expiresAt,
        ],
      );
    }, this.poolOverride);
  }

  public async findSessionByTokenHash(tokenHash: string): Promise<StoredSession | null> {
    const res = await queryDb(
      `SELECT token_hash, user_id, principal_id, email, role, csrf_token, created_at, expires_at
       FROM sessions
       WHERE token_hash = $1 AND revoked_at IS NULL
       LIMIT 1`,
      [tokenHash],
      this.poolOverride,
    );
    return res.rows[0] ? mapSessionRow(res.rows[0]) : null;
  }

  public async revokeSessionByTokenHash(tokenHash: string): Promise<void> {
    await queryDb(
      `UPDATE sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash],
      this.poolOverride,
    );
  }

  public async pruneExpiredSessions(nowIso?: string): Promise<void> {
    await queryDb(
      `DELETE FROM sessions WHERE expires_at <= $1::timestamptz OR revoked_at IS NOT NULL`,
      [nowIso ?? new Date().toISOString()],
      this.poolOverride,
    );
  }

  public async listJobs(filter?: { status?: string; mode?: string }): Promise<RenderJob[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.status && filter.status !== 'all') {
      params.push(filter.status);
      clauses.push(`status = $${params.length}`);
    }
    if (filter?.mode && filter.mode !== 'all') {
      params.push(filter.mode);
      clauses.push(`mode = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await queryDb(
      `SELECT * FROM jobs ${where} ORDER BY created_at DESC LIMIT 200`,
      params,
      this.poolOverride,
    );
    const ids = res.rows.map((r) => String(r.id));
    const client = this.poolOverride ?? getPool();
    const [cpMap, logMap] = await Promise.all([
      hydrateCheckpoints(client, ids),
      hydrateLogs(client, ids),
    ]);
    return res.rows.map((r) => {
      const id = String(r.id);
      return mapJobBase(r, cpMap.get(id) ?? [], logMap.get(id) ?? []);
    });
  }

  public async getJobById(id: string): Promise<RenderJob | null> {
    const res = await queryDb(`SELECT * FROM jobs WHERE id = $1 LIMIT 1`, [id], this.poolOverride);
    if (!res.rows[0]) return null;
    const client = this.poolOverride ?? getPool();
    const [cpMap, logMap] = await Promise.all([
      hydrateCheckpoints(client, [id]),
      hydrateLogs(client, [id]),
    ]);
    return mapJobBase(res.rows[0], cpMap.get(id) ?? [], logMap.get(id) ?? []);
  }

  public async findJobByIdempotencyKey(key: string): Promise<RenderJob | null> {
    if (!key) return null;
    const res = await queryDb(
      `SELECT id FROM jobs WHERE idempotency_key = $1 LIMIT 1`,
      [key],
      this.poolOverride,
    );
    if (!res.rows[0]) return null;
    return this.getJobById(String(res.rows[0].id));
  }

  public async createJob(job: RenderJob): Promise<{ job: RenderJob; created: boolean }> {
    return withTransaction(async (client) => {
      const insert = await client.query(
        `INSERT INTO jobs (
           id, owner_user_id, idempotency_key, title, mode, action, engine, status,
           retry_count, max_retries, resumable, worker_provider, external_run_id, external_run_url,
           quota_note, error_message, resource_limits_json, active_artifact_id,
           created_at, updated_at, started_at, completed_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8,
           $9, $10, $11, $12, $13, $14,
           $15, $16, $17::jsonb, $18,
           $19, $20, $21, $22
         )
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id`,
        [
          job.id,
          normalizeOwnerUserIdForDb(job.ownerId),
          job.idempotencyKey ?? null,
          job.title,
          job.mode,
          job.action,
          job.engine,
          job.status,
          job.retryCount,
          job.maxRetries,
          job.resumable,
          job.workerProvider,
          job.externalRunId ?? null,
          job.externalRunUrl ?? null,
          job.quotaNote,
          job.errorMessage ?? null,
          JSON.stringify(job.resourceLimits),
          job.artifactId ?? null,
          job.createdAt,
          job.updatedAt,
          job.startedAt ?? null,
          job.completedAt ?? null,
        ],
      );

      if (insert.rowCount === 0 && job.idempotencyKey) {
        const existingRes = await client.query(
          `SELECT * FROM jobs WHERE idempotency_key = $1 LIMIT 1`,
          [job.idempotencyKey],
        );
        const existingRow = existingRes.rows[0];
        if (existingRow) {
          const eid = String(existingRow.id);
          const [cpMap, logMap] = await Promise.all([
            hydrateCheckpoints(client, [eid]),
            hydrateLogs(client, [eid]),
          ]);
          return {
            job: mapJobBase(existingRow, cpMap.get(eid) ?? [], logMap.get(eid) ?? []),
            created: false,
          };
        }
      }

      await upsertCheckpointsTx(client, job.id, job.checkpoints);
      await insertLogsTx(client, job.id, job.logs);
      return { job, created: true };
    }, this.poolOverride);
  }

  public async updateJob(
    id: string,
    mutator: (job: RenderJob) => {
      appendedLogs?: JobLogEntry[];
      report?: WorkerTestReport | null;
      retryRecord?: Omit<JobRetryRecord, 'id' | 'jobId'> | null;
    } | void,
  ): Promise<RenderJob | null> {
    return withTransaction(async (client) => {
      const locked = await client.query(`SELECT * FROM jobs WHERE id = $1 FOR UPDATE`, [id]);
      if (!locked.rows[0]) return null;
      const [cpMap, logMap] = await Promise.all([
        hydrateCheckpoints(client, [id]),
        hydrateLogs(client, [id]),
      ]);
      const job = mapJobBase(locked.rows[0], cpMap.get(id) ?? [], logMap.get(id) ?? []);
      const prevLogCount = job.logs.length;

      const sideEffects = mutator(job);

      await client.query(
        `UPDATE jobs SET
           title = $2,
           status = $3,
           retry_count = $4,
           max_retries = $5,
           resumable = $6,
           worker_provider = $7,
           external_run_id = $8,
           external_run_url = $9,
           quota_note = $10,
           error_message = $11,
           active_artifact_id = $12,
           updated_at = $13,
           started_at = $14,
           completed_at = $15
         WHERE id = $1`,
        [
          job.id,
          job.title,
          job.status,
          job.retryCount,
          job.maxRetries,
          job.resumable,
          job.workerProvider,
          job.externalRunId ?? null,
          job.externalRunUrl ?? null,
          job.quotaNote,
          job.errorMessage ?? null,
          job.artifactId ?? null,
          job.updatedAt,
          job.startedAt ?? null,
          job.completedAt ?? null,
        ],
      );

      await upsertCheckpointsTx(client, job.id, job.checkpoints);

      if (sideEffects?.appendedLogs?.length) {
        await insertLogsTx(client, job.id, sideEffects.appendedLogs);
        job.logs.push(...sideEffects.appendedLogs);
      } else if (job.logs.length > prevLogCount) {
        await insertLogsTx(client, job.id, job.logs.slice(prevLogCount));
      }

      if (sideEffects?.report) {
        await setLastTestReportTx(client, sideEffects.report);
      }

      if (sideEffects?.retryRecord) {
        const rr = sideEffects.retryRecord;
        await client.query(
          `INSERT INTO job_retries (job_id, attempt_number, worker_provider, external_run_id, status, error_message, started_at, finished_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (job_id, attempt_number) DO UPDATE SET
             external_run_id = EXCLUDED.external_run_id,
             status = EXCLUDED.status,
             error_message = EXCLUDED.error_message,
             finished_at = EXCLUDED.finished_at`,
          [
            job.id,
            rr.attemptNumber,
            rr.workerProvider,
            rr.externalRunId ?? null,
            rr.status,
            rr.errorMessage ?? null,
            rr.startedAt,
            rr.finishedAt ?? null,
          ],
        );
      }

      return job;
    }, this.poolOverride);
  }

  public async appendJobLogs(id: string, entries: JobLogEntry[]): Promise<void> {
    if (!entries.length) return;
    await withTransaction(async (client) => {
      await insertLogsTx(client, id, entries);
    }, this.poolOverride);
  }

  public async listJobRetries(jobId: string): Promise<JobRetryRecord[]> {
    const res = await queryDb(
      `SELECT id, job_id, attempt_number, worker_provider, external_run_id, status, error_message, started_at, finished_at
       FROM job_retries WHERE job_id = $1 ORDER BY attempt_number ASC`,
      [jobId],
      this.poolOverride,
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      jobId: String(r.job_id),
      attemptNumber: Number(r.attempt_number),
      workerProvider: String(r.worker_provider),
      externalRunId: r.external_run_id ? String(r.external_run_id) : null,
      status: String(r.status),
      errorMessage: r.error_message ? String(r.error_message) : null,
      startedAt: toIso(r.started_at),
      finishedAt: toIsoOrNull(r.finished_at),
    }));
  }

  public async listArtifacts(): Promise<RenderArtifact[]> {
    const res = await queryDb(
      `SELECT * FROM artifacts ORDER BY created_at DESC LIMIT 300`,
      [],
      this.poolOverride,
    );
    return res.rows.map(mapArtifactRow);
  }

  public async getArtifactById(id: string): Promise<RenderArtifact | null> {
    const res = await queryDb(`SELECT * FROM artifacts WHERE id = $1 LIMIT 1`, [id], this.poolOverride);
    return res.rows[0] ? mapArtifactRow(res.rows[0]) : null;
  }

  public async completeJobWithVerifiedArtifact(
    input: UpsertVerifiedArtifactInput,
  ): Promise<JobMutationResult> {
    return withTransaction(async (client) => {
      const locked = await client.query(`SELECT * FROM jobs WHERE id = $1 FOR UPDATE`, [input.jobId]);
      if (!locked.rows[0]) return { job: null, artifact: null };

      await upsertArtifactTx(client, input.artifact);
      if (input.checkpoints) {
        await upsertCheckpointsTx(client, input.jobId, input.checkpoints);
      }
      if (input.report) {
        await setLastTestReportTx(client, input.report);
      }
      if (input.logLines?.length) {
        await insertLogsTx(
          client,
          input.jobId,
          input.logLines.map((l) => ({ timestamp: input.now, level: l.level, message: l.message })),
        );
      }

      const updated = await client.query(
        `UPDATE jobs SET
           external_run_id = COALESCE($2, external_run_id),
           external_run_url = COALESCE($3, external_run_url),
           active_artifact_id = $4,
           status = 'completed',
           error_message = NULL,
           completed_at = $5,
           updated_at = $5
         WHERE id = $1
         RETURNING *`,
        [
          input.jobId,
          input.externalRunId ?? null,
          input.externalRunUrl ?? null,
          input.artifact.id,
          input.now,
        ],
      );

      const [cpMap, logMap] = await Promise.all([
        hydrateCheckpoints(client, [input.jobId]),
        hydrateLogs(client, [input.jobId]),
      ]);
      return {
        job: mapJobBase(updated.rows[0], cpMap.get(input.jobId) ?? [], logMap.get(input.jobId) ?? []),
        artifact: input.artifact,
      };
    }, this.poolOverride);
  }

  public async recordUnverifiedArtifactOutcome(
    input: RecordJobFailureAfterArtifactInput,
  ): Promise<JobMutationResult> {
    return withTransaction(async (client) => {
      const locked = await client.query(`SELECT * FROM jobs WHERE id = $1 FOR UPDATE`, [input.jobId]);
      if (!locked.rows[0]) return { job: null, artifact: null };

      if (input.checkpoints) {
        await upsertCheckpointsTx(client, input.jobId, input.checkpoints);
      }
      if (input.report) {
        await setLastTestReportTx(client, input.report);
      }
      if (input.logLines?.length) {
        await insertLogsTx(
          client,
          input.jobId,
          input.logLines.map((l) => ({ timestamp: input.now, level: l.level, message: l.message })),
        );
      }

      const currentStatus = String(locked.rows[0].status);
      const nextStatus = input.remoteFailed
        ? 'failed'
        : currentStatus === 'completed'
          ? 'running'
          : currentStatus;
      const nextCompletedAt = input.remoteFailed
        ? input.now
        : currentStatus === 'completed'
          ? null
          : toIsoOrNull(locked.rows[0].completed_at);

      const updated = await client.query(
        `UPDATE jobs SET
           external_run_id = COALESCE($2, external_run_id),
           external_run_url = COALESCE($3, external_run_url),
           status = $4,
           error_message = $5,
           completed_at = $6,
           updated_at = $7
         WHERE id = $1
         RETURNING *`,
        [
          input.jobId,
          input.externalRunId ?? null,
          input.externalRunUrl ?? null,
          nextStatus,
          input.errorMessage,
          nextCompletedAt,
          input.now,
        ],
      );

      const [cpMap, logMap] = await Promise.all([
        hydrateCheckpoints(client, [input.jobId]),
        hydrateLogs(client, [input.jobId]),
      ]);
      return {
        job: mapJobBase(updated.rows[0], cpMap.get(input.jobId) ?? [], logMap.get(input.jobId) ?? []),
        artifact: null,
      };
    }, this.poolOverride);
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
    checkpoints?: JobCheckpoint[];
    now: string;
  }): Promise<RenderJob | null> {
    return withTransaction(async (client) => {
      const locked = await client.query(`SELECT * FROM jobs WHERE id = $1 FOR UPDATE`, [input.jobId]);
      if (!locked.rows[0]) return null;

      if (input.checkpoints) {
        await upsertCheckpointsTx(client, input.jobId, input.checkpoints);
      }
      if (input.logLines.length) {
        await insertLogsTx(
          client,
          input.jobId,
          input.logLines.map((message) => ({ timestamp: input.now, level: 'info', message })),
        );
      }

      let activeArtifactId = locked.rows[0].active_artifact_id
        ? String(locked.rows[0].active_artifact_id)
        : null;
      let nextStatus = String(locked.rows[0].status);
      let nextError = locked.rows[0].error_message ? String(locked.rows[0].error_message) : null;
      let nextCompletedAt = toIsoOrNull(locked.rows[0].completed_at);

      if (input.report) {
        await setLastTestReportTx(client, input.report);
        if (input.artifact && !activeArtifactId) {
          await upsertArtifactTx(client, input.artifact);
          activeArtifactId = input.artifact.id;
        }
        if (input.awaitingVerificationLog) {
          nextStatus = 'running';
          nextCompletedAt = null;
          await insertLogsTx(client, input.jobId, [
            { timestamp: input.now, level: 'info', message: input.awaitingVerificationLog },
          ]);
        } else if (input.reportStatus) {
          nextStatus = input.reportStatus;
          nextError = input.report.error;
          nextCompletedAt = input.now;
        }
      }

      const updated = await client.query(
        `UPDATE jobs SET
           external_run_id = COALESCE($2, external_run_id),
           external_run_url = COALESCE($3, external_run_url),
           active_artifact_id = $4,
           status = $5,
           error_message = $6,
           completed_at = $7,
           updated_at = $8
         WHERE id = $1
         RETURNING *`,
        [
          input.jobId,
          input.externalRunId ?? null,
          input.externalRunUrl ?? null,
          activeArtifactId,
          nextStatus,
          nextError,
          nextCompletedAt,
          input.now,
        ],
      );

      const [cpMap, logMap] = await Promise.all([
        hydrateCheckpoints(client, [input.jobId]),
        hydrateLogs(client, [input.jobId]),
      ]);
      return mapJobBase(updated.rows[0], cpMap.get(input.jobId) ?? [], logMap.get(input.jobId) ?? []);
    }, this.poolOverride);
  }

  public async listProviders(): Promise<ProviderEvaluation[]> {
    const res = await queryDb(
      `SELECT * FROM providers ORDER BY created_at DESC`,
      [],
      this.poolOverride,
    );
    return res.rows.map(mapProviderRow);
  }

  public async createProvider(provider: ProviderEvaluation): Promise<ProviderEvaluation> {
    const res = await queryDb(
      `INSERT INTO providers (
         id, provider_name, model_name, free_quota, max_clip_duration, resolution,
         watermark, commercial_use_permission, api_availability, test_status,
         notes, last_verified_at, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        provider.id,
        provider.providerName,
        provider.modelName,
        provider.freeQuota,
        provider.maxClipDuration,
        provider.resolution,
        provider.watermark,
        provider.commercialUsePermission,
        provider.apiAvailability,
        provider.testStatus,
        provider.notes,
        provider.lastVerifiedAt,
        provider.createdAt,
        provider.updatedAt,
      ],
      this.poolOverride,
    );
    return mapProviderRow(res.rows[0]);
  }

  public async updateProvider(
    id: string,
    mutator: (provider: ProviderEvaluation) => void,
  ): Promise<ProviderEvaluation | null> {
    return withTransaction(async (client) => {
      const locked = await client.query(`SELECT * FROM providers WHERE id = $1 FOR UPDATE`, [id]);
      if (!locked.rows[0]) return null;
      const provider = mapProviderRow(locked.rows[0]);
      mutator(provider);
      const updated = await client.query(
        `UPDATE providers SET
           provider_name = $2, model_name = $3, free_quota = $4, max_clip_duration = $5,
           resolution = $6, watermark = $7, commercial_use_permission = $8, api_availability = $9,
           test_status = $10, notes = $11, last_verified_at = $12, updated_at = $13
         WHERE id = $1
         RETURNING *`,
        [
          provider.id,
          provider.providerName,
          provider.modelName,
          provider.freeQuota,
          provider.maxClipDuration,
          provider.resolution,
          provider.watermark,
          provider.commercialUsePermission,
          provider.apiAvailability,
          provider.testStatus,
          provider.notes,
          provider.lastVerifiedAt,
          provider.updatedAt,
        ],
      );
      return mapProviderRow(updated.rows[0]);
    }, this.poolOverride);
  }

  public async deleteProvider(id: string): Promise<boolean> {
    const res = await queryDb(
      `DELETE FROM providers WHERE id = $1`,
      [id],
      this.poolOverride,
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async getSettings(): Promise<CostProtectionSettings> {
    const res = await queryDb(
      `SELECT * FROM platform_settings WHERE id = 1 LIMIT 1`,
      [],
      this.poolOverride,
    );
    return mapSettingsRow(res.rows[0]);
  }

  public async updateSettings(
    mutator: (settings: CostProtectionSettings) => void,
  ): Promise<CostProtectionSettings> {
    return withTransaction(async (client) => {
      await client.query(`INSERT INTO platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
      const locked = await client.query(`SELECT * FROM platform_settings WHERE id = 1 FOR UPDATE`);
      const settings = mapSettingsRow(locked.rows[0]);
      mutator(settings);
      const updated = await client.query(
        `UPDATE platform_settings SET
           free_first_only = $1,
           paid_api_calls_enabled = $2,
           auto_upgrade_blocked = $3,
           admin_approval_required_for_paid = $4,
           stop_on_quota_exhaustion = $5,
           single_account_policy_enforced = $6,
           monthly_paid_budget_cap_usd = $7,
           artifact_retention_days = $8,
           updated_at = now()
         WHERE id = 1
         RETURNING *`,
        [
          settings.freeFirstOnly,
          settings.paidApiCallsEnabled,
          settings.autoUpgradeBlocked,
          settings.adminApprovalRequiredForPaid,
          settings.stopOnQuotaExhaustion,
          settings.singleAccountPolicyEnforced,
          settings.monthlyPaidBudgetCapUsd,
          settings.artifactRetentionDays,
        ],
      );
      return mapSettingsRow(updated.rows[0]);
    }, this.poolOverride);
  }

  public async getLastTestReport(): Promise<WorkerTestReport | null> {
    const res = await queryDb<{ last_test_report_json: WorkerTestReport | null }>(
      `SELECT last_test_report_json FROM platform_settings WHERE id = 1 LIMIT 1`,
      [],
      this.poolOverride,
    );
    return res.rows[0]?.last_test_report_json ?? null;
  }

  public async appendAuditLog(entry: CreateAuditLogInput): Promise<void> {
    await queryDb(
      `INSERT INTO audit_logs (actor_user_id, actor_email, action, target_type, target_id, metadata_json, ip_hash)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [
        entry.actorUserId ?? null,
        entry.actorEmail ?? null,
        entry.action.slice(0, 120),
        entry.targetType ?? null,
        entry.targetId ?? null,
        JSON.stringify(entry.metadata ?? {}),
        entry.ipHash ?? null,
      ],
      this.poolOverride,
    );
  }

  public async listAuditLogs(limit = 50): Promise<AuditLogEntry[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.round(limit)));
    const res = await queryDb(
      `SELECT id, actor_user_id, actor_email, action, target_type, target_id, metadata_json, ip_hash, created_at
       FROM audit_logs ORDER BY id DESC LIMIT $1`,
      [safeLimit],
      this.poolOverride,
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
      actorEmail: r.actor_email ? String(r.actor_email) : null,
      action: String(r.action),
      targetType: r.target_type ? String(r.target_type) : null,
      targetId: r.target_id ? String(r.target_id) : null,
      metadata: (r.metadata_json ?? {}) as Record<string, unknown>,
      ipHash: r.ip_hash ? String(r.ip_hash) : null,
      createdAt: toIso(r.created_at),
    }));
  }
}
