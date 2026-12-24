/**
 * FrameForge Phase 2 — Automated Cloudflare Worker Unit & Integration Tests
 *
 * All GitHub API calls in this suite use a simulated in-memory fetch mock.
 * Results prove Worker routing, authentication, CORS, validation, redaction,
 * run/artifact correlation, and download proxy behavior — they do NOT claim
 * live GitHub Actions execution.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import workerEntry from '../cloudflare/worker.js';
import {
  API_VERSION,
  handleWorkerRequest,
  redactSecrets,
  resolveConfig,
  type CloudflareWorkerEnv,
} from '../cloudflare/core.js';

const FAKE_GH_TOKEN = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
const FAKE_API_KEY = 'ff_test_api_key_at_least_32_chars_long_123';
const ALLOWED_ORIGIN = 'https://frameforge.example.com';
const DISALLOWED_ORIGIN = 'https://evil.example.net';

const BASE_ENV: CloudflareWorkerEnv = {
  GITHUB_TOKEN: FAKE_GH_TOKEN,
  FRAMEFORGE_API_KEY: FAKE_API_KEY,
  GITHUB_REPO_OWNER: 'arafathussain480-cmd',
  GITHUB_REPO_NAME: 'Frameforge',
  GITHUB_WORKFLOW_FILE: 'engine-test-lab.yml',
  GITHUB_BRANCH: 'main',
  ALLOWED_ORIGINS: ALLOWED_ORIGIN,
};

function makeRequest(
  path: string,
  init: RequestInit = {},
  includeAuth = true,
): Request {
  const headers = new Headers(init.headers);
  if (includeAuth && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${FAKE_API_KEY}`);
  }
  return new Request(`https://worker.frameforge.local${path}`, {
    ...init,
    headers,
  });
}

function jsonRes(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'x-ratelimit-remaining': '4995',
      'x-ratelimit-limit': '5000',
      'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600),
      ...extraHeaders,
    },
  });
}

type TestCase = { name: string; fn: () => Promise<void> | void };
const tests: TestCase[] = [];

function test(name: string, fn: () => Promise<void> | void) {
  tests.push({ name, fn });
}

test('GET /health returns status, api_version, timestamp, and leaks no secrets', async () => {
  const res = await handleWorkerRequest(makeRequest('/health', { method: 'GET' }, false), BASE_ENV);
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.ok(!raw.includes(FAKE_GH_TOKEN), 'Health response must not contain GITHUB_TOKEN');
  assert.ok(!raw.includes(FAKE_API_KEY), 'Health response must not contain FRAMEFORGE_API_KEY');
  const body = JSON.parse(raw) as Record<string, unknown>;
  assert.equal(body.status, 'ok');
  assert.equal(body.worker, 'cloudflare');
  assert.equal(body.api_version, API_VERSION);
  assert.equal(body.github_configured, true);
  assert.equal(body.auth_configured, true);
  assert.equal(typeof body.timestamp, 'string');
  assert.deepEqual(body.target, {
    owner: 'arafathussain480-cmd',
    repo: 'Frameforge',
    workflow_file: 'engine-test-lab.yml',
    branch: 'main',
  });
  const persistence = body.persistence as Record<string, unknown>;
  assert.equal(persistence.durable_storage_configured, false);
});

test('GET /health reports degraded when secrets are missing', async () => {
  const res = await handleWorkerRequest(
    makeRequest('/health', { method: 'GET' }, false),
    {
      GITHUB_REPO_OWNER: 'arafathussain480-cmd',
      GITHUB_REPO_NAME: 'Frameforge',
    },
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.status, 'degraded');
  assert.equal(body.github_configured, false);
  assert.equal(body.auth_configured, false);
});

test('Auth fails closed (503) when FRAMEFORGE_API_KEY is unset or shorter than 16 chars', async () => {
  const unsetRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_alpha', { method: 'GET' }, false),
    { ...BASE_ENV, FRAMEFORGE_API_KEY: '' },
  );
  assert.equal(unsetRes.status, 503);

  const shortRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_alpha', {
      method: 'GET',
      headers: { Authorization: 'Bearer too_short' },
    }),
    { ...BASE_ENV, FRAMEFORGE_API_KEY: 'too_short' },
  );
  assert.equal(shortRes.status, 503);
});

test('Auth rejects missing and invalid Bearer tokens with 401', async () => {
  const missing = await handleWorkerRequest(
    makeRequest('/api/jobs/job_alpha', { method: 'GET' }, false),
    BASE_ENV,
  );
  assert.equal(missing.status, 401);

  const wrong = await handleWorkerRequest(
    makeRequest('/api/jobs/job_alpha', {
      method: 'GET',
      headers: { Authorization: 'Bearer wrong_api_key_that_is_very_long_123456' },
    }, false),
    BASE_ENV,
  );
  assert.equal(wrong.status, 401);
});

test('CORS allows exact allowlisted origin and rejects unknown origins with 403', async () => {
  const preflightAllowed = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'OPTIONS',
      headers: { Origin: ALLOWED_ORIGIN },
    }, false),
    BASE_ENV,
  );
  assert.equal(preflightAllowed.status, 204);
  assert.equal(preflightAllowed.headers.get('Access-Control-Allow-Origin'), ALLOWED_ORIGIN);
  assert.notEqual(preflightAllowed.headers.get('Access-Control-Allow-Origin'), '*');

  const preflightBlocked = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'OPTIONS',
      headers: { Origin: DISALLOWED_ORIGIN },
    }, false),
    BASE_ENV,
  );
  assert.equal(preflightBlocked.status, 403);
  assert.equal(preflightBlocked.headers.get('Access-Control-Allow-Origin'), null);

  const postBlocked = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'POST',
      headers: { Origin: DISALLOWED_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job_id: 'job_cors_test',
        production_mode: '2d_cartoon',
        action: 'synfig-ffmpeg-smoke-test',
      }),
    }),
    BASE_ENV,
  );
  assert.equal(postBlocked.status, 403);
  assert.equal(postBlocked.headers.get('Access-Control-Allow-Origin'), null);

  const healthDisallowed = await handleWorkerRequest(
    makeRequest('/health', {
      method: 'GET',
      headers: { Origin: DISALLOWED_ORIGIN },
    }, false),
    BASE_ENV,
  );
  assert.equal(healthDisallowed.headers.get('Access-Control-Allow-Origin'), null);
});

test('POST /api/jobs validates inputs, blocks override fields, and enforces 64 KB limit', async () => {
  const badJobId = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job_id: 'bad id with spaces!',
        production_mode: '2d_cartoon',
        action: 'synfig-ffmpeg-smoke-test',
      }),
    }),
    BASE_ENV,
  );
  assert.equal(badJobId.status, 400);

  const badMode = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job_id: 'job_mode_check',
        production_mode: 'realistic_cinematic',
        action: 'synfig-ffmpeg-smoke-test',
      }),
    }),
    BASE_ENV,
  );
  assert.equal(badMode.status, 400);

  const badAction = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job_id: 'job_action_check',
        production_mode: '2d_cartoon',
        action: 'rm-rf-everything',
      }),
    }),
    BASE_ENV,
  );
  assert.equal(badAction.status, 400);

  for (const key of ['repo', 'owner', 'repository', 'workflow', 'branch', 'command', 'shell']) {
    const res = await handleWorkerRequest(
      makeRequest('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job_id: 'job_override_check',
          production_mode: '2d_cartoon',
          action: 'synfig-ffmpeg-smoke-test',
          [key]: 'evil-override',
        }),
      }),
      BASE_ENV,
    );
    assert.equal(res.status, 400, `Forbidden key "${key}" must be rejected with 400`);
  }

  const oversized = JSON.stringify({
    job_id: 'job_big_payload',
    production_mode: '2d_cartoon',
    action: 'synfig-ffmpeg-smoke-test',
    project_config: { pad: 'x'.repeat(70 * 1024) },
  });
  const tooBigRes = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversized,
    }),
    BASE_ENV,
  );
  assert.equal(tooBigRes.status, 413);
});

test('Secret redaction scrubs configured secrets and GitHub token patterns', async () => {
  const cfg = resolveConfig(BASE_ENV);
  const leaked = `err token=${FAKE_GH_TOKEN} api=${FAKE_API_KEY} pat=github_pat_1234567890abcdef1234567890`;
  const clean = redactSecrets(leaked, cfg);
  assert.ok(!clean.includes(FAKE_GH_TOKEN));
  assert.ok(!clean.includes(FAKE_API_KEY));
  assert.ok(!clean.includes('github_pat_'));
  assert.ok(clean.includes('[REDACTED]'));

  const mockFetch: typeof fetch = async () =>
    new Response(`Bad credentials echoing ${FAKE_GH_TOKEN} and ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234`, {
      status: 401,
    });

  const res = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job_id: 'job_redact_test',
        production_mode: '2d_cartoon',
        action: 'synfig-ffmpeg-smoke-test',
      }),
    }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(res.status, 502);
  const raw = await res.text();
  assert.ok(!raw.includes(FAKE_GH_TOKEN), 'Response must redact GITHUB_TOKEN');
  assert.ok(!raw.includes('ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234'), 'Response must redact token pattern');
  assert.ok(raw.includes('[REDACTED]'));
});

test('[SIMULATED] POST /api/jobs dispatches exact workflow inputs and returns 202 queued', async () => {
  let dispatchedUrl = '';
  let dispatchedBody: Record<string, unknown> | null = null;
  let dispatchedAuth = '';

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (init?.method === 'POST' && url.endsWith('/dispatches')) {
      dispatchedUrl = url;
      dispatchedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      dispatchedAuth = new Headers(init.headers).get('Authorization') ?? '';
      return new Response(null, { status: 204 });
    }
    if (init?.method === 'GET' && url.includes('/runs?')) {
      return jsonRes({ workflow_runs: [] });
    }
    return new Response('unexpected mock call', { status: 500 });
  };

  const res = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job_id: 'ff_smoke_001',
        production_mode: '2d_cartoon',
        action: 'synfig-ffmpeg-smoke-test',
      }),
    }),
    BASE_ENV,
    mockFetch,
  );

  assert.equal(res.status, 202);
  assert.equal(
    dispatchedUrl,
    'https://api.github.com/repos/arafathussain480-cmd/Frameforge/actions/workflows/engine-test-lab.yml/dispatches',
  );
  assert.equal(dispatchedAuth, `Bearer ${FAKE_GH_TOKEN}`);
  assert.deepEqual(dispatchedBody, {
    ref: 'main',
    inputs: {
      job_id: 'ff_smoke_001',
      action: 'synfig-ffmpeg-smoke-test',
    },
  });

  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.dispatched, true);
  assert.equal(body.completed, false);
  assert.equal(body.status, 'queued');
  assert.equal(body.job_id, 'ff_smoke_001');
  assert.ok(!JSON.stringify(body).includes(FAKE_GH_TOKEN));
});

test('[SIMULATED] GET /api/jobs/:id strictly correlates concurrent jobs without collisions', async () => {
  const mockFetch: typeof fetch = async () =>
    jsonRes({
      workflow_runs: [
        {
          id: 9001,
          name: 'Frameforge 2D Test · job_alpha (synfig-ffmpeg-smoke-test)',
          display_title: 'Frameforge 2D Test · job_alpha (synfig-ffmpeg-smoke-test)',
          event: 'workflow_dispatch',
          path: '.github/workflows/engine-test-lab.yml',
          head_branch: 'main',
          status: 'in_progress',
          conclusion: null,
          html_url: 'https://github.com/arafathussain480-cmd/Frameforge/actions/runs/9001',
          created_at: '2026-12-23T19:00:00Z',
          updated_at: '2026-12-23T19:00:30Z',
        },
        {
          id: 9002,
          name: 'Frameforge 2D Test · job_alpha_extra (synfig-ffmpeg-smoke-test)',
          display_title: 'Frameforge 2D Test · job_alpha_extra (synfig-ffmpeg-smoke-test)',
          event: 'workflow_dispatch',
          path: '.github/workflows/engine-test-lab.yml',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/arafathussain480-cmd/Frameforge/actions/runs/9002',
          created_at: '2026-12-23T19:05:00Z',
          updated_at: '2026-12-23T19:06:00Z',
        },
        {
          id: 9003,
          name: 'Frameforge 2D Test · job_beta (synfig-ffmpeg-smoke-test)',
          display_title: 'Frameforge 2D Test · job_beta (synfig-ffmpeg-smoke-test)',
          event: 'workflow_dispatch',
          path: '.github/workflows/engine-test-lab.yml',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'failure',
          html_url: 'https://github.com/arafathussain480-cmd/Frameforge/actions/runs/9003',
          created_at: '2026-12-23T19:07:00Z',
          updated_at: '2026-12-23T19:08:00Z',
        },
      ],
    });

  const alphaRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_alpha', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(alphaRes.status, 200);
  const alphaBody = (await alphaRes.json()) as Record<string, unknown>;
  assert.equal(alphaBody.github_run_id, '9001');
  assert.equal(alphaBody.status, 'running');
  assert.equal(alphaBody.found, true);

  const betaRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_beta', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(betaRes.status, 200);
  const betaBody = (await betaRes.json()) as Record<string, unknown>;
  assert.equal(betaBody.github_run_id, '9003');
  assert.equal(betaBody.status, 'failed');
  assert.equal(betaBody.conclusion, 'failure');
});

test('[SIMULATED] Artifact endpoints gate on run success and enforce strict job ownership', async () => {
  const fakeZipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02, 0x03]);
  let runStatus = 'in_progress';
  let runConclusion: string | null = null;

  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/runs?')) {
      return jsonRes({
        workflow_runs: [
          {
            id: 777,
            name: 'Frameforge 2D Test · job_art_01 (synfig-ffmpeg-smoke-test)',
            display_title: 'Frameforge 2D Test · job_art_01 (synfig-ffmpeg-smoke-test)',
            event: 'workflow_dispatch',
            path: '.github/workflows/engine-test-lab.yml',
            head_branch: 'main',
            status: runStatus,
            conclusion: runConclusion,
            html_url: 'https://github.com/arafathussain480-cmd/Frameforge/actions/runs/777',
            created_at: '2026-12-23T19:10:00Z',
          },
        ],
      });
    }
    if (url.endsWith('/runs/777/artifacts')) {
      return jsonRes({
        artifacts: [
          {
            id: 5001,
            name: 'engine-test-job_art_01-777',
            size_in_bytes: fakeZipBytes.byteLength,
            expired: false,
            created_at: '2026-12-23T19:12:00Z',
          },
          {
            id: 5002,
            name: 'engine-test-other_job-777',
            size_in_bytes: 1234,
            expired: false,
          },
        ],
      });
    }
    if (url.endsWith('/actions/artifacts/5001/zip')) {
      return new Response(fakeZipBytes, {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Length': String(fakeZipBytes.byteLength),
        },
      });
    }
    return new Response('not found', { status: 404 });
  };

  // Running -> 409
  const runningRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_art_01/artifacts', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(runningRes.status, 409);
  const runningBody = (await runningRes.json()) as Record<string, unknown>;
  assert.equal(runningBody.ready, false);

  // Failed -> 409
  runStatus = 'completed';
  runConclusion = 'failure';
  const failedRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_art_01/artifacts', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(failedRes.status, 409);

  // Success -> 200 with only owned artifact and proxy download_path
  runConclusion = 'success';
  const readyRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_art_01/artifacts', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(readyRes.status, 200);
  const rawReady = await readyRes.text();
  assert.ok(!rawReady.includes(FAKE_GH_TOKEN));
  assert.ok(!rawReady.includes('archive_download_url'));
  const readyBody = JSON.parse(rawReady) as {
    ready: boolean;
    artifacts: Array<{ id: string; name: string; download_path: string }>;
  };
  assert.equal(readyBody.ready, true);
  assert.equal(readyBody.artifacts.length, 1);
  assert.equal(readyBody.artifacts[0].id, '5001');
  assert.equal(readyBody.artifacts[0].download_path, '/api/jobs/job_art_01/artifacts/5001/download');

  // Wrong artifact ID for job -> 404
  const wrongArtRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_art_01/artifacts/5002/download', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(wrongArtRes.status, 404);

  // Missing job run -> 409
  const wrongJobRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_unknown/artifacts/5001/download', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(wrongJobRes.status, 409);

  // Valid download -> 200 zip with private, no-store
  const downloadRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_art_01/artifacts/5001/download', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(downloadRes.status, 200);
  assert.equal(downloadRes.headers.get('Content-Type'), 'application/zip');
  assert.equal(downloadRes.headers.get('Cache-Control'), 'private, no-store');
  const downloaded = new Uint8Array(await downloadRes.arrayBuffer());
  assert.deepEqual(downloaded, fakeZipBytes);
});

test('CORS ignores wildcard "*" even if misconfigured in ALLOWED_ORIGINS', async () => {
  const wildcardEnv: CloudflareWorkerEnv = {
    ...BASE_ENV,
    ALLOWED_ORIGINS: '*',
  };
  const preflight = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'OPTIONS',
      headers: { Origin: DISALLOWED_ORIGIN },
    }, false),
    wildcardEnv,
  );
  assert.equal(preflight.status, 403);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), null);

  const health = await handleWorkerRequest(
    makeRequest('/health', {
      method: 'GET',
      headers: { Origin: DISALLOWED_ORIGIN },
    }, false),
    wildcardEnv,
  );
  assert.equal(health.headers.get('Access-Control-Allow-Origin'), null);
  const body = (await health.json()) as { cors_configured: boolean };
  assert.equal(body.cors_configured, false);
});

test('POST /api/jobs enforces 64 KB limit using UTF-8 byte length', async () => {
  // 25,000 euro signs = 25,000 UTF-16 code units (< 64 KB chars) but 75,000 UTF-8 bytes (> 64 KB)
  const multibyteBody = JSON.stringify({
    job_id: 'job_utf8_limit',
    production_mode: '2d_cartoon',
    action: 'synfig-ffmpeg-smoke-test',
    project_config: { note: '€'.repeat(25_000) },
  });
  assert.ok(multibyteBody.length < 65_536);
  assert.ok(new TextEncoder().encode(multibyteBody).byteLength > 65_536);

  const res = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: multibyteBody,
    }),
    BASE_ENV,
  );
  assert.equal(res.status, 413);
});

test('[SIMULATED] POST /api/jobs returns redacted permission/target hints on GitHub 403 and 404', async () => {
  const mock403: typeof fetch = async () =>
    new Response(`Resource not accessible (${FAKE_GH_TOKEN})`, { status: 403 });
  const res403 = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job_id: 'job_403_hint',
        production_mode: '2d_cartoon',
        action: 'synfig-ffmpeg-smoke-test',
      }),
    }),
    BASE_ENV,
    mock403,
  );
  assert.equal(res403.status, 403);
  const raw403 = await res403.text();
  assert.ok(!raw403.includes(FAKE_GH_TOKEN));
  assert.ok(raw403.includes('Actions: Read and write'));

  const mock404: typeof fetch = async () => new Response('Not Found', { status: 404 });
  const res404 = await handleWorkerRequest(
    makeRequest('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job_id: 'job_404_hint',
        production_mode: '2d_cartoon',
        action: 'synfig-ffmpeg-smoke-test',
      }),
    }),
    BASE_ENV,
    mock404,
  );
  assert.equal(res404.status, 502);
  const raw404 = await res404.text();
  assert.ok(raw404.includes('GITHUB_WORKFLOW_FILE'));
});

test('[SIMULATED] Artifact download handles 302 redirect without forwarding GITHUB_TOKEN and blocks untrusted hosts', async () => {
  const fakeZipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xaa, 0xbb]);
  let redirectAuthHeader: string | null = 'UNSET';
  let redirectLocation = 'https://productionresultssa0.blob.core.windows.net/actions-results/test.zip?sig=signed';
  let runDiscoveryError = false;
  let runStatus = 'completed';

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/runs?')) {
      if (runDiscoveryError) {
        return new Response(`Upstream error echoing ${FAKE_GH_TOKEN}`, { status: 500 });
      }
      return jsonRes({
        workflow_runs: [
          {
            id: 888,
            name: 'Frameforge 2D Test · job_redir_01 (synfig-ffmpeg-smoke-test)',
            display_title: 'Frameforge 2D Test · job_redir_01 (synfig-ffmpeg-smoke-test)',
            event: 'workflow_dispatch',
            path: '.github/workflows/engine-test-lab.yml',
            head_branch: 'main',
            status: runStatus,
            conclusion: runStatus === 'completed' ? 'success' : null,
            created_at: '2026-12-23T20:00:00Z',
          },
        ],
      });
    }
    if (url.endsWith('/runs/888/artifacts')) {
      return jsonRes({
        artifacts: [
          {
            id: 6001,
            name: 'engine-test-job_redir_01-888',
            size_in_bytes: fakeZipBytes.byteLength,
            expired: false,
          },
        ],
      });
    }
    if (url.endsWith('/actions/artifacts/6001/zip')) {
      assert.equal(init?.redirect, 'manual', 'Initial GitHub zip fetch must use redirect: manual');
      return new Response(null, {
        status: 302,
        headers: { Location: redirectLocation },
      });
    }
    if (url.startsWith('https://productionresultssa0.blob.core.windows.net/')) {
      redirectAuthHeader = new Headers(init?.headers).get('Authorization');
      return new Response(fakeZipBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/zip' },
      });
    }
    return new Response('unexpected', { status: 500 });
  };

  // Valid Azure Blob 302 redirect -> strips Authorization header
  const okRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_redir_01/artifacts/6001/download', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(okRes.status, 200);
  assert.equal(redirectAuthHeader, null, 'GITHUB_TOKEN must NEVER be forwarded to Azure Blob redirect URL');
  assert.deepEqual(new Uint8Array(await okRes.arrayBuffer()), fakeZipBytes);

  // Untrusted redirect host -> 502 rejected
  redirectLocation = 'https://attacker.example.com/steal-token.zip';
  const blockedRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_redir_01/artifacts/6001/download', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(blockedRes.status, 502);

  // Non-completed run -> 409
  runStatus = 'in_progress';
  const runningRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_redir_01/artifacts/6001/download', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(runningRes.status, 409);

  // Run discovery error -> 502 with redacted message
  runDiscoveryError = true;
  const errRes = await handleWorkerRequest(
    makeRequest('/api/jobs/job_redir_01/artifacts/6001/download', { method: 'GET' }),
    BASE_ENV,
    mockFetch,
  );
  assert.equal(errRes.status, 502);
  assert.ok(!(await errRes.text()).includes(FAKE_GH_TOKEN));
});

test('cloudflare/worker.ts default fetch delegates cleanly to handleWorkerRequest', async () => {
  const res = await workerEntry.fetch(
    makeRequest('/health', { method: 'GET' }, false),
    BASE_ENV,
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.status, 'ok');
  assert.equal(body.api_version, API_VERSION);
});

test('cloudflare/wrangler.toml and workflow YAML match deployment config with zero paid bindings or secrets', () => {
  const toml = fs.readFileSync(path.resolve('cloudflare/wrangler.toml'), 'utf8');
  const activeLines = toml
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));

  assert.ok(activeLines.includes('name = "frameforge-api"'), 'Worker name must be frameforge-api');
  assert.ok(activeLines.includes('main = "worker.ts"'), 'Entrypoint must be worker.ts');
  assert.ok(activeLines.includes('keep_vars = true'), 'keep_vars must be true to preserve Dashboard vars');
  assert.ok(activeLines.includes('GITHUB_REPO_OWNER = "arafathussain480-cmd"'));
  assert.ok(activeLines.includes('GITHUB_REPO_NAME = "Frameforge"'));
  assert.ok(activeLines.includes('GITHUB_WORKFLOW_FILE = "engine-test-lab.yml"'));
  assert.ok(activeLines.includes('GITHUB_BRANCH = "main"'));

  // Never overwrite ALLOWED_ORIGINS with empty string on Git deploy
  assert.ok(!activeLines.some((l) => l.startsWith('ALLOWED_ORIGINS =')));
  // No secrets or paid Cloudflare bindings active
  assert.ok(!activeLines.some((l) => l.startsWith('GITHUB_TOKEN') || l.startsWith('FRAMEFORGE_API_KEY')));
  assert.ok(!activeLines.some((l) => l.includes('d1_databases') || l.includes('durable_objects') || l.includes('queues')));

  // Verify workflow file exists with exact dispatch inputs
  const workflowPath = path.resolve('.github/workflows/engine-test-lab.yml');
  assert.ok(fs.existsSync(workflowPath));
  const workflow = fs.readFileSync(workflowPath, 'utf8');
  assert.ok(workflow.includes('workflow_dispatch:'));
  assert.ok(workflow.includes('job_id:'));
  assert.ok(workflow.includes('synfig-ffmpeg-smoke-test'));
  assert.ok(workflow.includes('probe-only'));
  assert.ok(workflow.includes('engine-test-${{ inputs.job_id }}-${{ github.run_id }}'));
});

async function main() {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS  ${t.name}`);
      passed += 1;
    } catch (err) {
      failed += 1;
      console.error(`FAIL  ${t.name}`);
      console.error(err);
    }
  }
  console.log(`\nSummary: ${passed} passed, ${failed} failed (all GitHub API calls simulated).`);
  if (failed > 0) {
    process.exit(1);
  }
}

void main();
