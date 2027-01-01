import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {
  HostedRasterArtworkProviderError,
  isTerminalHostedRasterError,
} from '../server/engines/cartoon2d/artwork/hostedRasterArtworkProvider.ts';

test('quota exhaustion is terminal across models sharing one account', () => {
  assert.equal(
    isTerminalHostedRasterError(new HostedRasterArtworkProviderError('quota exhausted', 'quota_exhausted', 'cloudflare-workers-ai')),
    true,
  );
});

test('billing blocks and missing configuration are terminal', () => {
  assert.equal(isTerminalHostedRasterError(new HostedRasterArtworkProviderError('billing blocked', 'billing_blocked')), true);
  assert.equal(isTerminalHostedRasterError(new HostedRasterArtworkProviderError('not configured', 'not_configured')), true);
});

test('provider outages and rejections are not classified as quota-terminal', () => {
  assert.equal(isTerminalHostedRasterError(new HostedRasterArtworkProviderError('temporary outage', 'provider_unavailable')), false);
  assert.equal(isTerminalHostedRasterError(new HostedRasterArtworkProviderError('request rejected', 'provider_rejected')), false);
});

test('unknown errors are not treated as hosted-provider policy errors', () => {
  assert.equal(isTerminalHostedRasterError(new Error('unexpected')), false);
});

import { LeonardoArtworkProvider } from '../server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts';

test('Cloudflare adapter declares reference conditioning unsupported until verified', () => {
  const provider = new LeonardoArtworkProvider({ enabled: false, zeroCostConfirmed: false });
  assert.deepEqual(provider.getCapabilities(), { referenceImageConditioning: false });
});

