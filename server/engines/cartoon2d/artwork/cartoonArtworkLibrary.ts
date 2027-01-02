import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MediaStorageAdapter } from '../../../storage/types.ts';
import { queryDb } from '../../../db/client.ts';
import {
  ARTWORK_LIBRARY_CATEGORIES,
  type ArtworkLibraryCategory,
  type ArtworkProvenanceMetadata,
  type ReusableAssetRecord,
} from './artworkFactoryTypes.ts';

export type ExtendedArtworkKind =
  | 'character_reference'
  | 'character_expression'
  | 'character_pose'
  | 'character_part'
  | 'environment_background'
  | 'story_prop'
  | 'animal_reference'
  | ArtworkLibraryCategory;

export interface CartoonArtworkLibraryInput {
  kind: ExtendedArtworkKind;
  category?: ArtworkLibraryCategory;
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
  provenance?: Partial<ArtworkProvenanceMetadata>;
  metadata?: Record<string, unknown>;
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  hasAlphaCutout?: boolean;
}

export interface CartoonArtworkLibraryResult {
  ok: boolean;
  reused: boolean;
  uploaded: boolean;
  publicId: string | null;
  secureUrl: string | null;
  assetId?: string;
  category: ArtworkLibraryCategory;
  message: string;
}

export function normalizeCategory(
  kindOrCategory: ExtendedArtworkKind,
  explicitCategory?: ArtworkLibraryCategory,
): ArtworkLibraryCategory {
  if (explicitCategory && ARTWORK_LIBRARY_CATEGORIES.includes(explicitCategory)) {
    return explicitCategory;
  }
  switch (kindOrCategory) {
    case 'character_reference':
    case 'characters':
      return 'characters';
    case 'character_pose':
    case 'character_views':
      return 'character_views';
    case 'character_expression':
    case 'expressions':
      return 'expressions';
    case 'visemes':
      return 'visemes';
    case 'character_part':
    case 'rig_parts':
      return 'rig_parts';
    case 'environment_background':
    case 'environments':
      return 'environments';
    case 'story_prop':
    case 'animal_reference':
    case 'props':
      return 'props';
    case 'reference_images':
      return 'reference_images';
    case 'approved_production_assets':
      return 'approved_production_assets';
    default:
      return 'reference_images';
  }
}

function defaultLibraryJsonPath(): string {
  return path.resolve(process.cwd(), 'data', 'cartoon-artwork-library.json');
}

