import fs from 'node:fs';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { getPool, recordDbError, sanitizeDbError } from '../db/client.ts';
import type { StateRepository } from '../db/repository.ts';
import type { ProductionRun, PipelineStageState } from './types.ts';
import type { ProductionRunStore } from './productionStore.ts';
import type { OrchestrationQueue } from './queue.ts';

export interface DurablePersistenceStatus {
  durable: boolean;
  backend: 'postgres' | 'file';
  configured: boolean;
  warning: string | null;
}

export interface RecoveryRunAction {
  runId: string;
  previousStatus: ProductionRun['status'];
  action: 'resumed' | 'paused_external_in_flight' | 'failed_unrecoverable' | 'skipped_active' | 'skipped_locked';
  reason: string;
  externalJobId: string | null;
  completedStagesPreserved: number;
}

export interface RecoveryJobAction {
  jobId: string;
  previousStatus: string;
  action: 'preserved_awaiting_poll' | 'failed_pre_dispatch';
  externalRunId: string | null;
  reason: string;
}

export interface StartupRecoveryReport {
  startedAt: string;
  finishedAt: string;
  persistence: DurablePersistenceStatus;
  lockMode: 'postgres_advisory' | 'file_exclusive' | 'in_memory' | 'skipped_locked';
  dbUnavailable: boolean;
  warnings: string[];
  runsScanned: number;
  runsResumed: number;
  runsPausedExternal: number;
  runsFailedUnrecoverable: number;
  runsSkipped: number;
  runActions: RecoveryRunAction[];
  jobsScanned: number;
  jobsPreserved: number;
  jobsFailed: number;
  jobActions: RecoveryJobAction[];
}

export interface RecoveryLockHandle {
  acquired: boolean;
  mode: 'postgres_advisory' | 'file_exclusive' | 'in_memory';
  release: () => Promise<void>;
}

const DEFAULT_LOCK_FILE = path.resolve(process.cwd(), 'data', '.recovery.lock');
const STALE_FILE_LOCK_MS = 120_000;
const GLOBAL_RECOVERY_LOCK_KEY = 'frameforge:startup_recovery';

function redactSecrets(msg: string): string {
  return msg
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]')
    .replace(/\bsk-or-[0-9A-Za-z_-]{8,}\b/g, '[REDACTED]')
    .replace(/\bgh[pousr]_[0-9A-Za-z]{16,}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[0-9A-Za-z._-]{16,}\b/gi, 'Bearer [REDACTED]')
    .slice(0, 400);
}

/**
 * Verifies durable persistence configuration honestly.
 * Never silently treats ephemeral local JSON as durable production storage.
 */
