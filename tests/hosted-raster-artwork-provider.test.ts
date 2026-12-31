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