export function loadLocalLibraryStore(filePath = defaultLibraryJsonPath()): ReusableAssetRecord[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ReusableAssetRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalLibraryStore(
  records: ReusableAssetRecord[],
  filePath = defaultLibraryJsonPath(),
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
}

/**
 * Stores generated, artist-created, or licensed artwork in Cloudinary
 * and indexes metadata in Neon PostgreSQL (or local JSON fallback).
 * Enforces hash deduplication and strict $0 budget policy.
 */
export async function saveCartoonArtworkToLibrary(
  storage: MediaStorageAdapter,
  input: CartoonArtworkLibraryInput,
  options: { dbQuery?: typeof queryDb; libraryJsonPath?: string } = {},
): Promise<CartoonArtworkLibraryResult> {
  const category = normalizeCategory(input.kind, input.category);
  const cfg = storage.getConfiguration();
  if (!cfg.configured || storage.providerId !== 'cloudinary') {
    return {
      ok: false,
      reused: false,
      uploaded: false,
      publicId: null,
      secureUrl: null,
      category,
      message: 'Cloudinary is not configured; artwork remains in the local cache.',
    };
  }
  if (!Buffer.isBuffer(input.data) || input.data.length === 0 || input.data.length > 10 * 1024 * 1024) {
    return {
      ok: false,
      reused: false,
      uploaded: false,
      publicId: null,
      secureUrl: null,
      category,
      message: 'Artwork must be a non-empty image no larger than 10 MB.',
    };
  }
  if (!/^[a-f0-9]{64}$/i.test(input.checksumSha256) || input.width < 1 || input.height < 1) {
    return {
      ok: false,
      reused: false,
      uploaded: false,
      publicId: null,
      secureUrl: null,
      category,
      message: 'Artwork checksum or dimensions are invalid.',
    };
  }

  const assetHash = crypto
    .createHash('sha256')
    .update(input.kind)
    .update('\0')
    .update(input.checksumSha256.toLowerCase())
    .digest('hex');
  const publicId = `frameforge/library/${input.kind}/${assetHash}`;
  let secureUrl: string | null = null;
  let uploaded = false;

  const existing = await (
    storage as MediaStorageAdapter & {
      checkExists?: (key: string, resourceType: 'image') => Promise<{ exists: boolean; url: string | null }>;
    }
  ).checkExists?.(publicId, 'image');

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
      return {
        ok: false,
        reused: false,
        uploaded: false,
        publicId: null,
        secureUrl: null,
        category,
        message: result.message,
      };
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
      : 'licensed_free_or_permissive');

  const nowIso = new Date().toISOString();
  const assetId = `art_${assetHash.slice(0, 24)}`;
  const cleanTags = [...new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 64);

  const fullProvenance: ArtworkProvenanceMetadata = {
    source: input.provenance?.source ?? (resolvedProviderId.includes('sogni') || resolvedProviderId.includes('leonardo') || resolvedProviderId.includes('sensenova') ? 'ai_generated' : 'artist_created'),
    providerId: resolvedProviderId,
    modelId: resolvedModelId,
    artistOrAuthor: input.provenance?.artistOrAuthor,
    license: input.provenance?.license ?? resolvedLicense,
    commercialUseAllowed: input.provenance?.commercialUseAllowed ?? true,
    costUsd: 0,
    sourceUrl: input.provenance?.sourceUrl,
    originalFileName: input.provenance?.originalFileName,
    importedAt: input.provenance?.importedAt ?? nowIso,
    promptOrDescription: input.prompt.slice(0, 500),
  };

  const assetRecord: ReusableAssetRecord = {
    id: assetId,
    assetHash,
    category,
    assetKind: input.kind,
    providerId: resolvedProviderId,
    modelId: resolvedModelId,
    cloudinaryPublicId: publicId,
    secureUrl,
    checksumSha256: input.checksumSha256.toLowerCase(),
    width: input.width,
    height: input.height,
    sizeBytes: input.data.length,
    prompt: input.prompt.slice(0, 12000),
    characterIdentityKey: input.characterIdentityKey,
    environmentType: input.environmentType,
    timeOfDay: input.timeOfDay,
    weather: input.weather,
    tags: cleanTags,
    assetVersion: resolvedVersion,
    commercialLicenseStatus: resolvedLicense,
    provenance: fullProvenance,
    approvalStatus: input.approvalStatus ?? (category === 'approved_production_assets' ? 'approved' : 'pending'),
    hasAlphaCutout: Boolean(input.hasAlphaCutout),
    usageCount: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const isPg = (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres';
  const runQuery = options.dbQuery ?? queryDb;

  if (isPg) {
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
        assetId,
        assetHash,
        input.kind,
        resolvedProviderId,
        resolvedModelId,
        publicId,
        secureUrl,
        input.checksumSha256.toLowerCase(),
        input.width,
        input.height,
        input.data.length,
        input.prompt.slice(0, 12000),
        input.characterIdentityKey ?? null,
        input.environmentType ?? null,
        input.timeOfDay ?? null,
        input.weather ?? null,
        cleanTags,
        JSON.stringify({ ...(input.metadata ?? {}), provenance: fullProvenance, category }),
        resolvedVersion,
        resolvedLicense,
      ],
    );
  } else {
    // Local JSON store fallback
    const localStore = loadLocalLibraryStore(options.libraryJsonPath);
    const existingIdx = localStore.findIndex((r) => r.assetHash === assetHash);
    if (existingIdx >= 0) {
      localStore[existingIdx] = {
        ...localStore[existingIdx],
        secureUrl,
        assetVersion: Math.max(localStore[existingIdx].assetVersion, resolvedVersion),
        updatedAt: nowIso,
      };
    } else {
      localStore.push(assetRecord);
    }
    saveLocalLibraryStore(localStore, options.libraryJsonPath);
  }

  return {
    ok: true,
    reused: !uploaded,
    uploaded,
    publicId,
    secureUrl,
    assetId,
    category,
    message: uploaded ? 'Artwork uploaded to Cloudinary library.' : 'Existing Cloudinary artwork reused.',
  };
}

