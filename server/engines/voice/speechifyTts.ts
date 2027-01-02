import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { getPool } from '../../db/client.ts';
import { inspectWavBuffer } from '../cartoon2d/audioEngine.ts';
import {
  applyPronunciationDictionary,
  listPronunciationEntries,
  type PronunciationEntry,
} from './pronunciationStore.ts';

const execFileAsync = promisify(execFile);

export const SPEECHIFY_API_BASE = 'https://api.speechify.ai/v1';
export const SPEECHIFY_MODEL_ID = 'simba-3.5';
export const SPEECHIFY_PRIMARY_LANGUAGE = 'bn-BD';
export const SPEECHIFY_FALLBACK_LANGUAGE = 'bn';
export const SPEECHIFY_MAX_CHUNK_CHARS = 400;
export const SPEECHIFY_DEFAULT_SPEED = 0.95;
export const SPEECHIFY_MIN_SPEED = 0.8;
export const SPEECHIFY_MAX_SPEED = 1.1;
export const SPEECHIFY_MONTHLY_WARN_CHARS = 300_000;
export const SPEECHIFY_MONTHLY_LIMIT_CHARS = 330_000;
export const SPEECHIFY_VOICES_PAGE_SIZE = 200;
export const SPEECHIFY_VOICES_TYPE = 'shared';
export const SPEECHIFY_VOICES_CACHE_KEY = 'voices_v2';
export const SPEECHIFY_VOICES_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const SPEECHIFY_TESTED_FEMALE_FALLBACK_IDS = [
  'aaliya',
  'aadhya',
  'abirami',
  'aesha',
  'aishwarya',
] as const;
export const SPEECHIFY_MALE_FALLBACK_ID = 'abhijit';
export const SPEECHIFY_TEST_PHRASE = 'আসসালামু আলাইকুম, আমি ঢাকা থেকে বলছি।';

export type CharacterGender = 'boy' | 'girl' | 'male' | 'female' | 'neutral';

export interface SpeechifyBanglaVoice {
  id: string;
  display_name: string;
  gender: 'male' | 'female' | 'neutral';
  locale: string;
}

export interface SpeechifyUsageStatus {
  monthUtc: string;
  charactersUsed: number;
  warnThreshold: number;
  hardLimit: number;
  remainingChars: number;
  warning: boolean;
  blocked: boolean;
  requestCount: number;
  cacheHitCount: number;
}

export class SpeechifyError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly usage?: SpeechifyUsageStatus;

  constructor(
    message: string,
    options: {
      statusCode?: number;
      code?: string;
      retryable?: boolean;
      usage?: SpeechifyUsageStatus;
    } = {},
  ) {
    super(message);
    this.name = 'SpeechifyError';
    this.statusCode = options.statusCode ?? 502;
    this.code = options.code ?? 'speechify_error';
    this.retryable = options.retryable ?? false;
    this.usage = options.usage;
  }
}

export interface SpeechifyServiceOptions {
  apiKey?: string;
  fetchFn?: typeof fetch;
  cacheDir?: string;
  usageFilePath?: string;
  pronunciationFilePath?: string;
  pronunciationEntries?: PronunciationEntry[];
  useVoicesCache?: boolean;
  usePostgresOverride?: boolean;
  nowFn?: () => Date;
}

interface SpeechifyUsageFileState {
  version: 1;
  months: Record<
    string,
    {
      charactersUsed: number;
      requestCount: number;
      cacheHitCount: number;
      updatedAt: string;
    }
  >;
}

interface SpeechifyCacheMeta {
  cacheKey: string;
  voiceId: string;
  speed: number;
  languageUsed: string;
  charCount: number;
  audioFileName: string;
  sizeBytes: number;
  createdAt: string;
}

function isPostgresEnabled(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  return (
    (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres' &&
    Boolean((process.env.DATABASE_URL ?? '').trim())
  );
}

function getSpeechifyApiKey(override?: string): string {
  const raw = (override ?? process.env.SPEECHIFY_API_KEY ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (
    raw.length >= 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))
  ) {
    return raw.slice(1, -1).trim();
  }
  return raw;
}

export function isSpeechifyConfigured(overrideKey?: string): boolean {
  return getSpeechifyApiKey(overrideKey).length > 0;
}

function redactSpeechifySecretFull(message: string, keyOverride?: string): string {
  let out = String(message ?? '');
  const key = getSpeechifyApiKey(keyOverride);
  if (key && key.length >= 4) {
    out = out.split(key).join('[REDACTED]');
  }
  return out.replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [REDACTED]');
}

function redactSpeechifySecret(message: string, keyOverride?: string): string {
  return redactSpeechifySecretFull(message, keyOverride).slice(0, 320);
}

export function clampSpeechifySpeed(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : SPEECHIFY_DEFAULT_SPEED;
  return Number(Math.max(SPEECHIFY_MIN_SPEED, Math.min(SPEECHIFY_MAX_SPEED, n)).toFixed(2));
}

export function clampSpeechifyPitch(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return Number(Math.max(-4, Math.min(4, n)).toFixed(2));
}

function getDefaultCacheDir(): string {
  return path.resolve(process.cwd(), 'data', 'speechify-tts-cache');
}

function getDefaultUsageFilePath(): string {
  return path.resolve(process.cwd(), 'data', 'speechify-usage.json');
}

function currentMonthUtc(nowFn?: () => Date): string {
  const now = nowFn ? nowFn() : new Date();
  return now.toISOString().slice(0, 7);
}