export function checkDurablePersistenceStatus(env: NodeJS.ProcessEnv = process.env): DurablePersistenceStatus {
  const backendRaw = (env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase();
  const hasDbUrl = Boolean((env.DATABASE_URL ?? '').trim());
  const isProd = (env.NODE_ENV ?? '').trim().toLowerCase() === 'production';

  if (backendRaw === 'postgres') {
    if (!hasDbUrl) {
      return {
        durable: false,
        backend: 'postgres',
        configured: false,
        warning:
          'PERSISTENCE_BACKEND=postgres is set but DATABASE_URL is missing. Durable storage is unavailable.',
      };
    }
    return {
      durable: true,
      backend: 'postgres',
      configured: true,
      warning: null,
    };
  }

  return {
    durable: false,
    backend: 'file',
    configured: true,
    warning: isProd
      ? 'WARNING: Running with ephemeral local JSON persistence in production (PERSISTENCE_BACKEND=file). Job checkpoints will NOT survive container disk resets. Configure PostgreSQL (PERSISTENCE_BACKEND=postgres + DATABASE_URL) for durable production recovery.'
      : 'Local JSON persistence active (PERSISTENCE_BACKEND=file). Suitable for local development only; not durable across ephemeral container restarts.',
  };
}

/**
 * Acquires an atomic lock using PostgreSQL advisory locks when PG is enabled,
 * falling back to an exclusive lockfile (O_EXCL / 'wx') for single-host file mode.
 */
export async function acquireRecoveryLock(
  lockKey: string,
  options: {
    usePostgres?: boolean;
    poolOverride?: Pool;
    lockFilePath?: string;
  } = {},
): Promise<RecoveryLockHandle> {
  const usePg =
    options.usePostgres ??
    ((process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres' &&
      Boolean((process.env.DATABASE_URL ?? '').trim()));

  if (usePg) {
    let client: PoolClient | null = null;
    try {
      const pool = options.poolOverride ?? getPool();
      client = await pool.connect();
      const res = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
        [lockKey],
      );
      const locked = Boolean(res.rows[0]?.locked);
      if (!locked) {
        client.release();
        return {
          acquired: false,
          mode: 'postgres_advisory',
          release: async () => undefined,
        };
      }
      const heldClient = client;
      return {
        acquired: true,
        mode: 'postgres_advisory',
        release: async () => {
          try {
            await heldClient.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]);
          } catch {
            // Connection may already be closed; advisory lock auto-releases on disconnect.
          } finally {
            heldClient.release();
          }
        },
      };
    } catch (err) {
      if (client) {
        try {
          client.release();
        } catch {
          // Ignore release failure.
        }
      }
      const safe = recordDbError(err);
      const wrapped = new Error(
        `PostgreSQL advisory lock acquisition failed${safe.code ? ` [code=${safe.code}]` : ''}: ${safe.message}`,
      );
      if (safe.code) {
        (wrapped as Error & { code?: string }).code = safe.code;
      }
      throw wrapped;
    }
  }

  const baseFile = options.lockFilePath ?? DEFAULT_LOCK_FILE;
  const safeSuffix = lockKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  const lockPath =
    lockKey === GLOBAL_RECOVERY_LOCK_KEY ? baseFile : `${baseFile}.${safeSuffix}`;

  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    if (fs.existsSync(lockPath)) {
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > STALE_FILE_LOCK_MS) {
          fs.unlinkSync(lockPath);
        }
      } catch {
        // Ignore race with another process removing stale lock.
      }
    }
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, key: lockKey, at: new Date().toISOString() }), 'utf-8');
    fs.closeSync(fd);
    return {
      acquired: true,
      mode: 'file_exclusive',
      release: async () => {
        try {
          if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
        } catch {
          // Ignore cleanup failure.
        }
      },
    };
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === 'EEXIST') {
      return {
        acquired: false,
        mode: 'file_exclusive',
        release: async () => undefined,
      };
    }
    return {
      acquired: true,
      mode: 'in_memory',
      release: async () => undefined,
    };
  }
}

const EXTERNAL_DISPATCH_STAGE_IDS = new Set([
  'animation_rendering',
  'publishing',
]);

function detectExternalInFlightJobId(run: ProductionRun): string | null {
  if (run.linkedJobId && run.linkedJobId.trim()) {
    return run.linkedJobId.trim();
  }
  const cinematicShots = run.assets?.manifestCinematic?.shots;
  if (Array.isArray(cinematicShots)) {
    for (const shot of cinematicShots) {
      if (typeof shot.externalJobId === 'string' && shot.externalJobId.trim()) {
        return shot.externalJobId.trim();
      }
    }
  }
  if (run.publishJobId && run.publishJobId.trim()) {
    return run.publishJobId.trim();
  }
  return null;
}

function appendRecoveryLog(
  run: ProductionRun,
  level: 'info' | 'warn' | 'error',
  message: string,
): void {
  const safeMsg = redactSecrets(message);
  run.logs.push({
    timestamp: new Date().toISOString(),
    stageId: 'orchestrator',
    level,
    message: safeMsg,
  });
  if (run.logs.length > 400) {
    run.logs = run.logs.slice(-400);
  }
}

function hasValidCheckpoints(stages: unknown): stages is PipelineStageState[] {
  return (
    Array.isArray(stages) &&
    stages.length > 0 &&
    stages.every((s) => s && typeof s === 'object' && typeof (s as PipelineStageState).id === 'string' && typeof (s as PipelineStageState).status === 'string')
  );
}

