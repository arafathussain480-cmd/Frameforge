import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ALL_CHARACTER_EXPRESSIONS,
  ALL_CHARACTER_VIEWS,
  ALL_MOUTH_VISEMES,
  CHARACTER_BODY_PARTS,
  computeCharacterIdentityHash,
  type CharacterBodyPart,
} from '../rigs/rig-v2/characterRigSchema.ts';
import type {
  CharacterDesign,
  CharacterExpression,
  CharacterViewAngle,
  MouthViseme,
} from '../types.ts';
import { hasTransparentPngPixels } from './pngTransparency.ts';

export const MANUAL_CHARACTER_PACK_SCHEMA_VERSION = 1 as const;
export const FACIAL_EXPRESSION_LAYERS = ['eyebrows', 'eyelids', 'mouth'] as const;
export type FacialExpressionLayer = (typeof FACIAL_EXPRESSION_LAYERS)[number];

export type ManualArtworkOriginType =
  | 'manual_artist_png'
  | 'consumer_web_ai_export'
  | 'offline_cpu_cutout';

export interface ManualCharacterPackManifest {
  schemaVersion: 1;
  characterId: string;
  characterName: string;
  characterIdentityKey: string;
  originType: ManualArtworkOriginType;
  originTool: string;
  licenseNote: string;
  licenseConfirmed: boolean;
  /** Must be 0 for strict $0 workflow compliance. */
  costUsd: 0;
  notes?: string;
  files: {
    fullBodyReference: string;
    parts: Partial<Record<CharacterBodyPart, string>>;
    views: Partial<Record<CharacterViewAngle, Partial<Record<CharacterBodyPart, string>>>>;
    expressions: Partial<
      Record<CharacterExpression, Partial<Record<FacialExpressionLayer, string>>>
    >;
    visemes: Partial<Record<MouthViseme, string>>;
  };
}

export interface ValidatedPngAssetEntry {
  slot: string;
  relativePath: string;
  absolutePath: string;
  width: number;
  height: number;
  sizeBytes: number;
  sha256: string;
  hasTransparentPixels: boolean;
}

export interface ManualCharacterPackValidationResult {
  ok: boolean;
  characterIdentityKey: string;
  manifest: ManualCharacterPackManifest | null;
  errors: string[];
  warnings: string[];
  missingParts: CharacterBodyPart[];
  missingViewParts: Record<string, CharacterBodyPart[]>;
  missingExpressions: string[];
  missingVisemes: MouthViseme[];
  validatedAssets: ValidatedPngAssetEntry[];
}

export interface CharacterPackProvenanceRecord {
  schemaVersion: 1;
  source: 'user_supplied_manual_artwork';
  originType: ManualArtworkOriginType;
  originTool: string;
  licenseNote: string;
  licenseConfirmed: true;
  costUsd: 0;
  characterId: string;
  characterIdentityKey: string;
  importedAt: string;
  assetChecksumsSha256: Record<string, string>;
  note: string;
}

function readPngHeader(data: Buffer): {
  ok: boolean;
  width?: number;
  height?: number;
  error?: string;
} {
  if (!Buffer.isBuffer(data) || data.length < 33) {
    return { ok: false, error: 'File is too small to be a valid PNG' };
  }
  const headText = data.subarray(0, Math.min(data.length, 512)).toString('utf8').trim();
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return { ok: false, error: 'SVG markup disguised as PNG is forbidden in production packs' };
  }
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!data.subarray(0, 8).equals(pngSig) || data.subarray(12, 16).toString('ascii') !== 'IHDR') {
    return { ok: false, error: 'Invalid PNG magic signature or missing IHDR chunk' };
  }
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (width < 16 || height < 16 || width > 4096 || height > 4096) {
    return { ok: false, error: `PNG dimensions ${width}x${height} outside allowed 16..4096 range` };
  }
  return { ok: true, width, height };
}

function safeResolveWithinPack(packDir: string, relativePath: string): string | null {
  if (!relativePath || path.isAbsolute(relativePath)) return null;
  const resolvedBase = path.resolve(packDir);
  const resolved = path.resolve(resolvedBase, relativePath);
  if (!resolved.startsWith(`${resolvedBase}${path.sep}`)) return null;
  return resolved;
}

/**
 * Generates the exact deterministic asset specification template for manually
 * supplying a verified, transparent-PNG character pack compatible with Synfig Rig V2
 * and CartoonAssetPipeline's strict raster cache layout.
 */
