import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { materializeCharacterAssetPack } from './rigs/rig-v2/index.ts';
import { computeCharacterIdentityHash } from './rigs/rig-v2/characterRigSchema.ts';
import { materializeEnvironmentPack } from './environments/environmentArtwork.ts';
import { computeEnvironmentPackHash, resolveEnvironmentTypeFromScene } from './environments/environmentSchema.ts';
import { materializePropAsset } from './environments/propLibrary.ts';
import { materializeAnimalAssetPack } from './animals/animalRigBuilder.ts';
import { computeAnimalIdentityHash } from './animals/animalDetector.ts';
import type { AnimalRigAssetPack, EpisodeManifest } from './types.ts';



function hasReadableAssetMap(map: unknown): boolean {
  if (!map || typeof map !== 'object') return false;
  const entries = Object.values(map as Record<string, unknown>);
  return entries.length > 0 && entries.every((value) =>
    typeof value === 'string' && value.length > 0 &&
    fs.existsSync(value) && fs.statSync(value).isFile() && fs.statSync(value).size > 0
  );
}

function isCompleteCharacterPack(pack: any): boolean {
  if (!pack?.views || !pack?.visemes || !pack?.expressions) return false;
  const viewMaps = Object.values(pack.views);
  const expressionMaps = Object.values(pack.expressions);
  return viewMaps.length >= 4 &&
    viewMaps.every((parts) => hasReadableAssetMap(parts)) &&
    hasReadableAssetMap(pack.visemes) &&
    expressionMaps.length > 0 &&
    expressionMaps.every((layers) => hasReadableAssetMap(layers));
}

function isCompleteEnvironmentPack(pack: any): boolean {
  return hasReadableAssetMap(pack?.layers) &&
    ['sky', 'far', 'mid', 'ground', 'foreground'].every((name) =>
      typeof pack.layers[name] === 'string'
    );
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
function rasterizeEnvironmentPack(pack: any, required = false, width?: number, height?: number): any {
  if (!pack?.layers) return pack;
  return { ...pack, layers: rasterizeAssetMap(pack.layers, required, width, height) };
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

  constructor(options: {
    cacheRootDir: string;
    cloudinary?: any;
    fluxProvider?: any;
    syncCloudinary?: boolean;
    enableOptionalFlux?: boolean;
    requireRasterized?: boolean;
  }) {
    this.cacheRootDir = options.cacheRootDir;
    this.cloudinary = options.cloudinary;
    this.fluxProvider = options.fluxProvider;
    this.syncCloudinary = options.syncCloudinary ?? false;
    this.enableOptionalFlux = options.enableOptionalFlux ?? false;
    this.requireRasterized = options.requireRasterized ?? false;
  }

  public getServiceStatus() {
    const cloud = this.cloudinary?.getConfiguration?.() ?? { configured: false };
    const flux = this.fluxProvider?.getConfiguration?.() ?? { configured: false };
    return {
      cloudinaryConfigured: Boolean(cloud.configured),
      fluxConfigured: Boolean(flux.configured),
      paidFallbackEnabled: false,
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

    const characterPacks: Record<string, any> = {};
    const environmentLayersByScene: Record<string, Record<string, string>> = {};
    const environmentMetaByScene: Record<string, { environmentType: any; packId: string; packHash: string; layers: Record<string, string> }> = {};

    const collectViewsForCharacter = (characterId: string, preferredView?: string): string[] => {
      const views = new Set<string>();
      if (preferredView) views.add(preferredView);
      for (const scene of episode.scenes ?? []) {
        for (const placement of scene.characters ?? []) {
          if (placement.characterId !== characterId) continue;
          if (placement.view) views.add(placement.view);
          for (const beat of placement.beats ?? []) {
            if (beat.targetView) views.add(beat.targetView);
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
      const marker = path.join(this.cacheRootDir, 'characters', character.id, hash, 'pack.json');
      const requestedViews = collectViewsForCharacter(character.id, character.preferredView);
      const cachedManifest = fs.existsSync(marker) ? readCachedPack(marker) : null;
      if (isCompleteCharacterPack(cachedManifest)) {
        cacheHits++;
        const rasterizedCached = rasterizeCharacterPack(cachedManifest, this.requireRasterized);
        const attachedPack = {
          packId: cachedManifest.packId,
          version: cachedManifest.version,
          hash: cachedManifest.packHash ?? hash,
          views: rasterizedCached.views,
          expressions: cachedManifest.expressions,
          visemes: rasterizedCached.visemes,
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
        views: rasterizedManifest.views,
        expressions: pack.manifest.expressions,
        visemes: rasterizedManifest.visemes,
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

      if (isCompleteEnvironmentPack(cachedEnv)) {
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

    const propAssetsByScene: Record<string, Record<string, { filePath: string; kind: string; anchor: any }>> = {};
    let propsGeneratedCount = 0;
    let propsCacheHits = 0;
    for (const scene of episode.scenes ?? []) {
      const sceneProps = scene.environmentSpec?.props ?? [];
      if (sceneProps.length === 0) continue;
      propAssetsByScene[scene.id] = {};
      for (const prop of sceneProps) {
        const expectedPath = path.join(this.cacheRootDir, 'props', `${String(prop.kind).replace(/[^a-z0-9_-]/gi, '_')}.svg`);
        const existed = fs.existsSync(expectedPath);
        const materialized = materializePropAsset({ prop, cacheRootDir: this.cacheRootDir });
        const rasterizedPropPath = rasterizeSvgAsset(materialized.filePath, this.requireRasterized);
        prop.assetUrl = rasterizedPropPath;
        propAssetsByScene[scene.id][prop.id] = { ...materialized, filePath: rasterizedPropPath };
        if (existed) propsCacheHits++;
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
      uploadedCount: 0,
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
