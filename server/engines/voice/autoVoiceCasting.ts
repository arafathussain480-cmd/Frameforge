import type { CharacterGender, CharacterImmutableTraits } from '../cinematic/characterStore.ts';
import type { CinematicCharacterSheet } from '../cinematic/types.ts';
import {
  SPEECHIFY_MALE_FALLBACK_ID,
  SPEECHIFY_TESTED_FEMALE_FALLBACK_IDS,
  clampSpeechifyPitch,
  clampSpeechifySpeed,
  inferCharacterGender,
  type SpeechifyBanglaVoice,
} from './speechifyTts.ts';

export type CharacterRole = 'hero' | 'villain' | 'mother' | 'child' | 'narrator';
export type TopicEmotion = 'sad' | 'funny' | 'islamic_calm' | 'horror' | 'neutral';
export type AgeGroup = 'child' | 'young_adult' | 'adult' | 'elderly';

export interface VoiceCastingMetadata {
  autoAssigned: boolean;
  manualOverride: boolean;
  language: string;
  storyTopic: string;
  role: CharacterRole;
  topicEmotion: TopicEmotion;
  inferredGender: 'male' | 'female';
  inferredAgeGroup: AgeGroup;
  speed: number;
  pitch: number;
  reason: string;
  castedAt: string;
}

export interface AutoVoiceCastInput {
  storyTopic?: string | null;
  language?: string | null;
  gender?: CharacterGender | string | null;
  age?: string | null;
  role?: CharacterRole | string | null;
  name?: string | null;
  legacyVoiceId?: CinematicCharacterSheet['voiceId'] | string | null;
  immutableTraits?: Partial<CharacterImmutableTraits> | null;
  availableVoices?: SpeechifyBanglaVoice[];
  avoidVoiceIds?: string[];
}

export interface AutoVoiceCastingResult {
  voiceId: CinematicCharacterSheet['voiceId'];
  speechifyVoiceId: string | null;
  speechifySpeed: number;
  speechifyPitch: number;
  gender: CharacterGender;
  role: CharacterRole;
  language: string;
  storyTopic: string;
  topicEmotion: TopicEmotion;
  casting: VoiceCastingMetadata;
}

export const TOPIC_EMOTION_PRESETS: Record<
  TopicEmotion,
  { speed: number; pitch: number; label: string }
> = {
  sad: { speed: 0.9, pitch: -0.5, label: 'Sad' },
  funny: { speed: 1.0, pitch: 0.6, label: 'Funny' },
  islamic_calm: { speed: 0.92, pitch: -0.3, label: 'Islamic Calm' },
  horror: { speed: 0.88, pitch: -1.2, label: 'Horror' },
  neutral: { speed: 0.95, pitch: 0, label: 'Balanced' },
};

const ROLE_PITCH_OFFSETS: Record<CharacterRole, number> = {
  hero: 0,
  villain: -1.0,
  mother: 0.2,
  child: 1.4,
  narrator: -0.4,
};

const BN_TO_ASCII_DIGITS: Record<string, string> = {
  '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4',
  '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9',
};

const EMOTION_KEYWORDS: Record<Exclude<TopicEmotion, 'neutral'>, string[]> = {
  horror: [
    'horror', 'scary', 'ghost', 'haunted', 'demon', 'creepy', 'thriller', 'nightmare', 'spooky', 'terror', 'monster', 'graveyard',
    'ভুত', 'ভূত', 'ভয়ের', 'ভয়', 'ভয়ংকর', 'ভৌতিক', 'অন্ধকার', 'আতঙ্ক', 'রহস্য', 'প্রেত', 'কবরস্থান', 'জিন',
  ],
  islamic_calm: [
    'islamic', 'islam', 'muslim', 'quran', 'hadith', 'dua', 'ramadan', 'namaz', 'salah', 'masjid', 'mosque', 'prophet', 'allah', 'moral', 'calm', 'peaceful', 'spiritual', 'nasheed',
    'ইসলামিক', 'ইসলাম', 'কোরআন', 'কুরআন', 'হাদিস', 'দোয়া', 'দোয়া', 'রমজান', 'নামাজ', 'মসজিদ', 'নবী', 'আল্লাহ', 'শান্ত', 'নৈতিক', 'শিক্ষামূলক', 'ওয়াজ',
  ],
  sad: [
    'sad', 'tragic', 'grief', 'cry', 'crying', 'emotional', 'heartbreak', 'lonely', 'loss', 'funeral', 'orphan', 'tear', 'melancholy', 'sorrow',
    'দুঃখ', 'দুঃখের', 'কষ্ট', 'বেদনা', 'কান্না', 'মর্মান্তিক', 'বিরহ', 'এতিম', 'অশ্রু', 'বিদায়', 'শোক', 'একা',
  ],
  funny: [
    'funny', 'comedy', 'comic', 'hilarious', 'humor', 'humour', 'joke', 'laugh', 'silly', 'goofy', 'parody', 'prank', 'fun',
    'হাসি', 'হাসির', 'মজার', 'কমেডি', 'রসিক', 'ঠাট্টা', 'কৌতুক', 'দুষ্টুমি', 'আনন্দ',
  ],
};

