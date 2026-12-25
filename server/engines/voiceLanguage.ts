import type { TtsModelId } from './cartoon2d/audioEngine.ts';
import type { VoiceId } from './cartoon2d/types.ts';

export type SupportedVoiceLanguage = 'bn-BD' | 'en-US';
export type ProductionEngineMode = '2d_cartoon' | 'realistic_cinematic';

export const DEFAULT_CARTOON_LANGUAGE: SupportedVoiceLanguage = 'bn-BD';
export const DEFAULT_CINEMATIC_LANGUAGE: SupportedVoiceLanguage = 'en-US';
export const DEFAULT_NARRATOR_VOICE: VoiceId = 'Charon';

export const DEFAULT_VOICE_LANGUAGE_BY_MODE: Record<ProductionEngineMode, SupportedVoiceLanguage> = {
  '2d_cartoon': DEFAULT_CARTOON_LANGUAGE,
  realistic_cinematic: DEFAULT_CINEMATIC_LANGUAGE,
};

export interface VoiceLanguageMeta {
  code: SupportedVoiceLanguage;
  label: string;
  nativeLabel: string;
  shortLabel: string;
}

export const SUPPORTED_VOICE_LANGUAGES: VoiceLanguageMeta[] = [
  {
    code: 'bn-BD',
    label: 'Bangla (বাংলা)',
    nativeLabel: 'বাংলা',
    shortLabel: 'Bangla',
  },
  {
    code: 'en-US',
    label: 'English',
    nativeLabel: 'English',
    shortLabel: 'English',
  },
];

export type VoiceDeliveryEmotion =
  | 'normal'
  | 'funny'
  | 'sad'
  | 'surprise'
  | 'whisper'
  | 'anger'
  | 'emotional'
  | 'narration';

export interface VoiceDeliveryProfile {
  id: VoiceDeliveryEmotion;
  label: string;
  speechMetadataStyle: string;
  pauseAfterMs: number;
  allowVocalBurstTag: '<laugh>' | '<gasp>' | null;
  note: string;
}

export const ENGLISH_DELIVERY_PROFILES: VoiceDeliveryProfile[] = [
  {
    id: 'normal',
    label: 'Natural Conversational',
    speechMetadataStyle:
      'Natural conversational English (en-US), clear pronunciation, balanced steady speaking pace',
    pauseAfterMs: 300,
    allowVocalBurstTag: null,
    note: 'Default everyday English dialogue delivery.',
  },
  {
    id: 'narration',
    label: 'Cinematic Storyteller',
    speechMetadataStyle:
      'Warm, grounded English (en-US) cinematic narrator, rich storytelling cadence with natural breath pauses',
    pauseAfterMs: 460,
    allowVocalBurstTag: null,
    note: 'Distinct narrator voiceover pacing for storytelling.',
  },
  {
    id: 'funny',
    label: 'Light / Playful Humor',
    speechMetadataStyle:
      'Lighthearted, playful English (en-US), upbeat timing with natural warmth',
    pauseAfterMs: 320,
    allowVocalBurstTag: '<laugh>',
    note: 'Optional <laugh> burst only on gemini-3.8-flash-tts when dialogue explicitly calls for laughter.',
  },
  {
    id: 'sad',
    label: 'Quiet / Melancholic',
    speechMetadataStyle:
      'Soft, subdued, empathetic English (en-US), slower reflective cadence with gentle breath pauses',
    pauseAfterMs: 580,
    allowVocalBurstTag: null,
    note: 'Never inserts laughter or upbeat inflection.',
  },
  {
    id: 'surprise',
    label: 'Surprised / Startled',
    speechMetadataStyle:
      'Alert, genuinely surprised English (en-US), brief rising inflection without exaggeration',
    pauseAfterMs: 340,
    allowVocalBurstTag: '<gasp>',
    note: 'Optional <gasp> burst only on gemini-3.8-flash-tts when dialogue indicates shock.',
  },
  {
    id: 'whisper',
    label: 'Low / Hushed Whisper',
    speechMetadataStyle:
      'Quiet, hushed, intimate English (en-US), soft close-mic whisper tone and deliberate spacing',
    pauseAfterMs: 500,
    allowVocalBurstTag: null,
    note: 'Suitable for suspense, secrets, or night scenes.',
  },
  {
    id: 'anger',
    label: 'Tense / Firm Anger',
    speechMetadataStyle:
      'Firm, intense, controlled angry English (en-US), crisp articulation without shouting or clipping',
    pauseAfterMs: 280,
    allowVocalBurstTag: null,
    note: 'Peak limiter guards against clipping.',
  },
  {
    id: 'emotional',
    label: 'Deeply Emotional',
    speechMetadataStyle:
      'Heartfelt, expressive English (en-US), sincere warmth with natural pauses where fitting',
    pauseAfterMs: 540,
    allowVocalBurstTag: null,
    note: 'Used for climactic confessions or reunions.',
  },
];

