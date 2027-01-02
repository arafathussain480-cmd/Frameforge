import type { TtsModelId } from './cartoon2d/audioEngine.ts';
import type { VoiceId } from './cartoon2d/types.ts';

export type SupportedVoiceLanguage = 'bn-BD' | 'en-US';
export type ProductionEngineMode = '2d_cartoon' | 'realistic_cinematic';

export const SUPPORTED_GEMINI_VOICES: readonly VoiceId[] = [
  'Puck',
  'Charon',
  'Kore',
  'Fenrir',
  'Zephyr',
] as const;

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
  | 'narration'
  | 'funny'
  | 'excited'
  | 'sad'
  | 'disappointed'
  | 'surprise'
  | 'curious'
  | 'whisper'
  | 'anger'
  | 'emotional';

export interface VoiceDeliveryProfile {
  id: VoiceDeliveryEmotion;
  label: string;
  speechMetadataStyle: string;
  pauseAfterMs: number;
  breathingRhythmNote: string;
  allowVocalBurstTag: '<laugh>' | '<gasp>' | null;
  note: string;
}

/**
 * Equal-quality natural speaking principles applied symmetrically to both Bangla (bn-BD)
 * and English (en-US). Uses only documented Gemini 3.8 TTS style direction guidance.
 */
const BANGLA_QUALITY_ANCHOR =
  'natural Bangladeshi Bangla (bn-BD) pronunciation, clear articulation, organic human breathing rhythm, varied cadence, smooth sentence endings, not robotic or monotonous';

const ENGLISH_QUALITY_ANCHOR =
  'natural fluent English (en-US) pronunciation, clear articulation, organic human breathing rhythm, varied cadence, smooth sentence endings, not robotic or monotonous';

export const ENGLISH_DELIVERY_PROFILES: VoiceDeliveryProfile[] = [
  {
    id: 'normal',
    label: 'Natural Conversational',
    speechMetadataStyle: `Natural conversational everyday speech with ${ENGLISH_QUALITY_ANCHOR}, balanced relaxed speaking pace`,
    pauseAfterMs: 320,
    breathingRhythmNote: 'Natural short pause at commas and clean release at periods.',
    allowVocalBurstTag: null,
    note: 'Default everyday dialogue delivery; never forces emotional effects.',
  },
  {
    id: 'narration',
    label: 'Composed Storyteller Narration',
    speechMetadataStyle: `Warm, composed, grounded cinematic storyteller narration with ${ENGLISH_QUALITY_ANCHOR}, measured authoritative pacing and unhurried pauses between thoughts`,
    pauseAfterMs: 480,
    breathingRhythmNote: 'Measured breathing pauses between clauses and dramatic beats.',
    allowVocalBurstTag: null,
    note: 'Serious, steady narrator voiceover without theatrical vocal bursts.',
  },
  {
    id: 'funny',
    label: 'Light / Playful Humor',
    speechMetadataStyle: `Lighthearted, playful, genuinely amused conversational tone with ${ENGLISH_QUALITY_ANCHOR}, smiling warmth and nimble comic timing`,
    pauseAfterMs: 340,
    breathingRhythmNote: 'Quick upbeat phrasing with a soft breathy smile pause.',
    allowVocalBurstTag: '<laugh>',
    note: 'Optional <laugh> burst only on gemini-3.8-flash-tts when dialogue genuinely calls for laughter.',
  },
  {
    id: 'excited',
    label: 'Happy / Excited Energy',
    speechMetadataStyle: `Genuinely happy, bright, energized and enthusiastic tone with ${ENGLISH_QUALITY_ANCHOR}, lively forward momentum and warm expressive lift without shouting or clipping`,
    pauseAfterMs: 300,
    breathingRhythmNote: 'Energetic pacing with crisp breath catch between excited clauses.',
    allowVocalBurstTag: null,
    note: 'Distinct from humor; conveys joy and excitement without forcing laughter.',
  },
  {
    id: 'sad',
    label: 'Quiet / Sad Reflection',
    speechMetadataStyle: `Soft, subdued, empathetic and genuinely sad tone with ${ENGLISH_QUALITY_ANCHOR}, slower reflective pace and gentle tender pauses`,
    pauseAfterMs: 600,
    breathingRhythmNote: 'Slower cadence with softer trailing breaths and longer rest pauses.',
    allowVocalBurstTag: null,
    note: 'Never inserts laughter or upbeat inflection.',
  },
  {
    id: 'disappointed',
    label: 'Soft / Disappointed',
    speechMetadataStyle: `Understated, quietly disappointed and slightly weary tone with ${ENGLISH_QUALITY_ANCHOR}, restrained falling intonation and gentle sigh-like pause`,
    pauseAfterMs: 520,
    breathingRhythmNote: 'Measured slowing near sentence endings to convey letdown naturally.',
    allowVocalBurstTag: null,
    note: 'Subtle disappointment distinct from deep grief.',
  },
  {
    id: 'surprise',
    label: 'Surprised / Startled',
    speechMetadataStyle: `Alert, genuinely surprised tone with ${ENGLISH_QUALITY_ANCHOR}, quick natural rising inflection without cartoonish exaggeration`,
    pauseAfterMs: 360,
    breathingRhythmNote: 'Brief intake pause before the key startled phrase.',
    allowVocalBurstTag: '<gasp>',
    note: 'Optional <gasp> burst only on gemini-3.8-flash-tts when dialogue clearly expresses shock.',
  },
  {
    id: 'curious',
    label: 'Curious / Inquisitive',
    speechMetadataStyle: `Warm, genuinely curious and inquisitive tone with ${ENGLISH_QUALITY_ANCHOR}, thoughtful cadence and natural questioning intonation`,
    pauseAfterMs: 380,
    breathingRhythmNote: 'Gentle upward cadence into questions with brief listening pause after.',
    allowVocalBurstTag: null,
    note: 'Natural curiosity without forced gasp or exclamation.',
  },
  {
    id: 'whisper',
    label: 'Low / Hushed Whisper',
    speechMetadataStyle: `Quiet, hushed, intimate close-mic whisper tone with ${ENGLISH_QUALITY_ANCHOR}, soft airy delivery and deliberate spacing`,
    pauseAfterMs: 520,
    breathingRhythmNote: 'Soft close breath rhythm with spacious pauses for suspense.',
    allowVocalBurstTag: null,
    note: 'Suitable for suspense, secrets, or quiet night scenes.',
  },
  {
    id: 'anger',
    label: 'Tense / Angry & Frustrated',
    speechMetadataStyle: `Firm, tense, controlled angry and frustrated tone with ${ENGLISH_QUALITY_ANCHOR}, crisp stressed articulation and sharp pacing without shouting or clipping`,
    pauseAfterMs: 280,
    breathingRhythmNote: 'Tighter purposeful rhythm with sharp pauses for emphasis.',
    allowVocalBurstTag: null,
    note: 'Peak limiter guards against clipping on intense consonants.',
  },
  {
    id: 'emotional',
    label: 'Heartfelt / Deeply Emotional',
    speechMetadataStyle: `Sincere, heartfelt, deeply emotional tone with ${ENGLISH_QUALITY_ANCHOR}, tender warmth and natural reflective pauses where fitting`,
    pauseAfterMs: 560,
    breathingRhythmNote: 'Unhurried expressive phrasing allowing emotional weight to land.',
    allowVocalBurstTag: null,
    note: 'Used for sincere confessions, reunions, or moving moments.',
  },
];