export function buildManualArtworkSpecTemplate(
  character: CharacterDesign,
  options: {
    requiredViews?: readonly CharacterViewAngle[];
    requiredExpressions?: readonly CharacterExpression[];
    originType?: ManualArtworkOriginType;
    originTool?: string;
  } = {},
): ManualCharacterPackManifest {
  const hash = computeCharacterIdentityHash(character);
  const views = options.requiredViews ?? ALL_CHARACTER_VIEWS;
  const expressions = options.requiredExpressions ?? ALL_CHARACTER_EXPRESSIONS;

  const partsMap: Partial<Record<CharacterBodyPart, string>> = {};
  for (const part of CHARACTER_BODY_PARTS) {
    partsMap[part] = `parts/${part}.png`;
  }

  const viewsMap: ManualCharacterPackManifest['files']['views'] = {};
  for (const view of views) {
    const viewParts: Partial<Record<CharacterBodyPart, string>> = {};
    for (const part of CHARACTER_BODY_PARTS) {
      viewParts[part] = `views/${view}/${part}.png`;
    }
    viewsMap[view] = viewParts;
  }

  const expressionsMap: ManualCharacterPackManifest['files']['expressions'] = {};
  for (const expr of expressions) {
    expressionsMap[expr] = {
      eyebrows: `face/expression-${expr}-eyebrows.png`,
      eyelids: `face/expression-${expr}-eyelids.png`,
      mouth: `face/expression-${expr}-mouth.png`,
    };
  }

  const visemesMap: Partial<Record<MouthViseme, string>> = {};
  for (const viseme of ALL_MOUTH_VISEMES) {
    visemesMap[viseme] = `face/viseme-${viseme}.png`;
  }

  return {
    schemaVersion: MANUAL_CHARACTER_PACK_SCHEMA_VERSION,
    characterId: character.id,
    characterName: character.name,
    characterIdentityKey: hash,
    originType: options.originType ?? 'manual_artist_png',
    originTool: options.originTool ?? 'specify-artist-or-consumer-web-tool',
    licenseNote: 'Confirm commercial rights & source license before importing.',
    licenseConfirmed: false,
    costUsd: 0,
    notes:
      'Every PNG must have real transparent alpha pixels (no white/solid background, no SVG disguised as PNG). Recommended: full-body 1024x1024+, parts/expressions/visemes 512x512.',
    files: {
      fullBodyReference: 'full-body-reference.png',
      parts: partsMap,
      views: viewsMap,
      expressions: expressionsMap,
      visemes: visemesMap,
    },
  };
}

