import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { closeDb, getPool, sanitizeDbError, withTransaction } from '../server/db/client.ts';
import { runMigrations } from '../server/db/migrate.ts';
import type { PlatformState } from '../server/types.ts';

export interface ImportSummary {
  dryRun: boolean;
  sourceFile: string;
  users: { seen: number; inserted: number };
  jobs: { seen: number; inserted: number };
  checkpoints: { seen: number; inserted: number };
  logs: { seen: number; inserted: number };
  artifacts: { seen: number; inserted: number };
  providers: { seen: number; inserted: number };
  settingsUpdated: boolean;
}

export async function importStateJsonToPostgres(options: {
  sourcePath?: string;
  dryRun?: boolean;
  poolOverride?: Pool;
}): Promise<ImportSummary> {
  const sourceFile = path.resolve(
    options.sourcePath ?? path.join(process.cwd(), 'data', 'state.json'),
  );
  const dryRun = Boolean(options.dryRun);

  if (!fs.existsSync(sourceFile)) {
    throw new Error(`Source state file not found: ${path.basename(sourceFile)}`);
  }

  const raw = fs.readFileSync(sourceFile, 'utf-8');
  const parsed = JSON.parse(raw) as Partial<PlatformState>;

  const users = Array.isArray(parsed.users) ? parsed.users : [];
  const jobs = Array.isArray(parsed.jobs) ? parsed.jobs : [];
  const artifacts = Array.isArray(parsed.artifacts) ? parsed.artifacts : [];
  const providers = Array.isArray(parsed.providers) ? parsed.providers : [];
  const settings = parsed.settings ?? null;
  const lastTestReport = parsed.lastTestReport ?? null;

  const summary: ImportSummary = {
    dryRun,
    sourceFile: path.basename(sourceFile),
    users: { seen: users.length, inserted: 0 },
    jobs: { seen: jobs.length, inserted: 0 },
    checkpoints: { seen: jobs.reduce((acc, j) => acc + (j.checkpoints?.length ?? 0), 0), inserted: 0 },
    logs: { seen: jobs.reduce((acc, j) => acc + (j.logs?.length ?? 0), 0), inserted: 0 },
    artifacts: { seen: artifacts.length, inserted: 0 },
    providers: { seen: providers.length, inserted: 0 },
    settingsUpdated: false,
  };

  if (dryRun) {
    return summary;
  }

  const pool = options.poolOverride ?? getPool();
  await runMigrations(pool);

  await withTransaction(async (client) => {
    const knownUserIds = new Set<string>();
    const existingUsersRes = await client.query<{ id: string }>('SELECT id FROM users');
    for (const r of existingUsersRes.rows) knownUserIds.add(r.id);

    for (const u of users) {
      const email = String(u.email ?? '').trim().toLowerCase();
      if (!u.id || !email || !u.passwordHash) continue;
      const role = u.role === 'admin' || u.role === 'operator' || u.role === 'viewer' ? u.role : 'viewer';
      const ins = await client.query(
        `INSERT INTO users (id, email, password_hash, role, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT DO NOTHING`,
        [u.id, email, u.passwordHash, role, u.createdAt || new Date().toISOString(), u.updatedAt || new Date().toISOString()],
      );
      if ((ins.rowCount ?? 0) > 0) {
        summary.users.inserted += 1;
        knownUserIds.add(u.id);
      }
    }

    const knownJobIds = new Set<string>();
    const existingJobsRes = await client.query<{ id: string }>('SELECT id FROM jobs');
    for (const r of existingJobsRes.rows) knownJobIds.add(r.id);

    for (const j of jobs) {
      if (!j.id || !j.title) continue;
      const ownerUserId = j.ownerId && knownUserIds.has(j.ownerId) ? j.ownerId : null;
      const ins = await client.query(
        `INSERT INTO jobs (
           id, owner_user_id, idempotency_key, title, mode, action, engine, status,
           retry_count, max_retries, resumable, worker_provider, external_run_id, external_run_url,
           quota_note, error_message, resource_limits_json, active_artifact_id,
           created_at, updated_at, started_at, completed_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,
           $9,$10,$11,$12,$13,$14,
           $15,$16,$17::jsonb,$18,
           $19,$20,$21,$22
         )
         ON CONFLICT (id) DO NOTHING`,
        [
          j.id,
          ownerUserId,
          j.idempotencyKey ?? null,
          j.title,
          j.mode,
          j.action,
          j.engine,
          j.status,
          j.retryCount ?? 0,
          j.maxRetries ?? 2,
          j.resumable !== false,
          j.workerProvider || 'unconfigured',
          j.externalRunId ?? null,
          j.externalRunUrl ?? null,
          j.quotaNote ?? '',
          j.errorMessage ?? null,
          JSON.stringify(j.resourceLimits ?? { maxRuntimeMinutes: 15, maxMemoryMb: 4096, maxRetries: 2, estimatedCostUsd: 0 }),
          j.artifactId ?? null,
          j.createdAt || new Date().toISOString(),
          j.updatedAt || new Date().toISOString(),
          j.startedAt ?? null,
          j.completedAt ?? null,
        ],
      );

      const jobInserted = (ins.rowCount ?? 0) > 0;
      if (jobInserted) {
        summary.jobs.inserted += 1;
        knownJobIds.add(j.id);
      }

      if (knownJobIds.has(j.id)) {
        const checkpoints = Array.isArray(j.checkpoints) ? j.checkpoints : [];
        for (let i = 0; i < checkpoints.length; i += 1) {
          const cp = checkpoints[i];
          const cpIns = await client.query(
            `INSERT INTO job_checkpoints (job_id, checkpoint_id, label, status, detail, position, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (job_id, checkpoint_id) DO NOTHING`,
            [j.id, cp.id, cp.label, cp.status, cp.detail ?? null, i, cp.updatedAt ?? null],
          );
          if ((cpIns.rowCount ?? 0) > 0) summary.checkpoints.inserted += 1;
        }

        // Only import logs when the job itself was newly inserted so re-running never duplicates log lines.
        if (jobInserted && Array.isArray(j.logs)) {
          for (const log of j.logs) {
            await client.query(
              `INSERT INTO job_logs (job_id, level, message, created_at) VALUES ($1,$2,$3,$4)`,
              [j.id, log.level || 'info', String(log.message ?? '').slice(0, 1200), log.timestamp || new Date().toISOString()],
            );
            summary.logs.inserted += 1;
          }
        }
      }
    }

    for (const a of artifacts) {
      if (!a.id || !a.jobId || !knownJobIds.has(a.jobId)) continue;
      const ownerUserId = a.ownerId && knownUserIds.has(a.ownerId) ? a.ownerId : null;
      const ins = await client.query(
        `INSERT INTO artifacts (
           id, job_id, owner_user_id, mode, filename, storage_provider,
           external_storage_key, external_url, local_path, size_bytes,
           codec, width, height, duration_seconds, verified_playable,
           validation_note, checksum_sha256, created_at, expires_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,
           $7,$8,$9,$10,
           $11,$12,$13,$14,$15,
           $16,$17,$18,$19
         )
         ON CONFLICT (id) DO NOTHING`,
        [
          a.id,
          a.jobId,
          ownerUserId,
          a.mode,
          a.filename,
          a.storageLocation || 'local',
          a.externalStorageKey ?? null,
          a.externalUrl ?? null,
          a.localPath ?? null,
          a.sizeBytes ?? 0,
          a.codec ?? null,
          a.width ?? null,
          a.height ?? null,
          a.durationSeconds ?? null,
          Boolean(a.verifiedPlayable),
          a.validationNote ?? '',
          a.checksumSha256 ?? null,
          a.createdAt || new Date().toISOString(),
          a.expiresAt ?? null,
        ],
      );
      if ((ins.rowCount ?? 0) > 0) summary.artifacts.inserted += 1;
    }

    for (const p of providers) {
      if (!p.id || !p.providerName || !p.modelName) continue;
      const ins = await client.query(
        `INSERT INTO providers (
           id, provider_name, model_name, free_quota, max_clip_duration, resolution,
           watermark, commercial_use_permission, api_availability, test_status,
           notes, last_verified_at, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (id) DO NOTHING`,
        [
          p.id,
          p.providerName,
          p.modelName,
          p.freeQuota ?? 'Not tested',
          p.maxClipDuration ?? 'Not tested',
          p.resolution ?? 'Not tested',
          p.watermark ?? 'Not tested',
          p.commercialUsePermission ?? 'Not tested',
          p.apiAvailability ?? 'Not tested',
          p.testStatus ?? 'not_tested',
          p.notes ?? '',
          p.lastVerifiedAt ?? null,
          p.createdAt || new Date().toISOString(),
          p.updatedAt || new Date().toISOString(),
        ],
      );
      if ((ins.rowCount ?? 0) > 0) summary.providers.inserted += 1;
    }

    if (settings || lastTestReport) {
      await client.query(
        `INSERT INTO platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
      );
      await client.query(
        `UPDATE platform_settings SET
           free_first_only = COALESCE($1, free_first_only),
           paid_api_calls_enabled = COALESCE($2, paid_api_calls_enabled),
           auto_upgrade_blocked = COALESCE($3, auto_upgrade_blocked),
           admin_approval_required_for_paid = COALESCE($4, admin_approval_required_for_paid),
           stop_on_quota_exhaustion = COALESCE($5, stop_on_quota_exhaustion),
           single_account_policy_enforced = COALESCE($6, single_account_policy_enforced),
           monthly_paid_budget_cap_usd = COALESCE($7, monthly_paid_budget_cap_usd),
           artifact_retention_days = COALESCE($8, artifact_retention_days),
           last_test_report_json = COALESCE(last_test_report_json, $9::jsonb),
           updated_at = now()
         WHERE id = 1`,
        [
          settings?.freeFirstOnly ?? null,
          settings?.paidApiCallsEnabled ?? null,
          settings?.autoUpgradeBlocked ?? null,
          settings?.adminApprovalRequiredForPaid ?? null,
          settings?.stopOnQuotaExhaustion ?? null,
          settings?.singleAccountPolicyEnforced ?? null,
          settings?.monthlyPaidBudgetCapUsd ?? null,
          settings?.artifactRetentionDays ?? null,
          lastTestReport ? JSON.stringify(lastTestReport) : null,
        ],
      );
      summary.settingsUpdated = true;
    }
  }, pool);

  return summary;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const sourceArg = args.find((a) => !a.startsWith('--'));

  try {
    const summary = await importStateJsonToPostgres({ sourcePath: sourceArg, dryRun });
    console.log(JSON.stringify({ ok: true, ...summary }));
  } catch (err) {
    console.error(
      JSON.stringify({
        ok: false,
        error: sanitizeDbError(err, err instanceof Error ? err.message : 'Import failed.'),
      }),
    );
    process.exitCode = 1;
  } finally {
    await closeDb().catch(() => {});
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  void main();
}