export const BANGLA_VOICE_PROFILES: VoiceDeliveryProfile[] = [
  {
    id: 'normal',
    label: 'Natural Conversational',
    speechMetadataStyle:
      'Natural conversational Bangladeshi Bangla (bn-BD), clear pronunciation, balanced steady pace',
    pauseAfterMs: 320,
    allowVocalBurstTag: null,
    note: 'Default everyday dialogue delivery.',
  },
  {
    id: 'narration',
    label: 'Cinematic Storyteller',
    speechMetadataStyle:
      'Warm, grounded Bangladeshi Bangla (bn-BD) cinematic narrator, rich storytelling cadence with natural pauses',
    pauseAfterMs: 480,
    allowVocalBurstTag: null,
    note: 'Distinct narrator voiceover pacing for storytelling.',
  },
  {
    id: 'funny',
    label: 'Light / Playful Humor',
    speechMetadataStyle:
      'Lighthearted, playful Bangladeshi Bangla (bn-BD), slightly upbeat timing with natural smiling warmth',
    pauseAfterMs: 340,
    allowVocalBurstTag: '<laugh>',
    note: 'Optional <laugh> burst only on gemini-3.8-flash-tts when text explicitly expresses laughter.',
  },
  {
    id: 'sad',
    label: 'Quiet / Melancholic',
    speechMetadataStyle:
      'Soft, subdued, empathetic Bangladeshi Bangla (bn-BD), slower reflective cadence with gentle breath pauses',
    pauseAfterMs: 600,
    allowVocalBurstTag: null,
    note: 'Never inserts laughter or upbeat inflection.',
  },
  {
    id: 'surprise',
    label: 'Surprised / Startled',
    speechMetadataStyle:
      'Alert, genuinely surprised Bangladeshi Bangla (bn-BD), brief rising inflection without exaggeration',
    pauseAfterMs: 360,
    allowVocalBurstTag: '<gasp>',
    note: 'Optional <gasp> burst only on gemini-3.8-flash-tts when text indicates shock.',
  },
  {
    id: 'whisper',
    label: 'Low / Hushed Whisper',
    speechMetadataStyle:
      'Quiet, hushed, intimate Bangladeshi Bangla (bn-BD), soft close-mic whisper tone and deliberate spacing',
    pauseAfterMs: 520,
    allowVocalBurstTag: null,
    note: 'Suitable for suspense, secrets, or night scenes.',
  },
  {
    id: 'anger',
    label: 'Tense / Firm Anger',
    speechMetadataStyle:
      'Firm, intense, controlled angry Bangladeshi Bangla (bn-BD), crisp articulation without clipping or shouting',
    pauseAfterMs: 280,
    allowVocalBurstTag: null,
    note: 'Peak limiter guards against clipping.',
  },
  {
    id: 'emotional',
    label: 'Deeply Emotional',
    speechMetadataStyle:
      'Heartfelt, expressive Bangladeshi Bangla (bn-BD), sincere warmth with natural trembling pauses where fitting',
    pauseAfterMs: 560,
    allowVocalBurstTag: null,
    note: 'Used for climactic confessions or reunions.',
  },
];

const ENGLISH_PROFILE_MAP = new Map(ENGLISH_DELIVERY_PROFILES.map((p) => [p.id, p]));
const BANGLA_PROFILE_MAP = new Map(BANGLA_VOICE_PROFILES.map((p) => [p.id, p]));

