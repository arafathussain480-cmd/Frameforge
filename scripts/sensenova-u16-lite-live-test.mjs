import { mkdir, writeFile } from 'node:fs/promises';

const key = process.env.SENSENOVA_U1_FAST_API_KEY?.trim();
const baseUrl = (process.env.SENSENOVA_U16_LITE_BASE_URL || 'https://token.sensenova.ai/v1').replace(/\/$/, '');
if (process.env.FRAMEFORGE_U16_LITE_LIVE_TEST !== 'true') throw new Error('Live test disabled.');
if (process.env.FRAMEFORGE_U16_LITE_ZERO_COST_CONFIRMED !== 'true') throw new Error('Zero-cost confirmation missing; no request sent.');
if (!key) throw new Error('Missing dedicated SenseNova Token Plan key; no request sent.');

const response = await fetch(baseUrl + '/images/generations', {
  method: 'POST',
  headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', accept: 'application/json' },
  body: JSON.stringify({
    model: 'sensenova-u1.6-lite',
    prompt: 'A highly detailed cinematic 2D animated cartoon illustration of a peaceful rural Bangladeshi village beside a green pond, bamboo trees, tin-roof houses, warm natural morning light, rich hand-painted textures, professional animation background, no text, no watermark.',
    n: 1,
    size: '512x512',
    watermark: false,
    prompt_extend: true,
    response_format: 'b64_json'
  }),
  signal: AbortSignal.timeout(120000)
});
const payload = await response.json().catch(() => ({}));
if (response.status === 402 || response.status === 429) throw new Error(`Quota/billing limit HTTP ${response.status}; stopped with no retry or fallback.`);
if (!response.ok) throw new Error(`SenseNova U1.6 Lite rejected request (HTTP ${response.status}): ${payload?.error?.message || payload?.message || 'unknown error'}`);
const encoded = payload?.data?.[0]?.b64_json;
if (typeof encoded !== 'string' || !encoded.length) throw new Error('Response missing data[0].b64_json; no additional request attempted.');
const bytes = Buffer.from(encoded, 'base64');
if (!bytes.length || bytes.length > 15 * 1024 * 1024) throw new Error('Image empty or exceeds 15 MB safety limit.');
let ext = 'png';
if (bytes[0] === 0xff && bytes[1] === 0xd8) ext = 'jpg';
if (bytes.toString('ascii', 8, 12) === 'WEBP') ext = 'webp';
const dir = 'artifacts/sensenova-u16-lite-live-test';
await mkdir(dir, { recursive: true });
await writeFile(`${dir}/u16-lite-test.${ext}`, bytes);
await writeFile(`${dir}/manifest.json`, JSON.stringify({
  status: 'completed', providerId: 'sensenova-u16-lite', modelId: 'sensenova-u1.6-lite',
  imageBytes: bytes.length, requestCount: 1, paidFallback: false, referenceConditioning: false
}, null, 2));
console.log('U1.6 Lite one-image test completed.');
