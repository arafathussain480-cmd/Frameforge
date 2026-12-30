import crypto from 'node:crypto';
import type { MediaStorageAdapter } from '../../../storage/types.ts';
import { queryDb } from '../../../db/client.ts';
import type { CharacterDesign, CharacterViewAngle } from '../types.ts';
import { computeCharacterIdentityHash, type CharacterBodyPart } from '../rigs/rig-v2/characterRigSchema.ts';
import { saveCartoonArtworkToLibrary } from './cartoonArtworkLibrary.ts';

export interface CharacterArtworkAsset {
  data: Buffer;
  width: number;
  height: number;
  checksumSha256: string;
  secureUrl: string;
  reused: boolean;
}


/**
 * Generated SDXL character parts are conditioned on the full-body three-quarter
 * reference. Override only that view; front/profile/back retain their own
 * separately materialized artwork until view-specific cutouts exist.
 */
export function attachGeneratedPartsToRigViews(
  views: Partial<Record<CharacterViewAngle, Record<string, string>>>,
  partUrls: Record<string, string>,
): Partial<Record<CharacterViewAngle, Record<string, string>>> {
  if (Object.keys(partUrls).length === 0) return views;
  return {
    ...views,
    three_quarter: {
      ...(views.three_quarter ?? {}),
      ...partUrls,
    },
  };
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


/**
 * Builds one isolated cutout prompt for an existing rig slot.
 * This does not infer pivots or prove segmentation; callers must validate
 * the generated silhouette and alignment before adding it to a live rig.
 */
export function buildCharacterPartPrompt(character: CharacterDesign, part: CharacterBodyPart): string {
  const palette = character.palette;
  const appearance = character.appearance ?? {};
  const partDescription: Record<CharacterBodyPart, string> = {
    head: 'one complete head including skull and ears, without neck or torso',
    face: 'one facial feature layout only, front-facing, no hair or head silhouette',
    hair_back: 'rear hair mass only, no face or body',
    hair_front: 'front hair fringe and side locks only, no face or body',
    eyes: 'a matched pair of eyes as one isolated transparent asset',
    eyebrows: 'a matched pair of eyebrows as one isolated transparent asset',
    eyelids: 'a matched pair of eyelids as one isolated transparent asset',
    nose: 'one nose only, isolated',
    mouth: 'one neutral mouth shape only, isolated',
    neck: 'neck only, no head or torso',
    torso: 'upper torso and clothing silhouette only, no arms, head or pelvis',
    pelvis: 'pelvis and waist clothing only, no legs or torso',
    left_upper_arm: 'left upper arm only, shoulder to elbow',
    left_forearm: 'left forearm only, elbow to wrist',
    left_hand: 'left hand only, palm and fingers',
    right_upper_arm: 'right upper arm only, shoulder to elbow',
    right_forearm: 'right forearm only, elbow to wrist',
    right_hand: 'right hand only, palm and fingers',
    left_thigh: 'left thigh only, hip to knee',
    left_shin: 'left lower leg only, knee to ankle',
    left_foot: 'left foot and shoe only',
    right_thigh: 'right thigh only, hip to knee',
    right_shin: 'right lower leg only, knee to ankle',
    right_foot: 'right foot and shoe only',
    clothing: 'clothing overlay details only, no body parts',
    accessories: 'the character accessories only, no body parts',
  };
  const identity = [
    character.description,
    appearance.clothingStyle ? `clothing ${appearance.clothingStyle}` : '',
    appearance.hairStyle ? `hair ${appearance.hairStyle}` : '',
    appearance.faceShape ? `face ${appearance.faceShape}` : '',
    appearance.accessories?.length ? `accessories ${appearance.accessories.join(', ')}` : '',
  ].filter(Boolean).join('; ');
  return [
    'Create exactly ONE isolated, production-ready 2D animated character rig component.',
    `Component: ${part}. Draw ${partDescription[part]}.`,
    `Character identity must match exactly: ${character.name}, ${character.role}; ${identity}.`,
    `Palette lock: skin ${palette.skinHex}, hair ${palette.hairHex}, shirt ${palette.shirtHex}, trousers ${palette.pantsHex}, accent ${palette.accentHex}.`,
    'Match the same polished hand-painted Bangladeshi family-animation style and material finish as the supplied character reference. Transparent background, centered, full component visible, clean antialiased silhouette.',
    'No other body parts, no extra limbs, no duplicate component, no scenery, no floor, no shadow, no text, no labels, no watermark, strictly 2D illustration, not 3D and not photorealistic.',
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
