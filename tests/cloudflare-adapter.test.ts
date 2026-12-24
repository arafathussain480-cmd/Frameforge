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
import {
  CloudflareWorkerAdapter,
  readCloudflareEnv,
  validateWorkerBaseUrl,
  type WorkerUrlRejectionCode,
} from '../server/worker/cloudflareAdapter.js';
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

test('validateWorkerBaseUrl and readCloudflareEnv accept valid HTTPS *.workers.dev URLs and normalize formatting', async () => {
  const acceptedCases: Array<{ input: string; expectedOrigin: string }> = [
    { input: WORKER_URL, expectedOrigin: WORKER_URL },
    { input: `${WORKER_URL}/`, expectedOrigin: WORKER_URL },
    { input: `${WORKER_URL}///`, expectedOrigin: WORKER_URL },
    { input: `${WORKER_URL}:443`, expectedOrigin: WORKER_URL },
    { input: `  ${WORKER_URL}  `, expectedOrigin: WORKER_URL },
    { input: `"${WORKER_URL}"`, expectedOrigin: WORKER_URL },
    { input: `'${WORKER_URL}'`, expectedOrigin: WORKER_URL },
    { input: `https://\u200bframeforge-api.arafathussain480.workers.dev\uFEFF`, expectedOrigin: WORKER_URL },
    { input: 'https://my-worker.workers.dev', expectedOrigin: 'https://my-worker.workers.dev' },
    { input: 'https://FRAMEFORGE-API.ARAFATHUSSAIN480.WORKERS.DEV', expectedOrigin: WORKER_URL },
  ];

  for (const { input, expectedOrigin } of acceptedCases) {
    const validated = validateWorkerBaseUrl(input);
    assert.equal(validated.url?.origin, expectedOrigin, `URL should be accepted: ${JSON.stringify(input)}`);
    assert.equal(validated.reasonCode, null);
    assert.equal(validated.reasonMessage, null);

    await withEnv(
      {
        CLOUDFLARE_WORKER_URL: input,
        CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY,
        CLOUDFLARE_WORKER_ALLOWED_HOSTS: undefined,
      },
      () => {
        const env = readCloudflareEnv();
        assert.equal(env.baseUrl?.origin, expectedOrigin);
        assert.equal(env.urlRejected, false);
        assert.deepEqual(env.missingServerVars, []);
      },
    );
  }

  // Custom non-workers.dev HTTPS host is allowed ONLY when explicitly allowlisted.
  await withEnv(
    {
      CLOUDFLARE_WORKER_URL: 'https://api.frameforge.example.com',
      CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY,
      CLOUDFLARE_WORKER_ALLOWED_HOSTS: undefined,
    },
    () => {
      const env = readCloudflareEnv();
      assert.equal(env.baseUrl, null);
      assert.equal(env.urlRejected, true);
      assert.equal(env.rejectionCode, 'host_not_allowed');
    },
  );

  await withEnv(
    {
      CLOUDFLARE_WORKER_URL: 'https://api.frameforge.example.com',
      CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY,
      CLOUDFLARE_WORKER_ALLOWED_HOSTS: 'api.frameforge.example.com, other.example.com',
    },
    () => {
      const env = readCloudflareEnv();
      assert.equal(env.baseUrl?.origin, 'https://api.frameforge.example.com');
      assert.equal(env.urlRejected, false);
    },
  );

  // Blocked hosts remain rejected even if erroneously listed in CLOUDFLARE_WORKER_ALLOWED_HOSTS.
  await withEnv(
    {
      CLOUDFLARE_WORKER_URL: 'https://127.0.0.1',
      CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY,
      CLOUDFLARE_WORKER_ALLOWED_HOSTS: '127.0.0.1,localhost',
    },
    () => {
      const env = readCloudflareEnv();
      assert.equal(env.baseUrl, null);
      assert.equal(env.urlRejected, true);
      assert.equal(env.rejectionCode, 'blocked_host');
    },
  );
});

