/**
 * FrameForge Phase 2 — Backend Cloudflare Adapter & Worker Manager Tests
 *
 * Tests readCloudflareEnv(), CloudflareWorkerAdapter, getActiveWorkerAdapter(),
 * and getAdapterForJob() directly against cloudflare/core.ts using an injected
 * in-memory fetch bridge and simulated GitHub API responses.
 *
 * These tests validate backend authentication, dispatch, polling, error handling,
 * secret redaction, artifact listing, and artifact ZIP retrieval locally.
 * They do NOT claim live Cloudflare Workers or live GitHub Actions execution.
 */

import assert from 'node:assert/strict';
import { handleWorkerRequest, type CloudflareWorkerEnv } from '../cloudflare/core.js';
import { CloudflareWorkerAdapter, readCloudflareEnv } from '../server/worker/cloudflareAdapter.js';
import {
  getActiveWorkerAdapter,
  getAdapterForJob,
  getRequestedWorkerProvider,
} from '../server/worker/manager.js';
import type { RenderJob } from '../server/types.js';

const WORKER_URL = 'https://frameforge-api.arafathussain480.workers.dev';
const SHARED_API_KEY = 'ff_backend_worker_shared_key_test_12345';
const FAKE_GH_TOKEN = 'ghp_test_backend_adapter_token_9876543210';

const WORKER_ENV: CloudflareWorkerEnv = {
  GITHUB_TOKEN: FAKE_GH_TOKEN,
  FRAMEFORGE_API_KEY: SHARED_API_KEY,
  GITHUB_REPO_OWNER: 'arafathussain480-cmd',
  GITHUB_REPO_NAME: 'Frameforge',
  GITHUB_WORKFLOW_FILE: 'engine-test-lab.yml',
  GITHUB_BRANCH: 'main',
};

