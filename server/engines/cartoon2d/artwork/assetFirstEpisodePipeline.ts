import crypto from 'node:crypto';
import type { MediaStorageAdapter } from '../../../storage/types.ts';
import { queryDb } from '../../../db/client.ts';
import { computeCharacterIdentityHash } from '../rigs/rig-v2/characterRigSchema.ts';
import type { CharacterDesign, EpisodeManifest, SceneSpec } from '../types.ts';
import {
  type ArtworkLibraryCategory,
  type EpisodeAssetAuditResult,
  type ReusableAssetRecord,
} from './artworkFactoryTypes.ts';
import { findReusableArtworkAsset } from './cartoonArtworkLibrary.ts';

export interface AuditEpisodeOptions {
  dbQuery?: typeof queryDb;
  libraryJsonPath?: string;
  storage?: MediaStorageAdapter;
}

/**
 * Performs an asset-first audit of an episode manifest against the reusable Cloudinary/Neon library.
 * Identifies reusable approved assets and strictly distinguishes missing assets that require generation.
 */
export async function auditEpisodeAssets(
  manifest: EpisodeManifest,
  storage?: MediaStorageAdapter,
  options: AuditEpisodeOptions = {},
): Promise<EpisodeAssetAuditResult> {
  const dummyStorage: MediaStorageAdapter = storage ?? {
    providerId: 'cloudinary',
    durable: true,
    getConfiguration: () => ({
      provider: 'cloudinary',
      configured: true,
      durable: true,
      freeTierSummary: 'mock',
      missingEnvVars: [],
      notes: '',
    }),
    upload: async () => ({
      ok: false,
      provider: 'cloudinary',
      key: '',
      assetId: null,
      sizeBytes: 0,
      checksumSha256: '',
      etag: null,
      publicUrl: null,
      verified: false,
      attempts: 0,
      message: 'read-only check',
    }),
    download: async () => ({
      ok: false,
      provider: 'cloudinary',
      key: '',
      data: null,
      sizeBytes: 0,
      checksumSha256: null,
      checksumMatched: null,
      contentType: null,
      message: 'not found',
    }),
    verifyObject: async () => ({
      ok: false,
      exists: false,
      sizeBytes: null,
      checksumMatched: null,
      message: 'not verified',
    }),
  };

  const reusableLibraryAssets: EpisodeAssetAuditResult['reusableLibraryAssets'] = [];
  const missingAssets: EpisodeAssetAuditResult['missingAssets'] = [];

  // 1. Audit character master references and views
  for (const char of manifest.characters) {
    const identityKey = computeCharacterIdentityHash(char);

    // Master reference check
    const masterFound = await findReusableArtworkAsset(
      dummyStorage,
      {
        category: 'characters',
        characterIdentityKey: identityKey,
      },
      options,
    );

    if (masterFound && masterFound.secureUrl) {
      reusableLibraryAssets.push({
        category: 'characters',
        slot: `character_master:${char.id}`,
        assetId: masterFound.id,
        secureUrl: masterFound.secureUrl,
        checksumSha256: masterFound.checksumSha256,
      });
    } else {
      missingAssets.push({
        category: 'characters',
        slot: `character_master:${char.id}`,
        description: `Master reference sheet for character '${char.name}' (${char.id})`,
        suggestedProvider: 'sogni-krea-2-turbo',
      });
    }

    // Check views used across scenes
    const viewsNeeded = new Set<string>();
    const expressionsNeeded = new Set<string>();

    for (const scene of manifest.scenes) {
      for (const placement of scene.characters) {
        if (placement.characterId === char.id) {
          if (placement.view) viewsNeeded.add(placement.view);
          if (placement.expression) expressionsNeeded.add(placement.expression);
        }
      }
    }

    for (const view of viewsNeeded) {
      const viewFound = await findReusableArtworkAsset(
        dummyStorage,
        {
          category: 'character_views',
          characterIdentityKey: identityKey,
          kind: 'character_views',
        },
        options,
      );

      if (viewFound && viewFound.secureUrl) {
        reusableLibraryAssets.push({
          category: 'character_views',
          slot: `character_view:${char.id}:${view}`,
          assetId: viewFound.id,
          secureUrl: viewFound.secureUrl,
          checksumSha256: viewFound.checksumSha256,
        });
      } else {
        missingAssets.push({
          category: 'character_views',
          slot: `character_view:${char.id}:${view}`,
          description: `Turnaround angle '${view}' for character '${char.name}'`,
          suggestedProvider: 'sogni-krea-2-turbo',
        });
      }
    }

    for (const expr of expressionsNeeded) {
      const exprFound = await findReusableArtworkAsset(
        dummyStorage,
        {
          category: 'expressions',
          characterIdentityKey: identityKey,
          kind: 'expressions',
        },
        options,
      );

      if (exprFound && exprFound.secureUrl) {
        reusableLibraryAssets.push({
          category: 'expressions',
          slot: `character_expression:${char.id}:${expr}`,
          assetId: exprFound.id,
          secureUrl: exprFound.secureUrl,
          checksumSha256: exprFound.checksumSha256,
        });
      } else {
        missingAssets.push({
          category: 'expressions',
          slot: `character_expression:${char.id}:${expr}`,
          description: `Facial expression '${expr}' for character '${char.name}'`,
          suggestedProvider: 'cloudflare-leonardo-phoenix',
        });
      }
    }
  }

  // 2. Audit scene environments / backgrounds
  for (const scene of manifest.scenes) {
    const envFound = await findReusableArtworkAsset(
      dummyStorage,
      {
        category: 'environments',
        environmentType: scene.backgroundPreset,
        timeOfDay: scene.timeOfDay,
      },
      options,
    );

    if (envFound && envFound.secureUrl) {
      reusableLibraryAssets.push({
        category: 'environments',
        slot: `environment:${scene.id}:${scene.backgroundPreset}`,
        assetId: envFound.id,
        secureUrl: envFound.secureUrl,
        checksumSha256: envFound.checksumSha256,
      });
    } else {
      missingAssets.push({
        category: 'environments',
        slot: `environment:${scene.id}:${scene.backgroundPreset}`,
        description: `2D cartoon background for scene ${scene.index} (${scene.backgroundPreset}, ${scene.timeOfDay})`,
        suggestedProvider: 'sogni-krea-2-turbo',
      });
    }
  }

  const totalRequiredAssets = reusableLibraryAssets.length + missingAssets.length;
  const reusePercentage =
    totalRequiredAssets > 0
      ? Math.round((reusableLibraryAssets.length / totalRequiredAssets) * 100)
      : 100;

  return {
    episodeId: manifest.id,
    totalRequiredAssets,
    reusableLibraryAssets,
    missingAssets,
    reusePercentage,
    canProceedWithoutGeneration: missingAssets.length === 0,
    auditedAt: new Date().toISOString(),
  };
}