export function validateManualCharacterPack(
  packDir: string,
  character: CharacterDesign,
  options: {
    manifestFileName?: string;
    requiredViews?: readonly CharacterViewAngle[];
    requiredExpressions?: readonly CharacterExpression[];
  } = {},
): ManualCharacterPackValidationResult {
  const expectedIdentityKey = computeCharacterIdentityHash(character);
  const errors: string[] = [];
  const warnings: string[] = [];
  const validatedAssets: ValidatedPngAssetEntry[] = [];
  const missingParts: CharacterBodyPart[] = [];
  const missingViewParts: Record<string, CharacterBodyPart[]> = {};
  const missingExpressions: string[] = [];
  const missingVisemes: MouthViseme[] = [];

  const manifestPath = path.join(packDir, options.manifestFileName ?? 'character-pack.json');
  if (!fs.existsSync(manifestPath)) {
    return {
      ok: false,
      characterIdentityKey: expectedIdentityKey,
      manifest: null,
      errors: [`Missing manifest file: ${manifestPath}`],
      warnings,
      missingParts: [...CHARACTER_BODY_PARTS],
      missingViewParts,
      missingExpressions: [],
      missingVisemes: [...ALL_MOUTH_VISEMES],
      validatedAssets,
    };
  }

  let manifest: ManualCharacterPackManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ManualCharacterPackManifest;
  } catch (err) {
    return {
      ok: false,
      characterIdentityKey: expectedIdentityKey,
      manifest: null,
      errors: [`Invalid JSON in ${manifestPath}: ${err instanceof Error ? err.message : String(err)}`],
      warnings,
      missingParts: [...CHARACTER_BODY_PARTS],
      missingViewParts,
      missingExpressions: [],
      missingVisemes: [...ALL_MOUTH_VISEMES],
      validatedAssets,
    };
  }

  if (manifest.schemaVersion !== 1) {
    errors.push(`Unsupported schemaVersion: ${String(manifest.schemaVersion)} (expected 1).`);
  }
  if (manifest.characterId !== character.id) {
    errors.push(`characterId mismatch: manifest has "${manifest.characterId}", expected "${character.id}".`);
  }
  if (manifest.characterIdentityKey !== expectedIdentityKey) {
    errors.push(
      `characterIdentityKey mismatch: manifest has "${manifest.characterIdentityKey}", expected "${expectedIdentityKey}". Re-export or confirm character appearance/palette matches.`,
    );
  }
  if (manifest.licenseConfirmed !== true) {
    errors.push('licenseConfirmed must be true before importing artwork into production.');
  }
  if (manifest.costUsd !== 0) {
    errors.push(`costUsd must be 0 under the strict $0 policy (got ${String(manifest.costUsd)}).`);
  }

  const validateSlot = (slot: string, relPath: string | undefined): ValidatedPngAssetEntry | null => {
    if (!relPath) return null;
    const absPath = safeResolveWithinPack(packDir, relPath);
    if (!absPath) {
      errors.push(`Invalid path traversal or absolute path for ${slot}: ${relPath}`);
      return null;
    }
    if (!fs.existsSync(absPath)) {
      return null;
    }
    const bytes = fs.readFileSync(absPath);
    if (bytes.length > 10 * 1024 * 1024) {
      errors.push(`File exceeds 10 MiB limit for ${slot}: ${relPath}`);
      return null;
    }
    const png = readPngHeader(bytes);
    if (!png.ok || !png.width || !png.height) {
      errors.push(`Invalid PNG for ${slot} (${relPath}): ${png.error}`);
      return null;
    }
    const transparent = hasTransparentPngPixels(bytes);
    if (!transparent) {
      errors.push(`Opaque background rejected for ${slot} (${relPath}): transparent alpha pixels are required.`);
      return null;
    }
    const entry: ValidatedPngAssetEntry = {
      slot,
      relativePath: relPath,
      absolutePath: absPath,
      width: png.width,
      height: png.height,
      sizeBytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      hasTransparentPixels: transparent,
    };
    validatedAssets.push(entry);
    return entry;
  };

  if (!validateSlot('fullBodyReference', manifest.files?.fullBodyReference)) {
    errors.push('Missing or invalid transparent PNG for fullBodyReference.');
  }

  for (const part of CHARACTER_BODY_PARTS) {
    const entry = validateSlot(`parts.${part}`, manifest.files?.parts?.[part]);
    if (!entry) missingParts.push(part);
  }

  const requiredViews = options.requiredViews ?? [];
  for (const view of requiredViews) {
    if (view === 'three_quarter') continue;
    const missingForView: CharacterBodyPart[] = [];
    for (const part of CHARACTER_BODY_PARTS) {
      const entry = validateSlot(`views.${view}.${part}`, manifest.files?.views?.[view]?.[part]);
      if (!entry) missingForView.push(part);
    }
    if (missingForView.length) missingViewParts[view] = missingForView;
  }

  const requiredExpressions = options.requiredExpressions ?? ALL_CHARACTER_EXPRESSIONS;
  for (const expr of requiredExpressions) {
    for (const layer of FACIAL_EXPRESSION_LAYERS) {
      const entry = validateSlot(
        `expressions.${expr}.${layer}`,
        manifest.files?.expressions?.[expr]?.[layer],
      );
      if (!entry) missingExpressions.push(`${expr}/${layer}`);
    }
  }

  for (const viseme of ALL_MOUTH_VISEMES) {
    const entry = validateSlot(`visemes.${viseme}`, manifest.files?.visemes?.[viseme]);
    if (!entry) missingVisemes.push(viseme);
  }

  if (manifest.originType === 'offline_cpu_cutout') {
    warnings.push(
      'Assets marked offline_cpu_cutout: CPU background removal strips backgrounds only and does NOT guarantee identity consistency across views, expressions, or visemes.',
    );
  }

  const ok =
    errors.length === 0 &&
    missingParts.length === 0 &&
    Object.keys(missingViewParts).length === 0 &&
    missingExpressions.length === 0 &&
    missingVisemes.length === 0;

  return {
    ok,
    characterIdentityKey: expectedIdentityKey,
    manifest,
    errors,
    warnings,
    missingParts,
    missingViewParts,
    missingExpressions,
    missingVisemes,
    validatedAssets,
  };
}

/**
 * Atomically copies verified user-supplied transparent PNGs into the exact cache
 * structure consumed by CartoonAssetPipeline and Synfig Rig V2. Never fabricates
 * missing assets and fails closed unless allowPartial is explicitly true.
 */
