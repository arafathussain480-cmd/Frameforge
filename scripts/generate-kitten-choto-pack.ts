import os from 'node:os';
import path from 'node:path';
import { CloudinaryStorageAdapter } from '../server/storage/cloudinaryAdapter.ts';
import {
  CharacterArtworkGenerationPipeline,
  buildKittenChotoDesign,
} from '../server/engines/cartoon2d/artwork/characterArtworkPipeline.ts';
import { auditCharacterArtworkProviders } from '../server/engines/cartoon2d/artwork/providerCapabilities.ts';

async function main() {
  const cacheRootDir =
    (process.env.CARTOON_CACHE_DIR ?? '').trim() ||
    path.join(os.tmpdir(), 'frameforge-cartoon-cache');

  const kitten = buildKittenChotoDesign();
  const audit = auditCharacterArtworkProviders({ env: process.env });
  const storage = new CloudinaryStorageAdapter();
  const pipeline = new CharacterArtworkGenerationPipeline({ env: process.env });

  const result = await pipeline.runCharacterWorkflow(kitten, {
    cacheRootDir,
    storage,
    syncCloudinary: storage.getConfiguration().configured,
  });

  const summary = {
    characterId: kitten.id,
    characterIdentityKey: result.characterIdentityKey,
    ok: result.ok,
    blocked: result.blocked,
    quotaExhausted: result.quotaExhausted,
    providerRequestsSent: result.providerRequestsSent,
    checkpointPath: result.checkpointPath,
    provenancePath: result.provenancePath,
    providerAuditSummary: audit.providers.map((p) => ({
      providerId: p.providerId,
      modelId: p.modelId,
      implementedInRepo: p.implementedInRepo,
      transparentPngAlpha: p.capabilities.transparentPngAlpha,
      referenceConditioning: p.capabilities.referenceConditioning,
      eligibleForTransparentCharacterPack: p.runtime.eligibleForTransparentCharacterPack,
      eligibleForOpaqueEnvironments: p.runtime.eligibleForOpaqueEnvironments,
      blockingReasons: p.runtime.blockingReasons,
    })),
    missingCapabilityReport: result.missingCapabilityReport,
    errorMessage: result.errorMessage,
  };

  console.log(JSON.stringify(summary, null, 2));
  if (!result.ok) {
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error('Fatal error running kitten_choto artwork generation check:', err);
  process.exit(1);
});