export const BANGLA_VOICE_PROFILES: VoiceDeliveryProfile[] = [
  {
    id: 'normal',
    label: 'Natural Conversational',
    speechMetadataStyle: `Natural conversational everyday speech with ${BANGLA_QUALITY_ANCHOR}, balanced relaxed speaking pace`,
    pauseAfterMs: 320,
    breathingRhythmNote: 'Natural short pause at commas and clean release at danda (।).',
    allowVocalBurstTag: null,
    note: 'Default everyday Bangladeshi Bangla dialogue delivery; never forces emotional effects.',
  },
  {
    id: 'narration',
    label: 'Composed Storyteller Narration',
    speechMetadataStyle: `Warm, composed, grounded cinematic storyteller narration with ${BANGLA_QUALITY_ANCHOR}, measured authoritative pacing and unhurried pauses between thoughts`,
    pauseAfterMs: 480,
    breathingRhythmNote: 'Measured breathing pauses between clauses and danda (।) markers.',
    allowVocalBurstTag: null,
    note: 'Serious, steady Bangla narrator voiceover without theatrical vocal bursts.',
  },
  {
    id: 'funny',
    label: 'Light / Playful Humor',
    speechMetadataStyle: `Lighthearted, playful, genuinely amused conversational tone with ${BANGLA_QUALITY_ANCHOR}, smiling warmth and nimble comic timing`,
    pauseAfterMs: 340,
    breathingRhythmNote: 'Quick upbeat phrasing with a soft breathy smile pause.',
    allowVocalBurstTag: '<laugh>',
    note: 'Optional <laugh> burst only on gemini-3.8-flash-tts when text genuinely calls for laughter.',
  },
  {
    id: 'excited',
    label: 'Happy / Excited Energy',
    speechMetadataStyle: `Genuinely happy, bright, energized and enthusiastic tone with ${BANGLA_QUALITY_ANCHOR}, lively forward momentum and warm expressive lift without shouting or clipping`,
    pauseAfterMs: 300,
    breathingRhythmNote: 'Energetic pacing with crisp breath catch between excited clauses.',
    allowVocalBurstTag: null,
    note: 'Distinct from humor; conveys joy and excitement without forcing laughter.',
  },
  {
    id: 'sad',
    label: 'Quiet / Sad Reflection',
    speechMetadataStyle: `Soft, subdued, empathetic and genuinely sad tone with ${BANGLA_QUALITY_ANCHOR}, slower reflective pace and gentle tender pauses`,
    pauseAfterMs: 600,
    breathingRhythmNote: 'Slower cadence with softer trailing breaths and longer rest pauses.',
    allowVocalBurstTag: null,
    note: 'Never inserts laughter or upbeat inflection.',
  },
  {
    id: 'disappointed',
    label: 'Soft / Disappointed',
    speechMetadataStyle: `Understated, quietly disappointed and slightly weary tone with ${BANGLA_QUALITY_ANCHOR}, restrained falling intonation and gentle sigh-like pause`,
    pauseAfterMs: 520,
    breathingRhythmNote: 'Measured slowing near sentence endings to convey letdown naturally.',
    allowVocalBurstTag: null,
    note: 'Subtle disappointment distinct from deep grief.',
  },
  {
    id: 'surprise',
    label: 'Surprised / Startled',
    speechMetadataStyle: `Alert, genuinely surprised tone with ${BANGLA_QUALITY_ANCHOR}, quick natural rising inflection without cartoonish exaggeration`,
    pauseAfterMs: 360,
    breathingRhythmNote: 'Brief intake pause before the key startled phrase.',
    allowVocalBurstTag: '<gasp>',
    note: 'Optional <gasp> burst only on gemini-3.8-flash-tts when text clearly expresses shock.',
  },
  {
    id: 'curious',
    label: 'Curious / Inquisitive',
    speechMetadataStyle: `Warm, genuinely curious and inquisitive tone with ${BANGLA_QUALITY_ANCHOR}, thoughtful cadence and natural questioning intonation`,
    pauseAfterMs: 380,
    breathingRhythmNote: 'Gentle upward cadence into questions with brief listening pause after.',
    allowVocalBurstTag: null,
    note: 'Natural curiosity without forced gasp or exclamation.',
  },
  {
    id: 'whisper',
    label: 'Low / Hushed Whisper',
    speechMetadataStyle: `Quiet, hushed, intimate close-mic whisper tone with ${BANGLA_QUALITY_ANCHOR}, soft airy delivery and deliberate spacing`,
    pauseAfterMs: 520,
    breathingRhythmNote: 'Soft close breath rhythm with spacious pauses for suspense.',
    allowVocalBurstTag: null,
    note: 'Suitable for suspense, secrets, or quiet night scenes.',
  },
  {
    id: 'anger',
    label: 'Tense / Angry & Frustrated',
    speechMetadataStyle: `Firm, tense, controlled angry and frustrated tone with ${BANGLA_QUALITY_ANCHOR}, crisp stressed articulation and sharp pacing without shouting or clipping`,
    pauseAfterMs: 280,
    breathingRhythmNote: 'Tighter purposeful rhythm with sharp pauses for emphasis.',
    allowVocalBurstTag: null,
    note: 'Peak limiter guards against clipping on intense consonants.',
  },
  {
    id: 'emotional',
    label: 'Heartfelt / Deeply Emotional',
    speechMetadataStyle: `Sincere, heartfelt, deeply emotional tone with ${BANGLA_QUALITY_ANCHOR}, tender warmth and natural reflective pauses where fitting`,
    pauseAfterMs: 560,
    breathingRhythmNote: 'Unhurried expressive phrasing allowing emotional weight to land.',
    allowVocalBurstTag: null,
    note: 'Used for sincere confessions, reunions, or moving moments.',
  },
];

