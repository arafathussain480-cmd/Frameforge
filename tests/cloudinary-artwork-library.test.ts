import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restoreCartoonArtworkFromLibrary, saveCartoonArtworkToLibrary } from '../server/engines/cartoon2d/artwork/cartoonArtworkLibrary.ts';
import type { MediaStorageAdapter, StorageUploadInput, StorageUploadResult } from '../server/storage/types.ts';

class MockStorage implements MediaStorageAdapter {
  readonly providerId = 'cloudinary' as const;
  readonly durable = true;
  uploads: StorageUploadInput[] = [];
  exists = false;
  downloadData: Buffer | null = null;
  downloadChecksumMatches = true;
  getConfiguration() {
    return { provider: 'cloudinary' as const, configured: true, durable: true, freeTierSummary: 'test', missingEnvVars: [], notes: '' };
  }
  async upload(input: StorageUploadInput): Promise<StorageUploadResult> {
    this.uploads.push(input);
    return { ok: true, provider: 'cloudinary', key: input.key.endsWith('.png') ? input.key.slice(0, -4) : input.key, assetId: 'asset-test', sizeBytes: input.data.length, checksumSha256: input.expectedSha256 ?? '', etag: null, publicUrl: 'https://res.cloudinary.com/test/image/upload/frameforge/library/test.png', verified: true, attempts: 1, message: 'uploaded' };
  }
  async download(_url: string, checksumSha256: string) { return { ok: Boolean(this.downloadData), provider: 'cloudinary' as const, key: 'test', data: this.downloadData, sizeBytes: this.downloadData?.length ?? 0, checksumSha256: this.downloadChecksumMatches ? checksumSha256 : '0'.repeat(64), checksumMatched: this.downloadChecksumMatches, contentType: 'image/png', message: 'test download' }; }
  async verifyObject() { return { ok: false, exists: false, sizeBytes: null, checksumMatched: null, message: 'unused' }; }
  async checkExists() {
    return this.exists
      ? { exists: true, url: 'https://res.cloudinary.com/test/image/upload/frameforge/library/test' }
      : { exists: false, url: null };
  }
}

async function main() {
  process.env.PERSISTENCE_BACKEND = 'file';
  const data = Buffer.from('fake png test payload');
  const tempDir = await mkdtemp(join(tmpdir(), 'frameforge-artwork-'));
  const libraryJsonPath = join(tempDir, 'library.json');
  const checksum = 'a'.repeat(64);
  const storage = new MockStorage();
  const first = await saveCartoonArtworkToLibrary(storage, {
    kind: 'environment_background', data, checksumSha256: checksum,
    width: 1024, height: 1024, prompt: 'Bangladeshi village cinematic 2D background',
    environmentType: 'village', timeOfDay: 'day', weather: 'none',
    tags: ['FrameForge', 'village'],
  }, { libraryJsonPath });
  assert.equal(first.ok, true);
  assert.equal(first.uploaded, true);
  assert.equal(storage.uploads.length, 1);
  assert.equal(storage.uploads[0].key.startsWith('frameforge/library/environment_background/'), true);
  assert.equal(storage.uploads[0].key.endsWith('.png'), true);

  const restoreStorage = new MockStorage();
  restoreStorage.downloadData = data;
  const restored = await restoreCartoonArtworkFromLibrary(restoreStorage, {
    kind: 'environment_background', prompt: 'Bangladeshi village cinematic 2D background',
    environmentType: 'village', timeOfDay: 'day', weather: 'none',
  }, { libraryJsonPath });
  assert.equal(restored?.data.equals(data), true);
  assert.equal(restored?.width, 1024);

  const wrongPrompt = await restoreCartoonArtworkFromLibrary(restoreStorage, {
    kind: 'environment_background', prompt: 'different artwork prompt',
    environmentType: 'village', timeOfDay: 'day', weather: 'none',
  }, { libraryJsonPath });
  assert.equal(wrongPrompt, null);

  restoreStorage.downloadChecksumMatches = false;
  const checksumMismatch = await restoreCartoonArtworkFromLibrary(restoreStorage, {
    kind: 'environment_background', prompt: 'Bangladeshi village cinematic 2D background',
    environmentType: 'village', timeOfDay: 'day', weather: 'none',
  }, { libraryJsonPath });
  assert.equal(checksumMismatch, null);

  const reusedStorage = new MockStorage();
  reusedStorage.exists = true;
  const reused = await saveCartoonArtworkToLibrary(reusedStorage, {
    kind: 'environment_background', data, checksumSha256: checksum,
    width: 1024, height: 1024, prompt: 'Bangladeshi village cinematic 2D background',
  });
  assert.equal(reused.ok, true);
  assert.equal(reused.reused, true);
  assert.equal(reusedStorage.uploads.length, 0);

  const tooLarge = await saveCartoonArtworkToLibrary(storage, {
    kind: 'story_prop', data: Buffer.alloc(10 * 1024 * 1024 + 1),
    checksumSha256: checksum, width: 512, height: 512, prompt: 'oversized',
  });
  assert.equal(tooLarge.ok, false);
  await rm(tempDir, { recursive: true, force: true });
  console.log('PASS Cloudinary artwork library: upload, deduplication, exact restore, prompt mismatch, checksum guard, and 10 MB guard');
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
