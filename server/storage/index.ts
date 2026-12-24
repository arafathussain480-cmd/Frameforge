import { CloudinaryStorageAdapter } from './cloudinaryAdapter.ts';
import { LocalDiskStorageAdapter } from './localAdapter.ts';
import type { MediaStorageAdapter, StorageProviderConfigSummary, StorageProviderId } from './types.ts';

const cloudinaryAdapter = new CloudinaryStorageAdapter();
const localAdapter = new LocalDiskStorageAdapter();

/**
 * Cloudinary is the sole active durable cloud storage provider.
 * Falls back to local ephemeral disk only if explicitly requested or unconfigured.
 */
export function getRequestedStorageProvider(): StorageProviderId {
  const raw = (process.env.MEDIA_STORAGE_PROVIDER ?? 'cloudinary').trim().toLowerCase();
  if (raw === 'local') return 'local';
  return 'cloudinary';
}

export function getStorageAdapter(provider?: StorageProviderId): MediaStorageAdapter {
  const selected = provider ?? getRequestedStorageProvider();
  if (selected === 'local') return localAdapter;
  return cloudinaryAdapter;
}

export function listStorageProviders(): StorageProviderConfigSummary[] {
  return [
    cloudinaryAdapter.getConfiguration(),
    localAdapter.getConfiguration(),
  ];
}

export { cloudinaryAdapter, localAdapter };
export * from './types.ts';
