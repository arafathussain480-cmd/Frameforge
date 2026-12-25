import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  inspectWavBuffer,
  synthesizeDialogueLine,
  synthesizeDialogueLineWithCache,
  type CachedDialogueAudioResult,
  type TtsModelId,
  type WavQualityMetrics,
} from '../cartoon2d/audioEngine.ts';
import type { CharacterDesign, DialogueLine, VoiceId } from '../cartoon2d/types.ts';

const execFileAsync = promisify(execFile);

export const BANGLA_DEFAULT_LANGUAGE = 'bn-BD' as const;
export const NARRATOR_DEFAULT_VOICE: VoiceId = 'Charon';

export type BanglaDeliveryEmotion =
  | 'normal'
  | 'funny'
  | 'sad'
  | 'surprise'
  | 'whisper'
  | 'anger'
  | 'emotional'
  | 'narration';

export interface BanglaDeliveryProfile {
  id: BanglaDeliveryEmotion;
  label: string;
  speechMetadataStyle: string;
  pauseAfterMs: number;
  allowVocalBurstTag: '<laugh>' | '<gasp>' | null;
  note: string;
}

export const BANGLA_DELIVERY_PROFILES: BanglaDeliveryProfile[] = [
  {
    id: 'normal',
    label: 'Natural Conversational',
    speechMetadataStyle: 'Natural conversational Bangladeshi Bangla (bn-BD), clear pronunciation, balanced steady pace',
    pauseAfterMs: 320,
    allowVocalBurstTag: null,
    note: 'Default everyday dialogue delivery.',
  },
  {
    id: 'narration',
    label: 'Cinematic Storyteller',
    speechMetadataStyle: 'Warm, grounded Bangladeshi Bangla (bn-BD) cinematic narrator, rich storytelling cadence with natural pauses',
    pauseAfterMs: 480,
    allowVocalBurstTag: null,
    note: 'Distinct narrator voiceover pacing for storytelling.',
  },
  {
    id: 'funny',
    label: 'Light / Playful Humor',
    speechMetadataStyle: 'Lighthearted, playful Bangladeshi Bangla (bn-BD), slightly upbeat timing with natural smiling warmth',
    pauseAfterMs: 340,
    allowVocalBurstTag: '<laugh>',
    note: 'Optional <laugh> burst only on gemini-3.8-flash-tts when text explicitly expresses laughter.',
  },
  {
    id: 'sad',
    label: 'Quiet / Melancholic',
    speechMetadataStyle: 'Soft, subdued, empathetic Bangladeshi Bangla (bn-BD), slower reflective cadence with gentle breath pauses',
    pauseAfterMs: 600,
    allowVocalBurstTag: null,
    note: 'Never inserts laughter or upbeat inflection.',
  },
  {
    id: 'surprise',
    label: 'Surprised / Startled',
    speechMetadataStyle: 'Alert, genuinely surprised Bangladeshi Bangla (bn-BD), brief rising inflection without exaggeration',
    pauseAfterMs: 360,
    allowVocalBurstTag: '<gasp>',
    note: 'Optional <gasp> burst only on gemini-3.8-flash-tts when text indicates shock.',
  },
  {
    id: 'whisper',
    label: 'Low / Hushed Whisper',
    speechMetadataStyle: 'Quiet, hushed, intimate Bangladeshi Bangla (bn-BD), soft close-mic whisper tone and deliberate spacing',
    pauseAfterMs: 520,
    allowVocalBurstTag: null,
    note: 'Suitable for suspense, secrets, or night scenes.',
  },
  {
    id: 'anger',
    label: 'Tense / Firm Anger',
    speechMetadataStyle: 'Firm, intense, controlled angry Bangladeshi Bangla (bn-BD), crisp articulation without clipping or shouting',
    pauseAfterMs: 280,
    allowVocalBurstTag: null,
    note: 'Peak limiter guards against clipping.',
  },
  {
    id: 'emotional',
    label: 'Deeply Emotional',
    speechMetadataStyle: 'Heartfelt, expressive Bangladeshi Bangla (bn-BD), sincere warmth with natural trembling pauses where fitting',
    pauseAfterMs: 560,
    allowVocalBurstTag: null,
    note: 'Used for climactic confessions or reunions.',
  },
];