export interface CartoonArtworkLibraryLookup {
  kind?: ExtendedArtworkKind;
  category?: ArtworkLibraryCategory;
  prompt?: string;
  characterIdentityKey?: string;
  environmentType?: string;
  timeOfDay?: string;
  weather?: string;
  tags?: string[];
}

/**
 * Finds an approved or available reusable asset in the library before generating a new one.
 */
export async function findReusableArtworkAsset(
  storage: MediaStorageAdapter,
  lookup: CartoonArtworkLibraryLookup,
  options: { dbQuery?: typeof queryDb; libraryJsonPath?: string } = {},
): Promise<ReusableAssetRecord | null> {
  const isPg = (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres';
  const targetCategory = lookup.category ?? (lookup.kind ? normalizeCategory(lookup.kind) : undefined);

  if (isPg) {
    const runQuery = options.dbQuery ?? queryDb;
    const res = await runQuery<{
      id: string;
      asset_hash: string;
      asset_kind: string;
      provider_id: string;
      model_id: string;
      cloudinary_public_id: string;
      secure_url: string;
      checksum_sha256: string;
      width: number;
      height: number;
      size_bytes: number;
      prompt: string;
      character_identity_key: string | null;
      environment_type: string | null;
      time_of_day: string | null;
      weather: string | null;
      tags: string[];
      metadata: Record<string, unknown>;
      asset_version: number;
      commercial_license_status: string;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT * FROM cartoon_artwork_assets
        WHERE approval_status <> 'rejected'
          AND ($1::text IS NULL OR character_identity_key = $1)
          AND ($2::text IS NULL OR environment_type = $2)
          AND ($3::text IS NULL OR asset_kind = $3)
        ORDER BY CASE WHEN approval_status = 'approved' THEN 0 ELSE 1 END,
                 asset_version DESC,
                 created_at DESC
        LIMIT 1`,
      [
        lookup.characterIdentityKey ?? null,
        lookup.environmentType ?? null,
        lookup.kind ?? null,
      ],
    );

    const row = res.rows[0];
    if (!row) return null;

    return {
      id: row.id,
      assetHash: row.asset_hash,
      category: targetCategory ?? normalizeCategory(row.asset_kind as ExtendedArtworkKind),
      assetKind: row.asset_kind,
      providerId: row.provider_id,
      modelId: row.model_id,
      cloudinaryPublicId: row.cloudinary_public_id,
      secureUrl: row.secure_url,
      checksumSha256: row.checksum_sha256,
      width: Number(row.width),
      height: Number(row.height),
      sizeBytes: Number(row.size_bytes),
      prompt: row.prompt,
      characterIdentityKey: row.character_identity_key ?? undefined,
      environmentType: row.environment_type ?? undefined,
      timeOfDay: row.time_of_day ?? undefined,
      weather: row.weather ?? undefined,
      tags: row.tags ?? [],
      assetVersion: Number(row.asset_version || 1),
      commercialLicenseStatus: row.commercial_license_status,
      provenance: (row.metadata?.provenance as ArtworkProvenanceMetadata) ?? {
        source: 'ai_generated',
        license: row.commercial_license_status,
        commercialUseAllowed: true,
        costUsd: 0,
        importedAt: row.created_at,
      },
      approvalStatus: 'approved',
      hasAlphaCutout: Boolean(row.metadata?.hasAlphaCutout),
      usageCount: 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // Local JSON fallback
  const store = loadLocalLibraryStore(options.libraryJsonPath);
  const matched = store.find((item) => {
    if (item.approvalStatus === 'rejected') return false;
    if (targetCategory && item.category !== targetCategory) return false;
    if (lookup.characterIdentityKey && item.characterIdentityKey !== lookup.characterIdentityKey) return false;
    if (lookup.environmentType && item.environmentType !== lookup.environmentType) return false;
    if (lookup.kind && item.assetKind !== lookup.kind) return false;
    return true;
  });

  return matched ?? null;
}

/**
 * Restores a previously generated image from Cloudinary when no live artwork
 * provider is available.
 */
export async function restoreCartoonArtworkFromLibrary(
  storage: MediaStorageAdapter,
  lookup: CartoonArtworkLibraryLookup,
  options: { dbQuery?: typeof queryDb; libraryJsonPath?: string } = {},
): Promise<{ data: Buffer; width: number; height: number; checksumSha256: string; secureUrl: string } | null> {
  if (!storage.getConfiguration().configured || storage.providerId !== 'cloudinary') return null;
  const isPg = (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres';

  let secureUrl: string | null = null;
  let checksumSha256: string | null = null;
  let width = 1024;
  let height = 1024;

  if (isPg) {
    const runQuery = options.dbQuery ?? queryDb;
    const found = await runQuery<{
      secure_url: string;
      checksum_sha256: string;
      width: number;
      height: number;
    }>(
      `SELECT secure_url, checksum_sha256, width, height
         FROM cartoon_artwork_assets
        WHERE ($1::text IS NULL OR asset_kind = $1)
          AND ($2::text IS NULL OR prompt = $2)
          AND COALESCE(environment_type, '') = COALESCE($3, '')
          AND COALESCE(time_of_day, '') = COALESCE($4, '')
          AND COALESCE(weather, '') = COALESCE($5, '')
          AND ($6::text IS NULL OR character_identity_key = $6)
          AND approval_status <> 'rejected'
        ORDER BY CASE WHEN approval_status = 'approved' THEN 0 ELSE 1 END,
                 created_at DESC
        LIMIT 1`,
      [
        lookup.kind ?? null,
        lookup.prompt?.slice(0, 12000) ?? null,
        lookup.environmentType ?? null,
        lookup.timeOfDay ?? null,
        lookup.weather ?? null,
        lookup.characterIdentityKey ?? null,
      ],
    );
    const row = found.rows[0];
    if (!row?.secure_url || !/^[a-f0-9]{64}$/i.test(row.checksum_sha256)) return null;
    secureUrl = row.secure_url;
    checksumSha256 = row.checksum_sha256.toLowerCase();
    width = Number(row.width);
    height = Number(row.height);
  } else {
    const localStore = loadLocalLibraryStore(options.libraryJsonPath);
    const found = localStore.find((r) => {
      if (r.approvalStatus === 'rejected') return false;
      if (lookup.kind && r.assetKind !== lookup.kind) return false;
      if (lookup.prompt && r.prompt !== lookup.prompt.slice(0, 12000)) return false;
      if ((r.environmentType ?? '') !== (lookup.environmentType ?? '')) return false;
      if ((r.timeOfDay ?? '') !== (lookup.timeOfDay ?? '')) return false;
      if ((r.weather ?? '') !== (lookup.weather ?? '')) return false;
      if (lookup.characterIdentityKey && r.characterIdentityKey !== lookup.characterIdentityKey) return false;
      return true;
    });
    if (!found) return null;
    secureUrl = found.secureUrl;
    checksumSha256 = found.checksumSha256;
    width = found.width;
    height = found.height;
  }

  if (
    !secureUrl ||
    !checksumSha256 ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 16384 ||
    height > 16384
  ) return null;
  const downloaded = await storage.download(secureUrl, checksumSha256);
  if (!downloaded.ok || !downloaded.data || downloaded.checksumMatched !== true) return null;
  return {
    data: downloaded.data,
    width,
    height,
    checksumSha256,
    secureUrl,
  };
}

/**
 * Lists library assets with optional filters for the studio UI.
 */
export async function listLibraryAssets(
  filter: {
    category?: ArtworkLibraryCategory;
    characterIdentityKey?: string;
    approvalStatus?: string;
    limit?: number;
    offset?: number;
  } = {},
  options: { dbQuery?: typeof queryDb; libraryJsonPath?: string } = {},
): Promise<{ assets: ReusableAssetRecord[]; total: number }> {
  const isPg = (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres';
  const limit = Math.min(100, Math.max(1, filter.limit ?? 50));
  const offset = Math.max(0, filter.offset ?? 0);

  if (!isPg) {
    const store = loadLocalLibraryStore(options.libraryJsonPath);
    const filtered = store.filter((item) => {
      if (filter.category && item.category !== filter.category) return false;
      if (filter.characterIdentityKey && item.characterIdentityKey !== filter.characterIdentityKey) return false;
      if (filter.approvalStatus && item.approvalStatus !== filter.approvalStatus) return false;
      return true;
    });
    return {
      assets: filtered.slice(offset, offset + limit),
      total: filtered.length,
    };
  }

  const runQuery = options.dbQuery ?? queryDb;
  const res = await runQuery<{
    id: string;
    asset_hash: string;
    asset_kind: string;
    provider_id: string;
    model_id: string;
    cloudinary_public_id: string;
    secure_url: string;
    checksum_sha256: string;
    width: number;
    height: number;
    size_bytes: number;
    prompt: string;
    character_identity_key: string | null;
    environment_type: string | null;
    time_of_day: string | null;
    weather: string | null;
    tags: string[];
    metadata: Record<string, unknown>;
    asset_version: number;
    commercial_license_status: string;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT * FROM cartoon_artwork_assets
      WHERE ($1::text IS NULL OR character_identity_key = $1)
      ORDER BY created_at DESC
      LIMIT $2 OFFSET $3`,
    [filter.characterIdentityKey ?? null, limit, offset],
  );

  const assets: ReusableAssetRecord[] = res.rows.map((row) => ({
    id: row.id,
    assetHash: row.asset_hash,
    category: normalizeCategory(row.asset_kind as ExtendedArtworkKind),
    assetKind: row.asset_kind,
    providerId: row.provider_id,
    modelId: row.model_id,
    cloudinaryPublicId: row.cloudinary_public_id,
    secureUrl: row.secure_url,
    checksumSha256: row.checksum_sha256,
    width: Number(row.width),
    height: Number(row.height),
    sizeBytes: Number(row.size_bytes),
    prompt: row.prompt,
    characterIdentityKey: row.character_identity_key ?? undefined,
    environmentType: row.environment_type ?? undefined,
    timeOfDay: row.time_of_day ?? undefined,
    weather: row.weather ?? undefined,
    tags: row.tags ?? [],
    assetVersion: Number(row.asset_version || 1),
    commercialLicenseStatus: row.commercial_license_status,
    provenance: (row.metadata?.provenance as ArtworkProvenanceMetadata) ?? {
      source: 'ai_generated',
      license: row.commercial_license_status,
      commercialUseAllowed: true,
      costUsd: 0,
      importedAt: row.created_at,
    },
    approvalStatus: 'approved',
    hasAlphaCutout: Boolean(row.metadata?.hasAlphaCutout),
    usageCount: 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));

  return { assets, total: assets.length };
}

/**
 * Reviews (approves/rejects) a library asset.
 */
export async function reviewLibraryAsset(
  assetId: string,
  approvalStatus: 'approved' | 'rejected' | 'pending',
  options: { dbQuery?: typeof queryDb; libraryJsonPath?: string } = {},
): Promise<{ ok: boolean; message: string }> {
  const isPg = (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres';
  if (isPg) {
    const runQuery = options.dbQuery ?? queryDb;
    await runQuery(`UPDATE cartoon_artwork_assets SET approval_status = $1 WHERE id = $2`, [
      approvalStatus,
      assetId,
    ]);
  } else {
    const store = loadLocalLibraryStore(options.libraryJsonPath);
    const idx = store.findIndex((a) => a.id === assetId);
    if (idx >= 0) {
      store[idx].approvalStatus = approvalStatus;
      store[idx].updatedAt = new Date().toISOString();
      saveLocalLibraryStore(store, options.libraryJsonPath);
    }
  }
  return { ok: true, message: `Asset ${assetId} updated to ${approvalStatus}.` };
}
