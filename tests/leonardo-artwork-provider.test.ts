import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LeonardoArtworkProvider,
  LeonardoArtworkProviderError,
} from '../server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts';

const request = { requestId: 'leonardo-test-1', prompt: 'A hand-painted 2D village background' };

function provider() {
  return new LeonardoArtworkProvider({
    accountId: 'test-account',
    apiToken: 'test-token',
    enabled: true,
    zeroCostConfirmed: true,
    timeoutMs: 5_000,
  });
}

function minimalPng(width = 1024, height = 1024) {
  const bytes = Buffer.alloc(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

test('provider is disabled unless both explicit policy flags are enabled', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    throw new Error('network must not be called');
  }) as typeof fetch;
  try {
    const instance = new LeonardoArtworkProvider({
      accountId: 'test-account',
      apiToken: 'test-token',
      enabled: true,
      zeroCostConfirmed: false,
    });
    assert.equal(instance.getConfiguration().configured, false);
    await assert.rejects(
      instance.generate(request),
      (error: unknown) => error instanceof LeonardoArtworkProviderError && error.code === 'not_configured',
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('quota and billing responses stop without trying the fallback model', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(JSON.stringify({ success: false }), { status: 429 });
  }) as typeof fetch;
  try {
    await assert.rejects(
      provider().generate(request),
      (error: unknown) => error instanceof LeonardoArtworkProviderError && error.code === 'quota_exhausted',
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('temporary primary failure may use the configured secondary model and validates image bytes', async () => {
  const originalFetch = globalThis.fetch;
  const models: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    models.push(url.slice(url.lastIndexOf('/') + 1));
    if (models.length === 1) return new Response('temporarily unavailable', { status: 503 });
    return new Response(minimalPng(), { status: 200, headers: { 'content-type': 'image/png' } });
  }) as typeof fetch;
  try {
    const result = await provider().generate(request);
    assert.equal(result.status, 'completed');
    assert.equal(result.provider, 'cloudflare-workers-ai');
    assert.equal(result.model, '@cf/leonardo/lucid-origin');
    assert.equal(result.width, 1024);
    assert.equal(result.height, 1024);
    assert.match(result.sha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(models, ['@cf/leonardo/phoenix-1.0', '@cf/leonardo/lucid-origin']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('invalid dimensions are rejected before any provider request', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(null, { status: 500 });
  }) as typeof fetch;
  try {
    await assert.rejects(
      provider().generate({ ...request, width: 1000 }),
      (error: unknown) => error instanceof LeonardoArtworkProviderError && error.code === 'invalid_request',
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
