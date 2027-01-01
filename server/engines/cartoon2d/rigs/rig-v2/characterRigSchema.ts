import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CharacterAccessoryKind,
  CharacterAppearanceSpec,
  CharacterClothingStyle,
  CharacterDesign,
  CharacterExpression,
  CharacterEyeShape,
  CharacterEyebrowShape,
  CharacterFaceShape,
  CharacterHairStyle,
  CharacterRigAssetPack,
  CharacterShoeStyle,
  CharacterViewAngle,
  MouthViseme,
} from '../../types.ts';

export const RIG_V2_TEMPLATE_ID = 'frameforge-rig-v2-master';
export const RIG_V2_TEMPLATE_VERSION = '2.0.0';

export const CHARACTER_BODY_PARTS = [
  'head',
  'face',
  'hair_back',
  'hair_front',
  'eyes',
  'eyebrows',
  'eyelids',
  'nose',
  'mouth',
  'neck',
  'torso',
  'pelvis',
  'left_upper_arm',
  'left_forearm',
  'left_hand',
  'right_upper_arm',
  'right_forearm',
  'right_hand',
  'left_thigh',
  'left_shin',
  'left_foot',
  'right_thigh',
  'right_shin',
  'right_foot',
  'clothing',
  'accessories',
] as const;

export type CharacterBodyPart = (typeof CHARACTER_BODY_PARTS)[number];

export const ALL_CHARACTER_VIEWS: readonly CharacterViewAngle[] = [
  'front',
  'three_quarter',
  'profile',
  'back',
] as const;

export const ALL_CHARACTER_EXPRESSIONS: readonly CharacterExpression[] = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'surprised',
  'afraid',
  'confused',
  'excited',
  'thinking',
] as const;

export const ALL_MOUTH_VISEMES: readonly MouthViseme[] = [
  'closed',
  'mbp',
  'fv',
  'oo',
  'oh',
  'ee',
  'wide',
  'ah',
] as const;

export interface NormalizedCharacterAppearance {
  faceShape: CharacterFaceShape;
  hairStyle: CharacterHairStyle;
  eyeShape: CharacterEyeShape;
  eyeColorHex: string;
  eyebrowShape: CharacterEyebrowShape;
  clothingStyle: CharacterClothingStyle;
  shoeStyle: CharacterShoeStyle;
  shoeColorHex: string;
  accessories: CharacterAccessoryKind[];
  headToBodyRatio: number;
  shoulderWidthRatio: number;
}

export interface CharacterPackManifest {
  schemaVersion: 1;
  templateId: string;
  version: string;
  characterId: string;
  characterProfileId: string | null;
  packId: string;
  packHash: string;
  appearance: NormalizedCharacterAppearance;
  palette: CharacterDesign['palette'];
  views: Record<CharacterViewAngle, Record<CharacterBodyPart, string>>;
  expressions: Record<CharacterExpression, { eyebrows: string; eyelids: string; mouth: string }>;
  visemes: Record<MouthViseme, string>;
  assetHashes: Record<string, string>;
  generatedAt: string;
}

