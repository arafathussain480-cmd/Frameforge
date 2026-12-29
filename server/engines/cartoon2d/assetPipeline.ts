import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { materializeCharacterAssetPack } from './rigs/rig-v2/index.ts';
import { computeCharacterIdentityHash } from './rigs/rig-v2/characterRigSchema.ts';
import { materializeEnvironmentPack } from './environments/environmentArtwork.ts';
import { materializePropAsset } from './environments/propLibrary.ts';
import { computeEnvironmentPackHash, resolveEnvironmentTypeFromScene } from './environments/environmentSchema.ts';
import type { EpisodeManifest } from './types.ts';

function readJson(filePath: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function isUsableAssetPath(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  if (/^https?:\/\//i.test(value)) return true;
  try {
    return fs.statSync(value).isFile() && fs.statSync(value).size > 0;
  } catch {
    return false;
  }
}

function rasterizeSvgAsset(assetPath: string, required = false, width?: number, height?: number): string {
  if (!assetPath || !assetPath.toLowerCase().endsWith('.svg')) return assetPath;
  const sizeSuffix = width && height ? `.w${width}h${height}` : '';
  const pngPath = assetPath.replace(/\.svg$/i, `${sizeSuffix}.png`);
  try {
    if (fs.existsSync(pngPath) && fs.statSync(pngPath).size > 0 &&
        fs.statSync(pngPath).mtimeMs >= fs.statSync(assetPath).mtimeMs) {
      return pngPath;
    }
  } catch {
    // Generate below when the cache entry is absent or stale.
  }
  try {
    const args = width && height
      ? ['--width', String(width), '--height', String(height), '-o', pngPath, assetPath]
      : ['-o', pngPath, assetPath];
    const result = spawnSync('rsvg-convert', args, {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    if (!result.error && result.status === 0 && fs.existsSync(pngPath) && fs.statSync(pngPath).size > 0) {
      return pngPath;
    }
  } catch {
    // The app server may not have librsvg installed; the remote render worker does.
  }
  if (required) throw new Error(`Synfig rasterization failed for ${assetPath}; install librsvg2-bin (rsvg-convert).`);
  return assetPath;
}

function rasterizeAssetMap(map: Record<string, string> | undefined, required = false, width?: number, height?: number): Record<string, string> | undefined {
  if (!map) return undefined;
  return Object.fromEntries(Object.entries(map).map(([key, value]) => [key, rasterizeSvgAsset(value, required, width, height)]));
}

function rasterizeCharacterPack(pack: any, required = false): any {
  if (!pack) return pack;
  const views = pack.views
    ? Object.fromEntries(Object.entries(pack.views).map(([view, parts]) => [view, rasterizeAssetMap(parts as Record<string, string>, required)]))
    : pack.views;
  return {
    ...pack,
    views,
    visemes: rasterizeAssetMap(pack.visemes, required),
  };
}

function rasterizeEnvironmentPack(pack: any, required = false, width?: number, height?: number): any {
  if (!pack?.layers) return pack;
  return { ...pack, layers: rasterizeAssetMap(pack.layers, required, width, height) };
}

function isCharacterPackReady(pack: any): boolean {
  const views = pack?.views;
  if (!views || !views.front || !views.three_quarter || !views.profile || !views.back) return false;
  const paths = Object.values(views).flatMap((view: any) => Object.values(view ?? {}));
  return paths.length >= 26 * 4 && paths.every(isUsableAssetPath);
}

function isEnvironmentPackReady(pack: any): boolean {
  const names = ['sky', 'far', 'mid', 'ground', 'foreground'];
  return names.every((name) => isUsableAssetPath(pack?.layers?.[name]));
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
    const viewBox = svgTag.match(/viewBox=[\\\"']\\s*([0-9.]+)[ ,]+([0-9.]+)[ ,]+([0-9.]+)[ ,]+([0-9.]+)/i);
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
    cloudinary: any;
    fluxProvider: any;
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

    // Materialize or restore every character pack, then attach it to the manifest
    // consumed by the Synfig compiler. V1 characters are deliberately left alone.
    for (const character of episode.characters ?? []) {
      if (character.rigVersion !== 'synfig-rig-v2' && episode.rigCompilerVersion !== 'synfig-rig-v2') continue;
      const hash = computeCharacterIdentityHash(character);
      const marker = path.join(this.cacheRootDir, 'characters', character.id, hash, 'pack.json');
      let pack = isCharacterPackReady(character.rigAssetPack) ? character.rigAssetPack : null;
      let characterCached = Boolean(pack);
      if (characterCached) cacheHits++;

      if (!pack && fs.existsSync(marker)) {
        const cached = readJson(marker);
        if (isCharacterPackReady(cached)) {
          pack = cached;
          characterCached = true;
          cacheHits++;
        }
      }

      if (!pack) {
        const materialized = materializeCharacterAssetPack({
          design: character,
          cacheRootDir: this.cacheRootDir,
          activeView: 'front',
        });
        pack = materialized.manifest;
        generatedCount++;
      }

      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, JSON.stringify(pack));
      character.rigAssetPack = { ...rasterizeCharacterPack(pack, this.requireRasterized), hash } as any;
      assets.push({ type: 'character', id: character.id, cached: characterCached, packHash: hash });
    }

    // Every scene receives its own correctly-hashed environment pack. This fixes the
    // previous first-scene-only preparation and connects all five SVG layers to Synfig.
    for (const scene of episode.scenes ?? []) {
      const envType = resolveEnvironmentTypeFromScene(scene);
      const timeOfDay = scene.timeOfDay ?? 'day';
      const weather = scene.environmentSpec?.weather ?? 'none';
      const hash = computeEnvironmentPackHash({
        environmentType: envType,
        timeOfDay,
        weather,
        lightingTintHex: scene.environmentSpec?.lightingTintHex,
      });
      const marker = path.join(this.cacheRootDir, 'environments', envType, hash, 'pack.json');
      let pack = fs.existsSync(marker) ? readJson(marker) : null;
      let environmentCached = isEnvironmentPackReady(pack);

      if (!environmentCached) {
        const generated = materializeEnvironmentPack({
          environmentType: envType,
          timeOfDay,
          weather,
          cacheRootDir: this.cacheRootDir,
          lightingTintHex: scene.environmentSpec?.lightingTintHex,
          parallaxDepths: scene.environmentSpec?.parallaxDepths,
        });
        pack = generated.manifest;
        environmentCached = false;
        fs.mkdirSync(path.dirname(marker), { recursive: true });
        fs.writeFileSync(marker, JSON.stringify(pack));
        generatedCount++;
      } else {
        cacheHits++;
      }

      scene.environmentSpec = {
        ...(scene.environmentSpec ?? {}),
        environmentType: envType,
        packId: pack.packId,
        packVersion: pack.version,
        packHash: pack.packHash,
        templateId: pack.templateId,
        parallaxDepths: scene.environmentSpec?.parallaxDepths ?? pack.parallaxDepths,
        layerAssetUrls: { ...rasterizeEnvironmentPack(pack, this.requireRasterized, episode.width ?? 1280, episode.height ?? 720).layers },
      };

      // Props are local SVG assets: no paid image service, no remote dependency.
      for (const prop of scene.environmentSpec.props ?? []) {
        const materializedProp = materializePropAsset({ prop, cacheRootDir: this.cacheRootDir });
        prop.assetUrl = rasterizeSvgAsset(materializedProp.filePath, this.requireRasterized);
      }
      assets.push({ type: 'environment', id: scene.id, cached: environmentCached, packHash: pack.packHash });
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
      assets,
      cloudinaryStatus,
      fluxStatus,
      // Keep legacy property names for existing callers.
      cloudinary: cloudinaryStatus,
      flux: fluxStatus,
      status,
    };
  }
}