export function getDefaultVoiceLanguage(mode: ProductionEngineMode): SupportedVoiceLanguage {
  return DEFAULT_VOICE_LANGUAGE_BY_MODE[mode];
}

export function normalizeVoiceLanguage(
  raw: string | null | undefined,
  mode: ProductionEngineMode = 'realistic_cinematic',
): SupportedVoiceLanguage {
  const cleaned = (raw ?? '').trim().toLowerCase();
  if (!cleaned) return getDefaultVoiceLanguage(mode);
  if (cleaned === 'en' || cleaned === 'en-us' || cleaned === 'en_us' || cleaned === 'english') {
    return 'en-US';
  }
  if (
    cleaned === 'bn' ||
    cleaned === 'bn-bd' ||
    cleaned === 'bn_bd' ||
    cleaned === 'bangla' ||
    cleaned === 'bengali'
  ) {
    return 'bn-BD';
  }
  return getDefaultVoiceLanguage(mode);
}

export function getVoiceLanguageMeta(language: SupportedVoiceLanguage): VoiceLanguageMeta {
  return SUPPORTED_VOICE_LANGUAGES.find((l) => l.code === language) ?? SUPPORTED_VOICE_LANGUAGES[1];
}

export function listSupportedVoiceLanguages(): VoiceLanguageMeta[] {
  return SUPPORTED_VOICE_LANGUAGES;
}

export function getDeliveryProfilesForLanguage(
  language: SupportedVoiceLanguage,
): VoiceDeliveryProfile[] {
  return language === 'bn-BD' ? BANGLA_VOICE_PROFILES : ENGLISH_DELIVERY_PROFILES;
}

export function getDeliveryProfileForLanguage(
  language: SupportedVoiceLanguage,
  emotion: VoiceDeliveryEmotion,
): VoiceDeliveryProfile {
  const map = language === 'bn-BD' ? BANGLA_PROFILE_MAP : ENGLISH_PROFILE_MAP;
  const fallback = language === 'bn-BD' ? BANGLA_VOICE_PROFILES[0] : ENGLISH_DELIVERY_PROFILES[0];
  return map.get(emotion) ?? fallback;
}

/**
 * Generates clear, unambiguous language instructions for Gemini script planning.
 * Ensures English scripts are written natively in English (never word-for-word Bangla
 * translations) and Bangla scripts preserve natural Bangladeshi Bangla expression.
 */
export function buildScriptLanguageInstruction(
  language: SupportedVoiceLanguage,
  mode: ProductionEngineMode,
): string {
  if (language === 'en-US') {
    if (mode === '2d_cartoon') {
      return [
        'VOICE & SCRIPT LANGUAGE: English (en-US).',
        'Write the episode title, synopsis, story arc, narration, EVERY character dialogue line, and subtitle text natively in natural, conversational English.',
        'Do NOT translate word-for-word from Bangla and do NOT mix Bangla words into English lines unless the user prompt explicitly asks for a proper noun.',
        'Keep character voiceStyle descriptions in English and tailored to distinct English vocal personalities.',
      ].join(' ');
    }
    return [
      'VOICE & SCRIPT LANGUAGE: English (en-US).',
      'Write all narration and character dialogue lines (dialogueText) natively in natural, cinematic English.',
      'Do NOT switch to Bangla unless the user prompt explicitly quotes a specific Bangla proper noun.',
      'Keep visual prompts in English and ensure dialogue pacing suits natural spoken English.',
    ].join(' ');
  }

  // bn-BD
  if (mode === '2d_cartoon') {
    return [
      'VOICE & SCRIPT LANGUAGE: Bangla (bn-BD / বাংলা).',
      'Write all narration, EVERY character dialogue line, and subtitle text in natural, idiomatic Bangladeshi Bangla (বাংলা script).',
      'Avoid stiff literal translations from English; use authentic conversational Bangla cadence while keeping JSON schema keys, character IDs, and enum values in English.',
    ].join(' ');
  }
  return [
    'VOICE & SCRIPT LANGUAGE: Bangla (bn-BD / বাংলা).',
    'Write all narration and character dialogue lines (dialogueText) in natural, expressive Bangladeshi Bangla (বাংলা script).',
    'Keep JSON schema keys, camera/lighting specs, and visualPrompt/negativePrompt in English for image generation.',
  ].join(' ');
}

