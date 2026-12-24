export type StorageProviderId = 'cloudinary' | 'local';

export interface StorageUploadInput {
  key: string;
  data: Buffer;
  contentType: string;
  expectedSha256?: string;
}

export interface StorageUploadResult {
  ok: boolean;
  provider: StorageProviderId;
  key: string;
  assetId?: string | null;
  sizeBytes: number;
  checksumSha256: string;
  etag: string | null;
  publicUrl: string | null;
  verified: boolean;
  attempts: number;
  message: string;
}

export interface StorageDownloadResult {
  ok: boolean;
  provider: StorageProviderId;
  key: string;
  data: Buffer | null;
  sizeBytes: number;
  checksumSha256: string | null;
  checksumMatched: boolean | null;
  contentType: string | null;
  message: string;
}

export interface StorageProviderConfigSummary {
  provider: StorageProviderId;
  configured: boolean;
  durable: boolean;
  freeTierSummary: string;
  missingEnvVars: string[];
  notes: string;
}

/**
 * Extensible storage adapter interface.
 * Cloudinary is currently the sole active durable cloud provider; future providers
 * can implement this interface without changing calling code or artifact APIs.
 */
export interface MediaStorageAdapter {
  readonly providerId: StorageProviderId;
  readonly durable: boolean;
  getConfiguration(): StorageProviderConfigSummary;
  upload(input: StorageUploadInput): Promise<StorageUploadResult>;
  download(key: string, expectedSha256?: string): Promise<StorageDownloadResult>;
  verifyObject(key: string, expectedSha256?: string, expectedSizeBytes?: number): Promise<{
    ok: boolean;
    exists: boolean;
    sizeBytes: number | null;
    checksumMatched: boolean | null;
    message: string;
  }>;
}