test('validateWorkerBaseUrl rejects unsafe, malformed, SSRF, and non-workers.dev URLs with safe notes', async () => {
  const rejectedCases: Array<{ input: string; expectedCode: WorkerUrlRejectionCode }> = [
    // Plaintext HTTP & non-HTTP protocols
    { input: `http://frameforge-api.arafathussain480.workers.dev`, expectedCode: 'unsupported_protocol' },
    { input: 'http://127.0.0.1:8787', expectedCode: 'unsupported_protocol' },
    { input: 'http://localhost:8787', expectedCode: 'unsupported_protocol' },
    { input: 'http://169.254.169.254/latest/meta-data', expectedCode: 'unsupported_protocol' },
    { input: `ftp://frameforge-api.arafathussain480.workers.dev`, expectedCode: 'unsupported_protocol' },
    { input: 'javascript:alert(1)', expectedCode: 'unsupported_protocol' },
    // Malformed / missing scheme
    { input: 'frameforge-api.arafathussain480.workers.dev', expectedCode: 'invalid_url_format' },
    { input: 'not-a-url', expectedCode: 'invalid_url_format' },
    // Embedded credentials
    { input: 'https://user:pass@frameforge-api.arafathussain480.workers.dev', expectedCode: 'credentials_not_allowed' },
    // Non-443 port
    { input: 'https://frameforge-api.arafathussain480.workers.dev:8443', expectedCode: 'port_not_allowed' },
    // Query / hash / path
    { input: 'https://frameforge-api.arafathussain480.workers.dev?token=secret123', expectedCode: 'query_or_hash_not_allowed' },
    { input: 'https://frameforge-api.arafathussain480.workers.dev#frag', expectedCode: 'query_or_hash_not_allowed' },
    { input: 'https://frameforge-api.arafathussain480.workers.dev/health', expectedCode: 'path_not_allowed' },
    // Localhost, private IPs, link-local, IPv6 literals, obfuscated IPs, internal suffixes
    { input: 'https://localhost', expectedCode: 'blocked_host' },
    { input: 'https://localhost.', expectedCode: 'blocked_host' },
    { input: 'https://api.localhost', expectedCode: 'blocked_host' },
    { input: 'https://127.0.0.1', expectedCode: 'blocked_host' },
    { input: 'https://10.0.0.1', expectedCode: 'blocked_host' },
    { input: 'https://172.16.0.1', expectedCode: 'blocked_host' },
    { input: 'https://192.168.1.1', expectedCode: 'blocked_host' },
    { input: 'https://169.254.169.254', expectedCode: 'blocked_host' },
    { input: 'https://[::1]', expectedCode: 'blocked_host' },
    { input: 'https://[fe80::1]', expectedCode: 'blocked_host' },
    { input: 'https://[::ffff:127.0.0.1]', expectedCode: 'blocked_host' },
    { input: 'https://2130706433', expectedCode: 'blocked_host' },
    { input: 'https://0x7f000001', expectedCode: 'blocked_host' },
    { input: 'https://worker.local', expectedCode: 'blocked_host' },
    { input: 'https://worker.internal', expectedCode: 'blocked_host' },
    // Arbitrary / spoofed non-workers.dev hosts
    { input: 'https://evil-workers.dev', expectedCode: 'host_not_allowed' },
    { input: 'https://frameforge-api.arafathussain480.workers.dev.evil.com', expectedCode: 'host_not_allowed' },
    { input: 'https://attacker.example.com', expectedCode: 'host_not_allowed' },
  ];

  const adapter = new CloudflareWorkerAdapter();

  for (const { input, expectedCode } of rejectedCases) {
    const validated = validateWorkerBaseUrl(input);
    assert.equal(validated.url, null, `URL should be rejected: ${input}`);
    assert.equal(validated.reasonCode, expectedCode, `Unexpected reasonCode for ${input}: ${validated.reasonCode}`);
    assert.ok(validated.reasonMessage, `Expected safe reasonMessage for ${input}`);

    await withEnv(
      {
        CLOUDFLARE_WORKER_URL: input,
        CLOUDFLARE_WORKER_API_KEY: SHARED_API_KEY,
        CLOUDFLARE_WORKER_ALLOWED_HOSTS: undefined,
      },
      async () => {
        const env = readCloudflareEnv();
        assert.equal(env.baseUrl, null);
        assert.equal(env.urlRejected, true);
        assert.equal(env.rejectionCode, expectedCode);

        const cfg = adapter.getConfiguration();
        assert.equal(cfg.configured, false);
        assert.equal(cfg.targetLabel, null);
        assert.equal(cfg.notes, validated.reasonMessage);
        assert.ok(!JSON.stringify(cfg).includes(SHARED_API_KEY));
        assert.ok(!JSON.stringify(cfg).includes(input), `Raw rejected URL must not leak in config: ${input}`);

        const health = await adapter.checkCloudflareHealth();
        assert.equal(health.status, 'configuration_incomplete');
        assert.equal(health.reachable, false);
        assert.equal(health.message, validated.reasonMessage);
        assert.ok(!JSON.stringify(health).includes(SHARED_API_KEY));
        assert.ok(!JSON.stringify(health).includes(input), `Raw rejected URL must not leak in health: ${input}`);
      },
    );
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

test('Safe Cloudflare diagnostics report only 4 boolean flags and normalize quoted/BOM keys without weakening 16-char minimum', async () => {
  const bridgeFetch: typeof fetch = async (input, init) =>
    handleWorkerRequest(new Request(input, init), WORKER_ENV);
  const adapter = new CloudflareWorkerAdapter(bridgeFetch);

  // Quoted + zero-width key >= 16 chars normalizes cleanly and passes Worker Bearer auth
  await withEnv(
    {
      WORKER_PROVIDER: 'cloudflare',
      CLOUDFLARE_WORKER_URL: WORKER_URL,
      CLOUDFLARE_WORKER_API_KEY: `"\u200b${SHARED_API_KEY}\uFEFF"`,
    },
    async () => {
      const diag = adapter.getSafeDiagnostics();
      assert.deepEqual(diag, {
        configured: true,
        lengthValid: true,
        workerUrlValid: true,
        providerSelected: true,
      });
      const h = await adapter.checkCloudflareHealth();
      assert.equal(h.status, 'connected');
      assert.deepEqual(h.diagnostics, diag);
      const dispatch = await adapter.dispatchEngineTest(makeJob(), 'probe-only');
      assert.notEqual(dispatch.errorCode, 'worker_not_configured');
      assert.notEqual(dispatch.errorCode, 'insufficient_permissions');
      assert.ok(!JSON.stringify(h).includes(SHARED_API_KEY));
    },
  );

  // Quoted 14-char key (< 16 after unquoting!) must STILL fail lengthValid
  await withEnv(
    {
      WORKER_PROVIDER: 'github-actions',
      CLOUDFLARE_WORKER_URL: WORKER_URL,
      CLOUDFLARE_WORKER_API_KEY: '"short_14_chars"',
    },
    async () => {
      const diag = adapter.getSafeDiagnostics();
      assert.deepEqual(diag, {
        configured: false,
        lengthValid: false,
        workerUrlValid: true,
        providerSelected: false,
      });
      const h = await adapter.checkCloudflareHealth();
      assert.equal(h.status, 'configuration_incomplete');
      assert.deepEqual(h.diagnostics, diag);
      assert.ok(!JSON.stringify(h).includes('short_14_chars'));
    },
  );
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