function makeJob(overrides: Partial<RenderJob> = {}): RenderJob {
  const now = new Date().toISOString();
  return {
    id: 'job_cf_adapter_01',
    title: 'Cloudflare Adapter Test',
    mode: '2d_cartoon',
    action: 'synfig-ffmpeg-smoke-test',
    engine: 'Synfig CLI + FFmpeg (via Cloudflare → GitHub Actions)',
    status: 'queued',
    retryCount: 0,
    maxRetries: 2,
    resumable: true,
    externalRunId: null,
    externalRunUrl: null,
    workerProvider: 'cloudflare',
    quotaNote: 'Free-tier only',
    errorMessage: null,
    checkpoints: [],
    logs: [],
    resourceLimits: {
      maxRuntimeMinutes: 15,
      maxMemoryMb: 4096,
      maxRetries: 2,
      estimatedCostUsd: 0,
    },
    artifactId: null,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    completedAt: null,
    ...overrides,
  };
}

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T | Promise<T>): Promise<T> {
  const snapshot: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    snapshot[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(snapshot)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  return Promise.resolve()
    .then(fn)
    .finally(restore);
}

type TestCase = { name: string; fn: () => Promise<void> | void };
const tests: TestCase[] = [];
function test(name: string, fn: () => Promise<void> | void) {
  tests.push({ name, fn });
}

test('readCloudflareEnv accepts deployed workers.dev URL and rejects loopback/private/credentialed URLs', async () => {
  await withEnv(
    {
      CLOUDFLARE_WORKER_URL: WORKER_URL,
      CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY,
    },
    () => {
      const env = readCloudflareEnv();
      assert.equal(env.baseUrl?.origin, WORKER_URL);
      assert.equal(env.urlRejected, false);
      assert.deepEqual(env.missingServerVars, []);
    },
  );

  for (const badUrl of [
    'http://127.0.0.1:8787',
    'http://localhost:8787',
    'http://169.254.169.254/latest/meta-data',
    'https://user:pass@frameforge-api.arafathussain480.workers.dev',
    'https://frameforge-api.arafathussain480.workers.dev?token=abc',
    'ftp://frameforge-api.arafathussain480.workers.dev',
  ]) {
    await withEnv({ CLOUDFLARE_WORKER_URL: badUrl, CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY }, () => {
      const env = readCloudflareEnv();
      assert.equal(env.baseUrl, null, `URL should be rejected: ${badUrl}`);
      assert.equal(env.urlRejected, true, `urlRejected should be true: ${badUrl}`);
    });
  }
});

test('Worker manager routes WORKER_PROVIDER=cloudflare and preserves explicit github-actions fallback', async () => {
  await withEnv(
    {
      WORKER_PROVIDER: 'cloudflare',
      CLOUDFLARE_WORKER_URL: WORKER_URL,
      CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY,
      GITHUB_TOKEN: undefined,
      GITHUB_REPO_OWNER: undefined,
      GITHUB_REPO_NAME: undefined,
    },
    () => {
      assert.equal(getRequestedWorkerProvider(), 'cloudflare');
      assert.equal(getActiveWorkerAdapter().providerId, 'cloudflare');
    },
  );

  await withEnv(
    {
      WORKER_PROVIDER: 'github-actions',
      CLOUDFLARE_WORKER_URL: WORKER_URL,
      CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY,
      GITHUB_TOKEN: FAKE_GH_TOKEN,
      GITHUB_REPO_OWNER: 'arafathussain480-cmd',
      GITHUB_REPO_NAME: 'Frameforge',
    },
    () => {
      assert.equal(getRequestedWorkerProvider(), 'github-actions');
      assert.equal(getActiveWorkerAdapter().providerId, 'github-actions');
      // Job-level provider stays pinned to cloudflare when owned by cloudflare.
      assert.equal(getAdapterForJob({ workerProvider: 'cloudflare' }).providerId, 'cloudflare');
      assert.equal(getAdapterForJob({ workerProvider: 'github-actions' }).providerId, 'github-actions');
    },
  );

  await withEnv(
    {
      WORKER_PROVIDER: undefined,
      CLOUDFLARE_WORKER_URL: undefined,
      CLOUDFLARE_WORKER_API_KEY: undefined,
      GITHUB_TOKEN: FAKE_GH_TOKEN,
      GITHUB_REPO_OWNER: 'arafathussain480-cmd',
      GITHUB_REPO_NAME: 'Frameforge',
    },
    () => {
      assert.equal(getRequestedWorkerProvider(), 'auto');
      // Falls back to GitHub Actions only when explicitly configured on the server.
      assert.equal(getActiveWorkerAdapter().providerId, 'github-actions');
    },
  );
});

test('Health diagnostics honestly distinguish not_configured, missing server key, degraded Worker, and connected', async () => {
  const bridgeFetch: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    return handleWorkerRequest(req, WORKER_ENV);
  };
  const adapter = new CloudflareWorkerAdapter(bridgeFetch);

  await withEnv({ CLOUDFLARE_WORKER_URL: undefined, CLOUDFLARE_WORKER_API_KEY: undefined }, async () => {
    const h = await adapter.checkCloudflareHealth();
    assert.equal(h.status, 'not_configured');
    assert.equal(h.configured, false);
    assert.equal(h.reachable, false);
  });

  await withEnv({ CLOUDFLARE_WORKER_URL: WORKER_URL, CLOUDFLARE_WORKER_API_KEY: undefined }, async () => {
    const h = await adapter.checkCloudflareHealth();
    assert.equal(h.reachable, true);
    assert.equal(h.configured, false);
    assert.equal(h.status, 'configuration_incomplete');
    assert.ok(!JSON.stringify(h).includes(FAKE_GH_TOKEN));
  });

  await withEnv({ CLOUDFLARE_WORKER_URL: WORKER_URL, CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY }, async () => {
    const h = await adapter.checkCloudflareHealth();
    assert.equal(h.reachable, true);
    assert.equal(h.configured, true);
    assert.equal(h.status, 'connected');
    assert.equal(h.target?.owner, 'arafathussain480-cmd');
    assert.equal(h.target?.repo, 'Frameforge');
    assert.equal(h.target?.workflow_file, 'engine-test-lab.yml');
    assert.equal(h.target?.branch, 'main');
    const serialized = JSON.stringify(h);
    assert.ok(!serialized.includes(SHARED_API_KEY));
    assert.ok(!serialized.includes(FAKE_GH_TOKEN));
  });

  const degradedAdapter = new CloudflareWorkerAdapter(async (input, init) =>
    handleWorkerRequest(new Request(input, init), {
      GITHUB_REPO_OWNER: 'arafathussain480-cmd',
      GITHUB_REPO_NAME: 'Frameforge',
    }),
  );
  await withEnv({ CLOUDFLARE_WORKER_URL: WORKER_URL, CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY }, async () => {
    const h = await degradedAdapter.checkCloudflareHealth();
    assert.equal(h.status, 'degraded');
    assert.equal(h.reachable, true);
    assert.equal(h.githubConfigured, false);
  });
});