const ENGLISH_PROFILE_MAP = new Map(ENGLISH_DELIVERY_PROFILES.map((p) => [p.id, p]));
const BANGLA_PROFILE_MAP = new Map(BANGLA_VOICE_PROFILES.map((p) => [p.id, p]));

export function isSupportedGeminiVoice(voice: string | null | undefined): voice is VoiceId {
  return Boolean(voice && (SUPPORTED_GEMINI_VOICES as readonly string[]).includes(voice));
}

export function normalizeGeminiVoice(
  voice: string | null | undefined,
  fallback: VoiceId = 'Kore',
): VoiceId {
  return isSupportedGeminiVoice(voice) ? voice : fallback;
}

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
        'Write lines with natural spoken punctuation, breathing rhythm, and authentic emotion only where the scene earns it.',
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
      'Avoid stiff literal translations from English; use authentic conversational Bangla cadence with proper punctuation (।, ?, !, ,) while keeping JSON schema keys, character IDs, and enum values in English.',
    ].join(' ');
  }
  return [
    'VOICE & SCRIPT LANGUAGE: Bangla (bn-BD / বাংলা).',
    'Write all narration and character dialogue lines (dialogueText) in natural, expressive Bangladeshi Bangla (বাংলা script) with clean punctuation (।, ?, !, ,).',
    'Keep JSON schema keys, camera/lighting specs, and visualPrompt/negativePrompt in English for image generation.',
  ].join(' ');
}

/**
 * Detects whether a dialogue line is a genuine question so Gemini TTS receives
 * natural questioning intonation without forcing dramatic emotion onto calm questions.
 */
export function isQuestionDialogue(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;
  if (cleaned.includes('?')) return true;
  return /^(who|what|where|when|why|how|can|could|would|should|do|does|did|is|are|will)\b/i.test(
    cleaned,
  );
}

/**
 * Infers context-aware emotional delivery equally from Bangla and English dialogue cues.
 * Separates `excited` (happy/joyful) from `funny` (humor/laughter) so laughter is never
 * forced onto non-comedic lines, and keeps calm questions and serious narration composed.
 */
export function detectVoiceDeliveryEmotion(
  text: string,
  hint?: string | null,
  isNarrator = false,
): VoiceDeliveryEmotion {
  const normHint = (hint ?? '').trim().toLowerCase();
  if (normHint === 'funny' || normHint === 'comedy' || normHint === 'playful' || normHint === 'humor') {
    return 'funny';
  }
  if (normHint === 'excited' || normHint === 'happy' || normHint === 'joy' || normHint === 'joyful' || normHint === 'enthusiastic') {
    return 'excited';
  }
  if (normHint === 'disappointed' || normHint === 'disappointment' || normHint === 'letdown' || normHint === 'weary') {
    return 'disappointed';
  }
  if (normHint === 'sad' || normHint === 'grief' || normHint === 'melancholic' || normHint === 'sorrow') {
    return 'sad';
  }
  if (normHint === 'curious' || normHint === 'curiosity' || normHint === 'inquisitive' || normHint === 'wonder') {
    return 'curious';
  }
  if (normHint === 'surprise' || normHint === 'surprised' || normHint === 'shock' || normHint === 'startled') {
    return 'surprise';
  }
  if (normHint === 'whisper' || normHint === 'secret' || normHint === 'hushed') {
    return 'whisper';
  }
  if (normHint === 'angry' || normHint === 'anger' || normHint === 'frustrated' || normHint === 'frustration' || normHint === 'tense') {
    return 'anger';
  }
  if (normHint === 'emotional' || normHint === 'heartfelt' || normHint === 'moved' || normHint === 'sincere') {
    return 'emotional';
  }
  if (normHint === 'narration' || normHint === 'narrator' || normHint === 'serious') {
    return 'narration';
  }

  const lower = text.toLowerCase();
  if (/ফিসফিস|চুপ করে|কাউকে বলো না|আস্তে বলো|\bwhisper\b|\bshh+\b|\bquietly\b|\bhushed\b|\bsecret\b/.test(lower)) {
    return 'whisper';
  }
  if (/হাহা|হিহি|হাসি|মজা|মজার|বোকামি|খুব হাসলাম|\bhaha+\b|\bhehe+\b|\bfunny\b|\blaugh(?:ing|ed|s)?\b|\bhilarious\b|\bjoke\b/.test(lower)) {
    return 'funny';
  }
  if (/অবাক|হায়|ওহ!|সত্যিই!|চমকে|কী!|বিশ্বাস হচ্ছে না|\bomg\b|\bwhat!\b|\bsurprise[d]?\b|\bgasp\b|\bwhoa\b|\bno way!\b/.test(lower)) {
    return 'surprise';
  }
  if (/হতাশ|আশা করেছিলাম|হলো না|মন ভেঙে গেল|ব্যর্থ|\bdisappoint(?:ed|ing)?\b|\blet down\b|\bthought we had\b|\bunfortunately\b|\boh well\b/.test(lower)) {
    return 'disappointed';
  }
  if (/কষ্ট|কান্না|দুঃখ|হারালাম|বিদায়|মন খারাপ|\bcry(?:ing)?\b|\btears?\b|\bsad\b|\bgrief\b|\bgoodbye\b|\blost\b/.test(lower)) {
    return 'sad';
  }
  if (/রাগ|থামো|যথেষ্ট|কখনোই না|বের হও|বিরক্ত|ক্ষিপ্ত|\bangry\b|\bstop!\b|\benough!\b|\brage\b|\bget out\b|\bfrustrat(?:ed|ing)\b|\bfurious\b/.test(lower)) {
    return 'anger';
  }
  if (/ভালোবাসি|হৃদয়|স্বপ্ন|কৃতজ্ঞ|মনে পড়ে|চিরদিন|আবেগ|\btears of joy\b|\bemotional\b|\bheartfelt\b|\bi love you\b|\bgrateful\b|\bmeans everything\b|\bthank you so much\b/.test(lower)) {
    return 'emotional';
  }
  if (/দারুণ|অসাধারণ|জিতেছি|খুশি|আনন্দ|উত্তেজিত|চমৎকার|ইয়ে|\bexcited\b|\bamazing\b|\bawesome\b|\bwe did it\b|\bwe won\b|\bso happy\b|\bwonderful\b|\bcan't wait\b|\bfinally!\b/.test(lower)) {
    return 'excited';
  }
  if (/কৌতূহল|কীভাবে হলো|কেন এমন|আসলে কী|জানতে চাই|\bcurious\b|\bwonder(?:ing)?\b|\bhow did\b|\bwhat could\b|\bwhy would\b/.test(lower)) {
    return 'curious';
  }

  if (isNarrator) return 'narration';
  return 'normal';
}

