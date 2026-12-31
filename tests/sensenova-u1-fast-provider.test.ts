import test from 'node:test';
import assert from 'node:assert/strict';
import { SenseNovaU1FastArtworkProvider, SenseNovaU1FastArtworkProviderError } from '../server/engines/cartoon2d/artwork/senseNovaU1FastArtworkProvider.ts';

function png1024(): Buffer {
  const data = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(data, 0);
  data.write('IHDR', 12, 'ascii');
  data.writeUInt32BE(1024, 16);
  data.writeUInt32BE(1024, 20);
  return data;
}

const request = {
  requestId: 'u1-fast-test',
  kind: 'environment_background' as const,
  prompt: 'Cinematic 2D cartoon rural Bangladesh village environment',
  width: 1024,
  height: 1024,
};

test('U1 Fast is disabled unless explicit opt-in and zero-cost confirmation are supplied', async () => {
  const provider = new SenseNovaU1FastArtworkProvider({ apiKey: 'test-key' });
  await assert.rejects(provider.generate(request), (error: unknown) =>
    error instanceof SenseNovaU1FastArtworkProviderError && error.code === 'not_configured');
});

test('U1 Fast rejects reference images because conditioning is unverified', async () => {
  const provider = new SenseNovaU1FastArtworkProvider({
    apiKey: 'test-key', enabled: true, zeroCostConfirmed: true,
  });
  await assert.rejects(provider.generate({ ...request, referenceImageUrl: 'https://example.com/reference.png' }),
    (error: unknown) => error instanceof SenseNovaU1FastArtworkProviderError && error.code === 'invalid_request');
});

test('U1 Fast posts to the image-generation endpoint and validates returned raster bytes', async () => {
  const originalFetch = globalThis.fetch;
  let calledUrl = '';
  let sentBody: any;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calledUrl = String(input);
    sentBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({
      data: [{ b64_json: png1024().toString('base64') }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const provider = new SenseNovaU1FastArtworkProvider({
      apiKey: 'test-key',
      baseUrl: 'https://token.sensenova.cn/v1',
      enabled: true,
      zeroCostConfirmed: true,
    });
    const result = await provider.generate(request);
    assert.equal(calledUrl, 'https://token.sensenova.cn/v1/images/generations');
    assert.equal(sentBody.model, 'sensenova-u1-fast');
    assert.equal(result.modelId, 'sensenova-u1-fast');
    assert.equal(result.width, 1024);
    assert.equal(result.height, 1024);
    assert.equal(result.contentType, 'image/png');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('U1 Fast stops on quota errors without retrying a paid route', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: { message: 'quota exceeded' } }), { status: 429 });
  }) as typeof fetch;
  try {
    const provider = new SenseNovaU1FastArtworkProvider({
      apiKey: 'test-key', enabled: true, zeroCostConfirmed: true,
    });
    await assert.rejects(provider.generate(request), (error: unknown) =>
      error instanceof SenseNovaU1FastArtworkProviderError && error.code === 'quota_exhausted');
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
