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
import type { SdxlArtworkProvider } from './artwork/sdxlArtworkProvider.ts';
import {
  CloudflareLeonardoArtworkProvider,
  LeonardoArtworkError,
  type CloudflareLeonardoModelId,
} from './artwork/leonardoArtworkProvider.ts';
import { restoreCartoonArtworkFromLibrary, saveCartoonArtworkToLibrary } from './artwork/cartoonArtworkLibrary.ts';
import { attachGeneratedPartsToRigViews, buildCharacterExpressionPrompt, buildCharacterPartPrompt, buildCharacterViewReferencePrompt, buildCharacterVisemePrompt, buildFullCharacterReferencePrompt, restoreFullCharacterReference, saveFullCharacterReference } from './artwork/characterArtworkLibrary.ts';
import { hasTransparentPngPixels } from './artwork/pngTransparency.ts';
import { validateGeneratedImageBuffer } from '../images/validation.ts';
import {
  evaluateCartoonProductionReadiness,
  type CartoonProductionReadinessReport,
} from './artwork/productionReadiness.ts';
import { hasVerifiedLocalManualCharacterPack } from './artwork/manualCharacterPackImporter.ts';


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
  private sdxlArtworkProvider?: SdxlArtworkProvider;
  private cloudflareLeonardoProvider?: CloudflareLeonardoArtworkProvider;

  constructor(options: {
    cacheRootDir: string;
    cloudinary?: any;
    fluxProvider?: any;
    syncCloudinary?: boolean;
    enableOptionalFlux?: boolean;
    requireRasterized?: boolean;
    sdxlArtworkProvider?: SdxlArtworkProvider;
    cloudflareLeonardoProvider?: CloudflareLeonardoArtworkProvider;
  }) {
    this.cacheRootDir = options.cacheRootDir;
    this.cloudinary = options.cloudinary;
    this.fluxProvider = options.fluxProvider;
    this.syncCloudinary = options.syncCloudinary ?? true;
    this.enableOptionalFlux = options.enableOptionalFlux ?? false;
    this.requireRasterized = options.requireRasterized ?? false;
    this.sdxlArtworkProvider = options.sdxlArtworkProvider;
    this.cloudflareLeonardoProvider = options.cloudflareLeonardoProvider;
  }

  private getActiveEnvironmentProvider(): { provider: string; eligible: boolean } {
    const cfConfig = this.cloudflareLeonardoProvider?.getConfiguration();
    if (cfConfig?.eligibleForLiveGeneration) {
      return { provider: cfConfig.provider, eligible: true };
    }
    if (this.sdxlArtworkProvider?.getConfiguration().configured) {
      return { provider: 'sdxl-comfyui', eligible: true };
    }
    return { provider: 'none', eligible: false };
  }

  public getServiceStatus() {
    const cloud = this.cloudinary?.getConfiguration?.() ?? { configured: false };
    const flux = this.fluxProvider?.getConfiguration?.() ?? { configured: false };
    const cfLeonardo = this.cloudflareLeonardoProvider?.getConfiguration();
    const activeEnv = this.getActiveEnvironmentProvider();
    return {
      cloudinaryConfigured: Boolean(cloud.configured),
      fluxConfigured: Boolean(flux.configured),
      paidFallbackEnabled: false,
      sdxlArtworkConfigured: Boolean(this.sdxlArtworkProvider?.getConfiguration().configured),
      cloudflareLeonardoConfigured: Boolean(cfLeonardo?.configured),
      cloudflareLeonardoEligible: Boolean(cfLeonardo?.eligibleForLiveGeneration),
      geminiImageBlockedByZeroCostPolicy: true,
      activeProvider: activeEnv.provider,
    };
  }

  // Backwards-compatible alias.
  public getStatus() {
    return this.getServiceStatus();
  }

  public evaluateReadiness(episode: EpisodeManifest): CartoonProductionReadinessReport {
    return evaluateCartoonProductionReadiness(episode, {
      strictModeEnabled:
        process.env.REQUIRE_SDXL_ARTWORK === 'true' || process.env.REQUIRE_AI_RASTER_ARTWORK === 'true',
      cloudflareLeonardoConfig: this.cloudflareLeonardoProvider?.getConfiguration() ?? null,
      sdxlWorkerConfigured: Boolean(this.sdxlArtworkProvider?.getConfiguration().configured),
    });
  }

  public async prepareEpisodeAssets(episode: EpisodeManifest) {
    fs.mkdirSync(this.cacheRootDir, { recursive: true });
    const isStrictRasterMode = () =>
      process.env.REQUIRE_SDXL_ARTWORK === 'true' || process.env.REQUIRE_AI_RASTER_ARTWORK === 'true';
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

    const materializeSdxlEnvironment = async (scene: EpisodeManifest['scenes'][number], environmentType: string, timeOfDay: string, weather: string): Promise<{
      filePath: string;
      source: string;
      model: string;
      checksumSha256: string;
      width: number;
      height: number;
      estimatedNeurons: number | null;
      costUsd: null;
      costStatus: string;
    } | null> => {
      const prompt = [
        'Cinematic highly detailed 2D animated film background, hand-painted layered environment art',
        `Setting: ${environmentType}`,
        `Scene: ${scene.title}`,
        `Story action: ${scene.actionSummary || scene.backgroundDescription || scene.title}`,
        `Visual description: ${scene.backgroundDescription || scene.title}`,
        `Time: ${timeOfDay}; weather: ${weather}`,
        'Bangladeshi visual authenticity when the scene is rural or local, rich natural textures, atmospheric perspective, carefully composed wide establishing background, no characters, no lettering, no watermark, strictly 2D animation, not 3D, not photorealistic',
      ].join('. ').slice(0, 11_500);
      const identity = crypto.createHash('sha256').update(prompt).digest('hex');
      const targetDir = path.join(this.cacheRootDir, 'environments', 'sdxl');
      const targetPath = path.join(targetDir, `${identity}.png`);
      const metaPath = path.join(targetDir, `${identity}.meta.json`);
      for (const cachedExt of ['png', 'jpg', 'webp'] as const) {
        const candidatePath = path.join(targetDir, `${identity}.${cachedExt}`);
        if (!fs.existsSync(candidatePath)) continue;
        try {
          const cachedBytes = fs.readFileSync(candidatePath);
          const cached = cachedExt === 'png'
            ? validateCartoonAssetBuffer(cachedBytes, 'png')
            : validateGeneratedImageBuffer(cachedBytes);
          if (cached.ok && cached.width && cached.height) {
            let meta: Record<string, unknown> = {};
            try {
              if (fs.existsSync(metaPath)) meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            } catch { /* ignore unreadable sidecar */ }
            return {
              filePath: candidatePath,
              source: typeof meta.source === 'string' ? meta.source : 'cached-raster',
              model: typeof meta.model === 'string' ? meta.model : 'unknown',
              checksumSha256: crypto.createHash('sha256').update(cachedBytes).digest('hex'),
              width: cached.width,
              height: cached.height,
              estimatedNeurons: typeof meta.estimatedNeurons === 'number' ? meta.estimatedNeurons : null,
              costUsd: null,
              costStatus: typeof meta.costStatus === 'string' ? meta.costStatus : 'unverified',
            };
          }
        } catch { /* Rebuild a corrupt cache entry. */ }
      }
      try {
        // Cloudinary is the durable library cache: restore verified artwork before
        // calling any upstream generation endpoint.
        if (this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
          const restored = await restoreCartoonArtworkFromLibrary(this.cloudinary, {
            kind: 'environment_background',
            prompt,
            environmentType,
            timeOfDay,
            weather,
          });
          if (restored) {
            const validation = validateCartoonAssetBuffer(restored.data, 'png');
            if (validation.ok && validation.width && validation.height) {
              fs.mkdirSync(targetDir, { recursive: true });
              const tempPath = `${targetPath}.${process.pid}.restore.tmp`;
              fs.writeFileSync(tempPath, restored.data);
              fs.renameSync(tempPath, targetPath);
              cacheHits++;
              return {
                filePath: targetPath,
                source: 'cloudinary-library',
                model: 'cached-approved-raster',
                checksumSha256: restored.checksumSha256,
                width: validation.width,
                height: validation.height,
                estimatedNeurons: null,
                costUsd: null,
                costStatus: 'reused_cached_asset',
              };
            }
          }
        }

        // Priority 1 (no-GPU): Cloudflare Workers AI Leonardo opaque background generation
        // Strictly gated by CLOUDFLARE_AI_ENABLE=true + CLOUDFLARE_AI_ZERO_COST_CONFIRMED=true.
        if (this.cloudflareLeonardoProvider?.getConfiguration().eligibleForLiveGeneration) {
          const envModelRaw = (process.env.CLOUDFLARE_LEONARDO_ENV_MODEL ?? '').trim();
          const cfModel: CloudflareLeonardoModelId =
            envModelRaw === '@cf/leonardo/lucid-origin'
              ? '@cf/leonardo/lucid-origin'
              : '@cf/leonardo/phoenix-1.0';
          const cfResult = await this.cloudflareLeonardoProvider.generate({
            requestId: `env-cf-${identity.slice(0, 28)}`,
            modelId: cfModel,
            prompt: prompt.slice(0, 2000),
            negativePrompt: '3D render, live action, photorealistic, text, logo, watermark, characters, blurry, low detail',
            width: 1024,
            height: 576,
          });
          const ext = cfResult.imageInfo.extension === 'jpg' ? 'jpg' : cfResult.imageInfo.extension === 'webp' ? 'webp' : 'png';
          const cfPath = path.join(targetDir, `${identity}.${ext}`);
          fs.mkdirSync(targetDir, { recursive: true });
          const tempPath = `${cfPath}.${process.pid}.tmp`;
          fs.writeFileSync(tempPath, cfResult.imageBuffer);
          fs.renameSync(tempPath, cfPath);
          const metaRecord = {
            source: cfResult.provider,
            transport: cfResult.transport,
            model: cfResult.modelId,
            upstreamModelIdentifier: cfResult.upstreamModelIdentifier,
            requestId: cfResult.requestId,
            sha256: cfResult.sha256,
            width: cfResult.width,
            height: cfResult.height,
            hasTransparentPixels: cfResult.hasTransparentPixels,
            estimatedNeurons: cfResult.estimatedNeurons,
            actualNeurons: cfResult.actualNeurons,
            usageSource: cfResult.usageSource,
            costUsd: cfResult.costUsd,
            costStatus: cfResult.costStatus,
            billingTrack: cfResult.billingTrack,
          };
          fs.writeFileSync(path.join(targetDir, `${identity}.meta.json`), JSON.stringify(metaRecord, null, 2));
          generatedCount++;
          if (this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured && ext === 'png') {
            try {
              const libraryResult = await saveCartoonArtworkToLibrary(this.cloudinary, {
                kind: 'environment_background',
                data: cfResult.imageBuffer,
                checksumSha256: cfResult.sha256,
                width: cfResult.width,
                height: cfResult.height,
                prompt,
                environmentType,
                timeOfDay,
                weather,
                tags: ['frameforge', 'cloudflare-workers-ai', cfResult.modelId, '2d-cartoon', environmentType, timeOfDay, weather],
                metadata: { sceneId: scene.id, ...metaRecord },
              });
              if (libraryResult.ok) {
                if (libraryResult.uploaded) cloudinaryUploadedCount++;
                if (libraryResult.reused) cloudinaryReusedCount++;
              } else {
                cloudinaryFailedCount++;
              }
            } catch {
              cloudinaryFailedCount++;
            }
          }
          return {
            filePath: cfPath,
            source: cfResult.provider,
            model: cfResult.modelId,
            checksumSha256: cfResult.sha256,
            width: cfResult.width,
            height: cfResult.height,
            estimatedNeurons: cfResult.estimatedNeurons,
            costUsd: null,
            costStatus: cfResult.costStatus,
          };
        }

        if (!this.sdxlArtworkProvider?.getConfiguration().configured) return null;
        const result = await this.sdxlArtworkProvider.generate({
          requestId: `env-${identity.slice(0, 32)}`,
          kind: 'environment_background',
          prompt,
          negativePrompt: '3D render, live action, photorealistic, text, logo, watermark, characters, blurry, low detail',
          width: 1024,
          height: 1024,
          sceneId: scene.id,
        });
        const response = await fetch(result.imageUrl, { signal: AbortSignal.timeout(60_000) });
        if (!response.ok) throw new Error(`SDXL image download failed with HTTP ${response.status}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        const validation = validateCartoonAssetBuffer(bytes, 'png');
        if (!validation.ok || !validation.width || !validation.height) throw new Error('SDXL worker returned an invalid PNG environment asset');
        fs.mkdirSync(targetDir, { recursive: true });
        const tempPath = `${targetPath}.${process.pid}.tmp`;
        fs.writeFileSync(tempPath, bytes);
        fs.renameSync(tempPath, targetPath);
        const checksumSha256 = crypto.createHash('sha256').update(bytes).digest('hex');

        // Persist only genuine raster artwork. Procedural SVG placeholders are
        // intentionally excluded from the professional artwork library.
        if (this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
          try {
            const libraryResult = await saveCartoonArtworkToLibrary(this.cloudinary, {
              kind: 'environment_background',
              data: bytes,
              checksumSha256,
              width: validation.width,
              height: validation.height,
              prompt,
              environmentType,
              timeOfDay,
              weather,
              tags: ['frameforge', 'sdxl', '2d-cartoon', environmentType, timeOfDay, weather],
              metadata: { sceneId: scene.id, requestId: result.requestId, seed: result.seed, model: result.model },
            });
            if (libraryResult.ok) {
              if (libraryResult.uploaded) cloudinaryUploadedCount++;
              if (libraryResult.reused) cloudinaryReusedCount++;
            } else {
              cloudinaryFailedCount++;
            }
          } catch {
            // Cloudinary/DB indexing failure must not discard a valid local artwork.
            cloudinaryFailedCount++;
          }
        }
        return {
          filePath: targetPath,
          source: 'sdxl-comfyui',
          model: result.model,
          checksumSha256,
          width: validation.width,
          height: validation.height,
          estimatedNeurons: null,
          costUsd: null,
          costStatus: 'self_hosted_gpu_unverified',
        };
      } catch (err) {
        // Never silently swallow quota, billing, auth, or strict-mode provider failures.
        if (
          err instanceof LeonardoArtworkError &&
          (err.code === 'quota_exhausted' || err.code === 'billing_required' || err.code === 'auth_failed' || err.code === 'zero_cost_unconfirmed')
        ) {
          throw err;
        }
        if (isStrictRasterMode()) {
          throw err;
        }
        return null;
      }
    };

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
      if (!fullBodyReady && this.sdxlArtworkProvider?.getConfiguration().configured) {
        try {
          const prompt = buildFullCharacterReferencePrompt(character);
          const identityRequestId = 'character-' + hash.slice(0, 32);
          const generated = await this.sdxlArtworkProvider.generate({
            requestId: identityRequestId,
            kind: 'character_reference',
            prompt,
            negativePrompt: '3D, photorealistic, multiple people, cropped body, extra limbs, malformed hands, text, logo, watermark, busy background',
            width: 1024,
            height: 1024,
            characterId: character.id,
            characterIdentityKey: hash,
          });
          const imageResponse = await fetch(generated.imageUrl, { signal: AbortSignal.timeout(60000) });
          if (!imageResponse.ok) throw new Error('SDXL character image download failed: HTTP ' + imageResponse.status);
          const imageBytes = Buffer.from(await imageResponse.arrayBuffer());
          const check = validateCartoonAssetBuffer(imageBytes, 'png');
          if (!check.ok || !check.width || !check.height || imageBytes.length > 10 * 1024 * 1024) throw new Error('SDXL returned an invalid or oversized full-character PNG');
          fs.mkdirSync(characterDir, { recursive: true });
          const tempPath = fullBodyPath + '.' + process.pid + '.tmp';
          fs.writeFileSync(tempPath, imageBytes);
          fs.renameSync(tempPath, fullBodyPath);
          fullBodyReady = true;
          fullBodyReferenceUrl = generated.imageUrl;
          fullBodyChecksum = crypto.createHash('sha256').update(imageBytes).digest('hex');
          if (this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
            try {
              const saved = await saveFullCharacterReference(this.cloudinary, character, imageBytes, check.width, check.height, prompt);
              if (saved.ok) {
                fullBodyUrl = saved.secureUrl ?? undefined;
                if (saved.reused) cloudinaryReusedCount++; else cloudinaryUploadedCount++;
              } else cloudinaryFailedCount++;
            } catch { cloudinaryFailedCount++; }
          }
          generatedCount++;
          assets.push({ type: 'character_reference', id: character.id, cached: false, source: 'sdxl-comfyui', checksumSha256: fullBodyChecksum, cloudinaryUrl: fullBodyUrl ?? null });
        } catch { /* Keep existing articulated rig operational when GPU is offline. */ }
      }
      if (isStrictRasterMode()) {
        const fullBodyBytes = fullBodyReady && fs.existsSync(fullBodyPath) ? fs.readFileSync(fullBodyPath) : null;
        const verifiedManualLocal = hasVerifiedLocalManualCharacterPack(characterDir, character);
        const hasRemoteRef = Boolean(fullBodyReferenceUrl && /^https:\/\//i.test(fullBodyReferenceUrl));
        if (!fullBodyBytes || !hasTransparentPngPixels(fullBodyBytes) || (!hasRemoteRef && !verifiedManualLocal)) {
          throw new Error(`Strict SDXL character generation requires a verified transparent full-body PNG and HTTPS identity reference for ${character.id}. Refusing unconditioned character-part generation.`);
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
        if (!partBytes && this.sdxlArtworkProvider?.getConfiguration().configured) {
          try {
            const generatedPart = await this.sdxlArtworkProvider.generate({
              requestId: `character-part-${hash.slice(0, 20)}-${part}`,
              kind: 'character_part',
              characterPart: part as CharacterBodyPart,
              characterId: character.id,
              characterIdentityKey: hash,
              prompt: partPrompt,
              negativePrompt: 'multiple body parts, full person, extra limbs, duplicate component, opaque background, scenery, text, watermark, 3D, photorealistic',
              width: 512,
              height: 512,
              ...(fullBodyReferenceUrl && /^https:\/\//i.test(fullBodyReferenceUrl)
                ? { referenceImageUrls: [fullBodyReferenceUrl], referenceDenoiseStrength: 0.28 }
                : {}),
            });
            const partResponse = await fetch(generatedPart.imageUrl, { signal: AbortSignal.timeout(60_000) });
            if (!partResponse.ok) throw new Error(`SDXL part download failed with HTTP ${partResponse.status}`);
            const generatedBytes = Buffer.from(await partResponse.arrayBuffer());
            const partCheck = validateCartoonAssetBuffer(generatedBytes, 'png');
            if (!partCheck.ok || !partCheck.width || !partCheck.height ||
                generatedBytes.length > 10 * 1024 * 1024 || !hasTransparentPngPixels(generatedBytes)) {
              throw new Error(`SDXL part ${part} failed PNG/transparency validation`);
            }
            fs.mkdirSync(partDir, { recursive: true });
            const partTemp = `${partPath}.${process.pid}.tmp`;
            fs.writeFileSync(partTemp, generatedBytes);
            fs.renameSync(partTemp, partPath);
            partBytes = generatedBytes;
            generatedCount++;
            if (this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
              try {
                const savedPart = await saveCartoonArtworkToLibrary(this.cloudinary, {
                  kind: 'character_part',
                  data: generatedBytes,
                  checksumSha256: crypto.createHash('sha256').update(generatedBytes).digest('hex'),
                  width: partCheck.width,
                  height: partCheck.height,
                  prompt: partPrompt,
                  characterIdentityKey: hash,
                  tags: ['frameforge', 'sdxl', '2d-cartoon', 'character-part', part],
                  metadata: { characterId: character.id, characterName: character.name, characterPart: part, requestId: generatedPart.requestId, seed: generatedPart.seed, model: generatedPart.model },
                });
                if (savedPart.ok) {
                  if (savedPart.uploaded) cloudinaryUploadedCount++;
                  if (savedPart.reused) cloudinaryReusedCount++;
                } else cloudinaryFailedCount++;
              } catch { cloudinaryFailedCount++; }
            }
          } catch {
            // Keep this rig slot on its tested procedural fallback; do not attach
            // a malformed, opaque, or identity-unverified generated image.
          }
        }
        if (partBytes) partUrls[part] = partPath;
      }


      // Build independent SDXL PNG part sets for every camera angle. Each angle
      // is first conditioned on a transparent identity-locked turnaround reference.
      const viewPartUrls: Partial<Record<CharacterViewAngle, Record<string, string>>> = {
        three_quarter: { ...partUrls },
      };
      // Generate only camera views used by this episode; unused turnarounds waste GPU quota.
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
        let viewReferenceUrl: string | undefined;
        if (missingBeforeReference.length) {
          if (!fullBodyReferenceUrl || !/^https:\/\//i.test(fullBodyReferenceUrl)) {
            if (isStrictRasterMode()) {
              throw new Error(`SDXL ${view} turnaround for ${character.id} requires a public HTTPS master identity reference.`);
            }
          } else {
            const viewPrompt = buildCharacterViewReferencePrompt(character, view);
            const viewRequestId = `character-view-${hash.slice(0, 16)}-${view}`;
            const viewReference = await this.sdxlArtworkProvider?.generate({
              requestId: viewRequestId,
              kind: 'character_pose',
              prompt: viewPrompt,
              negativePrompt: 'wrong camera angle, three-quarter view, front view, duplicate person, multiple people, cropped body, missing feet, opaque background, scenery, text, watermark, 3D, photorealistic',
              width: 1024,
              height: 1024,
              characterId: character.id,
              characterIdentityKey: hash,
              referenceImageUrls: [fullBodyReferenceUrl],
              referenceDenoiseStrength: 0.48,
            });
            if (viewReference) {
              const response = await fetch(viewReference.imageUrl, { signal: AbortSignal.timeout(60000) });
              if (!response.ok) throw new Error(`SDXL ${view} turnaround download failed: HTTP ${response.status}`);
              const bytes = Buffer.from(await response.arrayBuffer());
              const check = validateCartoonAssetBuffer(bytes, 'png');
              // Match the SDXL worker's 15 MiB PNG delivery limit. The previous
              // 10 MiB client-only cap rejected valid, transparent 1024px turnarounds.
              const hasAlphaCutout = hasTransparentPngPixels(bytes);
              if (!check.ok || !check.width || !check.height || bytes.length > 15 * 1024 * 1024 || !hasAlphaCutout) {
                throw new Error(
                  `SDXL ${view} turnaround failed PNG validation for ${character.id}: ` +
                  `valid=${check.ok}, dimensions=${check.width ?? 0}x${check.height ?? 0}, ` +
                  `bytes=${bytes.length}, alphaCutout=${hasAlphaCutout}`,
                );
              }
              viewReferenceUrl = viewReference.imageUrl;
              const refPath = path.join(characterDir, 'views', `${view}-reference.png`);
              fs.mkdirSync(path.dirname(refPath), { recursive: true });
              const temp = `${refPath}.${process.pid}.tmp`;
              fs.writeFileSync(temp, bytes);
              fs.renameSync(temp, refPath);
              generatedCount++;
              assets.push({
                type: 'character_view_reference',
                id: character.id,
                view,
                source: 'sdxl-comfyui',
                checksumSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
                imagePath: refPath,
                seed: viewReference.seed,
              });
            }
          }
        }
        for (const part of CHARACTER_BODY_PARTS) {
          const partPath = path.join(viewPartDir, `${part}.png`);
          if (isValidCachedPart(partPath)) {
            viewAssets[part] = partPath;
            continue;
          }
          if (!viewReferenceUrl || !this.sdxlArtworkProvider?.getConfiguration().configured) continue;
          const prompt = buildCharacterPartPrompt(character, part, view);
          try {
            const generated = await this.sdxlArtworkProvider.generate({
              requestId: `character-part-${hash.slice(0, 16)}-${view}-${part}`,
              kind: 'character_part',
              characterPart: part as CharacterBodyPart,
              characterId: character.id,
              characterIdentityKey: hash,
              prompt,
              negativePrompt: 'wrong camera angle, multiple body parts, full person, extra limbs, duplicate component, opaque background, scenery, text, watermark, 3D, photorealistic',
              width: 512,
              height: 512,
              referenceImageUrls: [viewReferenceUrl],
              referenceDenoiseStrength: 0.28,
            });
            const response = await fetch(generated.imageUrl, { signal: AbortSignal.timeout(60000) });
            if (!response.ok) throw new Error(`SDXL ${view}/${part} download failed: HTTP ${response.status}`);
            const bytes = Buffer.from(await response.arrayBuffer());
            const check = validateCartoonAssetBuffer(bytes, 'png');
            if (!check.ok || !check.width || !check.height || bytes.length > 10 * 1024 * 1024 || !hasTransparentPngPixels(bytes)) {
              throw new Error(`SDXL ${view}/${part} failed transparent PNG validation`);
            }
            fs.mkdirSync(viewPartDir, { recursive: true });
            const temp = `${partPath}.${process.pid}.tmp`;
            fs.writeFileSync(temp, bytes);
            fs.renameSync(temp, partPath);
            viewAssets[part] = partPath;
            generatedCount++;
            if (this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
              try {
                const saved = await saveCartoonArtworkToLibrary(this.cloudinary, {
                  kind: 'character_part',
                  data: bytes,
                  checksumSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
                  width: check.width,
                  height: check.height,
                  prompt,
                  characterIdentityKey: hash,
                  tags: ['frameforge', 'sdxl', '2d-cartoon', 'character-part', view, part],
                  metadata: { characterId: character.id, characterName: character.name, characterView: view, characterPart: part, requestId: generated.requestId, seed: generated.seed, model: generated.model },
                });
                if (saved.ok) {
                  if (saved.uploaded) cloudinaryUploadedCount++;
                  if (saved.reused) cloudinaryReusedCount++;
                } else cloudinaryFailedCount++;
              } catch { cloudinaryFailedCount++; }
            }
          } catch (error) {
            if (isStrictRasterMode()) {
              throw new Error(`Required SDXL character view asset failed for ${character.id} ${view}/${part}: ${error instanceof Error ? error.message : 'unknown error'}`);
            }
          }
        }
        viewPartUrls[view] = viewAssets;
        if (isStrictRasterMode()) {
          const missing = CHARACTER_BODY_PARTS.filter((part) => !viewAssets[part]);
          if (missing.length) {
            throw new Error(`Required SDXL ${view} character rig incomplete for ${character.id}: ${viewAssets ? Object.keys(viewAssets).length : 0}/${CHARACTER_BODY_PARTS.length}; missing: ${missing.join(', ')}. Refusing legacy artwork fallback.`);
          }
        }
      }

      // Materialize SDXL facial expression overlays and all eight lip-sync visemes.
      // These are transparent PNGs conditioned on the same full-body identity reference.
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
        if (!bytes && this.sdxlArtworkProvider?.getConfiguration().configured) {
          if (!fullBodyReferenceUrl || !/^https:\/\//i.test(fullBodyReferenceUrl)) return null;
          try {
            const generated = await this.sdxlArtworkProvider.generate({
              requestId,
              kind: 'character_expression',
              prompt,
              negativePrompt: 'full face, full body, opaque background, extra facial parts, duplicate features, scenery, text, watermark, 3D, photorealistic',
              width: 512,
              height: 512,
              characterId: character.id,
              characterIdentityKey: hash,
              referenceImageUrls: [fullBodyReferenceUrl],
              referenceDenoiseStrength: 0.24,
            });
            const response = await fetch(generated.imageUrl, { signal: AbortSignal.timeout(60000) });
            if (!response.ok) throw new Error(`SDXL facial asset download failed: HTTP ${response.status}`);
            const generatedBytes = Buffer.from(await response.arrayBuffer());
            const check = validateCartoonAssetBuffer(generatedBytes, 'png');
            if (!check.ok || !check.width || !check.height || generatedBytes.length > 10 * 1024 * 1024 ||
                !hasTransparentPngPixels(generatedBytes)) throw new Error('SDXL facial asset failed transparent PNG validation');
            bytes = generatedBytes;
            generatedCount++;
            if (this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
              try {
                const saved = await saveCartoonArtworkToLibrary(this.cloudinary, {
                  kind: 'character_expression',
                  data: generatedBytes,
                  checksumSha256: crypto.createHash('sha256').update(generatedBytes).digest('hex'),
                  width: check.width,
                  height: check.height,
                  prompt,
                  characterIdentityKey: hash,
                  tags: ['frameforge', 'sdxl', '2d-cartoon', 'character-face'],
                  metadata: { characterId: character.id, characterName: character.name, requestId: generated.requestId, seed: generated.seed, model: generated.model, ...metadata },
                });
                if (saved.ok) {
                  if (saved.uploaded) cloudinaryUploadedCount++;
                  if (saved.reused) cloudinaryReusedCount++;
                } else cloudinaryFailedCount++;
              } catch { cloudinaryFailedCount++; }
            }
          } catch {
            return null;
          }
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

      if (isStrictRasterMode()) {
        const missingExpressions = requestedExpressions.flatMap((expression) =>
          (['eyebrows', 'eyelids', 'mouth'] as const)
            .filter((layer) => !expressionUrls[expression]?.[layer])
            .map((layer) => `${expression}/${layer}`),
        );
        const missingVisemes = ALL_MOUTH_VISEMES.filter((viseme) => !visemeUrls[viseme]);
        if (missingExpressions.length || missingVisemes.length) {
          throw new Error(`Required SDXL facial artwork incomplete for ${character.id}; missing expressions: ${missingExpressions.join(', ') || 'none'}; missing visemes: ${missingVisemes.join(', ') || 'none'}. Refusing procedural facial fallback.`);
        }
      }

      if (isStrictRasterMode() && Object.keys(partUrls).length !== CHARACTER_BODY_PARTS.length) {
        const missingParts = CHARACTER_BODY_PARTS.filter((part) => !partUrls[part]);
        throw new Error(`Required SDXL character rig artwork incomplete for ${character.id}: ${Object.keys(partUrls).length}/${CHARACTER_BODY_PARTS.length} valid transparent parts; missing: ${missingParts.join(', ')}. Refusing procedural SVG fallback.`);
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

    // Zero-cost pre-flight before generating opaque environment backgrounds in strict mode:
    // never spend Cloudflare Neurons on backgrounds if uncached props or animals are guaranteed to fail closed.
    if (isStrictRasterMode()) {
      const sdxlConfigured = Boolean(this.sdxlArtworkProvider?.getConfiguration().configured);
      if (!sdxlConfigured) {
        if ((episode.animals ?? []).length > 0) {
          throw new Error(
            `Strict raster mode refuses procedural SVG animal packs (${(episode.animals ?? []).map((a) => a.id).join(', ')}). Stopped before generating environment backgrounds.`,
          );
        }
        const uncachedProps: string[] = [];
        for (const s of episode.scenes ?? []) {
          for (const prop of s.environmentSpec?.props ?? []) {
            const expectedPath = getPropAssetPath({ prop, cacheRootDir: this.cacheRootDir });
            const rasterPath = expectedPath.replace(/\.svg$/i, '.png');
            let validCached = false;
            if (fs.existsSync(rasterPath)) {
              try {
                const cached = fs.readFileSync(rasterPath);
                const check = validateCartoonAssetBuffer(cached, 'png');
                validCached = Boolean(check.ok && check.width && check.height && hasTransparentPngPixels(cached));
              } catch { /* invalid cache */ }
            }
            if (!validCached) uncachedProps.push(`${s.id}:${prop.id}`);
          }
        }
        if (uncachedProps.length > 0 && !(this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured)) {
          throw new Error(
            `Required SDXL raster prop artwork is unavailable (${uncachedProps.join(', ')}). Refusing SVG fallback and stopped before spending Neurons on environment backgrounds.`,
          );
        }
      }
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
      const sdxlEnvironment = await materializeSdxlEnvironment(scene, envType, timeOfDay, weather);
      if (isStrictRasterMode() && !sdxlEnvironment) {
        throw new Error(`Required SDXL environment artwork is unavailable for scene ${scene.id} (${envType}). Refusing procedural environment fallback.`);
      }
      if (isStrictRasterMode()) {
        // Strict production mode: verified AI raster provider supplies the background image.
        // Do not materialize, restore, or rasterize the legacy procedural SVG planes.
        const envPath = sdxlEnvironment!.filePath;
        const sdxlLayers: Record<string, string> = {
          sky: '',
          far: envPath,
          mid: '',
          ground: '',
          foreground: '',
        };
        const sdxlPackHash = crypto.createHash('sha256')
          .update(`raster-background:${scene.id}:${envPath}:${sdxlEnvironment!.checksumSha256}`)
          .digest('hex').slice(0, 16);
        environmentLayersByScene[scene.id] = sdxlLayers;
        scene.environmentSpec = {
          ...(scene.environmentSpec ?? {}),
          environmentType: envType,
          packId: `raster-${envType}-${sdxlPackHash}`,
          packHash: sdxlPackHash,
          layerAssetUrls: sdxlLayers,
        };
        environmentMetaByScene[scene.id] = {
          environmentType: envType,
          packId: `raster-${envType}-${sdxlPackHash}`,
          packHash: sdxlPackHash,
          layers: sdxlLayers,
        };
        assets.push({
          type: 'environment',
          sceneId: scene.id,
          environmentType: envType,
          cached: false,
          source: sdxlEnvironment!.source,
          model: sdxlEnvironment!.model,
          checksumSha256: sdxlEnvironment!.checksumSha256,
          width: sdxlEnvironment!.width,
          height: sdxlEnvironment!.height,
          estimatedNeurons: sdxlEnvironment!.estimatedNeurons,
          costUsd: sdxlEnvironment!.costUsd,
          costStatus: sdxlEnvironment!.costStatus,
          imagePath: envPath,
          layerAssetUrls: sdxlLayers,
        });
      } else {
        const cachedEnv = fs.existsSync(marker) ? readCachedPack(marker) : null;
        if (hasCompleteEnvironmentLayerMap(cachedEnv)) {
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
          const { manifest } = materializeEnvironmentPack({
            environmentType: envType,
            timeOfDay,
            weather,
            cacheRootDir: this.cacheRootDir,
            lightingTintHex: scene.environmentSpec?.lightingTintHex,
            parallaxDepths: scene.environmentSpec?.parallaxDepths,
          });
          fs.mkdirSync(path.dirname(marker), { recursive: true });
          fs.writeFileSync(marker, JSON.stringify(manifest));
          generatedCount++;
          const rasterizedManifest = rasterizeEnvironmentPack(manifest, this.requireRasterized, 1600, 900);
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
        const strictRaster = process.env.REQUIRE_SDXL_ARTWORK === 'true' || process.env.REQUIRE_AI_RASTER_ARTWORK === 'true';
        // Strict mode must not even create the legacy SVG placeholder.
        const materialized = strictRaster
          ? { filePath: expectedPath, kind: prop.kind, anchor: getPropAnchor(prop.kind) }
          : materializePropAsset({ prop, cacheRootDir: this.cacheRootDir });
        let propGeneratedThisRun = false;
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
          if (!propBytes) {
            if (!this.sdxlArtworkProvider?.getConfiguration().configured) {
              throw new Error(`Required SDXL raster prop artwork is unavailable for scene ${scene.id}, prop ${prop.id}. Refusing SVG fallback.`);
            }
            const generated = await this.sdxlArtworkProvider.generate({
              requestId: `prop-${identity.slice(0, 32)}`,
              kind: 'story_prop',
              prompt,
              negativePrompt: 'multiple objects, cropped object, opaque background, characters, scenery, text, watermark, 3D, photorealistic, low detail',
              width: 512,
              height: 512,
              sceneId: scene.id,
            });
            const response = await fetch(generated.imageUrl, { signal: AbortSignal.timeout(60000) });
            if (!response.ok) throw new Error(`SDXL prop image download failed with HTTP ${response.status}`);
            propBytes = Buffer.from(await response.arrayBuffer());
            const check = validateCartoonAssetBuffer(propBytes, 'png');
            if (!check.ok || !check.width || !check.height || propBytes.length > 10 * 1024 * 1024 ||
                !hasTransparentPngPixels(propBytes)) {
              throw new Error(`SDXL prop ${prop.id} failed transparent PNG validation.`);
            }
            generatedCount++;
            propGeneratedThisRun = true;
            if (this.syncCloudinary && this.cloudinary?.getConfiguration?.().configured) {
              try {
                const saved = await saveCartoonArtworkToLibrary(this.cloudinary, {
                  kind: 'story_prop',
                  data: propBytes,
                  checksumSha256: crypto.createHash('sha256').update(propBytes).digest('hex'),
                  width: check.width,
                  height: check.height,
                  prompt,
                  tags: ['frameforge', 'sdxl', '2d-cartoon', 'story-prop', prop.kind],
                  metadata: { sceneId: scene.id, propId: prop.id, propKind: prop.kind, requestId: generated.requestId, seed: generated.seed, model: generated.model },
                });
                if (saved.ok) {
                  if (saved.uploaded) cloudinaryUploadedCount++;
                  if (saved.reused) cloudinaryReusedCount++;
                } else cloudinaryFailedCount++;
              } catch { cloudinaryFailedCount++; }
            }
          }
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
        if (propGeneratedThisRun) propsGeneratedCount++;
        else if (fs.existsSync(finalPropPath) && finalPropPath.endsWith('.png')) propsCacheHits++;
        else propsGeneratedCount++;
      }
    }

    // Phase G: Materialize & cache reusable layered SVG animal asset packs (no-op when episode has no animals).
    // Strict raster mode must fail closed instead of silently creating procedural SVG animals.
    if (isStrictRasterMode() && (episode.animals ?? []).length > 0) {
      throw new Error(
        `Strict raster mode refuses procedural SVG animal packs (${(episode.animals ?? []).map((a) => a.id).join(', ')}).`,
      );
    }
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
