import path from 'node:path';
import type {
  CharacterAccessoryKind,
  CharacterClothingStyle,
  CharacterDesign,
  CharacterHairStyle,
  CharacterViewAngle,
  EpisodeManifest,
  RigCompilerVersion,
  VoiceId,
} from './types.ts';
import { materializeCharacterAssetPack } from './rigs/rig-v2/index.ts';

const VALID_VOICE_IDS = new Set<VoiceId>(['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr']);
const VALID_CLOTHING_STYLES = new Set<CharacterClothingStyle>([
  'tshirt_jeans',
  'kurta_pajama',
  'jacket_pants',
  'dress',
  'school_uniform',
  'hoodie',
]);
const VALID_HAIR_STYLES = new Set<CharacterHairStyle>([
  'short_spiky',
  'bob',
  'long_wavy',
  'ponytail',
  'curly',
  'bun',
  'side_part',
  'bald',
]);

function colorFromText(value: string, fallback: string): string {
  const s = (value ?? '').toLowerCase();
  if (/crimson|red/.test(s)) return '#BE123C';
  if (/navy|blue/.test(s)) return '#1E3A8A';
  if (/brown|tan/.test(s)) return '#A66F48';
  if (/yellow|gold/.test(s)) return '#EAB308';
  if (/black/.test(s)) return '#211A18';
  if (/white/.test(s)) return '#F8FAFC';
  return fallback;
}

function normalizeVoiceId(raw: unknown): VoiceId {
  if (typeof raw === 'string' && VALID_VOICE_IDS.has(raw as VoiceId)) {
    return raw as VoiceId;
  }
  return 'Kore';
}

function normalizeClothingStyle(raw: string): CharacterClothingStyle {
  const s = raw.toLowerCase();
  if (VALID_CLOTHING_STYLES.has(s as CharacterClothingStyle)) return s as CharacterClothingStyle;
  if (/kurta|pajama|panjabi/.test(s)) return 'kurta_pajama';
  if (/uniform|school/.test(s)) return 'school_uniform';
  if (/dress|frock/.test(s)) return 'dress';
  if (/hoodie/.test(s)) return 'hoodie';
  if (/jacket|coat/.test(s)) return 'jacket_pants';
  return 'tshirt_jeans';
}

function normalizeHairStyle(raw: string): CharacterHairStyle {
  const s = raw.toLowerCase();
  if (VALID_HAIR_STYLES.has(s as CharacterHairStyle)) return s as CharacterHairStyle;
  if (/ponytail/.test(s)) return 'ponytail';
  if (/bun/.test(s)) return 'bun';
  if (/curl/.test(s)) return 'curly';
  if (/wavy|long/.test(s)) return 'long_wavy';
  if (/bob/.test(s)) return 'bob';
  if (/bald/.test(s)) return 'bald';
  if (/spiky/.test(s)) return 'short_spiky';
  return 'side_part';
}

export function mapLibraryProfileToCartoonDesign(
  profile: any,
  options: { rigVersion?: RigCompilerVersion } = {},
): CharacterDesign {
  const traits = profile.immutableTraits ?? {};
  const clothing = String(traits.fixedClothing ?? '');
  const hair = String(traits.hairstyle ?? '');
  const accessoriesRaw = traits.accessories ?? [];
  const accessoryText = (Array.isArray(accessoriesRaw)
    ? accessoriesRaw.join(' ')
    : String(accessoriesRaw)).toLowerCase();

  const accessories = [
    ...(/glasses|spectacles/.test(accessoryText) ? ['glasses'] : []),
    ...(/scarf/.test(accessoryText) ? ['scarf'] : []),
    ...(Array.isArray(accessoriesRaw)
      ? accessoriesRaw
          .map((a: string) => String(a).trim().toLowerCase().replace(/\s+/g, '_'))
          .filter((a: string) => a && !['glasses', 'scarf'].includes(a))
      : []),
  ].sort() as CharacterAccessoryKind[];

  return {
    id: profile.id,
    characterProfileId: profile.id,
    name: profile.name,
    role: traits.visualFeatures ?? 'Character',
    description: [traits.canonicalAppearance, traits.facialStructure, traits.ageAppearance].filter(Boolean).join(', '),
    personality: traits.visualFeatures ?? '',
    voiceId: normalizeVoiceId(profile.voiceId),
    voiceStyle: 'natural',
    heightScale: 1,
    buildScale: 1,
    rigVersion: options.rigVersion ?? 'synfig-rig-v1',
    palette: {
      skinHex: colorFromText(traits.canonicalAppearance ?? '', '#A66F48'),
      hairHex: colorFromText(hair, '#211A18'),
      shirtHex: colorFromText(clothing, '#BE123C'),
      pantsHex: colorFromText(clothing, '#1E3A8A'),
      accentHex: '#EAB308',
    },
    appearance: {
      clothingStyle: normalizeClothingStyle(clothing),
      accessories,
      hairStyle: normalizeHairStyle(hair),
    },
  };
}

export async function bindEpisodeCharactersToLibrary(input: {
  manifest: EpisodeManifest;
  ownerUserId: string;
  productionRunId?: string;
  characterStore: any;
  cacheRootDir: string;
  materializeRigPacks?: boolean;
  activeView?: CharacterViewAngle;
  rigVersion?: RigCompilerVersion;
}) {
  const profiles = await input.characterStore.listProfiles(input.ownerUserId);
  const matchedProfiles: any[] = [];
  let materializedPackCount = 0;

  for (const character of input.manifest.characters) {
    const profile = profiles.find((p: any) =>
      p.id === character.characterProfileId ||
      p.name.toLowerCase() === character.name.toLowerCase(),
    );

    const optInV2 =
      input.rigVersion === 'synfig-rig-v2' ||
      input.manifest.rigCompilerVersion === 'synfig-rig-v2' ||
      character.rigVersion === 'synfig-rig-v2' ||
      Boolean(input.materializeRigPacks);
    const resolvedRigVersion: RigCompilerVersion =
      input.rigVersion ?? (optInV2 ? 'synfig-rig-v2' : 'synfig-rig-v1');

    if (profile && profile.styleMode === '2d_cartoon') {
      const mapped = mapLibraryProfileToCartoonDesign(profile, { rigVersion: resolvedRigVersion });
      const episodeCharacterId = character.id;
      const existingVoiceId = character.voiceId;
      Object.assign(character, mapped, {
        id: episodeCharacterId,
        characterProfileId: profile.id,
        voiceId: existingVoiceId && VALID_VOICE_IDS.has(existingVoiceId) ? existingVoiceId : mapped.voiceId,
        rigVersion: resolvedRigVersion,
      });

      matchedProfiles.push({
        profileId: profile.id,
        characterId: character.id,
        referenceLinked: Boolean(profile.primaryReferenceId || profile.references?.length),
      });
    }

    // Materialize a rig-v2 pack only when explicitly requested.
    if (input.materializeRigPacks) {
      const pack = materializeCharacterAssetPack({
        design: character,
        cacheRootDir: path.join(input.cacheRootDir, input.productionRunId ?? 'library'),
        activeView: input.activeView ?? character.preferredView ?? 'front',
      });
      character.rigAssetPack = {
        ...pack.rigAssetPack,
        hash: pack.packHash,
      } as any;
      character.rigVersion = resolvedRigVersion;
      materializedPackCount++;
    }
  }

  return {
    manifest: input.manifest,
    matchedProfiles,
    matchedCount: matchedProfiles.length,
    materializedPackCount,
  };
}