export function detectVoiceDeliveryEmotion(
  text: string,
  hint?: string | null,
  isNarrator = false,
): VoiceDeliveryEmotion {
  const normHint = (hint ?? '').trim().toLowerCase();
  if (
    normHint === 'funny' ||
    normHint === 'happy' ||
    normHint === 'comedy' ||
    normHint === 'playful'
  ) {
    return 'funny';
  }
  if (normHint === 'sad' || normHint === 'grief' || normHint === 'melancholic') {
    return 'sad';
  }
  if (normHint === 'surprise' || normHint === 'surprised' || normHint === 'shock') {
    return 'surprise';
  }
  if (normHint === 'whisper' || normHint === 'secret' || normHint === 'hushed') {
    return 'whisper';
  }
  if (normHint === 'angry' || normHint === 'anger' || normHint === 'tense') {
    return 'anger';
  }
  if (normHint === 'emotional' || normHint === 'heartfelt') {
    return 'emotional';
  }
  if (normHint === 'narration' || normHint === 'narrator') {
    return 'narration';
  }

  const lower = text.toLowerCase();
  if (/ফিসফিস|চুপ করে|কাউকে বলো না|\bwhisper\b|\bshh\b|\bquietly\b|\bhushed\b/.test(lower)) {
    return 'whisper';
  }
  if (/হাহা|হাসি|মজা|বোকামি|\bhaha\b|\bhehe\b|\bfunny\b|\blaugh\b|\bhilarious\b/.test(lower)) {
    return 'funny';
  }
  if (/অবাক|হায়|ওহ|সত্যিই|চমকে|কী!|\bomg\b|\bwhat!\b|\bsurprise\b|\bgasp\b|\bwhoa\b/.test(lower)) {
    return 'surprise';
  }
  if (/কষ্ট|কান্না|দুঃখ|হারালাম|বিদায়|মন খারাপ|\bcry\b|\btear\b|\bsad\b|\bgrief\b|\bgoodbye\b/.test(lower)) {
    return 'sad';
  }
  if (/রাগ|থামো|যথেষ্ট|কখনোই না|বের হও|\bangry\b|\bstop!\b|\benough\b|\brage\b|\bget out\b/.test(lower)) {
    return 'anger';
  }
  if (/ভালোবাসি|হৃদয়|স্বপ্ন|কৃতজ্ঞ|\btears of joy\b|\bemotional\b|\bheartfelt\b|\bi love you\b/.test(lower)) {
    return 'emotional';
  }

  if (isNarrator) return 'narration';
  return 'normal';
}

export interface VoiceDirectionResult {
  language: SupportedVoiceLanguage;
  voiceId: VoiceId;
  modelUsed: TtsModelId;
  emotion: VoiceDeliveryEmotion;
  style: string;
  directedText: string;
  pauseAfterMs: number;
  expressiveBurstApplied: boolean;
  isNarrator: boolean;
}

function applyOptionalVocalBurstForLanguage(
  text: string,
  emotion: VoiceDeliveryEmotion,
  modelUsed: TtsModelId,
  enableVocalBursts: boolean,
): { text: string; applied: boolean } {
  const cleaned = text.trim();
  if (!enableVocalBursts || modelUsed !== 'gemini-3.8-flash-tts') {
    return { text: cleaned, applied: false };
  }
  if (cleaned.includes('<laugh>') || cleaned.includes('<gasp>') || cleaned.includes('<breath>')) {
    return { text: cleaned, applied: true };
  }
  const lower = cleaned.toLowerCase();
  if (emotion === 'funny' && /হাহা|হাসি|\bhaha\b|\bhehe\b|\blaugh\b/.test(lower)) {
    return { text: `<laugh> ${cleaned}`, applied: true };
  }
  if (emotion === 'surprise' && /হায়|অবাক|ওহ|চমকে|\bgasp\b|\bwhoa\b|\bwhat!\b/.test(lower)) {
    return { text: `<gasp> ${cleaned}`, applied: true };
  }
  return { text: cleaned, applied: false };
}