export function sanitizeHexColor(raw: string | undefined | null, fallback: string): string {
  if (!raw || typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

function stablePick<T extends string>(seed: string, list: readonly T[]): T {
  const hash = crypto.createHash('sha256').update(seed, 'utf-8').digest();
  return list[hash[0] % list.length];
}

export function normalizeCharacterAppearance(
  design: Pick<CharacterDesign, 'id' | 'description' | 'appearance' | 'palette'>,
): NormalizedCharacterAppearance {
  const ap = design.appearance ?? {};
  const desc = (design.description ?? '').toLowerCase();

  const faceShape: CharacterFaceShape =
    ap.faceShape ??
    (desc.includes('round face')
      ? 'round'
      : desc.includes('square jaw')
        ? 'square'
        : desc.includes('heart face')
          ? 'heart'
          : desc.includes('long face')
            ? 'long'
            : stablePick(`${design.id}:face`, ['oval', 'round', 'heart', 'square'] as const));

  const hairStyle: CharacterHairStyle =
    ap.hairStyle ??
    (desc.includes('ponytail')
      ? 'ponytail'
      : desc.includes('bun')
        ? 'bun'
        : desc.includes('curly')
          ? 'curly'
          : desc.includes('long hair') || desc.includes('wavy')
            ? 'long_wavy'
            : desc.includes('bob')
              ? 'bob'
              : desc.includes('bald')
                ? 'bald'
                : desc.includes('spiky')
                  ? 'short_spiky'
                  : stablePick(`${design.id}:hair`, ['side_part', 'short_spiky', 'bob', 'curly', 'ponytail', 'long_wavy'] as const));

  const eyeShape: CharacterEyeShape =
    ap.eyeShape ??
    (desc.includes('wide eye')
      ? 'wide'
      : desc.includes('round eye')
        ? 'round'
        : desc.includes('sharp eye')
          ? 'sharp'
          : 'almond');

  const eyebrowShape: CharacterEyebrowShape =
    ap.eyebrowShape ??
    (desc.includes('thick brow') ? 'thick_angled' : desc.includes('straight brow') ? 'straight' : 'soft_arc');

  const clothingStyle: CharacterClothingStyle =
    ap.clothingStyle ??
    (desc.includes('kurta') || desc.includes('panjabi')
      ? 'kurta_pajama'
      : desc.includes('dress') || desc.includes('frock')
        ? 'dress'
        : desc.includes('uniform') || desc.includes('school')
          ? 'school_uniform'
          : desc.includes('hoodie')
            ? 'hoodie'
            : desc.includes('jacket') || desc.includes('coat')
              ? 'jacket_pants'
              : 'tshirt_jeans');

  const shoeStyle: CharacterShoeStyle =
    ap.shoeStyle ??
    (desc.includes('boot')
      ? 'boots'
      : desc.includes('sandal')
        ? 'sandals'
        : desc.includes('loafer')
          ? 'loafers'
          : 'sneakers');

  const inferredAccessories = new Set<CharacterAccessoryKind>(ap.accessories ?? []);
  if (!ap.accessories) {
    if (desc.includes('glasses') || desc.includes('spectacle')) inferredAccessories.add('glasses');
    if (desc.includes('hat') || desc.includes('cap')) inferredAccessories.add('hat');
    if (desc.includes('scarf')) inferredAccessories.add('scarf');
    if (desc.includes('backpack') || desc.includes('bag')) inferredAccessories.add('backpack');
    if (desc.includes('earring')) inferredAccessories.add('earrings');
    if (desc.includes('watch')) inferredAccessories.add('watch');
    if (desc.includes('headband')) inferredAccessories.add('headband');
  }

  const headToBodyRatio = Math.max(0.18, Math.min(0.34, Number(ap.headToBodyRatio ?? 0.25) || 0.25));
  const shoulderWidthRatio = Math.max(0.8, Math.min(1.25, Number(ap.shoulderWidthRatio ?? 1.0) || 1.0));

  return {
    faceShape,
    hairStyle,
    eyeShape,
    eyeColorHex: sanitizeHexColor(ap.eyeColorHex, '#2C1A11'),
    eyebrowShape,
    clothingStyle,
    shoeStyle,
    shoeColorHex: sanitizeHexColor(ap.shoeColorHex, '#2A2F3A'),
    accessories: Array.from(inferredAccessories).sort(),
    headToBodyRatio: Number(headToBodyRatio.toFixed(3)),
    shoulderWidthRatio: Number(shoulderWidthRatio.toFixed(3)),
  };
}

export function computeCharacterIdentityHash(design: CharacterDesign): string {
  const appearance = normalizeCharacterAppearance(design);
  const payload = {
    templateId: RIG_V2_TEMPLATE_ID,
    version: RIG_V2_TEMPLATE_VERSION,
    characterId: design.id,
    characterProfileId: design.characterProfileId ?? null,
    heightScale: Number((design.heightScale ?? 1).toFixed(3)),
    buildScale: Number((design.buildScale ?? 1).toFixed(3)),
    palette: {
      skinHex: sanitizeHexColor(design.palette.skinHex, '#F1C7A3'),
      hairHex: sanitizeHexColor(design.palette.hairHex, '#1F2937'),
      shirtHex: sanitizeHexColor(design.palette.shirtHex, '#3B82F6'),
      pantsHex: sanitizeHexColor(design.palette.pantsHex, '#334155'),
      accentHex: sanitizeHexColor(design.palette.accentHex, '#F59E0B'),
    },
    appearance,
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload), 'utf-8').digest('hex').slice(0, 16);
}

export function isUsableAssetPathOrUrl(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  try {
    const stat = fs.statSync(trimmed);
    if (stat.isFile() && stat.size > 0) return true;
  } catch {
    // Check safe bundle-relative assets/ URI if not an absolute path.
  }
  return !path.isAbsolute(trimmed) && !trimmed.includes('..') && trimmed.startsWith('assets/');
}

export interface ResolvedPartAsset {
  part: string;
  url: string | null;
  source: 'view_override' | 'part_override' | 'fallback_procedural';
  fallbackReason: string | null;
}

/**
 * Deterministic part asset resolver with strict missing-asset fallback.
 * Never crashes an episode when an optional artwork file is absent or unreadable.
 */
export function resolveCharacterPartAsset(
  pack: CharacterRigAssetPack | undefined,
  view: CharacterViewAngle,
  part: CharacterBodyPart,
): ResolvedPartAsset {
  // Strict production mode may consume only native transparent PNG part URLs.
  // Legacy per-view SVGs (including rasterized PNG copies) are never accepted
  // as substitutes. Until separate views exist, unsupported angles fail closed.
  if (process.env.REQUIRE_AI_RASTER_ARTWORK === 'true') {
    const strictCandidate = (view === 'three_quarter' ? pack?.partUrls?.[part] : undefined)
      ?? pack?.views?.[view]?.[part];
    if (strictCandidate && isUsableAssetPathOrUrl(strictCandidate) && /\.png(?:$|[?#])/i.test(strictCandidate)) {
      return {
        part,
        url: strictCandidate,
        source: view === 'three_quarter' && pack?.partUrls?.[part] === strictCandidate ? 'part_override' : 'view_override',
        fallbackReason: null,
      };
    }
    return {
      part,
      url: null,
      source: 'fallback_procedural',
      fallbackReason: `Missing native AI raster PNG part asset for ${view}/${part}; legacy SVG artwork is disabled`,
    };
  }

  // Non-strict compatibility mode preserves historical view-specific assets.
  if (view === 'three_quarter') {
    const directCandidate = pack?.partUrls?.[part];
    if (directCandidate) {
      if (isUsableAssetPathOrUrl(directCandidate)) {
        return { part, url: directCandidate, source: 'part_override', fallbackReason: null };
      }
      return {
        part,
        url: null,
        source: 'fallback_procedural',
        fallbackReason: `Missing or unreadable raster part asset for ${part}`,
      };
    }
  }

  const viewCandidate = pack?.views?.[view]?.[part];
  if (viewCandidate) {
    if (isUsableAssetPathOrUrl(viewCandidate)) {
      return { part, url: viewCandidate, source: 'view_override', fallbackReason: null };
    }
    return {
      part,
      url: null,
      source: 'fallback_procedural',
      fallbackReason: `Missing or unreadable view asset for ${view}/${part}`,
    };
  }

  return { part, url: null, source: 'fallback_procedural', fallbackReason: null };
}

export function resolveCharacterVisemeAsset(
  pack: CharacterRigAssetPack | undefined,
  viseme: MouthViseme,
): { viseme: MouthViseme; url: string | null; source: 'viseme_pack' | 'fallback_procedural' } {
  const candidate = pack?.visemes?.[viseme];
  if (candidate && isUsableAssetPathOrUrl(candidate)) {
    return { viseme, url: candidate, source: 'viseme_pack' };
  }
  return { viseme, url: null, source: 'fallback_procedural' };
}

export function getViewDrawOrder(view: CharacterViewAngle): readonly string[] {
  switch (view) {
    case 'front':
      return ['hair_back', 'left_arm', 'right_arm', 'left_leg', 'right_leg', 'pelvis', 'torso', 'clothing', 'neck', 'head', 'face', 'eyes', 'eyelids', 'eyebrows', 'nose', 'mouth', 'hair_front', 'accessories'];
    case 'profile':
      return ['hair_back', 'left_arm', 'left_leg', 'pelvis', 'torso', 'clothing', 'right_leg', 'neck', 'head', 'face', 'eyes', 'eyelids', 'eyebrows', 'nose', 'mouth', 'hair_front', 'accessories', 'right_arm'];
    case 'back':
      return ['right_arm', 'left_arm', 'left_leg', 'right_leg', 'pelvis', 'torso', 'clothing', 'neck', 'head', 'hair_front', 'hair_back', 'accessories'];
    case 'three_quarter':
    default:
      return ['hair_back', 'left_arm', 'left_leg', 'right_leg', 'pelvis', 'torso', 'clothing', 'neck', 'head', 'face', 'eyes', 'eyelids', 'eyebrows', 'nose', 'mouth', 'hair_front', 'accessories', 'right_arm'];
  }
}

export function deriveShadeHex(hex: string, factor: number): string {
  const safe = sanitizeHexColor(hex, '#808080').slice(1);
  const r = Math.max(0, Math.min(255, Math.round(parseInt(safe.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(safe.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(safe.slice(4, 6), 16) * factor)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
}

export function deriveHighlightHex(hex: string, factor = 1.2): string {
  const safe = sanitizeHexColor(hex, '#808080').slice(1);
  const lift = (v: number) => Math.max(0, Math.min(255, Math.round(v + (255 - v) * Math.min(0.65, Math.max(0, factor - 1)))));
  const r = lift(parseInt(safe.slice(0, 2), 16));
  const g = lift(parseInt(safe.slice(2, 4), 16));
  const b = lift(parseInt(safe.slice(4, 6), 16));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
}

export interface PartPivotAnchor {
  /** Normalized horizontal pivot in [0..1] viewBox space (0.5 = center). */
  px: number;
  /** Normalized vertical pivot in [0..1] viewBox space (0 = top, 1 = bottom). */
  py: number;
  /** Target rendered world height in Synfig units (view-box height = 4.5). */
  targetWorldHeight: number;
}

export function getPartPivotAnchor(part: CharacterBodyPart, view: CharacterViewAngle): PartPivotAnchor {
  const viewShift = view === 'profile' ? 0.02 : view === 'three_quarter' ? 0.01 : 0;
  switch (part) {
    case 'head':
    case 'face':
      return { px: 0.5 + viewShift, py: 0.52, targetWorldHeight: 0.72 };
    case 'hair_back':
    case 'hair_front':
      return { px: 0.5 + viewShift, py: 0.48, targetWorldHeight: 0.78 };
    case 'eyes':
    case 'eyelids':
    case 'eyebrows':
      return { px: 0.5 + viewShift, py: 0.5, targetWorldHeight: 0.48 };
    case 'nose':
      return { px: 0.5 + viewShift * 1.4, py: 0.52, targetWorldHeight: 0.24 };
    case 'mouth':
      return { px: 0.5 + viewShift, py: 0.5, targetWorldHeight: 0.22 };
    case 'neck':
      return { px: 0.5, py: 0.5, targetWorldHeight: 0.26 };
    case 'torso':
    case 'clothing':
      return { px: 0.5, py: 0.48, targetWorldHeight: 0.64 };
    case 'pelvis':
      return { px: 0.5, py: 0.42, targetWorldHeight: 0.38 };
    case 'left_upper_arm':
    case 'right_upper_arm':
      return { px: 0.5, py: 0.16, targetWorldHeight: 0.36 };
    case 'left_forearm':
    case 'right_forearm':
      return { px: 0.5, py: 0.14, targetWorldHeight: 0.34 };
    case 'left_hand':
    case 'right_hand':
      return { px: 0.5, py: 0.28, targetWorldHeight: 0.19 };
    case 'left_thigh':
    case 'right_thigh':
      return { px: 0.5, py: 0.16, targetWorldHeight: 0.42 };
    case 'left_shin':
    case 'right_shin':
      return { px: 0.5, py: 0.14, targetWorldHeight: 0.40 };
    case 'left_foot':
    case 'right_foot':
      return { px: 0.42, py: 0.58, targetWorldHeight: 0.18 };
    case 'accessories':
      return { px: 0.5 + viewShift, py: 0.5, targetWorldHeight: 0.72 };
    default:
      return { px: 0.5, py: 0.5, targetWorldHeight: 0.5 };
  }
}