export function normalizeLanguageCode(raw?: string | null): string {
  const cleaned = String(raw ?? '').trim().toLowerCase();
  if (!cleaned) return 'bn-BD';
  if (cleaned === 'bn' || cleaned === 'bn-bd' || cleaned === 'bangla' || cleaned === 'bengali') {
    return 'bn-BD';
  }
  if (cleaned.startsWith('bn-')) {
    return `bn-${cleaned.slice(3).toUpperCase()}`;
  }
  if (cleaned === 'en' || cleaned === 'en-us' || cleaned === 'english') {
    return 'en-US';
  }
  if (cleaned === 'en-gb') return 'en-GB';
  if (cleaned.includes('-')) {
    const [lang, region] = cleaned.split('-', 2);
    return `${lang}-${region.toUpperCase()}`;
  }
  return cleaned;
}

export function detectTopicEmotion(storyTopic?: string | null): TopicEmotion {
  const haystack = String(storyTopic ?? '').trim().toLowerCase();
  if (!haystack) return 'neutral';

  const order: Array<Exclude<TopicEmotion, 'neutral'>> = [
    'horror',
    'islamic_calm',
    'sad',
    'funny',
  ];
  let bestEmotion: TopicEmotion = 'neutral';
  let bestScore = 0;

  for (const emotion of order) {
    let score = 0;
    for (const kw of EMOTION_KEYWORDS[emotion]) {
      if (haystack.includes(kw)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestEmotion = emotion;
    }
  }
  return bestEmotion;
}

export function normalizeCharacterRole(
  rawRole?: string | null,
  contextText?: string | null,
): CharacterRole {
  const direct = String(rawRole ?? '').trim().toLowerCase();
  if (direct === 'hero' || direct === 'villain' || direct === 'mother' || direct === 'child' || direct === 'narrator') {
    return direct;
  }

  const hay = `${direct} ${contextText ?? ''}`.toLowerCase();
  if (/\b(narrator|storyteller|voiceover)\b|কথক|বর্ণনাকারী/.test(hay)) return 'narrator';
  if (/\b(villain|antagonist|evil|monster|demon|boss|enemy)\b|ভিলেন|খলনায়ক|দুষ্ট|রাক্ষস|শত্রু/.test(hay)) return 'villain';
  if (/\b(mother|mom|mama|amma)\b|মা|আম্মু|জননী/.test(hay)) return 'mother';
  if (/\b(child|kid|baby|toddler|boy|girl|little|son|daughter|student)\b|শিশু|বাচ্চা|খোকা|খুকি|বালক|বালিকা/.test(hay)) return 'child';
  return 'hero';
}

export function detectAgeGroup(
  rawAge?: string | null,
  role?: CharacterRole,
): AgeGroup {
  if (role === 'child') return 'child';
  const text = String(rawAge ?? '').trim().toLowerCase();
  const normalized = text.replace(/[০-৯]/g, (d) => BN_TO_ASCII_DIGITS[d] ?? d);

  const numMatch = normalized.match(/\b(\d{1,3})\b/);
  if (numMatch) {
    const years = Number(numMatch[1]);
    if (Number.isFinite(years)) {
      if (years < 14) return 'child';
      if (years < 25) return 'young_adult';
      if (years < 60) return 'adult';
      return 'elderly';
    }
  }

  if (/\b(child|kid|baby|toddler|infant|preteen|tween|schoolboy|schoolgirl)\b|শিশু|বাচ্চা|খোকা|খুকি|বালক|বালিকা/.test(normalized)) {
    return 'child';
  }
  if (/\b(old|elderly|senior|grandma|grandmother|grandpa|grandfather|aged|70s|80s|60s)\b|বৃদ্ধ|বুড়ো|দাদা|দাদি|নানা|নানি/.test(normalized)) {
    return 'elderly';
  }
  if (/\b(teen|teenager|young|youth|college|20s)\b|তরুণ|যুবক|যুবতী|কিশোর|কিশোরী/.test(normalized)) {
    return 'young_adult';
  }
  if (role === 'mother') return 'adult';
  return 'adult';
}

function selectLegacyFallbackVoice(
  role: CharacterRole,
  gender: 'male' | 'female',
): CinematicCharacterSheet['voiceId'] {
  if (role === 'narrator') return gender === 'male' ? 'Charon' : 'Zephyr';
  if (role === 'villain') return gender === 'male' ? 'Fenrir' : 'Kore';
  if (role === 'child') return gender === 'male' ? 'Puck' : 'Zephyr';
  if (role === 'mother') return 'Kore';
  return gender === 'male' ? 'Puck' : 'Kore';
}

function pickRoundRobinPool(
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

function selectNativeVoiceForLanguageAndGender(
  voices: SpeechifyBanglaVoice[],
  language: string,
  targetGender: 'male' | 'female',
  avoidVoiceIds: string[] = [],
): SpeechifyBanglaVoice | null {
  if (voices.length === 0) return null;
  const langLower = language.toLowerCase();
  const baseLang = langLower.split('-')[0];

  if (baseLang === 'bn') {
    const bnVoices = voices
      .filter((v) => v.locale.toLowerCase().startsWith('bn'))
      .sort((a, b) => {
        const aRank = a.locale.toLowerCase().startsWith('bn-bd') ? 0 : a.locale.toLowerCase().startsWith('bn-in') ? 1 : 2;
        const bRank = b.locale.toLowerCase().startsWith('bn-bd') ? 0 : b.locale.toLowerCase().startsWith('bn-in') ? 1 : 2;
        return aRank - bRank;
      });

    const bnGenderPool = bnVoices.filter((v) => v.gender === targetGender);
    if (bnGenderPool.length > 0) {
      return pickRoundRobinPool(bnGenderPool, avoidVoiceIds);
    }

    if (targetGender === 'female') {
      const testedInCatalog: SpeechifyBanglaVoice[] = [];
      for (const fallbackId of SPEECHIFY_TESTED_FEMALE_FALLBACK_IDS) {
        const match = voices.find((v) => v.id.toLowerCase() === fallbackId);
        if (match) testedInCatalog.push(match);
      }
      if (testedInCatalog.length > 0) {
        return pickRoundRobinPool(testedInCatalog, avoidVoiceIds);
      }
      const anyFemale = voices.filter((v) => v.gender === 'female');
      if (anyFemale.length > 0) {
        return pickRoundRobinPool(anyFemale, avoidVoiceIds);
      }
      const syntheticFallbacks: SpeechifyBanglaVoice[] = SPEECHIFY_TESTED_FEMALE_FALLBACK_IDS.map((id) => ({
        id,
        display_name: id,
        gender: 'female',
        locale: 'en-IN',
      }));
      return pickRoundRobinPool(syntheticFallbacks, avoidVoiceIds);
    }

    const abhijitMatch = voices.find((v) => v.id.toLowerCase() === SPEECHIFY_MALE_FALLBACK_ID);
    if (abhijitMatch) return abhijitMatch;
    return (
      pickRoundRobinPool(bnVoices, avoidVoiceIds) ??
      pickRoundRobinPool(voices.filter((v) => v.gender === 'male'), avoidVoiceIds) ?? {
        id: SPEECHIFY_MALE_FALLBACK_ID,
        display_name: SPEECHIFY_MALE_FALLBACK_ID,
        gender: 'male',
        locale: 'bn-IN',
      }
    );
  }

  const exactLocale = voices.filter((v) => v.locale.toLowerCase() === langLower);
  const sameLang = voices.filter((v) => v.locale.toLowerCase().startsWith(baseLang));

  return (
    pickRoundRobinPool(exactLocale.filter((v) => v.gender === targetGender), avoidVoiceIds) ??
    pickRoundRobinPool(sameLang.filter((v) => v.gender === targetGender), avoidVoiceIds) ??
    pickRoundRobinPool(exactLocale, avoidVoiceIds) ??
    pickRoundRobinPool(sameLang, avoidVoiceIds) ??
    pickRoundRobinPool(voices.filter((v) => v.gender === targetGender), avoidVoiceIds) ??
    pickRoundRobinPool(voices, avoidVoiceIds)
  );
}

/**
 * Analyzes story topic, language, character gender, age, and role to auto-select
 * the best native voice, speed, and pitch while keeping voice casting deterministic
 * and consistent across all scenes.
 */
export function computeAutoVoiceCasting(input: AutoVoiceCastInput): AutoVoiceCastingResult {
  const language = normalizeLanguageCode(input.language);
  const storyTopic = String(input.storyTopic ?? '').trim().slice(0, 240);
  const contextText = [
    input.name ?? '',
    input.immutableTraits?.canonicalAppearance ?? '',
    input.immutableTraits?.ageAppearance ?? '',
    input.immutableTraits?.visualFeatures ?? '',
  ].join(' ');

  const role = normalizeCharacterRole(input.role, contextText);
  const topicEmotion = detectTopicEmotion(storyTopic);

  let inferredGender: 'male' | 'female';
  const explicitGender = String(input.gender ?? '').trim().toLowerCase();
  if (explicitGender === 'boy' || explicitGender === 'male') {
    inferredGender = 'male';
  } else if (explicitGender === 'girl' || explicitGender === 'female') {
    inferredGender = 'female';
  } else if (role === 'mother') {
    inferredGender = 'female';
  } else {
    inferredGender = inferCharacterGender({
      gender: input.gender,
      name: input.name,
      voiceId: input.legacyVoiceId,
      immutableTraits: input.immutableTraits,
    });
  }

  const ageText = (input.age ?? input.immutableTraits?.ageAppearance ?? '').trim();
  const inferredAgeGroup = detectAgeGroup(ageText, role);

  // Speed & pitch preset strictly driven by topic emotion, refined by role & age
  const preset = TOPIC_EMOTION_PRESETS[topicEmotion];
  let speed = preset.speed;
  let pitch = preset.pitch + ROLE_PITCH_OFFSETS[role];

  if (inferredAgeGroup === 'child' && role !== 'child') {
    pitch += 1.0;
  } else if (inferredAgeGroup === 'elderly') {
    pitch -= 0.6;
    speed -= 0.03;
  }

  const clampedSpeed = clampSpeechifySpeed(speed);
  const clampedPitch = clampSpeechifyPitch(pitch);
  const legacyVoice = selectLegacyFallbackVoice(role, inferredGender);
  const matchedNative = selectNativeVoiceForLanguageAndGender(
    input.availableVoices ?? [],
    language,
    inferredGender,
    input.avoidVoiceIds ?? [],
  );

  const normalizedGender: CharacterGender =
    inferredAgeGroup === 'child'
      ? inferredGender === 'male'
        ? 'boy'
        : 'girl'
      : inferredGender;

  const reasonParts = [
    `Cast as ${normalizedGender} ${role}`,
    `(${inferredAgeGroup.replace('_', ' ')})`,
    `for ${preset.label.toLowerCase()} ${storyTopic ? `"${storyTopic.slice(0, 48)}"` : 'story'}`,
    `[${language}]`,
    `— ${clampedSpeed.toFixed(2)}x, pitch ${clampedPitch >= 0 ? '+' : ''}${clampedPitch.toFixed(2)}st`,
  ];
  if (matchedNative) {
    reasonParts.push(`· voice: ${matchedNative.display_name}`);
  }

  return {
    voiceId: legacyVoice,
    speechifyVoiceId: matchedNative?.id ?? null,
    speechifySpeed: clampedSpeed,
    speechifyPitch: clampedPitch,
    gender: normalizedGender,
    role,
    language,
    storyTopic,
    topicEmotion,
    casting: {
      autoAssigned: true,
      manualOverride: false,
      language,
      storyTopic,
      role,
      topicEmotion,
      inferredGender,
      inferredAgeGroup,
      speed: clampedSpeed,
      pitch: clampedPitch,
      reason: reasonParts.join(' '),
      castedAt: new Date().toISOString(),
    },
  };
}