const PROFILE_MAP = new Map<BanglaDeliveryEmotion, BanglaDeliveryProfile>(
  BANGLA_DELIVERY_PROFILES.map((p) => [p.id, p]),
);

export function getBanglaDeliveryProfile(emotion: BanglaDeliveryEmotion): BanglaDeliveryProfile {
  return PROFILE_MAP.get(emotion) ?? BANGLA_DELIVERY_PROFILES[0];
}

export function listBanglaDeliveryProfiles(): BanglaDeliveryProfile[] {
  return BANGLA_DELIVERY_PROFILES;
}

/**
 * Infers context-aware Bangla delivery emotion from dialogue text and optional hint.
 */
export function detectBanglaDeliveryEmotion(
  text: string,
  hint?: string | null,
  isNarrator = false,
): BanglaDeliveryEmotion {
  const normHint = (hint ?? '').trim().toLowerCase();
  if (normHint === 'funny' || normHint === 'happy' || normHint === 'comedy' || normHint === 'playful') {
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
  if (/ফিসফিস|চুপ করে|কাউকে বলো না|whisper|shh|quietly/.test(lower)) return 'whisper';
  if (/হাহা|হাসি|মজা|বোকামি|haha|hehe|funny|laugh/.test(lower)) return 'funny';
  if (/অবাক|হায়|ওহ|সত্যিই|চমকে|omg|what!|surprise|gasp|কী!/.test(lower)) return 'surprise';
  if (/কষ্ট|কান্না|দুঃখ|হারালাম|বিদায়|মন খারাপ|cry|tear|sad|miss/.test(lower)) return 'sad';
  if (/রাগ|থামো|যথেষ্ট|কখনোই না|বের হও|angry|stop!|enough|rage/.test(lower)) return 'anger';
  if (/ভালোবাসি|হৃদয়|স্বপ্ন|মা|বাবা|কৃতজ্ঞ|heart|tears of joy|emotional/.test(lower)) return 'emotional';

  if (isNarrator) return 'narration';
  return 'normal';
}

export interface BanglaVoiceDirection {
  language: string;
  voiceId: VoiceId;
  modelUsed: TtsModelId;
  emotion: BanglaDeliveryEmotion;
  style: string;
  directedText: string;
  pauseAfterMs: number;
  expressiveBurstApplied: boolean;
  isNarrator: boolean;
}

/**
 * Only attaches documented Gemini 3.8 Flash TTS vocal burst tags (<laugh>, <gasp>)
 * when BOTH the flagship expressive model is selected AND the dialogue context
 * explicitly calls for it. Never injects bursts into neutral/sad lines or lite model.
 */
export function applyOptionalVocalBurst(
  text: string,
  emotion: BanglaDeliveryEmotion,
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
  if (emotion === 'funny' && /হাহা|হাসি|haha|hehe|laugh/.test(lower)) {
    return { text: `<laugh> ${cleaned}`, applied: true };
  }
  if (emotion === 'surprise' && /হায়|অবাক|ওহ|চমকে|gasp|whoa|what!/.test(lower)) {
    return { text: `<gasp> ${cleaned}`, applied: true };
  }
  return { text: cleaned, applied: false };
}

/**
 * Splits long Bangla narration cleanly on sentence markers (।, !, ?) before TTS calls
 * so long passages keep natural breathing pauses and predictable shot alignment.
 */
export function segmentBanglaText(text: string, maxChars = 220): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const sentences = cleaned.match(/[^।!?]+[।!?]*/g) ?? [cleaned];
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
        // Hard-wrap long unpunctuated sentence on word boundaries.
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

/**
 * Builds complete, documented voice direction for a Bangla (or configurable locale) line,
 * preserving character voice identity and keeping the narrator on a distinct voice.
 */
export function buildBanglaVoiceDirection(input: {
  text: string;
  speakerVoiceId?: VoiceId | null;
  characterVoiceStyle?: string | null;
  emotionHint?: string | null;
  isNarrator?: boolean;
  language?: string;
  expressiveModel?: boolean;
  enableVocalBursts?: boolean;
  narratorVoiceId?: VoiceId;
  castVoicesInUse?: VoiceId[];
}): BanglaVoiceDirection {
  const isNarrator = Boolean(input.isNarrator);
  const language = (input.language ?? BANGLA_DEFAULT_LANGUAGE).trim() || BANGLA_DEFAULT_LANGUAGE;
  const narratorVoice = input.narratorVoiceId ?? NARRATOR_DEFAULT_VOICE;

  let voiceId: VoiceId = input.speakerVoiceId ?? (isNarrator ? narratorVoice : 'Kore');
  if (isNarrator && input.castVoicesInUse?.length && input.castVoicesInUse.includes(voiceId)) {
    const alternatives: VoiceId[] = ['Charon', 'Fenrir', 'Zephyr', 'Puck', 'Kore'];
    voiceId = alternatives.find((v) => !input.castVoicesInUse!.includes(v)) ?? narratorVoice;
  }

  const emotion = detectBanglaDeliveryEmotion(input.text, input.emotionHint, isNarrator);
  const profile = getBanglaDeliveryProfile(emotion);
  const modelUsed: TtsModelId = input.expressiveModel ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';
  const burst = applyOptionalVocalBurst(input.text, emotion, modelUsed, Boolean(input.enableVocalBursts));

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

export interface TtsAudioQualityCheck {
  valid: boolean;
  metrics: WavQualityMetrics;
  clippingRatio: number;
  isSilent: boolean;
  exceedsShotDuration: boolean;
  durationDriftSeconds: number | null;
  warnings: string[];
  errors: string[];
}

export function validateTtsAudioQuality(
  wavBuffer: Buffer,
  expectedDurationSeconds?: number | null,
): TtsAudioQualityCheck {
  const metrics = inspectWavBuffer(wavBuffer);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (metrics.durationSeconds <= 0 || metrics.sampleRate <= 0) {
    errors.push('Invalid or corrupt WAV audio stream (zero duration or missing RIFF header).');
  }

  const totalSamples =
    metrics.sampleRate > 0 && metrics.channels > 0
      ? Math.max(1, Math.round(metrics.durationSeconds * metrics.sampleRate * metrics.channels))
      : 1;
  const clippingRatio = Number((metrics.clippedSamples / totalSamples).toFixed(5));
  const isSilent = metrics.durationSeconds > 0 && metrics.rmsAmplitude < 0.0015;

  if (isSilent) {
    warnings.push('Audio appears nearly silent (very low RMS amplitude).');
  }
  if (metrics.clippedSamples > 0) {
    warnings.push(`Detected ${metrics.clippedSamples} clipped sample(s); peak limiter normalization recommended.`);
  }
  if (clippingRatio > 0.02) {
    errors.push(`Severe audio clipping detected (${(clippingRatio * 100).toFixed(2)}% of samples clipped).`);
  }

  let durationDriftSeconds: number | null = null;
  let exceedsShotDuration = false;
  if (typeof expectedDurationSeconds === 'number' && expectedDurationSeconds > 0 && metrics.durationSeconds > 0) {
    durationDriftSeconds = Number((metrics.durationSeconds - expectedDurationSeconds).toFixed(3));
    if (metrics.durationSeconds > expectedDurationSeconds + 0.75) {
      exceedsShotDuration = true;
      warnings.push(
        `Dialogue audio (${metrics.durationSeconds.toFixed(2)}s) exceeds target shot slot (${expectedDurationSeconds.toFixed(2)}s).`,
      );
    }
  }

  return {
    valid: errors.length === 0,
    metrics,
    clippingRatio,
    isSilent,
    exceedsShotDuration,
    durationDriftSeconds,
    warnings,
    errors,
  };
}

/**
 * Applies gentle FFmpeg peak limiting (-1 dBFS) to protect against TTS clipping spikes.
 */
export async function normalizeBanglaWavIfNeeded(
  inputWavPath: string,
  outputWavPath: string,
): Promise<{ applied: boolean; metrics: WavQualityMetrics }> {
  const buf = fs.readFileSync(inputWavPath);
  const before = inspectWavBuffer(buf);
  if (before.clippedSamples === 0 && before.peakAmplitude <= 0.94) {
    if (inputWavPath !== outputWavPath) {
      fs.mkdirSync(path.dirname(outputWavPath), { recursive: true });
      fs.copyFileSync(inputWavPath, outputWavPath);
    }
    return { applied: false, metrics: before };
  }

  fs.mkdirSync(path.dirname(outputWavPath), { recursive: true });
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      inputWavPath,
      '-af',
      'alimiter=limit=0.89:attack=2:release=50:level=disabled',
      '-c:a',
      'pcm_s16le',
      outputWavPath,
    ],
    { timeout: 30_000 },
  );
  return { applied: true, metrics: inspectWavBuffer(fs.readFileSync(outputWavPath)) };
}

