import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Pool, PoolClient, QueryResult } from 'pg';

interface RecordedQuery {
  sql: string;
  params: unknown[];
}

interface FakePoolState {
  queries: RecordedQuery[];
  txEvents: string[];
  appliedMigrations: Set<string>;
  users: Map<string, Record<string, unknown>>;
  sessions: Map<string, Record<string, unknown>>;
  jobs: Map<string, Record<string, unknown>>;
  jobsByIdempotencyKey: Map<string, string>;
  checkpoints: Map<string, Record<string, unknown>>;
  logs: Array<Record<string, unknown>>;
  retries: Map<string, Record<string, unknown>>;
  artifacts: Map<string, Record<string, unknown>>;
  providers: Map<string, Record<string, unknown>>;
  auditLogs: Array<Record<string, unknown>>;
  settings: Record<string, unknown>;
  failOnSql?: RegExp | null;
  existingTables?: Set<string> | null;
}

function makeFakeResult(rows: Array<Record<string, unknown>> = [], rowCount?: number): QueryResult {
  return {
    rows,
    command: '',
    rowCount: rowCount ?? rows.length,
    oid: 0,
    fields: [],
  };
}

function createFakePgPool() {
  const state: FakePoolState = {
    queries: [],
    txEvents: [],
    appliedMigrations: new Set(),
    users: new Map(),
    sessions: new Map(),
    jobs: new Map(),
    jobsByIdempotencyKey: new Map(),
    checkpoints: new Map(),
    logs: [],
    retries: new Map(),
    artifacts: new Map(),
    providers: new Map(),
    auditLogs: [],
    settings: {
      id: 1,
      free_first_only: true,
      paid_api_calls_enabled: false,
      auto_upgrade_blocked: true,
      admin_approval_required_for_paid: true,
      stop_on_quota_exhaustion: true,
      single_account_policy_enforced: true,
      monthly_paid_budget_cap_usd: 0,
      artifact_retention_days: 7,
      last_test_report_json: null,
    },
    failOnSql: null,
    existingTables: null,
  };

  const handleQuery = async (sqlRaw: string, params: unknown[] = []): Promise<QueryResult> => {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      state.txEvents.push(sql);
      return makeFakeResult([]);
    }
    state.queries.push({ sql, params });

    if (state.failOnSql && state.failOnSql.test(sql)) {
      const err = new Error('Simulated DB failure containing postgres://secret:pass@db.example/app') as Error & { code?: string };
      err.code = '57014';
      throw err;
    }

    if (/^SELECT 1 AS ok/i.test(sql)) return makeFakeResult([{ ok: 1 }]);

    if (/CREATE TABLE IF NOT EXISTS schema_migrations/i.test(sql)) return makeFakeResult([]);
    if (/CREATE TABLE|CREATE INDEX|INSERT INTO platform_settings \(id\) VALUES \(1\)/i.test(sql)) {
      return makeFakeResult([]);
    }
    if (/SELECT version FROM schema_migrations/i.test(sql)) {
      return makeFakeResult([...state.appliedMigrations].map((version) => ({ version })));
    }
    if (/SELECT MAX\(version\) AS version FROM schema_migrations/i.test(sql)) {
      const versions = [...state.appliedMigrations].sort();
      return makeFakeResult([{ version: versions.at(-1) ?? null }]);
    }
    if (/INSERT INTO schema_migrations/i.test(sql)) {
      state.appliedMigrations.add(String(params[0]));
      return makeFakeResult([], 1);
    }

    // Counts query in checkDbHealth
    if (/AS users,.*AS audit_logs/i.test(sql)) {
      return makeFakeResult([
        {
          users: String(state.users.size),
          sessions: String(state.sessions.size),
          jobs: String(state.jobs.size),
          artifacts: String(state.artifacts.size),
          providers: String(state.providers.size),
          audit_logs: String(state.auditLogs.length),
        },
      ]);
    }

    // Schema table existence check in checkDbHealth
    if (/FROM information_schema\.tables/i.test(sql)) {
      const requested = (params[0] as string[]) ?? [];
      const filtered = state.existingTables
        ? requested.filter((table_name) => state.existingTables!.has(table_name))
        : requested;
      return makeFakeResult(filtered.map((table_name) => ({ table_name })));
    }

    // Per-table COUNT(*) queries in checkDbHealth
    const cntMatch = /^SELECT COUNT\(\*\)::text AS cnt FROM ([a-z_]+)$/i.exec(sql);
    if (cntMatch) {
      const tbl = cntMatch[1];
      const map: Record<string, number> = {
        schema_migrations: state.appliedMigrations.size,
        users: state.users.size,
        sessions: state.sessions.size,
        jobs: state.jobs.size,
        job_checkpoints: state.checkpoints.size,
        job_logs: state.logs.length,
        job_retries: state.retries.size,
        artifacts: state.artifacts.size,
        providers: state.providers.size,
        platform_settings: 1,
        audit_logs: state.auditLogs.length,
      };
      return makeFakeResult([{ cnt: String(map[tbl] ?? 0) }]);
    }

    // Users
    if (/^SELECT id FROM users$/i.test(sql)) {
      return makeFakeResult([...state.users.values()].map((u) => ({ id: u.id })));
    }
    if (/INSERT INTO users/i.test(sql)) {
      const id = String(params[0]);
      const email = String(params[1]);
      if (state.users.has(id) || [...state.users.values()].some((u) => u.email === email)) {
        if (/ON CONFLICT DO NOTHING/i.test(sql)) return makeFakeResult([], 0);
        const dup = new Error('duplicate') as Error & { code?: string };
        dup.code = '23505';
        throw dup;
      }
      const row = {
        id,
        email,
        password_hash: params[2],
        role: params[3],
        is_active: true,
        created_at: params[4],
        updated_at: params[5],
      };
      state.users.set(id, row);
      return makeFakeResult([row], 1);
    }
    if (/FROM users WHERE email = \$1/i.test(sql)) {
      const match = [...state.users.values()].find((u) => u.email === params[0]);
      return makeFakeResult(match ? [match] : []);
    }
    if (/FROM users WHERE id = \$1/i.test(sql)) {
      const match = state.users.get(String(params[0]));
      return makeFakeResult(match ? [match] : []);
    }
    if (/SELECT EXISTS \(SELECT 1 FROM users WHERE role = 'admin'/i.test(sql)) {
      const exists = [...state.users.values()].some((u) => u.role === 'admin' && u.is_active);
      return makeFakeResult([{ exists }]);
    }

    // Sessions
    if (/DELETE FROM sessions/i.test(sql)) return makeFakeResult([], 0);
    if (/INSERT INTO sessions/i.test(sql)) {
      const row = {
        token_hash: params[0],
        user_id: params[1],
        principal_id: params[2],
        email: params[3],
        role: params[4],
        csrf_token: params[5],
        created_at: params[6],
        expires_at: params[7],
        revoked_at: null,
      };
      state.sessions.set(String(params[0]), row);
      return makeFakeResult([], 1);
    }
    if (/FROM sessions WHERE token_hash = \$1/i.test(sql)) {
      const row = state.sessions.get(String(params[0]));
      return makeFakeResult(row && !row.revoked_at ? [row] : []);
    }
    if (/UPDATE sessions SET revoked_at/i.test(sql)) {
      const row = state.sessions.get(String(params[0]));
      if (row) row.revoked_at = new Date().toISOString();
      return makeFakeResult([], row ? 1 : 0);
    }

    // Jobs
    if (/^SELECT id FROM jobs$/i.test(sql)) {
      return makeFakeResult([...state.jobs.values()].map((j) => ({ id: j.id })));
    }
    if (/INSERT INTO jobs/i.test(sql)) {
      const id = String(params[0]);
      const idempotencyKey = params[2] ? String(params[2]) : null;
      if (state.jobs.has(id) || (idempotencyKey && state.jobsByIdempotencyKey.has(idempotencyKey))) {
        return makeFakeResult([], 0);
      }
      const row = {
        id,
        owner_user_id: params[1],
        idempotency_key: idempotencyKey,
        title: params[3],
        mode: params[4],
        action: params[5],
        engine: params[6],
        status: params[7],
        retry_count: params[8],
        max_retries: params[9],
        resumable: params[10],
        worker_provider: params[11],
        external_run_id: params[12],
        external_run_url: params[13],
        quota_note: params[14],
        error_message: params[15],
        resource_limits_json: typeof params[16] === 'string' ? JSON.parse(params[16]) : params[16],
        active_artifact_id: params[17],
        created_at: params[18],
        updated_at: params[19],
        started_at: params[20],
        completed_at: params[21],
      };
      state.jobs.set(id, row);
      if (idempotencyKey) state.jobsByIdempotencyKey.set(idempotencyKey, id);
      return makeFakeResult([{ id }], 1);
    }
    if (/SELECT id FROM jobs WHERE idempotency_key = \$1/i.test(sql)) {
      const id = state.jobsByIdempotencyKey.get(String(params[0]));
      return makeFakeResult(id ? [{ id }] : []);
    }
    if (/SELECT \* FROM jobs WHERE idempotency_key = \$1/i.test(sql)) {
      const id = state.jobsByIdempotencyKey.get(String(params[0]));
      const row = id ? state.jobs.get(id) : undefined;
      return makeFakeResult(row ? [row] : []);
    }
    if (/SELECT \* FROM jobs WHERE id = \$1/i.test(sql)) {
      const row = state.jobs.get(String(params[0]));
      return makeFakeResult(row ? [row] : []);
    }
    if (/UPDATE jobs SET title = \$2/i.test(sql)) {
      const row = state.jobs.get(String(params[0]));
      if (!row) return makeFakeResult([], 0);
      Object.assign(row, {
        title: params[1],
        status: params[2],
        retry_count: params[3],
        max_retries: params[4],
        resumable: params[5],
        worker_provider: params[6],
        external_run_id: params[7],
        external_run_url: params[8],
        quota_note: params[9],
        error_message: params[10],
        active_artifact_id: params[11],
        updated_at: params[12],
        started_at: params[13],
        completed_at: params[14],
      });
      return makeFakeResult([row], 1);
    }
    if (/UPDATE jobs SET external_run_id = COALESCE\(\$2, external_run_id\), external_run_url = COALESCE\(\$3, external_run_url\), active_artifact_id = \$4, status = 'completed'/i.test(sql)) {
      const row = state.jobs.get(String(params[0]));
      if (!row) return makeFakeResult([], 0);
      row.external_run_id = params[1] ?? row.external_run_id;
      row.external_run_url = params[2] ?? row.external_run_url;
      row.active_artifact_id = params[3];
      row.status = 'completed';
      row.error_message = null;
      row.completed_at = params[4];
      row.updated_at = params[4];
      return makeFakeResult([row], 1);
    }
    if (/UPDATE jobs SET external_run_id = COALESCE\(\$2, external_run_id\), external_run_url = COALESCE\(\$3, external_run_url\), status = \$4, error_message = \$5/i.test(sql)) {
      const row = state.jobs.get(String(params[0]));
      if (!row) return makeFakeResult([], 0);
      row.external_run_id = params[1] ?? row.external_run_id;
      row.external_run_url = params[2] ?? row.external_run_url;
      row.status = params[3];
      row.error_message = params[4];
      row.completed_at = params[5];
      row.updated_at = params[6];
      return makeFakeResult([row], 1);
    }

    // Checkpoints
    if (/INSERT INTO job_checkpoints/i.test(sql)) {
      const key = `${params[0]}::${params[1]}`;
      if (state.checkpoints.has(key) && /ON CONFLICT .* DO NOTHING/i.test(sql)) {
        return makeFakeResult([], 0);
      }
      state.checkpoints.set(key, {
        job_id: params[0],
        checkpoint_id: params[1],
        label: params[2],
        status: params[3],
        detail: params[4],
        position: params[5],
        updated_at: params[6],
      });
      return makeFakeResult([], 1);
    }
    if (/FROM job_checkpoints/i.test(sql)) {
      const ids = new Set((params[0] as string[]) ?? []);
      return makeFakeResult([...state.checkpoints.values()].filter((c) => ids.has(String(c.job_id))));
    }

    // Logs
    if (/INSERT INTO job_logs/i.test(sql)) {
      state.logs.push({
        id: state.logs.length + 1,
        job_id: params[0],
        level: params[1],
        message: params[2],
        created_at: params[3],
      });
      return makeFakeResult([], 1);
    }
    if (/FROM job_logs/i.test(sql)) {
      const ids = new Set((params[0] as string[]) ?? []);
      return makeFakeResult(state.logs.filter((l) => ids.has(String(l.job_id))));
    }

    // Retries
    if (/INSERT INTO job_retries/i.test(sql)) {
      const key = `${params[0]}::${params[1]}`;
      state.retries.set(key, {
        id: state.retries.size + 1,
        job_id: params[0],
        attempt_number: params[1],
        worker_provider: params[2],
        external_run_id: params[3],
        status: params[4],
        error_message: params[5],
        started_at: params[6],
        finished_at: params[7],
      });
      return makeFakeResult([], 1);
    }
    if (/FROM job_retries WHERE job_id = \$1/i.test(sql)) {
      return makeFakeResult([...state.retries.values()].filter((r) => r.job_id === params[0]));
    }

    // Artifacts
    if (/INSERT INTO artifacts/i.test(sql)) {
      const id = String(params[0]);
      if (state.artifacts.has(id) && /ON CONFLICT \(id\) DO NOTHING/i.test(sql)) {
        return makeFakeResult([], 0);
      }
      state.artifacts.set(id, {
        id,
        job_id: params[1],
        owner_user_id: params[2],
        mode: params[3],
        filename: params[4],
        storage_provider: params[5],
        external_storage_key: params[6],
        external_url: params[7],
        local_path: params[8],
        size_bytes: params[9],
        codec: params[10],
        width: params[11],
        height: params[12],
        duration_seconds: params[13],
        verified_playable: params[14],
        validation_note: params[15],
        checksum_sha256: params[16],
        created_at: params[17],
        expires_at: params[18],
      });
      return makeFakeResult([], 1);
    }

    // Providers
    if (/INSERT INTO providers/i.test(sql)) {
      const id = String(params[0]);
      if (state.providers.has(id) && /ON CONFLICT \(id\) DO NOTHING/i.test(sql)) {
        return makeFakeResult([], 0);
      }
      state.providers.set(id, { id, provider_name: params[1], model_name: params[2] });
      return makeFakeResult([], 1);
    }

    // Settings
    if (/UPDATE platform_settings SET/i.test(sql)) {
      return makeFakeResult([state.settings], 1);
    }
    if (/INSERT INTO platform_settings/i.test(sql)) {
      state.settings.last_test_report_json = params[0] ? JSON.parse(String(params[0])) : null;
      return makeFakeResult([], 1);
    }

    // Audit logs
    if (/INSERT INTO audit_logs/i.test(sql)) {
      state.auditLogs.unshift({
        id: state.auditLogs.length + 1,
        actor_user_id: params[0],
        actor_email: params[1],
        action: params[2],
        target_type: params[3],
        target_id: params[4],
        metadata_json: typeof params[5] === 'string' ? JSON.parse(params[5]) : params[5],
        ip_hash: params[6],
        created_at: new Date().toISOString(),
      });
      return makeFakeResult([], 1);
    }
    if (/FROM audit_logs ORDER BY id DESC/i.test(sql)) {
      return makeFakeResult(state.auditLogs.slice(0, Number(params[0] ?? 50)));
    }

    return makeFakeResult([]);
  };

  const client = {
    query: handleQuery,
    release: () => {},
  } as unknown as PoolClient;

  const pool = {
    options: { ssl: true },
    query: handleQuery,
    connect: async () => client,
    end: async () => {},
    on: () => {},
  } as unknown as Pool;

  return { pool, state };
}

function requestJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: Record<string, unknown>; setCookies: string[] }> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
          ...(options.headers ?? {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          resolve({
            status: res.statusCode ?? 0,
            body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
            setCookies: res.headers['set-cookie'] ?? [],
          });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runTests() {
  const origCwd = process.cwd();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-pg-test-'));
  const savedEnv = { ...process.env };
  let passed = 0;
  const check = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  };

  try {
    process.chdir(tmpDir);
    delete process.env.PERSISTENCE_BACKEND;
    delete process.env.DATABASE_URL;
    process.env.DASHBOARD_ADMIN_EMAIL = 'admin@example.test';
    process.env.DASHBOARD_ADMIN_PASSWORD = 'SuperStrongTestPassword!123';

    const { getPersistenceBackend } = await import(path.join(origCwd, 'server/db/index.ts'));
    const { checkDbHealth, sanitizeDbError } = await import(path.join(origCwd, 'server/db/client.ts'));
    const { runMigrations, buildMigrationRunReport, buildMigrationRunStepSummary } = await import(
      path.join(origCwd, 'server/db/migrate.ts')
    );
    const { buildMigrationStatusReport, buildGitHubStepSummary, getTargetMigrationPresence } = await import(
      path.join(origCwd, 'scripts/check-db.ts')
    );
    const { PostgresRepository } = await import(path.join(origCwd, 'server/db/postgresRepository.ts'));
    const { importStateJsonToPostgres } = await import(path.join(origCwd, 'scripts/import-state-to-postgres.ts'));
    const { createApp } = await import(path.join(origCwd, 'server.ts'));

    await check('getPersistenceBackend defaults to file, accepts postgres, rejects invalid', () => {
      delete process.env.PERSISTENCE_BACKEND;
      assert.equal(getPersistenceBackend(), 'file');
      process.env.PERSISTENCE_BACKEND = 'postgres';
      assert.equal(getPersistenceBackend(), 'postgres');
      process.env.PERSISTENCE_BACKEND = 'mysql';
      assert.throws(() => getPersistenceBackend(), /Invalid PERSISTENCE_BACKEND/);
      delete process.env.PERSISTENCE_BACKEND;
    });

    await check('sanitizeDbError never leaks DATABASE_URL, credentials, or SQL text', () => {
      const secretUrl = 'postgres://neon_user:UltraSecretPass99@ep-cool-pooler.neon.tech/neondb';
      const rawErr = Object.assign(new Error(`failed connecting to ${secretUrl} SELECT * FROM users`), {
        code: 'ECONNREFUSED',
      });
      const sanitized = sanitizeDbError(rawErr);
      assert.equal(sanitized, 'Database service is temporarily unavailable.');
      assert.ok(!sanitized.includes('UltraSecretPass99'));
      assert.ok(!sanitized.includes('neon.tech'));

      const unknownErr = new Error(`boom ${secretUrl}`);
      const fallback = sanitizeDbError(unknownErr);
      assert.equal(fallback, 'Database operation failed.');
      assert.ok(!fallback.includes('UltraSecretPass99'));
    });

    await check('checkDbHealth fails cleanly without DATABASE_URL and never prints secrets', async () => {
      delete process.env.DATABASE_URL;
      const missing = await checkDbHealth();
      assert.equal(missing.ok, false);
      assert.ok(missing.error);

      let exitCode = 0;
      let stdout = '';
      try {
        stdout = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-db.ts'], {
          cwd: origCwd,
          env: { ...process.env, DATABASE_URL: '' },
          encoding: 'utf-8',
        });
      } catch (err: unknown) {
        const e = err as { status?: number; stdout?: string; stderr?: string };
        exitCode = e.status ?? 1;
        stdout = `${e.stdout ?? ''}${e.stderr ?? ''}`;
      }
      assert.equal(exitCode, 1);
      assert.ok(stdout.includes('"ok":false'));
      assert.ok(!stdout.includes('postgres://'));
    });

    await check('runMigrations runs additive SQL migrations in exact dependency order, skips applied ones, and rolls back on failure', async () => {
      const expectedMigrations = [
        '001_initial',
        '002_production_foundation',
        '003_facebook_publishing',
        '004_automated_production_pipeline',
        '005_character_references_and_images',
        '006_youtube_oauth',
      ];

      // Confirm 005_youtube_oauth.sql no longer exists on disk and 006_youtube_oauth.sql is present.
      const diskFiles = fs
        .readdirSync(path.join(origCwd, 'server/db/migrations'))
        .filter((f) => f.endsWith('.sql'))
        .sort();
      assert.deepEqual(
        diskFiles,
        expectedMigrations.map((v) => `${v}.sql`),
      );

      // Fresh run applies all 6 in exact dependency order.
      const { pool, state } = createFakePgPool();
      const first = await runMigrations(pool);
      assert.deepEqual(first.applied, expectedMigrations);
      assert.ok(state.txEvents.includes('BEGIN'));
      assert.ok(state.txEvents.includes('COMMIT'));

      // Re-run is idempotent.
      const second = await runMigrations(pool);
      assert.deepEqual(second.applied, []);
      assert.deepEqual(second.skipped, expectedMigrations);

      // Simulate live Neon state: 001_initial already applied, 002..006 pending.
      const liveSim = createFakePgPool();
      liveSim.state.appliedMigrations.add('001_initial');
      const incremental = await runMigrations(liveSim.pool);
      assert.deepEqual(incremental.skipped, ['001_initial']);
      assert.deepEqual(incremental.applied, expectedMigrations.slice(1));

      const runReport = buildMigrationRunReport(incremental);
      assert.ok(runReport.includes('Applied in this run (5):'));
      assert.ok(runReport.includes('  - 005_character_references_and_images'));
      assert.ok(runReport.includes('  - 006_youtube_oauth'));
      assert.ok(runReport.includes('Already applied / skipped (1):'));
      assert.ok(runReport.includes('  - 001_initial'));
      const runMd = buildMigrationRunStepSummary(incremental);
      assert.ok(runMd.includes('`006_youtube_oauth`'));

      // Failure during a migration rolls back transaction and halts subsequent migrations.
      const failSim = createFakePgPool();
      failSim.state.appliedMigrations.add('001_initial');
      failSim.state.failOnSql = /CREATE TABLE IF NOT EXISTS facebook_connections/i;
      await assert.rejects(() => runMigrations(failSim.pool));
      failSim.state.failOnSql = null;
      assert.ok(failSim.state.txEvents.includes('ROLLBACK'));
      assert.ok(failSim.state.appliedMigrations.has('002_production_foundation'));
      assert.ok(!failSim.state.appliedMigrations.has('003_facebook_publishing'));
      assert.ok(!failSim.state.appliedMigrations.has('006_youtube_oauth'));

      const health = await checkDbHealth(pool);
      assert.equal(health.ok, true);
      assert.equal(health.schemaMigrationsTableExists, true);
      assert.equal(health.schemaComplete, true);
      assert.equal(health.migration001Recorded, true);
      assert.deepEqual(health.missingTables, []);
      assert.equal(health.existingTables.length, 11);
      assert.equal(health.tableCounts?.platform_settings, 1);
      assert.equal(health.tableCounts?.schema_migrations, expectedMigrations.length);
    });

    await check('db:check migration report is strictly read-only, lists all applied versions, and handles missing schema_migrations', async () => {
      const { pool, state } = createFakePgPool();
      state.appliedMigrations.add('001_initial');
      state.appliedMigrations.add('005_character_references_and_images');
      state.appliedMigrations.add('006_youtube_oauth');
      state.queries.length = 0;

      const healthWithTable = await checkDbHealth(pool);
      assert.equal(healthWithTable.ok, true);
      assert.equal(healthWithTable.schemaMigrationsTableExists, true);
      assert.deepEqual(healthWithTable.appliedMigrations, [
        '001_initial',
        '005_character_references_and_images',
        '006_youtube_oauth',
      ]);
      // Confirm checkDbHealth executes strictly read-only SELECT queries only.
      assert.ok(
        state.queries.every((q) => !/^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\b/i.test(q.sql)),
      );

      const targets = getTargetMigrationPresence(healthWithTable.appliedMigrations);
      assert.deepEqual(targets, {
        '005_character_references_and_images': true,
        '006_youtube_oauth': true,
      });

      const report = buildMigrationStatusReport(healthWithTable);
      assert.ok(report.includes('schema_migrations table: EXISTS'));
      assert.ok(report.includes('  - 001_initial'));
      assert.ok(report.includes('  - 005_character_references_and_images'));
      assert.ok(report.includes('  - 006_youtube_oauth'));
      assert.ok(report.includes('005_character_references_and_images: YES (applied)'));
      assert.ok(report.includes('006_youtube_oauth: YES (applied)'));
      assert.ok(!report.includes('postgres://'));

      const mdSummary = buildGitHubStepSummary(healthWithTable, 'postgres');
      assert.ok(mdSummary.includes('`005_character_references_and_images` | YES'));
      assert.ok(mdSummary.includes('`006_youtube_oauth` | YES'));

      // Verify COUNT(*) failure on another table does not erase schema_migrations results.
      state.failOnSql = /SELECT COUNT\(\*\)::text AS cnt FROM audit_logs/i;
      const healthCountFail = await checkDbHealth(pool);
      state.failOnSql = null;
      assert.equal(healthCountFail.schemaMigrationsTableExists, true);
      assert.deepEqual(healthCountFail.appliedMigrations, [
        '001_initial',
        '005_character_references_and_images',
        '006_youtube_oauth',
      ]);
      assert.equal(healthCountFail.tableCounts, null);

      // Verify clear reporting when schema_migrations table does not exist.
      const missingPoolBundle = createFakePgPool();
      missingPoolBundle.state.existingTables = new Set(['users']);
      const healthMissingTable = await checkDbHealth(missingPoolBundle.pool);
      assert.equal(healthMissingTable.ok, true);
      assert.equal(healthMissingTable.schemaMigrationsTableExists, false);
      assert.deepEqual(healthMissingTable.appliedMigrations, []);
      assert.ok(
        missingPoolBundle.state.queries.every(
          (q) => !/^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\b/i.test(q.sql),
        ),
      );
      const missingReport = buildMigrationStatusReport(healthMissingTable);
      assert.ok(missingReport.includes('schema_migrations table: DOES NOT EXIST'));
      assert.ok(missingReport.includes('005_character_references_and_images: NO'));
      assert.ok(missingReport.includes('006_youtube_oauth: NO'));
    });

    await check('PostgresRepository handles env_admin NULL FKs, parameterized SQL, idempotency, retries, and audit logs', async () => {
      const { pool, state } = createFakePgPool();
      const repo = new PostgresRepository(pool);

      await repo.createSession({
        tokenHash: 'hash_env_admin',
        userId: 'env_admin',
        email: 'admin@example.test',
        role: 'admin',
        csrfToken: 'csrf_123',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const sessRow = state.sessions.get('hash_env_admin');
      assert.equal(sessRow?.user_id, null);
      assert.equal(sessRow?.principal_id, 'env_admin');

      const resolved = await repo.findSessionByTokenHash('hash_env_admin');
      assert.equal(resolved?.userId, 'env_admin');

      const now = new Date().toISOString();
      const jobInput = {
        id: 'job_pg_1',
        ownerId: 'env_admin',
        idempotencyKey: 'idem-key-1',
        title: "Smoke Test'; DROP TABLE jobs;--",
        mode: '2d_cartoon' as const,
        action: 'synfig-ffmpeg-smoke-test' as const,
        engine: 'Synfig',
        status: 'queued' as const,
        retryCount: 0,
        maxRetries: 2,
        resumable: true,
        externalRunId: null,
        externalRunUrl: null,
        workerProvider: 'cloudflare',
        quotaNote: 'free',
        errorMessage: null,
        checkpoints: [{ id: 'worker_check', label: 'Check', status: 'pending' as const, updatedAt: null, detail: null }],
        logs: [{ timestamp: now, level: 'info' as const, message: 'created' }],
        resourceLimits: { maxRuntimeMinutes: 15, maxMemoryMb: 4096, maxRetries: 2, estimatedCostUsd: 0 },
        artifactId: null,
        createdAt: now,
        updatedAt: now,
        startedAt: null,
        completedAt: null,
      };

      const firstCreate = await repo.createJob(jobInput);
      assert.equal(firstCreate.created, true);
      assert.equal(state.jobs.get('job_pg_1')?.owner_user_id, null);
      // Confirm SQL injection payload stayed in parameterized params, never interpolated into SQL text.
      assert.ok(state.queries.every((q) => !q.sql.includes('DROP TABLE')));

      const dupCreate = await repo.createJob({ ...jobInput, id: 'job_pg_2' });
      assert.equal(dupCreate.created, false);
      assert.equal(dupCreate.job.id, 'job_pg_1');

      await repo.updateJob('job_pg_1', (j: { retryCount: number; status: string }) => {
        j.retryCount = 1;
        j.status = 'running';
        return {
          retryRecord: {
            attemptNumber: 1,
            workerProvider: 'cloudflare',
            externalRunId: '999',
            status: 'running',
            errorMessage: null,
            startedAt: now,
            finishedAt: null,
          },
        };
      });
      const retries = await repo.listJobRetries('job_pg_1');
      assert.equal(retries.length, 1);
      assert.equal(retries[0].externalRunId, '999');

      // Transactional completion gating
      state.txEvents.length = 0;
      const done = await repo.completeJobWithVerifiedArtifact({
        jobId: 'job_pg_1',
        artifact: {
          id: 'art_pg_1',
          jobId: 'job_pg_1',
          ownerId: 'env_admin',
          mode: '2d_cartoon',
          filename: 'test-animation.mp4',
          localPath: 'art_pg_1.mp4',
          externalUrl: 'https://github.com/example/run/1',
          sizeBytes: 27988,
          codec: 'h264',
          width: 640,
          height: 360,
          durationSeconds: 3.0,
          verifiedPlayable: true,
          validationNote: 'verified',
          storageLocation: 'local',
          createdAt: now,
        },
        now,
      });
      assert.equal(done.job?.status, 'completed');
      assert.equal(state.artifacts.get('art_pg_1')?.owner_user_id, null);
      assert.deepEqual(state.txEvents, ['BEGIN', 'COMMIT']);

      // Rollback when DB fails inside transaction
      state.txEvents.length = 0;
      state.failOnSql = /UPDATE jobs SET external_run_id/i;
      await assert.rejects(() =>
        repo.recordUnverifiedArtifactOutcome({
          jobId: 'job_pg_1',
          errorMessage: 'bad mp4',
          remoteFailed: false,
          now,
        }),
      );
      state.failOnSql = null;
      assert.deepEqual(state.txEvents, ['BEGIN', 'ROLLBACK']);

      await repo.appendAuditLog({
        actorUserId: 'env_admin',
        actorEmail: 'admin@example.test',
        action: 'job.dispatch',
        targetType: 'job',
        targetId: 'job_pg_1',
        ipHash: 'abcdef1234567890',
      });
      const audits = await repo.listAuditLogs(10);
      assert.equal(audits.length, 1);
      assert.equal(audits[0].action, 'job.dispatch');
    });

    await check('importStateJsonToPostgres supports --dry-run and idempotent re-import', async () => {
      const stateFile = path.join(tmpDir, 'import-fixture.json');
      const now = new Date().toISOString();
      fs.writeFileSync(
        stateFile,
        JSON.stringify({
          users: [
            {
              id: 'usr_1',
              email: 'op@example.test',
              passwordHash: 'scrypt$16384$8$1$salt$hash',
              role: 'operator',
              createdAt: now,
              updatedAt: now,
            },
          ],
          jobs: [
            {
              id: 'job_imp_1',
              ownerId: 'usr_1',
              title: 'Imported job',
              mode: '2d_cartoon',
              action: 'probe-only',
              engine: 'Synfig',
              status: 'completed',
              retryCount: 0,
              maxRetries: 2,
              resumable: true,
              externalRunId: '123',
              externalRunUrl: null,
              workerProvider: 'cloudflare',
              quotaNote: 'free',
              errorMessage: null,
              checkpoints: [{ id: 'worker_check', label: 'Check', status: 'completed', updatedAt: now, detail: null }],
              logs: [{ timestamp: now, level: 'info', message: 'imported log' }],
              resourceLimits: { maxRuntimeMinutes: 15, maxMemoryMb: 4096, maxRetries: 2, estimatedCostUsd: 0 },
              artifactId: 'art_imp_1',
              createdAt: now,
              updatedAt: now,
              startedAt: now,
              completedAt: now,
            },
          ],
          artifacts: [
            {
              id: 'art_imp_1',
              jobId: 'job_imp_1',
              ownerId: 'usr_1',
              mode: '2d_cartoon',
              filename: 'test-animation.mp4',
              localPath: null,
              externalUrl: null,
              sizeBytes: 1234,
              codec: 'h264',
              width: 640,
              height: 360,
              durationSeconds: 3,
              verifiedPlayable: true,
              validationNote: 'ok',
              storageLocation: 'github-actions-artifact',
              createdAt: now,
            },
          ],
          providers: [
            {
              id: 'prv_1',
              providerName: 'Example',
              modelName: 'ModelX',
              freeQuota: 'Not tested',
              maxClipDuration: 'Not tested',
              resolution: 'Not tested',
              watermark: 'Not tested',
              commercialUsePermission: 'Not tested',
              apiAvailability: 'Not tested',
              testStatus: 'not_tested',
              notes: '',
              lastVerifiedAt: null,
              createdAt: now,
              updatedAt: now,
            },
          ],
          settings: { freeFirstOnly: true, artifactRetentionDays: 7 },
          lastTestReport: null,
        }),
      );

      const { pool, state } = createFakePgPool();
      const dry = await importStateJsonToPostgres({ sourcePath: stateFile, dryRun: true, poolOverride: pool });
      assert.equal(dry.dryRun, true);
      assert.equal(dry.jobs.seen, 1);
      assert.equal(state.queries.length, 0);

      const first = await importStateJsonToPostgres({ sourcePath: stateFile, poolOverride: pool });
      assert.equal(first.users.inserted, 1);
      assert.equal(first.jobs.inserted, 1);
      assert.equal(first.logs.inserted, 1);
      assert.equal(first.artifacts.inserted, 1);
      assert.equal(first.providers.inserted, 1);

      const second = await importStateJsonToPostgres({ sourcePath: stateFile, poolOverride: pool });
      assert.equal(second.users.inserted, 0);
      assert.equal(second.jobs.inserted, 0);
      assert.equal(second.logs.inserted, 0);
      assert.equal(second.artifacts.inserted, 0);
      assert.equal(second.providers.inserted, 0);
      assert.equal(state.logs.length, 1);
    });

    await check('Express 4 asyncHandler catches rejected DB errors safely without leaking credentials', async () => {
      const secret = 'postgres://super:SecretDbPassword!@ep-secret.neon.tech/frameforge';
      const failingRepo = {
        backend: 'postgres' as const,
        hasAnyAdminUser: async () => {
          const e = new Error(`boom ${secret}`) as Error & { code?: string };
          e.code = 'ECONNREFUSED';
          throw e;
        },
        findUserByEmail: async () => null,
        findUserById: async () => null,
        listUsers: async () => [],
        createUser: async () => { throw new Error(secret); },
        createSession: async () => { throw new Error(secret); },
        findSessionByTokenHash: async () => {
          const e = new Error(`boom ${secret}`) as Error & { code?: string };
          e.code = 'ECONNREFUSED';
          throw e;
        },
        revokeSessionByTokenHash: async () => {},
        pruneExpiredSessions: async () => {},
        listJobs: async () => { throw new Error(secret); },
        getJobById: async () => { throw new Error(secret); },
        findJobByIdempotencyKey: async () => null,
        createJob: async () => { throw new Error(secret); },
        updateJob: async () => { throw new Error(secret); },
        appendJobLogs: async () => {},
        listJobRetries: async () => [],
        listArtifacts: async () => [],
        getArtifactById: async () => null,
        completeJobWithVerifiedArtifact: async () => { throw new Error(secret); },
        recordUnverifiedArtifactOutcome: async () => { throw new Error(secret); },
        recordRemoteReportCallback: async () => null,
        listProviders: async () => [],
        createProvider: async () => { throw new Error(secret); },
        updateProvider: async () => null,
        deleteProvider: async () => false,
        getSettings: async () => { throw new Error(secret); },
        updateSettings: async () => { throw new Error(secret); },
        getLastTestReport: async () => null,
        appendAuditLog: async () => {},
        listAuditLogs: async () => [],
      };

      const app = createApp({ repoOverride: failingRepo });
      const server = await new Promise<http.Server>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      try {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const jobsRes = await requestJson(base, 'GET', '/api/jobs', {
          headers: { Cookie: 'ff_session=fake_token' },
        });
        assert.equal(jobsRes.status, 503);
        assert.equal(jobsRes.body.error, 'Database service is temporarily unavailable.');
        assert.ok(!JSON.stringify(jobsRes.body).includes('SecretDbPassword'));

        // Public cloudflare status remains sanitized even when persistence is down
        const cfRes = await requestJson(base, 'GET', '/api/cloudflare/status');
        assert.equal(cfRes.status, 200);
        assert.ok(!JSON.stringify(cfRes.body).includes('SecretDbPassword'));
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });

    await check('Idempotency-Key deduplicates POST /api/cloudflare/jobs without duplicate dispatch', async () => {
      let dispatchCount = 0;
      const fakeCloudflare = {
        providerId: 'cloudflare' as const,
        getConfiguration: () => ({
          provider: 'cloudflare' as const,
          configured: true,
          targetLabel: 'test-worker',
          missingEnvVars: [],
          callbackConfigured: true,
          notes: 'test',
        }),
        checkAvailability: async () => ({ available: true, details: 'ok' }),
        runDiagnostics: async () => ({ ok: true, checks: [] }),
        checkCloudflareHealth: async () => ({ ok: true, status: 200, message: 'ok' }),
        dispatchEngineTest: async () => {
          dispatchCount += 1;
          return {
            accepted: true,
            externalRunId: `run_${dispatchCount}`,
            externalRunUrl: null,
            message: 'dispatched',
          };
        },
        fetchJobStatus: async () => ({ found: false, status: 'queued' as const, externalRunId: null, externalRunUrl: null, conclusion: null, artifacts: [], message: 'pending' }),
        fetchJobArtifacts: async () => ({ ok: true, httpStatus: 200, ready: false, githubRunId: null, githubRunUrl: null, status: null, conclusion: null, artifacts: [], message: 'not ready' }),
        downloadJobArtifactViaWorker: async () => ({ ok: false, message: 'none' }),
        cancelJob: async () => ({ ok: true, message: 'cancelled' }),
      };

      const app = createApp({ cloudflareAdapterOverride: fakeCloudflare as never });
      const server = await new Promise<http.Server>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      try {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const login = await requestJson(base, 'POST', '/api/auth/login', {
          body: { email: 'admin@example.test', password: 'SuperStrongTestPassword!123' },
        });
        assert.equal(login.status, 200);
        const cookieHeader = login.setCookies.map((c) => c.split(';')[0]).join('; ');
        const csrf = String(login.body.csrfToken);

        const first = await requestJson(base, 'POST', '/api/cloudflare/jobs', {
          headers: {
            Cookie: cookieHeader,
            'x-csrf-token': csrf,
            'Idempotency-Key': 'smoke-dedup-001',
          },
          body: { action: 'synfig-ffmpeg-smoke-test' },
        });
        assert.equal(first.status, 202);
        assert.equal(dispatchCount, 1);

        const replay = await requestJson(base, 'POST', '/api/cloudflare/jobs', {
          headers: {
            Cookie: cookieHeader,
            'x-csrf-token': csrf,
            'Idempotency-Key': 'smoke-dedup-001',
          },
          body: { action: 'synfig-ffmpeg-smoke-test' },
        });
        assert.equal(replay.status, 200);
        assert.equal(replay.body.deduplicated, true);
        assert.equal((replay.body.job as { id: string }).id, (first.body.job as { id: string }).id);
        assert.equal(dispatchCount, 1);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });

    console.log(`\npostgres-persistence.test.ts: ${passed}/9 checks passed (simulated fake pg.Pool; live Neon NOT TESTED in this container).`);
  } finally {
    process.chdir(origCwd);
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