export function importManualCharacterPackToCache(input: {
  packDir: string;
  cacheRootDir: string;
  character: CharacterDesign;
  requiredViews?: readonly CharacterViewAngle[];
  requiredExpressions?: readonly CharacterExpression[];
  allowPartial?: boolean;
}): {
  validation: ManualCharacterPackValidationResult;
  characterDir: string;
  importedCount: number;
  provenancePath: string | null;
} {
  const validation = validateManualCharacterPack(input.packDir, input.character, {
    requiredViews: input.requiredViews,
    requiredExpressions: input.requiredExpressions,
  });
  const characterDir = path.join(
    input.cacheRootDir,
    'characters',
    input.character.id,
    validation.characterIdentityKey,
  );

  if (!validation.manifest || (!validation.ok && !input.allowPartial)) {
    throw new Error(
      `Manual character pack rejected for ${input.character.id}: ` +
        `errors=[${validation.errors.join('; ') || 'none'}], ` +
        `missingParts=${validation.missingParts.length}, ` +
        `missingExpressions=${validation.missingExpressions.length}, ` +
        `missingVisemes=${validation.missingVisemes.length}`,
    );
  }

  const copyAtomic = (src: string, dest: string) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.${process.pid}.manual.tmp`;
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dest);
  };

  const checksums: Record<string, string> = {};
  let importedCount = 0;

  for (const entry of validation.validatedAssets) {
    let destRel: string | null = null;
    if (entry.slot === 'fullBodyReference') {
      destRel = 'full-body-reference.png';
    } else if (entry.slot.startsWith('parts.')) {
      destRel = `parts/${entry.slot.slice('parts.'.length)}.png`;
    } else if (entry.slot.startsWith('views.')) {
      const [, view, part] = entry.slot.split('.');
      destRel = `views/${view}/${part}.png`;
    } else if (entry.slot.startsWith('expressions.')) {
      const [, expr, layer] = entry.slot.split('.');
      destRel = `face/expression-${expr}-${layer}.png`;
    } else if (entry.slot.startsWith('visemes.')) {
      destRel = `face/viseme-${entry.slot.slice('visemes.'.length)}.png`;
    }
    if (!destRel) continue;
    copyAtomic(entry.absolutePath, path.join(characterDir, destRel));
    checksums[destRel] = entry.sha256;
    importedCount += 1;
  }

  const provenance: CharacterPackProvenanceRecord = {
    schemaVersion: 1,
    source: 'user_supplied_manual_artwork',
    originType: validation.manifest.originType,
    originTool: validation.manifest.originTool,
    licenseNote: validation.manifest.licenseNote,
    licenseConfirmed: true,
    costUsd: 0,
    characterId: input.character.id,
    characterIdentityKey: validation.characterIdentityKey,
    importedAt: new Date().toISOString(),
    assetChecksumsSha256: checksums,
    note: 'User-supplied verified transparent PNG artwork imported under strict $0 no-GPU policy.',
  };
  const provenancePath = path.join(characterDir, 'pack-provenance.json');
  fs.mkdirSync(characterDir, { recursive: true });
  const tmpProv = `${provenancePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpProv, JSON.stringify(provenance, null, 2), 'utf8');
  fs.renameSync(tmpProv, provenancePath);

  return { validation, characterDir, importedCount, provenancePath };
}

/**
 * Verifies whether a character cache directory contains a provenance-backed,
 * user-supplied transparent PNG full-body reference (so local offline packs
 * do not falsely fail demanding a public HTTPS conditioning URL).
 */
export function hasVerifiedLocalManualCharacterPack(
  characterDir: string,
  character: CharacterDesign,
): boolean {
  const provenancePath = path.join(characterDir, 'pack-provenance.json');
  const fullBodyPath = path.join(characterDir, 'full-body-reference.png');
  if (!fs.existsSync(provenancePath) || !fs.existsSync(fullBodyPath)) return false;
  try {
    const prov = JSON.parse(fs.readFileSync(provenancePath, 'utf8')) as Partial<CharacterPackProvenanceRecord>;
    const expectedKey = computeCharacterIdentityHash(character);
    if (
      prov.source !== 'user_supplied_manual_artwork' ||
      prov.licenseConfirmed !== true ||
      prov.costUsd !== 0 ||
      prov.characterId !== character.id ||
      prov.characterIdentityKey !== expectedKey
    ) {
      return false;
    }
    const checksums = prov.assetChecksumsSha256;
    if (!checksums || typeof checksums !== 'object' || Array.isArray(checksums)) return false;

    const entries = Object.entries(checksums);
    if (entries.length === 0 || !Object.prototype.hasOwnProperty.call(checksums, 'full-body-reference.png')) {
      return false;
    }

    // Verify every imported asset, not only the master reference. Otherwise a
    // valid reference could authorize modified/replaced rig parts, expressions,
    // or visemes after import.
    for (const [relativePath, expectedSha] of entries) {
      if (typeof expectedSha !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedSha)) return false;
      const assetPath = safeResolveWithinPack(characterDir, relativePath);
      if (!assetPath || !fs.existsSync(assetPath)) return false;

      const assetBytes = fs.readFileSync(assetPath);
      const actualSha = crypto.createHash('sha256').update(assetBytes).digest('hex');
      if (actualSha !== expectedSha.toLowerCase()) return false;

      const png = readPngHeader(assetBytes);
      if (!png.ok || !hasTransparentPngPixels(assetBytes)) return false;
    }

    const fullBodyBytes = fs.readFileSync(fullBodyPath);
    const fullBodyPng = readPngHeader(fullBodyBytes);
    return fullBodyPng.ok && hasTransparentPngPixels(fullBodyBytes);
  } catch {
    return false;
  }
}

