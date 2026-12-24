/**
 * FrameForge Phase 3.4 — Gemini Diagnostics & Minimal Smoke Test Verification
 *
 * Tests (using mocked Gemini SDK/TTS callers — NOT live API calls):
 *  - Key normalization (strips quotes, whitespace, BOM/zero-width chars) & secret redaction
 *  - getGeminiDiagnostics() never leaks API keys and reports exact models & execution map
 *  - classifyGeminiApiError() accurately categorizes 429 quota, 401/403 auth, 404 model, and 5xx errors
 *  - GET /api/gemini/diagnostics requires auth (401 anon -> 200 authenticated, zero secrets)
 *  - POST /api/gemini/smoke-test enforces admin RBAC, CSRF, and same-origin protections (401/403)
 *  - POST /api/gemini/smoke-test returns 409 when GEMINI_API_KEY is missing/malformed and ignores req.body
 *  - POST /api/gemini/smoke-test returns 200 with valid WAV metrics on mocked happy path
 *  - POST /api/gemini/smoke-test returns 502 with honest error category and redacted secrets on failure
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  classifyGeminiApiError,
  getGeminiDiagnostics,
  normalizeGeminiApiKey,
  redactGeminiSecrets,
  runGeminiSmokeTest,
} from '../server/engines/geminiDiagnostics.js';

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

function buildTestWavBuffer(durationSeconds = 1.0, sampleRate = 24000): Buffer {
  const numSamples = Math.round(durationSeconds * sampleRate);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

const FAKE_GEMINI_KEY = 'AIzaSyFakeTestGeminiKey_1234567890ABCDEF';

async function main() {
  const origCwd = process.cwd();
  const savedEnv = { ...process.env };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-gemini-diag-'));
  let server: http.Server | null = null;
  let smokeScenario: 'happy' | 'quota' | 'auth' = 'happy';

  try {
    process.env.NODE_ENV = 'test';
    delete process.env.DASHBOARD_ADMIN_EMAIL;
    delete process.env.DASHBOARD_ADMIN_PASSWORD;
    delete process.env.DASHBOARD_ADMIN_PASSWORD_HASH;
    delete process.env.ALLOWED_ORIGINS;
    delete process.env.GEMINI_API_KEY;

    process.chdir(tmpDir);
    const { createApp } = await import('../server.js');
    const app = createApp({
      geminiSmokeTestOverride: async () =>
        runGeminiSmokeTest({
          textCaller: async () => {
            if (smokeScenario === 'auth') {
              const err = new Error(`403 API_KEY_INVALID for key ${FAKE_GEMINI_KEY}`);
              throw err;
            }
            return { outputText: 'READY' };
          },
          ttsCaller: async () => {
            if (smokeScenario === 'quota') {
              throw new Error(`429 RESOURCE_EXHAUSTED: quota exceeded using ${FAKE_GEMINI_KEY}`);
            }
            return {
              lineId: 'gemini_smoke_1',
              wavBuffer: buildTestWavBuffer(1.5, 24000),
              modelUsed: 'gemini-3.8-flash-lite-tts',
              durationSeconds: 1.5,
              rmsEnvelope: [0.18, 0.22, 0.2],
              cached: false,
            };
          },
        }),
    });

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const anon = createClient(baseUrl);
    const admin = createClient(baseUrl);
    const operator = createClient(baseUrl);
    const viewer = createClient(baseUrl);

    const setupRes = await admin.request('POST', '/api/auth/setup', {
      body: { email: 'admin@frameforge.test', password: 'StrongAdminPassword!123' },
    });
    assert.equal(setupRes.status, 201);

    assert.equal(
      (
        await admin.request('POST', '/api/auth/users', {
          body: { email: 'op@frameforge.test', password: 'OperatorPassword!123', role: 'operator' },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await operator.request('POST', '/api/auth/login', {
          body: { email: 'op@frameforge.test', password: 'OperatorPassword!123' },
        })
      ).status,
      200,
    );

    assert.equal(
      (
        await admin.request('POST', '/api/auth/users', {
          body: { email: 'viewer@frameforge.test', password: 'ViewerPassword!123', role: 'viewer' },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await viewer.request('POST', '/api/auth/login', {
          body: { email: 'viewer@frameforge.test', password: 'ViewerPassword!123' },
        })
      ).status,
      200,
    );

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

    await runTest('1. Key normalization strips quotes, whitespace, BOM and redacts secrets', () => {
      assert.equal(normalizeGeminiApiKey(`  "\uFEFF${FAKE_GEMINI_KEY}"  `), FAKE_GEMINI_KEY);
      assert.equal(normalizeGeminiApiKey(`'${FAKE_GEMINI_KEY}'`), FAKE_GEMINI_KEY);
      process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
      const redacted = redactGeminiSecrets(`Upstream failed with ${FAKE_GEMINI_KEY} and AIzaSyAnotherLongFakeKey_ABCDEF123456`);
      assert.ok(!redacted.includes(FAKE_GEMINI_KEY));
      assert.ok(!redacted.includes('AIzaSyAnotherLongFakeKey'));
      assert.match(redacted, /\[REDACTED\]/);
      delete process.env.GEMINI_API_KEY;
    });

    await runTest('2. Error classifier categorizes 429 quota, 401/403 auth, 404 model, and 5xx errors', () => {
      assert.equal(classifyGeminiApiError(new Error('429 RESOURCE_EXHAUSTED')).category, 'quota_or_rate_limit');
      assert.equal(classifyGeminiApiError(new Error('403 PERMISSION_DENIED')).category, 'invalid_or_denied_key');
      assert.equal(classifyGeminiApiError(new Error('404 NOT_FOUND model missing')).category, 'model_or_endpoint_not_found');
      assert.equal(classifyGeminiApiError(new Error('503 service unavailable')).category, 'upstream_error');
    });

    await runTest('3. getGeminiDiagnostics reports expected models, service map, and zero secrets', () => {
      process.env.GEMINI_API_KEY = `"${FAKE_GEMINI_KEY}"`;
      const diag = getGeminiDiagnostics();
      assert.equal(diag.envVarName, 'GEMINI_API_KEY');
      assert.equal(diag.configured, true);
      assert.equal(diag.lengthValid, true);
      assert.equal(diag.models.storyGeneration, 'gemini-helium');
      assert.equal(diag.models.ttsDefault, 'gemini-3.8-flash-lite-tts');
      assert.equal(diag.models.ttsExpressive, 'gemini-3.8-flash-tts');
      assert.equal(diag.models.cinematicVideoPaidOnly, 'gemini-omni-1.2-flash');
      assert.equal(diag.executionMap.renderBackend.usesGemini, true);
      assert.equal(diag.executionMap.githubActions.usesGemini, true);
      assert.equal(diag.executionMap.cloudflareWorker.usesGemini, false);
      assert.ok(!JSON.stringify(diag).includes(FAKE_GEMINI_KEY));
      delete process.env.GEMINI_API_KEY;
    });

    await runTest('4. GET /api/gemini/diagnostics enforces auth and hides secret values', async () => {
      const anonRes = await anon.request('GET', '/api/gemini/diagnostics');
      assert.equal(anonRes.status, 401);

      process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
      const vwRes = await viewer.request('GET', '/api/gemini/diagnostics');
      assert.equal(vwRes.status, 200);
      assert.equal(vwRes.json.configured, true);
      assert.equal(vwRes.json.lengthValid, true);
      assert.ok(!vwRes.text.includes(FAKE_GEMINI_KEY));
      delete process.env.GEMINI_API_KEY;
    });

    await runTest('5. POST /api/gemini/smoke-test enforces admin RBAC, CSRF, and same-origin checks', async () => {
      assert.equal((await anon.request('POST', '/api/gemini/smoke-test')).status, 401);
      assert.equal((await operator.request('POST', '/api/gemini/smoke-test')).status, 403);
      assert.equal((await viewer.request('POST', '/api/gemini/smoke-test')).status, 403);
      assert.equal((await admin.request('POST', '/api/gemini/smoke-test', { omitCsrf: true })).status, 403);
      assert.equal(
        (
          await admin.request('POST', '/api/gemini/smoke-test', {
            headers: { Origin: 'https://evil.example.com' },
          })
        ).status,
        403,
      );
    });

    await runTest('6. Missing or too-short GEMINI_API_KEY returns 409 and ignores req.body credentials', async () => {
      delete process.env.GEMINI_API_KEY;
      const missingRes = await admin.request('POST', '/api/gemini/smoke-test', {
        body: { apiKey: FAKE_GEMINI_KEY },
      });
      assert.equal(missingRes.status, 409);
      assert.equal(missingRes.json.ok, false);
      assert.ok(!missingRes.text.includes(FAKE_GEMINI_KEY));

      process.env.GEMINI_API_KEY = 'short-key';
      const shortRes = await admin.request('POST', '/api/gemini/smoke-test');
      assert.equal(shortRes.status, 409);
      delete process.env.GEMINI_API_KEY;
    });

    await runTest('7. Mocked happy path returns 200 with READY text preview and valid WAV quality metrics', async () => {
      smokeScenario = 'happy';
      process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
      const res = await admin.request('POST', '/api/gemini/smoke-test');
      assert.equal(res.status, 200);
      assert.equal(res.json.ok, true);
      const textTest = res.json.textTest as Record<string, unknown>;
      const ttsTest = res.json.ttsTest as Record<string, unknown>;
      assert.equal(textTest.ok, true);
      assert.equal(textTest.outputPreview, 'READY');
      assert.equal(ttsTest.ok, true);
      assert.equal(ttsTest.model, 'gemini-3.8-flash-lite-tts');
      assert.ok(Number(ttsTest.bytes) > 44);
      assert.ok(!res.text.includes(FAKE_GEMINI_KEY));
      delete process.env.GEMINI_API_KEY;
    });

    await runTest('8. Mocked quota & auth errors return 502 with honest category and redacted key', async () => {
      process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;

      smokeScenario = 'quota';
      const quotaRes = await admin.request('POST', '/api/gemini/smoke-test');
      assert.equal(quotaRes.status, 502);
      assert.equal(quotaRes.json.ok, false);
      const qTts = quotaRes.json.ttsTest as Record<string, unknown>;
      assert.equal(qTts.errorCategory, 'quota_or_rate_limit');
      assert.equal(qTts.httpStatus, 429);
      assert.ok(!quotaRes.text.includes(FAKE_GEMINI_KEY));
      assert.match(String(qTts.message), /\[REDACTED\]/);

      smokeScenario = 'auth';
      const authRes = await admin.request('POST', '/api/gemini/smoke-test');
      assert.equal(authRes.status, 502);
      const aText = authRes.json.textTest as Record<string, unknown>;
      assert.equal(aText.errorCategory, 'invalid_or_denied_key');
      assert.equal(aText.httpStatus, 403);
      assert.ok(!authRes.text.includes(FAKE_GEMINI_KEY));

      delete process.env.GEMINI_API_KEY;
    });

    console.log(`\ngemini-diagnostics.test.ts: ${passed}/${passed + failed} checks passed (MOCKED Gemini API callers — not live network calls).`);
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