function writeAtomic(filePath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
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

function buildUsageStatus(
  monthUtc: string,
  charactersUsed: number,
  requestCount: number,
  cacheHitCount: number,
): SpeechifyUsageStatus {
  const safeUsed = Math.max(0, Math.round(charactersUsed));
  return {
    monthUtc,
    charactersUsed: safeUsed,
    warnThreshold: SPEECHIFY_MONTHLY_WARN_CHARS,
    hardLimit: SPEECHIFY_MONTHLY_LIMIT_CHARS,
    remainingChars: Math.max(0, SPEECHIFY_MONTHLY_LIMIT_CHARS - safeUsed),
    warning: safeUsed >= SPEECHIFY_MONTHLY_WARN_CHARS,
    blocked: safeUsed >= SPEECHIFY_MONTHLY_LIMIT_CHARS,
    requestCount: Math.max(0, Math.round(requestCount)),
    cacheHitCount: Math.max(0, Math.round(cacheHitCount)),
  };
}

// ------------------------------------------------------------------
// Bangladeshi Bangla Digits & Text Normalizer
// ------------------------------------------------------------------

const BN_DIGITS_MAP: Record<string, string> = {
  '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4',
  '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9',
};

const BN_NUMBER_WORDS_0_TO_99: string[] = [
  'শূন্য', 'এক', 'দুই', 'তিন', 'চার', 'পাঁচ', 'ছয়', 'সাত', 'আট', 'নয়',
  'দশ', 'এগারো', 'বারো', 'তেরো', 'চৌদ্দ', 'পনেরো', 'ষোলো', 'সতেরো', 'আঠারো', 'উনিশ',
  'বিশ', 'একুশ', 'বাইশ', 'তেইশ', 'চব্বিশ', 'পঁচিশ', 'ছাব্বিশ', 'সাতাশ', 'আঠাশ', 'ঊনত্রিশ',
  'ত্রিশ', 'একত্রিশ', 'বত্রিশ', 'তেত্রিশ', 'চৌত্রিশ', 'পঁয়ত্রিশ', 'ছত্রিশ', 'সাঁইত্রিশ', 'আটত্রিশ', 'ঊনচল্লিশ',
  'চল্লিশ', 'একচল্লিশ', 'বিয়াল্লিশ', 'তেতাল্লিশ', 'চুয়াল্লিশ', 'পঁয়তাল্লিশ', 'ছেচল্লিশ', 'সাতচল্লিশ', 'আটচল্লিশ', 'ঊনপঞ্চাশ',
  'পঞ্চাশ', 'একান্ন', 'বায়ান্ন', 'তিপ্পান্ন', 'চুয়ান্ন', 'পঞ্চান্ন', 'ছাপ্পান্ন', 'সাতান্ন', 'আটান্ন', 'ঊনষাট',
  'ষাট', 'একষট্টি', 'বাষট্টি', 'তেষট্টি', 'চৌষট্টি', 'পঁয়ষট্টি', 'ছেষট্টি', 'সাতষট্টি', 'আটষট্টি', 'ঊনসত্তর',
  'সত্তর', 'একাত্তর', 'বাহাত্তর', 'তিয়াত্তর', 'চুয়াত্তর', 'পঁচাত্তর', 'ছিয়াত্তর', 'সাতাত্তর', 'আটাত্তর', 'ঊনআশি',
  'আশি', 'একাশি', 'বিরাশি', 'তিরাশি', 'চুরাশি', 'পঁচাশি', 'ছিয়াশি', 'সাতাশি', 'আটাশি', 'ঊননব্বই',
  'নব্বই', 'একানব্বই', 'বিরানব্বই', 'তিরানব্বই', 'চুরানব্বই', 'পঁচানব্বই', 'ছিয়ানব্বই', 'সাতানব্বই', 'আটানব্বই', 'নিরানব্বই',
];

function integerToBanglaWords(n: number): string {
  if (!Number.isFinite(n) || n < 0) return String(n);
  const intVal = Math.floor(n);
  if (intVal < 100) return BN_NUMBER_WORDS_0_TO_99[intVal];
  if (intVal < 1000) {
    const hundreds = Math.floor(intVal / 100);
    const rem = intVal % 100;
    const prefix = `${BN_NUMBER_WORDS_0_TO_99[hundreds]}শো`;
    return rem === 0 ? prefix : `${prefix} ${BN_NUMBER_WORDS_0_TO_99[rem]}`;
  }
  if (intVal < 100_000) {
    const thousands = Math.floor(intVal / 1000);
    const rem = intVal % 1000;
    const prefix = `${integerToBanglaWords(thousands)} হাজার`;
    return rem === 0 ? prefix : `${prefix} ${integerToBanglaWords(rem)}`;
  }
  if (intVal < 10_000_000) {
    const lakhs = Math.floor(intVal / 100_000);
    const rem = intVal % 100_000;
    const prefix = `${integerToBanglaWords(lakhs)} লাখ`;
    return rem === 0 ? prefix : `${prefix} ${integerToBanglaWords(rem)}`;
  }
  if (intVal <= 999_999_999) {
    const crores = Math.floor(intVal / 10_000_000);
    const rem = intVal % 10_000_000;
    const prefix = `${integerToBanglaWords(crores)} কোটি`;
    return rem === 0 ? prefix : `${prefix} ${integerToBanglaWords(rem)}`;
  }
  // Very long numbers (e.g. phone IDs): read digit by digit
  return String(intVal)
    .split('')
    .map((d) => BN_NUMBER_WORDS_0_TO_99[Number(d)] ?? d)
    .join(' ');
}

function convertDigitsToBanglaWords(text: string): string {
  return text.replace(/[০-৯0-9]+(?:\.[০-৯0-9]+)?/g, (raw) => {
    const ascii = raw.replace(/[০-৯]/g, (d) => BN_DIGITS_MAP[d] ?? d);
    if (ascii.includes('.')) {
      const [intPart, fracPart] = ascii.split('.');
      const fracWords = fracPart
        .split('')
        .map((d) => BN_NUMBER_WORDS_0_TO_99[Number(d)] ?? d)
        .join(' ');
      if (intPart.length > 9) {
        const intWords = intPart
          .split('')
          .map((d) => BN_NUMBER_WORDS_0_TO_99[Number(d)] ?? d)
          .join(' ');
        return `${intWords} দশমিক ${fracWords}`;
      }
      return `${integerToBanglaWords(Number(intPart))} দশমিক ${fracWords}`;
    }
    if (ascii.length > 9 || (ascii.length > 1 && ascii.startsWith('0'))) {
      return ascii
        .split('')
        .map((d) => BN_NUMBER_WORDS_0_TO_99[Number(d)] ?? d)
        .join(' ');
    }
    return integerToBanglaWords(Number(ascii));
  });
}

function convertTimesToBanglaWords(text: string): string {
  const timeRegex =
    /(?<![0-9০-৯:])([0-9০-৯]{1,2}):([0-9০-৯]{2})(?::[0-9০-৯]{2})?(?:\s*(am|pm|a\.m\.|p\.m\.|এএম|পিএম))?(?![0-9০-৯:])/gi;

  return text.replace(timeRegex, (full, rawHour: string, rawMin: string, rawPeriod?: string) => {
    const asciiHour = Number(rawHour.replace(/[০-৯]/g, (d) => BN_DIGITS_MAP[d] ?? d));
    const asciiMin = Number(rawMin.replace(/[০-৯]/g, (d) => BN_DIGITS_MAP[d] ?? d));
    if (!Number.isInteger(asciiHour) || !Number.isInteger(asciiMin)) return full;
    if (asciiHour < 0 || asciiHour > 23 || asciiMin < 0 || asciiMin > 59) return full;

    const periodClean = (rawPeriod ?? '').replace(/\./g, '').trim().toLowerCase();
    const isAm = periodClean === 'am' || periodClean === 'এএম';
    const isPm = periodClean === 'pm' || periodClean === 'পিএম';
    const has24HourContext = asciiHour >= 13 || asciiHour === 0;

    const hour12 = asciiHour % 12 === 0 ? 12 : asciiHour % 12;
    let periodPrefix = '';
    if (isAm) {
      periodPrefix = asciiHour >= 5 && asciiHour <= 11 ? 'সকাল ' : 'রাত ';
    } else if (isPm || has24HourContext) {
      const h24 = isPm && asciiHour < 12 ? asciiHour + 12 : asciiHour;
      if (h24 >= 5 && h24 <= 11) {
        periodPrefix = 'সকাল ';
      } else if (h24 >= 12 && h24 <= 15) {
        periodPrefix = 'দুপুর ';
      } else if (h24 >= 16 && h24 <= 17) {
        periodPrefix = 'বিকাল ';
      } else if (h24 >= 18 && h24 <= 19) {
        periodPrefix = 'সন্ধ্যা ';
      } else {
        periodPrefix = 'রাত ';
      }
    }

    const hourWord = `${integerToBanglaWords(hour12)}টা`;
    if (asciiMin === 0) {
      return `${periodPrefix}${hourWord}`;
    }
    return `${periodPrefix}${hourWord} ${integerToBanglaWords(asciiMin)}`;
  });
}

/**
 * Normalizes formal/West-Bengal Bangla phrasing, clock times, digits, and optional
 * audio-only pronunciation dictionary entries into natural Bangladeshi Bangla
 * before sending text to Speechify TTS.
 */
export function normalizeBangladeshiBangla(
  input: string,
  dictionaryEntries: PronunciationEntry[] = [],
): string {
  let out = String(input ?? '').replace(/\s+/g, ' ').trim();
  if (!out) return '';

  // Convert clock expressions first (e.g. 10:30 AM, ১০:৩০) before generic digits
  out = convertTimesToBanglaWords(out);

  // Convert digits so e.g. "৩টি" becomes "তিনটি" and then normalizes to "তিনটা"
  out = convertDigitsToBanglaWords(out);

  // Specific requested colloquial Bangladeshi Bangla replacements using Bangla boundaries
  const bnBoundaryBefore = '(?<![\\u0980-\\u09FF])';
  const bnBoundaryAfter = '(?![\\u0980-\\u09FF])';

  const replacements: Array<[RegExp, string]> = [
    // জল → পানি (with common inflections while avoiding compounds like জলবায়ু/জলছবি)
    [new RegExp(`${bnBoundaryBefore}জলের${bnBoundaryAfter}`, 'g'), 'পানির'],
    [new RegExp(`${bnBoundaryBefore}জলে${bnBoundaryAfter}`, 'g'), 'পানিতে'],
    [new RegExp(`${bnBoundaryBefore}জলটা${bnBoundaryAfter}`, 'g'), 'পানিটা'],
    [new RegExp(`${bnBoundaryBefore}জলটি${bnBoundaryAfter}`, 'g'), 'পানিটা'],
    [new RegExp(`${bnBoundaryBefore}জলও${bnBoundaryAfter}`, 'g'), 'পানিও'],
    [new RegExp(`${bnBoundaryBefore}জল${bnBoundaryAfter}`, 'g'), 'পানি'],
    // তিনটি → তিনটা
    [new RegExp(`${bnBoundaryBefore}তিনটি${bnBoundaryAfter}`, 'g'), 'তিনটা'],
    // যাব → যাবো (preserve যাবো/যাবেন)
    [new RegExp(`${bnBoundaryBefore}যাব${bnBoundaryAfter}`, 'g'), 'যাবো'],
    // খাব → খাবো (preserve খাবো/খাবার/খাবেন)
    [new RegExp(`${bnBoundaryBefore}খাব${bnBoundaryAfter}`, 'g'), 'খাবো'],
  ];

  for (const [pattern, replacement] of replacements) {
    out = out.replace(pattern, replacement);
  }

  // Apply custom pronunciation dictionary overrides last (audio-only, never alters saved script)
  if (dictionaryEntries.length > 0) {
    out = applyPronunciationDictionary(out, dictionaryEntries);
  }

  return out.replace(/\s+/g, ' ').trim();
}

// ------------------------------------------------------------------
// Sentence-Boundary Chunking (max 400 chars at । ? ! boundaries)
// ------------------------------------------------------------------

export function splitBanglaTextIntoChunks(
  text: string,
  maxChars = SPEECHIFY_MAX_CHUNK_CHARS,
): string[] {
  const cleaned = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  const limit = Math.max(20, Math.floor(maxChars));
  if (cleaned.length <= limit) return [cleaned];

  // Split preserving sentence terminators ।, ?, !
  const rawSentences = cleaned.match(/[^।?!]+[।?!]*|[।?!]+/g) ?? [cleaned];
  const sentences = rawSentences.map((s) => s.trim()).filter(Boolean);

  const chunks: string[] = [];
  let current = '';

  const flushLongSegment = (segment: string) => {
    let remaining = segment.trim();
    while (remaining.length > limit) {
      let splitIdx = remaining.lastIndexOf('।', limit);
      if (splitIdx < limit * 0.35) splitIdx = remaining.lastIndexOf(',', limit);
      if (splitIdx < limit * 0.35) splitIdx = remaining.lastIndexOf(';', limit);
      if (splitIdx < limit * 0.35) splitIdx = remaining.lastIndexOf(' ', limit);
      if (splitIdx <= 0) splitIdx = limit;
      const part = remaining.slice(0, splitIdx).trim();
      if (part) chunks.push(part);
      remaining = remaining.slice(splitIdx).trim();
    }
    if (remaining) {
      current = remaining;
    }
  };

  for (const sentence of sentences) {
    if (!current) {
      if (sentence.length <= limit) {
        current = sentence;
      } else {
        flushLongSegment(sentence);
      }
      continue;
    }

    const candidate = `${current} ${sentence}`;
    if (candidate.length <= limit) {
      current = candidate;
    } else {
      chunks.push(current);
      current = '';
      if (sentence.length <= limit) {
        current = sentence;
      } else {
        flushLongSegment(sentence);
      }
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}

// ------------------------------------------------------------------
// MP3 Buffer Concatenation (strips duplicate ID3v2 headers on chunks 2+)
// ------------------------------------------------------------------

function stripLeadingId3v2(buffer: Buffer): Buffer {
  if (
    buffer.length >= 10 &&
    buffer[0] === 0x49 && // I
    buffer[1] === 0x44 && // D
    buffer[2] === 0x33    // 3
  ) {
    const tagSize =
      ((buffer[6] & 0x7f) << 21) |
      ((buffer[7] & 0x7f) << 14) |
      ((buffer[8] & 0x7f) << 7) |
      (buffer[9] & 0x7f);
    const totalSkip = 10 + tagSize;
    if (totalSkip < buffer.length) {
      return buffer.subarray(totalSkip);
    }
  }
  return buffer;
}

export function concatenateMp3Buffers(buffers: Buffer[]): Buffer {
  if (buffers.length === 0) return Buffer.alloc(0);
  if (buffers.length === 1) return buffers[0];
  const normalized = buffers.map((b, idx) => (idx === 0 ? b : stripLeadingId3v2(b)));
  return Buffer.concat(normalized);
}

// ------------------------------------------------------------------
// Cache Key (hash of text + voiceId + speed + pitch + model + language)
// ------------------------------------------------------------------

export function computeSpeechifyCacheKey(
  normalizedText: string,
  voiceId: string,
  speed: number,
  pitch = 0,
  model = SPEECHIFY_MODEL_ID,
  language = SPEECHIFY_PRIMARY_LANGUAGE,
): string {
  const clampedSpeed = clampSpeechifySpeed(speed).toFixed(2);
  const clampedPitch = clampSpeechifyPitch(pitch).toFixed(2);
  return crypto
    .createHash('sha256')
    .update(
      `${normalizedText.trim()}\0${voiceId.trim()}\0${clampedSpeed}\0${clampedPitch}\0${model.trim()}\0${language.trim()}`,
      'utf-8',
    )
    .digest('hex');
}

// ------------------------------------------------------------------
// Character Gender Inference & Distinct Bangla Voice Auto-Assignment
// ------------------------------------------------------------------

const MALE_KEYWORDS = [
  'boy', 'male', 'man', 'men', 'father', 'dad', 'brother', 'son', 'uncle', 'grandfather', 'grandpa', 'king', 'prince', 'hero', 'guy', 'mr.', 'mr ',
  'ছেলে', 'বালক', 'পুরুষ', 'বাবা', 'ভাই', 'দাদা', 'নানা', 'চাচা', 'মামা', 'রাজা', 'রাজপুত্র',
  'রহিম', 'করিম', 'রাফি', 'আরিফ', 'তামিম', 'সাজিদ', 'হাসান', 'আহমেদ', 'রাকিব', 'সাকিব', 'নাবিল', 'ইমরান', 'ফাহিম', 'তানভীর', 'রাহুল', 'অর্জুন', 'রনি', 'জয়',
];

const FEMALE_KEYWORDS = [
  'girl', 'female', 'woman', 'women', 'mother', 'mom', 'sister', 'daughter', 'aunt', 'grandmother', 'grandma', 'queen', 'princess', 'heroine', 'lady', 'ms.', 'mrs.',
  'মেয়ে', 'মেয়ে', 'বালিকা', 'মহিলা', 'নারী', 'মা', 'বোন', 'আপু', 'দাদি', 'নানি', 'খালা', 'ফুফু', 'রানি', 'রাজকন্যা',
  'মিতু', 'মীনা', 'সুমি', 'তানিয়া', 'নুসরাত', 'ফাতিমা', 'সাদিয়া', 'আয়েশা', 'রিনা', 'টিনা', 'রিয়া', 'প্রিয়া', 'মায়া', 'তিশা', 'আনামিকা', 'নাদিয়া', 'জারা', 'লিজা',
];

export function inferCharacterGender(character: {
  gender?: string | null;
  name?: string | null;
  voiceId?: string | null;
  immutableTraits?: {
    canonicalAppearance?: string;
    ageAppearance?: string;
    visualFeatures?: string;
    fixedClothing?: string;
    facialStructure?: string;
    hairstyle?: string;
  } | null;
}): 'male' | 'female' {
  const explicit = (character.gender ?? '').trim().toLowerCase();
  if (explicit === 'boy' || explicit === 'male') return 'male';
  if (explicit === 'girl' || explicit === 'female') return 'female';

  const haystack = [
    character.name ?? '',
    character.immutableTraits?.canonicalAppearance ?? '',
    character.immutableTraits?.ageAppearance ?? '',
    character.immutableTraits?.visualFeatures ?? '',
    character.immutableTraits?.fixedClothing ?? '',
    character.immutableTraits?.facialStructure ?? '',
    character.immutableTraits?.hairstyle ?? '',
  ]
    .join(' ')
    .toLowerCase();

  let femaleScore = 0;
  let maleScore = 0;
  for (const kw of FEMALE_KEYWORDS) {
    if (haystack.includes(kw)) femaleScore += 1;
  }
  for (const kw of MALE_KEYWORDS) {
    if (haystack.includes(kw)) maleScore += 1;
  }

  if (femaleScore > maleScore) return 'female';
  if (maleScore > femaleScore) return 'male';

  // Tie-breaker: existing Gemini & Mithi voiceId conventions in FrameForge
  const legacy = (character.voiceId ?? '').trim().toLowerCase();
  if (
    legacy === 'puck' ||
    legacy === 'charon' ||
    legacy === 'fenrir' ||
    legacy === 'satvik' ||
    legacy === 'anirban' ||
    legacy === 'nakul' ||
    legacy === 'vasant' ||
    legacy === 'siddhant'
  ) {
    return 'male';
  }
  if (
    legacy === 'kore' ||
    legacy === 'zephyr' ||
    legacy === 'charvi' ||
    legacy === 'ahana' ||
    legacy === 'vaidehi' ||
    legacy === 'malini' ||
    legacy === 'jahnavi'
  ) {
    return 'female';
  }
  return 'female';
}

function pickRoundRobinVoice(
  pool: SpeechifyBanglaVoice[],
  usedVoiceIds: string[] = [],
): SpeechifyBanglaVoice | null {
  if (pool.length === 0) return null;
  const counts = new Map<string, number>();
  for (const id of usedVoiceIds) {
    const clean = id.trim();
    if (!clean) continue;
    counts.set(clean, (counts.get(clean) ?? 0) + 1);
  }
  let best = pool[0];
  let bestCount = counts.get(best.id) ?? 0;
  for (let i = 1; i < pool.length; i += 1) {
    const candidate = pool[i];
    const count = counts.get(candidate.id) ?? 0;
    if (count < bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

export function selectBanglaVoiceForGender(
  voices: SpeechifyBanglaVoice[],
  targetGender: 'male' | 'female',
  avoidVoiceIds: string[] = [],
): SpeechifyBanglaVoice | null {
  if (voices.length === 0) return null;
  const matching = voices.filter((v) => v.gender === targetGender);
  const matchingBd = matching.filter((v) => v.locale.toLowerCase().startsWith('bn-bd'));
  const matchingIn = matching.filter((v) => v.locale.toLowerCase().startsWith('bn-in'));

  return (
    pickRoundRobinVoice(matchingBd, avoidVoiceIds) ??
    pickRoundRobinVoice(matchingIn, avoidVoiceIds) ??
    pickRoundRobinVoice(matching, avoidVoiceIds) ??
    pickRoundRobinVoice(
      voices.filter((v) => v.locale.toLowerCase().startsWith('bn-bd')),
      avoidVoiceIds,
    ) ??
    pickRoundRobinVoice(voices, avoidVoiceIds)
  );
}

// ------------------------------------------------------------------
// Usage Guard Persistence (Postgres + File fallback)
// ------------------------------------------------------------------

let usageFileMutex: Promise<void> = Promise.resolve();
function withUsageFileLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const next = usageFileMutex.then(fn, fn);
  usageFileMutex = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function loadUsageFile(filePath: string): SpeechifyUsageFileState {
  if (!fs.existsSync(filePath)) {
    return { version: 1, months: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<SpeechifyUsageFileState>;
    return {
      version: 1,
      months: parsed.months && typeof parsed.months === 'object' ? parsed.months : {},
    };
  } catch {
    return { version: 1, months: {} };
  }
}

export async function getSpeechifyUsageStatus(
  options: Pick<SpeechifyServiceOptions, 'usageFilePath' | 'usePostgresOverride' | 'nowFn'> = {},
): Promise<SpeechifyUsageStatus> {
  const monthUtc = currentMonthUtc(options.nowFn);
  if (isPostgresEnabled(options.usePostgresOverride)) {
    try {
      const pool = getPool();
      const res = await pool.query<{
        characters_used: string | number;
        request_count: string | number;
        cache_hit_count: string | number;
      }>(
        'SELECT characters_used, request_count, cache_hit_count FROM speechify_usage_monthly WHERE month_utc = $1',
        [monthUtc],
      );
      const row = res.rows[0];
      return buildUsageStatus(
        monthUtc,
        Number(row?.characters_used ?? 0),
        Number(row?.request_count ?? 0),
        Number(row?.cache_hit_count ?? 0),
      );
    } catch (err) {
      console.warn(
        '[speechify-usage] Postgres usage read failed; falling back to local file store:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  const filePath = options.usageFilePath ?? getDefaultUsageFilePath();
  return withUsageFileLock(() => {
    const state = loadUsageFile(filePath);
    const entry = state.months[monthUtc];
    return buildUsageStatus(
      monthUtc,
      entry?.charactersUsed ?? 0,
      entry?.requestCount ?? 0,
      entry?.cacheHitCount ?? 0,
    );
  });
}

async function recordSpeechifyUsageDelta(
  delta: { charactersAdded: number; requestsAdded: number; cacheHitsAdded: number },
  options: Pick<SpeechifyServiceOptions, 'usageFilePath' | 'usePostgresOverride' | 'nowFn'> = {},
): Promise<SpeechifyUsageStatus> {
  const monthUtc = currentMonthUtc(options.nowFn);
  const nowIso = (options.nowFn ? options.nowFn() : new Date()).toISOString();

  if (isPostgresEnabled(options.usePostgresOverride)) {
    try {
      const pool = getPool();
      const res = await pool.query<{
        characters_used: string | number;
        request_count: string | number;
        cache_hit_count: string | number;
      }>(
        `INSERT INTO speechify_usage_monthly (month_utc, characters_used, request_count, cache_hit_count, updated_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (month_utc) DO UPDATE SET
           characters_used = speechify_usage_monthly.characters_used + EXCLUDED.characters_used,
           request_count = speechify_usage_monthly.request_count + EXCLUDED.request_count,
           cache_hit_count = speechify_usage_monthly.cache_hit_count + EXCLUDED.cache_hit_count,
           updated_at = EXCLUDED.updated_at
         RETURNING characters_used, request_count, cache_hit_count`,
        [monthUtc, delta.charactersAdded, delta.requestsAdded, delta.cacheHitsAdded, nowIso],
      );
      const row = res.rows[0];
      return buildUsageStatus(
        monthUtc,
        Number(row?.characters_used ?? 0),
        Number(row?.request_count ?? 0),
        Number(row?.cache_hit_count ?? 0),
      );
    } catch (err) {
      console.warn(
        '[speechify-usage] Postgres usage write failed; falling back to local file store:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  const filePath = options.usageFilePath ?? getDefaultUsageFilePath();
  return withUsageFileLock(() => {
    const state = loadUsageFile(filePath);
    const prev = state.months[monthUtc] ?? {
      charactersUsed: 0,
      requestCount: 0,
      cacheHitCount: 0,
      updatedAt: nowIso,
    };
    const next = {
      charactersUsed: prev.charactersUsed + delta.charactersAdded,
      requestCount: prev.requestCount + delta.requestsAdded,
      cacheHitCount: prev.cacheHitCount + delta.cacheHitsAdded,
      updatedAt: nowIso,
    };
    state.months[monthUtc] = next;
    writeAtomic(filePath, JSON.stringify(state, null, 2));
    return buildUsageStatus(monthUtc, next.charactersUsed, next.requestCount, next.cacheHitCount);
  });
}

// ------------------------------------------------------------------
// Audio Cache (disk MP3 + optional Postgres metadata)
// ------------------------------------------------------------------

function resolveCachePaths(cacheDir: string, cacheKey: string): { mp3Path: string; metaPath: string } {
  if (!/^[a-f0-9]{64}$/.test(cacheKey)) {
    throw new SpeechifyError('Invalid TTS cache key.', { statusCode: 400, code: 'invalid_cache_key' });
  }
  const baseDir = path.resolve(cacheDir);
  const mp3Path = path.resolve(baseDir, `${cacheKey}.mp3`);
  const metaPath = path.resolve(baseDir, `${cacheKey}.json`);
  if (!mp3Path.startsWith(baseDir + path.sep) || !metaPath.startsWith(baseDir + path.sep)) {
    throw new SpeechifyError('Invalid cache path.', { statusCode: 400, code: 'invalid_cache_path' });
  }
  return { mp3Path, metaPath };
}

async function readCachedAudio(
  cacheKey: string,
  options: Pick<SpeechifyServiceOptions, 'cacheDir' | 'usePostgresOverride'> = {},
): Promise<{ audioBuffer: Buffer; meta: SpeechifyCacheMeta } | null> {
  const cacheDir = options.cacheDir ?? getDefaultCacheDir();
  const { mp3Path, metaPath } = resolveCachePaths(cacheDir, cacheKey);
  if (!fs.existsSync(mp3Path)) return null;
  const audioBuffer = fs.readFileSync(mp3Path);
  if (audioBuffer.length === 0) return null;

  let meta: SpeechifyCacheMeta | null = null;
  if (fs.existsSync(metaPath)) {
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as SpeechifyCacheMeta;
    } catch {
      meta = null;
    }
  }

  if (isPostgresEnabled(options.usePostgresOverride)) {
    try {
      const pool = getPool();
      await pool.query('UPDATE speechify_tts_cache SET last_used_at = now() WHERE cache_key = $1', [cacheKey]);
    } catch {
      // Non-fatal metadata touch
    }
  }

  return {
    audioBuffer,
    meta: meta ?? {
      cacheKey,
      voiceId: 'unknown',
      speed: SPEECHIFY_DEFAULT_SPEED,
      languageUsed: SPEECHIFY_PRIMARY_LANGUAGE,
      charCount: 0,
      audioFileName: path.basename(mp3Path),
      sizeBytes: audioBuffer.length,
      createdAt: new Date().toISOString(),
    },
  };
}

async function writeCachedAudio(
  cacheKey: string,
  audioBuffer: Buffer,
  meta: Omit<SpeechifyCacheMeta, 'audioFileName' | 'sizeBytes' | 'createdAt'>,
  options: Pick<SpeechifyServiceOptions, 'cacheDir' | 'usePostgresOverride'> = {},
): Promise<void> {
  const cacheDir = options.cacheDir ?? getDefaultCacheDir();
  const { mp3Path, metaPath } = resolveCachePaths(cacheDir, cacheKey);
  const fullMeta: SpeechifyCacheMeta = {
    ...meta,
    audioFileName: path.basename(mp3Path),
    sizeBytes: audioBuffer.length,
    createdAt: new Date().toISOString(),
  };
  writeAtomic(mp3Path, audioBuffer);
  writeAtomic(metaPath, JSON.stringify(fullMeta, null, 2));

  if (isPostgresEnabled(options.usePostgresOverride)) {
    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO speechify_tts_cache (
           cache_key, voice_id, speed, language_used, char_count, audio_file_name, size_bytes, created_at, last_used_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,now(),now())
         ON CONFLICT (cache_key) DO UPDATE SET last_used_at = now()`,
        [
          fullMeta.cacheKey,
          fullMeta.voiceId,
          fullMeta.speed,
          fullMeta.languageUsed,
          fullMeta.charCount,
          fullMeta.audioFileName,
          fullMeta.sizeBytes,
        ],
      );
    } catch {
      // Cache metadata table write failure should not discard valid generated MP3
    }
  }
}

// ------------------------------------------------------------------
// Speechify HTTP Client
// ------------------------------------------------------------------

function normalizeVoiceGender(raw: unknown): 'male' | 'female' | 'neutral' {
  const g = String(raw ?? '').trim().toLowerCase();
  if (g === 'male' || g === 'm' || g === 'boy' || g === 'man') return 'male';
  if (g === 'female' || g === 'f' || g === 'girl' || g === 'woman') return 'female';
  return 'neutral';
}

function extractBanglaLocale(voice: Record<string, unknown>): string | null {
  const direct = String(voice.locale ?? voice.language ?? '').trim();
  if (direct.toLowerCase().startsWith('bn')) return direct;

  if (Array.isArray(voice.models)) {
    for (const model of voice.models) {
      if (!model || typeof model !== 'object') continue;
      const languages = (model as Record<string, unknown>).languages;
      if (!Array.isArray(languages)) continue;
      for (const lang of languages) {
        if (!lang || typeof lang !== 'object') continue;
        const loc = String((lang as Record<string, unknown>).locale ?? '').trim();
        if (loc.toLowerCase().startsWith('bn')) return loc;
      }
    }
  }
  return null;
}

interface CachedSpeechifyVoiceEntry {
  cacheVersion: string;
  apiKeyHash: string;
  fetchedAtMs: number;
  statusCode: number;
  catalog: Array<{
    voice: SpeechifyBanglaVoice;
    bnLocale: string | null;
    locales: string[];
  }>;
}

const cachedVoicesByKey = new Map<string, CachedSpeechifyVoiceEntry>();

export function clearSpeechifyVoicesCache(): void {
  cachedVoicesByKey.clear();
}

export function getSpeechifyVoicesCacheKey(): string {
  return SPEECHIFY_VOICES_CACHE_KEY;
}

function extractAllLocales(voice: Record<string, unknown>): string[] {
  const found: string[] = [];
  const pushLoc = (raw: unknown) => {
    const val = String(raw ?? '').trim();
    if (val && !found.some((x) => x.toLowerCase() === val.toLowerCase())) {
      found.push(val);
    }
  };
  pushLoc(voice.locale);
  pushLoc(voice.language);
  if (Array.isArray(voice.models)) {
    for (const model of voice.models) {
      if (!model || typeof model !== 'object') continue;
      const languages = (model as Record<string, unknown>).languages;
      if (!Array.isArray(languages)) continue;
      for (const lang of languages) {
        if (!lang || typeof lang !== 'object') continue;
        pushLoc((lang as Record<string, unknown>).locale);
      }
    }
  }
  return found;
}

function hashApiKey(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey, 'utf-8').digest('hex');
}

function banglaLocaleRank(locale: string): number {
  const lower = locale.toLowerCase();
  if (lower.startsWith('bn-bd')) return 0;
  if (lower.startsWith('bn-in')) return 1;
  if (lower.startsWith('bn')) return 2;
  return 3;
}

export interface SplitBanglaVoicesResult {
  male: SpeechifyBanglaVoice[];
  female: SpeechifyBanglaVoice[];
  neutral: SpeechifyBanglaVoice[];
  voices: SpeechifyBanglaVoice[];
}

export function splitBanglaVoices(allVoices: SpeechifyBanglaVoice[]): SplitBanglaVoicesResult {
  const bnOnly = allVoices
    .filter((v) => v.locale.toLowerCase().startsWith('bn'))
    .sort((a, b) => banglaLocaleRank(a.locale) - banglaLocaleRank(b.locale));

  const male = bnOnly.filter((v) => v.gender === 'male');
  const female = bnOnly.filter((v) => v.gender === 'female');
  const neutral = bnOnly.filter((v) => v.gender !== 'male' && v.gender !== 'female');
  return {
    male,
    female,
    neutral,
    voices: [...male, ...female, ...neutral],
  };
}

type CatalogVoiceEntry = CachedSpeechifyVoiceEntry['catalog'][number];

function extractVoicesEnvelope(payload: unknown): {
  items: unknown[];
  hasMore: boolean;
  nextCursor: string | null;
} {
  if (Array.isArray(payload)) {
    return { items: payload, hasMore: false, nextCursor: null };
  }
  if (!payload || typeof payload !== 'object') {
    return { items: [], hasMore: false, nextCursor: null };
  }
  const rec = payload as Record<string, unknown>;
  const items = Array.isArray(rec.data)
    ? rec.data
    : Array.isArray(rec.voices)
      ? rec.voices
      : Array.isArray(rec.items)
        ? rec.items
        : [];
  const hasMore = rec.has_more === true;
  const rawCursor = rec.next_cursor;
  const nextCursor =
    typeof rawCursor === 'string' && rawCursor.trim().length > 0
      ? rawCursor.trim()
      : null;
  return { items, hasMore, nextCursor };
}

function buildSpeechifyVoicesUrl(localeFilter?: string, cursor?: string | null): string {
  const params = new URLSearchParams({
    type: SPEECHIFY_VOICES_TYPE,
    limit: String(SPEECHIFY_VOICES_PAGE_SIZE),
  });
  if (localeFilter) {
    params.set('locale', localeFilter);
  }
  if (cursor) {
    params.set('cursor', cursor);
  }
  return `${SPEECHIFY_API_BASE}/voices?${params.toString()}`;
}

function mergeVoiceIntoCatalog(
  byId: Map<string, CatalogVoiceEntry>,
  catalog: CatalogVoiceEntry[],
  rawItem: unknown,
): void {
  if (!rawItem || typeof rawItem !== 'object') return;
  const rec = rawItem as Record<string, unknown>;
  const id = String(rec.id ?? '').trim();
  if (!id) return;

  const locales = extractAllLocales(rec);
  const bnLocale = extractBanglaLocale(rec);
  const primaryLocale = bnLocale ?? extractVoicePrimaryLocale(rec);

  const existing = byId.get(id);
  if (existing) {
    for (const loc of locales) {
      if (!existing.locales.some((x) => x.toLowerCase() === loc.toLowerCase())) {
        existing.locales.push(loc);
      }
    }
    if (bnLocale) {
      if (
        !existing.bnLocale ||
        banglaLocaleRank(bnLocale) < banglaLocaleRank(existing.bnLocale)
      ) {
        existing.bnLocale = bnLocale;
        existing.voice.locale = bnLocale;
      }
    }
    return;
  }

  const entry: CatalogVoiceEntry = {
    voice: {
      id,
      display_name: String(rec.display_name ?? rec.displayName ?? rec.name ?? id).trim(),
      gender: normalizeVoiceGender(rec.gender),
      locale: primaryLocale,
    },
    bnLocale,
    locales,
  };
  byId.set(id, entry);
  catalog.push(entry);
}

async function fetchCursorPaginatedVoicesEndpoint(params: {
  apiKey: string;
  apiKeyOverride?: string;
  fetchImpl: typeof fetch;
  byId: Map<string, CatalogVoiceEntry>;
  catalog: CatalogVoiceEntry[];
  localeFilter?: string;
  nonFatalUnsupported?: boolean;
}): Promise<{ statusCode: number | null }> {
  const maxPages = 100;
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  let lastStatusCode: number | null = null;

  for (let page = 0; page < maxPages; page += 1) {
    const endpointUrl = buildSpeechifyVoicesUrl(params.localeFilter, cursor);
    let response: Response;
    try {
      response = await params.fetchImpl(endpointUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${params.apiKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      const errMsg = redactSpeechifySecretFull(
        err instanceof Error ? err.message : 'Network error',
        params.apiKeyOverride,
      );
      console.error('[speechify-call]', {
        endpoint: endpointUrl,
        method: 'GET',
        voice_id: null,
        language: params.localeFilter ?? 'all',
        model: null,
        statusCode: null,
        responseBody: errMsg,
      });
      if (params.nonFatalUnsupported) {
        return { statusCode: lastStatusCode };
      }
      throw new SpeechifyError(
        `Could not reach Speechify voice service: ${errMsg.slice(0, 320)}`,
        { statusCode: 502, code: 'speechify_network_error', retryable: true },
      );
    }

    lastStatusCode = response.status;
    const rawBodyText = await response.text().catch(() => '');
    console.info('[speechify-call]', {
      endpoint: endpointUrl,
      method: 'GET',
      voice_id: null,
      language: params.localeFilter ?? 'all',
      model: null,
      statusCode: response.status,
      responseBody: redactSpeechifySecret(rawBodyText || response.statusText, params.apiKeyOverride),
    });

    if (!response.ok) {
      if (params.nonFatalUnsupported && response.status !== 401 && response.status !== 403) {
        return { statusCode: response.status };
      }
      throw new SpeechifyError(
        `Speechify voices request failed (HTTP ${response.status}): ${redactSpeechifySecret(rawBodyText || response.statusText, params.apiKeyOverride)}`,
        {
          statusCode: response.status === 401 || response.status === 403 ? 502 : response.status,
          code: response.status === 401 || response.status === 403 ? 'speechify_auth_failed' : 'speechify_upstream_error',
          retryable: response.status >= 500 || response.status === 429,
        },
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBodyText);
    } catch {
      if (params.nonFatalUnsupported) {
        return { statusCode: response.status };
      }
      throw new SpeechifyError('Speechify returned an invalid JSON voice list.', {
        statusCode: 502,
        code: 'speechify_invalid_response',
        retryable: true,
      });
    }

    const { items, hasMore, nextCursor } = extractVoicesEnvelope(payload);
    for (const item of items) {
      mergeVoiceIntoCatalog(params.byId, params.catalog, item);
    }

    if (hasMore === true && nextCursor !== null) {
      if (seenCursors.has(nextCursor)) {
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
      continue;
    }
    break;
  }

  return { statusCode: lastStatusCode };
}

/**
 * Fetches all Speechify voices using cursor-based pagination (?type=shared&limit=200&cursor=...)
 * while has_more === true and next_cursor is non-null, runs direct Bangla locale queries ("bn",
 * then "bn-IN" and "bn-BD" if needed), merges and deduplicates by ID, and caches 24h under "voices_v2".
 */
async function fetchPaginatedSpeechifyCatalog(
  options: Pick<SpeechifyServiceOptions, 'apiKey' | 'fetchFn' | 'useVoicesCache' | 'nowFn'> & {
    forceRefresh?: boolean;
  } = {},
): Promise<{
  statusCode: number;
  catalog: CachedSpeechifyVoiceEntry['catalog'];
  fromCache: boolean;
}> {
  const apiKey = getSpeechifyApiKey(options.apiKey);
  if (!apiKey) {
    throw new SpeechifyError(
      'SPEECHIFY_API_KEY is not configured on the server. Add it in Render environment variables to enable native voices.',
      { statusCode: 503, code: 'speechify_not_configured', retryable: false },
    );
  }

  const nowMs = options.nowFn ? options.nowFn().getTime() : Date.now();
  const keyHash = hashApiKey(apiKey);
  const cacheEntryKey = `${SPEECHIFY_VOICES_CACHE_KEY}:${keyHash}`;
  const useCache =
    !options.forceRefresh &&
    (typeof options.useVoicesCache === 'boolean' ? options.useVoicesCache : !options.fetchFn);

  const cachedEntry = useCache ? cachedVoicesByKey.get(cacheEntryKey) : undefined;
  if (
    cachedEntry &&
    cachedEntry.cacheVersion === SPEECHIFY_VOICES_CACHE_KEY &&
    nowMs - cachedEntry.fetchedAtMs < SPEECHIFY_VOICES_CACHE_TTL_MS
  ) {
    return {
      statusCode: cachedEntry.statusCode,
      catalog: cachedEntry.catalog,
      fromCache: true,
    };
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const byId = new Map<string, CatalogVoiceEntry>();
  const catalog: CatalogVoiceEntry[] = [];

  // 1. Fetch complete shared catalog via cursor pagination
  const sharedRes = await fetchCursorPaginatedVoicesEndpoint({
    apiKey,
    apiKeyOverride: options.apiKey,
    fetchImpl,
    byId,
    catalog,
  });

  // 2. Direct Bangla locale query ("bn"), then "bn-IN" and "bn-BD" if either locale is not yet covered
  await fetchCursorPaginatedVoicesEndpoint({
    apiKey,
    apiKeyOverride: options.apiKey,
    fetchImpl,
    byId,
    catalog,
    localeFilter: 'bn',
    nonFatalUnsupported: true,
  });

  const hasBnIn = catalog.some((entry) => entry.bnLocale?.toLowerCase().startsWith('bn-in'));
  const hasBnBd = catalog.some((entry) => entry.bnLocale?.toLowerCase().startsWith('bn-bd'));

  if (!hasBnIn) {
    await fetchCursorPaginatedVoicesEndpoint({
      apiKey,
      apiKeyOverride: options.apiKey,
      fetchImpl,
      byId,
      catalog,
      localeFilter: 'bn-IN',
      nonFatalUnsupported: true,
    });
  }

  if (!hasBnBd) {
    await fetchCursorPaginatedVoicesEndpoint({
      apiKey,
      apiKeyOverride: options.apiKey,
      fetchImpl,
      byId,
      catalog,
      localeFilter: 'bn-BD',
      nonFatalUnsupported: true,
    });
  }

  const lastStatusCode = sharedRes.statusCode ?? 200;
  if (useCache) {
    cachedVoicesByKey.clear();
    cachedVoicesByKey.set(cacheEntryKey, {
      cacheVersion: SPEECHIFY_VOICES_CACHE_KEY,
      apiKeyHash: keyHash,
      fetchedAtMs: nowMs,
      statusCode: lastStatusCode,
      catalog,
    });
  }

  return { statusCode: lastStatusCode, catalog, fromCache: false };
}

export async function fetchSpeechifyVoicesForLanguage(
  languagePrefix = 'bn',
  options: SpeechifyServiceOptions = {},
): Promise<SpeechifyBanglaVoice[]> {
  const { catalog } = await fetchPaginatedSpeechifyCatalog(options);
  const targetLang = String(languagePrefix ?? 'bn').trim().toLowerCase().split('-')[0] || 'bn';
  const preferredLocale = String(languagePrefix ?? 'bn-BD').trim().toLowerCase();

  const voices: SpeechifyBanglaVoice[] = [];
  for (const item of catalog) {
    const matchedLocale =
      targetLang === 'bn'
        ? item.bnLocale
        : item.locales.find((loc) => loc.toLowerCase().startsWith(targetLang)) ?? null;
    if (!matchedLocale) continue;
    voices.push({
      ...item.voice,
      locale: matchedLocale,
    });
  }

  return voices.sort((a, b) => {
    if (targetLang === 'bn') {
      const rankDiff = banglaLocaleRank(a.locale) - banglaLocaleRank(b.locale);
      if (rankDiff !== 0) return rankDiff;
    } else {
      const aExact = a.locale.toLowerCase() === preferredLocale ? 0 : 1;
      const bExact = b.locale.toLowerCase() === preferredLocale ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
    }
    if (a.gender !== b.gender) return a.gender.localeCompare(b.gender);
    return a.display_name.localeCompare(b.display_name);
  });
}

export async function fetchSpeechifyBanglaVoices(
  options: SpeechifyServiceOptions = {},
): Promise<SpeechifyBanglaVoice[]> {
  return fetchSpeechifyVoicesForLanguage('bn-BD', options);
}

export async function fetchSpeechifyBanglaVoicesSplit(
  options: SpeechifyServiceOptions = {},
): Promise<SplitBanglaVoicesResult> {
  const bnVoices = await fetchSpeechifyVoicesForLanguage('bn-BD', options);
  return splitBanglaVoices(bnVoices);
}

function decodeBase64AudioData(raw: unknown): Buffer {
  if (typeof raw !== 'string') return Buffer.alloc(0);
  const trimmed = raw.trim();
  if (!trimmed) return Buffer.alloc(0);
  const cleaned = trimmed.replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, '').trim();
  if (!cleaned) return Buffer.alloc(0);
  return Buffer.from(cleaned, 'base64');
}

function extractVoicePrimaryLocale(voice: Record<string, unknown>): string {
  const direct = String(voice.locale ?? voice.language ?? '').trim();
  if (direct) return direct;
  if (Array.isArray(voice.models)) {
    for (const model of voice.models) {
      if (!model || typeof model !== 'object') continue;
      const languages = (model as Record<string, unknown>).languages;
      if (!Array.isArray(languages)) continue;
      for (const lang of languages) {
        if (!lang || typeof lang !== 'object') continue;
        const loc = String((lang as Record<string, unknown>).locale ?? '').trim();
        if (loc) return loc;
      }
    }
  }
  return 'unknown';
}

function localePriorityRank(locale: string): number {
  const l = locale.toLowerCase();
  if (l.startsWith('bn-bd')) return 0;
  if (l.startsWith('bn-in')) return 1;
  if (l.startsWith('bn')) return 2;
  if (l.startsWith('hi-in') || l.startsWith('hi')) return 3;
  if (l.startsWith('ur')) return 4;
  if (l.startsWith('en-in')) return 5;
  if (l.startsWith('ta') || l.startsWith('te') || l.startsWith('ml') || l.startsWith('mr') || l.startsWith('gu') || l.startsWith('pa')) return 6;
  if (l.startsWith('multi')) return 7;
  if (l.startsWith('en-us') || l.startsWith('en-gb') || l.startsWith('en')) return 8;
  return 9;
}

export async function fetchAllSpeechifyVoices(
  options: SpeechifyServiceOptions = {},
): Promise<SpeechifyBanglaVoice[]> {
  const { catalog } = await fetchPaginatedSpeechifyCatalog(options);
  return catalog
    .map((item) => ({ ...item.voice }))
    .sort((a, b) => {
      const rA = localePriorityRank(a.locale);
      const rB = localePriorityRank(b.locale);
      if (rA !== rB) return rA - rB;
      if (a.gender !== b.gender) return a.gender.localeCompare(b.gender);
      return a.display_name.localeCompare(b.display_name);
    });
}

let cachedWorkingFemaleBanglaVoices: { voices: Array<{ voiceId: string; locale: string }>; checkedAt: number } | null = null;
const WORKING_FEMALE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export function clearWorkingFemaleBanglaVoiceCache(): void {
  cachedWorkingFemaleBanglaVoices = null;
}

export interface SpeechifyFemaleProbeResult {
  voiceId: string;
  gender: 'male' | 'female' | 'neutral';
  locale: string;
  statusCode: number | null;
  ok: boolean;
  audioBytes: number;
  errorBody: string | null;
}

async function probeVoicesForBangla(params: {
  candidates: SpeechifyBanglaVoice[];
  apiKey: string;
  fetchImpl: typeof fetch;
  model: string;
  language: string;
  text?: string;
}): Promise<SpeechifyFemaleProbeResult[]> {
  const endpointUrl = `${SPEECHIFY_API_BASE}/audio/speech`;
  const phrase = params.text ?? 'আসসালামু আলাইকুম। আমি ঢাকা থেকে বলছি।';
  const results: SpeechifyFemaleProbeResult[] = [];

  for (const voice of params.candidates) {
    try {
      const res = await params.fetchImpl(endpointUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, audio/mpeg',
        },
        body: JSON.stringify({
          input: phrase,
          voice_id: voice.id,
          audio_format: 'mp3',
          language: params.language,
          model: params.model,
        }),
        signal: AbortSignal.timeout(25_000),
      });
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const redacted = redactSpeechifySecretFull(errText || res.statusText, params.apiKey);
        console.error('[speechify-call]', {
          endpoint: endpointUrl,
          method: 'POST',
          voice_id: voice.id,
          language: params.language,
          model: params.model,
          statusCode: res.status,
          responseBody: redacted,
        });
        results.push({
          voiceId: voice.id,
          gender: voice.gender,
          locale: voice.locale,
          statusCode: res.status,
          ok: false,
          audioBytes: 0,
          errorBody: redacted,
        });
        continue;
      }

      if (contentType.includes('audio/')) {
        const ab = await res.arrayBuffer();
        console.info('[speechify-call]', {
          endpoint: endpointUrl,
          method: 'POST',
          voice_id: voice.id,
          language: params.language,
          model: params.model,
          statusCode: res.status,
          contentType,
          responseBody: `<binary audio ${ab.byteLength} bytes>`,
        });
        results.push({
          voiceId: voice.id,
          gender: voice.gender,
          locale: voice.locale,
          statusCode: res.status,
          ok: ab.byteLength > 0,
          audioBytes: ab.byteLength,
          errorBody: ab.byteLength > 0 ? null : 'Empty binary audio response.',
        });
        continue;
      }

      const rawText = await res.text().catch(() => '');
      let json: Record<string, unknown> | null = null;
      try {
        json = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        json = null;
      }
      const audioBuf = decodeBase64AudioData(json?.audio_data);
      const ok = audioBuf.length > 0;
      console.info('[speechify-call]', {
        endpoint: endpointUrl,
        method: 'POST',
        voice_id: voice.id,
        language: params.language,
        model: params.model,
        statusCode: res.status,
        contentType,
        responseBody: ok
          ? JSON.stringify({ ...json, audio_data: `<base64 ${String(json?.audio_data ?? '').length} chars>` })
          : redactSpeechifySecretFull(rawText, params.apiKey),
      });
      results.push({
        voiceId: voice.id,
        gender: voice.gender,
        locale: voice.locale,
        statusCode: res.status,
        ok,
        audioBytes: audioBuf.length,
        errorBody: ok ? null : redactSpeechifySecretFull(rawText || 'Missing audio_data.', params.apiKey),
      });
    } catch (err) {
      const msg = redactSpeechifySecretFull(err instanceof Error ? err.message : 'Network error', params.apiKey);
      console.error('[speechify-call]', {
        endpoint: endpointUrl,
        method: 'POST',
        voice_id: voice.id,
        language: params.language,
        model: params.model,
        statusCode: null,
        responseBody: msg,
      });
      results.push({
        voiceId: voice.id,
        gender: voice.gender,
        locale: voice.locale,
        statusCode: null,
        ok: false,
        audioBytes: 0,
        errorBody: msg,
      });
    }
  }
  return results;
}

/**
 * Returns the tested Speechify male & female voice fallback pool so production can still
 * resolve verified voices without requiring /v1/voices catalog enumeration to succeed.
 */
export function buildSeededFallbackVoices(): SpeechifyBanglaVoice[] {
  return [
    {
      id: SPEECHIFY_MALE_FALLBACK_ID,
      display_name: SPEECHIFY_MALE_FALLBACK_ID,
      gender: 'male',
      locale: 'bn-IN',
    },
    ...SPEECHIFY_TESTED_FEMALE_FALLBACK_IDS.map((id) => ({
      id,
      display_name: id,
      gender: 'female' as const,
      locale: 'en-IN',
    })),
  ];
}

/**
 * Resolves the best Speechify voice for a character without ever failing for a missing gender voice:
 * - Male: prefers bn-BD male -> bn-* male -> any bn-* voice -> any male voice -> first voice.
 * - Female: prefers bn-BD female -> bn-* female -> tests up to 5 female voices across all locales
 *   speaking Bangla (caching the first working one) -> falls back to abhijit / bn-* voice with raised pitch (+2).
 */
export async function resolveSpeechifyVoiceForCharacter(params: {
  allVoices: SpeechifyBanglaVoice[];
  targetGender: 'male' | 'female';
  avoidVoiceIds?: string[];
  model?: string;
  language?: string;
  options?: Pick<SpeechifyServiceOptions, 'apiKey' | 'fetchFn'>;
}): Promise<{
  voiceId: string;
  locale: string;
  raisedPitchFallback: boolean;
  suggestedPitch: number;
  note: string | null;
}> {
  const { allVoices, targetGender } = params;
  const avoidList = params.avoidVoiceIds ?? [];
  const { male: bnMale, female: bnFemale, voices: bnSorted } = splitBanglaVoices(allVoices);

  if (targetGender === 'male') {
    const abhijitMatch = allVoices.find((v) => v.id.toLowerCase() === SPEECHIFY_MALE_FALLBACK_ID);
    const chosen =
      pickRoundRobinVoice(bnMale, avoidList) ??
      abhijitMatch ??
      pickRoundRobinVoice(bnSorted, avoidList) ??
      pickRoundRobinVoice(allVoices.filter((v) => v.gender === 'male'), avoidList) ??
      allVoices[0];
    if (!chosen) {
      return {
        voiceId: SPEECHIFY_MALE_FALLBACK_ID,
        locale: 'bn-IN',
        raisedPitchFallback: false,
        suggestedPitch: 0,
        note: `Using fallback male voice "${SPEECHIFY_MALE_FALLBACK_ID}".`,
      };
    }
    return {
      voiceId: chosen.id,
      locale: chosen.locale,
      raisedPitchFallback: false,
      suggestedPitch: 0,
      note: null,
    };
  }

  // Female character: prefer native Bangla female (bn-BD first, then bn-IN) with round-robin
  const chosenBnFemale = pickRoundRobinVoice(bnFemale, avoidList);
  if (chosenBnFemale) {
    return {
      voiceId: chosenBnFemale.id,
      locale: chosenBnFemale.locale,
      raisedPitchFallback: false,
      suggestedPitch: 0,
      note: null,
    };
  }

  // Bangla female list is empty after pagination: check tested fallback female voices
  // ['aaliya', 'aadhya', 'abirami', 'aesha', 'aishwarya'] in catalog first
  const testedFallbackInCatalog: SpeechifyBanglaVoice[] = [];
  for (const fallbackId of SPEECHIFY_TESTED_FEMALE_FALLBACK_IDS) {
    const found = allVoices.find((v) => v.id.toLowerCase() === fallbackId);
    if (found) testedFallbackInCatalog.push(found);
  }

  if (
    cachedWorkingFemaleBanglaVoices &&
    Date.now() - cachedWorkingFemaleBanglaVoices.checkedAt < WORKING_FEMALE_CACHE_TTL_MS &&
    cachedWorkingFemaleBanglaVoices.voices.length > 0
  ) {
    const pool: SpeechifyBanglaVoice[] = cachedWorkingFemaleBanglaVoices.voices
      .filter(
        (cw) =>
          allVoices.some((v) => v.id === cw.voiceId) ||
          (SPEECHIFY_TESTED_FEMALE_FALLBACK_IDS as readonly string[]).includes(cw.voiceId.toLowerCase()),
      )
      .map((cw) => ({
        id: cw.voiceId,
        display_name: cw.voiceId,
        gender: 'female',
        locale: cw.locale,
      }));
    const picked = pickRoundRobinVoice(pool, avoidList);
    if (picked) {
      return {
        voiceId: picked.id,
        locale: picked.locale,
        raisedPitchFallback: false,
        suggestedPitch: 0,
        note: `Using tested female voice "${picked.id}" (${picked.locale}) for Bangla.`,
      };
    }
  }

  const catalogFemaleCandidates =
    testedFallbackInCatalog.length > 0
      ? testedFallbackInCatalog
      : allVoices
          .filter((v) => v.gender === 'female')
          .sort((a, b) => localePriorityRank(a.locale) - localePriorityRank(b.locale))
          .slice(0, 5);

  const probeCandidates: SpeechifyBanglaVoice[] =
    catalogFemaleCandidates.length > 0
      ? catalogFemaleCandidates
      : SPEECHIFY_TESTED_FEMALE_FALLBACK_IDS.map((id) => ({
          id,
          display_name: id,
          gender: 'female',
          locale: 'en-IN',
        }));

  const apiKey = getSpeechifyApiKey(params.options?.apiKey);
  if (probeCandidates.length > 0 && apiKey) {
    const probeResults = await probeVoicesForBangla({
      candidates: probeCandidates,
      apiKey,
      fetchImpl: params.options?.fetchFn ?? fetch,
      model: params.model || SPEECHIFY_MODEL_ID,
      language: params.language || SPEECHIFY_PRIMARY_LANGUAGE,
    });
    const workingList = probeResults.filter((r) => r.ok);
    if (workingList.length > 0) {
      cachedWorkingFemaleBanglaVoices = {
        voices: workingList.map((w) => ({ voiceId: w.voiceId, locale: w.locale })),
        checkedAt: Date.now(),
      };
      const workingPool: SpeechifyBanglaVoice[] = workingList.map((w) => ({
        id: w.voiceId,
        display_name: w.voiceId,
        gender: 'female',
        locale: w.locale,
      }));
      const working = pickRoundRobinVoice(workingPool, avoidList) ?? workingPool[0];
      console.warn(
        `[voice-fallback] No female bn* voice available. Using verified female voice "${working.id}" (${working.locale}) for Bangla.`,
      );
      return {
        voiceId: working.id,
        locale: working.locale,
        raisedPitchFallback: false,
        suggestedPitch: 0,
        note: `No female bn voice available; using verified female voice "${working.id}" (${working.locale}).`,
      };
    }
  } else if (testedFallbackInCatalog.length > 0) {
    const picked = pickRoundRobinVoice(testedFallbackInCatalog, avoidList) ?? testedFallbackInCatalog[0];
    return {
      voiceId: picked.id,
      locale: picked.locale,
      raisedPitchFallback: false,
      suggestedPitch: 0,
      note: `No female bn voice available; using tested fallback female voice "${picked.id}".`,
    };
  }

  // Ultimate fallback: never fail whole job for missing gender voice -> use abhijit / bn voice with raised pitch
  const abhijitOrBn =
    bnSorted.find((v) => v.id.toLowerCase().includes(SPEECHIFY_MALE_FALLBACK_ID)) ??
    bnSorted[0] ??
    allVoices.find((v) => v.id.toLowerCase().includes(SPEECHIFY_MALE_FALLBACK_ID)) ??
    allVoices[0];
  if (!abhijitOrBn) {
    return {
      voiceId: SPEECHIFY_MALE_FALLBACK_ID,
      locale: 'bn-IN',
      raisedPitchFallback: true,
      suggestedPitch: 2,
      note: `No female voice found; falling back to "${SPEECHIFY_MALE_FALLBACK_ID}" with raised pitch (+2).`,
    };
  }
  console.warn(
    `[voice-fallback] No working female voice found for Bangla. Falling back to "${abhijitOrBn.id}" (${abhijitOrBn.locale}) with raised pitch (+2) for girl character.`,
  );
  return {
    voiceId: abhijitOrBn.id,
    locale: abhijitOrBn.locale,
    raisedPitchFallback: true,
    suggestedPitch: 2,
    note: `No working female voice found for Bangla; using "${abhijitOrBn.id}" with raised pitch (+2).`,
  };
}

type SpeechifyRawRequestResult =
  | {
      ok: true;
      audioBuffer: Buffer;
      statusCode: number;
      responseTimeMs: number;
      contentType: string;
    }
  | {
      ok: false;
      statusCode: number;
      upstreamStatus: number | null;
      code: string;
      retryable: boolean;
      responseTimeMs: number;
      error: string;
    };

async function performSpeechifyAudioSpeechRequest(params: {
  input: string;
  voiceId: string;
  language: string;
  model: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  logTag?: '[speechify-call]' | '[speechify-test]';
}): Promise<SpeechifyRawRequestResult> {
  const endpointUrl = `${SPEECHIFY_API_BASE}/audio/speech`;
  const model = (params.model ?? '').trim() || SPEECHIFY_MODEL_ID;
  const language = (params.language ?? '').trim() || SPEECHIFY_PRIMARY_LANGUAGE;
  const voiceId = (params.voiceId ?? '').trim();
  const logTag = params.logTag ?? '[speechify-call]';
  const startedAt = Date.now();

  let response: Response;
  try {
    response = await params.fetchImpl(endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, audio/mpeg',
      },
      body: JSON.stringify({
        input: params.input,
        voice_id: voiceId,
        audio_format: 'mp3',
        language,
        model,
      }),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (err) {
    const responseTimeMs = Math.max(1, Date.now() - startedAt);
    const errMsg = redactSpeechifySecretFull(
      err instanceof Error ? err.message : 'Network error',
      params.apiKey,
    );
    console.error(logTag, {
      endpoint: endpointUrl,
      method: 'POST',
      voice_id: voiceId,
      language,
      model,
      statusCode: null,
      responseTimeMs,
      responseBody: errMsg,
    });
    return {
      ok: false,
      statusCode: 502,
      upstreamStatus: null,
      code: 'speechify_network_error',
      retryable: true,
      responseTimeMs,
      error: errMsg,
    };
  }

  const responseTimeMs = Math.max(1, Date.now() - startedAt);
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

  if (!response.ok) {
    const rawErr = await response.text().catch(() => '');
    const redactedFull = redactSpeechifySecretFull(rawErr || response.statusText, params.apiKey);
    console.error(logTag, {
      endpoint: endpointUrl,
      method: 'POST',
      voice_id: voiceId,
      language,
      model,
      statusCode: response.status,
      responseTimeMs,
      contentType,
      responseBody: redactedFull,
    });
    return {
      ok: false,
      statusCode:
        response.status >= 400 && response.status < 500
          ? response.status === 401 || response.status === 403
            ? 502
            : response.status
          : 502,
      upstreamStatus: response.status,
      code:
        response.status === 429
          ? 'speechify_rate_limited'
          : response.status === 401 || response.status === 403
            ? 'speechify_auth_failed'
            : 'speechify_upstream_error',
      retryable: response.status >= 500 || response.status === 429,
      responseTimeMs,
      error: redactedFull,
    };
  }

  if (contentType.includes('audio/')) {
    const ab = await response.arrayBuffer();
    const buf = Buffer.from(ab);
    console.info(logTag, {
      endpoint: endpointUrl,
      method: 'POST',
      voice_id: voiceId,
      language,
      model,
      statusCode: response.status,
      responseTimeMs,
      contentType,
      responseBody: `<binary audio ${buf.length} bytes>`,
    });
    if (buf.length === 0) {
      return {
        ok: false,
        statusCode: 502,
        upstreamStatus: response.status,
        code: 'speechify_empty_audio',
        retryable: true,
        responseTimeMs,
        error: 'Speechify returned empty audio bytes.',
      };
    }
    return {
      ok: true,
      audioBuffer: buf,
      statusCode: response.status,
      responseTimeMs,
      contentType: contentType || 'audio/mpeg',
    };
  }

  const rawText = await response.text().catch(() => '');
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    json = null;
  }
  const hasAudioData = typeof json?.audio_data === 'string' && json.audio_data.trim().length > 0;
  const loggedBody = hasAudioData
    ? JSON.stringify({
        ...json,
        audio_data: `<base64 ${String(json?.audio_data).trim().length} chars>`,
      })
    : redactSpeechifySecretFull(rawText || 'Speechify response did not include audio_data.', params.apiKey);
  if (hasAudioData) {
    console.info(logTag, {
      endpoint: endpointUrl,
      method: 'POST',
      voice_id: voiceId,
      language,
      model,
      statusCode: response.status,
      responseTimeMs,
      contentType,
      responseBody: loggedBody,
    });
  } else {
    console.error(logTag, {
      endpoint: endpointUrl,
      method: 'POST',
      voice_id: voiceId,
      language,
      model,
      statusCode: response.status,
      responseTimeMs,
      contentType,
      responseBody: loggedBody,
    });
  }

  if (!hasAudioData) {
    return {
      ok: false,
      statusCode: 502,
      upstreamStatus: response.status,
      code: 'speechify_invalid_audio_response',
      retryable: true,
      responseTimeMs,
      error: redactSpeechifySecretFull(
        rawText || 'Speechify response did not include audio_data.',
        params.apiKey,
      ),
    };
  }

  const audioBuffer = decodeBase64AudioData(json?.audio_data);
  if (audioBuffer.length === 0) {
    return {
      ok: false,
      statusCode: 502,
      upstreamStatus: response.status,
      code: 'speechify_invalid_audio_response',
      retryable: true,
      responseTimeMs,
      error: 'Speechify returned empty base64 audio.',
    };
  }
  return {
    ok: true,
    audioBuffer,
    statusCode: response.status,
    responseTimeMs,
    contentType: 'audio/mpeg',
  };
}

async function callSpeechifySpeechChunk(params: {
  chunk: string;
  voiceId: string;
  language: string;
  model?: string;
  apiKey: string;
  fetchImpl: typeof fetch;
}): Promise<Buffer> {
  const result = await performSpeechifyAudioSpeechRequest({
    input: params.chunk,
    voiceId: params.voiceId,
    language: params.language,
    model: (params.model ?? '').trim() || SPEECHIFY_MODEL_ID,
    apiKey: params.apiKey,
    fetchImpl: params.fetchImpl,
    logTag: '[speechify-call]',
  });
  if (result.ok) {
    return result.audioBuffer;
  }
  if (result.upstreamStatus !== null) {
    throw new SpeechifyError(
      `Speechify speech synthesis failed (HTTP ${result.upstreamStatus}, language=${params.language}): ${result.error.slice(0, 320)}`,
      {
        statusCode: result.statusCode,
        code: result.code,
        retryable: result.retryable,
      },
    );
  }
  throw new SpeechifyError(
    `Speechify network error (language=${params.language}): ${result.error.slice(0, 320)}`,
    {
      statusCode: result.statusCode,
      code: result.code,
      retryable: result.retryable,
    },
  );
}

export interface SynthesizeSpeechifyResult {
  audioBuffer: Buffer;
  contentType: 'audio/mpeg';
  cached: boolean;
  voiceId: string;
  speed: number;
  pitch: number;
  languageUsed: string;
  modelUsed: string;
  chunkCount: number;
  normalizedText: string;
  cacheKey: string;
  usage: SpeechifyUsageStatus;
}

export async function synthesizeWithSpeechify(
  input: {
    text: string;
    voiceId: string;
    speed?: number;
    pitch?: number;
    model?: string;
    language?: string;
  },
  options: SpeechifyServiceOptions = {},
): Promise<SynthesizeSpeechifyResult> {
  const voiceId = String(input.voiceId ?? '').trim();
  if (!voiceId) {
    throw new SpeechifyError('A Bangla voiceId is required for synthesis.', {
      statusCode: 400,
      code: 'missing_voice_id',
      retryable: false,
    });
  }

  let dictEntries = options.pronunciationEntries;
  if (!dictEntries) {
    try {
      dictEntries = await listPronunciationEntries({
        filePath: options.pronunciationFilePath,
        usePostgresOverride: options.usePostgresOverride,
      });
    } catch {
      dictEntries = [];
    }
  }

  const normalizedText = normalizeBangladeshiBangla(input.text, dictEntries);
  if (!normalizedText) {
    throw new SpeechifyError('Dialogue text cannot be empty.', {
      statusCode: 400,
      code: 'empty_text',
      retryable: false,
    });
  }

  const speed = clampSpeechifySpeed(input.speed);
  const pitch = clampSpeechifyPitch(input.pitch);
  const requestedModel = String(input.model ?? '').trim() || SPEECHIFY_MODEL_ID;
  const requestedLanguage = String(input.language ?? '').trim() || SPEECHIFY_PRIMARY_LANGUAGE;
  const cacheKey = computeSpeechifyCacheKey(
    normalizedText,
    voiceId,
    speed,
    pitch,
    requestedModel,
    requestedLanguage,
  );

  // 1. Check cache before checking API key or incrementing usage
  const cached = await readCachedAudio(cacheKey, options);
  if (cached) {
    const usage = await recordSpeechifyUsageDelta(
      { charactersAdded: 0, requestsAdded: 0, cacheHitsAdded: 1 },
      options,
    );
    return {
      audioBuffer: cached.audioBuffer,
      contentType: 'audio/mpeg',
      cached: true,
      voiceId,
      speed,
      pitch,
      languageUsed: cached.meta.languageUsed || requestedLanguage,
      modelUsed: requestedModel,
      chunkCount: Math.max(1, splitBanglaTextIntoChunks(normalizedText, SPEECHIFY_MAX_CHUNK_CHARS).length),
      normalizedText,
      cacheKey,
      usage,
    };
  }

  // 2. Verify Speechify API key is configured server-side
  const apiKey = getSpeechifyApiKey(options.apiKey);
  if (!apiKey) {
    throw new SpeechifyError(
      'SPEECHIFY_API_KEY is not configured on the server. Add it in Render environment variables and retry.',
      { statusCode: 503, code: 'speechify_not_configured', retryable: false },
    );
  }

  // 3. Enforce monthly character usage guard (warn at 300k, block at 330k)
  const currentUsage = await getSpeechifyUsageStatus(options);
  const charCount = normalizedText.length;
  if (currentUsage.charactersUsed >= SPEECHIFY_MONTHLY_LIMIT_CHARS || currentUsage.charactersUsed + charCount > SPEECHIFY_MONTHLY_LIMIT_CHARS) {
    throw new SpeechifyError(
      `Speechify monthly limit reached (${currentUsage.charactersUsed.toLocaleString()} / ${SPEECHIFY_MONTHLY_LIMIT_CHARS.toLocaleString()} characters). Generation is blocked until next UTC month.`,
      {
        statusCode: 429,
        code: 'speechify_monthly_limit_exceeded',
        retryable: false,
        usage: { ...currentUsage, blocked: true, warning: true },
      },
    );
  }

  // 4. Split text into <=400-char chunks at । ? ! boundaries
  const chunks = splitBanglaTextIntoChunks(normalizedText, SPEECHIFY_MAX_CHUNK_CHARS)
    .map((c) => c.trim())
    .filter(Boolean);
  if (chunks.length === 0) {
    throw new SpeechifyError('Dialogue text cannot be empty.', {
      statusCode: 400,
      code: 'empty_text',
      retryable: false,
    });
  }
  const fetchImpl = options.fetchFn ?? fetch;
  const audioChunks: Buffer[] = [];
  let languageUsed = requestedLanguage;

  for (const chunk of chunks) {
    let chunkBuf: Buffer;
    try {
      chunkBuf = await callSpeechifySpeechChunk({
        chunk,
        voiceId,
        language: requestedLanguage,
        model: requestedModel,
        apiKey,
        fetchImpl,
      });
      languageUsed = requestedLanguage;
    } catch (firstErr) {
      if (requestedLanguage !== SPEECHIFY_PRIMARY_LANGUAGE) {
        throw firstErr;
      }
      // Retry ONCE with fallback language "bn" when "bn-BD" returns an error
      try {
        chunkBuf = await callSpeechifySpeechChunk({
          chunk,
          voiceId,
          language: SPEECHIFY_FALLBACK_LANGUAGE,
          model: requestedModel,
          apiKey,
          fetchImpl,
        });
        languageUsed = SPEECHIFY_FALLBACK_LANGUAGE;
      } catch (fallbackErr) {
        if (fallbackErr instanceof SpeechifyError) throw fallbackErr;
        throw firstErr instanceof SpeechifyError
          ? firstErr
          : new SpeechifyError(
              `Speechify synthesis failed: ${redactSpeechifySecret(fallbackErr instanceof Error ? fallbackErr.message : 'Unknown error', options.apiKey)}`,
              { statusCode: 502, code: 'speechify_upstream_error', retryable: true },
            );
      }
    }
    audioChunks.push(chunkBuf);
  }

  const joined = concatenateMp3Buffers(audioChunks);

  // 5. Persist cache + record monthly character usage
  await writeCachedAudio(
    cacheKey,
    joined,
    {
      cacheKey,
      voiceId,
      speed,
      languageUsed,
      charCount,
    },
    options,
  );
  const usage = await recordSpeechifyUsageDelta(
    { charactersAdded: charCount, requestsAdded: chunks.length, cacheHitsAdded: 0 },
    options,
  );

  return {
    audioBuffer: joined,
    contentType: 'audio/mpeg',
    cached: false,
    voiceId,
    speed,
    pitch,
    languageUsed,
    modelUsed: requestedModel,
    chunkCount: chunks.length,
    normalizedText,
    cacheKey,
    usage,
  };
}

/**
 * Lightweight readiness check for Speechify Bangla TTS (does not consume synthesis quota).
 */
export async function checkSpeechifyHealth(
  options: Pick<SpeechifyServiceOptions, 'apiKey' | 'usageFilePath' | 'usePostgresOverride' | 'nowFn'> = {},
): Promise<{ configured: boolean; healthy: boolean; blocked: boolean; reason: string | null }> {
  const configured = isSpeechifyConfigured(options.apiKey);
  if (!configured) {
    return {
      configured: false,
      healthy: false,
      blocked: false,
      reason: 'SPEECHIFY_API_KEY is not configured.',
    };
  }
  try {
    const usage = await getSpeechifyUsageStatus(options);
    if (usage.blocked) {
      return {
        configured: true,
        healthy: false,
        blocked: true,
        reason: 'Monthly Speechify character limit reached.',
      };
    }
    return { configured: true, healthy: true, blocked: false, reason: null };
  } catch (err) {
    return {
      configured: true,
      healthy: false,
      blocked: false,
      reason: redactSpeechifySecret(err instanceof Error ? err.message : 'Unable to check Speechify usage.', options.apiKey),
    };
  }
}

/**
 * Converts Speechify MP3 audio into a normalized 24 kHz mono PCM16 WAV buffer
 * so downstream lip-sync, timing, and FFmpeg assembly work identically to Mithi WAVs.
 */
export async function convertMp3BufferToWav(
  mp3Buffer: Buffer,
  options: { pitchSemitones?: number } = {},
): Promise<{
  wavBuffer: Buffer;
  sampleRate: number;
  channels: number;
  durationSeconds: number;
}> {
  if (mp3Buffer.length === 0) {
    throw new SpeechifyError('Cannot convert empty MP3 buffer to WAV.', {
      statusCode: 502,
      code: 'speechify_empty_audio',
      retryable: true,
    });
  }

  // If a test or upstream already returned a valid WAV buffer, reuse it directly.
  if (
    mp3Buffer.length >= 44 &&
    mp3Buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    mp3Buffer.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    const metrics = inspectWavBuffer(mp3Buffer);
    if (
      metrics.durationSeconds > 0.05 &&
      metrics.sampleRate > 0 &&
      (metrics.peakAmplitude > 0.0002 || metrics.rmsAmplitude > 0.00005)
    ) {
      return {
        wavBuffer: mp3Buffer,
        sampleRate: metrics.sampleRate || 24000,
        channels: metrics.channels || 1,
        durationSeconds: metrics.durationSeconds,
      };
    }
    throw new SpeechifyError('Speechify returned empty or silent WAV audio.', {
      statusCode: 502,
      code: 'speechify_invalid_audio_response',
      retryable: true,
    });
  }

  const pitchSemitones =
    typeof options.pitchSemitones === 'number' && Number.isFinite(options.pitchSemitones)
      ? Math.max(-4, Math.min(4, options.pitchSemitones))
      : 0;
  const ffmpegArgs = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    '',
  ];
  const token = `${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
  const tmpMp3 = path.join(os.tmpdir(), `ff_sp_${token}.mp3`);
  const tmpWav = path.join(os.tmpdir(), `ff_sp_${token}.wav`);
  ffmpegArgs[5] = tmpMp3;
  if (Math.abs(pitchSemitones) >= 0.25) {
    const ratio = Math.pow(2, pitchSemitones / 12);
    const inv = Math.max(0.5, Math.min(2, 1 / ratio));
    // Resample to 24kHz BEFORE asetrate so MP3s at 44.1kHz/48kHz/22.05kHz pitch-shift accurately without slowing/distorting.
    ffmpegArgs.push(
      '-af',
      `aresample=24000,asetrate=24000*${ratio.toFixed(4)},aresample=24000,atempo=${inv.toFixed(4)}`,
    );
  }
  ffmpegArgs.push('-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', tmpWav);

  try {
    fs.writeFileSync(tmpMp3, mp3Buffer);
    await execFileAsync('ffmpeg', ffmpegArgs, { timeout: 30_000, maxBuffer: 2 * 1024 * 1024 });
    const wavBuffer = fs.readFileSync(tmpWav);
    const metrics = inspectWavBuffer(wavBuffer);
    if (
      metrics.durationSeconds <= 0.02 ||
      metrics.sampleRate <= 0 ||
      (metrics.peakAmplitude <= 0.0002 && metrics.rmsAmplitude <= 0.00005)
    ) {
      throw new SpeechifyError('Converted WAV audio is invalid or empty.', {
        statusCode: 502,
        code: 'speechify_invalid_audio_response',
        retryable: true,
      });
    }
    return {
      wavBuffer,
      sampleRate: metrics.sampleRate || 24000,
      channels: metrics.channels || 1,
      durationSeconds: metrics.durationSeconds,
    };
  } catch (err) {
    if (err instanceof SpeechifyError) throw err;
    throw new SpeechifyError(
      `Failed to convert Speechify MP3 to WAV: ${err instanceof Error ? err.message : 'FFmpeg error'}`,
      { statusCode: 502, code: 'speechify_conversion_failed', retryable: true },
    );
  } finally {
    for (const f of [tmpMp3, tmpWav]) {
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }
}

// ------------------------------------------------------------------
// Admin Debug Probe (GET /api/debug/speechify)
// ------------------------------------------------------------------

export interface SpeechifyDebugSynthesisAttempt {
  attempt: number;
  endpoint: string;
  voiceId: string;
  language: string;
  model: string | null;
  statusCode: number | null;
  ok: boolean;
  contentType: string | null;
  audioBytes: number;
  errorBody: string | null;
}

export interface SpeechifyDebugReport {
  checkedAt: string;
  apiKeyConfigured: boolean;
  apiKeyLength: number;
  voicesEndpoint: string;
  voicesStatusCode: number | null;
  totalVoiceCount: number;
  countsByLocale: Record<string, number>;
  allVoices: Array<{ id: string; display_name: string; gender: 'male' | 'female' | 'neutral'; locale: string }>;
  bnVoiceCount: number;
  banglaMaleCount: number;
  banglaFemaleCount: number;
  banglaMaleVoices: SpeechifyBanglaVoice[];
  banglaFemaleVoices: SpeechifyBanglaVoice[];
  sampleBnVoices: Array<{ id: string; gender: 'male' | 'female' | 'neutral'; locale: string }>;
  voicesErrorBody: string | null;
  testPhrase: string;
  testSynthesis: SpeechifyDebugSynthesisAttempt | null;
  synthesisAttempts: SpeechifyDebugSynthesisAttempt[];
  femaleBanglaProbe: SpeechifyFemaleProbeResult[];
  workingFemaleBanglaVoices: string[];
}

export async function runSpeechifyDebugCheck(
  options: Pick<SpeechifyServiceOptions, 'apiKey' | 'fetchFn'> = {},
): Promise<SpeechifyDebugReport> {
  const checkedAt = new Date().toISOString();
  const apiKey = getSpeechifyApiKey(options.apiKey);
  const apiKeyConfigured = apiKey.length > 0;
  const apiKeyLength = apiKey.length;
  const voicesEndpoint = `${SPEECHIFY_API_BASE}/voices?type=${SPEECHIFY_VOICES_TYPE}&limit=${SPEECHIFY_VOICES_PAGE_SIZE}`;
  const speechEndpoint = `${SPEECHIFY_API_BASE}/audio/speech`;
  const testPhrase = 'আসসালামু আলাইকুম';

  const baseReport: SpeechifyDebugReport = {
    checkedAt,
    apiKeyConfigured,
    apiKeyLength,
    voicesEndpoint,
    voicesStatusCode: null,
    totalVoiceCount: 0,
    countsByLocale: {},
    allVoices: [],
    bnVoiceCount: 0,
    banglaMaleCount: 0,
    banglaFemaleCount: 0,
    banglaMaleVoices: [],
    banglaFemaleVoices: [],
    sampleBnVoices: [],
    voicesErrorBody: null,
    testPhrase,
    testSynthesis: null,
    synthesisAttempts: [],
    femaleBanglaProbe: [],
    workingFemaleBanglaVoices: [],
  };

  if (!apiKeyConfigured) {
    baseReport.voicesErrorBody = 'SPEECHIFY_API_KEY is not configured.';
    console.warn('[speechify-debug]', {
      endpoint: voicesEndpoint,
      apiKeyConfigured: false,
      apiKeyLength: 0,
      statusCode: null,
      responseBody: baseReport.voicesErrorBody,
    });
    return baseReport;
  }

  const fetchImpl = options.fetchFn ?? fetch;
  let catalogResult: Awaited<ReturnType<typeof fetchPaginatedSpeechifyCatalog>>;
  try {
    catalogResult = await fetchPaginatedSpeechifyCatalog({
      apiKey,
      fetchFn: fetchImpl,
      forceRefresh: true,
    });
    baseReport.voicesStatusCode = catalogResult.statusCode;
  } catch (err) {
    if (err instanceof SpeechifyError) {
      baseReport.voicesStatusCode = err.statusCode === 502 && err.code === 'speechify_network_error' ? null : err.statusCode;
      baseReport.voicesErrorBody = err.message;
    } else {
      baseReport.voicesErrorBody = redactSpeechifySecretFull(
        err instanceof Error ? err.message : 'Network error',
        apiKey,
      );
    }
    return baseReport;
  }

  const allVoices: SpeechifyBanglaVoice[] = [];
  const bnVoices: Array<{ id: string; gender: 'male' | 'female' | 'neutral'; locale: string }> = [];
  const countsByLocale: Record<string, number> = {};
  for (const item of catalogResult.catalog) {
    allVoices.push(item.voice);
    countsByLocale[item.voice.locale] = (countsByLocale[item.voice.locale] ?? 0) + 1;
    if (item.bnLocale) {
      bnVoices.push({
        id: item.voice.id,
        gender: item.voice.gender,
        locale: item.bnLocale,
      });
    }
  }

  const split = splitBanglaVoices(allVoices);
  baseReport.totalVoiceCount = allVoices.length;
  baseReport.countsByLocale = countsByLocale;
  baseReport.allVoices = allVoices;
  baseReport.bnVoiceCount = bnVoices.length;
  baseReport.banglaMaleCount = split.male.length;
  baseReport.banglaFemaleCount = split.female.length;
  baseReport.banglaMaleVoices = split.male;
  baseReport.banglaFemaleVoices = split.female;
  baseReport.sampleBnVoices = bnVoices.slice(0, 3);

  // Test synthesis with up to 5 female voices from any locale speaking Bangla
  const femaleCandidates = allVoices
    .filter((v) => v.gender === 'female')
    .sort((a, b) => localePriorityRank(a.locale) - localePriorityRank(b.locale))
    .slice(0, 5);
  if (femaleCandidates.length > 0) {
    const probeResults = await probeVoicesForBangla({
      candidates: femaleCandidates,
      apiKey,
      fetchImpl,
      model: SPEECHIFY_MODEL_ID,
      language: SPEECHIFY_PRIMARY_LANGUAGE,
      text: 'আসসালামু আলাইকুম। আমি ঢাকা থেকে বলছি।',
    });
    baseReport.femaleBanglaProbe = probeResults;
    baseReport.workingFemaleBanglaVoices = probeResults.filter((r) => r.ok).map((r) => r.voiceId);
  }

  const firstVoiceId = bnVoices[0]?.id;
  if (!firstVoiceId) {
    baseReport.voicesErrorBody = 'No bn voices returned by Speechify /voices.';
    return baseReport;
  }

  const attemptPlans: Array<{ language: string; model: string | null }> = [
    { language: 'bn-BD', model: SPEECHIFY_MODEL_ID },
    { language: 'bn', model: SPEECHIFY_MODEL_ID },
    { language: 'bn', model: null },
  ];

  for (let i = 0; i < attemptPlans.length; i++) {
    const plan = attemptPlans[i];
    const reqBody: Record<string, unknown> = {
      input: testPhrase,
      voice_id: firstVoiceId,
      audio_format: 'mp3',
      language: plan.language,
    };
    if (plan.model !== null) {
      reqBody.model = plan.model;
    }

    let synthRes: Response;
    try {
      synthRes = await fetchImpl(speechEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, audio/mpeg',
        },
        body: JSON.stringify(reqBody),
        signal: AbortSignal.timeout(45_000),
      });
    } catch (err) {
      const msg = redactSpeechifySecretFull(err instanceof Error ? err.message : 'Network error', apiKey);
      console.error('[speechify-call]', {
        endpoint: speechEndpoint,
        method: 'POST',
        voice_id: firstVoiceId,
        language: plan.language,
        model: plan.model,
        statusCode: null,
        responseBody: msg,
      });
      baseReport.synthesisAttempts.push({
        attempt: i + 1,
        endpoint: speechEndpoint,
        voiceId: firstVoiceId,
        language: plan.language,
        model: plan.model,
        statusCode: null,
        ok: false,
        contentType: null,
        audioBytes: 0,
        errorBody: msg,
      });
      continue;
    }

    const contentType = synthRes.headers.get('content-type') ?? null;
    if (!synthRes.ok) {
      const errText = await synthRes.text().catch(() => '');
      const redactedErr = redactSpeechifySecretFull(errText || synthRes.statusText, apiKey);
      console.error('[speechify-call]', {
        endpoint: speechEndpoint,
        method: 'POST',
        voice_id: firstVoiceId,
        language: plan.language,
        model: plan.model,
        statusCode: synthRes.status,
        contentType,
        responseBody: redactedErr,
      });
      baseReport.synthesisAttempts.push({
        attempt: i + 1,
        endpoint: speechEndpoint,
        voiceId: firstVoiceId,
        language: plan.language,
        model: plan.model,
        statusCode: synthRes.status,
        ok: false,
        contentType,
        audioBytes: 0,
        errorBody: redactedErr,
      });
      continue;
    }

    if ((contentType ?? '').toLowerCase().includes('audio/')) {
      const ab = await synthRes.arrayBuffer();
      const byteLen = ab.byteLength;
      console.info('[speechify-call]', {
        endpoint: speechEndpoint,
        method: 'POST',
        voice_id: firstVoiceId,
        language: plan.language,
        model: plan.model,
        statusCode: synthRes.status,
        contentType,
        responseBody: `<binary audio ${byteLen} bytes>`,
      });
      const ok = byteLen > 0;
      baseReport.synthesisAttempts.push({
        attempt: i + 1,
        endpoint: speechEndpoint,
        voiceId: firstVoiceId,
        language: plan.language,
        model: plan.model,
        statusCode: synthRes.status,
        ok,
        contentType,
        audioBytes: byteLen,
        errorBody: ok ? null : 'Empty binary audio response.',
      });
      if (ok) break;
      continue;
    }

    const rawText = await synthRes.text().catch(() => '');
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      json = null;
    }
    const audioData = typeof json?.audio_data === 'string' ? json.audio_data.trim() : '';
    const audioBytes = decodeBase64AudioData(audioData).length;
    const ok = audioBytes > 0;
    console.info('[speechify-call]', {
      endpoint: speechEndpoint,
      method: 'POST',
      voice_id: firstVoiceId,
      language: plan.language,
      model: plan.model,
      statusCode: synthRes.status,
      contentType,
      responseBody: ok
        ? JSON.stringify({ ...json, audio_data: `<base64 ${audioData.length} chars>` })
        : redactSpeechifySecretFull(rawText, apiKey),
    });
    baseReport.synthesisAttempts.push({
      attempt: i + 1,
      endpoint: speechEndpoint,
      voiceId: firstVoiceId,
      language: plan.language,
      model: plan.model,
      statusCode: synthRes.status,
      ok,
      contentType,
      audioBytes,
      errorBody: ok ? null : redactSpeechifySecretFull(rawText || 'Missing audio_data in response.', apiKey),
    });
    if (ok) break;
  }

  baseReport.testSynthesis =
    baseReport.synthesisAttempts.find((a) => a.ok) ??
    baseReport.synthesisAttempts[0] ??
    null;

  return baseReport;
}

// ------------------------------------------------------------------
// Direct Speechify Test Call (POST /api/tts/test)
// ------------------------------------------------------------------

export type SpeechifyDirectTestResult =
  | {
      ok: true;
      providerUsed: 'speechify';
      model: string;
      voiceId: string;
      language: string;
      statusCode: number;
      responseTimeMs: number;
      contentType: 'audio/mpeg';
      audioBuffer: Buffer;
    }
  | {
      ok: false;
      providerUsed: 'speechify';
      model: string;
      voiceId: string;
      language: string;
      statusCode: number;
      responseTimeMs: number;
      error: string;
    };

export async function runSpeechifyDirectTest(
  input: {
    text: string;
    voiceId: string;
    language: string;
    model: string;
  },
  options: Pick<SpeechifyServiceOptions, 'apiKey' | 'fetchFn'> = {},
): Promise<SpeechifyDirectTestResult> {
  const startedAt = Date.now();
  const endpointUrl = `${SPEECHIFY_API_BASE}/audio/speech`;
  const model = String(input.model ?? '').trim() || SPEECHIFY_MODEL_ID;
  const language = String(input.language ?? '').trim() || SPEECHIFY_PRIMARY_LANGUAGE;
  const voiceId = String(input.voiceId ?? '').trim();
  const text = String(input.text ?? '').trim();
  const apiKey = getSpeechifyApiKey(options.apiKey);

  if (!apiKey) {
    const responseTimeMs = Math.max(1, Date.now() - startedAt);
    const error = 'SPEECHIFY_API_KEY is not configured on the server.';
    console.error('[speechify-test]', {
      endpoint: endpointUrl,
      method: 'POST',
      voice_id: voiceId,
      language,
      model,
      statusCode: 503,
      responseTimeMs,
      responseBody: error,
    });
    return { ok: false, providerUsed: 'speechify', model, voiceId, language, statusCode: 503, responseTimeMs, error };
  }

  if (!voiceId) {
    const responseTimeMs = Math.max(1, Date.now() - startedAt);
    return {
      ok: false,
      providerUsed: 'speechify',
      model,
      voiceId,
      language,
      statusCode: 400,
      responseTimeMs,
      error: 'voiceId is required.',
    };
  }

  if (!text) {
    const responseTimeMs = Math.max(1, Date.now() - startedAt);
    return {
      ok: false,
      providerUsed: 'speechify',
      model,
      voiceId,
      language,
      statusCode: 400,
      responseTimeMs,
      error: 'text is required.',
    };
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const result = await performSpeechifyAudioSpeechRequest({
    input: text,
    voiceId,
    language,
    model,
    apiKey,
    fetchImpl,
    logTag: '[speechify-test]',
  });
  const totalResponseTimeMs = Math.max(1, Date.now() - startedAt);
  if (!result.ok) {
    return {
      ok: false,
      providerUsed: 'speechify',
      model,
      voiceId,
      language,
      statusCode: result.upstreamStatus ?? result.statusCode,
      responseTimeMs: totalResponseTimeMs,
      error: result.error,
    };
  }
  return {
    ok: true,
    providerUsed: 'speechify',
    model,
    voiceId,
    language,
    statusCode: result.statusCode,
    responseTimeMs: totalResponseTimeMs,
    contentType: 'audio/mpeg',
    audioBuffer: result.audioBuffer,
  };
}
