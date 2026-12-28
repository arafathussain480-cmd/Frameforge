import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { VoiceDeliveryEmotion } from '../voiceLanguage.ts';

export interface CharacterVoiceProfile {
  profileId: string;
  characterId: string | null;
  characterProfileId: string | null;
  name: string;
  defaultVoiceId: string;
  providerVoiceByModel: Record<string, string>;
  pitchSemitones: number;
  speakingSpeed: number;
  pronunciationMap: Record<string, string>;
  baselineEmotion: VoiceDeliveryEmotion;
  deliveryNotes: string;
  updatedAt: string;
}

export interface UpsertCharacterVoiceProfileInput {
  profileId?: string;
  characterId?: string | null;
  characterProfileId?: string | null;
  name: string;
  defaultVoiceId: string;
  providerVoiceByModel?: Record<string, string>;
  pitchSemitones?: number;
  speakingSpeed?: number;
  pronunciationMap?: Record<string, string>;
  baselineEmotion?: VoiceDeliveryEmotion;
  deliveryNotes?: string;
}

interface VoiceProfileFileState {
  schemaVersion: 1;
  profiles: Record<string, CharacterVoiceProfile>;
}

const DEFAULT_STORE_PATH = path.resolve(process.cwd(), 'data', 'character-voice-profiles.json');

export function clampPitchSemitones(val: unknown): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? val : 0;
  return Number(Math.max(-4, Math.min(4, n)).toFixed(2));
}

export function clampSpeakingSpeed(val: unknown): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? val : 1.0;
  return Number(Math.max(0.85, Math.min(1.18, n)).toFixed(3));
}

function normalizeLookupKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0980-\u09ff]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function buildProfileId(input: {
  profileId?: string;
  characterProfileId?: string | null;
  characterId?: string | null;
  name?: string;
}): string {
  if (input.profileId?.trim()) return input.profileId.trim();
  if (input.characterProfileId?.trim()) return `cprof_${normalizeLookupKey(input.characterProfileId)}`;
  if (input.characterId?.trim()) return `char_${normalizeLookupKey(input.characterId)}`;
  if (input.name?.trim()) return `name_${normalizeLookupKey(input.name)}`;
  return `vprof_${crypto.randomBytes(4).toString('hex')}`;
}

function writeAtomicJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, filePath);
  } finally {
    if (fs.existsSync(tmp)) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

export class CharacterVoiceProfileStore {
  private readonly filePath: string;
  private mutex: Promise<void> = Promise.resolve();

  constructor(options: { filePath?: string } = {}) {
    this.filePath = options.filePath ?? DEFAULT_STORE_PATH;
  }

  private withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.mutex.then(fn, fn);
    this.mutex = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private loadStateSync(): VoiceProfileFileState {
    if (!fs.existsSync(this.filePath)) {
      return { schemaVersion: 1, profiles: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<VoiceProfileFileState>;
      return {
        schemaVersion: 1,
        profiles: parsed.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {},
      };
    } catch {
      return { schemaVersion: 1, profiles: {} };
    }
  }

  private findMatchingProfile(
    state: VoiceProfileFileState,
    lookup: {
      profileId?: string | null;
      characterProfileId?: string | null;
      characterId?: string | null;
      name?: string | null;
    },
  ): CharacterVoiceProfile | null {
    const profiles = Object.values(state.profiles);
    if (lookup.profileId?.trim() && state.profiles[lookup.profileId.trim()]) {
      return state.profiles[lookup.profileId.trim()];
    }
    if (lookup.characterProfileId?.trim()) {
      const target = lookup.characterProfileId.trim();
      const hit = profiles.find((p) => p.characterProfileId === target);
      if (hit) return hit;
    }
    if (lookup.characterId?.trim()) {
      const target = lookup.characterId.trim().toLowerCase();
      const hit = profiles.find((p) => (p.characterId ?? '').trim().toLowerCase() === target);
      if (hit) return hit;
    }
    if (lookup.name?.trim()) {
      const normName = normalizeLookupKey(lookup.name);
      const hit = profiles.find((p) => normalizeLookupKey(p.name) === normName);
      if (hit) return hit;
    }
    return null;
  }

  public async listProfiles(): Promise<CharacterVoiceProfile[]> {
    return this.withLock(() =>
      Object.values(this.loadStateSync().profiles).sort((a, b) => a.name.localeCompare(b.name)),
    );
  }

  public async getProfile(lookup: {
    profileId?: string | null;
    characterProfileId?: string | null;
    characterId?: string | null;
    name?: string | null;
  }): Promise<CharacterVoiceProfile | null> {
    return this.withLock(() => this.findMatchingProfile(this.loadStateSync(), lookup));
  }

  public async upsertProfile(input: UpsertCharacterVoiceProfileInput): Promise<CharacterVoiceProfile> {
    return this.withLock(() => {
      const state = this.loadStateSync();
      const existing = this.findMatchingProfile(state, {
        profileId: input.profileId,
        characterProfileId: input.characterProfileId,
        characterId: input.characterId,
        name: input.name,
      });
      const profileId = existing?.profileId ?? buildProfileId(input);
      const next: CharacterVoiceProfile = {
        profileId,
        characterId:
          input.characterId !== undefined
            ? input.characterId
            : existing?.characterId ?? null,
        characterProfileId:
          input.characterProfileId !== undefined
            ? input.characterProfileId
            : existing?.characterProfileId ?? null,
        name: input.name.trim() || existing?.name || 'Character',
        defaultVoiceId: input.defaultVoiceId.trim() || existing?.defaultVoiceId || 'Kore',
        providerVoiceByModel: {
          ...(existing?.providerVoiceByModel ?? {}),
          ...(input.providerVoiceByModel ?? {}),
        },
        pitchSemitones: clampPitchSemitones(
          input.pitchSemitones ?? existing?.pitchSemitones ?? 0,
        ),
        speakingSpeed: clampSpeakingSpeed(
          input.speakingSpeed ?? existing?.speakingSpeed ?? 1.0,
        ),
        pronunciationMap: {
          ...(existing?.pronunciationMap ?? {}),
          ...(input.pronunciationMap ?? {}),
        },
        baselineEmotion: input.baselineEmotion ?? existing?.baselineEmotion ?? 'normal',
        deliveryNotes: (input.deliveryNotes ?? existing?.deliveryNotes ?? '').trim(),
        updatedAt: new Date().toISOString(),
      };
      state.profiles[profileId] = next;
      writeAtomicJson(this.filePath, state);
      return next;
    });
  }

  public async deleteProfile(profileId: string): Promise<boolean> {
    return this.withLock(() => {
      const state = this.loadStateSync();
      if (!state.profiles[profileId]) return false;
      delete state.profiles[profileId];
      writeAtomicJson(this.filePath, state);
      return true;
    });
  }

  /**
   * Resolves stable voice characteristics for a character across scenes and episodes.
   * When a persistent profile exists, its voiceId, pitch, speed, and pronunciation rules
   * override ad-hoc changes so characters never drift or swap voices between episodes.
   */
  public async resolveForSpeaker(input: {
    characterProfileId?: string | null;
    characterId?: string;
    characterName?: string;
    requestedVoiceId?: string | null;
    isNarrator?: boolean;
    narratorVoiceId?: string;
    castVoicesInUse?: string[];
    persistIfMissing?: boolean;
    defaultPitchSemitones?: number;
    defaultSpeakingSpeed?: number;
    defaultPronunciationMap?: Record<string, string>;
  }): Promise<{
    profile: CharacterVoiceProfile | null;
    voiceId: string;
    pitchSemitones: number;
    speakingSpeed: number;
    pronunciationMap: Record<string, string>;
    providerVoiceByModel: Record<string, string>;
  }> {
    return this.withLock(() => {
      const state = this.loadStateSync();
      const existing = this.findMatchingProfile(state, {
        characterProfileId: input.characterProfileId,
        characterId: input.characterId,
        name: input.characterName,
      });
      if (existing) {
        return {
          profile: existing,
          voiceId: existing.defaultVoiceId,
          pitchSemitones: existing.pitchSemitones,
          speakingSpeed: existing.speakingSpeed,
          pronunciationMap: { ...existing.pronunciationMap },
          providerVoiceByModel: { ...existing.providerVoiceByModel },
        };
      }

      const fallbackNarrator = input.narratorVoiceId?.trim() || 'Charon';
      let resolvedVoice =
        input.requestedVoiceId?.trim() ||
        (input.isNarrator ? fallbackNarrator : 'Kore');

      if (input.isNarrator && input.castVoicesInUse?.includes(resolvedVoice)) {
        const distinct = ['Charon', 'Fenrir', 'Zephyr', 'Puck', 'Kore'].find(
          (v) => !input.castVoicesInUse!.includes(v),
        );
        if (distinct) resolvedVoice = distinct;
      }

      const pitchSemitones = clampPitchSemitones(input.defaultPitchSemitones ?? 0);
      const speakingSpeed = clampSpeakingSpeed(input.defaultSpeakingSpeed ?? 1.0);
      const pronunciationMap = { ...(input.defaultPronunciationMap ?? {}) };

      if (input.persistIfMissing && (input.characterProfileId || input.characterId)) {
        const profileId = buildProfileId({
          characterProfileId: input.characterProfileId,
          characterId: input.characterId,
          name: input.characterName,
        });
        const created: CharacterVoiceProfile = {
          profileId,
          characterId: input.characterId ?? null,
          characterProfileId: input.characterProfileId ?? null,
          name: input.characterName?.trim() || input.characterId || 'Character',
          defaultVoiceId: resolvedVoice,
          providerVoiceByModel: {},
          pitchSemitones,
          speakingSpeed,
          pronunciationMap,
          baselineEmotion: input.isNarrator ? 'narration' : 'normal',
          deliveryNotes: input.isNarrator ? 'Persistent narrator voice profile' : 'Persistent character voice profile',
          updatedAt: new Date().toISOString(),
        };
        state.profiles[profileId] = created;
        writeAtomicJson(this.filePath, state);
        return {
          profile: created,
          voiceId: created.defaultVoiceId,
          pitchSemitones: created.pitchSemitones,
          speakingSpeed: created.speakingSpeed,
          pronunciationMap: { ...created.pronunciationMap },
          providerVoiceByModel: {},
        };
      }

      return {
        profile: null,
        voiceId: resolvedVoice,
        pitchSemitones,
        speakingSpeed,
        pronunciationMap,
        providerVoiceByModel: {},
      };
    });
  }
}

export const defaultCharacterVoiceProfileStore = new CharacterVoiceProfileStore();
