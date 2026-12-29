import crypto from 'node:crypto';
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
import {
  buildCharacterPartSvg,
  buildExpressionPackSvgs,
  buildVisemeSvg,
} from './svgArtworkPrimitives.ts';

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
  getPartPivotAnchor,
  deriveShadeHex,
  deriveHighlightHex,
  sanitizeHexColor,
  isUsableAssetPathOrUrl,
  RIG_V2_TEMPLATE_ID,
  RIG_V2_TEMPLATE_VERSION,
} from './characterRigSchema.ts';

export function materializeCharacterAssetPack(input: {
  design: CharacterDesign;
  cacheRootDir: string;
  activeView?: string;
}): { manifest: CharacterPackManifest; rigAssetPack: CharacterPackManifest; packHash: string } {
  const { design, cacheRootDir } = input;
  const appearance = normalizeCharacterAppearance(design);
  const hash = computeCharacterIdentityHash(design);
  const root = path.join(cacheRootDir, 'characters', design.id, hash);
  const views = {} as CharacterPackManifest['views'];
  const assetHashes: Record<string, string> = {};
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    assetHashes[path.relative(root, file)] = crypto
      .createHash('sha256')
      .update(content, 'utf8')
      .digest('hex')
      .slice(0, 16);
    return file;
  };

  for (const view of ALL_CHARACTER_VIEWS) {
    const parts = {} as Record<string, string>;
    for (const part of CHARACTER_BODY_PARTS) {
      parts[part] = write(
        path.join(root, 'views', view, `${part}.svg`),
        buildCharacterPartSvg(part, view, design, appearance),
      );
    }
    views[view] = parts as typeof views[typeof view];
  }

  const visemes = {} as CharacterPackManifest['visemes'];
  for (const viseme of ALL_MOUTH_VISEMES) {
    visemes[viseme] = write(
      path.join(root, 'visemes', `${viseme}.svg`),
      buildVisemeSvg(viseme, design),
    );
  }

  const expressions = {} as CharacterPackManifest['expressions'];
  for (const expression of ALL_CHARACTER_EXPRESSIONS) {
    const expressionRoot = path.join(root, 'expressions', expression);
    const exprSvgs = buildExpressionPackSvgs(expression, design, appearance);
    expressions[expression] = {
      eyebrows: write(path.join(expressionRoot, 'eyebrows.svg'), exprSvgs.eyebrows),
      eyelids: write(path.join(expressionRoot, 'eyelids.svg'), exprSvgs.eyelids),
      mouth: write(path.join(expressionRoot, 'mouth.svg'), exprSvgs.mouth),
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
