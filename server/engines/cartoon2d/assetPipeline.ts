import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { materializeCharacterAssetPack } from './rigs/rig-v2/index.ts';
import { ALL_MOUTH_VISEMES, CHARACTER_BODY_PARTS, computeCharacterIdentityHash, type CharacterBodyPart } from './rigs/rig-v2/characterRigSchema.ts';
import { materializeEnvironmentPack } from './environments/environmentArtwork.ts';
import { computeEnvironmentPackHash, resolveEnvironmentTypeFromScene } from './environments/environmentSchema.ts';
import { getPropAnchor, getPropAssetPath, materializePropAsset } from './environments/propLibrary.ts';
import { materializeAnimalAssetPack } from './animals/animalRigBuilder.ts';
import { computeAnimalIdentityHash } from './animals/animalDetector.ts';
import type { AnimalRigAssetPack, CharacterExpression, CharacterViewAngle, EpisodeManifest, MouthViseme } from './types.ts';
import type { LeonardoArtworkRequest } from './artwork/leonardoArtworkProvider.ts';
import type { HostedRasterArtworkProvider, HostedRasterArtworkResult } from './artwork/hostedRasterArtworkProvider.ts';
import { restoreCartoonArtworkFromLibrary, saveCartoonArtworkToLibrary } from './artwork/cartoonArtworkLibrary.ts';
import { attachGeneratedPartsToRigViews, buildCharacterExpressionPrompt, buildCharacterPartPrompt, buildCharacterViewReferencePrompt, buildCharacterVisemePrompt, buildFullCharacterReferencePrompt, restoreFullCharacterReference, saveFullCharacterReference } from './artwork/characterArtworkLibrary.ts';
import { hasTransparentPngPixels } from './artwork/pngTransparency.ts';

async function saveArtworkIfAvailable(storage: any, input: Parameters<typeof saveCartoonArtworkToLibrary>[1]) {
  if (!storage?.getConfiguration?.().configured) {
    return { ok: false, reused: false, uploaded: false, publicId: null, secureUrl: null, message: 'Cloudinary is not configured; generated artwork remains in the local cache.' };
  }
  return saveCartoonArtworkToLibrary(storage, input);
}


