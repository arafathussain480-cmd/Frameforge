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