export interface ManualCharacterPackSlotStatus {
  slot: string;
  destRelativePath: string;
  category: 'reference' | 'part' | 'view_part' | 'expression' | 'viseme';
  present: boolean;
  validTransparentPng: boolean;
  width?: number;
  height?: number;
  sizeBytes?: number;
  sha256?: string;
}

export interface ManualCharacterPackStatusReport {
  characterId: string;
  characterName: string;
  characterIdentityKey: string;
  characterDir: string;
  readyForStrictRasterRender: boolean;
  verifiedLocalFullBody: boolean;
  summary: {
    fullBodyReady: boolean;
    partsReady: number;
    partsTotal: number;
    expressionsReady: number;
    expressionsTotal: number;
    visemesReady: number;
    visemesTotal: number;
    viewsReady: Record<string, { ready: number; total: number }>;
  };
  missingParts: CharacterBodyPart[];
  missingExpressions: string[];
  missingVisemes: MouthViseme[];
  missingViewParts: Record<string, CharacterBodyPart[]>;
  provenance: CharacterPackProvenanceRecord | null;
  slots: ManualCharacterPackSlotStatus[];
  specTemplate: ManualCharacterPackManifest;
}

const VALID_BODY_PART_SET = new Set<string>(CHARACTER_BODY_PARTS);
const VALID_VIEW_SET = new Set<string>(ALL_CHARACTER_VIEWS);
const VALID_EXPRESSION_SET = new Set<string>(ALL_CHARACTER_EXPRESSIONS);
const VALID_EXPRESSION_LAYER_SET = new Set<string>(FACIAL_EXPRESSION_LAYERS);
const VALID_VISEME_SET = new Set<string>(ALL_MOUTH_VISEMES);

/**
 * Maps a logical character asset slot to its exact cache-relative PNG path.
 * Strictly allowlists known body parts, views, expressions, and visemes so
 * untrusted input can never escape the character cache directory.
 */
export function resolveManualCharacterSlotDest(slot: string): {
  category: ManualCharacterPackSlotStatus['category'];
  destRelativePath: string;
} | null {
  const clean = String(slot ?? '').trim();
  if (clean === 'fullBodyReference') {
    return { category: 'reference', destRelativePath: 'full-body-reference.png' };
  }
  if (clean.startsWith('parts.')) {
    const part = clean.slice('parts.'.length);
    if (!VALID_BODY_PART_SET.has(part)) return null;
    return { category: 'part', destRelativePath: `parts/${part}.png` };
  }
  if (clean.startsWith('views.')) {
    const pieces = clean.split('.');
    if (pieces.length !== 3) return null;
    const [, view, part] = pieces;
    if (!VALID_VIEW_SET.has(view) || !VALID_BODY_PART_SET.has(part)) return null;
    return { category: 'view_part', destRelativePath: `views/${view}/${part}.png` };
  }
  if (clean.startsWith('expressions.')) {
    const pieces = clean.split('.');
    if (pieces.length !== 3) return null;
    const [, expr, layer] = pieces;
    if (!VALID_EXPRESSION_SET.has(expr) || !VALID_EXPRESSION_LAYER_SET.has(layer)) return null;
    return { category: 'expression', destRelativePath: `face/expression-${expr}-${layer}.png` };
  }
  if (clean.startsWith('visemes.')) {
    const viseme = clean.slice('visemes.'.length);
    if (!VALID_VISEME_SET.has(viseme)) return null;
    return { category: 'viseme', destRelativePath: `face/viseme-${viseme}.png` };
  }
  return null;
}

function readProvenanceRecord(characterDir: string): CharacterPackProvenanceRecord | null {
  const provenancePath = path.join(characterDir, 'pack-provenance.json');
  if (!fs.existsSync(provenancePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(provenancePath, 'utf8')) as CharacterPackProvenanceRecord;
  } catch {
    return null;
  }
}

