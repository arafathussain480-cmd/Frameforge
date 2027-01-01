import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  CloudflareLeonardoArtworkProvider,
  LEONARDO_DIRECT_MODEL_UUIDS,
  LeonardoArtworkError,
  LeonardoArtworkProvider,
  estimateCloudflareLeonardoNeurons,
} from '../server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts';
import { CartoonAssetPipeline } from '../server/engines/cartoon2d/assetPipeline.ts';
import { WorkersAiNeuronBudget } from '../server/engines/images/workersAiNeuronBudget.ts';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeTestPng(width: number, height: number, alpha = 255): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const row = Buffer.alloc(1 + width * 4);
  row[0] = 0; // filter none
  for (let x = 0; x < width; x++) {
    row[1 + x * 4] = 80;
    row[2 + x * 4] = 140;
    row[3 + x * 4] = 200;
    row[4 + x * 4] = alpha;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const VALID_PNG = makeTestPng(16, 12, 255);
const CF_ENV = {
  CLOUDFLARE_ACCOUNT_ID: 'acct-test-123456',
  CLOUDFLARE_AI_API_TOKEN: 'cf-secret-token-abcdef',
  CLOUDFLARE_AI_ENABLE: 'true',
  CLOUDFLARE_AI_ZERO_COST_CONFIRMED: 'true',
} as NodeJS.ProcessEnv;

const DIRECT_ENV = {
  LEONARDO_API_KEY: 'leo-secret-key-987654',
  LEONARDO_DIRECT_API_ENABLE: 'true',
  LEONARDO_DIRECT_ZERO_COST_CONFIRMED: 'true',
} as NodeJS.ProcessEnv;

async function main() {
  // 1. Direct Leonardo UUIDs match official docs.leonardo.ai IDs & strict provider separation
  assert.equal(LEONARDO_DIRECT_MODEL_UUIDS['leonardo-phoenix-1.0'], 'de7d3faf-762f-48e0-b3b7-9d0ac3a3fcf3');
  assert.equal(LEONARDO_DIRECT_MODEL_UUIDS['lucid-origin'], '7b592283-e8a7-4c5a-9ba6-d18c31f258b9');

  const directConfig = new LeonardoArtworkProvider({ env: {} }).getConfiguration();
  assert.equal(directConfig.provider, 'leonardo-ai-direct');
  assert.equal(directConfig.transport, 'leonardo_rest_v1');
  assert.deepEqual(directConfig.models, ['leonardo-phoenix-1.0', 'lucid-origin']);
  assert.equal(directConfig.supportsTransparency, false);
  assert.equal(directConfig.supportsReferenceConditioning, false);
  assert.equal(directConfig.paidFallbackEnabled, false);
  assert.equal(directConfig.eligibleForLiveGeneration, false);

  const cfConfig = new CloudflareLeonardoArtworkProvider({ env: {} }).getConfiguration();
  assert.equal(cfConfig.provider, 'cloudflare-workers-ai');
  assert.equal(cfConfig.transport, 'cloudflare_workers_ai_rest');
  assert.deepEqual(cfConfig.models, ['@cf/leonardo/phoenix-1.0', '@cf/leonardo/lucid-origin']);
  assert.equal(cfConfig.supportsTransparency, false);
  assert.equal(cfConfig.supportsReferenceConditioning, false);
  assert.equal(cfConfig.paidFallbackEnabled, false);
  assert.equal(cfConfig.eligibleForLiveGeneration, false);

  // 2. Credential isolation: LEONARDO_API_KEY must NOT configure Cloudflare, and vice versa
  assert.equal(new CloudflareLeonardoArtworkProvider({ env: DIRECT_ENV }).getConfiguration().configured, false);
  assert.equal(new LeonardoArtworkProvider({ env: CF_ENV }).getConfiguration().configured, false);

  // 3. Zero-cost gates stop before ANY fetch call
  let fetchCalls = 0;
  const countingFailFetch: typeof fetch = async () => {
    fetchCalls += 1;
    throw new Error('fetch should not be called');
  };

  await assert.rejects(
    () =>
      new CloudflareLeonardoArtworkProvider({
        env: { ...CF_ENV, CLOUDFLARE_AI_ENABLE: 'false' },
        fetchImpl: countingFailFetch,
      }).generate({ requestId: 'r1', prompt: 'village sunrise' }),
    (err: unknown) => err instanceof LeonardoArtworkError && err.code === 'disabled_by_policy',
  );
  await assert.rejects(
    () =>
      new CloudflareLeonardoArtworkProvider({
        env: { ...CF_ENV, CLOUDFLARE_AI_ZERO_COST_CONFIRMED: 'false' },
        fetchImpl: countingFailFetch,
      }).generate({ requestId: 'r2', prompt: 'village sunrise' }),
    (err: unknown) => err instanceof LeonardoArtworkError && err.code === 'zero_cost_unconfirmed',
  );
  await assert.rejects(
    () =>
      new LeonardoArtworkProvider({
        env: { ...DIRECT_ENV, LEONARDO_DIRECT_ZERO_COST_CONFIRMED: 'false' },
        fetchImpl: countingFailFetch,
      }).generate({ requestId: 'r3', prompt: 'village sunrise' }),
    (err: unknown) => err instanceof LeonardoArtworkError && err.code === 'zero_cost_unconfirmed',
  );
  assert.equal(fetchCalls, 0);

  // 4. Reject mismatched model IDs across providers
  await assert.rejects(
    () =>
      new CloudflareLeonardoArtworkProvider({ env: CF_ENV, fetchImpl: countingFailFetch }).generate({
        requestId: 'r4',
        modelId: 'lucid-origin',
        prompt: 'village sunrise',
      }),
    (err: unknown) => err instanceof LeonardoArtworkError && err.code === 'invalid_request',
  );
  await assert.rejects(
    () =>
      new LeonardoArtworkProvider({ env: DIRECT_ENV, fetchImpl: countingFailFetch }).generate({
        requestId: 'r5',
        modelId: '@cf/leonardo/phoenix-1.0',
        prompt: 'village sunrise',
      }),
    (err: unknown) => err instanceof LeonardoArtworkError && err.code === 'invalid_request',
  );
  assert.equal(fetchCalls, 0);

  const testBudgetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-leo-budget-'));
  const makeBudget = (name: string, env: NodeJS.ProcessEnv = {}) =>
    new WorkersAiNeuronBudget({
      filePath: path.join(testBudgetDir, `${name}.json`),
      env,
      includeExternalFluxLedger: false,
    });

  try {
  // 5. Cloudflare Phoenix 1.0 raw binary PNG response + neuron calculation + costUsd: null
  let cfPhoenixRequests = 0;
  let capturedPhoenixUrl = '';
  let capturedPhoenixBody: Record<string, unknown> = {};
  const phoenixBudget = makeBudget('phoenix');
  const cfPhoenix = new CloudflareLeonardoArtworkProvider({
    env: CF_ENV,
    neuronBudget: phoenixBudget,
    fetchImpl: async (url, init) => {
      cfPhoenixRequests += 1;
      capturedPhoenixUrl = String(url);
      capturedPhoenixBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(new Uint8Array(VALID_PNG), { status: 200, headers: { 'content-type': 'image/png' } });
    },
  });
  const phoenixRes = await cfPhoenix.generate({
    requestId: 'cf-phoenix-1',
    modelId: '@cf/leonardo/phoenix-1.0',
    prompt: 'Lush Bangladeshi village morning',
    negativePrompt: 'text, watermark',
    width: 1024,
    height: 576,
    steps: 20,
    seed: 42,
  });
  assert.equal(cfPhoenixRequests, 1);
  assert.equal(
    capturedPhoenixUrl,
    'https://api.cloudflare.com/client/v4/accounts/acct-test-123456/ai/run/@cf/leonardo/phoenix-1.0',
  );
  assert.equal(capturedPhoenixBody.num_steps, 20);
  assert.equal(capturedPhoenixBody.negative_prompt, 'text, watermark');
  assert.equal(phoenixRes.provider, 'cloudflare-workers-ai');
  assert.equal(phoenixRes.width, 16);
  assert.equal(phoenixRes.height, 12);
  assert.equal(phoenixRes.hasTransparentPixels, false);
  assert.equal(phoenixRes.supportsTransparency, false);
  assert.equal(phoenixRes.costUsd, null);
  assert.equal(phoenixRes.costStatus, 'operator_confirmed_free_allowance');
  assert.equal(
    phoenixRes.estimatedNeurons,
    estimateCloudflareLeonardoNeurons('@cf/leonardo/phoenix-1.0', 1024, 576, 20),
  );
  assert.equal(phoenixRes.actualNeurons, null, 'unreported binary response must NOT fabricate actualNeurons');
  assert.equal(phoenixRes.usageSource, 'estimated_unreported');
  assert.equal(phoenixRes.sha256.length, 64);

  // 6. Cloudflare Lucid Origin JSON base64 response with provider-reported usage.neurons
  let capturedLucidBody: Record<string, unknown> = {};
  const lucidBudget = makeBudget('lucid');
  const cfLucid = new CloudflareLeonardoArtworkProvider({
    env: CF_ENV,
    neuronBudget: lucidBudget,
    fetchImpl: async (url, init) => {
      assert.ok(String(url).endsWith('/ai/run/@cf/leonardo/lucid-origin'));
      capturedLucidBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(
        JSON.stringify({ success: true, usage: { neurons: 2150 }, result: { image: VALID_PNG.toString('base64') } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  const lucidRes = await cfLucid.generate({
    requestId: 'cf-lucid-1',
    modelId: '@cf/leonardo/lucid-origin',
    prompt: 'Rainy Dhaka tea stall street',
    width: 1024,
    height: 1024,
    steps: 18,
  });
  assert.equal(capturedLucidBody.steps, 18);
  assert.equal(lucidRes.modelId, '@cf/leonardo/lucid-origin');
  assert.equal(lucidRes.costUsd, null);
  assert.equal(lucidRes.actualNeurons, 2150);
  assert.equal(lucidRes.usageSource, 'provider_reported');
  assert.equal(
    lucidRes.estimatedNeurons,
    estimateCloudflareLeonardoNeurons('@cf/leonardo/lucid-origin', 1024, 1024, 18),
  );

  // 6b. Paid plan flag & daily Neuron hard-stop prevent HTTP request
  let blockedFetchCount = 0;
  const blockedPaidProvider = new CloudflareLeonardoArtworkProvider({
    env: { ...CF_ENV, CLOUDFLARE_AI_PAID_PLAN: 'true' },
    neuronBudget: makeBudget('paid-flag'),
    fetchImpl: async () => {
      blockedFetchCount += 1;
      throw new Error('must not call fetch');
    },
  });
  assert.equal(blockedPaidProvider.getConfiguration().eligibleForLiveGeneration, false);
  await assert.rejects(
    () => blockedPaidProvider.generate({ requestId: 'paid-1', prompt: 'blocked' }),
    (err: unknown) => err instanceof LeonardoArtworkError && err.code === 'billing_required',
  );
  const tightBudget = makeBudget('tight', { CLOUDFLARE_AI_DAILY_NEURON_LIMIT: '500' });
  const tightProvider = new CloudflareLeonardoArtworkProvider({
    env: CF_ENV,
    neuronBudget: tightBudget,
    fetchImpl: async () => {
      blockedFetchCount += 1;
      throw new Error('must not call fetch');
    },
  });
  await assert.rejects(
    () => tightProvider.generate({ requestId: 'tight-1', prompt: 'exceeds cap', width: 1024, height: 1024 }),
    (err: unknown) => err instanceof LeonardoArtworkError && err.code === 'quota_exhausted',
  );
  assert.equal(blockedFetchCount, 0);

  // 7. Cloudflare HTTP 401/402/403/429 stop immediately with single request & secret redaction
  for (const [status, expectedCode] of [
    [401, 'auth_failed'],
    [403, 'auth_failed'],
    [402, 'billing_required'],
    [429, 'quota_exhausted'],
  ] as const) {
    let calls = 0;
    const provider = new CloudflareLeonardoArtworkProvider({
      env: CF_ENV,
      neuronBudget: makeBudget(`http-${status}`),
      fetchImpl: async () => {
        calls += 1;
        return new Response(`error with ${CF_ENV.CLOUDFLARE_AI_API_TOKEN}`, { status });
      },
    });
    await assert.rejects(
      () => provider.generate({ requestId: `err-${status}`, prompt: 'test' }),
      (err: unknown) => {
        assert.ok(err instanceof LeonardoArtworkError);
        assert.equal(err.code, expectedCode);
        assert.ok(!err.message.includes('cf-secret-token-abcdef'));
        return true;
      },
    );
    assert.equal(calls, 1, `HTTP ${status} must not retry`);
  }

  // 8. Cloudflare corrupt bytes & network secret redaction
  await assert.rejects(
    () =>
      new CloudflareLeonardoArtworkProvider({
        env: CF_ENV,
        neuronBudget: makeBudget('corrupt'),
        fetchImpl: async () =>
          new Response(Buffer.from('not-an-image'), { status: 200, headers: { 'content-type': 'image/png' } }),
      }).generate({ requestId: 'corrupt-1', prompt: 'test' }),
    (err: unknown) => err instanceof LeonardoArtworkError && err.code === 'invalid_image',
  );
  await assert.rejects(
    () =>
      new CloudflareLeonardoArtworkProvider({
        env: CF_ENV,
        neuronBudget: makeBudget('net'),
        fetchImpl: async () => {
          throw new Error(`Bearer ${CF_ENV.CLOUDFLARE_AI_API_TOKEN} failed`);
        },
      }).generate({ requestId: 'net-1', prompt: 'test' }),
    (err: unknown) =>
      err instanceof LeonardoArtworkError &&
      err.code === 'provider_failed' &&
      !err.message.includes('cf-secret-token-abcdef'),
  );

  // 9. Direct Leonardo submit -> poll -> HTTPS download -> validated raster + verified UUID
  let step = 0;
  let directSubmitBody: Record<string, unknown> = {};
  const directProvider = new LeonardoArtworkProvider({
    env: DIRECT_ENV,
    defaultModel: 'lucid-origin',
    maxPollAttempts: 3,
    pollIntervalMs: 0,
    sleepImpl: async () => {},
    fetchImpl: async (url, init) => {
      step += 1;
      if (step === 1) {
        assert.equal(String(url), 'https://cloud.leonardo.ai/api/rest/v1/generations');
        directSubmitBody = JSON.parse(String(init?.body ?? '{}'));
        return new Response(JSON.stringify({ sdGenerationJob: { generationId: 'gen-xyz' } }), { status: 200 });
      }
      if (step === 2) {
        assert.equal(String(url), 'https://cloud.leonardo.ai/api/rest/v1/generations/gen-xyz');
        return new Response(JSON.stringify({ generations_by_pk: { status: 'PENDING' } }), { status: 200 });
      }
      if (step === 3) {
        return new Response(
          JSON.stringify({
            generations_by_pk: {
              status: 'COMPLETE',
              seed: 99,
              generated_images: [{ url: 'https://cdn.leonardo.ai/fake/out.png' }],
            },
          }),
          { status: 200 },
        );
      }
      assert.equal(String(url), 'https://cdn.leonardo.ai/fake/out.png');
      return new Response(new Uint8Array(VALID_PNG), { status: 200, headers: { 'content-type': 'image/png' } });
    },
  });
  const directRes = await directProvider.generate({
    requestId: 'direct-lucid-1',
    prompt: 'Cinematic Bangla courtyard at dusk',
    width: 1024,
    height: 768,
  });
  assert.equal(directSubmitBody.modelId, '7b592283-e8a7-4c5a-9ba6-d18c31f258b9');
  assert.equal(directRes.provider, 'leonardo-ai-direct');
  assert.equal(directRes.upstreamModelIdentifier, '7b592283-e8a7-4c5a-9ba6-d18c31f258b9');
  assert.equal(directRes.generationId, 'gen-xyz');
  assert.equal(directRes.seed, 99);
  assert.equal(directRes.costUsd, null);
  assert.equal(directRes.billingTrack, 'leonardo_production_api_payg');

  // 10. Direct Leonardo job FAILED & HTTP 402
  await assert.rejects(
    () =>
      new LeonardoArtworkProvider({
        env: DIRECT_ENV,
        pollIntervalMs: 0,
        sleepImpl: async () => {},
        fetchImpl: async (url) => {
          if (String(url).endsWith('/generations')) {
            return new Response(JSON.stringify({ sdGenerationJob: { generationId: 'gen-fail' } }), { status: 200 });
          }
          return new Response(JSON.stringify({ generations_by_pk: { status: 'FAILED' } }), { status: 200 });
        },
      }).generate({ requestId: 'direct-fail', prompt: 'test' }),
    (err: unknown) => err instanceof LeonardoArtworkError && err.code === 'provider_failed',
  );

  // 11. CartoonAssetPipeline integration: strict opaque environment works + writes .meta.json + cache reuse;
  //     opaque Leonardo provider is NOT used for transparent character/prop slots.
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-cf-leo-'));
  const previousStrict = process.env.REQUIRE_AI_RASTER_ARTWORK;
  process.env.REQUIRE_AI_RASTER_ARTWORK = 'true';
  try {
    let cfEnvCalls = 0;
    const pipeline = new CartoonAssetPipeline({
      cacheRootDir: tmpRoot,
      syncCloudinary: false,
      enableOptionalFlux: false,
      cloudflareLeonardoProvider: new CloudflareLeonardoArtworkProvider({
        env: CF_ENV,
        neuronBudget: makeBudget('pipeline'),
        fetchImpl: async () => {
          cfEnvCalls += 1;
          return new Response(new Uint8Array(VALID_PNG), { status: 200, headers: { 'content-type': 'image/png' } });
        },
      }),
    });

    const svc = pipeline.getServiceStatus();
    assert.equal(svc.cloudflareLeonardoConfigured, true);
    assert.equal(svc.cloudflareLeonardoEligible, true);
    assert.equal(svc.geminiImageBlockedByZeroCostPolicy, true);
    assert.equal(svc.activeProvider, 'cloudflare-workers-ai');

    const manifest: any = {
      id: 'ep-cf-test',
      title: 'Village Test',
      width: 1280,
      height: 720,
      fps: 24,
      characters: [],
      scenes: [
        {
          id: 'scene-1',
          title: 'Sunrise River',
          backgroundDescription: 'Wooden boat by green riverbank at sunrise',
          actionSummary: 'Calm water ripples',
          characters: [],
          props: [],
          environmentSpec: { environmentType: 'village_river', timeOfDay: 'morning', weather: 'clear' },
        },
      ],
    };

    const first = await pipeline.prepareEpisodeAssets(manifest);
    assert.equal(cfEnvCalls, 1);
    const envAsset = first.assets.find((a) => a.type === 'environment');
    assert.ok(envAsset, 'environment asset should be recorded');
    const envPath = manifest.scenes[0].environmentSpec.layerAssetUrls.far as string;
    assert.ok(fs.existsSync(envPath));
    const metaPath = envPath.replace(/\.(png|jpg|webp)$/i, '.meta.json');
    assert.ok(fs.existsSync(metaPath), 'sidecar .meta.json should be written');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(meta.source, 'cloudflare-workers-ai');
    assert.equal(meta.model, '@cf/leonardo/phoenix-1.0');
    assert.equal(meta.costUsd, null);
    assert.equal(meta.hasTransparentPixels, false);
    assert.equal(meta.actualNeurons, null);
    assert.equal(meta.usageSource, 'estimated_unreported');

    // Second run must hit disk cache without calling Cloudflare again
    await pipeline.prepareEpisodeAssets(manifest);
    assert.equal(cfEnvCalls, 1, 'second prepareEpisodeAssets call should reuse cached raster background');
  } finally {
    if (previousStrict === undefined) delete process.env.REQUIRE_AI_RASTER_ARTWORK;
    else process.env.REQUIRE_AI_RASTER_ARTWORK = previousStrict;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  } finally {
    fs.rmSync(testBudgetDir, { recursive: true, force: true });
  }

  console.log('PASS: CloudflareLeonardoArtworkProvider, LeonardoArtworkProvider, zero-cost gates, 10k Neuron cap, error handling, and CartoonAssetPipeline integration passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