test('Cloudflare adapter rejects reference URLs rather than silently ignoring identity conditioning', async () => {
  const provider = new LeonardoArtworkProvider({ enabled: false, zeroCostConfirmed: false });
  await assert.rejects(
    provider.generate({ requestId: 'reference-check', kind: 'character_part', prompt: 'test', referenceImageUrl: 'https://example.com/master.png' }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'invalid_request',
  );
});

test('Cloudflare adapter never auto-falls back between billable models', () => {
  const source = fs.readFileSync('server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts', 'utf8');
  assert.match(source, /Never auto-fallback to Lucid/);
  assert.match(source, /return this\.runModel\(this\.primaryModel, input\)/);
  assert.doesNotMatch(source, /runModel\(this\.fallbackModel/);
});

test('production orchestration does not construct or configure an SDXL/GPU artwork worker', () => {
  const source = fs.readFileSync('server/orchestration/pipelineEngine.ts', 'utf8');
  assert.doesNotMatch(source, /SdxlArtworkProvider|SDXL_WORKER_URL|SDXL_WORKER_TOKEN|sdxlArtworkProvider/);
});

test('Rig V2 artwork policy is provider-neutral and fail-closed by default', () => {
  const source = fs.readFileSync('server/engines/cartoon2d/assetPipeline.ts', 'utf8');
  assert.match(source, /REQUIRE_HOSTED_RASTER_ARTWORK/);
  assert.doesNotMatch(source, /REQUIRE_SDXL_ARTWORK/);
});


test('cartoon asset pipeline contains no SDXL or GPU worker implementation', () => {
  const source = fs.readFileSync('server/engines/cartoon2d/assetPipeline.ts', 'utf8');
  assert.doesNotMatch(source, /SDXL|sdxl|SdxlArtworkProvider|ComfyUI|Colab|GPU worker/i);
  assert.doesNotMatch(source, /sdxlArtworkProvider/);
});

test('legacy SDXL provider module is deleted', () => {
  assert.equal(fs.existsSync('server/engines/cartoon2d/artwork/sdxlArtworkProvider.ts'), false);
});

test('missing hosted raster assets fail closed without legacy artwork fallback', () => {
  const source = fs.readFileSync('server/engines/cartoon2d/assetPipeline.ts', 'utf8');
  assert.match(source, /REQUIRE_HOSTED_RASTER_ARTWORK/);
  assert.match(source, /Hosted raster environment artwork is unavailable/);
  assert.match(source, /Hosted raster prop artwork is unavailable/);
});


test('episode render runner has no local GPU artwork worker wiring', () => {
  const source = fs.readFileSync('worker/render_episode.sh', 'utf8');
  assert.doesNotMatch(source, /SDXL|ComfyUI|Colab|Kaggle|GPU worker|sdxlArtworkProvider/i);
});

test('voice GPU support remains present and separate from cartoon artwork removal', () => {
  assert.equal(fs.existsSync('scripts/voice/deploy_notebook_gpu.py'), true);
  assert.equal(fs.existsSync('server/engines/voice/gpuManager.ts'), true);
});

import { AIHordeArtworkProvider } from '../server/engines/cartoon2d/artwork/aiHordeArtworkProvider.ts';
import { QuotaFallbackArtworkProvider } from '../server/engines/cartoon2d/artwork/quotaFallbackArtworkProvider.ts';

test('AI Horde remains opt-in and does not require a paid API key', () => {
  const provider = new AIHordeArtworkProvider({ enabled: false });
  const config = provider.getConfiguration();
  assert.equal(config.configured, false);
  assert.equal(config.anonymousMode, true);
  assert.deepEqual(provider.getCapabilities(), { referenceImageConditioning: false });
});

test('AI Horde refuses reference URLs until identity conditioning is verified', async () => {
  const provider = new AIHordeArtworkProvider({ enabled: true });
  await assert.rejects(
    provider.generate({
      requestId: 'horde-reference-check',
      kind: 'character_part',
      prompt: 'test character part',
      referenceImageUrl: 'https://res.cloudinary.com/example/image/upload/master.png',
    }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'invalid_request',
  );
});

test('quota fallback uses AI Horde only after Cloudflare quota exhaustion', async () => {
  let hordeCalls = 0;
  const cloudflare = {
    getConfiguration: () => ({ configured: true }),
    generate: async () => { throw Object.assign(new Error('quota'), { code: 'quota_exhausted' }); },
  };
  const hordeResult = {
    status: 'completed' as const,
    providerId: 'ai-horde',
    modelId: 'test-model',
    requestId: 'fallback-test',
    data: Buffer.from('png'),
    contentType: 'image/png' as const,
    width: 1024,
    height: 1024,
    sha256: 'test',
  };
  const horde = {
    getConfiguration: () => ({ configured: true }),
    generate: async () => { hordeCalls++; return hordeResult; },
  };
  const provider = new QuotaFallbackArtworkProvider(
    cloudflare as any,
    horde as any,
  );
  const result = await provider.generate({
    requestId: 'fallback-test',
    kind: 'character_reference',
    prompt: 'test',
  });
  assert.equal(result.providerId, 'ai-horde');
  assert.equal(hordeCalls, 1);
});

test('quota fallback does not duplicate generation after transient Cloudflare errors', async () => {
  let hordeCalls = 0;
  const cloudflare = {
    getConfiguration: () => ({ configured: true }),
    generate: async () => { throw Object.assign(new Error('timeout'), { code: 'provider_unavailable' }); },
  };
  const horde = {
    getConfiguration: () => ({ configured: true }),
    generate: async () => { hordeCalls++; throw new Error('must not be called'); },
  };
  const provider = new QuotaFallbackArtworkProvider(cloudflare as any, horde as any);
  await assert.rejects(
    provider.generate({ requestId: 'transient-test', kind: 'character_reference', prompt: 'test' }),
    /timeout/,
  );
  assert.equal(hordeCalls, 0);
});


test('AI Horde adapter downloads its documented image URL response and does not assume base64 WebP', () => {
  const source = fs.readFileSync('server/engines/cartoon2d/artwork/aiHordeArtworkProvider.ts', 'utf8');
  assert.match(source, /fetch\(imageUrl/);
  assert.match(source, /imageResponse\.arrayBuffer\(\)/);
  assert.match(source, /data:image/);
  assert.match(source, /asPng\(imageBytes\)/);
  assert.doesNotMatch(source, /transparent: true/);
});


import { SenseNovaArtworkProvider, SenseNovaArtworkProviderError } from '../server/engines/cartoon2d/artwork/senseNovaArtworkProvider.ts';

test('SenseNova is disabled by default and requires explicit zero-cost confirmation', () => {
  const provider = new SenseNovaArtworkProvider({ apiKey: 'test-key' });
  const config = provider.getConfiguration();
  assert.equal(config.configured, false);
  assert.equal(config.enabled, false);
  assert.equal(config.zeroCostConfirmed, false);
  assert.deepEqual(provider.getCapabilities(), { referenceImageConditioning: true, transparentBackground: false });
  assert.equal(config.transparentBackground, false);
});

test('SenseNova refuses generation unless both explicit policy flags are enabled', async () => {
  const provider = new SenseNovaArtworkProvider({ apiKey: 'test-key', enabled: true, zeroCostConfirmed: false });
  await assert.rejects(
    provider.generate({ requestId: 'sensenova-policy', kind: 'character_reference', prompt: 'test' }),
    (error: unknown) => error instanceof SenseNovaArtworkProviderError && error.code === 'not_configured',
  );
});

test('SenseNova refuses alpha-required requests before making a provider call', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    const provider = new SenseNovaArtworkProvider({
      apiKey: 'test-key',
      enabled: true,
      zeroCostConfirmed: true,
    });
    await assert.rejects(
      provider.generate({
        requestId: 'sensenova-alpha-required',
        kind: 'character_part',
        prompt: 'isolated transparent character part',
        referenceImageUrl: 'https://assets.example.test/master.png',
        requiresTransparentBackground: true,
      }),
      (error: unknown) => error instanceof SenseNovaArtworkProviderError && error.code === 'invalid_request',
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SenseNova reference edit uses the edits endpoint and validates returned PNG bytes', async () => {
  const originalFetch = globalThis.fetch;
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(1024, 16);
  png.writeUInt32BE(1024, 20);
  let requestUrl = '';
  let requestBody: any;
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    requestUrl = String(input);
    requestBody = JSON.parse(String(init?.body ?? '{}'));
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    const provider = new SenseNovaArtworkProvider({
      apiKey: 'test-key',
      enabled: true,
      zeroCostConfirmed: true,
    });
    const result = await provider.generate({
      requestId: 'sensenova-edit-test',
      kind: 'character_expression',
      prompt: 'Preserve the character identity; change only the expression.',
      referenceImageUrl: 'https://assets.example.test/character-master.png',
    });
    assert.equal(requestUrl, 'https://token.sensenova.cn/v1/images/edits');
    assert.equal(requestBody.model, 'sensenova-u1.6-lite');
    assert.deepEqual(requestBody.images, [{ image_url: 'https://assets.example.test/character-master.png' }]);
    assert.equal(requestBody.watermark, false);
    assert.equal(result.providerId, 'sensenova');
    assert.equal(result.contentType, 'image/png');
    assert.equal(result.width, 1024);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SenseNova quota and billing responses fail closed without retrying another provider', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(JSON.stringify({ message: 'quota reached' }), { status: 429 });
  }) as typeof fetch;
  try {
    const provider = new SenseNovaArtworkProvider({ apiKey: 'test-key', enabled: true, zeroCostConfirmed: true });
    await assert.rejects(
      provider.generate({ requestId: 'sensenova-quota', kind: 'environment_background', prompt: 'test' }),
      (error: unknown) => error instanceof SenseNovaArtworkProviderError && error.code === 'quota_exhausted',
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test('SenseNova is wired into the production fallback provider chain', async () => {
  let cloudflareCalls = 0;
  let senseNovaCalls = 0;
  let hordeCalls = 0;
  const result = {
    status: 'completed' as const,
    providerId: 'sensenova',
    modelId: 'sensenova-u1.6-lite',
    requestId: 'sensenova-chain',
    data: Buffer.from('image'),
    contentType: 'image/png' as const,
    width: 1024,
    height: 1024,
    sha256: 'test',
  };
  const cloudflare = {
    getConfiguration: () => ({ configured: true }),
    generate: async () => { cloudflareCalls++; throw Object.assign(new Error('quota'), { code: 'quota_exhausted' }); },
  };
  const senseNova = {
    getConfiguration: () => ({ configured: true }),
    generate: async () => { senseNovaCalls++; return result; },
  };
  const horde = {
    getConfiguration: () => ({ configured: true }),
    generate: async () => { hordeCalls++; return { ...result, providerId: 'ai-horde' }; },
  };
  const provider = new QuotaFallbackArtworkProvider(cloudflare as any, horde as any, senseNova as any);
  const generated = await provider.generate({ requestId: 'sensenova-chain', kind: 'character_reference', prompt: 'test' });
  assert.equal(generated.providerId, 'sensenova');
  assert.equal(cloudflareCalls, 1);
  assert.equal(senseNovaCalls, 1);
  assert.equal(hordeCalls, 0);
});

test('reference-conditioned artwork routes only to SenseNova and never degrades to text-only Horde', async () => {
  let cloudflareCalls = 0;
  let senseNovaCalls = 0;
  let hordeCalls = 0;
  const result = {
    status: 'completed' as const,
    providerId: 'sensenova',
    modelId: 'sensenova-u1.6-lite',
    requestId: 'identity-route',
    data: Buffer.from('image'),
    contentType: 'image/png' as const,
    width: 1024,
    height: 1024,
    sha256: 'test',
  };
  const cloudflare = {
    getConfiguration: () => ({ configured: true }),
    generate: async () => { cloudflareCalls++; throw new Error('must not be called'); },
  };
  const senseNova = {
    getConfiguration: () => ({ configured: true }),
    generate: async (input: any) => { senseNovaCalls++; assert.ok(input.referenceImageUrl); return result; },
  };
  const horde = {
    getConfiguration: () => ({ configured: true }),
    generate: async () => { hordeCalls++; throw new Error('must not be called'); },
  };
  const provider = new QuotaFallbackArtworkProvider(cloudflare as any, horde as any, senseNova as any);
  const generated = await provider.generate({
    requestId: 'identity-route',
    kind: 'character_expression',
    prompt: 'preserve identity',
    referenceImageUrl: 'https://assets.example.test/master.png',
  });
  assert.equal(generated.providerId, 'sensenova');
  assert.equal(cloudflareCalls, 0);
  assert.equal(senseNovaCalls, 1);
  assert.equal(hordeCalls, 0);
});

test('SenseNova quota exhaustion may fall back to free AI Horde for non-reference artwork only', async () => {
  let hordeCalls = 0;
  const result = {
    status: 'completed' as const,
    providerId: 'ai-horde',
    modelId: 'test-model',
    requestId: 'sense-quota-horde',
    data: Buffer.from('image'),
    contentType: 'image/png' as const,
    width: 1024,
    height: 1024,
    sha256: 'test',
  };
  const cloudflare = {
    getConfiguration: () => ({ configured: false }),
    generate: async () => { throw new Error('must not be called'); },
  };
  const senseNova = {
    getConfiguration: () => ({ configured: true }),
    generate: async () => { throw Object.assign(new Error('quota'), { code: 'quota_exhausted' }); },
  };
  const horde = {
    getConfiguration: () => ({ configured: true }),
    generate: async () => { hordeCalls++; return result; },
  };
  const provider = new QuotaFallbackArtworkProvider(cloudflare as any, horde as any, senseNova as any);
  const generated = await provider.generate({ requestId: 'sense-quota-horde', kind: 'story_prop', prompt: 'test' });
  assert.equal(generated.providerId, 'ai-horde');
  assert.equal(hordeCalls, 1);
});


test('character body parts, views, facial expressions and visemes use reference-conditioned raster generation', () => {
  const source = fs.readFileSync('server/engines/cartoon2d/assetPipeline.ts', 'utf8');
  assert.match(source, /kind: 'character_part'[\s\S]*?referenceImageUrl:/);
  assert.match(source, /kind: 'character_pose'[\s\S]*?referenceImageUrl:/);
  assert.match(source, /kind: 'character_expression'[\s\S]*?referenceImageUrl:/);
  assert.match(source, /hasTransparentPngPixels\(generatedPart\.data\)/);
  assert.match(source, /hasTransparentPngPixels\(generatedViewPart\.data\)/);
});

test('strict environment and prop artwork paths generate hosted raster assets instead of SVG fallbacks', () => {
  const source = fs.readFileSync('server/engines/cartoon2d/assetPipeline.ts', 'utf8');
  assert.match(source, /kind: 'environment_layer'/);
  assert.match(source, /kind: 'story_prop'/);
  assert.match(source, /manifest\.layers\[layer\] = layerPath/);
  assert.match(source, /hasTransparentPngPixels\(generatedProp\.data\)/);
  assert.match(source, /hasTransparentPngPixels\(generatedLayer\.data\)/);
  assert.match(source, /Hosted raster environment artwork is unavailable/);
  assert.match(source, /Hosted raster prop artwork is unavailable/);
});


test('Cloudflare Phoenix and Lucid can be selected and validated independently', async () => {
  const originalFetch = globalThis.fetch;
  const requestedModels: string[] = [];
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(512, 16);
  png.writeUInt32BE(512, 20);
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    requestedModels.push(url.slice(url.lastIndexOf('/ai/run/') + '/ai/run/'.length));
    return new Response(JSON.stringify({ success: true, result: { image: png.toString('base64') } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    for (const model of ['@cf/leonardo/phoenix-1.0', '@cf/leonardo/lucid-origin'] as const) {
      const provider = new LeonardoArtworkProvider({
        accountId: 'test-account',
        apiToken: 'test-token',
        enabled: true,
        zeroCostConfirmed: true,
        primaryModel: model,
      });
      const result = await provider.generate({
        requestId: `model-test-${model.split('/').at(-1)}`,
        kind: 'environment_background',
        prompt: 'A detailed cinematic 2D cartoon environment',
        width: 512,
        height: 512,
      });
      assert.equal(result.modelId, model);
      assert.equal(result.contentType, 'image/png');
      assert.equal(result.width, 512);
      assert.equal(result.height, 512);
      assert.equal(result.sha256.length, 64);
    }
    assert.deepEqual(requestedModels, ['@cf/leonardo/phoenix-1.0', '@cf/leonardo/lucid-origin']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Cloudflare model environment setting selects Lucid explicitly and rejects unknown model IDs', () => {
  const previous = process.env.CLOUDFLARE_AI_MODEL;
  try {
    process.env.CLOUDFLARE_AI_MODEL = '@cf/leonardo/lucid-origin';
    assert.equal(new LeonardoArtworkProvider().getConfiguration().primaryModel, '@cf/leonardo/lucid-origin');
    process.env.CLOUDFLARE_AI_MODEL = '@cf/leonardo/unknown';
    assert.throws(() => new LeonardoArtworkProvider(), /CLOUDFLARE_AI_MODEL must be/);
  } finally {
    if (previous === undefined) delete process.env.CLOUDFLARE_AI_MODEL;
    else process.env.CLOUDFLARE_AI_MODEL = previous;
  }
});
