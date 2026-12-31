import fs from 'node:fs';
import path from 'node:path';
import { SenseNovaArtworkProvider } from '../server/engines/cartoon2d/artwork/senseNovaArtworkProvider.ts';
import { AIHordeArtworkProvider } from '../server/engines/cartoon2d/artwork/aiHordeArtworkProvider.ts';

const outputDir = path.resolve(process.env.ARTWORK_TEST_OUTPUT_DIR ?? 'artwork-test-output');
fs.mkdirSync(outputDir, { recursive: true });
const prompt = [
  'A single high-quality cinematic 2D animated cartoon illustration for a family story set in rural Bangladesh.',
  'A friendly young Bangladeshi fisherman standing beside a small wooden boat on a quiet village riverbank.',
  'Expressive natural face, detailed hand-painted 2D animation, rich foliage, warm late-afternoon light, layered depth.',
  'One coherent scene, polished professional animation concept art, no text, no logos, no watermark, not 3D, not photorealistic.',
].join(' ');

function extension(contentType: string): string {
  if (contentType === 'image/png') return 'png';
  if (contentType === 'image/jpeg') return 'jpg';
  if (contentType === 'image/webp') return 'webp';
  throw new Error(`Unsupported generated content type: ${contentType}`);
}

async function runProvider(name: string, generate: () => Promise<{
  data: Buffer; contentType: string; width: number; height: number; providerId: string; modelId: string; sha256: string;
}>) {
  const started = Date.now();
  const result = await generate();
  if (!Buffer.isBuffer(result.data) || result.data.length < 1024) {
    throw new Error(`${name}: returned image is empty or implausibly small.`);
  }
  const file = path.join(outputDir, `${name}.${extension(result.contentType)}`);
  fs.writeFileSync(file, result.data, { flag: 'wx' });
  const summary = {
    provider: name,
    providerId: result.providerId,
    modelId: result.modelId,
    file,
    bytes: result.data.length,
    width: result.width,
    height: result.height,
    sha256: result.sha256,
    elapsedMs: Date.now() - started,
    result: 'PASS',
  };
  console.log(JSON.stringify(summary));
  return summary;
}

async function main() {
  if (!process.env.SENSENOVA_API_KEY?.trim()) {
    throw new Error('SENSENOVA_API_KEY is missing. Add it as a GitHub Actions repository secret; do not paste it into logs or chat.');
  }
  if (process.env.SENSENOVA_ZERO_COST_CONFIRMED !== 'true') {
    throw new Error('SenseNova test blocked: explicitly confirm the account shows zero-cost/free-beta access before running.');
  }

  const senseNova = new SenseNovaArtworkProvider({
    apiKey: process.env.SENSENOVA_API_KEY,
    enabled: true,
    zeroCostConfirmed: true,
    timeoutMs: 150_000,
  });
  const horde = new AIHordeArtworkProvider({
    enabled: true,
    apiKey: process.env.AI_HORDE_API_KEY,
    timeoutMs: 480_000,
    pollIntervalMs: 5_000,
  });

  const reports = [];
  reports.push(await runProvider('sensenova-u1-5-lite', () => senseNova.generate({
    requestId: `real-test-sensenova-${Date.now()}`,
    kind: 'environment_background',
    prompt,
    width: 512,
    height: 512,
  })));
  reports.push(await runProvider('ai-horde', () => horde.generate({
    requestId: `real-test-ai-horde-${Date.now()}`,
    kind: 'environment_background',
    prompt,
    width: 512,
    height: 512,
  })));
  fs.writeFileSync(path.join(outputDir, 'summary.json'), JSON.stringify({
    testedAt: new Date().toISOString(),
    policy: 'one 512x512 image per provider; no paid fallback',
    reports,
  }, null, 2));
  console.log('Both real-provider image-generation tests passed.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Artwork provider test failed.');
  process.exitCode = 1;
});
