import fs from 'node:fs/promises';
import path from 'node:path';
import { SdxlArtworkProvider } from '../server/engines/cartoon2d/artwork/sdxlArtworkProvider.ts';

const baseUrl = process.env.SDXL_ARTWORK_BASE_URL;
const apiToken = process.env.SDXL_ARTWORK_API_TOKEN;
if (!baseUrl || !apiToken) {
  throw new Error('BLOCKED: configure SDXL_ARTWORK_BASE_URL and SDXL_ARTWORK_API_TOKEN repository Actions secrets. No fixture or SVG fallback is permitted.');
}

const provider = new SdxlArtworkProvider({ baseUrl, apiToken, timeoutMs: 900_000 });
const config = provider.getConfiguration();
if (!config.configured || config.provider !== 'sdxl-comfyui' || config.model !== 'sdxl-base-1.0' ||
    config.execution !== 'self_hosted_gpu' || config.paidFallbackEnabled !== false) {
  throw new Error('SDXL provider configuration is not the required free self-hosted GPU configuration.');
}

const health = await provider.checkHealth();
if (!health.ready || !health.gpu || !Number.isFinite(health.vramMb) || (health.vramMb ?? 0) < 6000) {
  throw new Error(`SDXL GPU worker is not ready or reports insufficient VRAM: ${JSON.stringify(health)}`);
}

const out = path.resolve(process.env.SDXL_VERIFY_OUT_DIR ?? 'out/sdxl-gpu-verification');
await fs.mkdir(out, { recursive: true });

async function generateAndSave(name: string, request: Parameters<typeof provider.generate>[0], requireAlpha: boolean) {
  const result = await provider.generate(request);
  if (result.status !== 'completed' || result.provider !== 'sdxl-comfyui' ||
      result.model !== 'sdxl-base-1.0' || result.costUsd !== 0 ||
      !/^([a-f0-9]{64})$/i.test(result.sha256) ||
      !result.imageUrl.startsWith('https://')) {
    throw new Error(`${name}: worker response failed provider/model/cost/hash/HTTPS validation.`);
  }
  const response = await fetch(result.imageUrl);
  if (!response.ok) throw new Error(`${name}: image download failed with HTTP ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const signature = Buffer.from([137,80,78,71,13,10,26,10]);
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(signature) ||
      bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error(`${name}: output is not a valid PNG.`);
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const colorType = bytes[25];
  if (width !== result.width || height !== result.height) {
    throw new Error(`${name}: PNG dimensions do not match worker metadata.`);
  }
  if (requireAlpha && ![4, 6].includes(colorType)) {
    throw new Error(`${name}: transparent character-part PNG required; received PNG color type ${colorType}.`);
  }
  await fs.writeFile(path.join(out, `${name}.png`), bytes);
  return { name, width, height, colorType, bytes: bytes.length, sha256: result.sha256, costUsd: result.costUsd, imageUrl: result.imageUrl };
}

const identity = 'frameforge-sdxl-gpu-verification-character-v1';
const reference = await generateAndSave('character-reference', {
  requestId: 'frameforge-gpu-verify-reference',
  kind: 'character_reference',
  prompt: 'Full-body original Bangladeshi village teenager character for a premium cinematic 2D animated family film, expressive natural face, detailed hand-painted fabric and hair, warm natural daylight, coherent anatomy, clean plain neutral background, front three-quarter view, polished illustrated animation not 3D and not photorealistic.',
  negativePrompt: 'vector art, flat icon, geometric primitive, SVG, 3D render, photorealistic human, text, watermark, cropped body, extra limbs',
  width: 1024, height: 1024, characterId: 'verification-character',
  characterIdentityKey: identity,
}, false);

const part = await generateAndSave('character-head-cutout', {
  requestId: 'frameforge-gpu-verify-head',
  kind: 'character_part',
  prompt: 'Isolated head and neck cutout matching the supplied character reference exactly: same face, hairstyle, skin tone, age, proportions and illustrated cinematic 2D animation style. Centered articulated rig part, clean transparent background.',
  negativePrompt: 'different person, vector icon, flat geometric shape, background, text, watermark, extra head',
  width: 1024, height: 1024, characterId: 'verification-character',
  characterIdentityKey: identity, characterPart: 'head',
  referenceImageUrls: [reference.imageUrl],
}, true).catch(async (error) => {
  // The worker's identity-conditioning reference URL must be the actual HTTPS image URL.
  throw error;
});

const environment = await generateAndSave('environment-background', {
  requestId: 'frameforge-gpu-verify-environment',
  kind: 'environment_background',
  prompt: 'Rich cinematic 2D illustrated rural Bangladesh village courtyard, detailed bamboo and tin-roof homes, lush banana trees, pond, textured earth, layered atmospheric depth, warm late-afternoon sunlight, no people, no text, widescreen composition.',
  negativePrompt: 'vector shapes, flat icons, 3D render, photorealistic photography, text, watermark',
  width: 1536, height: 1024, sceneId: 'verification-village-scene',
}, false);

const report = {
  status: 'passed',
  provider: config.provider, model: config.model, execution: config.execution,
  paidFallbackEnabled: config.paidFallbackEnabled,
  gpu: health.gpu, vramMb: health.vramMb,
  assets: [reference, part, environment].map(({ imageUrl: _imageUrl, ...asset }) => asset),
  note: 'Live worker-generated PNGs only. This verifies SDXL generation and PNG delivery, not full episode animation or cinematic quality.',
};
await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