/**
 * Builds documented Gemini 3.8 TTS voice direction for the selected episode language
 * (`en-US` or `bn-BD`), preserving character-specific voice IDs and assigning the
 * narrator a distinct voice not used by cast characters.
 */
export function buildVoiceDirectionForLanguage(input: {
  text: string;
  language: SupportedVoiceLanguage;
  speakerVoiceId?: VoiceId | null;
  characterVoiceStyle?: string | null;
  emotionHint?: string | null;
  isNarrator?: boolean;
  expressiveModel?: boolean;
  enableVocalBursts?: boolean;
  narratorVoiceId?: VoiceId;
  castVoicesInUse?: VoiceId[];
}): VoiceDirectionResult {
  const isNarrator = Boolean(input.isNarrator);
  const language: SupportedVoiceLanguage = input.language === 'bn-BD' ? 'bn-BD' : 'en-US';
  const narratorVoice = input.narratorVoiceId ?? DEFAULT_NARRATOR_VOICE;

  let voiceId: VoiceId = input.speakerVoiceId ?? (isNarrator ? narratorVoice : 'Kore');
  if (isNarrator && input.castVoicesInUse?.length && input.castVoicesInUse.includes(voiceId)) {
    const alternatives: VoiceId[] = ['Charon', 'Fenrir', 'Zephyr', 'Puck', 'Kore'];
    voiceId = alternatives.find((v) => !input.castVoicesInUse!.includes(v)) ?? narratorVoice;
  }

  const emotion = detectVoiceDeliveryEmotion(input.text, input.emotionHint, isNarrator);
  const profile = getDeliveryProfileForLanguage(language, emotion);
  const modelUsed: TtsModelId = input.expressiveModel
    ? 'gemini-3.8-flash-tts'
    : 'gemini-3.8-flash-lite-tts';
  const burst = applyOptionalVocalBurstForLanguage(
    input.text,
    emotion,
    modelUsed,
    Boolean(input.enableVocalBursts),
  );

  const styleParts = [profile.speechMetadataStyle];
  if (input.characterVoiceStyle?.trim()) {
    styleParts.push(input.characterVoiceStyle.trim());
  }

  return {
    language,
    voiceId,
    modelUsed,
    emotion,
    style: styleParts.join('; '),
    directedText: burst.text,
    pauseAfterMs: profile.pauseAfterMs,
    expressiveBurstApplied: burst.applied,
    isNarrator,
  };
}

export interface SubtitleCue {
  startSeconds: number;
  endSeconds: number;
  speakerName?: string;
  text: string;
}

export interface GeneratedSubtitles {
  language: SupportedVoiceLanguage;
  format: 'srt';
  cueCount: number;
  srtContent: string;
}

function formatSrtTimestamp(seconds: number): string {
  const safeMs = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(safeMs / 3_600_000);
  const minutes = Math.floor((safeMs % 3_600_000) / 60_000);
  const secs = Math.floor((safeMs % 60_000) / 1000);
  const ms = safeMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

/**
 * Generates clean UTF-8 SRT subtitle content in the selected episode language
 * (supports both English and Bangla Unicode text without transliteration or loss).
 */
export function formatSubtitlesSrt(
  cues: SubtitleCue[],
  language: SupportedVoiceLanguage,
): GeneratedSubtitles {
  const validCues = cues
    .map((c) => ({
      startSeconds: Math.max(0, c.startSeconds),
      endSeconds: Math.max(c.startSeconds + 0.3, c.endSeconds),
      speakerName: c.speakerName?.trim(),
      text: c.text.replace(/\s+/g, ' ').trim(),
    }))
    .filter((c) => c.text.length > 0);

  const blocks = validCues.map((cue, idx) => {
    const lineText = cue.speakerName ? `${cue.speakerName}: ${cue.text}` : cue.text;
    return [
      String(idx + 1),
      `${formatSrtTimestamp(cue.startSeconds)} --> ${formatSrtTimestamp(cue.endSeconds)}`,
      lineText,
    ].join('\n');
  });

  return {
    language,
    format: 'srt',
    cueCount: validCues.length,
    srtContent: blocks.length > 0 ? `${blocks.join('\n\n')}\n` : '',
  };
}