export type VoiceExtendedEmotion = VoiceDeliveryEmotion | 'fear' | 'calm';

export interface EmotionAcousticPreset {
  emotion: VoiceExtendedEmotion;
  baseEmotion: VoiceDeliveryEmotion;
  pauseAfterMs: number;
  pitchOffsetSemitones: number;
  speedMultiplier: number;
  note: string;
}

export const EMOTION_ACOUSTIC_PRESETS: Record<VoiceExtendedEmotion, EmotionAcousticPreset> = {
  normal: {
    emotion: 'normal',
    baseEmotion: 'normal',
    pauseAfterMs: 320,
    pitchOffsetSemitones: 0,
    speedMultiplier: 1.0,
    note: 'Balanced natural conversational cadence.',
  },
  narration: {
    emotion: 'narration',
    baseEmotion: 'narration',
    pauseAfterMs: 480,
    pitchOffsetSemitones: -0.2,
    speedMultiplier: 0.96,
    note: 'Composed grounded storyteller pace.',
  },
  funny: {
    emotion: 'funny',
    baseEmotion: 'funny',
    pauseAfterMs: 340,
    pitchOffsetSemitones: 0.4,
    speedMultiplier: 1.04,
    note: 'Light animated comic pacing.',
  },
  excited: {
    emotion: 'excited',
    baseEmotion: 'excited',
    pauseAfterMs: 300,
    pitchOffsetSemitones: 0.65,
    speedMultiplier: 1.06,
    note: 'Bright, upbeat happy/excited lift.',
  },
  sad: {
    emotion: 'sad',
    baseEmotion: 'sad',
    pauseAfterMs: 600,
    pitchOffsetSemitones: -0.5,
    speedMultiplier: 0.92,
    note: 'Softer reflective sad delivery with slower pauses.',
  },
  disappointed: {
    emotion: 'disappointed',
    baseEmotion: 'disappointed',
    pauseAfterMs: 520,
    pitchOffsetSemitones: -0.35,
    speedMultiplier: 0.94,
    note: 'Restrained, gently falling cadence.',
  },
  surprise: {
    emotion: 'surprise',
    baseEmotion: 'surprise',
    pauseAfterMs: 360,
    pitchOffsetSemitones: 0.8,
    speedMultiplier: 1.05,
    note: 'Alert startled rising inflection.',
  },
  curious: {
    emotion: 'curious',
    baseEmotion: 'curious',
    pauseAfterMs: 380,
    pitchOffsetSemitones: 0.25,
    speedMultiplier: 0.99,
    note: 'Inquisitive upward questioning inflection.',
  },
  whisper: {
    emotion: 'whisper',
    baseEmotion: 'whisper',
    pauseAfterMs: 520,
    pitchOffsetSemitones: -0.15,
    speedMultiplier: 0.93,
    note: 'Quiet hushed close pacing.',
  },
  anger: {
    emotion: 'anger',
    baseEmotion: 'anger',
    pauseAfterMs: 280,
    pitchOffsetSemitones: 0.3,
    speedMultiplier: 1.07,
    note: 'Tense, firm delivery guarded by peak limiter.',
  },
  emotional: {
    emotion: 'emotional',
    baseEmotion: 'emotional',
    pauseAfterMs: 560,
    pitchOffsetSemitones: -0.25,
    speedMultiplier: 0.93,
    note: 'Sincere, unhurried heartfelt expression.',
  },
  fear: {
    emotion: 'fear',
    baseEmotion: 'surprise',
    pauseAfterMs: 400,
    pitchOffsetSemitones: 0.55,
    speedMultiplier: 1.06,
    note: 'Tighter tense nervous cadence without extreme distortion.',
  },
  calm: {
    emotion: 'calm',
    baseEmotion: 'normal',
    pauseAfterMs: 420,
    pitchOffsetSemitones: -0.2,
    speedMultiplier: 0.96,
    note: 'Gentle relaxed reassurance.',
  },
};