export function inspectManualCharacterPackStatus(
  cacheRootDir: string,
  character: CharacterDesign,
  options: {
    requiredViews?: readonly CharacterViewAngle[];
    requiredExpressions?: readonly CharacterExpression[];
  } = {},
): ManualCharacterPackStatusReport {
  const characterIdentityKey = computeCharacterIdentityHash(character);
  const characterDir = path.join(cacheRootDir, 'characters', character.id, characterIdentityKey);
  const requiredViews = options.requiredViews ?? [];
  const requiredExpressions = options.requiredExpressions ?? ALL_CHARACTER_EXPRESSIONS;
  const slots: ManualCharacterPackSlotStatus[] = [];

  const checkSlot = (slot: string): ManualCharacterPackSlotStatus => {
    const mapped = resolveManualCharacterSlotDest(slot);
    if (!mapped) {
      throw new Error(`Invalid character pack slot: ${slot}`);
    }
    const absPath = path.resolve(characterDir, mapped.destRelativePath);
    if (!absPath.startsWith(`${path.resolve(characterDir)}${path.sep}`) || !fs.existsSync(absPath)) {
      const missing: ManualCharacterPackSlotStatus = {
        slot,
        destRelativePath: mapped.destRelativePath,
        category: mapped.category,
        present: false,
        validTransparentPng: false,
      };
      slots.push(missing);
      return missing;
    }
    try {
      const bytes = fs.readFileSync(absPath);
      const header = readPngHeader(bytes);
      const transparent = header.ok && bytes.length <= 10 * 1024 * 1024 && hasTransparentPngPixels(bytes);
      const entry: ManualCharacterPackSlotStatus = {
        slot,
        destRelativePath: mapped.destRelativePath,
        category: mapped.category,
        present: true,
        validTransparentPng: transparent,
        width: header.width,
        height: header.height,
        sizeBytes: bytes.length,
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      };
      slots.push(entry);
      return entry;
    } catch {
      const broken: ManualCharacterPackSlotStatus = {
        slot,
        destRelativePath: mapped.destRelativePath,
        category: mapped.category,
        present: true,
        validTransparentPng: false,
      };
      slots.push(broken);
      return broken;
    }
  };

  const fullBody = checkSlot('fullBodyReference');

  const missingParts: CharacterBodyPart[] = [];
  let partsReady = 0;
  for (const part of CHARACTER_BODY_PARTS) {
    const res = checkSlot(`parts.${part}`);
    if (res.validTransparentPng) partsReady += 1;
    else missingParts.push(part);
  }

  const missingExpressions: string[] = [];
  let expressionsReady = 0;
  for (const expr of requiredExpressions) {
    for (const layer of FACIAL_EXPRESSION_LAYERS) {
      const res = checkSlot(`expressions.${expr}.${layer}`);
      if (res.validTransparentPng) expressionsReady += 1;
      else missingExpressions.push(`${expr}/${layer}`);
    }
  }

  const missingVisemes: MouthViseme[] = [];
  let visemesReady = 0;
  for (const viseme of ALL_MOUTH_VISEMES) {
    const res = checkSlot(`visemes.${viseme}`);
    if (res.validTransparentPng) visemesReady += 1;
    else missingVisemes.push(viseme);
  }

  const missingViewParts: Record<string, CharacterBodyPart[]> = {};
  const viewsReady: Record<string, { ready: number; total: number }> = {};
  for (const view of ALL_CHARACTER_VIEWS) {
    if (view === 'three_quarter') continue;
    let readyCount = 0;
    const missingForView: CharacterBodyPart[] = [];
    for (const part of CHARACTER_BODY_PARTS) {
      const res = checkSlot(`views.${view}.${part}`);
      if (res.validTransparentPng) readyCount += 1;
      else missingForView.push(part);
    }
    viewsReady[view] = { ready: readyCount, total: CHARACTER_BODY_PARTS.length };
    if (requiredViews.includes(view) && missingForView.length > 0) {
      missingViewParts[view] = missingForView;
    }
  }

  const verifiedLocalFullBody = hasVerifiedLocalManualCharacterPack(characterDir, character);
  const provenance = readProvenanceRecord(characterDir);
  const readyForStrictRasterRender =
    verifiedLocalFullBody &&
    fullBody.validTransparentPng &&
    missingParts.length === 0 &&
    missingExpressions.length === 0 &&
    missingVisemes.length === 0 &&
    Object.keys(missingViewParts).length === 0;

  return {
    characterId: character.id,
    characterName: character.name,
    characterIdentityKey,
    characterDir,
    readyForStrictRasterRender,
    verifiedLocalFullBody,
    summary: {
      fullBodyReady: fullBody.validTransparentPng,
      partsReady,
      partsTotal: CHARACTER_BODY_PARTS.length,
      expressionsReady,
      expressionsTotal: requiredExpressions.length * FACIAL_EXPRESSION_LAYERS.length,
      visemesReady,
      visemesTotal: ALL_MOUTH_VISEMES.length,
      viewsReady,
    },
    missingParts,
    missingExpressions,
    missingVisemes,
    missingViewParts,
    provenance,
    slots,
    specTemplate: buildManualArtworkSpecTemplate(character, { requiredExpressions }),
  };
}

