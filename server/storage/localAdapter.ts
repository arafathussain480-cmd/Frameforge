import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  MediaStorageAdapter,
  StorageDownloadResult,
  StorageProviderConfigSummary,
  StorageUploadInput,
  StorageUploadResult,
} from './types.ts';

export function computeSha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function sanitizeStorageKey(rawKey: string): string {
  const cleaned = rawKey
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => segment.replace(/[^a-zA-Z0-9._-]/g, '_'))
    .filter((segment) => segment && segment !== '.' && segment !== '..')
    .join('/');
  if (!cleaned) {
    throw new Error('Invalid storage key.');
  }
  return cleaned.slice(0, 240);
}

export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: { maxAttempts?: number; baseDelayMs?: number; shouldRetry?: (result: T) => boolean } = {},
): Promise<{ result: T; attempts: number }> {
  const maxAttempts = Math.max(1, Math.min(5, options.maxAttempts ?? 3));
  const baseDelayMs = Math.max(10, options.baseDelayMs ?? 150);
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const result = await operation(attempt);
      if (options.shouldRetry && options.shouldRetry(result) && attempt < maxAttempts) {
        const delay = baseDelayMs * 2 ** (attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      return { result, attempts: attempt };
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts) throw err;
      const delay = baseDelayMs * 2 ** (attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Retry loop failed.');
}

export class LocalDiskStorageAdapter implements MediaStorageAdapter {
  public readonly providerId = 'local' as const;
  public readonly durable = false;
  private readonly rootDir: string;

  constructor(rootDir?: string) {
    this.rootDir = path.resolve(rootDir ?? path.join(process.cwd(), 'data', 'media'));
  }

  public getConfiguration(): StorageProviderConfigSummary {
    return {
      provider: 'local',
      configured: true,
      durable: false,
      freeTierSummary: 'Local container disk only (ephemeral on Render Free; NOT durable across redeploys or restarts).',
      missingEnvVars: [],
      notes: 'Use Cloudflare R2 or Cloudinary for durable production media storage. Local files are never auto-deleted.',
    };
  }

  private resolveSafePath(key: string): { safeKey: string; fullPath: string } {
    const safeKey = sanitizeStorageKey(key);
    const fullPath = path.resolve(this.rootDir, safeKey);
    if (!fullPath.startsWith(this.rootDir + path.sep)) {
      throw new Error('Refused path traversal outside media storage directory.');
    }
    return { safeKey, fullPath };
  }

  public async upload(input: StorageUploadInput): Promise<StorageUploadResult> {
    const { safeKey, fullPath } = this.resolveSafePath(input.key);
    const checksum = computeSha256Hex(input.data);
    if (input.expectedSha256 && input.expectedSha256.toLowerCase() !== checksum) {
      return {
        ok: false,
        provider: 'local',
        key: safeKey,
        sizeBytes: input.data.length,
        checksumSha256: checksum,
        etag: null,
        publicUrl: null,
        verified: false,
        attempts: 1,
        message: 'Pre-upload SHA-256 checksum mismatch; write aborted.',
      };
    }

    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    // Atomic write-then-rename prevents partial/corrupt files on disk.
    const tmpPath = `${fullPath}.tmp-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmpPath, input.data);
    fs.renameSync(tmpPath, fullPath);

    // Re-read to verify integrity on disk.
    const written = fs.readFileSync(fullPath);
    const verifiedChecksum = computeSha256Hex(written);
    const verified = verifiedChecksum === checksum && written.length === input.data.length;

    return {
      ok: verified,
      provider: 'local',
      key: safeKey,
      sizeBytes: written.length,
      checksumSha256: verifiedChecksum,
      etag: `"${verifiedChecksum.slice(0, 32)}"`,
      publicUrl: null,
      verified,
      attempts: 1,
      message: verified
        ? `Stored locally (ephemeral disk) and SHA-256 verified (${written.length} bytes).`
        : 'Local write integrity verification failed.',
    };
  }

  public async download(key: string, expectedSha256?: string): Promise<StorageDownloadResult> {
    const { safeKey, fullPath } = this.resolveSafePath(key);
    if (!fs.existsSync(fullPath)) {
      return {
        ok: false,
        provider: 'local',
        key: safeKey,
        data: null,
        sizeBytes: 0,
        checksumSha256: null,
        checksumMatched: null,
        contentType: null,
        message: 'Object not found on local disk.',
      };
    }
    const data = fs.readFileSync(fullPath);
    const checksum = computeSha256Hex(data);
    const checksumMatched = expectedSha256 ? checksum === expectedSha256.toLowerCase() : null;
    return {
      ok: checksumMatched !== false,
      provider: 'local',
      key: safeKey,
      data,
      sizeBytes: data.length,
      checksumSha256: checksum,
      checksumMatched,
      contentType: safeKey.endsWith('.mp4') ? 'video/mp4' : safeKey.endsWith('.wav') ? 'audio/wav' : 'application/octet-stream',
      message: checksumMatched === false ? 'Downloaded file SHA-256 mismatch.' : 'Downloaded from local disk.',
    };
  }

  public async verifyObject(key: string, expectedSha256?: string, expectedSizeBytes?: number) {
    const { safeKey, fullPath } = this.resolveSafePath(key);
    if (!fs.existsSync(fullPath)) {
      return { ok: false, exists: false, sizeBytes: null, checksumMatched: null, message: 'Object not found on local disk.' };
    }
    const stat = fs.statSync(fullPath);
    const sizeOk = expectedSizeBytes === undefined || stat.size === expectedSizeBytes;
    let checksumMatched: boolean | null = null;
    if (expectedSha256) {
      const actual = computeSha256Hex(fs.readFileSync(fullPath));
      checksumMatched = actual === expectedSha256.toLowerCase();
    }
    const ok = sizeOk && checksumMatched !== false;
    return {
      ok,
      exists: true,
      sizeBytes: stat.size,
      checksumMatched,
      message: ok ? `Local object ${safeKey} verified.` : `Local object ${safeKey} failed integrity check.`,
    };
  }
}
