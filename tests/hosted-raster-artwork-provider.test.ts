import assert from 'node:assert/strict';
import test from 'node:test';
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