/**
 * Mobile-friendly single-asset transparent PNG upload directly into a character's
 * verified CartoonAssetPipeline cache with atomic write and SHA-256 provenance tracking.
 */
export function saveSingleManualCharacterAsset(input: {
  cacheRootDir: string;
  character: CharacterDesign;
  slot: string;
  pngBuffer: Buffer;
  originType: ManualArtworkOriginType;
  originTool: string;
  licenseNote: string;
  licenseConfirmed: boolean;
  costUsd: number;
}): {
  slot: string;
  destRelativePath: string;
  width: number;
  height: number;
  sizeBytes: number;
  sha256: string;
  provenance: CharacterPackProvenanceRecord;
} {
  const mapped = resolveManualCharacterSlotDest(input.slot);
  if (!mapped) {
    throw new Error(`Unsupported character pack slot: "${input.slot}".`);
  }
  if (input.licenseConfirmed !== true) {
    throw new Error('licenseConfirmed must be true before uploading production artwork.');
  }
  if (input.costUsd !== 0) {
    throw new Error(`costUsd must be 0 under the strict $0 policy (got ${String(input.costUsd)}).`);
  }
  const allowedOrigins: ManualArtworkOriginType[] = [
    'manual_artist_png',
    'consumer_web_ai_export',
    'offline_cpu_cutout',
  ];
  if (!allowedOrigins.includes(input.originType)) {
    throw new Error(`Unsupported originType: "${String(input.originType)}".`);
  }
  if (!Buffer.isBuffer(input.pngBuffer) || input.pngBuffer.length === 0) {
    throw new Error('Empty image upload.');
  }
  if (input.pngBuffer.length > 10 * 1024 * 1024) {
    throw new Error('PNG file exceeds 10 MiB limit.');
  }
  const header = readPngHeader(input.pngBuffer);
  if (!header.ok || !header.width || !header.height) {
    throw new Error(`Invalid PNG: ${header.error}`);
  }
  if (!hasTransparentPngPixels(input.pngBuffer)) {
    throw new Error('Opaque PNG rejected: transparent alpha pixels are required.');
  }

  const characterIdentityKey = computeCharacterIdentityHash(input.character);
  const characterDir = path.resolve(input.cacheRootDir, 'characters', input.character.id, characterIdentityKey);
  const destPath = path.resolve(characterDir, mapped.destRelativePath);
  if (!destPath.startsWith(`${characterDir}${path.sep}`)) {
    throw new Error('Resolved destination escaped character cache directory.');
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpFile = `${destPath}.${process.pid}.upload.tmp`;
  fs.writeFileSync(tmpFile, input.pngBuffer);
  fs.renameSync(tmpFile, destPath);

  const sha256 = crypto.createHash('sha256').update(input.pngBuffer).digest('hex');
  const existingProv = readProvenanceRecord(characterDir);
  const provenance: CharacterPackProvenanceRecord = {
    schemaVersion: 1,
    source: 'user_supplied_manual_artwork',
    originType: input.originType,
    originTool: input.originTool.trim().slice(0, 160) || 'manual-upload',
    licenseNote: input.licenseNote.trim().slice(0, 400) || 'Confirmed by operator on upload.',
    licenseConfirmed: true,
    costUsd: 0,
    characterId: input.character.id,
    characterIdentityKey,
    importedAt: new Date().toISOString(),
    assetChecksumsSha256: {
      ...(existingProv?.characterIdentityKey === characterIdentityKey ? existingProv.assetChecksumsSha256 : {}),
      [mapped.destRelativePath]: sha256,
    },
    note: 'User-supplied verified transparent PNG artwork imported under strict $0 no-GPU policy.',
  };

  const provPath = path.join(characterDir, 'pack-provenance.json');
  const tmpProv = `${provPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpProv, JSON.stringify(provenance, null, 2), 'utf8');
  fs.renameSync(tmpProv, provPath);

  return {
    slot: input.slot,
    destRelativePath: mapped.destRelativePath,
    width: header.width,
    height: header.height,
    sizeBytes: input.pngBuffer.length,
    sha256,
    provenance,
  };
}

/**
 * Resolves a validated preview PNG path strictly confined inside the character cache directory.
 */
export function resolveVerifiedManualCharacterAssetPath(
  cacheRootDir: string,
  character: CharacterDesign,
  slot: string,
): string | null {
  const mapped = resolveManualCharacterSlotDest(slot);
  if (!mapped) return null;
  const characterIdentityKey = computeCharacterIdentityHash(character);
  const characterDir = path.resolve(cacheRootDir, 'characters', character.id, characterIdentityKey);
  const candidate = path.resolve(characterDir, mapped.destRelativePath);
  if (!candidate.startsWith(`${characterDir}${path.sep}`) || !fs.existsSync(candidate)) {
    return null;
  }
  return candidate;
}

export interface ManualPropProvenanceRecord {
  schemaVersion: 1;
  source: 'user_supplied_manual_artwork';
  originType: ManualArtworkOriginType;
  originTool: string;
  licenseNote: string;
  licenseConfirmed: true;
  costUsd: 0;
  propKind: string;
  targetPngPath: string;
  width: number;
  height: number;
  sizeBytes: number;
  sha256: string;
  importedAt: string;
}

/**
 * Validates and imports a user-supplied transparent PNG prop directly into the
 * exact `.png` cache path expected by CartoonAssetPipeline (`getPropAssetPath` with `.png`).
 */
export function validateAndImportManualPropAsset(input: {
  targetSvgOrPngPath: string;
  propKind: string;
  pngBuffer: Buffer;
  originType: ManualArtworkOriginType;
  originTool: string;
  licenseNote: string;
  licenseConfirmed: boolean;
  costUsd: number;
  cacheRootDir: string;
}): ManualPropProvenanceRecord {
  if (input.licenseConfirmed !== true) {
    throw new Error('licenseConfirmed must be true before importing prop artwork.');
  }
  if (input.costUsd !== 0) {
    throw new Error(`costUsd must be 0 under the strict $0 policy (got ${String(input.costUsd)}).`);
  }
  if (!Buffer.isBuffer(input.pngBuffer) || input.pngBuffer.length === 0) {
    throw new Error('Empty prop PNG upload.');
  }
  if (input.pngBuffer.length > 10 * 1024 * 1024) {
    throw new Error('Prop PNG exceeds 10 MiB limit.');
  }
  const header = readPngHeader(input.pngBuffer);
  if (!header.ok || !header.width || !header.height) {
    throw new Error(`Invalid prop PNG: ${header.error}`);
  }
  if (!hasTransparentPngPixels(input.pngBuffer)) {
    throw new Error('Opaque prop PNG rejected: transparent alpha pixels are required.');
  }

  const allowedRoot = path.resolve(input.cacheRootDir, 'props');
  const destPng = path.resolve(input.targetSvgOrPngPath.replace(/\.svg$/i, '.png'));
  if (!destPng.startsWith(`${allowedRoot}${path.sep}`)) {
    throw new Error('Prop destination path escaped cache props directory.');
  }

  fs.mkdirSync(path.dirname(destPng), { recursive: true });
  const tmpPng = `${destPng}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPng, input.pngBuffer);
  fs.renameSync(tmpPng, destPng);

  const sha256 = crypto.createHash('sha256').update(input.pngBuffer).digest('hex');
  const record: ManualPropProvenanceRecord = {
    schemaVersion: 1,
    source: 'user_supplied_manual_artwork',
    originType: input.originType,
    originTool: input.originTool.trim().slice(0, 160) || 'manual-upload',
    licenseNote: input.licenseNote.trim().slice(0, 400) || 'Confirmed by operator on upload.',
    licenseConfirmed: true,
    costUsd: 0,
    propKind: input.propKind,
    targetPngPath: destPng,
    width: header.width,
    height: header.height,
    sizeBytes: input.pngBuffer.length,
    sha256,
    importedAt: new Date().toISOString(),
  };

  const provPath = `${destPng}.provenance.json`;
  const tmpProv = `${provPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpProv, JSON.stringify(record, null, 2), 'utf8');
  fs.renameSync(tmpProv, provPath);
  return record;
}

export function hasVerifiedManualPropAsset(targetSvgOrPngPath: string): boolean {
  const destPng = targetSvgOrPngPath.replace(/\.svg$/i, '.png');
  const provPath = `${destPng}.provenance.json`;
  if (!fs.existsSync(destPng) || !fs.existsSync(provPath)) return false;
  try {
    const prov = JSON.parse(fs.readFileSync(provPath, 'utf8')) as Partial<ManualPropProvenanceRecord>;
    if (prov.source !== 'user_supplied_manual_artwork' || prov.licenseConfirmed !== true || prov.costUsd !== 0) {
      return false;
    }
    const bytes = fs.readFileSync(destPng);
    const header = readPngHeader(bytes);
    return header.ok && hasTransparentPngPixels(bytes);
  } catch {
    return false;
  }
}
