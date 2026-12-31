import fs from 'node:fs';
import path from 'node:path';
import { SenseNovaArtworkProvider } from '../../server/engines/cartoon2d/artwork/senseNovaArtworkProvider.ts';
import { AIHordeArtworkProvider } from '../../server/engines/cartoon2d/artwork/aiHordeArtworkProvider.ts';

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
  const reports: Array<Record<string, unknown>> = [];
  if (process.env.SENSENOVA_API_KEY?.trim() && process.env.SENSENOVA_ZERO_COST_CONFIRMED === 'true') {
    const senseNova = new SenseNovaArtworkProvider({
      apiKey: process.env.SENSENOVA_API_KEY,
      enabled: true,
      zeroCostConfirmed: true,
      timeoutMs: 150_000,
    });
    try {
      reports.push(await runProvider('sensenova-u1-6-lite', () => senseNova.generate({
        requestId: `real-test-sensenova-${Date.now()}`,
        kind: 'environment_background',
        prompt,
        width: 512,
        height: 512,
      })));
    } catch (error) {
      reports.push({ provider: 'sensenova-u1-6-lite', result: 'FAIL', reason: error instanceof Error ? error.message : 'Unknown provider error' });
    }
  } else {
    reports.push({
      provider: 'sensenova-u1-6-lite',
      result: 'BLOCKED',
      reason: !process.env.SENSENOVA_API_KEY?.trim()
        ? 'SENSENOVA_API_KEY repository secret is missing.'
        : 'Free/zero-cost access was not explicitly confirmed in the workflow dispatch.',
    });
  }

  const horde = new AIHordeArtworkProvider({
    enabled: true,
    apiKey: process.env.AI_HORDE_API_KEY,
    timeoutMs: 480_000,
    pollIntervalMs: 5_000,
  });
  try {
    reports.push(await runProvider('ai-horde', () => horde.generate({
      requestId: `real-test-ai-horde-${Date.now()}`,
      kind: 'environment_background',
      prompt,
      width: 512,
      height: 512,
    })));
  } catch (error) {
    reports.push({ provider: 'ai-horde', result: 'FAIL', reason: error instanceof Error ? error.message : 'Unknown provider error' });
  }

  const report = {
    testedAt: new Date().toISOString(),
    policy: 'one 512x512 image per provider; no paid fallback; SenseNova U1.6 Lite requires explicit free-tier confirmation',
    reports,
  };
  fs.writeFileSync(path.join(outputDir, 'summary.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  if (reports.some((item) => item.result !== 'PASS')) {
    throw new Error('One or more real artwork provider tests did not pass; inspect summary.json and provider logs.');
  }
  console.log('Both real-provider image-generation tests passed.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Artwork provider test failed.');
  process.exitCode = 1;
});