/**
 * Performs safe startup reconciliation of orphaned production runs and render jobs.
 * - Uses PostgreSQL advisory locks when PG is enabled (atomic across concurrent instances).
 * - Never submits an external generation/render/publish job twice.
 * - Preserves all completed stages, assets, and externalJobId/linkedJobId values.
 * - Respects OrchestrationQueue concurrency limits.
 * - Never crashes startup or leaks secrets if DB is unavailable.
 */
export async function reconcileOrphanedJobs(params: {
  store: ProductionRunStore;
  queue: OrchestrationQueue;
  repo: StateRepository;
  enqueueRun: (runId: string) => void;
  usePostgresLock?: boolean;
  poolOverride?: Pool;
  lockFilePath?: string;
  logger?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}): Promise<StartupRecoveryReport> {
  const startedAt = new Date().toISOString();
  const persistence = checkDurablePersistenceStatus();
  const log =
    params.logger ??
    ((level: 'info' | 'warn' | 'error', msg: string) => {
      const line = `[recovery] ${redactSecrets(msg)}`;
      if (level === 'error') console.error(line);
      else if (level === 'warn') console.warn(line);
      else console.log(line);
    });

  const warnings: string[] = [];
  if (persistence.warning) {
    warnings.push(persistence.warning);
    log('warn', persistence.warning);
  }

  const report: StartupRecoveryReport = {
    startedAt,
    finishedAt: startedAt,
    persistence,
    lockMode: 'in_memory',
    dbUnavailable: false,
    warnings,
    runsScanned: 0,
    runsResumed: 0,
    runsPausedExternal: 0,
    runsFailedUnrecoverable: 0,
    runsSkipped: 0,
    runActions: [],
    jobsScanned: 0,
    jobsPreserved: 0,
    jobsFailed: 0,
    jobActions: [],
  };

  let globalLock: RecoveryLockHandle;
  try {
    globalLock = await acquireRecoveryLock(GLOBAL_RECOVERY_LOCK_KEY, {
      usePostgres: params.usePostgresLock,
      poolOverride: params.poolOverride,
      lockFilePath: params.lockFilePath,
    });
  } catch (err) {
    report.dbUnavailable = true;
    const safe = recordDbError(err);
    const msg = sanitizeDbError(err, 'Database unavailable during startup recovery.');
    const logMsg = `${msg}${safe.code ? ` [code=${safe.code}]` : ''}: ${safe.message}`;
    warnings.push(logMsg);
    log('warn', logMsg);
    report.finishedAt = new Date().toISOString();
    return report;
  }

  if (!globalLock.acquired) {
    report.lockMode = 'skipped_locked';
    const msg = 'Another server instance holds the startup recovery lock; skipping duplicate sweep.';
    warnings.push(msg);
    log('info', msg);
    report.finishedAt = new Date().toISOString();
    return report;
  }

  report.lockMode = globalLock.mode;

  try {
    // 1. Reconcile ProductionRun entries left in 'running' or 'queued'.
    let allRuns: ProductionRun[] = [];
    try {
      allRuns = await params.store.list();
    } catch (err) {
      report.dbUnavailable = true;
      const safe = recordDbError(err);
      const msg = sanitizeDbError(err, 'Unable to read production runs during recovery.');
      const logMsg = `${msg}${safe.code ? ` [code=${safe.code}]` : ''}: ${safe.message}`;
      warnings.push(logMsg);
      log('warn', logMsg);
    }

    const orphanedRuns = allRuns.filter((r) => r.status === 'running' || r.status === 'queued');
    report.runsScanned = orphanedRuns.length;

    for (const run of orphanedRuns) {
      if (params.queue.has(run.id)) {
        report.runsSkipped += 1;
        report.runActions.push({
          runId: run.id,
          previousStatus: run.status,
          action: 'skipped_active',
          reason: 'Run is already active or queued in this process.',
          externalJobId: detectExternalInFlightJobId(run),
          completedStagesPreserved: Array.isArray(run.stages)
            ? run.stages.filter((s) => s.status === 'completed').length
            : 0,
        });
        continue;
      }

      let runLock: RecoveryLockHandle;
      try {
        runLock = await acquireRecoveryLock(`frameforge:recover:${run.id}`, {
          usePostgres: params.usePostgresLock,
          poolOverride: params.poolOverride,
          lockFilePath: params.lockFilePath,
        });
      } catch {
        report.dbUnavailable = true;
        report.runsSkipped += 1;
        continue;
      }

      if (!runLock.acquired) {
        report.runsSkipped += 1;
        report.runActions.push({
          runId: run.id,
          previousStatus: run.status,
          action: 'skipped_locked',
          reason: 'Another instance is currently recovering this run.',
          externalJobId: detectExternalInFlightJobId(run),
          completedStagesPreserved: Array.isArray(run.stages)
            ? run.stages.filter((s) => s.status === 'completed').length
            : 0,
        });
        continue;
      }

      try {
        const fresh = (await params.store.getById(run.id)) ?? run;
        if (fresh.status !== 'running' && fresh.status !== 'queued') {
          report.runsSkipped += 1;
          continue;
        }

        const now = new Date().toISOString();
        const completedCount = hasValidCheckpoints(fresh.stages)
          ? fresh.stages.filter((s) => s.status === 'completed').length
          : 0;

        // Case A: Missing or corrupted stage checkpoints -> unrecoverable.
        if (!hasValidCheckpoints(fresh.stages)) {
          fresh.status = 'failed';
          fresh.errorMessage = 'Orphaned run missing stage checkpoints after restart; cannot safely resume.';
          fresh.updatedAt = now;
          fresh.completedAt = now;
          if (!Array.isArray(fresh.logs)) fresh.logs = [];
          appendRecoveryLog(fresh, 'error', fresh.errorMessage);
          await params.store.save(fresh, 'run_update');
          report.runsFailedUnrecoverable += 1;
          report.runActions.push({
            runId: fresh.id,
            previousStatus: run.status,
            action: 'failed_unrecoverable',
            reason: fresh.errorMessage,
            externalJobId: null,
            completedStagesPreserved: 0,
          });
          log('warn', `Run ${fresh.id} marked failed (missing stage checkpoints).`);
          continue;
        }

        // Case B: External job ID already exists on an active/interrupted external stage ->
        // NEVER re-dispatch; pause cleanly preserving externalJobId and completed stages.
        const externalJobId = detectExternalInFlightJobId(fresh);
        const runningStage = fresh.stages.find((s) => s.status === 'running') ?? null;
        const hasExternalInFlight =
          Boolean(externalJobId) &&
          (Boolean(runningStage && EXTERNAL_DISPATCH_STAGE_IDS.has(runningStage.id)) ||
            (fresh.status === 'running' &&
              fresh.stages.some((s) => EXTERNAL_DISPATCH_STAGE_IDS.has(s.id) && s.status !== 'completed') &&
              fresh.currentStageId !== null &&
              EXTERNAL_DISPATCH_STAGE_IDS.has(fresh.currentStageId)));

        // Also guard cinematic shots that already carry external provider job IDs even if stage is mid-flight.
        const cinematicHasExternalShot = Boolean(
          fresh.assets?.manifestCinematic?.shots?.some(
            (sh) => typeof sh.externalJobId === 'string' && sh.externalJobId.trim().length > 0,
          ),
        );

        if (hasExternalInFlight || (fresh.status === 'running' && cinematicHasExternalShot)) {
          const reason = `Server restarted while external job "${externalJobId ?? 'unknown'}" was in flight. Paused safely to avoid duplicate dispatch; verify/poll external status before resuming.`;
          fresh.status = 'paused';
          fresh.blockerReason = reason;
          fresh.updatedAt = now;
          if (runningStage) {
            runningStage.status = 'paused';
            runningStage.activityMessage = 'Paused on restart — external job ID preserved.';
            runningStage.lastActivityAt = now;
          }
          appendRecoveryLog(fresh, 'warn', reason);
          await params.store.save(fresh, 'stage_update');
          report.runsPausedExternal += 1;
          report.runActions.push({
            runId: fresh.id,
            previousStatus: run.status,
            action: 'paused_external_in_flight',
            reason,
            externalJobId,
            completedStagesPreserved: completedCount,
          });
          log('warn', `Run ${fresh.id} paused safely preserving externalJobId=${externalJobId ?? 'n/a'}.`);
          continue;
        }

        // Case C: Safe to resume from checkpoint (preserves all completed stages & assets).
        const prevStatus = fresh.status;
        fresh.status = 'queued';
        fresh.blockerReason = null;
        fresh.errorMessage = null;
        fresh.updatedAt = now;
        for (const s of fresh.stages) {
          if (s.status === 'running') {
            s.status = 'waiting';
            s.activityMessage = 'Interrupted by restart; queued to resume from checkpoint.';
            s.lastActivityAt = now;
          }
        }
        appendRecoveryLog(
          fresh,
          'info',
          `Startup recovery re-queued orphaned ${prevStatus} run (${completedCount}/${fresh.stages.length} completed stages preserved).`,
        );
        await params.store.save(fresh, 'stage_update');
        params.enqueueRun(fresh.id);
        report.runsResumed += 1;
        report.runActions.push({
          runId: fresh.id,
          previousStatus: prevStatus,
          action: 'resumed',
          reason: `Re-queued cleanly from checkpoint (${completedCount}/${fresh.stages.length} completed stages preserved).`,
          externalJobId,
          completedStagesPreserved: completedCount,
        });
        log('info', `Run ${fresh.id} re-queued cleanly (${completedCount}/${fresh.stages.length} stages preserved).`);
      } finally {
        await runLock.release();
      }
    }

    // 2. Reconcile legacy/smoke RenderJob records left in 'running' or 'queued'.
    try {
      const allJobs = await params.repo.listJobs();
      const orphanedJobs = allJobs.filter((j) => j.status === 'running' || j.status === 'queued');
      report.jobsScanned = orphanedJobs.length;

      for (const job of orphanedJobs) {
        const now = new Date().toISOString();
        if (job.externalRunId) {
          await params.repo.updateJob(job.id, (target) => {
            target.status = 'running';
            target.updatedAt = now;
            return {
              appendedLogs: [
                {
                  timestamp: now,
                  level: 'warn',
                  message: `Startup recovery preserved external run #${target.externalRunId} without re-dispatching. Poll status to finish verification.`,
                },
              ],
            };
          });
          report.jobsPreserved += 1;
          report.jobActions.push({
            jobId: job.id,
            previousStatus: job.status,
            action: 'preserved_awaiting_poll',
            externalRunId: job.externalRunId,
            reason: 'Preserved existing externalRunId; will not re-dispatch.',
          });
        } else {
          const reason = 'Server restarted before remote dispatch completed. Marked failed safely to prevent duplicate external execution.';
          await params.repo.updateJob(job.id, (target) => {
            target.status = 'failed';
            target.errorMessage = reason;
            target.updatedAt = now;
            target.completedAt = now;
            return {
              appendedLogs: [{ timestamp: now, level: 'error', message: reason }],
            };
          });
          report.jobsFailed += 1;
          report.jobActions.push({
            jobId: job.id,
            previousStatus: job.status,
            action: 'failed_pre_dispatch',
            externalRunId: null,
            reason,
          });
        }
      }
    } catch (err) {
      report.dbUnavailable = true;
      const safe = recordDbError(err);
      const msg = sanitizeDbError(err, 'Unable to read render jobs during recovery.');
      const logMsg = `${msg}${safe.code ? ` [code=${safe.code}]` : ''}: ${safe.message}`;
      warnings.push(logMsg);
      log('warn', logMsg);
    }
  } finally {
    await globalLock.release();
  }

  report.finishedAt = new Date().toISOString();
  return report;
}
