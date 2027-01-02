import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getPool } from '../../db/client.ts';

export interface PronunciationEntry {
  id: string;
  ownerUserId: string | null;
  sourceWord: string;
  spokenReplacement: string;
  matchCase: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PronunciationStoreOptions {
  filePath?: string;
  usePostgresOverride?: boolean;
}

interface PronunciationFileState {
  version: 1;
  entries: PronunciationEntry[];
}

function getDefaultPronunciationFilePath(): string {
  return path.resolve(process.cwd(), 'data', 'bangla-pronunciation-dictionary.json');
}

function isPostgresEnabled(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  return (
    (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres' &&
    Boolean((process.env.DATABASE_URL ?? '').trim())
  );
}

let fileMutex: Promise<void> = Promise.resolve();
function withFileLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const next = fileMutex.then(fn, fn);
  fileMutex = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function writeAtomic(filePath: string, data: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data, 'utf-8');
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

function loadFileState(filePath: string): PronunciationFileState {
  if (!fs.existsSync(filePath)) {
    return { version: 1, entries: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<PronunciationFileState>;
    return {
      version: 1,
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
    };
  } catch {
    return { version: 1, entries: [] };
  }
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Applies custom user pronunciation overrides for synthesized speech audio ONLY.
 * Visible script text stored on episodes/runs/UI must never be mutated by this function.
 */
export function applyPronunciationDictionary(
  text: string,
  entries: PronunciationEntry[],
): string {
  if (!text || !entries || entries.length === 0) return text;
  const active = entries
    .filter((e) => e.enabled && e.sourceWord.trim().length > 0 && e.spokenReplacement.trim().length > 0)
    .sort((a, b) => b.sourceWord.trim().length - a.sourceWord.trim().length);

  let out = text;
  const boundaryBefore = '(?<![\\u0980-\\u09FFA-Za-z0-9_])';
  const boundaryAfter = '(?![\\u0980-\\u09FFA-Za-z0-9_])';

  for (const entry of active) {
    const src = entry.sourceWord.trim();
    const rep = entry.spokenReplacement.trim();
    const flags = entry.matchCase ? 'g' : 'gi';
    const regex = new RegExp(`${boundaryBefore}${escapeRegex(src)}${boundaryAfter}`, flags);
    out = out.replace(regex, rep);
  }
  return out;
}

export async function listPronunciationEntries(
  options: PronunciationStoreOptions = {},
): Promise<PronunciationEntry[]> {
  if (isPostgresEnabled(options.usePostgresOverride)) {
    const pool = getPool();
    const res = await pool.query<{
      id: string;
      owner_user_id: string | null;
      source_word: string;
      spoken_replacement: string;
      match_case: boolean;
      enabled: boolean;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `SELECT id, owner_user_id, source_word, spoken_replacement, match_case, enabled, created_at, updated_at
       FROM bangla_pronunciation_dictionary
       ORDER BY created_at DESC, source_word ASC`,
    );
    return res.rows.map((r) => ({
      id: r.id,
      ownerUserId: r.owner_user_id,
      sourceWord: r.source_word,
      spokenReplacement: r.spoken_replacement,
      matchCase: Boolean(r.match_case),
      enabled: Boolean(r.enabled),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  const filePath = options.filePath ?? getDefaultPronunciationFilePath();
  return withFileLock(() => {
    const state = loadFileState(filePath);
    return [...state.entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
}

export async function upsertPronunciationEntry(
  input: {
    id?: string | null;
    ownerUserId?: string | null;
    sourceWord: string;
    spokenReplacement: string;
    matchCase?: boolean;
    enabled?: boolean;
  },
  options: PronunciationStoreOptions = {},
): Promise<PronunciationEntry> {
  const sourceWord = String(input.sourceWord ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const spokenReplacement = String(input.spokenReplacement ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!sourceWord || !spokenReplacement) {
    throw new Error('Both sourceWord and spokenReplacement are required.');
  }

  const matchCase = Boolean(input.matchCase);
  const enabled = input.enabled !== false;
  const nowIso = new Date().toISOString();

  if (isPostgresEnabled(options.usePostgresOverride)) {
    const pool = getPool();
    const existingRes = await pool.query<{ id: string }>(
      input.id
        ? 'SELECT id FROM bangla_pronunciation_dictionary WHERE id = $1'
        : 'SELECT id FROM bangla_pronunciation_dictionary WHERE lower(source_word) = lower($1) LIMIT 1',
      [input.id ? input.id : sourceWord],
    );
    const id = existingRes.rows[0]?.id ?? input.id ?? `pron_${crypto.randomBytes(6).toString('hex')}`;
    const res = await pool.query<{
      id: string;
      owner_user_id: string | null;
      source_word: string;
      spoken_replacement: string;
      match_case: boolean;
      enabled: boolean;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `INSERT INTO bangla_pronunciation_dictionary (
         id, owner_user_id, source_word, spoken_replacement, match_case, enabled, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
       ON CONFLICT (id) DO UPDATE SET
         source_word = EXCLUDED.source_word,
         spoken_replacement = EXCLUDED.spoken_replacement,
         match_case = EXCLUDED.match_case,
         enabled = EXCLUDED.enabled,
         updated_at = EXCLUDED.updated_at
       RETURNING id, owner_user_id, source_word, spoken_replacement, match_case, enabled, created_at, updated_at`,
      [id, input.ownerUserId ?? null, sourceWord, spokenReplacement, matchCase, enabled, nowIso],
    );
    const row = res.rows[0];
    return {
      id: row.id,
      ownerUserId: row.owner_user_id,
      sourceWord: row.source_word,
      spokenReplacement: row.spoken_replacement,
      matchCase: Boolean(row.match_case),
      enabled: Boolean(row.enabled),
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  const filePath = options.filePath ?? getDefaultPronunciationFilePath();
  return withFileLock(() => {
    const state = loadFileState(filePath);
    const existingIdx = state.entries.findIndex((e) =>
      input.id ? e.id === input.id : e.sourceWord.toLowerCase() === sourceWord.toLowerCase(),
    );
    const id =
      existingIdx >= 0
        ? state.entries[existingIdx].id
        : input.id?.trim() || `pron_${crypto.randomBytes(6).toString('hex')}`;
    const entry: PronunciationEntry = {
      id,
      ownerUserId: input.ownerUserId ?? (existingIdx >= 0 ? state.entries[existingIdx].ownerUserId : null),
      sourceWord,
      spokenReplacement,
      matchCase,
      enabled,
      createdAt: existingIdx >= 0 ? state.entries[existingIdx].createdAt : nowIso,
      updatedAt: nowIso,
    };
    if (existingIdx >= 0) {
      state.entries[existingIdx] = entry;
    } else {
      state.entries.unshift(entry);
    }
    writeAtomic(filePath, JSON.stringify(state, null, 2));
    return entry;
  });
}

export async function deletePronunciationEntry(
  id: string,
  options: PronunciationStoreOptions = {},
): Promise<boolean> {
  const cleanId = String(id ?? '').trim();
  if (!cleanId) return false;

  if (isPostgresEnabled(options.usePostgresOverride)) {
    const pool = getPool();
    const res = await pool.query('DELETE FROM bangla_pronunciation_dictionary WHERE id = $1', [cleanId]);
    return (res.rowCount ?? 0) > 0;
  }

  const filePath = options.filePath ?? getDefaultPronunciationFilePath();
  return withFileLock(() => {
    const state = loadFileState(filePath);
    const before = state.entries.length;
    state.entries = state.entries.filter((e) => e.id !== cleanId);
    if (state.entries.length === before) return false;
    writeAtomic(filePath, JSON.stringify(state, null, 2));
    return true;
  });
}