function rasterizeSvgAsset(assetPath: string, required = false, width?: number, height?: number): string {
  if (!assetPath || !assetPath.toLowerCase().endsWith('.svg')) return assetPath;
  const sizeSuffix = width && height ? `.w${width}h${height}` : '';
  const pngPath = assetPath.replace(/\.svg$/i, `${sizeSuffix}.png`);
  try {
    if (fs.existsSync(pngPath) && fs.statSync(pngPath).size > 0 && fs.statSync(pngPath).mtimeMs >= fs.statSync(assetPath).mtimeMs) return pngPath;
  } catch { /* Regenerate a missing or stale cache entry. */ }
  try {
    const args = width && height ? ['--width', String(width), '--height', String(height), '-o', pngPath, assetPath] : ['-o', pngPath, assetPath];
    const result = spawnSync('rsvg-convert', args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
    if (!result.error && result.status === 0 && fs.existsSync(pngPath) && fs.statSync(pngPath).size > 0) return pngPath;
  } catch { /* The remote render worker supplies librsvg. */ }
  if (required) throw new Error(`Synfig rasterization failed for ${assetPath}; install librsvg2-bin (rsvg-convert).`);
  return assetPath;
}
function rasterizeAssetMap(map: Record<string, string> | undefined, required = false, width?: number, height?: number): Record<string, string> | undefined {
  if (!map) return undefined;
  return Object.fromEntries(Object.entries(map).map(([key, value]) => [key, rasterizeSvgAsset(value, required, width, height)]));
}
function rasterizeCharacterPack(pack: any, required = false): any {
  if (!pack) return pack;
  const views = pack.views ? Object.fromEntries(Object.entries(pack.views).map(([view, parts]) => [view, rasterizeAssetMap(parts as Record<string, string>, required)])) : pack.views;
  return { ...pack, views, visemes: rasterizeAssetMap(pack.visemes, required) };
}
function hasCompleteEnvironmentLayerMap(pack: any): boolean {
  if (!pack || typeof pack !== 'object' || !pack.layers || typeof pack.layers !== 'object' || Array.isArray(pack.layers)) return false;
  return ['sky', 'far', 'mid', 'ground', 'foreground'].every((name) =>
    typeof pack.layers[name] === 'string' && pack.layers[name].trim().length > 0,
  );
}

function hasVerifiedRasterEnvironmentLayerMap(pack: any): boolean {
  if (!hasCompleteEnvironmentLayerMap(pack)) return false;
  return ['sky', 'far', 'mid', 'ground', 'foreground'].every((name) => {
    const assetPath = pack.layers[name];
    if (!assetPath.toLowerCase().endsWith('.png') || !fs.existsSync(assetPath)) return false;
    try {
      const validation = validateCartoonAssetBuffer(fs.readFileSync(assetPath), 'png');
      return validation.ok && Boolean(validation.width && validation.height);
    } catch {
      return false;
    }
  });
}

function hasValidLegacyEnvironmentLayerMap(pack: any): boolean {
  if (!hasCompleteEnvironmentLayerMap(pack)) return false;
  return ['sky', 'far', 'mid', 'ground', 'foreground'].every((name) => {
    const assetPath = pack.layers[name];
    if (!fs.existsSync(assetPath)) return false;
    try {
      const format = assetPath.toLowerCase().endsWith('.png') ? 'png' : 'svg';
      const validation = validateCartoonAssetBuffer(fs.readFileSync(assetPath), format);
      return validation.ok && Boolean(validation.width && validation.height);
    } catch {
      return false;
    }
  });
}

function rasterizeEnvironmentPack(pack: any, required = false, width?: number, height?: number): any {
  if (!pack || typeof pack !== 'object') {
    throw new Error('Invalid environment pack: expected a manifest object.');
  }
  if (!pack.layers || typeof pack.layers !== 'object' || Array.isArray(pack.layers)) {
    throw new Error('Invalid environment pack manifest: required layers map is missing.');
  }
  const requiredLayers = ['sky', 'far', 'mid', 'ground', 'foreground'] as const;
  const missing = requiredLayers.filter((name) => typeof pack.layers[name] !== 'string' || !pack.layers[name].trim());
  if (missing.length > 0) {
    throw new Error(`Invalid environment pack manifest: missing layer paths (${missing.join(', ')}).`);
  }
  const layers = rasterizeAssetMap(pack.layers, required, width, height);
  if (!layers || requiredLayers.some((name) => !layers[name])) {
    throw new Error('Environment pack rasterization produced an incomplete five-layer manifest.');
  }
  return { ...pack, layers };
}

export function validateCartoonAssetBuffer(
  data: Buffer,
  expectedFormat?: 'svg' | 'png',
): {
  ok: boolean;
  format: 'svg' | 'png' | 'unknown';
  hasTransparency: boolean;
  width?: number;
  height?: number;
  error?: string;
} {
  if (!Buffer.isBuffer(data) || data.length === 0) {
    return { ok: false, format: 'unknown', hasTransparency: false, error: 'Empty asset buffer' };
  }

  const text = data.subarray(0, Math.min(data.length, 4096)).toString('utf8').trim();
  const fullText = data.toString('utf8');

  if (text.startsWith('<svg') || (text.startsWith('<?xml') && text.includes('<svg'))) {
    if (expectedFormat && expectedFormat !== 'svg') {
      return { ok: false, format: 'svg', hasTransparency: false, error: 'Unexpected asset format' };
    }
    if (/<script\b|onload\s*=|javascript:|<foreignObject\b/i.test(fullText)) {
      return { ok: false, format: 'svg', hasTransparency: false, error: 'Unsafe SVG content' };
    }
    const svgTag = fullText.match(/<svg\b[^>]*>/i)?.[0] ?? '';
    const readDimension = (name: string): number | undefined => {
      const match = svgTag.match(new RegExp(name + "=[\\\"']([0-9.]+)", 'i'));
      return match ? Number(match[1]) : undefined;
    };
    const viewBox = svgTag.match(/viewBox=["']\s*([0-9.]+)[ ,]+([0-9.]+)[ ,]+([0-9.]+)[ ,]+([0-9.]+)/i);
    return {
      ok: true,
      format: 'svg',
      hasTransparency: true,
      width: readDimension('width') ?? (viewBox ? Number(viewBox[3]) : undefined),
      height: readDimension('height') ?? (viewBox ? Number(viewBox[4]) : undefined),
    };
  }

  const pngSignature = Buffer.from([137,80,78,71,13,10,26,10]);
  if (data.length >= 33 && data.subarray(0, 8).equals(pngSignature) &&
      data.toString('ascii', 12, 16) === 'IHDR') {
    if (expectedFormat && expectedFormat !== 'png') {
      return { ok: false, format: 'png', hasTransparency: false, error: 'Unexpected asset format' };
    }
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    const colorType = data[25];
    if (width > 0 && height > 0 && [0, 2, 3, 4, 6].includes(colorType)) {
      return {
        ok: true,
        format: 'png',
        hasTransparency: colorType === 4 || colorType === 6 || colorType === 3,
        width,
        height,
      };
    }
  }

  return { ok: false, format: 'unknown', hasTransparency: false, error: 'Unsupported or corrupt image' };
}

export class CartoonAssetPipeline {
  private cacheRootDir: string;
  private cloudinary: any;
  private fluxProvider: any;
  private syncCloudinary: boolean;
  private enableOptionalFlux: boolean;
  private requireRasterized: boolean;
  private leonardoArtworkProvider?: HostedRasterArtworkProvider<LeonardoArtworkRequest, HostedRasterArtworkResult>;

  constructor(options: {
    cacheRootDir: string;
    cloudinary?: any;
    fluxProvider?: any;
    syncCloudinary?: boolean;
    enableOptionalFlux?: boolean;
    requireRasterized?: boolean;
    leonardoArtworkProvider?: HostedRasterArtworkProvider<LeonardoArtworkRequest, HostedRasterArtworkResult>;
  }) {
    this.cacheRootDir = options.cacheRootDir;
    this.cloudinary = options.cloudinary;
    this.fluxProvider = options.fluxProvider;
    this.syncCloudinary = options.syncCloudinary ?? true;
    this.enableOptionalFlux = options.enableOptionalFlux ?? false;
    this.requireRasterized = options.requireRasterized ?? false;
    this.leonardoArtworkProvider = options.leonardoArtworkProvider;
  }

  public getServiceStatus() {
    const cloud = this.cloudinary?.getConfiguration?.() ?? { configured: false };
    const flux = this.fluxProvider?.getConfiguration?.() ?? { configured: false };
    const hostedArtwork = this.leonardoArtworkProvider?.getConfiguration?.() ?? { configured: false };
    return {
      cloudinaryConfigured: Boolean(cloud.configured),
      fluxConfigured: Boolean(flux.configured),
      paidFallbackEnabled: false,
      hostedRasterArtworkConfigured: Boolean(hostedArtwork.configured),
      cloudflareLeonardoConfigured: Boolean((hostedArtwork as any).cloudflareConfigured ?? hostedArtwork.configured),
      aiHordeConfigured: Boolean((hostedArtwork as any).aiHordeConfigured),
      senseNovaConfigured: Boolean((hostedArtwork as any).senseNovaConfigured),
    };
  }

  // Backwards-compatible alias.
  public getStatus() {
    return this.getServiceStatus();
  }

  public async prepareEpisodeAssets(episode: EpisodeManifest) {
    fs.mkdirSync(this.cacheRootDir, { recursive: true });
    const status = this.getServiceStatus();
    let generatedCount = 0;
    let cacheHits = 0;
    const assets: any[] = [];
    let cloudinaryUploadedCount = 0;
    let cloudinaryReusedCount = 0;
    let cloudinaryFailedCount = 0;

    const characterPacks: Record<string, any> = {};
    const environmentLayersByScene: Record<string, Record<string, string>> = {};
    const environmentMetaByScene: Record<string, { environmentType: any; packId: string; packHash: string; layers: Record<string, string> }> = {};

    const isCharacterViewAngle = (value: string): value is CharacterViewAngle =>
      value === 'front' || value === 'three_quarter' || value === 'profile' || value === 'back';

    const collectViewsForCharacter = (characterId: string, preferredView?: string): CharacterViewAngle[] => {
      const views = new Set<CharacterViewAngle>();
      if (preferredView && isCharacterViewAngle(preferredView)) views.add(preferredView);
      for (const scene of episode.scenes ?? []) {
        for (const placement of scene.characters ?? []) {
          if (placement.characterId !== characterId) continue;
          if (placement.view && isCharacterViewAngle(placement.view)) views.add(placement.view);
          for (const beat of placement.beats ?? []) {
            if (beat.targetView && isCharacterViewAngle(beat.targetView)) views.add(beat.targetView);
          }
        }
      }
      if (views.size === 0) views.add('front');
      return Array.from(views);
    };

    const readCachedPack = (markerPath: string): any | null => {
      try {
        return JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      } catch {
        return null;
      }
    };

    for (const character of episode.characters ?? []) {
      const hash = computeCharacterIdentityHash(character);
      const characterDir = path.join(this.cacheRootDir, 'characters', character.id, hash);
      const fullBodyPath = path.join(characterDir, 'full-body-reference.png');
      let fullBodyUrl: string | undefined;
      let fullBodyReferenceUrl: string | undefined;
      let fullBodyChecksum: string | undefined;
      let fullBodyReady = false;
      if (fs.existsSync(fullBodyPath)) {
        try {
          const localBytes = fs.readFileSync(fullBodyPath);
          const check = validateCartoonAssetBuffer(localBytes, 'png');
          if (check.ok && check.width && check.height) {
            fullBodyReady = true;
            fullBodyChecksum = crypto.createHash('sha256').update(localBytes).digest('hex');
          }
        } catch { /* Rebuild invalid local reference. */ }
      }
      if ((!fullBodyReady || !fullBodyReferenceUrl) && this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
        try {
          const restored = await restoreFullCharacterReference(this.cloudinary, hash);
          if (restored) {
            const check = validateCartoonAssetBuffer(restored.data, 'png');
            if (check.ok && check.width && check.height) {
              fs.mkdirSync(characterDir, { recursive: true });
              const tempPath = fullBodyPath + '.' + process.pid + '.restore.tmp';
              fs.writeFileSync(tempPath, restored.data);
              fs.renameSync(tempPath, fullBodyPath);
              fullBodyReady = true;
              fullBodyUrl = restored.secureUrl;
              fullBodyReferenceUrl = restored.secureUrl;
              fullBodyChecksum = restored.checksumSha256;
              cacheHits++;
              cloudinaryReusedCount++;
            }
          }
        } catch { cloudinaryFailedCount++; }
      }
      if (!fullBodyReady && this.leonardoArtworkProvider?.getConfiguration().configured) {
        try {
          const prompt = buildFullCharacterReferencePrompt(character);
          const generated = await this.leonardoArtworkProvider.generate({
            requestId: 'character-' + hash.slice(0, 32),
            kind: 'character_reference',
            characterIdentityKey: hash,
            metadata: { characterId: character.id, characterName: character.name },
            prompt: prompt + ' The final output must be a clean isolated character cutout with a genuinely transparent alpha channel.',
            negativePrompt: '3D, photorealistic, multiple people, cropped body, extra limbs, malformed hands, text, logo, watermark, busy background, solid background',
            width: 1024,
            height: 1024,
            numSteps: 25,
          });
          const imageBytes = generated.data;
          const check = validateCartoonAssetBuffer(imageBytes, 'png');
          if (!check.ok || !check.width || !check.height || imageBytes.length > 10 * 1024 * 1024 ||
              !hasTransparentPngPixels(imageBytes)) {
            throw new Error('Cloudflare character master must be a valid transparent PNG; refusing a non-transparent identity reference.');
          }
          fs.mkdirSync(characterDir, { recursive: true });
          const tempPath = fullBodyPath + '.' + process.pid + '.tmp';
          fs.writeFileSync(tempPath, imageBytes);
          fs.renameSync(tempPath, fullBodyPath);
          fullBodyReady = true;
          fullBodyChecksum = generated.sha256;
          if (this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
            const saved = await saveFullCharacterReference(this.cloudinary, character, imageBytes, check.width, check.height, prompt);
            if (saved.ok && saved.secureUrl) {
              fullBodyUrl = saved.secureUrl;
              fullBodyReferenceUrl = saved.secureUrl;
              if (saved.reused) cloudinaryReusedCount++; else cloudinaryUploadedCount++;
            } else {
              cloudinaryFailedCount++;
            }
          }
          generatedCount++;
          assets.push({ type: 'character_reference', id: character.id, cached: false, source: 'cloudflare-workers-ai', model: generated.modelId, checksumSha256: fullBodyChecksum, cloudinaryUrl: fullBodyUrl ?? null });
        } catch {
          // Keep the existing hosted raster compatibility path available; no provider is enabled by default.
        }
      }
      if (fullBodyReady && !fullBodyReferenceUrl) {
        const localReference = fs.readFileSync(fullBodyPath);
        // SenseNova accepts an image data URL when Cloudinary persistence is unavailable.
        if (localReference.length <= 5 * 1024 * 1024) {
          fullBodyReferenceUrl = `data:image/png;base64,${localReference.toString('base64')}`;
        }
      }
      if (process.env.REQUIRE_HOSTED_RASTER_ARTWORK !== 'false') {
        const fullBodyBytes = fullBodyReady && fs.existsSync(fullBodyPath) ? fs.readFileSync(fullBodyPath) : null;
        const validReference = Boolean(fullBodyReferenceUrl &&
          (/^https:\/\//i.test(fullBodyReferenceUrl) || /^data:image\/png;base64,/i.test(fullBodyReferenceUrl)));
        if (!fullBodyBytes || !hasTransparentPngPixels(fullBodyBytes) || !validReference) {
          throw new Error(`A verified transparent hosted-raster master reference is required for ${character.id}. Refusing unconditioned character-part generation.`);
        }
      }
      // Generate real, identity-conditioned articulated raster parts. Each part is
      // cached independently and accepted only when it is a valid transparent PNG.
      // Missing/invalid parts are deliberately left to the existing procedural rig fallback.
      const partUrls: Record<string, string> = {};
      const partDir = path.join(characterDir, 'parts');
      for (const part of CHARACTER_BODY_PARTS) {
        const partPrompt = buildCharacterPartPrompt(character, part);
        const partPath = path.join(partDir, `${part}.png`);
        let partBytes: Buffer | null = null;
        if (fs.existsSync(partPath)) {
          try {
            const cachedBytes = fs.readFileSync(partPath);
            const cachedCheck = validateCartoonAssetBuffer(cachedBytes, 'png');
            if (cachedCheck.ok && cachedCheck.width && cachedCheck.height &&
                hasTransparentPngPixels(cachedBytes)) partBytes = cachedBytes;
          } catch { /* Rebuild invalid cached part. */ }
        }
        if (!partBytes && this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
          try {
            const restoredPart = await restoreCartoonArtworkFromLibrary(this.cloudinary, {
              kind: 'character_part',
              prompt: partPrompt,
            });
            if (restoredPart && hasTransparentPngPixels(restoredPart.data)) {
              const restoredCheck = validateCartoonAssetBuffer(restoredPart.data, 'png');
              if (restoredCheck.ok && restoredCheck.width && restoredCheck.height) {
                fs.mkdirSync(partDir, { recursive: true });
                const restoreTemp = `${partPath}.${process.pid}.restore.tmp`;
                fs.writeFileSync(restoreTemp, restoredPart.data);
                fs.renameSync(restoreTemp, partPath);
                partBytes = restoredPart.data;
                cacheHits++;
                cloudinaryReusedCount++;
              }
            }
          } catch { cloudinaryFailedCount++; }
        }
        if (!partBytes && fullBodyReferenceUrl && this.leonardoArtworkProvider?.getConfiguration().configured) {
          const generatedPart = await this.leonardoArtworkProvider.generate({
            requestId: `character-part-${hash.slice(0, 16)}-${part}`,
            kind: 'character_part',
            characterIdentityKey: hash,
            referenceImageUrl: fullBodyReferenceUrl,
            metadata: { characterId: character.id, bodyPart: part, view: 'three_quarter' },
            prompt: `${partPrompt} Use the supplied master image as the strict identity reference. Extract only the requested articulated component; preserve its exact colors, costume details, proportions and painted finish. Transparent alpha is mandatory.`,
            negativePrompt: 'different character, changed costume, extra body parts, background, shadow, text, watermark, 3D, photorealistic',
            width: 768,
            height: 768,
          });
          const generatedCheck = validateCartoonAssetBuffer(generatedPart.data, 'png');
          if (!generatedCheck.ok || !generatedCheck.width || !generatedCheck.height ||
              !hasTransparentPngPixels(generatedPart.data) || generatedPart.data.length > 10 * 1024 * 1024) {
            throw new Error(`Reference-conditioned character part ${part} failed PNG/alpha validation for ${character.id}.`);
          }
          fs.mkdirSync(partDir, { recursive: true });
          const temp = `${partPath}.${process.pid}.generated.tmp`;
          fs.writeFileSync(temp, generatedPart.data);
          fs.renameSync(temp, partPath);
          partBytes = generatedPart.data;
          generatedCount++;
          const saved = await saveArtworkIfAvailable(this.cloudinary, {
            kind: 'character_part',
            data: partBytes,
            checksumSha256: generatedPart.sha256,
            width: generatedCheck.width,
            height: generatedCheck.height,
            prompt: partPrompt,
            characterIdentityKey: hash,
            tags: ['frameforge', '2d-cartoon', 'character-part', 'reference-conditioned', part],
            metadata: { characterId: character.id, bodyPart: part, view: 'three_quarter', sourceProvider: generatedPart.providerId, modelId: generatedPart.modelId },
          });
          if (saved.uploaded) cloudinaryUploadedCount++;
          if (saved.reused) cloudinaryReusedCount++;
        }
        if (partBytes) partUrls[part] = partPath;
      }


      // Reuse only previously verified raster view assets; never synthesize identity-sensitive views without reference conditioning.
      const viewPartUrls: Partial<Record<CharacterViewAngle, Record<string, string>>> = {
        three_quarter: { ...partUrls },
      };
      // Reuse cached views only; no hosted artwork generation is available.
      const requiredCharacterViews = collectViewsForCharacter(character.id, character.preferredView);
      for (const view of requiredCharacterViews) {
        if (view === 'three_quarter') continue;
        const viewPartDir = path.join(characterDir, 'views', view);
        const viewAssets: Record<string, string> = {};
        const isValidCachedPart = (partPath: string): boolean => {
          try {
            const data = fs.readFileSync(partPath);
            const check = validateCartoonAssetBuffer(data, 'png');
            return check.ok && Boolean(check.width && check.height) && hasTransparentPngPixels(data);
          } catch { return false; }
        };
        const missingBeforeReference = CHARACTER_BODY_PARTS.filter((part) =>
          !isValidCachedPart(path.join(viewPartDir, `${part}.png`)),
        );
        const viewReferencePath = path.join(characterDir, 'views', view, 'full-body-reference.png');
        let viewReferenceUrl = fullBodyReferenceUrl;
        if (missingBeforeReference.length && this.leonardoArtworkProvider?.getConfiguration().configured && fullBodyReferenceUrl) {
          let viewReferenceBytes: Buffer | null = null;
          if (fs.existsSync(viewReferencePath)) {
            const cachedReference = fs.readFileSync(viewReferencePath);
            if (validateCartoonAssetBuffer(cachedReference, 'png').ok && hasTransparentPngPixels(cachedReference)) viewReferenceBytes = cachedReference;
          }
          if (!viewReferenceBytes) {
            const viewPrompt = buildCharacterViewReferencePrompt(character, view);
            const generatedView = await this.leonardoArtworkProvider.generate({
              requestId: `character-view-${hash.slice(0, 16)}-${view}`,
              kind: 'character_pose',
              characterIdentityKey: hash,
              referenceImageUrl: fullBodyReferenceUrl,
              metadata: { characterId: character.id, view },
              prompt: `${viewPrompt} Use the supplied master image as the exact identity reference. Change only the camera angle. Transparent alpha is mandatory.`,
              negativePrompt: 'different person, changed costume, multiple people, scenery, floor, shadow, text, watermark, 3D, photorealistic',
              width: 768,
              height: 1024,
            });
            const viewCheck = validateCartoonAssetBuffer(generatedView.data, 'png');
            if (!viewCheck.ok || !viewCheck.width || !viewCheck.height || !hasTransparentPngPixels(generatedView.data)) {
              throw new Error(`Reference-conditioned ${view} turnaround failed PNG/alpha validation for ${character.id}.`);
            }
            viewReferenceBytes = generatedView.data;
            fs.mkdirSync(path.dirname(viewReferencePath), { recursive: true });
            const temp = `${viewReferencePath}.${process.pid}.tmp`;
            fs.writeFileSync(temp, viewReferenceBytes);
            fs.renameSync(temp, viewReferencePath);
            generatedCount++;
          }
          viewReferenceUrl = `data:image/png;base64,${viewReferenceBytes.toString('base64')}`;
        }
        for (const part of CHARACTER_BODY_PARTS) {
          const partPath = path.join(viewPartDir, `${part}.png`);
          if (isValidCachedPart(partPath)) {
            viewAssets[part] = partPath;
            continue;
          }
          if (viewReferenceUrl && this.leonardoArtworkProvider?.getConfiguration().configured) {
            const viewPartPrompt = buildCharacterPartPrompt(character, part, view);
            const generatedViewPart = await this.leonardoArtworkProvider.generate({
              requestId: `character-view-part-${hash.slice(0, 16)}-${view}-${part}`,
              kind: 'character_part',
              characterIdentityKey: hash,
              referenceImageUrl: viewReferenceUrl,
              metadata: { characterId: character.id, bodyPart: part, view },
              prompt: `${viewPartPrompt} Use the supplied turnaround image as the only source of identity and perspective. Transparent alpha is mandatory.`,
              negativePrompt: 'wrong camera angle, changed character, duplicate limbs, other body parts, scenery, text, watermark, 3D, photorealistic',
              width: 768,
              height: 768,
            });
            const viewPartCheck = validateCartoonAssetBuffer(generatedViewPart.data, 'png');
            if (!viewPartCheck.ok || !viewPartCheck.width || !viewPartCheck.height || !hasTransparentPngPixels(generatedViewPart.data)) {
              throw new Error(`Reference-conditioned ${view}/${part} failed PNG/alpha validation for ${character.id}.`);
            }
            fs.mkdirSync(viewPartDir, { recursive: true });
            const temp = `${partPath}.${process.pid}.tmp`;
            fs.writeFileSync(temp, generatedViewPart.data);
            fs.renameSync(temp, partPath);
            generatedCount++;
          }
          if (isValidCachedPart(partPath)) viewAssets[part] = partPath;
          else if (process.env.REQUIRE_HOSTED_RASTER_ARTWORK !== 'false') {
            throw new Error(`Hosted raster character view part ${view}/${part} is unavailable for ${character.id}; no verified reference-conditioned provider completed it.`);
          }
        }
        viewPartUrls[view] = viewAssets;
        if (process.env.REQUIRE_HOSTED_RASTER_ARTWORK !== 'false') {
          const missing = CHARACTER_BODY_PARTS.filter((part) => !viewAssets[part]);
          if (missing.length) {
            throw new Error(`Required hosted-raster ${view} character rig incomplete for ${character.id}: ${viewAssets ? Object.keys(viewAssets).length : 0}/${CHARACTER_BODY_PARTS.length}; missing: ${missing.join(', ')}. Refusing legacy artwork fallback.`);
          }
        }
      }

      // Reuse only previously verified facial overlays and visemes.
      const expressionUrls: Partial<Record<CharacterExpression, Record<'eyebrows' | 'eyelids' | 'mouth', string>>> = {};
      const visemeUrls: Partial<Record<MouthViseme, string>> = {};
      const requestedExpressions = Array.from(new Set(
        (episode.scenes ?? []).flatMap((scene) =>
          scene.characters.filter((placement) => placement.characterId === character.id).map((placement) => placement.expression),
        ),
      ));
      const faceAssetDir = path.join(characterDir, 'face');
      const materializeFacePng = async (
        assetKey: string,
        prompt: string,
        requestId: string,
        metadata: Record<string, unknown>,
      ): Promise<string | null> => {
        const assetPath = path.join(faceAssetDir, `${assetKey}.png`);
        let bytes: Buffer | null = null;
        if (fs.existsSync(assetPath)) {
          try {
            const cached = fs.readFileSync(assetPath);
            const check = validateCartoonAssetBuffer(cached, 'png');
            if (check.ok && check.width && check.height && hasTransparentPngPixels(cached)) bytes = cached;
          } catch { /* Rebuild invalid facial PNGs. */ }
        }
        if (!bytes && this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
          try {
            const restored = await restoreCartoonArtworkFromLibrary(this.cloudinary, { kind: 'character_expression', prompt });
            if (restored && hasTransparentPngPixels(restored.data)) {
              const check = validateCartoonAssetBuffer(restored.data, 'png');
              if (check.ok && check.width && check.height) {
                bytes = restored.data;
                cacheHits++;
                cloudinaryReusedCount++;
              }
            }
          } catch { cloudinaryFailedCount++; }
        }
        if (!bytes && fullBodyReferenceUrl && this.leonardoArtworkProvider?.getConfiguration().configured) {
          const generatedFace = await this.leonardoArtworkProvider.generate({
            requestId,
            kind: 'character_expression',
            characterIdentityKey: hash,
            referenceImageUrl: fullBodyReferenceUrl,
            metadata: Object.fromEntries(Object.entries(metadata).filter((entry): entry is [string, string | number | boolean] =>
              typeof entry[1] === 'string' || typeof entry[1] === 'number' || typeof entry[1] === 'boolean')),
            prompt: `${prompt} Use the supplied master image as the exact identity reference. Preserve facial design and produce only this isolated overlay with transparent alpha.`,
            negativePrompt: 'different face, changed skin tone, full head, background, text, watermark, 3D, photorealistic',
            width: 512,
            height: 512,
          });
          const generatedFaceCheck = validateCartoonAssetBuffer(generatedFace.data, 'png');
          if (!generatedFaceCheck.ok || !generatedFaceCheck.width || !generatedFaceCheck.height ||
              !hasTransparentPngPixels(generatedFace.data)) {
            throw new Error(`Reference-conditioned facial asset ${assetKey} failed PNG/alpha validation for ${character.id}.`);
          }
          bytes = generatedFace.data;
          generatedCount++;
          const saved = await saveArtworkIfAvailable(this.cloudinary, {
            kind: 'character_expression',
            data: bytes,
            checksumSha256: generatedFace.sha256,
            width: generatedFaceCheck.width,
            height: generatedFaceCheck.height,
            prompt,
            characterIdentityKey: hash,
            tags: ['frameforge', '2d-cartoon', 'character-face', 'reference-conditioned', assetKey],
            metadata: { characterId: character.id, assetKey, sourceProvider: generatedFace.providerId, modelId: generatedFace.modelId },
          });
          if (saved.uploaded) cloudinaryUploadedCount++;
          if (saved.reused) cloudinaryReusedCount++;
        }
        if (!bytes) return null;
        fs.mkdirSync(faceAssetDir, { recursive: true });
        if (!fs.existsSync(assetPath)) {
          const temp = `${assetPath}.${process.pid}.tmp`;
          fs.writeFileSync(temp, bytes);
          fs.renameSync(temp, assetPath);
        }
        return assetPath;
      };

      for (const expression of requestedExpressions) {
        const layers: Record<'eyebrows' | 'eyelids' | 'mouth', string> = {} as Record<'eyebrows' | 'eyelids' | 'mouth', string>;
        for (const layer of ['eyebrows', 'eyelids', 'mouth'] as const) {
          const prompt = buildCharacterExpressionPrompt(character, expression, layer);
          const assetPath = await materializeFacePng(
            `expression-${expression}-${layer}`,
            prompt,
            `character-expression-${hash.slice(0, 16)}-${expression}-${layer}`,
            { characterExpression: expression, facialLayer: layer },
          );
          if (assetPath) layers[layer] = assetPath;
        }
        if (Object.keys(layers).length) expressionUrls[expression] = layers;
      }

      for (const viseme of ALL_MOUTH_VISEMES) {
        const prompt = buildCharacterVisemePrompt(character, viseme);
        const assetPath = await materializeFacePng(
          `viseme-${viseme}`,
          prompt,
          `character-viseme-${hash.slice(0, 16)}-${viseme}`,
          { mouthViseme: viseme, facialLayer: 'viseme' },
        );
        if (assetPath) visemeUrls[viseme] = assetPath;
      }

      if (process.env.REQUIRE_HOSTED_RASTER_ARTWORK !== 'false') {
        const missingExpressions = requestedExpressions.flatMap((expression) =>
          (['eyebrows', 'eyelids', 'mouth'] as const)
            .filter((layer) => !expressionUrls[expression]?.[layer])
            .map((layer) => `${expression}/${layer}`),
        );
        const missingVisemes = ALL_MOUTH_VISEMES.filter((viseme) => !visemeUrls[viseme]);
        if (missingExpressions.length || missingVisemes.length) {
          throw new Error(`Required hosted-raster facial artwork incomplete for ${character.id}; missing expressions: ${missingExpressions.join(', ') || 'none'}; missing visemes: ${missingVisemes.join(', ') || 'none'}. Refusing procedural facial fallback.`);
        }
      }

      if (process.env.REQUIRE_HOSTED_RASTER_ARTWORK !== 'false' && Object.keys(partUrls).length !== CHARACTER_BODY_PARTS.length) {
        const missingParts = CHARACTER_BODY_PARTS.filter((part) => !partUrls[part]);
        throw new Error(`Required hosted-raster character rig artwork incomplete for ${character.id}: ${Object.keys(partUrls).length}/${CHARACTER_BODY_PARTS.length} valid transparent parts; missing: ${missingParts.join(', ')}. Refusing procedural SVG fallback.`);
      }
      const fullBodyHasTransparentPixels = fullBodyReady && hasTransparentPngPixels(fs.readFileSync(fullBodyPath));
      if (fullBodyReady) {
        character.rigAssetPack = {
          ...(character.rigAssetPack ?? {}),
          fullBodyImagePath: fullBodyPath,
          ...(fullBodyUrl ? { fullBodyImageUrl: fullBodyUrl } : {}),
          ...(fullBodyChecksum ? { fullBodyChecksumSha256: fullBodyChecksum } : {}),
          fullBodyHasTransparentPixels,
          fullBodyCutoutImagePath: fullBodyHasTransparentPixels ? fullBodyPath : undefined,
          fullBodyCutoutImageUrl: fullBodyHasTransparentPixels ? fullBodyUrl : undefined,
        };
      }
      const marker = path.join(this.cacheRootDir, 'characters', character.id, hash, 'pack.json');
      const requestedViews = collectViewsForCharacter(character.id, character.preferredView);
      const cachedManifest = fs.existsSync(marker) ? readCachedPack(marker) : null;
      if (cachedManifest) {
        cacheHits++;
        const rasterizedCached = rasterizeCharacterPack(cachedManifest, this.requireRasterized);
        const attachedPack = {
          packId: cachedManifest.packId,
          version: cachedManifest.version,
          hash: cachedManifest.packHash ?? hash,
          views: {
            ...attachGeneratedPartsToRigViews(rasterizedCached.views, partUrls),
            ...Object.fromEntries(Object.entries(viewPartUrls).map(([view, parts]) => [
              view,
              { ...(rasterizedCached.views?.[view] ?? {}), ...(parts ?? {}) },
            ])),
          },
          expressions: { ...(cachedManifest.expressions ?? {}), ...Object.fromEntries(Object.entries(expressionUrls).map(([expression, layers]) => [expression, { ...(cachedManifest.expressions?.[expression as CharacterExpression] ?? {}), ...layers }])) },
          visemes: { ...(rasterizedCached.visemes ?? {}), ...visemeUrls },
          ...(Object.keys(partUrls).length ? { partUrls } : {}),
          ...(fullBodyReady ? {
            fullBodyImagePath: fullBodyPath,
            ...(fullBodyUrl ? { fullBodyImageUrl: fullBodyUrl } : {}),
            ...(fullBodyChecksum ? { fullBodyChecksumSha256: fullBodyChecksum } : {}),
            fullBodyHasTransparentPixels,
            ...(fullBodyHasTransparentPixels ? {
              fullBodyCutoutImagePath: fullBodyPath,
              ...(fullBodyUrl ? { fullBodyCutoutImageUrl: fullBodyUrl } : {}),
            } : {}),
          } : {}),
        };
        character.rigAssetPack = attachedPack;
      characterPacks[character.id] = attachedPack;
        assets.push({
          type: 'character',
          id: character.id,
          cached: true,
          packHash: attachedPack.hash,
          viewsPrepared: requestedViews,
          rigAssetPack: attachedPack,
        });
        continue;
      }

      const pack = materializeCharacterAssetPack({
        design: character,
        cacheRootDir: this.cacheRootDir,
        activeView: requestedViews[0] ?? 'front',
      });
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, JSON.stringify(pack.manifest));
      generatedCount++;
      const rasterizedManifest = rasterizeCharacterPack(pack.manifest, this.requireRasterized);
      const attachedPack = {
        packId: pack.manifest.packId,
        version: pack.manifest.version,
        hash: pack.manifest.packHash,
        views: {
          ...attachGeneratedPartsToRigViews(rasterizedManifest.views, partUrls),
          ...Object.fromEntries(Object.entries(viewPartUrls).map(([view, parts]) => [
            view,
            { ...(rasterizedManifest.views?.[view] ?? {}), ...(parts ?? {}) },
          ])),
        },
        expressions: { ...(pack.manifest.expressions ?? {}), ...Object.fromEntries(Object.entries(expressionUrls).map(([expression, layers]) => [expression, { ...(pack.manifest.expressions?.[expression as CharacterExpression] ?? {}), ...layers }])) },
        visemes: { ...(rasterizedManifest.visemes ?? {}), ...visemeUrls },
        ...(Object.keys(partUrls).length ? { partUrls } : {}),
        ...(fullBodyReady ? {
          fullBodyImagePath: fullBodyPath,
          ...(fullBodyUrl ? { fullBodyImageUrl: fullBodyUrl } : {}),
          ...(fullBodyChecksum ? { fullBodyChecksumSha256: fullBodyChecksum } : {}),
          fullBodyHasTransparentPixels,
          ...(fullBodyHasTransparentPixels ? {
            fullBodyCutoutImagePath: fullBodyPath,
            ...(fullBodyUrl ? { fullBodyCutoutImageUrl: fullBodyUrl } : {}),
          } : {}),
        } : {}),
      };
      character.rigAssetPack = attachedPack;
        characterPacks[character.id] = attachedPack;
      assets.push({
        type: 'character',
        id: character.id,
        cached: false,
        packHash: pack.manifest.packHash,
        viewsPrepared: requestedViews,
        rigAssetPack: attachedPack,
      });
    }

    for (const scene of episode.scenes ?? []) {
      const envType = resolveEnvironmentTypeFromScene(scene);
      const timeOfDay = scene.timeOfDay ?? 'day';
      const weather = scene.environmentSpec?.weather ?? 'none';
      const hash = scene.environmentSpec?.packHash ?? computeEnvironmentPackHash({
        environmentType: envType,
        timeOfDay,
        weather,
        lightingTintHex: scene.environmentSpec?.lightingTintHex,
      });
      const marker = path.join(this.cacheRootDir, 'environments', envType, hash, 'pack.json');
      const cachedEnv = fs.existsSync(marker) ? readCachedPack(marker) : null;
      const legacyDiagnosticCacheAllowed = process.env.REQUIRE_HOSTED_RASTER_ARTWORK === 'false' && hasValidLegacyEnvironmentLayerMap(cachedEnv);\n      if (hasVerifiedRasterEnvironmentLayerMap(cachedEnv) || legacyDiagnosticCacheAllowed) {
          cacheHits++;
          const rasterizedCachedEnv = rasterizeEnvironmentPack(cachedEnv, this.requireRasterized, 1600, 900);
          environmentLayersByScene[scene.id] = rasterizedCachedEnv.layers;
          const cachedPackId = cachedEnv.packId ?? `${envType}-${hash}`;
          const cachedPackHash = cachedEnv.packHash ?? hash;
          scene.environmentSpec = {
            ...(scene.environmentSpec ?? {}),
            environmentType: envType,
            packId: cachedPackId,
            packHash: cachedPackHash,
            layerAssetUrls: rasterizedCachedEnv.layers,
          };
          environmentMetaByScene[scene.id] = {
            environmentType: envType,
            packId: cachedPackId,
            packHash: cachedPackHash,
            layers: rasterizedCachedEnv.layers,
          };
          assets.push({
            type: 'environment',
            sceneId: scene.id,
            environmentType: envType,
            cached: true,
            packHash: cachedEnv.packHash ?? hash,
            layerAssetUrls: rasterizedCachedEnv.layers,
          });
        } else {
          const strictRasterEnvironment = process.env.REQUIRE_HOSTED_RASTER_ARTWORK !== 'false';
          // In strict production mode, do not materialize legacy SVG environment
          // planes at all. Build only an in-memory manifest for verified PNG layers.
          const manifest = strictRasterEnvironment
            ? {
                schemaVersion: 1 as const,
                templateId: 'frameforge-env-v2-master',
                version: '2.0.0',
                environmentType: envType,
                kind: scene.environmentSpec?.kind ?? 'outdoor',
                timeOfDay,
                weather,
                packId: `${envType}-${hash}`,
                packHash: hash,
                layers: {} as Record<'sky' | 'far' | 'mid' | 'ground' | 'foreground', string>,
                assetHashes: {} as Record<'sky' | 'far' | 'mid' | 'ground' | 'foreground', string>,
                parallaxDepths: scene.environmentSpec?.parallaxDepths ?? {},
                generatedAt: new Date().toISOString(),
              }
            : materializeEnvironmentPack({
                environmentType: envType,
                timeOfDay,
                weather,
                cacheRootDir: this.cacheRootDir,
                lightingTintHex: scene.environmentSpec?.lightingTintHex,
                parallaxDepths: scene.environmentSpec?.parallaxDepths,
              }).manifest;
          const layerNames = ['sky', 'far', 'mid', 'ground', 'foreground'] as const;
          if (strictRasterEnvironment) {
            if (!this.leonardoArtworkProvider?.getConfiguration().configured) {
              throw new Error(`Hosted raster environment artwork is unavailable for scene ${scene.id} (${envType}); no approved raster provider is configured.`);
            }
            const environmentDir = path.dirname(marker);
            for (const layer of layerNames) {
              const layerPrompt = [
                'Create one richly detailed cinematic 2D animated feature-film environment depth layer for a Bangladeshi family cartoon.',
                `Environment: ${envType}; time: ${timeOfDay}; weather: ${weather}; layer: ${layer}.`,
                layer === 'sky'
                  ? 'Paint the complete sky, atmospheric gradient, clouds and distant light only; no ground, buildings or foreground objects.'
                  : layer === 'far'
                    ? 'Paint only distant skyline, far hills, far buildings and atmospheric silhouettes; keep the near and lower foreground transparent.'
                    : layer === 'mid'
                      ? 'Paint only middle-distance architecture, trees and scene structures; transparent gaps around objects and no sky.'
                      : layer === 'ground'
                        ? 'Paint only the ground plane, path, street, floor and ground texture; transparent above the horizon.'
                        : 'Paint only near-camera framing details, plants, posts and foreground silhouettes; transparent gaps and no sky.',
                'Authentic Bangladesh-specific architecture, vegetation, materials and environmental details appropriate to the setting. Hand-painted high-end 2D animation, nuanced texture, cinematic lighting, layered parallax composition, wide 16:9 frame. No characters, no lettering, no labels, no logos, no watermark, not 3D, not photorealistic.',
                layer === 'sky' ? 'The sky may be fully opaque.' : 'A true transparent alpha channel is mandatory outside the painted objects.',
              ].join(' ');
              const layerPath = path.join(environmentDir, `${layer}.png`);
              let layerBytes: Buffer | null = null;
              if (fs.existsSync(layerPath)) {
                const cachedBytes = fs.readFileSync(layerPath);
                const cachedCheck = validateCartoonAssetBuffer(cachedBytes, 'png');
                if (cachedCheck.ok && cachedCheck.width && cachedCheck.height &&
                    (layer === 'sky' || hasTransparentPngPixels(cachedBytes))) layerBytes = cachedBytes;
              }
              if (!layerBytes && this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
                const restoredLayer = await restoreCartoonArtworkFromLibrary(this.cloudinary, {
                  kind: 'environment_layer',
                  prompt: layerPrompt,
                  environmentType: envType,
                  timeOfDay,
                  weather,
                });
                if (restoredLayer) {
                  const restoredCheck = validateCartoonAssetBuffer(restoredLayer.data, 'png');
                  if (restoredCheck.ok && restoredCheck.width && restoredCheck.height &&
                      (layer === 'sky' || hasTransparentPngPixels(restoredLayer.data))) {
                    layerBytes = restoredLayer.data;
                    cacheHits++;
                    cloudinaryReusedCount++;
                  }
                }
              }
              if (!layerBytes) {
                const generatedLayer = await this.leonardoArtworkProvider.generate({
                  requestId: `environment-${hash.slice(0, 16)}-${layer}`,
                  kind: 'environment_layer',
                  metadata: { sceneId: scene.id, environmentType: envType, timeOfDay, weather, layer },
                  prompt: layerPrompt,
                  negativePrompt: 'characters, people, text, lettering, watermark, logo, collage, frame, 3D, photorealism, wrong depth plane',
                  width: 1536,
                  height: 864,
                });
                const generatedCheck = validateCartoonAssetBuffer(generatedLayer.data, 'png');
                if (!generatedCheck.ok || !generatedCheck.width || !generatedCheck.height ||
                    (layer !== 'sky' && !hasTransparentPngPixels(generatedLayer.data))) {
                  throw new Error(`Generated environment layer ${layer} for scene ${scene.id} failed PNG/alpha validation.`);
                }
                layerBytes = generatedLayer.data;
                generatedCount++;
                const saved = await saveArtworkIfAvailable(this.cloudinary, {
                  kind: 'environment_layer',
                  data: layerBytes,
                  checksumSha256: generatedLayer.sha256,
                  width: generatedCheck.width,
                  height: generatedCheck.height,
                  prompt: layerPrompt,
                  environmentType: envType,
                  timeOfDay,
                  weather,
                  tags: ['frameforge', '2d-cartoon', 'environment-layer', envType, layer],
                  metadata: { sceneId: scene.id, layer, sourceProvider: generatedLayer.providerId, modelId: generatedLayer.modelId },
                });
                if (saved.uploaded) cloudinaryUploadedCount++;
                if (saved.reused) cloudinaryReusedCount++;
              }
              fs.mkdirSync(environmentDir, { recursive: true });
              if (!fs.existsSync(layerPath)) {
                const temp = `${layerPath}.${process.pid}.tmp`;
                fs.writeFileSync(temp, layerBytes);
                fs.renameSync(temp, layerPath);
              }
              manifest.layers[layer] = layerPath;
            }
          }
          fs.mkdirSync(path.dirname(marker), { recursive: true });
          fs.writeFileSync(marker, JSON.stringify(manifest));
          generatedCount++;
          const rasterizedManifest = rasterizeEnvironmentPack(manifest, this.requireRasterized, 1600, 900);
          // Persist the verified raster paths, not the pre-raster SVG paths, so the next
          // episode pass recognizes the complete five-layer environment as a cache hit.
          fs.writeFileSync(marker, JSON.stringify({ ...manifest, layers: rasterizedManifest.layers }));
          environmentLayersByScene[scene.id] = rasterizedManifest.layers;
          scene.environmentSpec = {
            ...(scene.environmentSpec ?? {}),
            environmentType: envType,
            packId: manifest.packId,
            packHash: manifest.packHash,
            layerAssetUrls: rasterizedManifest.layers,
          };
          environmentMetaByScene[scene.id] = {
            environmentType: envType,
            packId: manifest.packId,
            packHash: manifest.packHash,
            layers: rasterizedManifest.layers,
          };
          assets.push({
            type: 'environment',
            sceneId: scene.id,
            environmentType: envType,
            cached: false,
            packHash: manifest.packHash,
            layerAssetUrls: rasterizedManifest.layers,
          });
        }
    }

    const propAssetsByScene: Record<string, Record<string, { filePath: string; kind: string; anchor: any }>> = {};
    let propsGeneratedCount = 0;
    let propsCacheHits = 0;
    for (const scene of episode.scenes ?? []) {
      const sceneProps = scene.environmentSpec?.props ?? [];
      if (sceneProps.length === 0) continue;
      propAssetsByScene[scene.id] = {};
      for (const prop of sceneProps) {
        const expectedPath = getPropAssetPath({ prop, cacheRootDir: this.cacheRootDir });
        const strictRaster = process.env.REQUIRE_HOSTED_RASTER_ARTWORK !== 'false';
        // Strict mode must not even create the legacy SVG placeholder.
        const materialized = strictRaster
          ? { filePath: expectedPath, kind: prop.kind, anchor: getPropAnchor(prop.kind) }
          : materializePropAsset({ prop, cacheRootDir: this.cacheRootDir });
        let finalPropPath = materialized.filePath;
        if (strictRaster) {
          // Strict cartoon mode accepts only generated/previously cached PNG props.
          // It never converts the procedural SVG prop into a production artwork fallback.
          const rasterPath = expectedPath.replace(/\.svg$/i, '.png');
          const prompt = [
            'Create one polished, highly detailed, hand-painted 2D animated film prop as a clean isolated object.',
            `Object: ${prop.kind}; visual state: ${prop.state ?? 'default'}; requested color: ${prop.tintHex ?? 'natural material colors'}.`,
            'Authentic Bangladeshi family-animation art direction, rich material texture, expressive cinematic lighting, clean readable silhouette, centered full object, transparent background, no characters, no text, no labels, no watermark, not 3D, not photorealistic.',
          ].join(' ').slice(0, 11500);
          const identity = crypto.createHash('sha256').update(prompt).digest('hex');
          let propBytes: Buffer | null = null;
          if (fs.existsSync(rasterPath)) {
            try {
              const cached = fs.readFileSync(rasterPath);
              const check = validateCartoonAssetBuffer(cached, 'png');
              if (check.ok && check.width && check.height && hasTransparentPngPixels(cached)) propBytes = cached;
            } catch { /* Rebuild invalid cached raster artwork. */ }
          }
          if (!propBytes && this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
            try {
              const restored = await restoreCartoonArtworkFromLibrary(this.cloudinary, { kind: 'story_prop', prompt });
              if (restored && hasTransparentPngPixels(restored.data)) {
                const check = validateCartoonAssetBuffer(restored.data, 'png');
                if (check.ok && check.width && check.height) {
                  propBytes = restored.data;
                  cacheHits++;
                  cloudinaryReusedCount++;
                }
              }
            } catch { cloudinaryFailedCount++; }
          }
          if (!propBytes && this.leonardoArtworkProvider?.getConfiguration().configured) {
            const generatedProp = await this.leonardoArtworkProvider.generate({
              requestId: `prop-${identity.slice(0, 24)}`,
              kind: 'story_prop',
              metadata: { sceneId: scene.id, propId: prop.id, propKind: prop.kind, state: prop.state ?? 'default' },
              prompt,
              negativePrompt: 'background, floor, cast shadow, cropped object, multiple objects, text, lettering, watermark, logo, 3D, photorealism',
              width: 768,
              height: 768,
            });
            const generatedPropCheck = validateCartoonAssetBuffer(generatedProp.data, 'png');
            if (!generatedPropCheck.ok || !generatedPropCheck.width || !generatedPropCheck.height ||
                !hasTransparentPngPixels(generatedProp.data)) {
              throw new Error(`Generated prop artwork ${prop.kind} failed PNG/transparent-alpha validation.`);
            }
            propBytes = generatedProp.data;
            generatedCount++;
            const saved = await saveArtworkIfAvailable(this.cloudinary, {
              kind: 'story_prop',
              data: propBytes,
              checksumSha256: generatedProp.sha256,
              width: generatedPropCheck.width,
              height: generatedPropCheck.height,
              prompt,
              tags: ['frameforge', '2d-cartoon', 'story-prop', prop.kind],
              metadata: { sceneId: scene.id, propId: prop.id, propKind: prop.kind, sourceProvider: generatedProp.providerId, modelId: generatedProp.modelId },
            });
            if (saved.uploaded) cloudinaryUploadedCount++;
            if (saved.reused) cloudinaryReusedCount++;
          }
          if (!propBytes) throw new Error(`Hosted raster prop artwork is unavailable for scene ${scene.id}, prop ${prop.id}; no approved provider has produced it.`);
          fs.mkdirSync(path.dirname(rasterPath), { recursive: true });
          if (!fs.existsSync(rasterPath)) {
            const temp = `${rasterPath}.${process.pid}.tmp`;
            fs.writeFileSync(temp, propBytes);
            fs.renameSync(temp, rasterPath);
          }
          finalPropPath = rasterPath;
        } else {
          finalPropPath = rasterizeSvgAsset(materialized.filePath, this.requireRasterized);
        }
        prop.assetUrl = finalPropPath;
        propAssetsByScene[scene.id][prop.id] = { ...materialized, filePath: finalPropPath };
        if (fs.existsSync(finalPropPath) && finalPropPath.endsWith('.png')) propsCacheHits++;
        else propsGeneratedCount++;
      }
    }

    // Phase G: Materialize & cache reusable layered SVG animal asset packs (no-op when episode has no animals).
    const animalPacks: Record<string, AnimalRigAssetPack> = {};
    let animalsGeneratedCount = 0;
    let animalsCacheHits = 0;
    for (const animal of episode.animals ?? []) {
      const hash = animal.identityHash ?? computeAnimalIdentityHash(animal);
      const marker = path.join(this.cacheRootDir, 'animals', animal.id, hash, 'pack.json');
      const cachedAnimal = fs.existsSync(marker) ? readCachedPack(marker) : null;
      if (cachedAnimal && cachedAnimal.views && cachedAnimal.expressions) {
        animalsCacheHits++;
        const attachedPack: AnimalRigAssetPack = {
          packId: cachedAnimal.packId ?? `${animal.id}-${hash}`,
          version: cachedAnimal.rigVersion ?? 'animal-rig-v1',
          hash: cachedAnimal.packHash ?? hash,
          species: cachedAnimal.species ?? animal.species,
          views: cachedAnimal.views,
          expressions: cachedAnimal.expressions,
        };
        animalPacks[animal.id] = attachedPack;
        assets.push({
          type: 'animal',
          id: animal.id,
          species: animal.species,
          cached: true,
          packHash: attachedPack.hash,
          rigAssetPack: attachedPack,
        });
      } else {
        const { manifest: animalManifest, packHash } = materializeAnimalAssetPack({
          design: animal,
          cacheRootDir: this.cacheRootDir,
        });
        animalsGeneratedCount++;
        const attachedPack: AnimalRigAssetPack = {
          packId: animalManifest.packId,
          version: animalManifest.rigVersion,
          hash: packHash,
          species: animalManifest.species,
          views: animalManifest.views,
          expressions: animalManifest.expressions,
        };
        animalPacks[animal.id] = attachedPack;
        assets.push({
          type: 'animal',
          id: animal.id,
          species: animal.species,
          cached: false,
          packHash,
          rigAssetPack: attachedPack,
        });
      }
    }

    const cloudinaryStatus = {
      configured: status.cloudinaryConfigured,
      uploadedCount: cloudinaryUploadedCount,
      reusedCount: cloudinaryReusedCount,
      failedCount: cloudinaryFailedCount,
      skipped: !this.syncCloudinary || !status.cloudinaryConfigured,
    };
    const fluxStatus = {
      configured: status.fluxConfigured,
      attempted: false,
      skippedReason: !this.enableOptionalFlux
        ? 'Optional FLUX generation disabled'
        : !status.fluxConfigured
          ? 'FLUX provider is not configured; paid fallback disabled'
          : null,
    };

    return {
      ok: true,
      generatedCount,
      cacheHits,
      propsGeneratedCount,
      propsCacheHits,
      animalsGeneratedCount,
      animalsCacheHits,
      assets,
      characterPacks,
      animalPacks,
      environmentLayersByScene,
      environmentMetaByScene,
      propAssetsByScene,
      cloudinaryStatus,
      fluxStatus,
      // Keep legacy property names for existing callers.
      cloudinary: cloudinaryStatus,
      flux: fluxStatus,
      status,
    };
  }
}
