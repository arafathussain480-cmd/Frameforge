import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { createApp } from '../server.ts';
import { hashPassword } from '../server/auth.ts';
import {
  extractSafeDbError,
  getDbConfigSummary,
  getLastDbErrorStatus,
  redactDbSecrets,
  sanitizeDbError,
} from '../server/db/client.ts';
import { setRepositoryOverride, type StateRepository } from '../server/db/index.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { ProductionRunStore } from '../server/orchestration/productionStore.ts';
import { OrchestrationQueue } from '../server/orchestration/queue.ts';
import { acquireRecoveryLock, reconcileOrphanedJobs } from '../server/orchestration/recovery.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-db-diag-'));
  const savedEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    PERSISTENCE_BACKEND: process.env.PERSISTENCE_BACKEND,
    DASHBOARD_ADMIN_EMAIL: process.env.DASHBOARD_ADMIN_EMAIL,
    DASHBOARD_ADMIN_PASSWORD: process.env.DASHBOARD_ADMIN_PASSWORD,
    STATE_FILE: process.env.STATE_FILE,
  };
  const fakeSecretUrl = 'postgresql://neondb_owner:TopSecretPass99@ep-sample-pooler.neon.tech/neondb?sslmode=require';

  try {
    await test('redactDbSecrets and extractSafeDbError keep error code + safe message without leaking DATABASE_URL or passwords', () => {
      process.env.DATABASE_URL = fakeSecretUrl;
      const err = Object.assign(
        new Error(`password authentication failed for ${fakeSecretUrl} password=HiddenPassword123 user=secret_admin`),
        { code: '28P01' },
      );
      const safe = extractSafeDbError(err);
      assert.equal(safe.code, '28P01');
      assert.ok(safe.message.includes('password authentication failed'));
      assert.ok(!safe.message.includes('TopSecretPass99'));
      assert.ok(!safe.message.includes('HiddenPassword123'));
      assert.ok(!safe.message.includes('ep-sample-pooler.neon.tech'));
      assert.ok(!safe.message.includes('neondb_owner'));

      const redacted = redactDbSecrets(`boom ${fakeSecretUrl}`);
      assert.ok(!redacted.includes('TopSecretPass99'));
      assert.ok(redacted.includes('[REDACTED_DATABASE_URL]'));

      assert.equal(sanitizeDbError(err), 'Database authentication failed.');
      assert.equal(
        sanitizeDbError(Object.assign(new Error('missing'), { code: '42P01' })),
        'Database schema is not migrated (missing required table).',
      );
      assert.equal(
        sanitizeDbError(Object.assign(new Error('missing db'), { code: '3D000' })),
        'Configured database does not exist.',
      );
      assert.equal(
        sanitizeDbError(Object.assign(new Error('cert'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' })),
        'Database TLS certificate verification failed.',
      );
      assert.equal(
        sanitizeDbError(Object.assign(new Error('down'), { code: 'ECONNREFUSED' })),
        'Database service is temporarily unavailable.',
      );
      assert.equal(sanitizeDbError(new Error('unknown')), 'Database operation failed.');
    });

    await test('getDbConfigSummary validates DATABASE_URL format and SSL without exposing URL or host', () => {
      delete process.env.DATABASE_URL;
      const missing = getDbConfigSummary();
      assert.equal(missing.databaseConfigured, false);
      assert.equal(missing.databaseUrlValid, false);

      process.env.DATABASE_URL = 'https://not-postgres.example.com/db';
      const badProto = getDbConfigSummary();
      assert.equal(badProto.databaseConfigured, true);
      assert.equal(badProto.databaseUrlValid, false);

      process.env.DATABASE_URL = fakeSecretUrl;
      const valid = getDbConfigSummary();
      assert.equal(valid.databaseConfigured, true);
      assert.equal(valid.databaseUrlValid, true);
      assert.equal(valid.databaseSslEnabled, true);
      assert.ok(!JSON.stringify(valid).includes('TopSecretPass99'));
      assert.ok(!JSON.stringify(valid).includes('ep-sample-pooler'));
    });

    await test('acquireRecoveryLock and reconcileOrphanedJobs preserve real DB error code + redacted message', async () => {
      const brokenPool = {
        connect: async () => {
          throw Object.assign(
            new Error(`password authentication failed for ${fakeSecretUrl}`),
            { code: '28P01' },
          );
        },
      } as unknown as Pool;

      await assert.rejects(
        () =>
          acquireRecoveryLock('frameforge:startup_recovery', {
            usePostgres: true,
            poolOverride: brokenPool,
          }),
        (err: unknown) => {
          const e = err as Error & { code?: string };
          return (
            e.code === '28P01' &&
            e.message.includes('code=28P01') &&
            e.message.includes('password authentication failed') &&
            !e.message.includes('TopSecretPass99')
          );
        },
      );

      const logs: string[] = [];
      process.env.STATE_FILE = path.join(tmp, 'state-rec.json');
      const store = new ProductionRunStore();
      const repo = new FileRepository();
      const report = await reconcileOrphanedJobs({
        store,
        queue: new OrchestrationQueue(1),
        repo,
        usePostgresLock: true,
        poolOverride: brokenPool,
        enqueueRun: () => undefined,
        logger: (_level, msg) => logs.push(msg),
      });

      assert.equal(report.dbUnavailable, true);
      assert.ok(logs.some((l) => l.includes('code=28P01') && l.includes('Database authentication failed.')));
      assert.ok(!logs.some((l) => l.includes('TopSecretPass99') || l.includes('neon.tech')));

      const last = getLastDbErrorStatus();
      assert.equal(last.lastDbErrorCode, '28P01');
      assert.ok(last.lastDbErrorAt);
      assert.ok(!String(last.lastDbErrorMessage).includes('TopSecretPass99'));
    });

    await test('Login returns 503 with safe message (not opaque 500) on DB errors for both store users and env_admin', async () => {
      process.env.DASHBOARD_ADMIN_EMAIL = 'admin@example.com';
      process.env.DASHBOARD_ADMIN_PASSWORD = 'EnvAdminStrongPassword!99';
      process.env.DATABASE_URL = fakeSecretUrl;

      let failCode = '28P01';
      process.env.STATE_FILE = path.join(tmp, 'state-fail.json');
      const baseFileRepo = new FileRepository();
      const failingRepo = new Proxy(baseFileRepo, {
        get(target, prop, receiver) {
          if (prop === 'findUserByEmail') {
            return async () => {
              throw Object.assign(
                new Error(`database lookup failed at ${fakeSecretUrl}`),
                { code: failCode },
              );
            };
          }
          if (prop === 'createSession') {
            return async () => {
              throw Object.assign(
                new Error(`relation "sessions" does not exist at ${fakeSecretUrl}`),
                { code: '42P01' },
              );
            };
          }
          if (prop === 'backend') return 'postgres';
          return Reflect.get(target, prop, receiver);
        },
      }) as StateRepository;

      const capturedErrors: string[] = [];
      const origConsoleError = console.error;
      console.error = (...args: unknown[]) => {
        capturedErrors.push(args.map(String).join(' '));
      };

      const app = createApp({ repoOverride: failingRepo });
      const server = app.listen(0);
      const port = (server.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;

      try {
        // 1) Normal user hits findUserByEmail -> 28P01 -> HTTP 503 (not 500!)
        failCode = '28P01';
        const r1 = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'user@example.com', password: 'SomePassword!123' }),
        });
        assert.equal(r1.status, 503);
        const b1 = (await r1.json()) as { error: string };
        assert.equal(b1.error, 'Database authentication failed.');
        assert.ok(!b1.error.includes('TopSecretPass99'));

        // 2) env_admin passes password check, then fails inserting session -> 42P01 -> HTTP 503
        const r2 = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'admin@example.com', password: 'EnvAdminStrongPassword!99' }),
        });
        assert.equal(r2.status, 503);
        const b2 = (await r2.json()) as { error: string };
        assert.equal(b2.error, 'Database schema is not migrated (missing required table).');

        // Confirm safe server logs include error codes without secrets
        assert.ok(capturedErrors.some((l) => l.includes('POST /api/auth/login -> 503') && l.includes('code=28P01')));
        assert.ok(capturedErrors.some((l) => l.includes('POST /api/auth/login -> 503') && l.includes('code=42P01')));
        assert.ok(!capturedErrors.some((l) => l.includes('TopSecretPass99') || l.includes('neon.tech')));
      } finally {
        console.error = origConsoleError;
        server.close();
      }
    });

    await test('GET /api/admin/db-diagnostics enforces admin RBAC and returns secret-free status', async () => {
      const realStatePath = path.resolve(process.cwd(), 'data', 'state.json');
      const hadRealState = fs.existsSync(realStatePath);
      const realStateBackup = hadRealState ? fs.readFileSync(realStatePath) : null;
      delete process.env.DASHBOARD_ADMIN_EMAIL;
      delete process.env.DASHBOARD_ADMIN_PASSWORD;
      process.env.DATABASE_URL = fakeSecretUrl;

      const stamp = Date.now();
      const adminEmail = `diag-admin-${stamp}@example.com`;
      const viewerEmail = `diag-viewer-${stamp}@example.com`;
      const repo = new FileRepository();
      const nowIso = new Date().toISOString();
      await repo.createUser({
        id: `usr_diag_admin_${stamp}`,
        email: adminEmail,
        role: 'admin',
        passwordHash: hashPassword('StrongPass!12345'),
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      await repo.createUser({
        id: `usr_diag_viewer_${stamp}`,
        email: viewerEmail,
        role: 'viewer',
        passwordHash: hashPassword('StrongPass!12345'),
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      setRepositoryOverride(repo);
      const app = createApp({ repoOverride: repo });
      const server = app.listen(0);
      const port = (server.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;

      try {
        const login = async (email: string) => {
          const r = await fetch(`${base}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password: 'StrongPass!12345' }),
          });
          assert.equal(r.status, 200);
          const setCookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
          return setCookies.length > 0
            ? setCookies.map((c) => c.split(';')[0]).join('; ')
            : (r.headers.get('set-cookie') ?? '').split(';')[0];
        };

        const adminCookie = await login(adminEmail);
        const viewerCookie = await login(viewerEmail);

        const unauth = await fetch(`${base}/api/admin/db-diagnostics`);
        assert.equal(unauth.status, 401);

        const forbidden = await fetch(`${base}/api/admin/db-diagnostics`, {
          headers: { Cookie: viewerCookie },
        });
        assert.equal(forbidden.status, 403);

        const okRes = await fetch(`${base}/api/admin/db-diagnostics`, {
          headers: { Cookie: adminCookie },
        });
        assert.equal(okRes.status, 200);
        const raw = await okRes.text();
        assert.ok(!raw.includes('TopSecretPass99'));
        assert.ok(!raw.includes('ep-sample-pooler'));
        assert.ok(!raw.includes('neondb_owner'));

        const body = JSON.parse(raw) as {
          persistenceBackend: string;
          databaseConfigured: boolean;
          databaseUrlValid: boolean;
          databaseSslEnabled: boolean;
          connection: string;
          lastDbErrorCode: string | null;
        };
        assert.equal(body.persistenceBackend, 'file');
        assert.equal(body.databaseConfigured, true);
        assert.equal(body.databaseUrlValid, true);
        assert.equal(body.databaseSslEnabled, true);
        assert.equal(body.connection, 'not_applicable');
        assert.equal(body.lastDbErrorCode, '42P01');
      } finally {
        setRepositoryOverride(null);
        server.close();
        if (hadRealState && realStateBackup) fs.writeFileSync(realStatePath, realStateBackup);
        else if (fs.existsSync(realStatePath)) fs.unlinkSync(realStatePath);
      }
    });

    console.log(`\ndb-diagnostics-login.test.ts: ${passed}/${passed} checks passed.`);
  } finally {
    if (savedEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedEnv.DATABASE_URL;
    if (savedEnv.PERSISTENCE_BACKEND === undefined) delete process.env.PERSISTENCE_BACKEND;
    else process.env.PERSISTENCE_BACKEND = savedEnv.PERSISTENCE_BACKEND;
    if (savedEnv.DASHBOARD_ADMIN_EMAIL === undefined) delete process.env.DASHBOARD_ADMIN_EMAIL;
    else process.env.DASHBOARD_ADMIN_EMAIL = savedEnv.DASHBOARD_ADMIN_EMAIL;
    if (savedEnv.DASHBOARD_ADMIN_PASSWORD === undefined) delete process.env.DASHBOARD_ADMIN_PASSWORD;
    else process.env.DASHBOARD_ADMIN_PASSWORD = savedEnv.DASHBOARD_ADMIN_PASSWORD;
    if (savedEnv.STATE_FILE === undefined) delete process.env.STATE_FILE;
    else process.env.STATE_FILE = savedEnv.STATE_FILE;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
