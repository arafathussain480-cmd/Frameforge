import fs from 'node:fs';
import path from 'node:path';
import {
  CHARACTER_BODY_PARTS,
  ALL_CHARACTER_VIEWS,
  ALL_MOUTH_VISEMES,
  ALL_CHARACTER_EXPRESSIONS,
  normalizeCharacterAppearance,
  computeCharacterIdentityHash,
  RIG_V2_TEMPLATE_ID,
  RIG_V2_TEMPLATE_VERSION,
} from './characterRigSchema.ts';
import type { CharacterPackManifest } from './characterRigSchema.ts';
import type { CharacterDesign } from '../../types.ts';

export {
  CHARACTER_BODY_PARTS,
  ALL_CHARACTER_VIEWS,
  ALL_CHARACTER_EXPRESSIONS,
  ALL_MOUTH_VISEMES,
  normalizeCharacterAppearance,
  computeCharacterIdentityHash,
  resolveCharacterPartAsset,
  resolveCharacterVisemeAsset,
  getViewDrawOrder,
  deriveShadeHex,
  sanitizeHexColor,
  isUsableAssetPathOrUrl,
  RIG_V2_TEMPLATE_ID,
  RIG_V2_TEMPLATE_VERSION,
} from './characterRigSchema.ts';



function svg(part: string, view: string, design: CharacterDesign): string {
  const skin = design.palette?.skinHex ?? '#A66F48';
  const hair = design.palette?.hairHex ?? '#211A18';
  const shirt = design.palette?.shirtHex ?? '#2563EB';
  const pants = design.palette?.pantsHex ?? '#334155';
  const color = /hair/i.test(part) ? hair :
    /shirt|torso|clothing|arm/i.test(part) ? shirt :
    /pants|leg|foot|pelvis/i.test(part) ? pants : skin;
  const face = /head|face|eye|brow|nose|mouth|eyelid/i.test(part);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><g id="${part}" data-view="${view}"><path d="${face ? 'M150 90 Q256 20 362 90 L345 330 Q256 430 167 330 Z' : 'M120 90 Q256 20 392 90 L370 420 L142 420 Z'}" fill="${color}" stroke="#292524" stroke-width="5" stroke-linejoin="round"/></g></svg>`;
}

export function materializeCharacterAssetPack(input: {
  design: CharacterDesign;
  cacheRootDir: string;
  activeView?: string;
}): { manifest: CharacterPackManifest; rigAssetPack: CharacterPackManifest; packHash: string } {
  const { design, cacheRootDir } = input;
  const appearance = normalizeCharacterAppearance(design);
  const hair = design.palette?.hairHex ?? '#211A18';
  const hash = computeCharacterIdentityHash(design);
  const root = path.join(cacheRootDir, 'characters', design.id, hash);
  const views = {} as CharacterPackManifest['views'];
  const assetHashes: Record<string, string> = {};
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    assetHashes[path.relative(root, file)] = hash;
    return file;
  };

  for (const view of ALL_CHARACTER_VIEWS) {
    const parts = {} as Record<string, string>;
    for (const part of CHARACTER_BODY_PARTS) {
      parts[part] = write(
        path.join(root, 'views', view, `${part}.svg`),
        svg(part, view, design),
      );
    }
    views[view] = parts as typeof views[typeof view];
  }

  const visemes = {} as CharacterPackManifest['visemes'];
  for (const viseme of ALL_MOUTH_VISEMES) {
    visemes[viseme] = write(
      path.join(root, 'visemes', `${viseme}.svg`),
      `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><ellipse cx="64" cy="64" rx="34" ry="22" fill="#5B2020"/><path d="M35 58 Q64 35 93 58" fill="none" stroke="#292524" stroke-width="5"/><path d="M43 76 Q64 90 85 76" fill="none" stroke="#FCA5A5" stroke-width="5"/></svg>`,
    );
  }

  const expressions = {} as CharacterPackManifest['expressions'];
  for (const expression of ALL_CHARACTER_EXPRESSIONS) {
    const expressionRoot = path.join(root, 'expressions', expression);
    const browCurve = expression === 'angry'
      ? 'M20 42 L55 54 M73 54 L108 42'
      : expression === 'sad' || expression === 'afraid'
        ? 'M20 54 L55 42 M73 42 L108 54'
        : 'M20 48 Q38 34 55 48 M73 48 Q90 34 108 48';
    const mouthPath = expression === 'happy' || expression === 'excited'
      ? 'M35 70 Q64 112 93 70'
      : expression === 'sad' || expression === 'afraid'
        ? 'M35 95 Q64 62 93 95'
        : expression === 'surprised'
          ? 'M64 65 C45 65 43 104 64 104 C85 104 83 65 64 65 Z'
          : 'M39 82 Q64 86 89 82';
    const eyePath = expression === 'surprised' || expression === 'afraid'
      ? '<ellipse cx="38" cy="58" rx="10" ry="13" fill="#292524"/><ellipse cx="90" cy="58" rx="10" ry="13" fill="#292524"/>'
      : '<path d="M27 61 Q38 52 49 61 M79 61 Q90 52 101 61" fill="none" stroke="#292524" stroke-width="5" stroke-linecap="round"/>';

    expressions[expression] = {
      eyebrows: write(
        path.join(expressionRoot, 'eyebrows.svg'),
        `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><path d="${browCurve}" fill="none" stroke="${hair}" stroke-width="7" stroke-linecap="round"/></svg>`,
      ),
      eyelids: write(
        path.join(expressionRoot, 'eyelids.svg'),
        `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">${eyePath}</svg>`,
      ),
      mouth: write(
        path.join(expressionRoot, 'mouth.svg'),
        `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><path d="${mouthPath}" fill="${expression === 'surprised' ? '#5B2020' : 'none'}" stroke="#5B2020" stroke-width="6" stroke-linecap="round"/></svg>`,
      ),
    };
  }

  const manifest: CharacterPackManifest = {
    schemaVersion: 1,
    templateId: RIG_V2_TEMPLATE_ID,
    version: RIG_V2_TEMPLATE_VERSION,
    characterId: design.id,
    characterProfileId: design.characterProfileId ?? null,
    packId: `${design.id}-${hash}`,
    packHash: hash,
    appearance,
    palette: design.palette,
    views,
    expressions,
    visemes,
    assetHashes,
    generatedAt: new Date().toISOString(),
  } as CharacterPackManifest;

  return { manifest, rigAssetPack: manifest, packHash: manifest.packHash };
}
