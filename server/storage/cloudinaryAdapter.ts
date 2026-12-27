import crypto from 'node:crypto';
import { computeSha256Hex, sanitizeStorageKey, withRetry } from './localAdapter.ts';
import type {
  MediaStorageAdapter,
  StorageDownloadResult,
  StorageProviderConfigSummary,
  StorageUploadInput,
  StorageUploadResult,
} from './types.ts';

export const SMOKE_TEST_FOLDER_PREFIX = 'frameforge/smoke-test/';
export const CHARACTER_REF_FOLDER_PREFIX = 'frameforge/characters/';
export const PRODUCTION_MEDIA_FOLDER_PREFIX = 'frameforge/productions/';
export const THUMBNAIL_FOLDER_PREFIX = 'frameforge/thumbnails/';
export const MAX_CLOUDINARY_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_UPLOAD_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']);

function inferResourceTypeFromKey(key: string): 'video' | 'raw' | 'image' {
  const lower = key.toLowerCase();
  if (/\.(png|jpe?g|webp|gif|svg)$/.test(lower)) return 'image';
  if (/\.(txt|json|xml|sif|srt|vtt)$/.test(lower)) return 'raw';
  return 'video';
}

function cloudinaryResourceType(contentType: string): 'video' | 'raw' | 'image' {
  if (contentType.startsWith('video/') || contentType.startsWith('audio/')) return 'video';
  if (contentType.startsWith('image/')) return 'image';
  return 'raw';
}

