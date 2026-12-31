/**
 * Manual, sequential four-model artwork comparison.
 *
 * This script is deliberately not part of CI or the production request path.
 * It makes up to four real generation calls and must only be run after the
 * operator has verified zero-cost access in each provider account.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LeonardoArtworkProvider, type LeonardoArtworkModel } from '../server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts';
import { SenseNovaArtworkProvider } from '../server/engines/cartoon2d/artwork/senseNovaArtworkProvider.ts';
import { AIHordeArtworkProvider } from '../server/engines/cartoon2d/artwork/aiHordeArtworkProvider.ts';

const prompt = [
  'Create one premium cinematic 2D animated feature-film cartoon still, full-body character portrait.',
  'A friendly 10-year-old Bangladeshi village boy named Rafi, warm medium-brown skin, large expressive dark-brown eyes, short slightly tousled black hair, teal-blue short-sleeved shirt, mustard-yellow trousers, simple sandals.',
  'He stands naturally, facing camera with a gentle confident smile, both hands visible, anatomically correct and appealing character design.',
  'Background: lush rural Bangladesh village lane, green paddy fields, banana trees, a modest tin-roof home, soft late-afternoon golden light, subtle atmospheric depth.',
  'Detailed hand-painted 2D animation artwork, refined linework, rich painterly textures, cinematic composition, expressive face, beautiful natural lighting.',
  'Single image, no text, no watermark, no logo, no collage, no split panels, no 3D render, no photorealism.'
].join(' ');

const negativePrompt = 'text, watermark, logo, extra fingers, missing fingers, malformed hands, duplicate limbs, distorted face, blurry, low resolution, photorealistic, 3D CGI, collage, multiple panels';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function assertPreflight(): void {
  if (process.env.FRAMEFORGE_RUN_FOUR_MODEL_TEST !== 'true') {
    throw new Error('Blocked. Set FRAMEFORGE_RUN_FOUR_MODEL_TEST=true only for an intentional manual run.');
  }
  const scope = process.env.FRAMEFORGE_FOUR_MODEL_TEST_SCOPE ?? 'all';
  if (!['all', 'failed-only'].includes(scope)) throw new Error('FRAMEFORGE_FOUR_MODEL_TEST_SCOPE must be all or failed-only.');
  const requiredFlags = scope === 'failed-only'
    ? ['SENSENOVA_ENABLE', 'SENSENOVA_ZERO_COST_CONFIRMED', 'AI_HORDE_ENABLE']
    : ['CLOUDFLARE_AI_ENABLE', 'CLOUDFLARE_AI_ZERO_COST_CONFIRMED', 'SENSENOVA_ENABLE', 'SENSENOVA_ZERO_COST_CONFIRMED', 'AI_HORDE_ENABLE'];
  for (const name of requiredFlags) {
    if (process.env[name] !== 'true') throw new Error(`Blocked: ${name}=true is required.`);
  }
  if (scope === 'all') {
    required('CLOUDFLARE_ACCOUNT_ID');
    required('CLOUDFLARE_API_TOKEN');
  }
  required('SENSENOVA_API_KEY');
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char] ?? char);
}

async function main(): Promise<void> {
  assertPreflight();

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outputDir = path.resolve('artifacts', 'four-model-test', stamp);
  fs.mkdirSync(outputDir, { recursive: true });

  const models: Array<{ name: string; run: () => Promise<any> }> = [
    {
      name: 'cloudflare-phoenix-1.0',
      run: () => new LeonardoArtworkProvider({
        enabled: true,
        zeroCostConfirmed: true,
        primaryModel: '@cf/leonardo/phoenix-1.0' as LeonardoArtworkModel,
        timeoutMs: 90_000,
      }).generate({
        requestId: 'four-model-phoenix',
        kind: 'character_reference',
        prompt,
        negativePrompt,
        width: 1024,
        height: 1024,
        seed: 20270101,
      }),
    },
    {
      name: 'cloudflare-lucid-origin',
      run: () => new LeonardoArtworkProvider({
        enabled: true,
        zeroCostConfirmed: true,
        primaryModel: '@cf/leonardo/lucid-origin' as LeonardoArtworkModel,
        timeoutMs: 90_000,
      }).generate({
        requestId: 'four-model-lucid',
        kind: 'character_reference',
        prompt,
        negativePrompt,
        width: 1024,
        height: 1024,
        seed: 20270101,
      }),
    },
    {
      name: 'sensenova-u1.6-lite',
      run: () => new SenseNovaArtworkProvider({
        enabled: true,
        zeroCostConfirmed: true,
        timeoutMs: 120_000,
      }).generate({
        requestId: 'four-model-sensenova',
        kind: 'character_reference',
        prompt,
        negativePrompt,
        width: 1024,
        height: 1024,
      }),
    },
    {
      name: 'ai-horde',
      run: () => new AIHordeArtworkProvider({
        enabled: true,
        timeoutMs: 840_000,
      }).generate({
        requestId: 'four-model-ai-horde',
        kind: 'character_reference',
        prompt,
        negativePrompt,
        width: 1024,
        height: 1024,
      }),
    },
  ];

  const scope = process.env.FRAMEFORGE_FOUR_MODEL_TEST_SCOPE ?? 'all';
  const selectedModels = scope === 'failed-only'
    ? models.filter((model) => model.name === 'sensenova-u1.6-lite' || model.name === 'ai-horde')
    : models;
  const results: Array<Record<string, unknown>> = [];
  let stopCloudflareSiblings = false;
  for (const model of selectedModels) {
    if (model.name === 'cloudflare-lucid-origin' && stopCloudflareSiblings) {
      results.push({ model: model.name, status: 'skipped', reason: 'Phoenix reported Cloudflare account quota/billing exhaustion; Lucid shares the same account allocation.' });
      continue;
    }
    const startedAt = new Date().toISOString();
    try {
      const result = await model.run();
      if (!Buffer.isBuffer(result.data) || result.data.length < 100 || !Number.isInteger(result.width) || !Number.isInteger(result.height) || result.width < 1 || result.height < 1) {
        throw new Error('Provider returned invalid image bytes or dimensions.');
      }
      const extension = result.contentType === 'image/jpeg' ? 'jpg' : result.contentType === 'image/webp' ? 'webp' : 'png';
      const filename = `${model.name}.${extension}`;
      fs.writeFileSync(path.join(outputDir, filename), result.data, { flag: 'wx' });
      results.push({
        model: model.name,
        status: 'completed',
        file: filename,
        providerId: result.providerId,
        modelId: result.modelId,
        width: result.width,
        height: result.height,
        contentType: result.contentType,
        bytes: result.data.length,
        sha256: result.sha256,
        startedAt,
        completedAt: new Date().toISOString(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : 'unknown';
      results.push({ model: model.name, status: 'failed', code, error: message, startedAt, completedAt: new Date().toISOString() });
      if (model.name === 'cloudflare-phoenix-1.0' && (code === 'quota_exhausted' || code === 'billing_blocked')) {
        stopCloudflareSiblings = true;
      }
    }
  }

  const report = {
    test: 'FrameForge same-prompt artwork provider comparison',
    scope,
    prompt,
    negativePrompt,
    generatedAt: new Date().toISOString(),
    sequential: true,
    billingPolicy: 'No fallback; stop Cloudflare sibling model after shared-account quota/billing failure.',
    results,
  };
  fs.writeFileSync(path.join(outputDir, 'manifest.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  const cards = results.map((item) => {
    const model = escapeHtml(String(item.model));
    const status = escapeHtml(String(item.status));
    const file = typeof item.file === 'string' ? `<img src="./${escapeHtml(item.file)}" alt="${model} generated result">` : '<p>No image returned.</p>';
    const details = escapeHtml(JSON.stringify(item, null, 2));
    return `<section><h2>${model}</h2><strong>${status}</strong>${file}<pre>${details}</pre></section>`;
  }).join('\n');
  fs.writeFileSync(path.join(outputDir, 'comparison.html'), `<!doctype html><meta charset="utf-8"><title>FrameForge four-model comparison</title><style>body{font:16px system-ui;max-width:1100px;margin:2rem auto;padding:0 1rem;background:#111;color:#eee}section{margin:2rem 0;padding:1rem;border:1px solid #555;border-radius:12px}img{display:block;max-width:100%;height:auto;margin-top:1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style><h1>FrameForge four-model comparison</h1><p>Same prompt; real provider results only.</p>${cards}`, { flag: 'wx' });

  console.log(JSON.stringify({ outputDir, results }, null, 2));
  if (!results.some((item) => item.status === 'completed')) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
