/**
 * FrameForge Phase 3.3B — Render-Side Cloudinary Smoke Test Verification
 *
 * Exercises POST /api/storage/cloudinary/smoke-test through the real Express
 * app with isolated temporary persistence and mocked Cloudinary HTTP endpoints:
 *  - Unauthenticated requests rejected (401)
 *  - Non-admin roles (operator / viewer) rejected (403)
 *  - CSRF & same-origin protections enforced (403)
 *  - Server-side env vars only (req.body credentials ignored; missing vars -> 409; zero secret leaks)
 *  - Full happy path: upload -> download -> SHA-256 verification -> cleanup (200)
 *  - Upload failure (502, secrets redacted from upstream message)
 *  - Checksum mismatch (502, mandatory cleanup still runs)
 *  - Cleanup failure (502)
 *  - Narrowly scoped deleteSmokeTestAsset() refuses non-smoke-test paths
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  CloudinaryStorageAdapter,
  SMOKE_TEST_FOLDER_PREFIX,
  type CloudinarySmokeTestResult,
} from '../server/storage/cloudinaryAdapter.js';

interface TestClient {
  cookies: Map<string, string>;
  csrfToken: string | null;
  request: (
    method: string,
    urlPath: string,
    options?: {
      body?: unknown;
      headers?: Record<string, string>;
      omitCsrf?: boolean;
      csrfOverride?: string;
    },
  ) => Promise<{ status: number; headers: Headers; json: Record<string, unknown>; text: string }>;
}

function createClient(baseUrl: string): TestClient {
  const client: TestClient = {
    cookies: new Map(),
    csrfToken: null,
    async request(method, urlPath, options = {}) {
      const headers: Record<string, string> = { ...(options.headers ?? {}) };
      if (options.body !== undefined && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
      if (client.cookies.size > 0) {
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

const CLOUD_NAME = 'ff-smoke-cloud';
const API_KEY = 'ff_smoke_key_99887766';
const API_SECRET = 'ff_smoke_secret_DO_NOT_LEAK_XYZ123';

async function main() {
  const origCwd = process.cwd();
  const savedEnv = { ...process.env };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-smoke-test-'));
  let server: http.Server | null = null;

  let scenario:
    | 'happy'
    | 'upload_fail'
    | 'checksum_mismatch'
    | 'cleanup_fail' = 'happy';

  let lastUploadedBytes = Buffer.alloc(0);
  let lastUploadedPublicId = '';
  let destroyCalls: Array<{ publicId: string; invalidate: string; url: string }> = [];
  let fetchCallCount = 0;

  const mockCloudinaryFetch: typeof fetch = async (input, init) => {
    fetchCallCount += 1;
    const url = typeof input === 'string' ? input : input.toString();

    if (url.includes(`/v1_1/${CLOUD_NAME}/raw/upload`)) {
      if (scenario === 'upload_fail') {
        return new Response(
          JSON.stringify({
            error: { message: `Invalid signature for ${API_KEY} with secret ${API_SECRET}` },
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        );
      }

      const form = init?.body as FormData;
      const publicId = String(form.get('public_id') ?? '');
      const fileEntry = form.get('file');
      assert.ok(fileEntry instanceof Blob, 'Expected Blob file entry in upload FormData');
      lastUploadedBytes = Buffer.from(await fileEntry.arrayBuffer());
      lastUploadedPublicId = publicId;

      return new Response(
        JSON.stringify({
          asset_id: 'asset_smoke_001',
          public_id: publicId,
          // Deliberately include query/token params to verify stripping in response
          secure_url: `https://res.cloudinary.com/${CLOUD_NAME}/raw/upload/v1730000000/${publicId}?_a=SECRET_QUERY_TOKEN`,
          etag: 'etag_smoke_001',
          bytes: lastUploadedBytes.length,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.startsWith(`https://res.cloudinary.com/${CLOUD_NAME}/raw/upload/`)) {
      if (scenario === 'checksum_mismatch') {
        return new Response(Buffer.from('corrupted-tampered-bytes', 'utf-8'), { status: 200 });
      }
      return new Response(lastUploadedBytes, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    }

    if (url.includes(`/v1_1/${CLOUD_NAME}/raw/destroy`)) {
      const form = init?.body as FormData;
      destroyCalls.push({
        publicId: String(form.get('public_id') ?? ''),
        invalidate: String(form.get('invalidate') ?? ''),
        url,
      });
      if (scenario === 'cleanup_fail') {
        return new Response(
          JSON.stringify({ result: 'not found', error: { message: `Destroy blocked using ${API_SECRET}` } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ result: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(`Unexpected URL: ${url}`, { status: 500 });
  };

  try {
    process.env.NODE_ENV = 'test';
    delete process.env.DASHBOARD_ADMIN_EMAIL;
    delete process.env.DASHBOARD_ADMIN_PASSWORD;
    delete process.env.DASHBOARD_ADMIN_PASSWORD_HASH;
    delete process.env.ALLOWED_ORIGINS;
    delete process.env.MEDIA_STORAGE_PROVIDER;
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;

    process.chdir(tmpDir);
    const { createApp } = await import('../server.js');
    const adapter = new CloudinaryStorageAdapter(mockCloudinaryFetch);
    const app = createApp({ cloudinaryAdapterOverride: adapter });

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const anon = createClient(baseUrl);
    const admin = createClient(baseUrl);
    const operator = createClient(baseUrl);
    const viewer = createClient(baseUrl);

    // Bootstrap admin, operator, viewer accounts
    const setupRes = await admin.request('POST', '/api/auth/setup', {
      body: { email: 'admin@frameforge.test', password: 'StrongAdminPassword!123' },
    });
    assert.equal(setupRes.status, 201);

    const opCreate = await admin.request('POST', '/api/auth/users', {
      body: { email: 'op@frameforge.test', password: 'OperatorPassword!123', role: 'operator' },
    });
    assert.equal(opCreate.status, 201);
    const opLogin = await operator.request('POST', '/api/auth/login', {
      body: { email: 'op@frameforge.test', password: 'OperatorPassword!123' },
    });
    assert.equal(opLogin.status, 200);

    const vwCreate = await admin.request('POST', '/api/auth/users', {
      body: { email: 'viewer@frameforge.test', password: 'ViewerPassword!123', role: 'viewer' },
    });
    assert.equal(vwCreate.status, 201);
    const vwLogin = await viewer.request('POST', '/api/auth/login', {
      body: { email: 'viewer@frameforge.test', password: 'ViewerPassword!123' },
    });
    assert.equal(vwLogin.status, 200);

    let passed = 0;
    let failed = 0;
    async function runTest(name: string, fn: () => Promise<void> | void) {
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

    await runTest('1. Unauthenticated POST /api/storage/cloudinary/smoke-test returns 401', async () => {
      const res = await anon.request('POST', '/api/storage/cloudinary/smoke-test');
      assert.equal(res.status, 401);
    });

    await runTest('2. Non-admin roles (operator & viewer) are rejected with 403', async () => {
      const opRes = await operator.request('POST', '/api/storage/cloudinary/smoke-test');
      assert.equal(opRes.status, 403);
      const vwRes = await viewer.request('POST', '/api/storage/cloudinary/smoke-test');
      assert.equal(vwRes.status, 403);
    });

    await runTest('3. Admin without CSRF token or with cross-origin Origin header is rejected with 403', async () => {
      const noCsrf = await admin.request('POST', '/api/storage/cloudinary/smoke-test', {
        omitCsrf: true,
      });
      assert.equal(noCsrf.status, 403);

      const badCsrf = await admin.request('POST', '/api/storage/cloudinary/smoke-test', {
        csrfOverride: 'invalid-csrf-token',
      });
      assert.equal(badCsrf.status, 403);

      const crossOrigin = await admin.request('POST', '/api/storage/cloudinary/smoke-test', {
        headers: { Origin: 'https://attacker.example.com' },
      });
      assert.equal(crossOrigin.status, 403);
    });

    await runTest('4. Missing env vars returns 409, ignores request body credentials, and never exposes values', async () => {
      process.env.MEDIA_STORAGE_PROVIDER = 'local';
      process.env.CLOUDINARY_CLOUD_NAME = CLOUD_NAME;
      delete process.env.CLOUDINARY_API_KEY;
      delete process.env.CLOUDINARY_API_SECRET;

      const beforeCount = fetchCallCount;
      const res = await admin.request('POST', '/api/storage/cloudinary/smoke-test', {
        body: {
          MEDIA_STORAGE_PROVIDER: 'cloudinary',
          cloudName: 'spoofed-cloud',
          apiKey: 'spoofed-key',
          apiSecret: 'spoofed-secret',
        },
      });
      assert.equal(res.status, 409);
      assert.equal(fetchCallCount, beforeCount, 'Must not hit Cloudinary when server env vars are incomplete');
      const report = res.json as unknown as CloudinarySmokeTestResult;
      assert.equal(report.ok, false);
      assert.equal(report.configuration.mediaStorageProviderPresent, true);
      assert.equal(report.configuration.mediaStorageProviderIsCloudinary, false);
      assert.equal(report.configuration.cloudinaryCloudNamePresent, true);
      assert.equal(report.configuration.cloudinaryApiKeyPresent, false);
      assert.equal(report.configuration.cloudinaryApiSecretPresent, false);
      assert.equal(report.configuration.allEnvVarsConfigured, false);
      assert.equal(report.upload.attempted, false);
      assert.ok(!res.text.includes(CLOUD_NAME));
      assert.ok(!res.text.includes('spoofed-'));
    });

    await runTest('5. Happy path uploads to frameforge/smoke-test/, verifies SHA-256, cleans up, strips query tokens, leaks zero secrets', async () => {
      scenario = 'happy';
      destroyCalls = [];
      process.env.MEDIA_STORAGE_PROVIDER = 'cloudinary';
      process.env.CLOUDINARY_CLOUD_NAME = CLOUD_NAME;
      process.env.CLOUDINARY_API_KEY = API_KEY;
      process.env.CLOUDINARY_API_SECRET = API_SECRET;

      const res = await admin.request('POST', '/api/storage/cloudinary/smoke-test');
      assert.equal(res.status, 200);
      const report = res.json as unknown as CloudinarySmokeTestResult;

      assert.equal(report.ok, true);
      assert.equal(report.configuration.allEnvVarsConfigured, true);
      assert.equal(report.configuration.mediaStorageProviderIsCloudinary, true);
      assert.equal(report.configuration.nonCloudinaryStorageDisabled, true);

      assert.equal(report.upload.attempted, true);
      assert.equal(report.upload.ok, true);
      assert.equal(report.upload.folder, SMOKE_TEST_FOLDER_PREFIX);
      assert.ok(report.upload.publicId?.startsWith(SMOKE_TEST_FOLDER_PREFIX));
      assert.equal(report.upload.assetId, 'asset_smoke_001');
      assert.ok(report.upload.secureUrl?.startsWith(`https://res.cloudinary.com/${CLOUD_NAME}/raw/upload/`));
      assert.ok(!report.upload.secureUrl?.includes('?'), 'Signed/query params must be stripped from returned secureUrl');
      assert.ok(!report.upload.secureUrl?.includes('SECRET_QUERY_TOKEN'));

      assert.equal(report.retrieval.attempted, true);
      assert.equal(report.retrieval.ok, true);
      assert.equal(report.retrieval.checksumMatched, true);
      assert.equal(report.retrieval.downloadedSha256, report.upload.originalSha256);

      assert.equal(report.cleanup.attempted, true);
      assert.equal(report.cleanup.ok, true);
      assert.equal(report.cleanup.deleted, true);
      assert.equal(report.cleanup.publicId, lastUploadedPublicId);
      assert.equal(destroyCalls.length, 1);
      assert.equal(destroyCalls[0].publicId, lastUploadedPublicId);
      assert.equal(destroyCalls[0].invalidate, 'true');

      // Zero secrets anywhere in payload
      assert.ok(!res.text.includes(API_KEY));
      assert.ok(!res.text.includes(API_SECRET));
      assert.ok(!res.text.includes(CLOUD_NAME) || report.upload.secureUrl?.includes(CLOUD_NAME));
    });

    await runTest('6. Upload failure returns 502, skips download/cleanup, and redacts API key/secret from error messages', async () => {
      scenario = 'upload_fail';
      destroyCalls = [];
      process.env.MEDIA_STORAGE_PROVIDER = 'cloudinary';
      process.env.CLOUDINARY_CLOUD_NAME = CLOUD_NAME;
      process.env.CLOUDINARY_API_KEY = API_KEY;
      process.env.CLOUDINARY_API_SECRET = API_SECRET;

      const res = await admin.request('POST', '/api/storage/cloudinary/smoke-test');
      assert.equal(res.status, 502);
      const report = res.json as unknown as CloudinarySmokeTestResult;
      assert.equal(report.ok, false);
      assert.equal(report.upload.attempted, true);
      assert.equal(report.upload.ok, false);
      assert.equal(report.retrieval.attempted, false);
      assert.equal(report.cleanup.attempted, false);
      assert.equal(destroyCalls.length, 0);
      assert.ok(!res.text.includes(API_KEY), 'API key must be redacted from upstream error text');
      assert.ok(!res.text.includes(API_SECRET), 'API secret must be redacted from upstream error text');
      assert.match(report.upload.message, /\[REDACTED\]/);
    });

    await runTest('7. Checksum mismatch returns 502 AND still runs cleanup on temporary smoke-test asset', async () => {
      scenario = 'checksum_mismatch';
      destroyCalls = [];
      process.env.MEDIA_STORAGE_PROVIDER = 'cloudinary';
      process.env.CLOUDINARY_CLOUD_NAME = CLOUD_NAME;
      process.env.CLOUDINARY_API_KEY = API_KEY;
      process.env.CLOUDINARY_API_SECRET = API_SECRET;

      const res = await admin.request('POST', '/api/storage/cloudinary/smoke-test');
      assert.equal(res.status, 502);
      const report = res.json as unknown as CloudinarySmokeTestResult;
      assert.equal(report.ok, false);
      assert.equal(report.upload.ok, true);
      assert.equal(report.retrieval.attempted, true);
      assert.equal(report.retrieval.ok, false);
      assert.equal(report.retrieval.checksumMatched, false);
      assert.equal(report.cleanup.attempted, true);
      assert.equal(report.cleanup.ok, true);
      assert.equal(report.cleanup.deleted, true);
      assert.equal(destroyCalls.length, 1);
      assert.ok(destroyCalls[0].publicId.startsWith(SMOKE_TEST_FOLDER_PREFIX));
    });

    await runTest('8. Cleanup failure returns 502 with cleanup.ok === false and redacts secrets', async () => {
      scenario = 'cleanup_fail';
      destroyCalls = [];
      process.env.MEDIA_STORAGE_PROVIDER = 'cloudinary';
      process.env.CLOUDINARY_CLOUD_NAME = CLOUD_NAME;
      process.env.CLOUDINARY_API_KEY = API_KEY;
      process.env.CLOUDINARY_API_SECRET = API_SECRET;

      const res = await admin.request('POST', '/api/storage/cloudinary/smoke-test');
      assert.equal(res.status, 502);
      const report = res.json as unknown as CloudinarySmokeTestResult;
      assert.equal(report.ok, false);
      assert.equal(report.upload.ok, true);
      assert.equal(report.retrieval.ok, true);
      assert.equal(report.retrieval.checksumMatched, true);
      assert.equal(report.cleanup.attempted, true);
      assert.equal(report.cleanup.ok, false);
      assert.equal(report.cleanup.deleted, false);
      assert.ok(!res.text.includes(API_SECRET));
    });

    await runTest('9. deleteSmokeTestAsset refuses any path outside frameforge/smoke-test/ without calling fetch', async () => {
      const before = fetchCallCount;
      const prodAttempt = await adapter.deleteSmokeTestAsset({
        publicId: 'frameforge/publish/ep1.mp4',
        resourceType: 'video',
      });
      assert.equal(prodAttempt.ok, false);
      assert.equal(prodAttempt.deleted, false);
      assert.equal(prodAttempt.attempts, 0);
      assert.match(prodAttempt.message, /Refusing deletion/);

      const traversalAttempt = await adapter.deleteSmokeTestAsset({
        publicId: '../frameforge/smoke-test/../../prod/video.mp4',
        resourceType: 'raw',
      });
      assert.equal(traversalAttempt.ok, false);
      assert.equal(traversalAttempt.deleted, false);
      assert.equal(traversalAttempt.attempts, 0);
      assert.equal(fetchCallCount, before, 'Refused deletions must never issue network calls');
    });

    console.log(`\ncloudinary-smoke-test.test.ts: ${passed}/${passed + failed} checks passed (MOCKED Cloudinary API — live Render smoke test NOT run in workspace).`);
    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    process.chdir(origCwd);
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