function stripUrlQueryAndCredentials(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

function redactSecretStrings(message: string, secrets: string[]): string {
  let out = message;
  for (const s of secrets) {
    if (s && s.length >= 4) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out;
}

export interface CloudinaryDeleteResult {
  ok: boolean;
  deleted: boolean;
  publicId: string;
  result: string | null;
  attempts: number;
  message: string;
}

export interface CloudinarySmokeTestResult {
  ok: boolean;
  checkedAt: string;
  configuration: {
    mediaStorageProviderPresent: boolean;
    mediaStorageProviderIsCloudinary: boolean;
    cloudinaryCloudNamePresent: boolean;
    cloudinaryApiKeyPresent: boolean;
    cloudinaryApiSecretPresent: boolean;
    allEnvVarsConfigured: boolean;
    nonCloudinaryStorageDisabled: boolean;
  };
  upload: {
    attempted: boolean;
    ok: boolean;
    folder: string;
    publicId: string | null;
    assetId: string | null;
    secureUrl: string | null;
    sizeBytes: number;
    originalSha256: string | null;
    attempts: number;
    message: string;
  };
  retrieval: {
    attempted: boolean;
    ok: boolean;
    sizeBytes: number;
    downloadedSha256: string | null;
    checksumMatched: boolean;
    message: string;
  };
  cleanup: {
    attempted: boolean;
    ok: boolean;
    deleted: boolean;
    publicId: string | null;
    attempts: number;
    message: string;
  };
}

export class CloudinaryStorageAdapter implements MediaStorageAdapter {
  public readonly providerId = 'cloudinary' as const;
  public readonly durable = true;
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  private readEnv() {
    return {
      mediaStorageProvider: (process.env.MEDIA_STORAGE_PROVIDER ?? '').trim(),
      cloudName: (process.env.CLOUDINARY_CLOUD_NAME ?? '').trim(),
      apiKey: (process.env.CLOUDINARY_API_KEY ?? '').trim(),
      apiSecret: (process.env.CLOUDINARY_API_SECRET ?? '').trim(),
    };
  }

  public getConfiguration(): StorageProviderConfigSummary {
    const env = this.readEnv();
    const missingEnvVars: string[] = [];
    if (!env.cloudName) missingEnvVars.push('CLOUDINARY_CLOUD_NAME');
    if (!env.apiKey) missingEnvVars.push('CLOUDINARY_API_KEY');
    if (!env.apiSecret) missingEnvVars.push('CLOUDINARY_API_SECRET');
    return {
      provider: 'cloudinary',
      configured: missingEnvVars.length === 0,
      durable: true,
      freeTierSummary: 'Cloudinary Free plan uses monthly credit allowance (~25 credits: storage + bandwidth + transformations combined; single large file limits apply). Not unlimited.',
      missingEnvVars,
      notes: 'Primary and sole active durable media storage provider for verified MP4 videos, Reels, and thumbnails. Monitor monthly credit usage carefully for longer episodes.',
    };
  }

  public async upload(input: StorageUploadInput): Promise<StorageUploadResult> {
    const cfg = this.getConfiguration();
    const safeKey = sanitizeStorageKey(input.key);
    const checksum = computeSha256Hex(input.data);
    if (!cfg.configured) {
      return {
        ok: false,
        provider: 'cloudinary',
        key: safeKey,
        assetId: null,
        sizeBytes: input.data.length,
        checksumSha256: checksum,
        etag: null,
        publicUrl: null,
        verified: false,
        attempts: 0,
        message: `Cloudinary not configured. Missing server env vars: ${cfg.missingEnvVars.join(', ')}.`,
      };
    }

    const env = this.readEnv();
    const resourceType = cloudinaryResourceType(input.contentType);
    const publicId = resourceType === 'raw' ? safeKey : safeKey.replace(/\.[a-zA-Z0-9]+$/, '');
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signPayload = `overwrite=false&public_id=${publicId}&timestamp=${timestamp}${env.apiSecret}`;
    const signature = crypto.createHash('sha1').update(signPayload, 'utf-8').digest('hex');

    const { result, attempts } = await withRetry(
      async () => {
        const form = new FormData();
        form.append('file', new Blob([new Uint8Array(input.data)], { type: input.contentType }), safeKey.split('/').pop() ?? 'asset.bin');
        form.append('api_key', env.apiKey);
        form.append('timestamp', timestamp);
        form.append('public_id', publicId);
        form.append('overwrite', 'false');
        form.append('signature', signature);

        const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(env.cloudName)}/${resourceType}/upload`;
        const res = await this.fetchImpl(endpoint, {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(60_000),
        });
        const body = (await res.json().catch(() => ({}))) as {
          asset_id?: string;
          public_id?: string;
          secure_url?: string;
          etag?: string;
          bytes?: number;
          error?: { message?: string };
        };
        return { ok: res.ok, status: res.status, body };
      },
      { maxAttempts: 3, shouldRetry: (r) => !r.ok && r.status >= 500 },
    );

    const sanitizedSecureUrl = stripUrlQueryAndCredentials(result.body.secure_url);
    if (!result.ok || !sanitizedSecureUrl) {
      const safeErrMsg = redactSecretStrings(
        result.body.error?.message ?? 'missing secure_url',
        [env.apiSecret, env.apiKey],
      );
      return {
        ok: false,
        provider: 'cloudinary',
        key: safeKey,
        assetId: null,
        sizeBytes: input.data.length,
        checksumSha256: checksum,
        etag: null,
        publicUrl: null,
        verified: false,
        attempts,
        message: `Cloudinary upload failed (HTTP ${result.status}): ${safeErrMsg}.`,
      };
    }

    const returnedPublicId = result.body.public_id ? sanitizeStorageKey(result.body.public_id) : publicId;
    const sizeOk = result.body.bytes === undefined || result.body.bytes === input.data.length;
    return {
      ok: sizeOk,
      provider: 'cloudinary',
      key: returnedPublicId,
      assetId: result.body.asset_id ?? null,
      sizeBytes: result.body.bytes ?? input.data.length,
      checksumSha256: checksum,
      etag: result.body.etag ?? null,
      publicUrl: sanitizedSecureUrl,
      verified: sizeOk,
      attempts,
      message: sizeOk
        ? `Uploaded to Cloudinary and verified (${input.data.length} bytes).`
        : `Cloudinary returned unexpected byte size (expected ${input.data.length}, got ${result.body.bytes}).`,
    };
  }

  public async download(
    key: string,
    expectedSha256?: string,
    options?: { resourceType?: 'video' | 'image' | 'raw' },
  ): Promise<StorageDownloadResult> {
    const cfg = this.getConfiguration();
    const safeKey = sanitizeStorageKey(key);
    if (!cfg.configured) {
      return {
        ok: false,
        provider: 'cloudinary',
        key: safeKey,
        data: null,
        sizeBytes: 0,
        checksumSha256: null,
        checksumMatched: null,
        contentType: null,
        message: 'Cloudinary not configured.',
      };
    }
    const env = this.readEnv();

    let url: string;
    if (/^https?:\/\//i.test(key)) {
      let parsed: URL;
      try {
        parsed = new URL(key);
      } catch {
        return {
          ok: false,
          provider: 'cloudinary',
          key: safeKey,
          data: null,
          sizeBytes: 0,
          checksumSha256: null,
          checksumMatched: null,
          contentType: null,
          message: 'Invalid Cloudinary download URL.',
        };
      }
      if (
        parsed.protocol !== 'https:'
        || parsed.hostname !== 'res.cloudinary.com'
        || !parsed.pathname.startsWith(`/${encodeURIComponent(env.cloudName)}/`)
      ) {
        return {
          ok: false,
          provider: 'cloudinary',
          key: safeKey,
          data: null,
          sizeBytes: 0,
          checksumSha256: null,
          checksumMatched: null,
          contentType: null,
          message: 'Blocked unexpected Cloudinary download host or cloud prefix.',
        };
      }
      url = parsed.toString();
    } else {
      const resourceType = options?.resourceType ?? inferResourceTypeFromKey(safeKey);
      url = `https://res.cloudinary.com/${encodeURIComponent(env.cloudName)}/${resourceType}/upload/${safeKey}`;
    }

    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) {
      return {
        ok: false,
        provider: 'cloudinary',
        key: safeKey,
        data: null,
        sizeBytes: 0,
        checksumSha256: null,
        checksumMatched: null,
        contentType: null,
        message: `Cloudinary download failed with HTTP ${res.status}.`,
      };
    }
    const data = Buffer.from(await res.arrayBuffer());
    const checksum = computeSha256Hex(data);
    const checksumMatched = expectedSha256 ? checksum === expectedSha256.toLowerCase() : null;
    return {
      ok: checksumMatched !== false,
      provider: 'cloudinary',
      key: safeKey,
      data,
      sizeBytes: data.length,
      checksumSha256: checksum,
      checksumMatched,
      contentType: res.headers.get('content-type'),
      message: checksumMatched === false ? 'Cloudinary download SHA-256 mismatch.' : 'Downloaded from Cloudinary.',
    };
  }

  public async verifyObject(key: string, expectedSha256?: string, expectedSizeBytes?: number) {
    const dl = await this.download(key, expectedSha256);
    if (!dl.data) {
      return { ok: false, exists: false, sizeBytes: null, checksumMatched: null, message: dl.message };
    }
    const sizeOk = expectedSizeBytes === undefined || dl.sizeBytes === expectedSizeBytes;
    return {
      ok: dl.ok && sizeOk,
      exists: true,
      sizeBytes: dl.sizeBytes,
      checksumMatched: dl.checksumMatched,
      message: dl.ok && sizeOk ? 'Cloudinary asset verified.' : dl.message,
    };
  }

  /**
   * Builds a smaller transformed Cloudinary video preview URL (w_640, auto quality/format)
   * for UI playback without re-uploading a separate file. Returns null if not a Cloudinary video URL.
   */
  public static buildPreviewVideoUrl(rawUrl: string | null | undefined): string | null {
    const clean = stripUrlQueryAndCredentials(rawUrl);
    if (!clean) return null;
    try {
      const parsed = new URL(clean);
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') return null;
      const marker = '/video/upload/';
      const idx = parsed.pathname.indexOf(marker);
      if (idx === -1) return null;
      const after = parsed.pathname.slice(idx + marker.length);
      if (!after || after.startsWith('f_auto,q_auto:eco,')) return clean;
      parsed.pathname = `${parsed.pathname.slice(0, idx + marker.length)}f_auto,q_auto:eco,w_640,c_limit/${after}`;
      return parsed.toString();
    } catch {
      return null;
    }
  }

  /**
   * Lightweight HEAD check to see if a deterministic Cloudinary asset already exists
   * without downloading its body (saves bandwidth on retries).
   */
  public async checkExists(
    key: string,
    resourceType: 'video' | 'image' | 'raw' = 'video',
  ): Promise<{ exists: boolean; url: string | null }> {
    const cfg = this.getConfiguration();
    if (!cfg.configured) return { exists: false, url: null };
    const env = this.readEnv();
    const safeKey = sanitizeStorageKey(key);
    const url = `https://res.cloudinary.com/${encodeURIComponent(env.cloudName)}/${resourceType}/upload/${safeKey}`;
    try {
      const res = await this.fetchImpl(url, {
        method: 'HEAD',
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        return { exists: true, url: stripUrlQueryAndCredentials(url) };
      }
      return { exists: false, url: null };
    } catch {
      return { exists: false, url: null };
    }
  }

  /**
   * Validated image upload helper restricted to explicit FrameForge image namespaces.
   * Uses overwrite=false and content-type/size checks to protect existing assets.
   */
  public async uploadImageAsset(input: {
    namespace: 'characters' | 'productions' | 'thumbnails';
    key: string;
    data: Buffer;
    contentType: string;
  }): Promise<StorageUploadResult> {
    const normalizedType = input.contentType.trim().toLowerCase().replace('image/jpg', 'image/jpeg');
    const safeKey = sanitizeStorageKey(input.key);
    const checksum = computeSha256Hex(input.data);
    const prefix =
      input.namespace === 'characters'
        ? CHARACTER_REF_FOLDER_PREFIX
        : input.namespace === 'productions'
          ? PRODUCTION_MEDIA_FOLDER_PREFIX
          : THUMBNAIL_FOLDER_PREFIX;

    if (!safeKey.startsWith(prefix)) {
      return {
        ok: false,
        provider: 'cloudinary',
        key: safeKey,
        assetId: null,
        sizeBytes: input.data.length,
        checksumSha256: checksum,
        etag: null,
        publicUrl: null,
        verified: false,
        attempts: 0,
        message: `Image upload key must begin with "${prefix}".`,
      };
    }

    if (!ALLOWED_IMAGE_UPLOAD_TYPES.has(normalizedType)) {
      return {
        ok: false,
        provider: 'cloudinary',
        key: safeKey,
        assetId: null,
        sizeBytes: input.data.length,
        checksumSha256: checksum,
        etag: null,
        publicUrl: null,
        verified: false,
        attempts: 0,
        message: `Unsupported image content type "${normalizedType}". Allowed: png, jpeg, webp, svg+xml.`,
      };
    }

    if (input.data.length === 0 || input.data.length > MAX_CLOUDINARY_IMAGE_BYTES) {
      return {
        ok: false,
        provider: 'cloudinary',
        key: safeKey,
        assetId: null,
        sizeBytes: input.data.length,
        checksumSha256: checksum,
        etag: null,
        publicUrl: null,
        verified: false,
        attempts: 0,
        message: `Image size (${input.data.length} bytes) must be between 1 and ${MAX_CLOUDINARY_IMAGE_BYTES} bytes.`,
      };
    }

    return this.upload({
      key: safeKey,
      data: input.data,
      contentType: normalizedType,
      expectedSha256: checksum,
    });
  }

  /**
   * Narrowly scoped cleanup helper that ONLY deletes temporary assets inside
   * `frameforge/smoke-test/`. Refuses to delete any character reference, production,
   * thumbnail, or user media path.
   */
  public async deleteSmokeTestAsset(params: {
    publicId: string;
    resourceType?: 'raw' | 'image' | 'video';
  }): Promise<CloudinaryDeleteResult> {
    if (params.publicId.includes('..') || params.publicId.includes('\\')) {
      return {
        ok: false,
        deleted: false,
        publicId: '',
        result: null,
        attempts: 0,
        message: `Refusing deletion: temporary cleanup is restricted to "${SMOKE_TEST_FOLDER_PREFIX}".`,
      };
    }
    const safePublicId = sanitizeStorageKey(params.publicId);
    if (!safePublicId.startsWith(SMOKE_TEST_FOLDER_PREFIX) || safePublicId.length <= SMOKE_TEST_FOLDER_PREFIX.length) {
      return {
        ok: false,
        deleted: false,
        publicId: safePublicId,
        result: null,
        attempts: 0,
        message: `Refusing deletion: temporary cleanup is restricted to "${SMOKE_TEST_FOLDER_PREFIX}".`,
      };
    }

    const cfg = this.getConfiguration();
    if (!cfg.configured) {
      return {
        ok: false,
        deleted: false,
        publicId: safePublicId,
        result: null,
        attempts: 0,
        message: `Cloudinary not configured. Missing server env vars: ${cfg.missingEnvVars.join(', ')}.`,
      };
    }

    const env = this.readEnv();
    const resourceType = params.resourceType ?? 'raw';
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signPayload = `invalidate=true&public_id=${safePublicId}&timestamp=${timestamp}${env.apiSecret}`;
    const signature = crypto.createHash('sha1').update(signPayload, 'utf-8').digest('hex');

    const { result, attempts } = await withRetry(
      async () => {
        const form = new FormData();
        form.append('public_id', safePublicId);
        form.append('invalidate', 'true');
        form.append('timestamp', timestamp);
        form.append('api_key', env.apiKey);
        form.append('signature', signature);

        const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(env.cloudName)}/${resourceType}/destroy`;
        const res = await this.fetchImpl(endpoint, {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(30_000),
        });
        const body = (await res.json().catch(() => ({}))) as {
          result?: string;
          error?: { message?: string };
        };
        return { ok: res.ok, status: res.status, body };
      },
      { maxAttempts: 2, shouldRetry: (r) => !r.ok && r.status >= 500 },
    );

    const deleted = result.ok && result.body.result === 'ok';
    const safeErrMsg = result.body.error?.message
      ? redactSecretStrings(result.body.error.message, [env.apiSecret, env.apiKey])
      : null;
    return {
      ok: deleted,
      deleted,
      publicId: safePublicId,
      result: result.body.result ?? null,
      attempts,
      message: deleted
        ? 'Temporary smoke-test asset deleted from Cloudinary.'
        : `Cloudinary cleanup failed (HTTP ${result.status}): ${safeErrMsg ?? result.body.result ?? 'unexpected destroy result'}.`,
    };
  }

  /**
   * Executes a self-contained upload -> download -> SHA-256 verification -> cleanup cycle
   * in the isolated `frameforge/smoke-test/` folder using server-side env vars only.
   */
  public async runSmokeTest(): Promise<CloudinarySmokeTestResult> {
    const checkedAt = new Date().toISOString();
    const env = this.readEnv();

    const configuration = {
      mediaStorageProviderPresent: Boolean(env.mediaStorageProvider),
      mediaStorageProviderIsCloudinary: env.mediaStorageProvider.toLowerCase() === 'cloudinary',
      cloudinaryCloudNamePresent: Boolean(env.cloudName),
      cloudinaryApiKeyPresent: Boolean(env.apiKey),
      cloudinaryApiSecretPresent: Boolean(env.apiSecret),
      allEnvVarsConfigured:
        env.mediaStorageProvider.toLowerCase() === 'cloudinary'
        && Boolean(env.cloudName)
        && Boolean(env.apiKey)
        && Boolean(env.apiSecret),
      nonCloudinaryStorageDisabled: true,
    };

    if (!configuration.allEnvVarsConfigured) {
      return {
        ok: false,
        checkedAt,
        configuration,
        upload: {
          attempted: false,
          ok: false,
          folder: SMOKE_TEST_FOLDER_PREFIX,
          publicId: null,
          assetId: null,
          secureUrl: null,
          sizeBytes: 0,
          originalSha256: null,
          attempts: 0,
          message: 'Cloudinary smoke test aborted: required server environment variables are missing or MEDIA_STORAGE_PROVIDER is not "cloudinary".',
        },
        retrieval: {
          attempted: false,
          ok: false,
          sizeBytes: 0,
          downloadedSha256: null,
          checksumMatched: false,
          message: 'Skipped because upload did not run.',
        },
        cleanup: {
          attempted: false,
          ok: false,
          deleted: false,
          publicId: null,
          attempts: 0,
          message: 'Skipped because upload did not run.',
        },
      };
    }

    const smokeId = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    const key = `${SMOKE_TEST_FOLDER_PREFIX}smoke-${smokeId}.txt`;
    const payload = Buffer.from(`frameforge-cloudinary-smoke:${smokeId}:${checkedAt}`, 'utf-8');
    const originalSha256 = computeSha256Hex(payload);

    let uploadRes: StorageUploadResult;
    try {
      uploadRes = await this.upload({
        key,
        data: payload,
        contentType: 'text/plain',
        expectedSha256: originalSha256,
      });
    } catch (err) {
      return {
        ok: false,
        checkedAt,
        configuration,
        upload: {
          attempted: true,
          ok: false,
          folder: SMOKE_TEST_FOLDER_PREFIX,
          publicId: null,
          assetId: null,
          secureUrl: null,
          sizeBytes: payload.length,
          originalSha256,
          attempts: 1,
          message: redactSecretStrings(
            err instanceof Error ? err.message : 'Cloudinary upload request failed.',
            [env.apiSecret, env.apiKey],
          ),
        },
        retrieval: {
          attempted: false,
          ok: false,
          sizeBytes: 0,
          downloadedSha256: null,
          checksumMatched: false,
          message: 'Skipped because upload failed.',
        },
        cleanup: {
          attempted: false,
          ok: false,
          deleted: false,
          publicId: null,
          attempts: 0,
          message: 'Skipped because upload failed.',
        },
      };
    }

    const uploadSummary = {
      attempted: true,
      ok: uploadRes.ok && Boolean(uploadRes.publicUrl),
      folder: SMOKE_TEST_FOLDER_PREFIX,
      publicId: uploadRes.key || null,
      assetId: uploadRes.assetId ?? null,
      secureUrl: stripUrlQueryAndCredentials(uploadRes.publicUrl),
      sizeBytes: uploadRes.sizeBytes,
      originalSha256,
      attempts: uploadRes.attempts,
      message: uploadRes.message,
    };

    if (!uploadRes.ok || !uploadRes.publicUrl) {
      return {
        ok: false,
        checkedAt,
        configuration,
        upload: uploadSummary,
        retrieval: {
          attempted: false,
          ok: false,
          sizeBytes: 0,
          downloadedSha256: null,
          checksumMatched: false,
          message: 'Skipped because upload failed.',
        },
        cleanup: {
          attempted: false,
          ok: false,
          deleted: false,
          publicId: null,
          attempts: 0,
          message: 'Skipped because upload failed.',
        },
      };
    }

    let retrievalSummary: CloudinarySmokeTestResult['retrieval'];
    try {
      const dlRes = await this.download(uploadRes.publicUrl, originalSha256);
      const checksumMatched = dlRes.checksumMatched === true && dlRes.checksumSha256 === originalSha256;
      const retrievalOk = dlRes.ok && checksumMatched && dlRes.sizeBytes === payload.length;
      retrievalSummary = {
        attempted: true,
        ok: retrievalOk,
        sizeBytes: dlRes.sizeBytes,
        downloadedSha256: dlRes.checksumSha256,
        checksumMatched,
        message: retrievalOk
          ? 'Downloaded asset and verified SHA-256 checksum.'
          : dlRes.message,
      };
    } catch (err) {
      retrievalSummary = {
        attempted: true,
        ok: false,
        sizeBytes: 0,
        downloadedSha256: null,
        checksumMatched: false,
        message: redactSecretStrings(
          err instanceof Error ? err.message : 'Cloudinary retrieval request failed.',
          [env.apiSecret, env.apiKey],
        ),
      };
    }

    // Always attempt cleanup of the temporary smoke-test object even if retrieval/checksum failed.
    let cleanupRes: CloudinaryDeleteResult;
    try {
      cleanupRes = await this.deleteSmokeTestAsset({
        publicId: uploadRes.key,
        resourceType: 'raw',
      });
    } catch (err) {
      cleanupRes = {
        ok: false,
        deleted: false,
        publicId: uploadRes.key,
        result: null,
        attempts: 1,
        message: redactSecretStrings(
          err instanceof Error ? err.message : 'Cloudinary cleanup request failed.',
          [env.apiSecret, env.apiKey],
        ),
      };
    }

    const cleanupSummary = {
      attempted: true,
      ok: cleanupRes.ok,
      deleted: cleanupRes.deleted,
      publicId: cleanupRes.publicId,
      attempts: cleanupRes.attempts,
      message: cleanupRes.message,
    };

    const overallOk =
      configuration.allEnvVarsConfigured
      && uploadSummary.ok
      && retrievalSummary.ok
      && cleanupSummary.ok;

    return {
      ok: overallOk,
      checkedAt,
      configuration,
      upload: uploadSummary,
      retrieval: retrievalSummary,
      cleanup: cleanupSummary,
    };
  }

  /**
   * Computes tracked asset counts and stored bytes from application metadata.
   * Explicitly marks bandwidth/transformations as unavailable from metadata unless
   * an administrator syncs provider-reported figures.
   */
  public static summarizeTrackedUsage(input: {
    productionVideos: Array<{ sizeBytes: number; uploaded: boolean; failed?: boolean; duplicate?: boolean }>;
    sceneImages: Array<{ sizeBytes: number; status: string }>;
    characterRefs: Array<{ sizeBytes: number; status: string }>;
    thumbnails: Array<{ sizeBytes: number; hasComposited: boolean }>;
  }): {
    dataSource: 'tracked_metadata_estimate';
    videoCount: number;
    videoBytes: number;
    sceneImageCount: number;
    sceneImageBytes: number;
    characterRefCount: number;
    characterRefBytes: number;
    thumbnailCount: number;
    thumbnailBytes: number;
    totalStoredBytes: number;
    failedUploads: number;
    duplicateSkipped: number;
    providerBandwidthReported: false;
    providerTransformationsReported: false;
    retentionSafetyRule: string;
  } {
    let videoCount = 0;
    let videoBytes = 0;
    let failedUploads = 0;
    let duplicateSkipped = 0;
    for (const v of input.productionVideos) {
      if (v.uploaded) {
        videoCount += 1;
        videoBytes += Math.max(0, v.sizeBytes || 0);
      }
      if (v.failed) failedUploads += 1;
      if (v.duplicate) duplicateSkipped += 1;
    }

    let sceneImageCount = 0;
    let sceneImageBytes = 0;
    for (const img of input.sceneImages) {
      if (img.status === 'generated' || img.status === 'reused') {
        if (img.status === 'reused') duplicateSkipped += 1;
        else {
          sceneImageCount += 1;
          sceneImageBytes += Math.max(0, img.sizeBytes || 0);
        }
      } else if (img.status === 'failed') {
        failedUploads += 1;
      }
    }

    const activeRefs = input.characterRefs.filter((r) => r.status !== 'deleted');
    const characterRefCount = activeRefs.length;
    const characterRefBytes = activeRefs.reduce((a, r) => a + Math.max(0, r.sizeBytes || 0), 0);

    const thumbnailCount = input.thumbnails.filter((t) => t.hasComposited).length;
    const thumbnailBytes = input.thumbnails.reduce((a, t) => a + Math.max(0, t.sizeBytes || 0), 0);

    return {
      dataSource: 'tracked_metadata_estimate',
      videoCount,
      videoBytes,
      sceneImageCount,
      sceneImageBytes,
      characterRefCount,
      characterRefBytes,
      thumbnailCount,
      thumbnailBytes,
      totalStoredBytes: videoBytes + sceneImageBytes + characterRefBytes + thumbnailBytes,
      failedUploads,
      duplicateSkipped,
      providerBandwidthReported: false,
      providerTransformationsReported: false,
      retentionSafetyRule: 'Protected: in-use character references, thumbnails, and production assets are never auto-deleted.',
    };
  }
}

