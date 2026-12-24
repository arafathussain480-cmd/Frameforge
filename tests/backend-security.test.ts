/**
 * FrameForge Phase 2.3 — Backend Security Hardening Tests
 *
 * Spins up the real Express app returned by createApp() on an ephemeral
 * loopback port with an isolated temporary working directory (so workspace
 * data/ is never touched) and a simulated Cloudflare Worker + GitHub API bridge.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { handleWorkerRequest, type CloudflareWorkerEnv } from '../cloudflare/core.js';
import { CloudflareWorkerAdapter } from '../server/worker/cloudflareAdapter.js';

const WORKER_URL = 'https://frameforge-api.arafathussain480.workers.dev';
const SHARED_WORKER_KEY = 'ff_security_test_worker_key_987654321';
const FAKE_GH_TOKEN = 'ghp_security_test_github_token_1234567890';
const CALLBACK_SECRET = 'ff_callback_secret_security_test_12345';

const WORKER_ENV: CloudflareWorkerEnv = {
  GITHUB_TOKEN: FAKE_GH_TOKEN,
  FRAMEFORGE_API_KEY: SHARED_WORKER_KEY,
  GITHUB_REPO_OWNER: 'arafathussain480-cmd',
  GITHUB_REPO_NAME: 'Frameforge',
  GITHUB_WORKFLOW_FILE: 'engine-test-lab.yml',
  GITHUB_BRANCH: 'main',
};

interface TestClient {
  cookies: Map<string, string>;
  csrfToken: string | null;
  lastSetCookies: string[];
  request: (
    method: string,
    urlPath: string,
    options?: {
      body?: unknown;
      headers?: Record<string, string>;
      omitCsrf?: boolean;
      csrfOverride?: string;
      rawCookie?: string;
    },
  ) => Promise<{ status: number; headers: Headers; json: Record<string, unknown>; text: string }>;
}

function createClient(baseUrl: string): TestClient {
  const client: TestClient = {
    cookies: new Map(),
    csrfToken: null,
    lastSetCookies: [],
    async request(method, urlPath, options = {}) {
      const headers: Record<string, string> = { ...(options.headers ?? {}) };
      if (options.body !== undefined && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
      if (options.rawCookie !== undefined) {
        headers.Cookie = options.rawCookie;
      } else if (client.cookies.size > 0) {
        headers.Cookie = Array.from(client.cookies.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; ');
      }
      const upper = method.toUpperCase();
      if (!['GET', 'HEAD', 'OPTIONS'].includes(upper) && !options.omitCsrf) {
        const token = options.csrfOverride ?? client.csrfToken;
        if (token) headers['X-CSRF-Token'] = token;
      }

      const res = await fetch(`${baseUrl}${urlPath}`, {
        method: upper,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });

      const setCookies =
        typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      client.lastSetCookies = setCookies;
      for (const sc of setCookies) {
        const pair = sc.split(';')[0];
        const eq = pair.indexOf('=');
        if (eq > 0) {
          const name = pair.slice(0, eq).trim();
          const val = pair.slice(eq + 1).trim();
          if (val === '' || /max-age=0/i.test(sc)) client.cookies.delete(name);
          else client.cookies.set(name, val);
        }
      }

      const text = await res.text();
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = {};
      }
      if (typeof json.csrfToken === 'string') {
        client.csrfToken = json.csrfToken;
      }
      return { status: res.status, headers: res.headers, json, text };
    },
  };
  return client;
}

function setEnv(vars: Record<string, string | undefined>): () => void {
  const snapshot: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    snapshot[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(snapshot)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

async function main() {
  const origCwd = process.cwd();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-sec-test-'));
  let server: http.Server | null = null;
  let capturedWorkerAuthHeader: string | null = null;

  const restoreEnv = setEnv({
    NODE_ENV: 'test',
    WORKER_PROVIDER: 'cloudflare',
    CLOUDFLARE_WORKER_URL: WORKER_URL,
    CLOUDFLARE_WORKER_API_KEY: SHARED_WORKER_KEY,
    WORKER_CALLBACK_SECRET: CALLBACK_SECRET,
    DASHBOARD_ADMIN_EMAIL: undefined,
    DASHBOARD_ADMIN_PASSWORD: undefined,
    DASHBOARD_ADMIN_PASSWORD_HASH: undefined,
    ALLOWED_ORIGINS: undefined,
  });

  try {
    process.chdir(tmpDir);
    // Dynamically import AFTER chdir so server/store.ts resolves DATA_DIR inside tmpDir.
    const { createApp } = await import('../server.js');
    const { ARTIFACTS_DIR, loadState, updateState } = await import('../server/store.js');
    const { hashPassword } = await import('../server/auth.js');

    const mockGitHubFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (init?.method === 'POST' && url.endsWith('/dispatches')) {
        return new Response(null, { status: 204 });
      }
      if (url.includes('/runs?')) {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 778899,
                name: 'Frameforge Test',
                display_title: 'Frameforge Test',
                event: 'workflow_dispatch',
                path: '.github/workflows/engine-test-lab.yml',
                head_branch: 'main',
                status: 'in_progress',
                conclusion: null,
                html_url: 'https://github.com/arafathussain480-cmd/Frameforge/actions/runs/778899',
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 500 });
    };

    const cfAdapter = new CloudflareWorkerAdapter(async (input, init) => {
      const req = new Request(input, init);
      capturedWorkerAuthHeader = req.headers.get('Authorization');
      return handleWorkerRequest(req, WORKER_ENV, mockGitHubFetch);
    });

    const app = createApp({
      cloudflareAdapterOverride: cfAdapter,
      loginMaxAttempts: 3,
      loginWindowMs: 60_000,
    });

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    let passed = 0;
    let failed = 0;
    async function runTest(name: string, fn: () => Promise<void>) {
      try {
        await fn();
        console.log(`PASS  ${name}`);
        passed += 1;
      } catch (err) {
        failed += 1;
        console.error(`FAIL  ${name}`);
        console.error(err);
      }
    }

    const anon = createClient(baseUrl);
    const admin = createClient(baseUrl);
    const operatorA = createClient(baseUrl);
    const operatorB = createClient(baseUrl);
    const viewer = createClient(baseUrl);

    let adminJobId = '';
    let operatorAJobId = '';
    let operatorAArtifactId = '';
    let legacyArtifactId = '';

    await runTest('1. Public /api/health and sanitized /api/cloudflare/status reveal no secrets or target URLs', async () => {
      const health = await anon.request('GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.json.ok, true);
      assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(health.headers.get('cache-control'), 'no-store');

      const cfStatus = await anon.request('GET', '/api/cloudflare/status');
      assert.equal(cfStatus.status, 200);
      assert.equal(cfStatus.json.configured, true);
      assert.equal(cfStatus.json.status, 'configured');
      assert.ok(!cfStatus.text.includes('workers.dev'), 'Public status must not expose Worker URL');
      assert.ok(!cfStatus.text.includes(SHARED_WORKER_KEY));
      assert.ok(!cfStatus.text.includes(FAKE_GH_TOKEN));
      assert.ok(!('missingEnvVars' in cfStatus.json));
    });

    await runTest('2. Unauthenticated access returns HTTP 401 on all sensitive endpoints', async () => {
      const checks: Array<[string, string]> = [
        ['GET', '/api/system/status'],
        ['GET', '/api/jobs'],
        ['GET', '/api/jobs/job_fake'],
        ['POST', '/api/jobs'],
        ['POST', '/api/cloudflare/health'],
        ['POST', '/api/cloudflare/jobs'],
        ['POST', '/api/cloudflare/jobs/job_fake/poll'],
        ['GET', '/api/cloudflare/jobs/job_fake/artifacts'],
        ['POST', '/api/cloudflare/jobs/job_fake/artifacts'],
        ['POST', '/api/worker/check'],
        ['POST', '/api/worker/diagnostics'],
        ['POST', '/api/worker/test-lab/run'],
        ['GET', '/api/worker/setup-bundle'],
        ['POST', '/api/jobs/job_fake/refresh'],
        ['POST', '/api/jobs/job_fake/logs'],
        ['POST', '/api/jobs/job_fake/sync-artifacts'],
        ['POST', '/api/jobs/job_fake/pause'],
        ['POST', '/api/jobs/job_fake/resume'],
        ['POST', '/api/jobs/job_fake/retry'],
        ['POST', '/api/jobs/job_fake/cancel'],
        ['GET', '/api/artifacts'],
        ['GET', '/api/artifacts/art_fake/video'],
        ['GET', '/api/providers'],
        ['POST', '/api/providers'],
        ['GET', '/api/settings'],
        ['PATCH', '/api/settings'],
        ['GET', '/api/auth/users'],
        ['POST', '/api/auth/users'],
      ];
      for (const [method, urlPath] of checks) {
        const res = await anon.request(method, urlPath);
        assert.equal(res.status, 401, `Expected 401 for unauthenticated ${method} ${urlPath}, got ${res.status}`);
      }
    });

    await runTest('3. First-run admin setup hashes password, sets HttpOnly/SameSite/Partitioned HTTPS cookies, and locks itself', async () => {
      const initSession = await anon.request('GET', '/api/auth/session');
      assert.equal(initSession.json.authenticated, false);
      assert.equal(initSession.json.setupRequired, true);

      const setupRes = await admin.request('POST', '/api/auth/setup', {
        headers: { 'X-Forwarded-Proto': 'https' },
        body: { email: 'owner@frameforge.test', password: 'StrongAdminPassword!123' },
      });
      assert.equal(setupRes.status, 201);
      assert.equal(setupRes.json.authenticated, true);
      assert.ok(admin.csrfToken);

      const sessionCookie = admin.lastSetCookies.find((c) => c.startsWith('ff_session='));
      assert.ok(sessionCookie, 'Expected ff_session cookie');
      assert.match(sessionCookie, /HttpOnly/i);
      assert.match(sessionCookie, /Secure/i);
      assert.match(sessionCookie, /SameSite=None/i);
      assert.match(sessionCookie, /Partitioned/i);

      // Raw password and raw session token must never be written to state.json.
      const stateText = fs.readFileSync(path.join(tmpDir, 'data', 'state.json'), 'utf-8');
      assert.ok(!stateText.includes('StrongAdminPassword!123'));
      assert.ok(!stateText.includes(admin.cookies.get('ff_session')!));
      assert.ok(stateText.includes('scrypt$'));

      // Setup route is permanently locked once claimed.
      const replay = await anon.request('POST', '/api/auth/setup', {
        body: { email: 'hacker@evil.test', password: 'AnotherPassword!123' },
      });
      assert.equal(replay.status, 409);
    });

    await runTest('4. Invalid login returns 401 and rate limiter returns 429 with Retry-After', async () => {
      const r1 = await anon.request('POST', '/api/auth/login', {
        body: { email: 'owner@frameforge.test', password: 'WrongPassword1' },
      });
      assert.equal(r1.status, 401);
      const r2 = await anon.request('POST', '/api/auth/login', {
        body: { email: 'owner@frameforge.test', password: 'WrongPassword2' },
      });
      assert.equal(r2.status, 401);
      const r3 = await anon.request('POST', '/api/auth/login', {
        body: { email: 'owner@frameforge.test', password: 'WrongPassword3' },
      });
      assert.equal(r3.status, 401);
      const r4 = await anon.request('POST', '/api/auth/login', {
        body: { email: 'owner@frameforge.test', password: 'WrongPassword4' },
      });
      assert.equal(r4.status, 429);
      assert.ok(r4.headers.get('retry-after'));
    });

    await runTest('5. CSRF protection blocks missing token, wrong token, and cross-origin mutations (403)', async () => {
      const noCsrf = await admin.request('POST', '/api/providers', {
        omitCsrf: true,
        body: { providerName: 'Test', modelName: 'Model' },
      });
      assert.equal(noCsrf.status, 403);

      const badCsrf = await admin.request('POST', '/api/providers', {
        csrfOverride: 'wrong-csrf-token',
        body: { providerName: 'Test', modelName: 'Model' },
      });
      assert.equal(badCsrf.status, 403);

      const crossOrigin = await admin.request('POST', '/api/providers', {
        headers: { Origin: 'https://evil-attacker.example.com' },
        body: { providerName: 'Test', modelName: 'Model' },
      });
      assert.equal(crossOrigin.status, 403);

      const crossOriginLogin = await anon.request('POST', '/api/auth/login', {
        headers: { Origin: 'https://evil-attacker.example.com' },
        body: { email: 'owner@frameforge.test', password: 'StrongAdminPassword!123' },
      });
      assert.equal(crossOriginLogin.status, 403);
    });

    await runTest('6. Authorized admin accesses full Cloudflare status and creates operator/viewer accounts', async () => {
      const cfFull = await admin.request('GET', '/api/cloudflare/status');
      assert.equal(cfFull.status, 200);
      assert.equal((cfFull.json.worker as Record<string, unknown>).targetLabel, WORKER_URL);
      assert.ok(!cfFull.text.includes(SHARED_WORKER_KEY));
      assert.ok(!cfFull.text.includes(FAKE_GH_TOKEN));

      // Create operator A, operator B, and viewer
      const cA = await admin.request('POST', '/api/auth/users', {
        body: { email: 'op-a@frameforge.test', password: 'OperatorAPassword!1', role: 'operator' },
      });
      assert.equal(cA.status, 201);
      const cB = await admin.request('POST', '/api/auth/users', {
        body: { email: 'op-b@frameforge.test', password: 'OperatorBPassword!1', role: 'operator' },
      });
      assert.equal(cB.status, 201);
      const cV = await admin.request('POST', '/api/auth/users', {
        body: { email: 'viewer@frameforge.test', password: 'ViewerPassword!123', role: 'viewer' },
      });
      assert.equal(cV.status, 201);

      // Log them in via fresh client IPs using X-Forwarded-For (trust proxy enabled)
      const lA = await operatorA.request('POST', '/api/auth/login', {
        headers: { 'X-Forwarded-For': '203.0.113.10' },
        body: { email: 'op-a@frameforge.test', password: 'OperatorAPassword!1' },
      });
      assert.equal(lA.status, 200);
      const lB = await operatorB.request('POST', '/api/auth/login', {
        headers: { 'X-Forwarded-For': '203.0.113.11' },
        body: { email: 'op-b@frameforge.test', password: 'OperatorBPassword!1' },
      });
      assert.equal(lB.status, 200);
      const lV = await viewer.request('POST', '/api/auth/login', {
        headers: { 'X-Forwarded-For': '203.0.113.12' },
        body: { email: 'viewer@frameforge.test', password: 'ViewerPassword!123' },
      });
      assert.equal(lV.status, 200);
    });

    await runTest('7. Role authorization blocks unauthorized job dispatch and admin routes (403)', async () => {
      assert.equal((await viewer.request('POST', '/api/cloudflare/jobs', { body: { action: 'probe-only' } })).status, 403);
      assert.equal((await viewer.request('POST', '/api/jobs', { body: { title: 'Nope', mode: '2d_cartoon', action: 'probe-only' } })).status, 403);
      assert.equal((await viewer.request('PATCH', '/api/settings', { body: { artifactRetentionDays: 3 } })).status, 403);
      assert.equal((await operatorA.request('PATCH', '/api/settings', { body: { artifactRetentionDays: 3 } })).status, 403);
      assert.equal((await operatorA.request('GET', '/api/worker/setup-bundle')).status, 403);
      assert.equal((await operatorA.request('GET', '/api/auth/users')).status, 403);
    });

    await runTest('8. Authenticated Cloudflare dispatch uses server-side Bearer auth and leaks zero secrets', async () => {
      const dispatch = await operatorA.request('POST', '/api/cloudflare/jobs', {
        body: { action: 'synfig-ffmpeg-smoke-test' },
      });
      assert.equal(dispatch.status, 202);
      assert.equal(dispatch.json.dispatched, true);
      assert.equal(capturedWorkerAuthHeader, `Bearer ${SHARED_WORKER_KEY}`);
      operatorAJobId = (dispatch.json.job as Record<string, unknown>).id as string;
      assert.ok(operatorAJobId);
      assert.ok(!dispatch.text.includes(SHARED_WORKER_KEY));
      assert.ok(!dispatch.text.includes(FAKE_GH_TOKEN));

      // Admin can also dispatch & access everything.
      const adminDispatch = await admin.request('POST', '/api/cloudflare/jobs', {
        body: { action: 'probe-only' },
      });
      assert.equal(adminDispatch.status, 202);
      adminJobId = (adminDispatch.json.job as Record<string, unknown>).id as string;
    });

    await runTest('9. Job and artifact ownership isolation blocks cross-user access (403)', async () => {
      // Create real local dummy mp4 files for operatorA artifact and legacy unowned artifact.
      fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
      operatorAArtifactId = 'art_op_a_private';
      legacyArtifactId = 'art_legacy_unowned';
      fs.writeFileSync(path.join(ARTIFACTS_DIR, `${operatorAArtifactId}.mp4`), Buffer.alloc(2048, 0x41));
      fs.writeFileSync(path.join(ARTIFACTS_DIR, `${legacyArtifactId}.mp4`), Buffer.alloc(2048, 0x42));

      updateState((s) => {
        const opAJob = s.jobs.find((j) => j.id === operatorAJobId)!;
        s.artifacts.push(
          {
            id: operatorAArtifactId,
            jobId: operatorAJobId,
            ownerId: opAJob.ownerId,
            mode: '2d_cartoon',
            filename: 'op-a.mp4',
            localPath: `${operatorAArtifactId}.mp4`,
            externalUrl: null,
            sizeBytes: 2048,
            codec: 'h264',
            width: 640,
            height: 360,
            durationSeconds: 3,
            verifiedPlayable: true,
            validationNote: 'test',
            storageLocation: 'local',
            createdAt: new Date().toISOString(),
          },
          {
            id: legacyArtifactId,
            jobId: 'job_legacy_unowned',
            ownerId: null,
            mode: '2d_cartoon',
            filename: 'legacy.mp4',
            localPath: `${legacyArtifactId}.mp4`,
            externalUrl: null,
            sizeBytes: 2048,
            codec: 'h264',
            width: 640,
            height: 360,
            durationSeconds: 3,
            verifiedPlayable: true,
            validationNote: 'test',
            storageLocation: 'local',
            createdAt: new Date().toISOString(),
          },
        );
      });

      // Operator B cannot see or touch Operator A's job or artifact.
      assert.equal((await operatorB.request('GET', `/api/jobs/${operatorAJobId}`)).status, 403);
      assert.equal((await operatorB.request('POST', `/api/jobs/${operatorAJobId}/pause`)).status, 403);
      assert.equal((await operatorB.request('POST', `/api/cloudflare/jobs/${operatorAJobId}/poll`)).status, 403);
      assert.equal((await operatorB.request('GET', `/api/cloudflare/jobs/${operatorAJobId}/artifacts`)).status, 403);
      assert.equal((await operatorB.request('GET', `/api/artifacts/${operatorAArtifactId}/video`)).status, 403);
      assert.equal((await operatorB.request('GET', `/api/artifacts/${legacyArtifactId}/video`)).status, 403);

      const listB = await operatorB.request('GET', '/api/jobs');
      assert.equal((listB.json.jobs as unknown[]).length, 0);
      const artListB = await operatorB.request('GET', '/api/artifacts');
      assert.equal((artListB.json.artifacts as unknown[]).length, 0);

      // Operator A CAN access their own job and video artifact.
      assert.equal((await operatorA.request('GET', `/api/jobs/${operatorAJobId}`)).status, 200);
      assert.equal((await operatorA.request('GET', `/api/artifacts/${operatorAArtifactId}/video`)).status, 200);
      // Operator A CANNOT access legacy unowned artifact or admin's job.
      assert.equal((await operatorA.request('GET', `/api/jobs/${adminJobId}`)).status, 403);
      assert.equal((await operatorA.request('GET', `/api/artifacts/${legacyArtifactId}/video`)).status, 403);

      // Admin CAN access both.
      assert.equal((await admin.request('GET', `/api/artifacts/${operatorAArtifactId}/video`)).status, 200);
      assert.equal((await admin.request('GET', `/api/artifacts/${legacyArtifactId}/video`)).status, 200);
    });

    await runTest('10. Session expiration returns HTTP 401 and logout immediately revokes session', async () => {
      // Force Operator B's session to appear expired in store.
      updateState((s) => {
        for (const sess of s.sessions ?? []) {
          if (sess.email === 'op-b@frameforge.test') {
            sess.expiresAt = new Date(Date.now() - 5_000).toISOString();
          }
        }
      });
      assert.equal((await operatorB.request('GET', '/api/jobs')).status, 401);

      // Logout revokes Operator A's cookie immediately.
      const savedCookie = Array.from(operatorA.cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      const logoutRes = await operatorA.request('POST', '/api/auth/logout');
      assert.equal(logoutRes.status, 200);
      assert.equal(
        (await anon.request('GET', '/api/jobs', { rawCookie: savedCookie })).status,
        401,
      );
    });

    await runTest('11. Configured DASHBOARD_ADMIN_PASSWORD_HASH overrides claimed admin and authenticates', async () => {
      const envHash = hashPassword('EnvOverrideSecret!99');
      const restoreAdminEnv = setEnv({
        DASHBOARD_ADMIN_EMAIL: 'root@frameforge.test',
        DASHBOARD_ADMIN_PASSWORD_HASH: envHash,
      });
      try {
        const envClient = createClient(baseUrl);
        const sess = await envClient.request('GET', '/api/auth/session');
        assert.equal(sess.json.envAdminConfigured, true);
        assert.equal(sess.json.setupRequired, false);

        const bad = await envClient.request('POST', '/api/auth/login', {
          headers: { 'X-Forwarded-For': '203.0.113.50' },
          body: { email: 'root@frameforge.test', password: 'WrongPassword' },
        });
        assert.equal(bad.status, 401);

        const ok = await envClient.request('POST', '/api/auth/login', {
          headers: { 'X-Forwarded-For': '203.0.113.50' },
          body: { email: 'root@frameforge.test', password: 'EnvOverrideSecret!99' },
        });
        assert.equal(ok.status, 200);
        assert.equal((ok.json.user as Record<string, unknown>).role, 'admin');
        assert.equal((await envClient.request('GET', '/api/worker/setup-bundle')).status, 200);
      } finally {
        restoreAdminEnv();
      }
    });

    await runTest('12. Worker callback route keeps strict Bearer secret authentication', async () => {
      assert.equal(
        (await anon.request('POST', '/api/worker/callback', { body: { jobId: adminJobId } })).status,
        401,
      );
      assert.equal(
        (
          await anon.request('POST', '/api/worker/callback', {
            headers: { Authorization: 'Bearer wrong-callback-secret' },
            body: { jobId: adminJobId },
          })
        ).status,
        401,
      );
      const validCb = await anon.request('POST', '/api/worker/callback', {
        headers: { Authorization: `Bearer ${CALLBACK_SECRET}` },
        body: { jobId: adminJobId, logTail: 'Callback accepted.' },
      });
      assert.equal(validCb.status, 200);
      assert.equal(validCb.json.ok, true);
    });

    await runTest('13. Cloudflare status/health/dispatch return safe 4-boolean diagnostics without exposing keys', async () => {
      const authStatus = await admin.request('GET', '/api/cloudflare/status');
      assert.equal(authStatus.status, 200);
      assert.deepEqual(authStatus.json.diagnostics, {
        configured: true,
        lengthValid: true,
        workerUrlValid: true,
        providerSelected: true,
      });
      assert.ok(!authStatus.text.includes(SHARED_WORKER_KEY));

      const healthRes = await admin.request('POST', '/api/cloudflare/health');
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.json.status, 'connected');
      assert.deepEqual(healthRes.json.diagnostics, {
        configured: true,
        lengthValid: true,
        workerUrlValid: true,
        providerSelected: true,
      });
      assert.ok(!healthRes.text.includes(SHARED_WORKER_KEY));

      const restoreShortKey = setEnv({ CLOUDFLARE_WORKER_API_KEY: 'too_short_key' });
      try {
        const shortStatus = await anon.request('GET', '/api/cloudflare/status');
        assert.equal(shortStatus.status, 200);
        assert.deepEqual(shortStatus.json.diagnostics, {
          configured: false,
          lengthValid: false,
          workerUrlValid: true,
          providerSelected: true,
        });
        assert.ok(!shortStatus.text.includes('too_short_key'));

        const shortJob = await admin.request('POST', '/api/cloudflare/jobs', {
          body: { action: 'probe-only' },
        });
        assert.equal(shortJob.status, 409);
        assert.match(String(shortJob.json.message), /at least 16 characters/i);
        assert.deepEqual(shortJob.json.diagnostics, {
          configured: false,
          lengthValid: false,
          workerUrlValid: true,
          providerSelected: true,
        });
        assert.ok(!shortJob.text.includes('too_short_key'));
      } finally {
        restoreShortKey();
      }
    });

    // Sanity check: confirm state still contains no plaintext secrets.
    const finalState = JSON.stringify(loadState());
    assert.ok(!finalState.includes(SHARED_WORKER_KEY));
    assert.ok(!finalState.includes(FAKE_GH_TOKEN));
    assert.ok(!finalState.includes(CALLBACK_SECRET));

    console.log(`\nSummary: ${passed} passed, ${failed} failed (real Express app, simulated Cloudflare & GitHub APIs).`);
    if (failed > 0) process.exit(1);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    restoreEnv();
    process.chdir(origCwd);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore temp dir cleanup errors.
    }
  }
}

void main();
