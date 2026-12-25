import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getPool } from '../../db/client.ts';
import { CloudinaryStorageAdapter } from '../../storage/cloudinaryAdapter.ts';
import { defaultFluxProvider, type FluxWorkersAiProvider } from '../images/fluxProvider.ts';
import {
  FLUX_MODEL_ID,
  FLUX_PROVIDER_ID,
  type AllowedImageMimeType,
  type FluxReferenceImageInput,
} from '../images/types.ts';

function isPostgresEnabled(): boolean {
  return (process.env.PERSISTENCE_BACKEND ?? '').trim().toLowerCase() === 'postgres' && Boolean(process.env.DATABASE_URL?.trim());
}
import { composeThumbnailSvg } from './compositor.ts';
import { planThumbnailConcept } from './director.ts';
import type {
  ThumbnailAssetRecord,
  ThumbnailAssetStatus,
  ThumbnailConcept,
  ThumbnailStyle,
} from './types.ts';

interface ThumbnailFileData {
  version: 1;
  thumbnails: ThumbnailAssetRecord[];
}

function getThumbnailsStorePath(): string {
  return path.join(process.cwd(), 'data', 'thumbnails.json');
}

function mapRow(row: Record<string, unknown>): ThumbnailAssetRecord {
  const concept = (row.concept_json && typeof row.concept_json === 'object'
    ? (row.concept_json as ThumbnailConcept)
    : {
        title: String(row.headline_text ?? 'Episode Thumbnail'),
        headline: String(row.headline_text ?? 'Watch Now'),
        subjectAndComposition: '',
        facialExpressionAndEmotion: '',
        lightingAndEnvironment: '',
        imagePrompt: '',
        seoTitle: String(row.headline_text ?? 'Episode Thumbnail'),
        seoDescription: '',
        keywords: [],
      });
  const bgUrl = row.background_url ? String(row.background_url) : null;
  const compUrl = row.composited_url ? String(row.composited_url) : null;
  return {
    id: String(row.id),
    runId: row.production_run_id ? String(row.production_run_id) : String(row.id),
    productionRunId: row.production_run_id ? String(row.production_run_id) : null,
    ownerUserId: String(row.owner_user_id),
    style: row.style === '2d_cartoon' ? '2d_cartoon' : 'realistic_cinematic',
    concept,
    providerId: String(row.provider_id ?? FLUX_PROVIDER_ID),
    modelId: String(row.model_id ?? FLUX_MODEL_ID),
    imageUrl: bgUrl,
    cloudinaryUrl: compUrl ?? bgUrl,
    backgroundPublicId: row.background_public_id ? String(row.background_public_id) : null,
    backgroundAssetId: row.background_asset_id ? String(row.background_asset_id) : null,
    backgroundUrl: bgUrl,
    backgroundChecksumSha256: row.background_checksum_sha256 ? String(row.background_checksum_sha256) : null,
    compositedPublicId: row.composited_public_id ? String(row.composited_public_id) : null,
    compositedAssetId: row.composited_asset_id ? String(row.composited_asset_id) : null,
    compositedUrl: compUrl,
    compositedChecksumSha256: row.composited_checksum_sha256 ? String(row.composited_checksum_sha256) : null,
    compositedSvg: row.composited_svg ? String(row.composited_svg) : null,
    headlineText: String(row.headline_text ?? concept.headline ?? 'Watch Now'),
    brandLabel: String(row.brand_label ?? 'FRAMEFORGE'),
    width: Number(row.width ?? 1024),
    height: Number(row.height ?? 576),
    sizeBytes: Number(row.size_bytes ?? 0),
    referenceIdsUsed: Array.isArray(row.reference_ids_used) ? row.reference_ids_used.map(String) : [],
    usageRequestId: row.usage_request_id ? String(row.usage_request_id) : null,
    status: String(row.status ?? 'planned') as ThumbnailAssetStatus,
    approvalStatus:
      row.approval_status === 'approved' || row.approval_status === 'rejected'
        ? row.approval_status
        : 'pending',
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    approvedAt: row.approved_at ? new Date(String(row.approved_at)).toISOString() : null,
    error: row.error ? String(row.error) : null,
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

export class ThumbnailStudioService {
  private readonly filePathOverride?: string;
  private readonly usePostgresOverride?: boolean;
  private readonly fluxProvider: FluxWorkersAiProvider;
  private readonly planConceptFn: typeof planThumbnailConcept;
  private readonly uploadImageFn: (input: {
    namespace: 'thumbnails';
    key: string;
    data: Buffer;
    contentType: string;
  }) => Promise<{
    ok: boolean;
    assetId: string | null;
    publicUrl: string | null;
    checksumSha256: string;
    sizeBytes: number;
    message: string;
  }>;

  constructor(options: {
    filePath?: string;
    usePostgres?: boolean;
    fluxProvider?: FluxWorkersAiProvider;
    planConceptFn?: typeof planThumbnailConcept;
    uploadImageFn?: ThumbnailStudioService['uploadImageFn'];
  } = {}) {
    this.filePathOverride = options.filePath;
    this.usePostgresOverride = options.usePostgres;
    this.fluxProvider = options.fluxProvider ?? defaultFluxProvider;
    this.planConceptFn = options.planConceptFn ?? planThumbnailConcept;
    this.uploadImageFn =
      options.uploadImageFn ??
      (async (input) => {
        const adapter = new CloudinaryStorageAdapter();
        const cfg = adapter.getConfiguration();
        if (!cfg.configured) {
          return {
            ok: false,
            assetId: null,
            publicUrl: null,
            checksumSha256: crypto.createHash('sha256').update(input.data).digest('hex'),
            sizeBytes: input.data.length,
            message: `Cloudinary is not configured. Missing: ${cfg.missingEnvVars.join(', ')}`,
          };
        }
        const up = await adapter.uploadImageAsset(input);
        return {
          ok: up.ok && up.verified && Boolean(up.publicUrl),
          assetId: up.assetId ?? null,
          publicUrl: up.publicUrl,
          checksumSha256: up.checksumSha256,
          sizeBytes: up.sizeBytes,
          message: up.message,
        };
      });
  }

  private isPg(): boolean {
    return this.usePostgresOverride ?? isPostgresEnabled();
  }

  private getFilePath(): string {
    return this.filePathOverride ?? getThumbnailsStorePath();
  }

  private loadFile(): ThumbnailFileData {
    const filePath = this.getFilePath();
    if (!fs.existsSync(filePath)) return { version: 1, thumbnails: [] };
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<ThumbnailFileData>;
      return {
        version: 1,
        thumbnails: Array.isArray(parsed.thumbnails) ? parsed.thumbnails : [],
      };
    } catch {
      return { version: 1, thumbnails: [] };
    }
  }

  private saveFile(data: ThumbnailFileData): void {
    const filePath = this.getFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, filePath);
  }

  private async saveRecord(record: ThumbnailAssetRecord): Promise<ThumbnailAssetRecord> {
    if (this.isPg()) {
      const pool = getPool();
      await pool.query(
        `INSERT INTO thumbnail_assets (
           id, production_run_id, owner_user_id, style, concept_json, provider_id, model_id,
           background_public_id, background_asset_id, background_url, background_checksum_sha256,
           composited_public_id, composited_asset_id, composited_url, composited_checksum_sha256,
           composited_svg, headline_text, brand_label, width, height, size_bytes,
           reference_ids_used, usage_request_id, status, approval_status, approved_by, approved_at,
           error, created_at, updated_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,
           $8,$9,$10,$11,
           $12,$13,$14,$15,
           $16,$17,$18,$19,$20,$21,
           $22,$23,$24,$25,$26,$27,
           $28,$29,$30
         )
         ON CONFLICT (id) DO UPDATE SET
           style = EXCLUDED.style,
           concept_json = EXCLUDED.concept_json,
           background_public_id = EXCLUDED.background_public_id,
           background_asset_id = EXCLUDED.background_asset_id,
           background_url = EXCLUDED.background_url,
           background_checksum_sha256 = EXCLUDED.background_checksum_sha256,
           composited_public_id = EXCLUDED.composited_public_id,
           composited_asset_id = EXCLUDED.composited_asset_id,
           composited_url = EXCLUDED.composited_url,
           composited_checksum_sha256 = EXCLUDED.composited_checksum_sha256,
           composited_svg = EXCLUDED.composited_svg,
           headline_text = EXCLUDED.headline_text,
           brand_label = EXCLUDED.brand_label,
           width = EXCLUDED.width,
           height = EXCLUDED.height,
           size_bytes = EXCLUDED.size_bytes,
           reference_ids_used = EXCLUDED.reference_ids_used,
           usage_request_id = EXCLUDED.usage_request_id,
           status = EXCLUDED.status,
           approval_status = EXCLUDED.approval_status,
           approved_by = EXCLUDED.approved_by,
           approved_at = EXCLUDED.approved_at,
           error = EXCLUDED.error,
           updated_at = EXCLUDED.updated_at`,
        [
          record.id,
          record.productionRunId,
          record.ownerUserId,
          record.style,
          JSON.stringify(record.concept),
          record.providerId,
          record.modelId,
          record.backgroundPublicId,
          record.backgroundAssetId,
          record.backgroundUrl,
          record.backgroundChecksumSha256,
          record.compositedPublicId,
          record.compositedAssetId,
          record.compositedUrl,
          record.compositedChecksumSha256,
          record.compositedSvg,
          record.headlineText,
          record.brandLabel,
          record.width,
          record.height,
          record.sizeBytes,
          JSON.stringify(record.referenceIdsUsed),
          record.usageRequestId,
          record.status,
          record.approvalStatus,
          record.approvedBy,
          record.approvedAt,
          record.error,
          record.createdAt,
          record.updatedAt,
        ],
      );
      return record;
    }

    const data = this.loadFile();
    const idx = data.thumbnails.findIndex((t) => t.id === record.id);
    if (idx >= 0) {
      data.thumbnails[idx] = record;
    } else {
      data.thumbnails.unshift(record);
    }
    this.saveFile(data);
    return record;
  }

  public async listThumbnails(options: {
    ownerUserId?: string;
    productionRunId?: string;
    includeAll?: boolean;
  } = {}): Promise<ThumbnailAssetRecord[]> {
    if (this.isPg()) {
      const pool = getPool();
      const clauses: string[] = [];
      const values: unknown[] = [];
      if (!options.includeAll && options.ownerUserId) {
        values.push(options.ownerUserId);
        clauses.push(`owner_user_id = $${values.length}`);
      }
      if (options.productionRunId) {
        values.push(options.productionRunId);
        clauses.push(`production_run_id = $${values.length}`);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await pool.query(`SELECT * FROM thumbnail_assets ${where} ORDER BY created_at DESC LIMIT 100`, values);
      return (res.rows as Array<Record<string, unknown>>).map(mapRow);
    }

    const data = this.loadFile();
    return data.thumbnails.filter((t) => {
      if (!options.includeAll && options.ownerUserId && t.ownerUserId !== options.ownerUserId) return false;
      if (options.productionRunId && t.productionRunId !== options.productionRunId) return false;
      return true;
    });
  }

  public async getThumbnailById(id: string): Promise<ThumbnailAssetRecord | null> {
    if (this.isPg()) {
      const pool = getPool();
      const res = await pool.query('SELECT * FROM thumbnail_assets WHERE id = $1 LIMIT 1', [id]);
      if (!res.rows[0]) return null;
      return mapRow(res.rows[0] as Record<string, unknown>);
    }
    const data = this.loadFile();
    return data.thumbnails.find((t) => t.id === id) ?? null;
  }

  public async planThumbnail(input: {
    ownerUserId: string;
    productionRunId?: string | null;
    title: string;
    prompt: string;
    synopsis?: string;
    style?: ThumbnailStyle;
    brandLabel?: string;
  }): Promise<ThumbnailAssetRecord> {
    const style: ThumbnailStyle = input.style === '2d_cartoon' ? '2d_cartoon' : 'realistic_cinematic';
    const concept = await this.planConceptFn({
      title: input.title,
      prompt: input.prompt,
      synopsis: input.synopsis,
      style,
      brandLabel: input.brandLabel,
    });
    const now = new Date().toISOString();
    const id = `thm_${crypto.randomBytes(6).toString('hex')}`;
    const record: ThumbnailAssetRecord = {
      id,
      runId: input.productionRunId ?? id,
      productionRunId: input.productionRunId ?? null,
      ownerUserId: input.ownerUserId,
      style,
      concept,
      providerId: FLUX_PROVIDER_ID,
      modelId: FLUX_MODEL_ID,
      imageUrl: null,
      cloudinaryUrl: null,
      backgroundPublicId: null,
      backgroundAssetId: null,
      backgroundUrl: null,
      backgroundChecksumSha256: null,
      compositedPublicId: null,
      compositedAssetId: null,
      compositedUrl: null,
      compositedChecksumSha256: null,
      compositedSvg: null,
      headlineText: concept.headline,
      brandLabel: concept.brandLabel ?? 'FRAMEFORGE',
      width: 1024,
      height: 576,
      sizeBytes: 0,
      referenceIdsUsed: [],
      usageRequestId: null,
      status: 'planned',
      approvalStatus: 'pending',
      approvedBy: null,
      approvedAt: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    return this.saveRecord(record);
  }

  /**
   * Generates a text-free FLUX 2 Klein 4B background image and composes the separate
   * FrameForge SVG headline/branding overlay. Never falls back to paid Imagen 3.
   */
  public async generateThumbnail(input: {
    ownerUserId: string;
    thumbnailId?: string;
    productionRunId?: string | null;
    style?: ThumbnailStyle;
    concept?: ThumbnailConcept;
    headlineOverride?: string;
    brandLabel?: string;
    promptOverride?: string;
    referenceImages?: FluxReferenceImageInput[];
    width?: number;
    height?: number;
    seed?: number;
    idempotencyKey?: string;
  }): Promise<{ ok: boolean; record: ThumbnailAssetRecord; error: string | null }> {
    const now = new Date().toISOString();
    let record: ThumbnailAssetRecord | null = input.thumbnailId
      ? await this.getThumbnailById(input.thumbnailId)
      : null;

    if (!record) {
      if (!input.concept && !input.promptOverride) {
        throw new Error('Provide either an existing thumbnailId or a thumbnail concept/prompt.');
      }
      const style: ThumbnailStyle = input.style === '2d_cartoon' ? '2d_cartoon' : 'realistic_cinematic';
      const id = `thm_${crypto.randomBytes(6).toString('hex')}`;
      const concept: ThumbnailConcept = input.concept ?? {
        title: input.headlineOverride ?? 'Episode Thumbnail',
        headline: (input.headlineOverride ?? 'Watch Now').slice(0, 50),
        subjectAndComposition: 'Strong focal subject with clean negative space for headline',
        facialExpressionAndEmotion: 'Expressive high-contrast framing',
        lightingAndEnvironment: style === '2d_cartoon' ? 'Vibrant cel-shaded lighting' : 'Dramatic cinematic film lighting',
        imagePrompt: String(input.promptOverride ?? '').slice(0, 1800),
        seoTitle: input.headlineOverride ?? 'Episode Thumbnail',
        seoDescription: String(input.promptOverride ?? '').slice(0, 300),
        keywords: style === '2d_cartoon' ? ['FrameForge', '2D Cartoon'] : ['FrameForge', 'Cinematic'],
        style,
        brandLabel: input.brandLabel ?? 'FRAMEFORGE',
      };
      record = {
        id,
        runId: input.productionRunId ?? id,
        productionRunId: input.productionRunId ?? null,
        ownerUserId: input.ownerUserId,
        style,
        concept,
        providerId: FLUX_PROVIDER_ID,
        modelId: FLUX_MODEL_ID,
        imageUrl: null,
        cloudinaryUrl: null,
        backgroundPublicId: null,
        backgroundAssetId: null,
        backgroundUrl: null,
        backgroundChecksumSha256: null,
        compositedPublicId: null,
        compositedAssetId: null,
        compositedUrl: null,
        compositedChecksumSha256: null,
        compositedSvg: null,
        headlineText: (input.headlineOverride ?? concept.headline).slice(0, 50),
        brandLabel: (input.brandLabel ?? concept.brandLabel ?? 'FRAMEFORGE').slice(0, 32),
        width: input.width ?? 1024,
        height: input.height ?? 576,
        sizeBytes: 0,
        referenceIdsUsed: [],
        usageRequestId: null,
        status: 'generating',
        approvalStatus: 'pending',
        approvedBy: null,
        approvedAt: null,
        error: null,
        createdAt: now,
        updatedAt: now,
      };
    } else {
      record.status = 'generating';
      record.error = null;
      record.headlineText = (input.headlineOverride ?? record.headlineText ?? record.concept.headline).slice(0, 50);
      record.brandLabel = (input.brandLabel ?? record.brandLabel ?? 'FRAMEFORGE').slice(0, 32);
      if (input.style) record.style = input.style;
      record.updatedAt = now;
    }

    await this.saveRecord(record);

    const styleTag =
      record.style === '2d_cartoon'
        ? 'Clean vibrant 2D cartoon animation key art, cel-shaded.'
        : 'Photorealistic cinematic 16:9 movie still, natural film grain.';
    const rawPrompt = (input.promptOverride ?? record.concept.imagePrompt).trim();
    const prompt = /\bno text\b/i.test(rawPrompt)
      ? `${styleTag} ${rawPrompt}`.slice(0, 1900)
      : `${styleTag} ${rawPrompt}. NO text, NO letters, NO words, NO logos, NO watermarks.`.slice(0, 1900);

    const requestId = `req_thm_${crypto.randomBytes(6).toString('hex')}`;
    const idempotencyKey =
      input.idempotencyKey?.trim() ||
      `thumbnail:${record.id}:${crypto.createHash('sha256').update(`${prompt}:${record.headlineText}:${input.seed ?? ''}`).digest('hex').slice(0, 16)}`;

    const fluxCfg = this.fluxProvider.getConfiguration();
    if (!fluxCfg.configured) {
      record.status = 'blocked_not_configured';
      record.error = `FLUX provider is not configured. Missing: ${fluxCfg.missingEnvVars.join(', ')}. Paid Imagen 3 fallback is disabled.`;
      record.updatedAt = new Date().toISOString();
      await this.saveRecord(record);
      return { ok: false, record, error: record.error };
    }

    const gen = await this.fluxProvider.generateImage({
      requestId,
      idempotencyKey,
      actorUserId: input.ownerUserId,
      productionRunId: record.productionRunId,
      purpose: 'thumbnail',
      prompt,
      width: input.width ?? 1024,
      height: input.height ?? 576,
      seed: input.seed,
      referenceImages: input.referenceImages,
    });

    record.usageRequestId = gen.requestId;
    record.referenceIdsUsed = gen.referenceIdsUsed;

    if (!gen.ok || !gen.imageBuffer || !gen.imageInfo) {
      record.status = gen.quotaExhausted || gen.rateLimited
        ? 'blocked_quota'
        : gen.blocked
          ? 'blocked_not_configured'
          : 'failed';
      record.error = gen.error ?? 'FLUX thumbnail generation failed.';
      record.updatedAt = new Date().toISOString();
      await this.saveRecord(record);
      return { ok: false, record, error: record.error };
    }

    const verifiedMime: AllowedImageMimeType = gen.imageInfo.mimeType ?? 'image/png';
    const ext =
      verifiedMime === 'image/jpeg'
        ? 'jpg'
        : verifiedMime === 'image/webp'
          ? 'webp'
          : 'png';
    const bgKey = `frameforge/thumbnails/${record.id}/${requestId}_bg.${ext}`;
    const bgUpload = await this.uploadImageFn({
      namespace: 'thumbnails',
      key: bgKey,
      data: gen.imageBuffer,
      contentType: verifiedMime,
    });

    const dataUri = `data:${verifiedMime};base64,${gen.imageBuffer.toString('base64')}`;
    const bgHrefForSvg = bgUpload.ok && bgUpload.publicUrl ? bgUpload.publicUrl : dataUri;

    const composited = composeThumbnailSvg({
      backgroundHref: bgHrefForSvg,
      headline: record.headlineText,
      brandLabel: record.brandLabel,
      style: record.style,
      width: gen.imageInfo.width,
      height: gen.imageInfo.height,
    });

    const compKey = `frameforge/thumbnails/${record.id}/${requestId}_composed.svg`;
    const compUpload = await this.uploadImageFn({
      namespace: 'thumbnails',
      key: compKey,
      data: composited.buffer,
      contentType: composited.contentType,
    });

    record.backgroundPublicId = bgUpload.ok ? bgKey : null;
    record.backgroundAssetId = bgUpload.ok ? bgUpload.assetId : null;
    record.backgroundUrl = bgUpload.ok ? bgUpload.publicUrl : null;
    record.backgroundChecksumSha256 = bgUpload.checksumSha256;
    record.compositedPublicId = compUpload.ok ? compKey : null;
    record.compositedAssetId = compUpload.ok ? compUpload.assetId : null;
    record.compositedUrl = compUpload.ok ? compUpload.publicUrl : null;
    record.compositedChecksumSha256 = composited.checksumSha256;
    // Only persist inline SVG preview when Cloudinary upload is unconfigured/failed or small enough
    record.compositedSvg = compUpload.ok && compUpload.publicUrl ? composited.svg.replace(dataUri, '') : composited.svg;
    record.imageUrl = record.backgroundUrl ?? dataUri;
    record.cloudinaryUrl = record.compositedUrl ?? record.backgroundUrl;
    record.width = gen.imageInfo.width;
    record.height = gen.imageInfo.height;
    record.sizeBytes = gen.imageInfo.sizeBytes;
    record.status = 'awaiting_approval';
    record.approvalStatus = 'pending';
    record.error = bgUpload.ok && compUpload.ok ? null : `Generated, but Cloudinary upload partial: ${!bgUpload.ok ? bgUpload.message : compUpload.message}`;
    record.updatedAt = new Date().toISOString();
    await this.saveRecord(record);

    return { ok: true, record, error: null };
  }

  public async approveThumbnail(params: {
    id: string;
    approvedBy: string;
  }): Promise<ThumbnailAssetRecord | null> {
    const record = await this.getThumbnailById(params.id);
    if (!record) return null;
    record.approvalStatus = 'approved';
    record.status = 'approved';
    record.approvedBy = params.approvedBy;
    record.approvedAt = new Date().toISOString();
    record.updatedAt = record.approvedAt;
    return this.saveRecord(record);
  }

  public async rejectThumbnail(params: {
    id: string;
    rejectedBy: string;
    reason?: string;
  }): Promise<ThumbnailAssetRecord | null> {
    const record = await this.getThumbnailById(params.id);
    if (!record) return null;
    record.approvalStatus = 'rejected';
    record.status = 'rejected';
    record.approvedBy = params.rejectedBy;
    record.approvedAt = new Date().toISOString();
    record.error = params.reason?.trim() || null;
    record.updatedAt = record.approvedAt;
    return this.saveRecord(record);
  }
}

export const defaultThumbnailService = new ThumbnailStudioService();
