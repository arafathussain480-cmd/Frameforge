import assert from 'node:assert/strict';
import { GeminiArtworkProvider } from '../server/engines/cartoon2d/artwork/geminiArtworkProvider.ts';

async function main() {
  const provider = new GeminiArtworkProvider();
  const config = provider.getConfiguration();
  assert.equal(config.configured, false);
  assert.equal(config.eligibleForLiveGeneration, false);
  assert.equal(config.provider, 'google-gemini-image');
  assert.equal(config.model, 'gemini-3.1-flash-lite-image');
  assert.equal(config.execution, 'cloud_api');
  assert.equal(config.requiresPaidApiKey, true);
  assert.equal(config.paidFallbackEnabled, false);
  assert.equal(config.costUsd, null);
  assert.ok(config.blockedReason.includes('$0 policy'));

  await assert.rejects(
    () =>
      provider.generate({
        requestId: 'gemini-blocked-test',
        kind: 'environment_background',
        prompt: 'Bangladeshi village morning',
      }),
    /\$0 policy/,
  );

  console.log('PASS: GeminiArtworkProvider is honestly blocked under the $0 policy and never claims free usage.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
