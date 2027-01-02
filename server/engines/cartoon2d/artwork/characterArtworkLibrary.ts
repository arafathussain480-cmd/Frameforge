import crypto from 'node:crypto';
import type { MediaStorageAdapter } from '../../../storage/types.ts';
import { queryDb } from '../../../db/client.ts';
import type { CharacterDesign, CharacterExpression, CharacterViewAngle, MouthViseme } from '../types.ts';
import { computeCharacterIdentityHash, type CharacterBodyPart } from '../rigs/rig-v2/characterRigSchema.ts';
import { saveCartoonArtworkToLibrary, loadLocalLibraryStore } from './cartoonArtworkLibrary.ts';

export interface CharacterArtworkAsset {
  data: Buffer;
  width: number;
  height: number;
  checksumSha256: string;
  secureUrl: string;
  reused: boolean;
}


/**
 * Generated character parts are conditioned on the full-body three-quarter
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

export function buildCharacterViewReferencePrompt(character: CharacterDesign, view: CharacterViewAngle): string {
  const palette = character.palette;
  const viewDirection: Record<CharacterViewAngle, string> = {
    front: 'exact straight-on front view, both eyes and shoulders visible symmetrically',
    three_quarter: 'three-quarter view facing camera, both eyes visible with natural perspective',
    profile: 'exact 90-degree side profile facing right, only one eye visible, nose and chin in clear profile',
    back: 'exact rear view facing away from camera, back of head and clothing visible, no face visible',
  };
  return [
    'Create a full-body character turnaround reference for a professional 2D animated feature.',
    `Character identity: ${character.name}, ${character.role}. ${character.description}.`,
    `Required camera angle: ${viewDirection[view]}.`,
    `Hair: ${character.appearance?.hairStyle ?? 'match master reference'}; face: ${character.appearance?.faceShape ?? 'match master reference'}; clothing: ${character.appearance?.clothingStyle ?? 'match master reference'}.`,
    `Palette lock: skin ${palette.skinHex}, hair ${palette.hairHex}, shirt ${palette.shirtHex}, trousers ${palette.pantsHex}, accent ${palette.accentHex}.`,
    'Use the supplied master character image as the only identity and design reference. Preserve the exact same person, age, proportions, hairstyle, clothing design, accessories, painted texture, line weight and colors. Change only the viewing angle.',
    'Show one complete character from head to shoes in a neutral relaxed standing pose. Entire silhouette inside frame, centered, same scale and proportions as master reference.',
    'Transparent background, clean alpha cutout, no floor, shadow, scenery, text, labels, watermark, extra people or duplicate limbs. Highly detailed cinematic hand-painted 2D family animation, never 3D or photorealistic.',
  ].join(' ').slice(0, 11500);
}

export function buildCharacterPartPrompt(character: CharacterDesign, part: CharacterBodyPart, view: CharacterViewAngle = 'three_quarter'): string {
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
    `Required viewing angle: ${view}. Match the exact perspective of the supplied ${view} turnaround reference; do not rotate or reinterpret the angle.`,
    `Component: ${part}. Draw ${partDescription[part]}.`,
    `Character identity must match exactly: ${character.name}, ${character.role}; ${identity}.`,
    `Palette lock: skin ${palette.skinHex}, hair ${palette.hairHex}, shirt ${palette.shirtHex}, trousers ${palette.pantsHex}, accent ${palette.accentHex}.`,
    'Match the same polished hand-painted Bangladeshi family-animation style and material finish as the supplied character reference. Transparent background, centered, full component visible, clean antialiased silhouette.',
    'No other body parts, no extra limbs, no duplicate component, no scenery, no floor, no shadow, no text, no labels, no watermark, strictly 2D illustration, not 3D and not photorealistic.',
  ].join(' ').slice(0, 11_500);
}


export function buildCharacterExpressionPrompt(
  character: CharacterDesign,
  expression: CharacterExpression,
  layer: 'eyebrows' | 'eyelids' | 'mouth',
): string {
  const palette = character.palette;
  const appearance = character.appearance ?? {};
  const expressionDetail: Record<CharacterExpression, string> = {
    neutral: 'calm neutral expression',
    happy: 'warm genuine happy expression',
    sad: 'subtle sadness with inner brows raised',
    angry: 'controlled anger with brows lowered',
    surprised: 'surprised expression with raised brows',
    afraid: 'fearful expression with tense brows',
    confused: 'puzzled expression with asymmetrical brows',
    excited: 'bright excited expression',
    thinking: 'thoughtful expression with gently furrowed brows',
  };
  const layerDetail = {
    eyebrows: 'only the two eyebrows, no eyes, no face, no hair',
    eyelids: 'only the paired upper and lower eyelid artwork, no eyeballs and no face',
    mouth: 'only the mouth and lips, no nose, no face and no teeth outside the mouth area',
  }[layer];
  return [
    'Create one isolated transparent PNG facial rig overlay for an existing 2D animated character.',
    `Character: ${character.name}, ${character.role}. Identity: ${character.description}.`,
    `Hair: ${appearance.hairStyle ?? 'match reference'}; face: ${appearance.faceShape ?? 'match reference'}.`,
    `Skin palette ${palette.skinHex}; hair palette ${palette.hairHex}; accent ${palette.accentHex}.`,
    `Expression: ${expressionDetail[expression]}.`,
    `Required layer: ${layerDetail}.`,
    'Use the supplied full-body character reference as the identity and art-style source. Preserve exact character design, proportions, linework, painted texture and colors.',
    'Centered facial overlay on a transparent background, clean antialiased edges, no other body parts, no scenery, no text, no watermark. High-quality cinematic 2D family animation, never 3D or photorealistic.',
  ].join(' ').slice(0, 11500);
}

export function buildCharacterVisemePrompt(
  character: CharacterDesign,
  viseme: MouthViseme,
): string {
  const palette = character.palette;
  const mouthShape: Record<MouthViseme, string> = {
    closed: 'lips gently closed, no gap',
    mbp: 'lips firmly pressed together for M B P sounds',
    fv: 'upper teeth lightly touching lower lip for F and V sounds',
    oo: 'small rounded forward O mouth',
    oh: 'medium open rounded O mouth',
    ee: 'wide horizontal E smile mouth',
    wide: 'wide open horizontal speaking mouth',
    ah: 'vertically open A mouth with visible tongue and upper teeth',
  };
  return [
    'Create exactly one isolated mouth viseme sprite for a professional 2D animated character.',
    `Character: ${character.name}; identity description: ${character.description}.`,
    `Skin ${palette.skinHex}, hair ${palette.hairHex}, accent ${palette.accentHex}.`,
    `Required phoneme mouth pose: ${viseme} — ${mouthShape[viseme]}.`,
    'Use the supplied full-body character reference to match the exact face style, skin tone, lip color, line weight and painted finish.',
    'Only the mouth artwork, centered and aligned for a front-facing face; transparent background, crisp antialiased alpha edge.',
    'No full face, no nose, no eyes, no head, no text, no labels, no watermark. Cinematic hand-painted 2D animation, never 3D or photorealistic.',
  ].join(' ').slice(0, 11500);
}

export async function restoreFullCharacterReference(
  storage: MediaStorageAdapter,
  characterIdentityKey: string,
  options: { dbQuery?: typeof queryDb; libraryJsonPath?: string } = {},
): Promise<CharacterArtworkAsset | null> {
  if (!characterIdentityKey || !storage.getConfiguration().configured || storage.providerId !== 'cloudinary') return null;
  const isPg = (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres';

  let secureUrl: string | null = null;
  let checksumSha256: string | null = null;
  let width = 1024;
  let height = 1024;

  if (isPg) {
    try {
      const runQuery = options.dbQuery ?? queryDb;
      const found = await runQuery<{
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
      if (row?.secure_url && /^[a-f0-9]{64}$/i.test(row.checksum_sha256)) {
        secureUrl = row.secure_url;
        checksumSha256 = row.checksum_sha256.toLowerCase();
        width = Number(row.width);
        height = Number(row.height);
      }
    } catch {
      // Fall back to local store if DB query fails
    }
  }

  if (!secureUrl || !checksumSha256) {
    const localStore = loadLocalLibraryStore(options.libraryJsonPath);
    const foundLocal = localStore.find(
      (r) =>
        r.approvalStatus !== 'rejected' &&
        r.assetKind === 'character_reference' &&
        r.characterIdentityKey === characterIdentityKey,
    );
    if (foundLocal?.secureUrl && /^[a-f0-9]{64}$/i.test(foundLocal.checksumSha256)) {
      secureUrl = foundLocal.secureUrl;
      checksumSha256 = foundLocal.checksumSha256.toLowerCase();
      width = foundLocal.width;
      height = foundLocal.height;
    }
  }

  if (!secureUrl || !checksumSha256) return null;
  const downloaded = await storage.download(secureUrl, checksumSha256);
  if (!downloaded.ok || !downloaded.data || downloaded.checksumMatched !== true ||
      downloaded.data.length === 0 || downloaded.data.length > 10 * 1024 * 1024) return null;
  return {
    data: downloaded.data,
    width,
    height,
    checksumSha256,
    secureUrl,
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
  options: { dbQuery?: typeof queryDb } = {},
): Promise<{ ok: boolean; secureUrl: string | null; reused: boolean; message: string }> {
  const checksumSha256 = crypto.createHash('sha256').update(data).digest('hex');
  const result = await saveCartoonArtworkToLibrary(
    storage,
    {
      kind: 'character_reference',
      data,
      checksumSha256,
      width,
      height,
      prompt,
      characterIdentityKey: computeCharacterIdentityHash(character),
      tags: ['frameforge', '2d-cartoon', 'full-character', character.role],
      metadata: {
        characterId: character.id,
        characterName: character.name,
        characterProfileId: character.characterProfileId ?? null,
        referenceType: 'full_body_master',
      },
    },
    { dbQuery: options.dbQuery },
  );
  return { ok: result.ok, secureUrl: result.secureUrl, reused: result.reused, message: result.message };
}
