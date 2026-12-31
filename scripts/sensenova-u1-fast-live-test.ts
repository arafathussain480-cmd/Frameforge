import { mkdir, writeFile } from 'node:fs/promises';
import { SenseNovaU1FastArtworkProvider } from '../server/engines/cartoon2d/artwork/senseNovaU1FastArtworkProvider.ts';

if (process.env.FRAMEFORGE_U1_FAST_LIVE_TEST !== 'true') {
  throw new Error('Live test is disabled. Use the manually gated GitHub Actions workflow.');
}
const provider = new SenseNovaU1FastArtworkProvider({ timeoutMs: 120_000 });
if (!provider.getConfiguration().configured) {
  throw new Error('U1 Fast is not fully configured; no request was sent.');
}
const result = await provider.generate({
  requestId: 'frameforge-u1-fast-single-live-test',
  kind: 'environment_background',
  prompt: 'A highly detailed cinematic 2D animated cartoon illustration of a peaceful rural Bangladeshi village beside a green pond, bamboo trees, tin-roof houses, warm natural morning light, rich hand-painted textures, professional animation background, no text, no watermark.',
  width: 512,
  height: 512,
});
const directory = 'artifacts/sensenova-u1-fast-live-test';
await mkdir(directory, { recursive: true });
const extension = result.contentType === 'image/png' ? 'png' : result.contentType === 'image/jpeg' ? 'jpg' : 'webp';
await writeFile(`${directory}/u1-fast-test.${extension}`, result.data);
await writeFile(`${directory}/manifest.json`, JSON.stringify({
  status: result.status, providerId: result.providerId, modelId: result.modelId,
  width: result.width, height: result.height, contentType: result.contentType,
  sha256: result.sha256, requestCount: 1, referenceConditioning: false, paidFallback: false,
}, null, 2));
console.log('U1 Fast single-image test completed; exactly one image was requested.');
