import fs from 'node:fs';
import path from 'node:path';
import { materializeCharacterAssetPack } from './rigs/rig-v2/index.ts';
import { computeCharacterIdentityHash } from './rigs/rig-v2/characterRigSchema.ts';
import { materializeEnvironmentPack } from './environments/environmentArtwork.ts';
import { computeEnvironmentPackHash } from './environments/environmentSchema.ts';
import type { EpisodeManifest } from './types.ts';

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

  constructor(options: {
    cacheRootDir: string;
    cloudinary: any;
    fluxProvider: any;
    syncCloudinary?: boolean;
    enableOptionalFlux?: boolean;
  }) {
    this.cacheRootDir = options.cacheRootDir;
    this.cloudinary = options.cloudinary;
    this.fluxProvider = options.fluxProvider;
    this.syncCloudinary = options.syncCloudinary ?? false;
    this.enableOptionalFlux = options.enableOptionalFlux ?? false;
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

    for (const character of episode.characters ?? []) {
      const hash = computeCharacterIdentityHash(character);
      const marker = path.join(this.cacheRootDir, 'characters', character.id, hash, 'pack.json');
      if (fs.existsSync(marker)) {
        cacheHits++;
        assets.push({ type: 'character', id: character.id, cached: true });
        continue;
      }

      const pack = materializeCharacterAssetPack({
        design: character,
        cacheRootDir: this.cacheRootDir,
        activeView: 'front',
      });
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, JSON.stringify(pack.manifest));
      generatedCount++;
      assets.push({ type: 'character', id: character.id, cached: false, packHash: pack.manifest.packHash });
    }

    const scene = episode.scenes?.[0];
    if (scene) {
      const envType = scene.environmentSpec?.environmentType ?? 'village';
      const timeOfDay = scene.timeOfDay ?? 'day';
      const weather = scene.environmentSpec?.weather ?? 'none';
      const hash = scene.environmentSpec?.packHash ?? computeEnvironmentPackHash({
        environmentType: envType,
        timeOfDay,
        weather,
        lightingTintHex: scene.environmentSpec?.lightingTintHex,
      });
      const marker = path.join(this.cacheRootDir, 'environments', envType, hash, 'pack.json');

      if (fs.existsSync(marker)) {
        cacheHits++;
        assets.push({ type: 'environment', cached: true, packHash: hash });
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
        assets.push({ type: 'environment', cached: false, packHash: manifest.packHash });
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
