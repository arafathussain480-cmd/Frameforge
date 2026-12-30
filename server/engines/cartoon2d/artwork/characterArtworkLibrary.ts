import crypto from 'node:crypto';
import type { MediaStorageAdapter } from '../../../storage/types.ts';
import { queryDb } from '../../../db/client.ts';
import type { CharacterDesign } from '../types.ts';
import { computeCharacterIdentityHash } from '../rigs/rig-v2/characterRigSchema.ts';
import { saveCartoonArtworkToLibrary } from './cartoonArtworkLibrary.ts';

export interface CharacterArtworkAsset {
  data: Buffer;
  width: number;
  height: number;
  checksumSha256: string;
  secureUrl: string;
  reused: boolean;
}

export function buildFullCharacterReferencePrompt(character: CharacterDesign): string {
  const palette = character.palette;
  const description = [
    character.description,
    character.personality ? `Personality shown subtly in posture: ${character.personality}` : '',
    character.appearance?.clothingStyle ? `Clothing style: ${character.appearance.clothingStyle}` : '',
    character.appearance?.hairStyle ? `Hair: ${character.appearance.hairStyle}` : '',
    character.appearance?.faceShape ? `Face shape: ${character.appearance.faceShape}` : '',
    character.appearance?.accessories?.length ? `Accessories: ${character.appearance.accessories.join(', ')}` : '',
  ].filter(Boolean).join('. ');
  return [
    'Create one complete, professional, highly detailed 2D animated feature-film character design reference.',
    'Show exactly one full-body character from head to shoes, standing naturally in a neutral relaxed pose, facing three-quarter toward camera.',
    'The entire character must be visible, centered, with hands and feet inside the frame; no cropping.',
    'Expressive appealing face, clean readable silhouette, beautifully painted clothing, nuanced hand-painted textures, cinematic soft studio lighting, polished Bangladeshi family-animation art direction.',
    `Character name: ${character.name}. Role: ${character.role}.`,
    `Character description: ${description}`,
    `Color identity: skin ${palette.skinHex}, hair ${palette.hairHex}, shirt ${palette.shirtHex}, trousers ${palette.pantsHex}, accent ${palette.accentHex}.`,
    'Transparent background with a clean isolated alpha cutout; no floor, no cast shadow, no scenery, no backdrop. Strictly 2D illustration, not 3D, not photorealistic.',
    'No text, no labels, no watermark, no extra people, no duplicate limbs, no props covering the body. Preserve fine hair, clothing edges and fingers against transparency.',
  ].join(' ').slice(0, 11_500);
}

export async function restoreFullCharacterReference(
  storage: MediaStorageAdapter,
  characterIdentityKey: string,
): Promise<CharacterArtworkAsset | null> {
  if (!characterIdentityKey || !storage.getConfiguration().configured || storage.providerId !== 'cloudinary') return null;
  if ((process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() !== 'postgres') return null;
  const found = await queryDb<{
    secure_url: string; checksum_sha256: string; width: number; height: number;
  }>(
    `SELECT secure_url, checksum_sha256, width, height
       FROM cartoon_artwork_assets
      WHERE asset_kind = 'character_reference'
        AND character_identity_key = $1
        AND approval_status <> 'rejected'
      ORDER BY CASE WHEN approval_status = 'approved' THEN 0 ELSE 1 END,
               created_at DESC
      LIMIT 1`,
    [characterIdentityKey],
  );
  const row = found.rows[0];
  if (!row?.secure_url || !/^[a-f0-9]{64}$/i.test(row.checksum_sha256)) return null;
  const downloaded = await storage.download(row.secure_url, row.checksum_sha256);
  if (!downloaded.ok || !downloaded.data || downloaded.checksumMatched !== true ||
      downloaded.data.length === 0 || downloaded.data.length > 10 * 1024 * 1024) return null;
  return {
    data: downloaded.data,
    width: Number(row.width),
    height: Number(row.height),
    checksumSha256: row.checksum_sha256.toLowerCase(),
    secureUrl: row.secure_url,
    reused: true,
  };
}

export async function saveFullCharacterReference(
  storage: MediaStorageAdapter,
  character: CharacterDesign,
  data: Buffer,
  width: number,
  height: number,
  prompt = buildFullCharacterReferencePrompt(character),
): Promise<{ ok: boolean; secureUrl: string | null; reused: boolean; message: string }> {
  const checksumSha256 = crypto.createHash('sha256').update(data).digest('hex');
  const result = await saveCartoonArtworkToLibrary(storage, {
    kind: 'character_reference',
    data,
    checksumSha256,
    width,
    height,
    prompt,
    characterIdentityKey: computeCharacterIdentityHash(character),
    tags: ['frameforge', 'sdxl', '2d-cartoon', 'full-character', character.role],
    metadata: {
      characterId: character.id,
      characterName: character.name,
      characterProfileId: character.characterProfileId ?? null,
      referenceType: 'full_body_master',
    },
  });
  return { ok: result.ok, secureUrl: result.secureUrl, reused: result.reused, message: result.message };
}
