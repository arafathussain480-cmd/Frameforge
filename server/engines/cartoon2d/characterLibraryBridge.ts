import path from 'node:path';
import type { EpisodeManifest, CharacterDesign } from './types.ts';
import { materializeCharacterAssetPack } from './rigs/rig-v2/index.ts';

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

export function mapLibraryProfileToCartoonDesign(profile: any): CharacterDesign {
  const traits = profile.immutableTraits ?? {};
  const clothing = traits.fixedClothing ?? '';
  const hair = String(traits.hairstyle ?? '').toLowerCase();
  const accessoriesRaw = traits.accessories ?? [];
  const accessoryText = (Array.isArray(accessoriesRaw)
    ? accessoriesRaw.join(' ')
    : String(accessoriesRaw)).toLowerCase();

  const accessories = [
    ...( /glasses|spectacles/.test(accessoryText) ? ['glasses'] : []),
    ...( /scarf/.test(accessoryText) ? ['scarf'] : []),
    ...(Array.isArray(accessoriesRaw)
      ? accessoriesRaw.map((a: string) => String(a).trim().toLowerCase()
          .replace(/\\s+/g, '_'))
          .filter((a: string) => a && !['glasses', 'scarf'].includes(a))
      : []),
  ].sort();
  return {
    id: profile.id,
    characterProfileId: profile.id,
    name: profile.name,
    role: traits.visualFeatures ?? 'Character',
    description: [traits.canonicalAppearance, traits.facialStructure, traits.ageAppearance].filter(Boolean).join(', '),
    personality: traits.visualFeatures ?? '',
    voiceId: 'mithi_female' as any,
    voiceStyle: 'natural',
    heightScale: 1,
    buildScale: 1,
    rigVersion: 'synfig-rig-v2',
    palette: {
      skinHex: colorFromText(traits.canonicalAppearance ?? '', '#A66F48'),
      hairHex: colorFromText(traits.hairstyle ?? '', '#211A18'),
      shirtHex: colorFromText(clothing, '#BE123C'),
      pantsHex: colorFromText(clothing, '#1E3A8A'),
      accentHex: '#EAB308',
    },
    appearance: {
      clothingStyle: /kurta|pajama/i.test(clothing) ? 'kurta_pajama' : 'custom',
      accessories: accessories.map((a: string) => String(a).toLowerCase()).sort(),
      hairStyle: /ponytail/i.test(hair) ? 'ponytail' : hair,
      hairstyle: /ponytail/i.test(hair) ? 'ponytail' : hair,
    } as any,
  } as CharacterDesign;
}

export async function bindEpisodeCharactersToLibrary(input: {
  manifest: EpisodeManifest;
  ownerUserId: string;
  productionRunId?: string;
  characterStore: any;
  cacheRootDir: string;
  materializeRigPacks?: boolean;
}) {
  const profiles = await input.characterStore.listProfiles(input.ownerUserId);
  const matchedProfiles: any[] = [];
  let materializedPackCount = 0;

  for (const character of input.manifest.characters) {
    const profile = profiles.find((p: any) =>
      p.id === character.characterProfileId ||
      p.name.toLowerCase() === character.name.toLowerCase(),
    );

    if (profile && profile.styleMode === '2d_cartoon') {
      const mapped = mapLibraryProfileToCartoonDesign(profile);
      const episodeCharacterId = character.id;
      Object.assign(character, mapped, {
        id: episodeCharacterId,
        characterProfileId: profile.id,
      });

      matchedProfiles.push({
        profileId: profile.id,
        characterId: character.id,
        referenceLinked: Boolean(profile.primaryReferenceId || profile.references?.length),
      });
    }

    // Every episode character needs a rig pack, even without a library match.
    if (input.materializeRigPacks) {
      const pack = materializeCharacterAssetPack({
        design: character,
        cacheRootDir: path.join(input.cacheRootDir, input.productionRunId ?? 'library'),
        activeView: 'front',
      });
      character.rigAssetPack = {
        ...pack.rigAssetPack,
        hash: pack.packHash,
      } as any;
      character.rigVersion = 'synfig-rig-v2';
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