test('[SIMULATED] Full backend adapter → Worker → GitHub flow: dispatch, poll, artifact list, and ZIP download', async () => {
  const fakeZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x10, 0x20, 0x30, 0x40]);
  let runStatus = 'in_progress';
  let runConclusion: string | null = null;
  let capturedAuthHeader: string | null = null;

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
              id: 4242,
              name: 'Frameforge 2D Test · job_cf_adapter_01 (synfig-ffmpeg-smoke-test)',
              display_title: 'Frameforge 2D Test · job_cf_adapter_01 (synfig-ffmpeg-smoke-test)',
              event: 'workflow_dispatch',
              path: '.github/workflows/engine-test-lab.yml',
              head_branch: 'main',
              status: runStatus,
              conclusion: runConclusion,
              html_url: 'https://github.com/arafathussain480-cmd/Frameforge/actions/runs/4242',
              created_at: '2026-12-23T21:00:00Z',
              updated_at: '2026-12-23T21:01:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/runs/4242/artifacts')) {
      return new Response(
        JSON.stringify({
          artifacts: [
            {
              id: 9901,
              name: 'engine-test-job_cf_adapter_01-4242',
              size_in_bytes: fakeZip.byteLength,
              expired: false,
              created_at: '2026-12-23T21:02:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/actions/artifacts/9901/zip')) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: 'https://productionresultssa1.blob.core.windows.net/frameforge/art.zip?sig=mock',
        },
      });
    }
    if (url.startsWith('https://productionresultssa1.blob.core.windows.net/')) {
      assert.equal(new Headers(init?.headers).get('Authorization'), null);
      return new Response(fakeZip, {
        status: 200,
        headers: { 'Content-Type': 'application/zip' },
      });
    }
    return new Response('unexpected', { status: 500 });
  };

  const bridgeFetch: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    capturedAuthHeader = req.headers.get('Authorization');
    return handleWorkerRequest(req, WORKER_ENV, mockGitHubFetch);
  };

  const adapter = new CloudflareWorkerAdapter(bridgeFetch);
  const job = makeJob();

  await withEnv({ CLOUDFLARE_WORKER_URL: WORKER_URL, CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY }, async () => {
    // 1. Dispatch
    const dispatch = await adapter.dispatchEngineTest(job, 'synfig-ffmpeg-smoke-test');
    assert.equal(dispatch.accepted, true);
    assert.equal(capturedAuthHeader, `Bearer ${SHARED_API_KEY}`);
    assert.equal(dispatch.externalRunId, '4242');
    assert.ok(!dispatch.message.includes(SHARED_API_KEY));
    assert.ok(!dispatch.message.includes(FAKE_GH_TOKEN));

    // 2. Poll while running + confirm artifacts return 409 not ready
    const runningPoll = await adapter.fetchJobStatus(job);
    assert.equal(runningPoll.found, true);
    assert.equal(runningPoll.status, 'running');
    assert.equal(runningPoll.artifacts.length, 0);

    const earlyArtifacts = await adapter.fetchJobArtifacts(job.id);
    assert.equal(earlyArtifacts.ok, false);
    assert.equal(earlyArtifacts.ready, false);
    assert.equal(earlyArtifacts.httpStatus, 409);

    // 3. Complete run -> poll lists artifact, fetchJobArtifacts ready=true
    runStatus = 'completed';
    runConclusion = 'success';

    const donePoll = await adapter.fetchJobStatus(job);
    assert.equal(donePoll.status, 'completed');
    assert.equal(donePoll.conclusion, 'success');
    assert.equal(donePoll.artifacts.length, 1);
    assert.equal(donePoll.artifacts[0].id, '9901');

    const readyArtifacts = await adapter.fetchJobArtifacts(job.id);
    assert.equal(readyArtifacts.ok, true);
    assert.equal(readyArtifacts.ready, true);
    assert.equal(readyArtifacts.artifacts[0].name, 'engine-test-job_cf_adapter_01-4242');
    assert.ok(!JSON.stringify(readyArtifacts).includes(SHARED_API_KEY));
    assert.ok(!JSON.stringify(readyArtifacts).includes(FAKE_GH_TOKEN));

    // 4. Authenticated artifact download through Worker proxy
    const dl = await adapter.downloadJobArtifactViaWorker(job.id, '9901');
    assert.equal(dl.ok, true);
    assert.ok(dl.data);
    assert.deepEqual(new Uint8Array(dl.data), fakeZip);
  });
});

test('[SIMULATED] Backend adapter handles wrong API key (401) and redacts secrets from errors', async () => {
  const bridgeFetch: typeof fetch = async (input, init) =>
    handleWorkerRequest(new Request(input, init), WORKER_ENV);
  const adapter = new CloudflareWorkerAdapter(bridgeFetch);
  const wrongKey = 'ff_wrong_key_that_does_not_match_12345';

  await withEnv({ CLOUDFLARE_WORKER_URL: WORKER_URL, CLOUDFLARE_WORKER_API_KEY: wrongKey }, async () => {
    const dispatch = await adapter.dispatchEngineTest(makeJob(), 'synfig-ffmpeg-smoke-test');
    assert.equal(dispatch.accepted, false);
    assert.equal(dispatch.errorCode, 'insufficient_permissions');
    assert.ok(!dispatch.message.includes(wrongKey));
    assert.ok(!dispatch.message.includes(SHARED_API_KEY));
  });

  const leakyAdapter = new CloudflareWorkerAdapter(
    async () =>
      new Response(
        JSON.stringify({
          error: `Upstream error with ${SHARED_API_KEY} and ${FAKE_GH_TOKEN}`,
        }),
        { status: 502, headers: { 'Content-Type': 'application/json' } },
      ),
  );

  await withEnv({ CLOUDFLARE_WORKER_URL: WORKER_URL, CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY }, async () => {
    const poll = await leakyAdapter.fetchJobStatus(makeJob());
    assert.equal(poll.found, false);
    assert.equal(poll.status, 'unknown');
    assert.ok(!poll.message.includes(SHARED_API_KEY));
    assert.ok(!poll.message.includes(FAKE_GH_TOKEN));
    assert.ok(poll.message.includes('[REDACTED]'));
  });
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
  console.log(`\nSummary: ${passed} passed, ${failed} failed (all GitHub & Worker calls simulated locally).`);
  if (failed > 0) process.exit(1);
}

void main();
