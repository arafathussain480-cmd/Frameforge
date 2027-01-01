import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import {
  SENSENOVA_DEFAULT_IMAGE_MODEL,
  SenseNovaArtworkError,
  SenseNovaArtworkProvider,
  normalizeSenseNovaBaseUrl,
  redactSenseNovaSecrets,
} from '../server/engines/cartoon2d/artwork/sensenovaArtworkProvider.ts';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makePng(width: number, height: number, alpha: number): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const rowLen = 1 + width * 4;
  const raw = Buffer.alloc(rowLen * height);
  for (let y = 0; y < height; y += 1) {
    const base = y * rowLen;
    raw[base] = 0; // filter none
    for (let x = 0; x < width; x += 1) {
      raw[base + 1 + x * 4] = 40;
      raw[base + 2 + x * 4] = 120;
      raw[base + 3 + x * 4] = 180;
      raw[base + 4 + x * 4] = alpha;
    }
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

const VALID_OPAQUE_PNG = makePng(32, 32, 255);
const VALID_TRANSPARENT_PNG = makePng(32, 32, 0);
const SECRET_KEY = 'sk-test-secret-sensenova-9876543210';

const BASE_ENV = {
  SENSENOVA_ENABLE: 'true',
  SENSENOVA_ZERO_COST_CONFIRMED: 'true',
  SENSENOVA_API_KEY: SECRET_KEY,
  SENSENOVA_REGION: 'international',
} as NodeJS.ProcessEnv;

async function main() {
  // 1. Regional base URL normalization (.ai vs .cn vs custom override vs pasted full path)
  assert.deepEqual(normalizeSenseNovaBaseUrl('https://token.sensenova.ai'), {
    baseUrl: 'https://token.sensenova.ai/v1',
    region: 'international',
  });
  assert.deepEqual(normalizeSenseNovaBaseUrl('https://token.sensenova.cn/v1/images/generations'), {
    baseUrl: 'https://token.sensenova.cn/v1',
    region: 'mainland_china',
  });
  assert.deepEqual(normalizeSenseNovaBaseUrl('https://api.sensenova.cn/v1/chat/completions'), {
    baseUrl: 'https://api.sensenova.cn/v1',
    region: 'mainland_china',
  });
  assert.throws(
    () => normalizeSenseNovaBaseUrl('http://token.sensenova.ai/v1'),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'not_configured',
  );
  assert.throws(
    () => normalizeSenseNovaBaseUrl('https://token.sensenova.ai/v1?api_key=abc'),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'not_configured',
  );
  assert.throws(
    () => normalizeSenseNovaBaseUrl('https://evil.example.com/v1'),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'not_configured',
  );
  assert.throws(
    () => normalizeSenseNovaBaseUrl('https://127.0.0.1/v1'),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'not_configured',
  );

  // 2. Zero-cost policy gates fail closed with ZERO HTTP requests
  let zeroGateCalls = 0;
  const countFetch: typeof fetch = async () => {
    zeroGateCalls += 1;
    throw new Error('fetch must not be called when gated');
  };
  await assert.rejects(
    () => new SenseNovaArtworkProvider({ env: {}, fetchImpl: countFetch }).generate({ requestId: 'g1', prompt: 'park' }),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'disabled_by_policy',
  );
  await assert.rejects(
    () =>
      new SenseNovaArtworkProvider({
        env: { SENSENOVA_ENABLE: 'true', SENSENOVA_API_KEY: SECRET_KEY },
        fetchImpl: countFetch,
      }).generate({ requestId: 'g2', prompt: 'park' }),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'zero_cost_unconfirmed',
  );
  await assert.rejects(
    () =>
      new SenseNovaArtworkProvider({
        env: { SENSENOVA_ENABLE: 'true', SENSENOVA_ZERO_COST_CONFIRMED: 'true' },
        fetchImpl: countFetch,
      }).generate({ requestId: 'g3', prompt: 'park' }),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'not_configured',
  );
  assert.equal(zeroGateCalls, 0);

  // 3. Reject chat/text model IDs sent to the image-generation API
  await assert.rejects(
    () =>
      new SenseNovaArtworkProvider({ env: BASE_ENV, fetchImpl: countFetch }).generate({
        requestId: 'chat-reject',
        prompt: 'village scene',
        model: 'sensenova-6.8-flash-lite',
      }),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'invalid_request',
  );
  assert.equal(zeroGateCalls, 0);

  // 4. Exact endpoint, method, auth header, model ID, payload & successful b64_json PNG response
  let seenUrl = '';
  let seenMethod = '';
  let seenAuth = '';
  let seenBody: Record<string, unknown> = {};
  const b64Provider = new SenseNovaArtworkProvider({
    env: BASE_ENV,
    fetchImpl: async (input, init) => {
      seenUrl = String(input);
      seenMethod = init?.method ?? 'GET';
      seenAuth = new Headers(init?.headers).get('authorization') ?? '';
      seenBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ data: [{ b64_json: VALID_TRANSPARENT_PNG.toString('base64') }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const b64Result = await b64Provider.generate({
    requestId: 'ok-b64',
    prompt: 'A quiet Bangladeshi village courtyard at morning',
    size: '1024x1024',
    outputFormat: 'png',
  });
  assert.equal(seenUrl, 'https://token.sensenova.ai/v1/images/generations');
  assert.equal(seenMethod, 'POST');
  assert.equal(seenAuth, `Bearer ${SECRET_KEY}`);
  assert.equal(seenBody.model, SENSENOVA_DEFAULT_IMAGE_MODEL);
  assert.equal(seenBody.n, 1);
  assert.equal(seenBody.size, '1024x1024');
  assert.equal(seenBody.response_format, 'b64_json');
  assert.equal(seenBody.output_format, 'png');
  assert.equal(seenUrl.includes('chat/completions'), false);
  assert.equal(b64Result.responseSource, 'b64_json');
  assert.equal(b64Result.region, 'international');
  assert.equal(b64Result.hasTransparentPixels, true);
  assert.equal(b64Result.validated.width, 32);
  assert.equal(b64Result.costUsd, null);

  // 5. Mainland China region selects .cn and handles URL-based image response safely
  const fetchedUrls: string[] = [];
  const urlProvider = new SenseNovaArtworkProvider({
    env: { ...BASE_ENV, SENSENOVA_REGION: 'mainland_china' },
    fetchImpl: async (input) => {
      const u = String(input);
      fetchedUrls.push(u);
      if (u.endsWith('/images/generations')) {
        return new Response(
          JSON.stringify({ data: [{ url: 'https://cdn.sensenova.cn/out/img.png?sig=signed-url-secret-123' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(new Uint8Array(VALID_OPAQUE_PNG), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    },
  });
  const urlResult = await urlProvider.generate({
    requestId: 'ok-url',
    prompt: 'Sunrise river with wooden boat',
    responseFormat: 'url',
  });
  assert.equal(fetchedUrls[0], 'https://token.sensenova.cn/v1/images/generations');
  assert.equal(urlResult.region, 'mainland_china');
  assert.equal(urlResult.responseSource, 'url');
  assert.equal(urlResult.hasTransparentPixels, false);
  assert.equal(urlResult.validated.height, 32);

  // 6. Reject private/SSRF image URLs returned by API
  await assert.rejects(
    () =>
      new SenseNovaArtworkProvider({
        env: BASE_ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ data: [{ url: 'http://169.254.169.254/latest/meta-data/' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      }).generate({ requestId: 'ssrf-url', prompt: 'test', responseFormat: 'url' }),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'invalid_image',
  );

  // 7. Distinct 401, 403, 404 (model vs route), 429, 5xx errors — with secret redaction & SINGLE POST attempt
  const cases: Array<{
    status: number;
    body: string;
    expectedCode: SenseNovaArtworkError['code'];
    match: RegExp;
  }> = [
    { status: 401, body: `{"error":{"message":"Invalid key ${SECRET_KEY}"}}`, expectedCode: 'auth_failed', match: /401 Unauthorized/ },
    { status: 403, body: '{"error":{"message":"Access denied for plan"}}', expectedCode: 'permission_denied', match: /403 Forbidden/ },
    { status: 404, body: '{"error":{"message":"model sensenova-u1.6-lite not found"}}', expectedCode: 'endpoint_or_model_not_found', match: /404 Not Found.*not available/ },
    { status: 404, body: '{"error":{"message":"route missing"}}', expectedCode: 'endpoint_or_model_not_found', match: /404 Not Found.*endpoint/ },
    { status: 429, body: '{"error":{"message":"Free quota exhausted"}}', expectedCode: 'quota_exhausted', match: /429.*without paid fallback/ },
    { status: 503, body: '{"error":{"message":"Upstream busy"}}', expectedCode: 'provider_failed', match: /503.*not retried automatically/ },
  ];

  for (const c of cases) {
    let attempts = 0;
    const errProvider = new SenseNovaArtworkProvider({
      env: BASE_ENV,
      fetchImpl: async () => {
        attempts += 1;
        return new Response(c.body, { status: c.status, headers: { 'content-type': 'application/json' } });
      },
    });
    await assert.rejects(
      () => errProvider.generate({ requestId: `err-${c.status}`, prompt: 'test' }),
      (e: unknown) => {
        assert.ok(e instanceof SenseNovaArtworkError);
        assert.equal(e.code, c.expectedCode);
        assert.equal(e.options.httpStatus, c.status);
        assert.match(e.message, c.match);
        assert.equal(e.message.includes(SECRET_KEY), false, 'API key must NEVER appear in error messages');
        return true;
      },
    );
    assert.equal(attempts, 1, `POST /images/generations must NOT auto-retry on HTTP ${c.status}`);
  }

  // 8. Timeout and invalid/empty response handling (single attempt)
  let timeoutAttempts = 0;
  await assert.rejects(
    () =>
      new SenseNovaArtworkProvider({
        env: BASE_ENV,
        timeoutMs: 25,
        fetchImpl: async () => {
          timeoutAttempts += 1;
          const err = new Error('The operation was aborted due to timeout');
          err.name = 'TimeoutError';
          throw err;
        },
      }).generate({ requestId: 'timeout-1', prompt: 'test' }),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'timeout',
  );
  assert.equal(timeoutAttempts, 1);

  await assert.rejects(
    () =>
      new SenseNovaArtworkProvider({
        env: BASE_ENV,
        fetchImpl: async () => new Response('{"data":[]}', { status: 200 }),
      }).generate({ requestId: 'empty-1', prompt: 'test' }),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'invalid_response',
  );

  await assert.rejects(
    () =>
      new SenseNovaArtworkProvider({
        env: BASE_ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('<svg></svg>').toString('base64') }] }), {
            status: 200,
          }),
      }).generate({ requestId: 'svg-reject', prompt: 'test' }),
    (e: unknown) => e instanceof SenseNovaArtworkError && e.code === 'invalid_image',
  );

  // 9. GET /models non-billing probe checks listed model IDs and works even while generation is disabled
  const listProvider = new SenseNovaArtworkProvider({
    env: { SENSENOVA_API_KEY: SECRET_KEY, SENSENOVA_REGION: 'international' },
    fetchImpl: async (input, init) => {
      assert.equal(String(input), 'https://token.sensenova.ai/v1/models');
      assert.equal(init?.method ?? 'GET', 'GET');
      return new Response(
        JSON.stringify({ data: [{ id: 'sensenova-6.8-flash-lite' }, { id: 'sensenova-u1.6-lite' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  const listRes = await listProvider.listModels('sensenova-u1.6-lite');
  assert.equal(listRes.targetModelListed, true);
  assert.equal(listRes.region, 'international');

  // 10. Secret redaction helper scrubs keys, Bearer headers, and signed URL params
  const scrubbed = redactSenseNovaSecrets(
    `Bearer ${SECRET_KEY} https://cdn.sensenova.cn/a.png?X-Amz-Signature=deadbeef&sig=cafebabe`,
    [SECRET_KEY],
  );
  assert.equal(scrubbed.includes(SECRET_KEY), false);
  assert.equal(scrubbed.includes('deadbeef'), false);
  assert.equal(scrubbed.includes('cafebabe'), false);

  console.log(
    'PASS: SenseNova regional URLs, endpoint/method separation, zero-cost fail-closed gates, b64/url validation, SSRF rejection, 401/403/404/429/5xx/timeout handling, single-attempt POST guard, and secret redaction passed.',
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