export function detectExtendedVoiceEmotion(
  text: string,
  hint?: string | null,
  isNarrator = false,
): VoiceExtendedEmotion {
  const normHint = (hint ?? '').trim().toLowerCase();
  if (normHint === 'fear' || normHint === 'afraid' || normHint === 'scared' || normHint === 'terrified' || normHint === 'panic') {
    return 'fear';
  }
  if (normHint === 'calm' || normHint === 'peaceful' || normHint === 'gentle' || normHint === 'serene') {
    return 'calm';
  }
  const lower = text.toLowerCase();
  if (/ভয়|আতঙ্ক|ভীত|শিউরে|পালাও|\bafraid\b|\bfear\b|\bscared\b|\bterrified\b|\bpanic\b/.test(lower)) {
    return 'fear';
  }
  if (/শান্ত হও|ভয় পেয়ো না|সব ঠিক হয়ে যাবে|\bcalm down\b|\bpeaceful\b|\btake a breath\b/.test(lower)) {
    return 'calm';
  }
  return detectVoiceDeliveryEmotion(text, hint, isNarrator);
}

export function getEmotionAcousticPreset(emotion: VoiceExtendedEmotion): EmotionAcousticPreset {
  return EMOTION_ACOUSTIC_PRESETS[emotion] ?? EMOTION_ACOUSTIC_PRESETS.normal;
}

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Normalizes Bangla (bn-BD) and English (en-US) dialogue/narration text prior to TTS:
 * - Cleans stray zero-width control chars without corrupting Bangla Unicode conjuncts (\u200D inside Bengali runs).
 * - Applies character-specific pronunciation overrides.
 * - Normalizes pauses (`...`, `—`) and punctuation spacing for natural breathing cadence.
 * - Expands common spoken abbreviations safely while preserving decimal numbers.
 */