/**
 * Synthesizes a single Bangla (or configured locale) line using the existing disk cache,
 * enforcing consistent character voice identity, context-aware delivery direction, and
 * WAV quality inspection.
 */
export async function synthesizeBanglaLineWithCache(input: {
  lineId: string;
  text: string;
  speakerId: string;
  speakerName?: string;
  speakerVoiceId?: VoiceId | null;
  characterVoiceStyle?: string | null;
  emotionHint?: string | null;
  isNarrator?: boolean;
  expectedDurationSeconds?: number;
  cacheDir: string;
  language?: string;
  expressiveModel?: boolean;
  enableVocalBursts?: boolean;
  narratorVoiceId?: VoiceId;
  castVoicesInUse?: VoiceId[];
  synthesizer?: typeof synthesizeDialogueLine;
}): Promise<{
  audio: CachedDialogueAudioResult;
  direction: BanglaVoiceDirection;
  quality: TtsAudioQualityCheck;
}> {
  const direction = buildBanglaVoiceDirection({
    text: input.text,
    speakerVoiceId: input.speakerVoiceId,
    characterVoiceStyle: input.characterVoiceStyle,
    emotionHint: input.emotionHint,
    isNarrator: input.isNarrator,
    language: input.language ?? BANGLA_DEFAULT_LANGUAGE,
    expressiveModel: input.expressiveModel,
    enableVocalBursts: input.enableVocalBursts,
    narratorVoiceId: input.narratorVoiceId,
    castVoicesInUse: input.castVoicesInUse,
  });

  const line: DialogueLine = {
    id: input.lineId,
    speakerId: input.speakerId,
    text: direction.directedText,
    startOffsetSeconds: 0,
    estimatedDurationSeconds: input.expectedDurationSeconds ?? 4,
    emotion: direction.emotion === 'funny'
      ? 'happy'
      : direction.emotion === 'anger'
        ? 'angry'
        : direction.emotion === 'sad'
          ? 'sad'
          : direction.emotion === 'surprise'
            ? 'surprised'
            : 'neutral',
  };

  const character: CharacterDesign = {
    id: input.speakerId,
    name: input.speakerName ?? (direction.isNarrator ? 'Narrator' : input.speakerId),
    role: direction.isNarrator ? 'narrator' : 'lead',
    description: direction.isNarrator ? 'Bangla cinematic narrator' : 'Cinematic character',
    personality: direction.emotion,
    voiceId: direction.voiceId,
    voiceStyle: direction.style,
    heightScale: 1,
    buildScale: 1,
    palette: {
      skinHex: '#F1C7A3',
      hairHex: '#1F2937',
      shirtHex: '#3B82F6',
      pantsHex: '#1E293B',
      accentHex: '#F59E0B',
    },
    rigVersion: 'cinematic-bangla-vo',
  };

  const audio = await synthesizeDialogueLineWithCache(line, character, input.cacheDir, {
    expressive: Boolean(input.expressiveModel),
    language: direction.language,
    deliveryStyle: direction.style,
    synthesizer: input.synthesizer,
  });

  const quality = validateTtsAudioQuality(audio.wavBuffer, input.expectedDurationSeconds);
  return { audio, direction, quality };
}
