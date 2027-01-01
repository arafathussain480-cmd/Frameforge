import crypto from 'node:crypto';
import type { MediaStorageAdapter } from '../../../storage/types.ts';
import { queryDb } from '../../../db/client.ts';

export interface CartoonArtworkLibraryInput {
  kind: 'character_reference' | 'character_expression' | 'character_pose' | 'character_part' | 'environment_background' | 'story_prop' | 'animal_reference';
  providerId?: string;
  modelId?: string;
  data: Buffer;
  checksumSha256: string;
  width: number;
  height: number;
  prompt: string;
  tags?: string[];
  characterIdentityKey?: string;
  environmentType?: string;
  timeOfDay?: string;
  weather?: string;
  assetVersion?: number;
  commercialLicenseStatus?: string;
  metadata?: Record<string, unknown>;
}

export interface CartoonArtworkLibraryResult {
  ok: boolean;
  reused: boolean;
  uploaded: boolean;
  publicId: string | null;
  secureUrl: string | null;
  message: string;
}

/**
 * Stores generated artwork in Cloudinary and indexes metadata in Neon.
 * Cloudinary credentials remain server-side. This helper never invokes a paid
 * image provider and never enables FLUX.
 */
export async function saveCartoonArtworkToLibrary(
  storage: MediaStorageAdapter,
  input: CartoonArtworkLibraryInput,
  options: { dbQuery?: typeof queryDb } = {},
): Promise<CartoonArtworkLibraryResult> {
  const cfg = storage.getConfiguration();
  if (!cfg.configured || storage.providerId !== 'cloudinary') {
    return { ok: false, reused: false, uploaded: false, publicId: null, secureUrl: null, message: 'Cloudinary is not configured; artwork remains in the local cache.' };
  }
  if (!Buffer.isBuffer(input.data) || input.data.length === 0 || input.data.length > 10 * 1024 * 1024) {
    return { ok: false, reused: false, uploaded: false, publicId: null, secureUrl: null, message: 'Artwork must be a non-empty image no larger than 10 MB.' };
  }
  if (!/^[a-f0-9]{64}$/i.test(input.checksumSha256) || input.width < 1 || input.height < 1) {
    return { ok: false, reused: false, uploaded: false, publicId: null, secureUrl: null, message: 'Artwork checksum or dimensions are invalid.' };
  }

  const assetHash = crypto.createHash('sha256')
    .update(input.kind).update('\0').update(input.checksumSha256.toLowerCase()).digest('hex');
  const publicId = `frameforge/library/${input.kind}/${assetHash}`;
  let secureUrl: string | null = null;
  let uploaded = false;

  const existing = await (storage as MediaStorageAdapter & {
    checkExists?: (key: string, resourceType: 'image') => Promise<{ exists: boolean; url: string | null }>;
  }).checkExists?.(publicId, 'image');
  if (existing?.exists && existing.url) {
    secureUrl = existing.url;
  } else {
    const result = await storage.upload({
      key: `${publicId}.png`,
      data: input.data,
      contentType: 'image/png',
      expectedSha256: input.checksumSha256,
    });
    if (!result.ok || !result.publicUrl) {
      return { ok: false, reused: false, uploaded: false, publicId: null, secureUrl: null, message: result.message };
    }
    secureUrl = result.publicUrl;
    uploaded = true;
  }

  const resolvedProviderId =
    input.providerId ??
    (typeof input.metadata?.providerId === 'string' ? input.metadata.providerId : null) ??
    'provider-neutral-free';
  const resolvedModelId =
    input.modelId ??
    (typeof input.metadata?.modelId === 'string' ? input.metadata.modelId : null) ??
    'unknown';
  const resolvedVersion =
    typeof input.assetVersion === 'number' && Number.isInteger(input.assetVersion) && input.assetVersion >= 1
      ? input.assetVersion
      : 1;
  const resolvedLicense =
    input.commercialLicenseStatus ??
    (typeof input.metadata?.commercialLicenseNotice === 'string'
      ? input.metadata.commercialLicenseNotice.slice(0, 240)
      : null);
  const runQuery = options.dbQuery ?? queryDb;

  if ((process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres') {
    await runQuery(
      `INSERT INTO cartoon_artwork_assets
        (id, asset_hash, asset_kind, provider_id, model_id, cloudinary_public_id, secure_url, checksum_sha256,
         width, height, size_bytes, prompt, character_identity_key, environment_type,
         time_of_day, weather, tags, metadata, asset_version, commercial_license_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::text[],$18::jsonb,$19,$20)
       ON CONFLICT (asset_hash) DO UPDATE SET
         secure_url = EXCLUDED.secure_url,
         provider_id = EXCLUDED.provider_id,
         model_id = EXCLUDED.model_id,
         asset_version = GREATEST(cartoon_artwork_assets.asset_version, EXCLUDED.asset_version),
         commercial_license_status = COALESCE(EXCLUDED.commercial_license_status, cartoon_artwork_assets.commercial_license_status),
         updated_at = now()`,
      [
        `art_${assetHash.slice(0, 24)}`, assetHash, input.kind,
        resolvedProviderId, resolvedModelId,
        publicId, secureUrl,
        input.checksumSha256.toLowerCase(), input.width, input.height, input.data.length,
        input.prompt.slice(0, 12000), input.characterIdentityKey ?? null,
        input.environmentType ?? null, input.timeOfDay ?? null, input.weather ?? null,
        [...new Set((input.tags ?? []).map(t => t.trim().toLowerCase()).filter(Boolean))].slice(0, 64),
        JSON.stringify(input.metadata ?? {}),
        resolvedVersion,
        resolvedLicense,
      ],
    );
  }

  return { ok: true, reused: !uploaded, uploaded, publicId, secureUrl, message: uploaded ? 'Artwork uploaded to Cloudinary library.' : 'Existing Cloudinary artwork reused.' };
}


export interface CartoonArtworkLibraryLookup {
  kind: CartoonArtworkLibraryInput['kind'];
  prompt: string;
  characterIdentityKey?: string;
  environmentType?: string;
  timeOfDay?: string;
  weather?: string;
}

/**
 * Restores a previously generated image from Cloudinary when no live artwork
 * provider is available. Rejected assets are never returned; downloaded bytes
 * are SHA-256 checked before they can enter the local render cache.
 */
export async function restoreCartoonArtworkFromLibrary(
  storage: MediaStorageAdapter,
  lookup: CartoonArtworkLibraryLookup,
  options: { dbQuery?: typeof queryDb } = {},
): Promise<{ data: Buffer; width: number; height: number; checksumSha256: string; secureUrl: string } | null> {
  if (!storage.getConfiguration().configured || storage.providerId !== 'cloudinary') return null;
  if ((process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() !== 'postgres') return null;

  const runQuery = options.dbQuery ?? queryDb;
  const found = await runQuery<{
    secure_url: string;
    checksum_sha256: string;
    width: number;
    height: number;
  }>(
    `SELECT secure_url, checksum_sha256, width, height
       FROM cartoon_artwork_assets
      WHERE asset_kind = $1
        AND prompt = $2
        AND COALESCE(environment_type, '') = COALESCE($3, '')
        AND COALESCE(time_of_day, '') = COALESCE($4, '')
        AND COALESCE(weather, '') = COALESCE($5, '')
        AND ($6::text IS NULL OR character_identity_key = $6)
        AND approval_status <> 'rejected'
      ORDER BY CASE WHEN approval_status = 'approved' THEN 0 ELSE 1 END,
               created_at DESC
      LIMIT 1`,
    [
      lookup.kind,
      lookup.prompt.slice(0, 12000),
      lookup.environmentType ?? null,
      lookup.timeOfDay ?? null,
      lookup.weather ?? null,
      lookup.characterIdentityKey ?? null,
    ],
  );
  const row = found.rows[0];
  if (!row?.secure_url || !/^[a-f0-9]{64}$/i.test(row.checksum_sha256)) return null;

  const downloaded = await storage.download(row.secure_url, row.checksum_sha256);
  if (!downloaded.ok || !downloaded.data || downloaded.checksumMatched !== true) return null;
  return {
    data: downloaded.data,
    width: Number(row.width),
    height: Number(row.height),
    checksumSha256: row.checksum_sha256.toLowerCase(),
    secureUrl: row.secure_url,
  };
}
