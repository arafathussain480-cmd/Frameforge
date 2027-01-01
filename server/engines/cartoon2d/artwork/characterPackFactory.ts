import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MediaStorageAdapter } from '../../../storage/types.ts';
import { queryDb } from '../../../db/client.ts';
import {
  ALL_CHARACTER_EXPRESSIONS,
  ALL_CHARACTER_VIEWS,
  ALL_MOUTH_VISEMES,
  CHARACTER_BODY_PARTS,
  computeCharacterIdentityHash,
  type CharacterBodyPart,
} from '../rigs/rig-v2/characterRigSchema.ts';
import type { CharacterDesign, CharacterExpression, CharacterViewAngle, MouthViseme } from '../types.ts';
import type {
  ArtworkProvenanceMetadata,
  ArtworkProvenanceSource,
  CharacterPackCompleteness,
  CharacterPackRecord,
  CharacterPackStage,
} from './artworkFactoryTypes.ts';
import {
  saveCartoonArtworkToLibrary,
  type CartoonArtworkLibraryInput,
} from './cartoonArtworkLibrary.ts';
import { hasTransparentPngPixels } from './pngTransparency.ts';

export interface CreateCharacterPackInput {
  characterId: string;
  characterName: string;
  characterIdentityKey?: string;
  source: ArtworkProvenanceSource;
  provenance: ArtworkProvenanceMetadata;
  design?: CharacterDesign;
}

function defaultPacksJsonPath(): string {
  return path.resolve(process.cwd(), 'data', 'character-packs.json');
}

