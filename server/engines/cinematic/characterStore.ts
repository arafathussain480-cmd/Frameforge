import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getPool } from '../../db/client.ts';
import type { ProductionMode } from '../../types.ts';
import type { AllowedImageMimeType } from '../images/types.ts';
import type { CinematicCharacterSheet, CinematicShotPlan } from './types.ts';

function isPostgresEnabled(): boolean {
  return (
    (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres' &&
    Boolean((process.env.DATABASE_URL ?? '').trim())
  );
}

function getCharacterStorePath(): string {
  return path.resolve(process.cwd(), 'data', 'characters.json');
}

export interface CharacterImmutableTraits {
  canonicalAppearance: string;
  facialStructure: string;
  ageAppearance: string;
  hairstyle: string;
  eyeDescription: string;
  fixedClothing: string;
  accessories: string;
  visualFeatures: string;
}

export interface CharacterReferenceRecord {
  id: string;
  characterId: string;
  ownerUserId: string;
  label: string;
  status: 'pending' | 'approved' | 'rejected';
  isPrimary: boolean;
  cloudinaryAssetId: string | null;
  cloudinaryPublicId: string;
  secureUrl: string;
  checksumSha256: string;
  contentType: AllowedImageMimeType;
  width: number;
  height: number;
  sizeBytes: number;
  source: 'upload' | 'flux_generated';
  promptUsed: string | null;
  usedInRunIds: string[];
  createdAt: string;
  approvedAt: string | null;
  approvedBy: string | null;
}

export interface CharacterProfile {
  id: string;
  ownerUserId: string;
  name: string;
  styleMode: ProductionMode;
  immutableTraits: CharacterImmutableTraits;
  voiceId: CinematicCharacterSheet['voiceId'];
  primaryReferenceId: string | null;
  references: CharacterReferenceRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface SceneSpecificTraits {
  expression?: string;
  pose?: string;
  cameraAngle?: string;
  lighting?: string;
  environment?: string;
  temporaryClothingChange?: string;
}

interface CharacterFileData {
  version: 1;
  profiles: CharacterProfile[];
  episodeLinks: Array<{
    characterId: string;
    referenceId: string;
    productionRunId: string;
    shotId: string | null;
    createdAt: string;
  }>;
}

export function buildCanonicalIdentityText(profile: Pick<CharacterProfile, 'name' | 'immutableTraits'>): string {
  const t = profile.immutableTraits;
  const parts: string[] = [];
  if (t.canonicalAppearance) parts.push(t.canonicalAppearance);
  if (t.ageAppearance) parts.push(`Age appearance: ${t.ageAppearance}`);
  if (t.facialStructure) parts.push(`Facial structure: ${t.facialStructure}`);
  if (t.hairstyle) parts.push(`Hair: ${t.hairstyle}`);
  if (t.eyeDescription) parts.push(`Eyes: ${t.eyeDescription}`);
  if (t.fixedClothing) parts.push(`Signature clothing: ${t.fixedClothing}`);
  if (t.accessories) parts.push(`Accessories: ${t.accessories}`);
  if (t.visualFeatures) parts.push(`Distinctive features: ${t.visualFeatures}`);
  return `${profile.name}: ${parts.join('. ')}`.trim();
}

export function buildConsistentShotPrompt(params: {
  shot: Pick<CinematicShotPlan, 'visualPrompt' | 'location' | 'lighting' | 'cameraLens' | 'cameraMovement' | 'subjectAction' | 'characterIds'>;
  characters: Array<Pick<CinematicCharacterSheet, 'id' | 'name' | 'appearanceAnchor' | 'wardrobe' | 'lightingStyle'> & Partial<{ immutableTraits: CharacterImmutableTraits }>>;
  sceneOverrides?: SceneSpecificTraits;
  referenceSlotMap?: Map<string, number>;
}): { prompt: string; matchedCharacterIds: string[]; missingCharacterIds: string[] } {
  const charMap = new Map(params.characters.map((c) => [c.id, c]));
  const matchedCharacterIds: string[] = [];
  const missingCharacterIds: string[] = [];
  const identityLines: string[] = [];

  for (const cid of params.shot.characterIds ?? []) {
    const ch = charMap.get(cid);
    if (!ch) {
      missingCharacterIds.push(cid);
      continue;
    }
    matchedCharacterIds.push(cid);
    const slot = params.referenceSlotMap?.get(cid);
    const refTag = typeof slot === 'number' ? ` [match identity of reference image ${slot}]` : '';
    const traitBlock = ch.immutableTraits
      ? buildCanonicalIdentityText({ name: ch.name, immutableTraits: ch.immutableTraits })
      : `${ch.name}: ${ch.appearanceAnchor}. Wardrobe: ${ch.wardrobe}`;
    identityLines.push(`${traitBlock}${refTag}`);
  }

  const ov = params.sceneOverrides;
  const sceneLines: string[] = [];
  if (ov?.expression) sceneLines.push(`Expression: ${ov.expression}`);
  if (ov?.pose) sceneLines.push(`Pose: ${ov.pose}`);
  if (ov?.temporaryClothingChange) sceneLines.push(`Temporary wardrobe override: ${ov.temporaryClothingChange}`);
  sceneLines.push(`Action: ${params.shot.subjectAction || params.shot.visualPrompt}`);
  sceneLines.push(`Environment: ${ov?.environment || params.shot.location}`);
  sceneLines.push(`Lighting: ${ov?.lighting || params.shot.lighting}`);
  sceneLines.push(`Camera: ${ov?.cameraAngle || params.shot.cameraLens}, ${params.shot.cameraMovement}`);

  const segments = [
    'Photorealistic live-action cinematic still frame, 35mm film photography, natural skin texture, zero text or watermark.',
    identityLines.length > 0 ? `CHARACTER IDENTITY LOCK: ${identityLines.join(' | ')}` : '',
    params.shot.visualPrompt ? `SCENE: ${params.shot.visualPrompt}` : '',
    sceneLines.join('. '),
  ].filter(Boolean);

  return {
    prompt: segments.join('\n').slice(0, 1950),
    matchedCharacterIds,
    missingCharacterIds,
  };
}

export class CharacterReferenceStore {
  private readonly filePathOverride?: string;
  private readonly usePostgresOverride?: boolean;

  constructor(options: { filePath?: string; usePostgres?: boolean } = {}) {
    this.filePathOverride = options.filePath;
    this.usePostgresOverride = options.usePostgres;
  }

  private isPg(): boolean {
    return this.usePostgresOverride ?? isPostgresEnabled();
  }

  private getFilePath(): string {
    return this.filePathOverride ?? getCharacterStorePath();
  }

  private loadFile(): CharacterFileData {
    const filePath = this.getFilePath();
    if (!fs.existsSync(filePath)) {
      return { version: 1, profiles: [], episodeLinks: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<CharacterFileData>;
      return {
        version: 1,
        profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
        episodeLinks: Array.isArray(parsed.episodeLinks) ? parsed.episodeLinks : [],
      };
    } catch {
      return { version: 1, profiles: [], episodeLinks: [] };
    }
  }

  private saveFile(data: CharacterFileData): void {
    const filePath = this.getFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, filePath);
  }

  public async listProfiles(ownerUserId?: string, includeAll = false): Promise<CharacterProfile[]> {
    if (this.isPg()) {
      const pool = getPool();
      const profRes = includeAll || !ownerUserId
        ? await pool.query('SELECT * FROM character_profiles ORDER BY updated_at DESC')
        : await pool.query('SELECT * FROM character_profiles WHERE owner_user_id = $1 ORDER BY updated_at DESC', [ownerUserId]);
      const refsRes = await pool.query('SELECT * FROM character_references ORDER BY is_primary DESC, created_at DESC');
      const linksRes = await pool.query<{ reference_id: string; production_run_id: string }>(
        'SELECT reference_id, production_run_id FROM character_episode_links',
      );
      const linksByRef = new Map<string, string[]>();
      for (const l of linksRes.rows) {
        const arr = linksByRef.get(l.reference_id) ?? [];
        arr.push(l.production_run_id);
        linksByRef.set(l.reference_id, arr);
      }
      const refsByChar = new Map<string, CharacterReferenceRecord[]>();
      for (const r of refsRes.rows as Array<Record<string, unknown>>) {
        const id = String(r.id);
        const charId = String(r.character_id);
        const rec: CharacterReferenceRecord = {
          id,
          characterId: charId,
          ownerUserId: String(r.owner_user_id),
          label: String(r.label ?? 'Canonical Reference'),
          status: (String(r.status ?? 'pending') as CharacterReferenceRecord['status']),
          isPrimary: Boolean(r.is_primary),
          cloudinaryAssetId: r.cloudinary_asset_id ? String(r.cloudinary_asset_id) : null,
          cloudinaryPublicId: String(r.cloudinary_public_id),
          secureUrl: String(r.secure_url),
          checksumSha256: String(r.checksum_sha256),
          contentType: String(r.content_type) as AllowedImageMimeType,
          width: Number(r.width ?? 0),
          height: Number(r.height ?? 0),
          sizeBytes: Number(r.size_bytes ?? 0),
          source: r.source === 'flux_generated' ? 'flux_generated' : 'upload',
          promptUsed: r.prompt_used ? String(r.prompt_used) : null,
          usedInRunIds: linksByRef.get(id) ?? [],
          createdAt: new Date(String(r.created_at)).toISOString(),
          approvedAt: r.approved_at ? new Date(String(r.approved_at)).toISOString() : null,
          approvedBy: r.approved_by ? String(r.approved_by) : null,
        };
        const list = refsByChar.get(charId) ?? [];
        list.push(rec);
        refsByChar.set(charId, list);
      }
      return (profRes.rows as Array<Record<string, unknown>>).map((row) => {
        const id = String(row.id);
        return {
          id,
          ownerUserId: String(row.owner_user_id),
          name: String(row.name),
          styleMode: row.style_mode === '2d_cartoon' ? '2d_cartoon' : 'realistic_cinematic',
          immutableTraits: {
            canonicalAppearance: String(row.canonical_appearance ?? ''),
            facialStructure: String(row.facial_structure ?? ''),
            ageAppearance: String(row.age_appearance ?? ''),
            hairstyle: String(row.hairstyle ?? ''),
            eyeDescription: String(row.eye_description ?? ''),
            fixedClothing: String(row.fixed_clothing ?? ''),
            accessories: String(row.accessories ?? ''),
            visualFeatures: String(row.visual_features ?? ''),
          },
          voiceId: (String(row.voice_id ?? 'Kore') as CinematicCharacterSheet['voiceId']),
          primaryReferenceId: row.primary_reference_id ? String(row.primary_reference_id) : null,
          references: refsByChar.get(id) ?? [],
          createdAt: new Date(String(row.created_at)).toISOString(),
          updatedAt: new Date(String(row.updated_at)).toISOString(),
        };
      });
    }

    const data = this.loadFile();
    const linksByRef = new Map<string, string[]>();
    for (const l of data.episodeLinks) {
      const arr = linksByRef.get(l.referenceId) ?? [];
      if (!arr.includes(l.productionRunId)) arr.push(l.productionRunId);
      linksByRef.set(l.referenceId, arr);
    }
    const filtered = includeAll || !ownerUserId
      ? data.profiles
      : data.profiles.filter((p) => p.ownerUserId === ownerUserId);
    return filtered.map((p) => ({
      ...p,
      references: p.references.map((r) => ({
        ...r,
        usedInRunIds: linksByRef.get(r.id) ?? r.usedInRunIds ?? [],
      })),
    }));
  }

  public async getProfileById(id: string): Promise<CharacterProfile | null> {
    const all = await this.listProfiles(undefined, true);
    return all.find((p) => p.id === id) ?? null;
  }

  public async createProfile(input: {
    id?: string;
    ownerUserId: string;
    name: string;
    styleMode?: ProductionMode;
    immutableTraits: Partial<CharacterImmutableTraits>;
    voiceId?: CinematicCharacterSheet['voiceId'];
  }): Promise<CharacterProfile> {
    const now = new Date().toISOString();
    const safeId = (input.id?.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || `char_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`);
    const validVoices = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'] as const;
    const voiceId = validVoices.includes(input.voiceId as CinematicCharacterSheet['voiceId'])
      ? (input.voiceId as CinematicCharacterSheet['voiceId'])
      : 'Kore';

    const profile: CharacterProfile = {
      id: safeId,
      ownerUserId: input.ownerUserId,
      name: input.name.trim().slice(0, 80),
      styleMode: input.styleMode === '2d_cartoon' ? '2d_cartoon' : 'realistic_cinematic',
      immutableTraits: {
        canonicalAppearance: (input.immutableTraits.canonicalAppearance ?? '').trim().slice(0, 500),
        facialStructure: (input.immutableTraits.facialStructure ?? '').trim().slice(0, 300),
        ageAppearance: (input.immutableTraits.ageAppearance ?? '').trim().slice(0, 120),
        hairstyle: (input.immutableTraits.hairstyle ?? '').trim().slice(0, 200),
        eyeDescription: (input.immutableTraits.eyeDescription ?? '').trim().slice(0, 180),
        fixedClothing: (input.immutableTraits.fixedClothing ?? '').trim().slice(0, 320),
        accessories: (input.immutableTraits.accessories ?? '').trim().slice(0, 240),
        visualFeatures: (input.immutableTraits.visualFeatures ?? '').trim().slice(0, 300),
      },
      voiceId,
      primaryReferenceId: null,
      references: [],
      createdAt: now,
      updatedAt: now,
    };

    if (this.isPg()) {
      const pool = getPool();
      await pool.query(
        `INSERT INTO character_profiles (
           id, owner_user_id, name, canonical_appearance, facial_structure, age_appearance,
           hairstyle, eye_description, fixed_clothing, accessories, visual_features,
           voice_id, primary_reference_id, style_mode, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL,$13,$14,$15)`,
        [
          profile.id,
          profile.ownerUserId,
          profile.name,
          profile.immutableTraits.canonicalAppearance,
          profile.immutableTraits.facialStructure,
          profile.immutableTraits.ageAppearance,
          profile.immutableTraits.hairstyle,
          profile.immutableTraits.eyeDescription,
          profile.immutableTraits.fixedClothing,
          profile.immutableTraits.accessories,
          profile.immutableTraits.visualFeatures,
          profile.voiceId,
          profile.styleMode,
          now,
          now,
        ],
      );
      return profile;
    }

    const data = this.loadFile();
    data.profiles.unshift(profile);
    this.saveFile(data);
    return profile;
  }

  public async addReference(input: {
    characterId: string;
    ownerUserId: string;
    label: string;
    cloudinaryAssetId: string | null;
    cloudinaryPublicId: string;
    secureUrl: string;
    checksumSha256: string;
    contentType: AllowedImageMimeType;
    width: number;
    height: number;
    sizeBytes: number;
    source: 'upload' | 'flux_generated';
    promptUsed?: string | null;
    autoApprove?: boolean;
    approvedBy?: string | null;
    setPrimary?: boolean;
  }): Promise<{ profile: CharacterProfile; reference: CharacterReferenceRecord; deduplicated: boolean } | null> {
    const profile = await this.getProfileById(input.characterId);
    if (!profile) return null;

    // Duplicate prevention by SHA-256 within the same character
    const dup = profile.references.find((r) => r.checksumSha256 === input.checksumSha256);
    if (dup) {
      return { profile, reference: dup, deduplicated: true };
    }

    const now = new Date().toISOString();
    const isPrimary = Boolean(input.setPrimary) || !profile.primaryReferenceId;
    const status: CharacterReferenceRecord['status'] = input.autoApprove ? 'approved' : 'pending';
    const ref: CharacterReferenceRecord = {
      id: `cref_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      characterId: profile.id,
      ownerUserId: input.ownerUserId,
      label: input.label.trim().slice(0, 80) || 'Canonical Reference',
      status,
      isPrimary,
      cloudinaryAssetId: input.cloudinaryAssetId,
      cloudinaryPublicId: input.cloudinaryPublicId,
      secureUrl: input.secureUrl,
      checksumSha256: input.checksumSha256,
      contentType: input.contentType,
      width: input.width,
      height: input.height,
      sizeBytes: input.sizeBytes,
      source: input.source,
      promptUsed: input.promptUsed?.slice(0, 1800) ?? null,
      usedInRunIds: [],
      createdAt: now,
      approvedAt: input.autoApprove ? now : null,
      approvedBy: input.autoApprove ? (input.approvedBy ?? input.ownerUserId) : null,
    };

    if (this.isPg()) {
      const pool = getPool();
      if (isPrimary) {
        await pool.query('UPDATE character_references SET is_primary = FALSE WHERE character_id = $1', [profile.id]);
      }
      await pool.query(
        `INSERT INTO character_references (
           id, character_id, owner_user_id, label, status, is_primary,
           cloudinary_asset_id, cloudinary_public_id, secure_url, checksum_sha256,
           content_type, width, height, size_bytes, source, prompt_used,
           created_at, approved_at, approved_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [
          ref.id, ref.characterId, ref.ownerUserId, ref.label, ref.status, ref.isPrimary,
          ref.cloudinaryAssetId, ref.cloudinaryPublicId, ref.secureUrl, ref.checksumSha256,
          ref.contentType, ref.width, ref.height, ref.sizeBytes, ref.source, ref.promptUsed,
          ref.createdAt, ref.approvedAt, ref.approvedBy,
        ],
      );
      if (isPrimary) {
        await pool.query('UPDATE character_profiles SET primary_reference_id = $2, updated_at = $3 WHERE id = $1', [
          profile.id, ref.id, now,
        ]);
      }
      const updated = (await this.getProfileById(profile.id))!;
      return { profile: updated, reference: ref, deduplicated: false };
    }

    const data = this.loadFile();
    const target = data.profiles.find((p) => p.id === profile.id);
    if (!target) return null;
    if (isPrimary) {
      target.references.forEach((r) => { r.isPrimary = false; });
      target.primaryReferenceId = ref.id;
    }
    target.references.unshift(ref);
    target.updatedAt = now;
    this.saveFile(data);
    return { profile: target, reference: ref, deduplicated: false };
  }

  public async approveReference(params: {
    characterId: string;
    referenceId: string;
    approvedBy: string;
    setPrimary?: boolean;
  }): Promise<CharacterProfile | null> {
    const now = new Date().toISOString();
    if (this.isPg()) {
      const pool = getPool();
      const exists = await pool.query('SELECT id FROM character_references WHERE id = $1 AND character_id = $2', [
        params.referenceId, params.characterId,
      ]);
      if (exists.rows.length === 0) return null;
      if (params.setPrimary) {
        await pool.query('UPDATE character_references SET is_primary = FALSE WHERE character_id = $1', [params.characterId]);
        await pool.query('UPDATE character_profiles SET primary_reference_id = $2, updated_at = $3 WHERE id = $1', [
          params.characterId, params.referenceId, now,
        ]);
      }
      await pool.query(
        `UPDATE character_references
         SET status = 'approved', is_primary = CASE WHEN $3 THEN TRUE ELSE is_primary END,
             approved_at = $4, approved_by = $5
         WHERE id = $1 AND character_id = $2`,
        [params.referenceId, params.characterId, Boolean(params.setPrimary), now, params.approvedBy],
      );
      return this.getProfileById(params.characterId);
    }

    const data = this.loadFile();
    const target = data.profiles.find((p) => p.id === params.characterId);
    if (!target) return null;
    const ref = target.references.find((r) => r.id === params.referenceId);
    if (!ref) return null;
    if (params.setPrimary) {
      target.references.forEach((r) => { r.isPrimary = false; });
      ref.isPrimary = true;
      target.primaryReferenceId = ref.id;
    }
    ref.status = 'approved';
    ref.approvedAt = now;
    ref.approvedBy = params.approvedBy;
    target.updatedAt = now;
    this.saveFile(data);
    return target;
  }

  public async linkReferenceToEpisode(params: {
    characterId: string;
    referenceId: string;
    productionRunId: string;
    shotId?: string | null;
  }): Promise<void> {
    const now = new Date().toISOString();
    if (this.isPg()) {
      const pool = getPool();
      await pool.query(
        `INSERT INTO character_episode_links (character_id, reference_id, production_run_id, shot_id, created_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (reference_id, production_run_id) DO NOTHING`,
        [params.characterId, params.referenceId, params.productionRunId, params.shotId ?? null, now],
      );
      return;
    }

    const data = this.loadFile();
    const exists = data.episodeLinks.some(
      (l) => l.referenceId === params.referenceId && l.productionRunId === params.productionRunId,
    );
    if (!exists) {
      data.episodeLinks.push({
        characterId: params.characterId,
        referenceId: params.referenceId,
        productionRunId: params.productionRunId,
        shotId: params.shotId ?? null,
        createdAt: now,
      });
      this.saveFile(data);
    }
  }

  /**
   * Blocks deletion when a reference is linked to any existing episode/production run.
   */
  public async deleteReference(params: {
    characterId: string;
    referenceId: string;
  }): Promise<{ deleted: boolean; blockedByRuns: string[]; error: string | null }> {
    const profile = await this.getProfileById(params.characterId);
    if (!profile) {
      return { deleted: false, blockedByRuns: [], error: 'Character profile not found.' };
    }
    const ref = profile.references.find((r) => r.id === params.referenceId);
    if (!ref) {
      return { deleted: false, blockedByRuns: [], error: 'Reference image not found.' };
    }
    if (ref.usedInRunIds.length > 0) {
      return {
        deleted: false,
        blockedByRuns: ref.usedInRunIds,
        error: `Cannot delete reference "${ref.label}": it is actively referenced by ${ref.usedInRunIds.length} production run(s).`,
      };
    }

    if (this.isPg()) {
      const pool = getPool();
      await pool.query('DELETE FROM character_references WHERE id = $1 AND character_id = $2', [
        params.referenceId, params.characterId,
      ]);
      if (profile.primaryReferenceId === params.referenceId) {
        const nextPrimary = profile.references.find((r) => r.id !== params.referenceId)?.id ?? null;
        await pool.query('UPDATE character_profiles SET primary_reference_id = $2, updated_at = now() WHERE id = $1', [
          params.characterId, nextPrimary,
        ]);
      }
      return { deleted: true, blockedByRuns: [], error: null };
    }

    const data = this.loadFile();
    const target = data.profiles.find((p) => p.id === params.characterId);
    if (!target) return { deleted: false, blockedByRuns: [], error: 'Character profile not found.' };
    target.references = target.references.filter((r) => r.id !== params.referenceId);
    if (target.primaryReferenceId === params.referenceId) {
      target.primaryReferenceId = target.references[0]?.id ?? null;
    }
    target.updatedAt = new Date().toISOString();
    this.saveFile(data);
    return { deleted: true, blockedByRuns: [], error: null };
  }

  public async findApprovedReferencesForCharacters(characterIds: string[]): Promise<CharacterReferenceRecord[]> {
    if (characterIds.length === 0) return [];
    const all = await this.listProfiles(undefined, true);
    const idSet = new Set(characterIds);
    const picked: CharacterReferenceRecord[] = [];
    for (const p of all) {
      if (!idSet.has(p.id)) continue;
      const approved = p.references.filter((r) => r.status === 'approved');
      const primary = approved.find((r) => r.id === p.primaryReferenceId || r.isPrimary) ?? approved[0];
      if (primary) picked.push(primary);
    }
    return picked;
  }
}

export const defaultCharacterStore = new CharacterReferenceStore();