export function normalizeTextForSpeech(
  text: string,
  language: SupportedVoiceLanguage,
  pronunciationMap?: Record<string, string> | null,
): string {
  let out = String(text ?? '')
    .replace(/[\u200B\uFEFF]/g, '')
    .replace(/(?<![\u0980-\u09FF])\u200D|\u200D(?![\u0980-\u09FF])/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!out) return '';

  if (pronunciationMap) {
    const entries = Object.entries(pronunciationMap)
      .filter(([k, v]) => k.trim().length > 0 && v.trim().length > 0)
      .sort((a, b) => b[0].length - a[0].length);
    for (const [term, spoken] of entries) {
      const hasBengali = /[\u0980-\u09FF]/.test(term);
      const pattern = hasBengali
        ? new RegExp(escapeRegex(term.trim()), 'g')
        : new RegExp(`\\b${escapeRegex(term.trim())}\\b`, 'gi');
      out = out.replace(pattern, spoken.trim());
    }
  }

  // Convert ellipses and em-dashes into clean breathing pauses.
  out = out
    .replace(/\.{3,}|…/g, ', ')
    .replace(/\s*[—–]\s*/g, ', ');

  if (language === 'bn-BD') {
    out = out
      .replace(/(^|\s)ড\.\s*/g, '$1ডক্টর ')
      .replace(/(^|\s)মো\.\s*/g, '$1মোহাম্মদ ')
      .replace(/\s+([।?!,;:])/g, '$1')
      .replace(/([।?!,;]|:(?![0-9০-৯]))([^\s"'’”)\]])/g, '$1 $2');
  } else {
    out = out
      .replace(/\be\.g\./gi, 'for example')
      .replace(/\bi\.e\./gi, 'that is')
      .replace(/\bvs\./gi, 'versus')
      .replace(/\betc\./gi, 'and so on')
      .replace(/\s+([?!,;:])/g, '$1')
      .replace(/\s+(\.)(?!\d)/g, '$1')
      .replace(/([?!,;]|:(?![0-9০-৯]))([^\s"'’”)\]])/g, '$1 $2');
  }

  return out.replace(/,\s*,+/g, ',').replace(/\s+/g, ' ').trim();
}

export interface VoiceDirectionResult {
  language: SupportedVoiceLanguage;
  voiceId: VoiceId;
  modelUsed: TtsModelId;
  emotion: VoiceDeliveryEmotion;
  isQuestion: boolean;
  style: string;
  directedText: string;
  pauseAfterMs: number;
  breathingRhythmNote: string;
  expressiveBurstApplied: boolean;
  isNarrator: boolean;
}

/**
 * Attaches documented Gemini 3.8 Flash TTS vocal bursts (<laugh>, <gasp>) ONLY when:
 * 1) the flagship expressive model (`gemini-3.8-flash-tts`) is active,
 * 2) vocal bursts are explicitly enabled, AND
 * 3) the dialogue text genuinely calls for laughter or a startled gasp.
 * Never injects bursts into neutral, happy/excited, sad, disappointed, or narration lines.
 */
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
  if (
    emotion === 'funny' &&
    /হাহা|হিহি|হাসি|খুব হাসলাম|\bhaha+\b|\bhehe+\b|\blaugh(?:ing|ed|s)?\b/.test(lower)
  ) {
    return { text: `<laugh> ${cleaned}`, applied: true };
  }
  if (
    emotion === 'surprise' &&
    /হায়|অবাক|ওহ!|চমকে|\bgasp\b|\bwhoa\b|\bwhat!\b|\bno way!\b/.test(lower)
  ) {
    return { text: `<gasp> ${cleaned}`, applied: true };
  }
  return { text: cleaned, applied: false };
}

/**
 * Locks each character's Gemini voice ID consistently across an entire episode and across
 * Bangla <-> English language switches. Narrator receives a distinct voice not used by cast.
 */
export function resolveConsistentCharacterVoice(input: {
  speakerId: string;
  preferredVoiceId?: VoiceId | null;
  isNarrator?: boolean;
  narratorVoiceId?: VoiceId;
  castVoicesInUse?: VoiceId[];
  voiceRegistry?: Map<string, VoiceId> | Record<string, VoiceId>;
}): VoiceId {
  const key = input.speakerId.trim().toLowerCase() || (input.isNarrator ? 'narrator' : 'character');
  const getFromRegistry = (): VoiceId | undefined => {
    if (!input.voiceRegistry) return undefined;
    const raw =
      input.voiceRegistry instanceof Map
        ? input.voiceRegistry.get(key)
        : input.voiceRegistry[key];
    return isSupportedGeminiVoice(raw) ? raw : undefined;
  };
  const setInRegistry = (voice: VoiceId) => {
    if (!input.voiceRegistry) return;
    if (input.voiceRegistry instanceof Map) {
      input.voiceRegistry.set(key, voice);
    } else {
      input.voiceRegistry[key] = voice;
    }
  };

  const existing = getFromRegistry();
  if (existing) return existing;

  const isNarrator = Boolean(input.isNarrator);
  const narratorVoice = normalizeGeminiVoice(input.narratorVoiceId, DEFAULT_NARRATOR_VOICE);
  let assigned: VoiceId = isSupportedGeminiVoice(input.preferredVoiceId)
    ? input.preferredVoiceId
    : isNarrator
      ? narratorVoice
      : 'Kore';

  if (isNarrator && input.castVoicesInUse?.length && input.castVoicesInUse.includes(assigned)) {
    assigned =
      SUPPORTED_GEMINI_VOICES.find((v) => !input.castVoicesInUse!.includes(v)) ?? narratorVoice;
  }

  setInRegistry(assigned);
  return assigned;
}

/**
 * Builds documented Gemini 3.8 TTS voice direction equally for both Bangla (`bn-BD`)
 * and English (`en-US`), preserving character voice identity across language switches,
 * keeping narrator voice distinct, adding natural questioning intonation where appropriate,
 * and gating vocal bursts strictly to genuine contexts on `gemini-3.8-flash-tts`.
 */
export function buildVoiceDirectionForLanguage(input: {
  text: string;
  language: SupportedVoiceLanguage;
  speakerId?: string;
  speakerVoiceId?: VoiceId | null;
  characterVoiceStyle?: string | null;
  emotionHint?: string | null;
  isNarrator?: boolean;
  expressiveModel?: boolean;
  enableVocalBursts?: boolean;
  narratorVoiceId?: VoiceId;
  castVoicesInUse?: VoiceId[];
  voiceRegistry?: Map<string, VoiceId> | Record<string, VoiceId>;
}): VoiceDirectionResult {
  const isNarrator = Boolean(input.isNarrator);
  const language: SupportedVoiceLanguage = input.language === 'bn-BD' ? 'bn-BD' : 'en-US';
  const voiceId = resolveConsistentCharacterVoice({
    speakerId: input.speakerId ?? (isNarrator ? 'narrator' : 'character'),
    preferredVoiceId: input.speakerVoiceId,
    isNarrator,
    narratorVoiceId: input.narratorVoiceId,
    castVoicesInUse: input.castVoicesInUse,
    voiceRegistry: input.voiceRegistry,
  });

  const emotion = detectVoiceDeliveryEmotion(input.text, input.emotionHint, isNarrator);
  const profile = getDeliveryProfileForLanguage(language, emotion);
  const isQuestion = isQuestionDialogue(input.text);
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
  if (isQuestion) {
    styleParts.push(
      language === 'bn-BD'
        ? 'use natural Bengali questioning intonation rising gently at the question ending'
        : 'use natural English questioning intonation rising gently at the question ending',
    );
  }
  if (input.characterVoiceStyle?.trim()) {
    styleParts.push(input.characterVoiceStyle.trim());
  }

  return {
    language,
    voiceId,
    modelUsed,
    emotion,
    isQuestion,
    style: styleParts.join('; '),
    directedText: burst.text,
    pauseAfterMs: isQuestion ? Math.max(profile.pauseAfterMs, 420) : profile.pauseAfterMs,
    breathingRhythmNote: profile.breathingRhythmNote,
    expressiveBurstApplied: burst.applied,
    isNarrator,
  };
}

/**
 * Splits long Bangla (।, !, ?) or English (., !, ?) dialogue/narration cleanly on
 * sentence boundaries so TTS keeps organic breathing pauses and avoids rushed phrasing.
 */
export function segmentDialogueText(
  text: string,
  language: SupportedVoiceLanguage,
  maxChars = 220,
): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  let sentences: string[];
  if (language === 'bn-BD') {
    sentences = cleaned.match(/[^।!?]+[।!?]*/g) ?? [cleaned];
  } else {
    // Protect common English abbreviations and decimal numbers from false sentence splits.
    const shielded = cleaned
      .replace(/\b(Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|vs|etc)\./gi, '$1__DOT__')
      .replace(/(\d)\.(\d)/g, '$1__DEC__$2');
    const rawParts = shielded.match(/[^.!?]+[.!?]*/g) ?? [shielded];
    sentences = rawParts.map((s) =>
      s.replace(/__DOT__/g, '.').replace(/__DEC__/g, '.'),
    );
  }

  const chunks: string[] = [];
  let current = '';

  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;
    if ((current ? `${current} ${sentence}` : sentence).length <= maxChars) {
      current = current ? `${current} ${sentence}` : sentence;
    } else {
      if (current) chunks.push(current);
      if (sentence.length <= maxChars) {
        current = sentence;
      } else {
        const words = sentence.split(' ');
        let part = '';
        for (const w of words) {
          if ((part ? `${part} ${w}` : w).length <= maxChars) {
            part = part ? `${part} ${w}` : w;
          } else {
            if (part) chunks.push(part);
            part = w;
          }
        }
        current = part;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export interface VoiceAudioQualityReport {
  valid: boolean;
  language: SupportedVoiceLanguage;
  durationSeconds: number;
  sampleRate: number;
  channels: number;
  rmsAmplitude: number;
  peakAmplitude: number;
  crestFactorDb: number;
  clippedSamples: number;
  clippingRatio: number;
  isSilent: boolean;
  leadingSilenceMs: number;
  trailingSilenceMs: number;
  longestInternalSilenceMs: number;
  abruptEndingDetected: boolean;
  speakingRate: number;
  speakingRateUnit: 'chars_per_sec' | 'words_per_sec';
  paceAssessment: 'too_slow' | 'natural' | 'too_fast' | 'unknown';
  durationDriftSeconds: number | null;
  pronunciationAccuracy: 'requires_human_listening';
  emotionalNaturalness: 'requires_human_listening';
  humanListeningRequired: true;
  warnings: string[];
  errors: string[];
}

/**
 * Inspects a generated WAV buffer for objective signal integrity, clipping, unnatural
 * leading/trailing/internal silence, abrupt sentence cut-offs, dynamic range, and pacing
 * sanity across BOTH Bangla (`bn-BD`) and English (`en-US`).
 *
 * Explicitly refuses to claim human-level pronunciation or emotional naturalness without
 * a human listening to the real synthesized audio sample.
 */
export function inspectVoiceAudioQuality(
  wavBuffer: Buffer,
  language: SupportedVoiceLanguage,
  text?: string,
  expectedDurationSeconds?: number | null,
): VoiceAudioQualityReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const speakingRateUnit = language === 'bn-BD' ? 'chars_per_sec' : 'words_per_sec';

  if (wavBuffer.length < 44 || wavBuffer.subarray(0, 4).toString('ascii') !== 'RIFF') {
    errors.push('Invalid or corrupt WAV audio stream (missing RIFF header).');
    return {
      valid: false,
      language,
      durationSeconds: 0,
      sampleRate: 0,
      channels: 0,
      rmsAmplitude: 0,
      peakAmplitude: 0,
      crestFactorDb: 0,
      clippedSamples: 0,
      clippingRatio: 0,
      isSilent: true,
      leadingSilenceMs: 0,
      trailingSilenceMs: 0,
      longestInternalSilenceMs: 0,
      abruptEndingDetected: false,
      speakingRate: 0,
      speakingRateUnit,
      paceAssessment: 'unknown',
      durationDriftSeconds: null,
      pronunciationAccuracy: 'requires_human_listening',
      emotionalNaturalness: 'requires_human_listening',
      humanListeningRequired: true,
      warnings,
      errors,
    };
  }

  let offset = 12;
  let sampleRate = 24000;
  let channels = 1;
  let bitsPerSample = 16;
  let byteRate = 48000;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= wavBuffer.length) {
    const id = wavBuffer.subarray(offset, offset + 4).toString('ascii');
    const size = wavBuffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= wavBuffer.length) {
      channels = wavBuffer.readUInt16LE(body + 2);
      sampleRate = wavBuffer.readUInt32LE(body + 4);
      byteRate = wavBuffer.readUInt32LE(body + 8);
      bitsPerSample = wavBuffer.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataStart = body;
      dataSize = Math.min(size, wavBuffer.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }

  const durationSeconds = byteRate > 0 ? Number((dataSize / byteRate).toFixed(3)) : 0;
  if (dataStart < 0 || dataSize <= 0 || durationSeconds <= 0 || bitsPerSample !== 16) {
    errors.push('Invalid or empty 16-bit PCM WAV data chunk.');
    return {
      valid: false,
      language,
      durationSeconds: 0,
      sampleRate,
      channels,
      rmsAmplitude: 0,
      peakAmplitude: 0,
      crestFactorDb: 0,
      clippedSamples: 0,
      clippingRatio: 0,
      isSilent: true,
      leadingSilenceMs: 0,
      trailingSilenceMs: 0,
      longestInternalSilenceMs: 0,
      abruptEndingDetected: false,
      speakingRate: 0,
      speakingRateUnit,
      paceAssessment: 'unknown',
      durationDriftSeconds: null,
      pronunciationAccuracy: 'requires_human_listening',
      emotionalNaturalness: 'requires_human_listening',
      humanListeningRequired: true,
      warnings,
      errors,
    };
  }

  const totalSamples = Math.floor(dataSize / 2);
  let peakInt = 0;
  let clippedSamples = 0;
  let sumSq = 0;

  for (let i = 0; i < totalSamples; i += 1) {
    const val = wavBuffer.readInt16LE(dataStart + i * 2);
    const abs = Math.abs(val);
    if (abs > peakInt) peakInt = abs;
    if (abs >= 32767) clippedSamples += 1;
    const norm = val / 32768;
    sumSq += norm * norm;
  }

  const rmsAmplitude = Number(Math.sqrt(sumSq / totalSamples).toFixed(4));
  const peakAmplitude = Number((peakInt / 32768).toFixed(4));
  const crestFactorDb =
    rmsAmplitude > 0 && peakAmplitude > 0
      ? Number((20 * Math.log10(peakAmplitude / rmsAmplitude)).toFixed(2))
      : 0;
  const clippingRatio = Number((clippedSamples / Math.max(1, totalSamples)).toFixed(5));
  const isSilent = rmsAmplitude < 0.0015;

  // Analyze 20ms frame windows for leading, trailing, and internal silence + ending cut-off.
  const windowSamples = Math.max(1, Math.floor((sampleRate * channels * 20) / 1000));
  const frameCount = Math.floor(totalSamples / windowSamples);
  const frameActive: boolean[] = [];
  const silenceThreshold = 0.008;

  for (let f = 0; f < frameCount; f += 1) {
    let fSumSq = 0;
    const start = f * windowSamples;
    for (let j = 0; j < windowSamples; j += 1) {
      const s = wavBuffer.readInt16LE(dataStart + (start + j) * 2) / 32768;
      fSumSq += s * s;
    }
    const fRms = Math.sqrt(fSumSq / windowSamples);
    frameActive.push(fRms >= silenceThreshold);
  }

  const firstActive = frameActive.indexOf(true);
  const lastActive = frameActive.lastIndexOf(true);
  let leadingSilenceMs = 0;
  let trailingSilenceMs = 0;
  let longestInternalSilenceMs = 0;

  if (firstActive === -1) {
    leadingSilenceMs = Math.round(durationSeconds * 1000);
    trailingSilenceMs = Math.round(durationSeconds * 1000);
  } else {
    leadingSilenceMs = firstActive * 20;
    trailingSilenceMs = Math.max(0, (frameCount - 1 - lastActive) * 20);
    let runLen = 0;
    for (let f = firstActive + 1; f < lastActive; f += 1) {
      if (!frameActive[f]) {
        runLen += 1;
        if (runLen * 20 > longestInternalSilenceMs) {
          longestInternalSilenceMs = runLen * 20;
        }
      } else {
        runLen = 0;
      }
    }
  }

  // Check last 15ms for abrupt high-amplitude truncation (cut-off sentence ending).
  const tailSamples = Math.min(totalSamples, Math.max(1, Math.floor((sampleRate * channels * 15) / 1000)));
  let tailSumSq = 0;
  for (let i = totalSamples - tailSamples; i < totalSamples; i += 1) {
    const s = wavBuffer.readInt16LE(dataStart + i * 2) / 32768;
    tailSumSq += s * s;
  }
  const tailRms = Math.sqrt(tailSumSq / tailSamples);
  const abruptEndingDetected = !isSilent && tailRms > Math.max(0.08, rmsAmplitude * 0.6);

  if (sampleRate < 8000 || channels < 1) {
    errors.push(`Invalid WAV audio format (${sampleRate}Hz, ${channels}ch).`);
  } else if (sampleRate < 16000) {
    warnings.push(`Low WAV sample rate (${sampleRate}Hz); >=16000Hz recommended for clean voice output.`);
  }
  if (isSilent) warnings.push('Audio appears nearly silent (very low RMS amplitude).');
  if (clippedSamples > 0) {
    warnings.push(`Detected ${clippedSamples} clipped sample(s); peak limiter recommended.`);
  }
  if (clippingRatio > 0.02) {
    errors.push(`Severe audio clipping detected (${(clippingRatio * 100).toFixed(2)}% of samples clipped).`);
  }
  if (!isSilent && leadingSilenceMs > 400) {
    warnings.push(`Long leading dead-air silence (${leadingSilenceMs}ms) before speech starts.`);
  }
  if (!isSilent && trailingSilenceMs > 900) {
    warnings.push(`Long trailing silence (${trailingSilenceMs}ms) after sentence ending.`);
  }
  if (longestInternalSilenceMs > 900) {
    warnings.push(`Unnatural internal pause detected (${longestInternalSilenceMs}ms mid-line).`);
  }
  if (abruptEndingDetected) {
    warnings.push('Possible abrupt sentence ending (high audio energy in final 15ms).');
  }
  if (!isSilent && crestFactorDb > 0 && crestFactorDb < 4.5) {
    warnings.push('Very narrow dynamic range (audio may sound overly compressed or monotonous).');
  }

  // Speaking pace sanity check (spoken region excluding leading/trailing silence).
  let speakingRate = 0;
  let paceAssessment: VoiceAudioQualityReport['paceAssessment'] = 'unknown';
  const cleanedText = (text ?? '')
    .replace(/<(laugh|gasp|breath)>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const spokenSeconds = Math.max(0.2, durationSeconds - (leadingSilenceMs + trailingSilenceMs) / 1000);
  if (cleanedText.length > 0 && !isSilent) {
    if (language === 'bn-BD') {
      const nonSpaceChars = cleanedText.replace(/\s+/g, '').length;
      speakingRate = Number((nonSpaceChars / spokenSeconds).toFixed(2));
      if (speakingRate < 4.5) {
        paceAssessment = 'too_slow';
        warnings.push(`Bangla speaking pace appears unusually slow (${speakingRate} chars/sec).`);
      } else if (speakingRate > 20) {
        paceAssessment = 'too_fast';
        warnings.push(`Bangla speaking pace appears unusually fast (${speakingRate} chars/sec).`);
      } else {
        paceAssessment = 'natural';
      }
    } else {
      const wordCount = cleanedText.split(/\s+/).filter(Boolean).length;
      speakingRate = Number((wordCount / spokenSeconds).toFixed(2));
      if (speakingRate < 1.2) {
        paceAssessment = 'too_slow';
        warnings.push(`English speaking pace appears unusually slow (${speakingRate} words/sec).`);
      } else if (speakingRate > 4.6) {
        paceAssessment = 'too_fast';
        warnings.push(`English speaking pace appears unusually fast (${speakingRate} words/sec).`);
      } else {
        paceAssessment = 'natural';
      }
    }
  }

  let durationDriftSeconds: number | null = null;
  if (typeof expectedDurationSeconds === 'number' && expectedDurationSeconds > 0) {
    durationDriftSeconds = Number((durationSeconds - expectedDurationSeconds).toFixed(3));
    if (durationSeconds > expectedDurationSeconds + 0.75) {
      warnings.push(
        `Audio duration (${durationSeconds.toFixed(2)}s) exceeds target slot (${expectedDurationSeconds.toFixed(2)}s).`,
      );
    }
  }

  return {
    valid: errors.length === 0,
    language,
    durationSeconds,
    sampleRate,
    channels,
    rmsAmplitude,
    peakAmplitude,
    crestFactorDb,
    clippedSamples,
    clippingRatio,
    isSilent,
    leadingSilenceMs,
    trailingSilenceMs,
    longestInternalSilenceMs,
    abruptEndingDetected,
    speakingRate,
    speakingRateUnit,
    paceAssessment,
    durationDriftSeconds,
    pronunciationAccuracy: 'requires_human_listening',
    emotionalNaturalness: 'requires_human_listening',
    humanListeningRequired: true,
    warnings,
    errors,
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