export function loadLocalPacksStore(filePath = defaultPacksJsonPath()): CharacterPackRecord[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CharacterPackRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalPacksStore(
  packs: CharacterPackRecord[],
  filePath = defaultPacksJsonPath(),
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(packs, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
}

export function computePackCompleteness(pack: {
  masterReferenceAssetId?: string;
  viewsAssetIds: Record<string, string>;
  partsAssetIds: Record<string, string>;
  expressionsAssetIds: Record<string, string>;
  visemesAssetIds: Record<string, string>;
  transparentPngVerified?: boolean;
}): CharacterPackCompleteness {
  const hasMaster = Boolean(pack.masterReferenceAssetId);
  const viewsPresent = Object.keys(pack.viewsAssetIds);
  const partsPresent = Object.keys(pack.partsAssetIds);
  const expressionsPresent = Object.keys(pack.expressionsAssetIds);
  const visemesPresent = Object.keys(pack.visemesAssetIds);

  const hasView = (v: string) => {
    if (pack.viewsAssetIds[v]) return true;
    if (v === 'profile' && pack.viewsAssetIds['side']) return true;
    if (v === 'side' && pack.viewsAssetIds['profile']) return true;
    return false;
  };
  const missingViews = (ALL_CHARACTER_VIEWS as readonly string[]).filter((v) => !hasView(v));
  const missingRigParts = (CHARACTER_BODY_PARTS as readonly string[]).filter(
    (p) => !pack.partsAssetIds[p],
  );
  const missingExpressions = (ALL_CHARACTER_EXPRESSIONS as readonly string[]).filter(
    (e) => !pack.expressionsAssetIds[e],
  );
  const missingVisemes = (ALL_MOUTH_VISEMES as readonly string[]).filter(
    (vm) => !pack.visemesAssetIds[vm],
  );

  const masterScore = hasMaster ? 10 : 0;
  const viewsScore = Math.min(20, Math.round((viewsPresent.length / 4) * 20));
  const partsScore = Math.min(40, Math.round((partsPresent.length / 26) * 40));
  const expressionsScore = Math.min(20, Math.round((expressionsPresent.length / 9) * 20));
  const visemesScore = Math.min(10, Math.round((visemesPresent.length / 8) * 10));

  const overallPercentage = masterScore + viewsScore + partsScore + expressionsScore + visemesScore;
  const isAnimationReady =
    hasMaster &&
    missingViews.length === 0 &&
    missingRigParts.length === 0 &&
    missingExpressions.length === 0 &&
    missingVisemes.length === 0 &&
    Boolean(pack.transparentPngVerified ?? true);

  return {
    overallPercentage,
    isAnimationReady,
    hasMasterReference: hasMaster,
    viewsCount: viewsPresent.length,
    requiredViewsCount: 4,
    missingViews,
    rigPartsCount: partsPresent.length,
    requiredRigPartsCount: 26,
    missingRigParts,
    expressionsCount: expressionsPresent.length,
    requiredExpressionsCount: 9,
    missingExpressions,
    visemesCount: visemesPresent.length,
    requiredVisemesCount: 8,
    missingVisemes,
    propsCount: 0,
    transparentPngVerified: Boolean(pack.transparentPngVerified ?? true),
  };
}

export class CharacterPackFactory {
  private readonly packsJsonPath: string;

  constructor(options: { packsJsonPath?: string } = {}) {
    this.packsJsonPath = options.packsJsonPath ?? defaultPacksJsonPath();
  }

  public async getPack(characterIdOrKey: string): Promise<CharacterPackRecord | null> {
    const packs = loadLocalPacksStore(this.packsJsonPath);
    const found = packs.find(
      (p) => p.characterId === characterIdOrKey || p.characterIdentityKey === characterIdOrKey,
    );
    return found ?? null;
  }

  public async listPacks(): Promise<CharacterPackRecord[]> {
    return loadLocalPacksStore(this.packsJsonPath);
  }

  public async createOrUpdatePack(input: CreateCharacterPackInput): Promise<CharacterPackRecord> {
    const packs = loadLocalPacksStore(this.packsJsonPath);
    const nowIso = new Date().toISOString();
    const identityKey =
      input.characterIdentityKey ??
      (input.design ? computeCharacterIdentityHash(input.design) : `char_${input.characterId}`);

    const existingIdx = packs.findIndex(
      (p) => p.characterId === input.characterId || p.characterIdentityKey === identityKey,
    );

    if (existingIdx >= 0) {
      const existing = packs[existingIdx];
      const updated: CharacterPackRecord = {
        ...existing,
        characterName: input.characterName || existing.characterName,
        provenance: {
          ...existing.provenance,
          ...input.provenance,
          importedAt: nowIso,
        },
        updatedAt: nowIso,
      };
      updated.completeness = computePackCompleteness(updated);
      packs[existingIdx] = updated;
      saveLocalPacksStore(packs, this.packsJsonPath);
      return updated;
    }

    const newRecord: CharacterPackRecord = {
      packId: `cpk_${crypto.randomBytes(6).toString('hex')}`,
      characterId: input.characterId,
      characterName: input.characterName,
      characterIdentityKey: identityKey,
      source: input.source,
      stage: 'draft',
      approvalStatus: 'pending',
      completeness: computePackCompleteness({
        viewsAssetIds: {},
        partsAssetIds: {},
        expressionsAssetIds: {},
        visemesAssetIds: {},
      }),
      viewsAssetIds: {},
      partsAssetIds: {},
      expressionsAssetIds: {},
      visemesAssetIds: {},
      provenance: input.provenance,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    packs.push(newRecord);
    saveLocalPacksStore(packs, this.packsJsonPath);
    return newRecord;
  }

  /**
   * Adds an asset to a character pack and updates its stage and completeness.
   */
  public async addAssetToPack(
    characterIdOrKey: string,
    slotType: 'master' | 'view' | 'part' | 'expression' | 'viseme',
    slotName: string,
    assetId: string,
    options: { transparentVerified?: boolean } = {},
  ): Promise<CharacterPackRecord | null> {
    const packs = loadLocalPacksStore(this.packsJsonPath);
    const idx = packs.findIndex(
      (p) => p.characterId === characterIdOrKey || p.characterIdentityKey === characterIdOrKey,
    );
    if (idx < 0) return null;

    const pack = packs[idx];
    if (slotType === 'master') {
      pack.masterReferenceAssetId = assetId;
    } else if (slotType === 'view') {
      const normalizedView = slotName === 'side' ? 'profile' : slotName;
      pack.viewsAssetIds[normalizedView] = assetId;
    } else if (slotType === 'part') {
      pack.partsAssetIds[slotName] = assetId;
    } else if (slotType === 'expression') {
      pack.expressionsAssetIds[slotName] = assetId;
    } else if (slotType === 'viseme') {
      pack.visemesAssetIds[slotName] = assetId;
    }

    if (typeof options.transparentVerified === 'boolean') {
      pack.completeness.transparentPngVerified = options.transparentVerified;
    }

    pack.completeness = computePackCompleteness(pack);
    pack.stage = this.determineStage(pack);
    pack.updatedAt = new Date().toISOString();

    packs[idx] = pack;
    saveLocalPacksStore(packs, this.packsJsonPath);
    return pack;
  }

  /**
   * Evaluates the highest eligible stage for a character pack based on its contents.
   */
  private determineStage(pack: CharacterPackRecord): CharacterPackStage {
    if (pack.approvalStatus === 'approved') return 'approved';
    if (pack.completeness.isAnimationReady) return 'in_human_review';
    if (pack.completeness.rigPartsCount >= 26) return 'rig_parts_segmented';
    if (pack.completeness.transparentPngVerified && pack.completeness.viewsCount >= 4)
      return 'alpha_cutout_ready';
    if (pack.completeness.viewsCount >= 4 && pack.completeness.expressionsCount >= 9)
      return 'views_expressions_ready';
    if (pack.masterReferenceAssetId) return 'master_reference_ready';
    return 'draft';
  }

  /**
   * Approves or rejects a character pack for production use.
   */
  public async reviewPack(
    characterIdOrKey: string,
    approvalStatus: 'approved' | 'rejected' | 'pending',
  ): Promise<CharacterPackRecord | null> {
    const packs = loadLocalPacksStore(this.packsJsonPath);
    const idx = packs.findIndex(
      (p) => p.characterId === characterIdOrKey || p.characterIdentityKey === characterIdOrKey,
    );
    if (idx < 0) return null;

    const pack = packs[idx];
    pack.approvalStatus = approvalStatus;
    if (approvalStatus === 'approved') {
      pack.stage = 'approved';
    } else if (pack.stage === 'approved') {
      pack.stage = 'in_human_review';
    }
    pack.updatedAt = new Date().toISOString();
    packs[idx] = pack;
    saveLocalPacksStore(packs, this.packsJsonPath);
    return pack;
  }
}

export const defaultCharacterPackFactory = new CharacterPackFactory();
