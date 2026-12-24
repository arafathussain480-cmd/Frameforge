import crypto from 'node:crypto';
import { computeSha256Hex, sanitizeStorageKey, withRetry } from './localAdapter.ts';
import type {
  MediaStorageAdapter,
  StorageDownloadResult,
  StorageProviderConfigSummary,
  StorageUploadInput,
  StorageUploadResult,
} from './types.ts';

function cloudinaryResourceType(contentType: string): 'video' | 'raw' | 'image' {
  if (contentType.startsWith('video/') || contentType.startsWith('audio/')) return 'video';
  if (contentType.startsWith('image/')) return 'image';
  return 'raw';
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
    const publicId = safeKey.replace(/\.[a-zA-Z0-9]+$/, '');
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
          secure_url?: string;
          etag?: string;
          bytes?: number;
          error?: { message?: string };
        };
        return { ok: res.ok, status: res.status, body };
      },
      { maxAttempts: 3, shouldRetry: (r) => !r.ok && r.status >= 500 },
    );

    if (!result.ok || !result.body.secure_url) {
      return {
        ok: false,
        provider: 'cloudinary',
        key: safeKey,
        sizeBytes: input.data.length,
        checksumSha256: checksum,
        etag: null,
        publicUrl: null,
        verified: false,
        attempts,
        message: `Cloudinary upload failed (HTTP ${result.status}): ${result.body.error?.message ?? 'missing secure_url'}.`,
      };
    }

    const sizeOk = result.body.bytes === undefined || result.body.bytes === input.data.length;
    return {
      ok: sizeOk,
      provider: 'cloudinary',
      key: publicId,
      sizeBytes: result.body.bytes ?? input.data.length,
      checksumSha256: checksum,
      etag: result.body.etag ?? null,
      publicUrl: result.body.secure_url,
      verified: sizeOk,
      attempts,
      message: sizeOk
        ? `Uploaded to Cloudinary and verified (${input.data.length} bytes).`
        : `Cloudinary returned unexpected byte size (expected ${input.data.length}, got ${result.body.bytes}).`,
    };
  }

  public async download(key: string, expectedSha256?: string): Promise<StorageDownloadResult> {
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
    const url = /^https:\/\//i.test(key)
      ? key
      : `https://res.cloudinary.com/${encodeURIComponent(env.cloudName)}/video/upload/${safeKey}`;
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
}
