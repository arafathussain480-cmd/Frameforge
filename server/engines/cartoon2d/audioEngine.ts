import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import { extractWavRmsEnvelope } from './lipSync.ts';
import {
  buildVoiceDirectionForLanguage,
  inspectVoiceAudioQuality,
  normalizeGeminiVoice,
  normalizeVoiceLanguage,
  type SupportedVoiceLanguage,
} from '../voiceLanguage.ts';
import { defaultQuotaGovernance } from '../images/quotaLedger.ts';
import type {
  CharacterDesign,
  DialogueLine,
  EnvironmentSpec,
  EpisodeManifest,
  LipSyncCue,
  MusicCue,
  TimeOfDayPreset,
  VoiceId,
} from './types.ts';

const execFileAsync = promisify(execFile);

function normalizeKey(raw?: string): string {
  let cleaned = (raw ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function redactKey(message: string): string {
  const key = normalizeKey(process.env.GEMINI_API_KEY);
  let out = message;
  if (key && key.length >= 8) {
    out = out.split(key).join('[REDACTED]');
  }
  return out.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]');
}

let cachedAudioAiKey = normalizeKey(process.env.GEMINI_API_KEY);
// Dedicated v1beta client required for Gemini 3.8 TTS models.
let audioAi = new GoogleGenAI({
  apiKey: cachedAudioAiKey || undefined,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

function getAudioAiClient(): GoogleGenAI {
  const currentKey = normalizeKey(process.env.GEMINI_API_KEY);
  if (currentKey !== cachedAudioAiKey) {
    cachedAudioAiKey = currentKey;
    audioAi = new GoogleGenAI({
      apiKey: currentKey || undefined,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return audioAi;
}

export type TtsModelId = 'pre-rendered-mithi' | 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';

export interface SynthesizedLineResult {
  lineId: string;
  wavBuffer: Buffer;
  durationSeconds: number;
  rmsEnvelope: number[];
  modelUsed: TtsModelId;
}

export interface CachedDialogueAudioResult extends SynthesizedLineResult {
  cacheKey: string;
  wavPath: string;
  cacheHit: boolean;
  voiceId: VoiceId;
}

export interface WavQualityMetrics {
  durationSeconds: number;
  peakAmplitude: number;
  clippedSamples: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  rmsAmplitude: number;
}

export interface PreparedDialogueClip {
  lineId: string;
  sceneId: string;
  speakerId: string;
  voiceId: VoiceId;
  filePath: string;
  startOffsetSeconds: number;
  estimatedDurationSeconds: number;
  actualDurationSeconds: number;
  durationDriftSeconds: number;
  cacheHit: boolean;
  cacheKey: string;
}

export interface PreparedSfxCue {
  tag: NonNullable<MusicCue['sfxTag']>;
  filePath: string;
  startOffsetSeconds: number;
  volume: number;
}

export interface EpisodeAudioPlan {
  ttsStatus: 'ready' | 'partial' | 'blocked_missing_credentials' | 'no_dialogue';
  ttsModel: TtsModelId;
  blockerReason: string | null;
  dialogueLineCount: number;
  synthesizedCount: number;
  cacheHitCount: number;
  failedLineCount: number;
  preservedLipSyncCueCount: number;
  sfxCueCount: number;
  maxSyncDriftSeconds: number;
  scenes: Array<{
    sceneId: string;
    durationSeconds: number;
    musicMood: MusicCue['mood'];
    dialogueClips: PreparedDialogueClip[];
    sfxCues: PreparedSfxCue[];
  }>;
  errors: string[];
}

export function getWavDurationSeconds(wavBuffer: Buffer): number {
  return inspectWavBuffer(wavBuffer).durationSeconds;
}

/**
 * Pure-Node RIFF PCM WAV inspector returning duration, peak amplitude, RMS energy,
 * and count of full-scale clipped samples (|sample| >= 32767).
 */
export function inspectWavBuffer(wavBuffer: Buffer): WavQualityMetrics {
  if (wavBuffer.length < 44 || wavBuffer.subarray(0, 4).toString('ascii') !== 'RIFF') {
    return {
      durationSeconds: 0,
      peakAmplitude: 0,
      clippedSamples: 0,
      sampleRate: 0,
      channels: 0,
      bitsPerSample: 0,
      rmsAmplitude: 0,
    };
  }

  let offset = 12;
  let byteRate = 48000;
  let sampleRate = 24000;
  let channels = 1;
  let bitsPerSample = 16;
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
  if (dataStart < 0 || dataSize <= 0 || bitsPerSample !== 16) {
    return { durationSeconds, peakAmplitude: 0, clippedSamples: 0, sampleRate, channels, bitsPerSample, rmsAmplitude: 0 };
  }

  const sampleCount = Math.floor(dataSize / 2);
  let peakInt = 0;
  let clippedSamples = 0;
  let sumSq = 0;

  for (let i = 0; i < sampleCount; i += 1) {
    const val = wavBuffer.readInt16LE(dataStart + i * 2);
    const abs = Math.abs(val);
    if (abs > peakInt) peakInt = abs;
    if (abs >= 32767) clippedSamples += 1;
    const norm = val / 32768;
    sumSq += norm * norm;
  }

  return {
    durationSeconds,
    peakAmplitude: Number((peakInt / 32768).toFixed(4)),
    clippedSamples,
    sampleRate,
    channels,
    bitsPerSample,
    rmsAmplitude: sampleCount > 0 ? Number(Math.sqrt(sumSq / sampleCount).toFixed(4)) : 0,
  };
}

export function inspectWavFile(filePath: string): WavQualityMetrics {
  if (!fs.existsSync(filePath)) {
    return inspectWavBuffer(Buffer.alloc(0));
  }
  return inspectWavBuffer(fs.readFileSync(filePath));
}

export function isTtsConfigured(): boolean {
  return Boolean(normalizeKey(process.env.GEMINI_API_KEY));
}

/**
 * Deterministic SHA-256 cache key so identical dialogue text + voice + emotion + model + language
 * is synthesized only once and reused across retries or scenes.
 * Keeps v1 hash identical for default en-US 2D cartoon lines so existing caches remain valid.
 */
export function computeTtsCacheKey(params: {
  text: string;
  voiceId: VoiceId;
  style: string;
  modelUsed: TtsModelId;
  language?: string;
  deliveryStyle?: string;
}): string {
  const language = (params.language ?? 'en-US').trim() || 'en-US';
  const deliveryStyle = (params.deliveryStyle ?? '').trim();
  const payload =
    language === 'en-US' && !deliveryStyle
      ? JSON.stringify({
          v: 1,
          model: params.modelUsed,
          voice: params.voiceId,
          style: params.style.trim(),
          text: params.text.trim(),
        })
      : JSON.stringify({
          v: 2,
          model: params.modelUsed,
          language,
          voice: params.voiceId,
          style: params.style.trim(),
          deliveryStyle,
          text: params.text.trim(),
        });
  return crypto.createHash('sha256').update(payload, 'utf-8').digest('hex').slice(0, 32);
}

function writeAtomic(targetPath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, targetPath);
}

function isRetryableTtsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|500|502|503|504|ETIMEDOUT|ECONNRESET|timeout)\b/i.test(msg);
}

/**
 * Synthesizes a real WAV dialogue clip using Gemini 3.8 TTS (unary WAV 24kHz mono 16-bit LE).
 * Never substitutes fake silent audio on API failure.
 */
export async function synthesizeDialogueLine(
  line: DialogueLine,
  character?: CharacterDesign,
  options: { expressive?: boolean; maxRetries?: number; language?: string; deliveryStyle?: string } = {},
): Promise<SynthesizedLineResult> {
  if (!isTtsConfigured()) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const voice: VoiceId = normalizeGeminiVoice(character?.voiceId, 'Kore');
  const language = (options.language ?? 'en-US').trim() || 'en-US';
  const style = options.deliveryStyle?.trim()
    ? options.deliveryStyle.trim()
    : character?.voiceStyle
      ? `${character.voiceStyle}; emotion: ${line.emotion}`
      : `Clear animated narrator; emotion: ${line.emotion}`;
  const modelUsed: TtsModelId = options.expressive ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';
  const maxRetries = Math.min(3, Math.max(1, options.maxRetries ?? 3));

  let lastError: unknown = null;
  const client = getAudioAiClient();
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      const interaction = await client.interactions.create({
        model: modelUsed,
        input: [
          {
            type: 'text',
            text: line.text,
            annotations: [
              {
                type: 'speech_metadata',
                style,
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [
            {
              language,
              voice,
            },
          ],
        },
        store: false,
      });

      const audio = interaction.output_audio;
      if (!audio?.data) {
        throw new Error(`TTS model (${modelUsed}) returned no audio data.`);
      }
      const wavBuffer = Buffer.from(audio.data, 'base64');
      const durationSeconds = getWavDurationSeconds(wavBuffer);
      const rmsEnvelope = extractWavRmsEnvelope(wavBuffer, 24);

      return {
        lineId: line.id,
        wavBuffer,
        durationSeconds: durationSeconds > 0 ? durationSeconds : line.estimatedDurationSeconds,
        rmsEnvelope,
        modelUsed,
      };
    } catch (err) {
      lastError = err;
      if (!isRetryableTtsError(err) || attempt >= maxRetries) {
        if (err instanceof Error) {
          throw new Error(redactKey(err.message));
        }
        throw new Error(redactKey(String(err)));
      }
      const delayMs = 800 * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError ?? new Error('TTS synthesis failed.');
}

/**
 * Synthesizes a dialogue line with persistent disk caching keyed by voice, style,
 * model, and text hash so identical clips are never billed/generated twice.
 */
export async function synthesizeDialogueLineWithCache(
  line: DialogueLine,
  character: CharacterDesign | undefined,
  cacheDir: string,
  options: {
    expressive?: boolean;
    language?: string;
    deliveryStyle?: string;
    synthesizer?: typeof synthesizeDialogueLine;
  } = {},
): Promise<CachedDialogueAudioResult> {
  const voiceId: VoiceId = character?.voiceId ?? 'Kore';
  const language = (options.language ?? 'en-US').trim() || 'en-US';
  const deliveryStyle = (options.deliveryStyle ?? '').trim();
  const style = deliveryStyle
    ? deliveryStyle
    : character?.voiceStyle
      ? `${character.voiceStyle}; emotion: ${line.emotion}`
      : `Clear animated narrator; emotion: ${line.emotion}`;
  const modelUsed: TtsModelId = options.expressive ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';
  const cacheKey = computeTtsCacheKey({
    text: line.text,
    voiceId,
    style,
    modelUsed,
    language,
    deliveryStyle: deliveryStyle || undefined,
  });
  const wavPath = path.join(cacheDir, 'tts', `${cacheKey}.wav`);
  const metaPath = path.join(cacheDir, 'tts', `${cacheKey}.json`);

  // Check explicit pre-rendered file path first.
  if (line.audioFilePath && fs.existsSync(line.audioFilePath)) {
    const wavBuffer = fs.readFileSync(line.audioFilePath);
    const metrics = inspectWavBuffer(wavBuffer);
    if (metrics.durationSeconds > 0) {
      return {
        lineId: line.id,
        wavBuffer,
        durationSeconds: metrics.durationSeconds,
        rmsEnvelope: extractWavRmsEnvelope(wavBuffer, 24),
        modelUsed,
        cacheKey,
        wavPath: line.audioFilePath,
        cacheHit: true,
        voiceId,
      };
    }
  }

  // Check deterministic content-addressed TTS cache.
  if (fs.existsSync(wavPath)) {
    const wavBuffer = fs.readFileSync(wavPath);
    const metrics = inspectWavBuffer(wavBuffer);
    if (metrics.durationSeconds > 0) {
      let cachedRms: number[] | null = null;
      if (fs.existsSync(metaPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as { rmsEnvelope?: number[] };
          if (Array.isArray(parsed.rmsEnvelope)) cachedRms = parsed.rmsEnvelope;
        } catch {
          cachedRms = null;
        }
      }
      return {
        lineId: line.id,
        wavBuffer,
        durationSeconds: metrics.durationSeconds,
        rmsEnvelope: cachedRms ?? extractWavRmsEnvelope(wavBuffer, 24),
        modelUsed,
        cacheKey,
        wavPath,
        cacheHit: true,
        voiceId,
      };
    }
  }

  const synthFn = options.synthesizer ?? synthesizeDialogueLine;
  const result = await synthFn(line, character, {
    expressive: options.expressive,
    language,
    deliveryStyle: deliveryStyle || undefined,
  });
  writeAtomic(wavPath, result.wavBuffer);
  writeAtomic(
    metaPath,
    JSON.stringify({
      cacheKey,
      voiceId,
      modelUsed: result.modelUsed,
      durationSeconds: result.durationSeconds,
      rmsEnvelope: result.rmsEnvelope,
      createdAt: new Date().toISOString(),
    }),
  );

  return {
    ...result,
    cacheKey,
    wavPath,
    cacheHit: false,
    voiceId,
  };
}

function moodFrequencies(mood: MusicCue['mood']): [number, number, number] {
  switch (mood) {
    case 'upbeat':
      return [261.63, 329.63, 392.0]; // C major
    case 'mysterious':
      return [220.0, 261.63, 311.13]; // A dim
    case 'dramatic':
      return [196.0, 233.08, 293.66]; // G minor
    case 'comedic':
      return [293.66, 369.99, 440.0]; // D major bright
    case 'resolution':
      return [261.63, 329.63, 493.88]; // Cmaj7
    case 'calm':
    default:
      return [220.0, 261.63, 329.63]; // A minor soft pad
  }
}

/**
 * Generates a real royalty-free procedural ambient music bed (WAV 24kHz stereo)
 * via FFmpeg lavfi synthesis — zero paid API cost and zero copyright risk.
 */
export async function generateProceduralMusicBed(
  outputPath: string,
  durationSeconds: number,
  mood: MusicCue['mood'],
  volume = 0.08,
): Promise<void> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const safeDur = Math.max(0.5, durationSeconds);
  const [f1, f2, f3] = moodFrequencies(mood);
  const fadeOutStart = Math.max(0, safeDur - Math.min(1.0, safeDur * 0.2));
  const expr = `0.33*(sin(2*PI*${f1}*t)+0.7*sin(2*PI*${f2}*t)+0.5*sin(2*PI*${f3}*t))*(0.7+0.3*sin(2*PI*0.25*t))`;

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `aevalsrc='${expr}':s=24000:d=${safeDur.toFixed(3)}`,
      '-af',
      `volume=${volume.toFixed(3)},lowpass=f=1200,afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${Math.min(1.0, safeDur * 0.2).toFixed(3)}`,
      '-c:a',
      'pcm_s16le',
      '-ac',
      '2',
      outputPath,
    ],
    { timeout: 60_000 },
  );
}

/**
 * Generates a short procedural sound effect cue via FFmpeg (zero external cost).
 * Supports all 7 MusicCue sfxTag values: whoosh, pop, ding, chime, footsteps, thunder, applause.
 */
export async function generateProceduralSfx(
  outputPath: string,
  tag: NonNullable<MusicCue['sfxTag']>,
): Promise<void> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  let expr = '0.4*sin(2*PI*880*t)*exp(-6*t)';
  let dur = 0.35;
  let filter = 'highpass=f=60';

  if (tag === 'whoosh') {
    expr = '0.35*(2*random(0)-1)*sin(PI*t/0.4)';
    dur = 0.4;
    filter = 'bandpass=f=650:width_type=h:w=900';
  } else if (tag === 'pop') {
    expr = '0.5*sin(2*PI*(320+900*t)*t)*exp(-14*t)';
    dur = 0.18;
  } else if (tag === 'chime' || tag === 'ding') {
    expr = '0.4*(sin(2*PI*1046.5*t)+0.5*sin(2*PI*1568*t))*exp(-3.5*t)';
    dur = 0.8;
  } else if (tag === 'footsteps') {
    expr = '0.45*sin(2*PI*110*t)*exp(-22*mod(t,0.35))';
    dur = 1.0;
    filter = 'lowpass=f=450';
  } else if (tag === 'thunder') {
    expr = '0.4*(2*random(0)-1)*exp(-1.5*t)';
    dur = 1.6;
    filter = 'lowpass=f=280';
  } else if (tag === 'applause') {
    expr = '0.38*(2*random(0)-1)*pow(sin(PI*t/1.8),0.6)*(0.4+0.6*abs(sin(2*PI*11*t)))';
    dur = 1.8;
    filter = 'bandpass=f=1800:width_type=h:w=1600';
  }
  else if (tag === 'birds') {
    expr = '0.18*sin(2*PI*(1900+420*sin(2*PI*3*t))*t)*exp(-1.1*mod(t,0.42))';
    dur = 1.7;
    filter = 'highpass=f=900';
  } else if (tag === 'water' || tag === 'rain') {
    expr = '0.22*(2*random(0)-1)*(0.65+0.35*sin(2*PI*5*t))';
    dur = tag === 'rain' ? 2.4 : 1.8;
    filter = tag === 'rain' ? 'bandpass=f=1500:width_type=h:w=2400' : 'lowpass=f=1100';
  } else if (tag === 'crowd') {
    expr = '0.16*(2*random(0)-1)*(0.5+0.5*sin(2*PI*2*t))';
    dur = 2.2;
    filter = 'bandpass=f=700:width_type=h:w=1100';
  } else if (tag === 'crickets') {
    expr = '0.18*sin(2*PI*4200*t)*pow(abs(sin(2*PI*7*t)),8)';
    dur = 2.0;
    filter = 'highpass=f=2500';
  } else if (tag === 'door') {
    expr = '0.35*sin(2*PI*(95-35*t)*t)*exp(-8*t)';
    dur = 0.65;
    filter = 'lowpass=f=500';
  } else if (tag === 'splash') {
    expr = '0.32*(2*random(0)-1)*exp(-3*t)*abs(sin(2*PI*18*t))';
    dur = 0.8;
    filter = 'bandpass=f=900:width_type=h:w=1500';
  } else if (tag === 'fire_crackle') {
    expr = '0.24*(2*random(0)-1)*pow(abs(sin(2*PI*9*t)),7)';
    dur = 1.8;
    filter = 'highpass=f=450';
  } else if (tag === 'wind') {
    expr = '0.22*(2*random(0)-1)*sin(PI*t/2)';
    dur = 2.0;
    filter = 'lowpass=f=700';
  }

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `aevalsrc='${expr}':s=24000:d=${dur}`,
      '-af',
      filter,
      '-c:a',
      'pcm_s16le',
      '-ac',
      '2',
      outputPath,
    ],
    { timeout: 30_000 },
  );
}

export type EnvironmentAmbienceKind =
  | 'rain_soft'
  | 'wind_breeze'
  | 'forest_birds'
  | 'night_crickets'
  | 'city_hum'
  | 'water_stream'
  | 'room_tone';

export function resolveEnvironmentAmbienceKind(
  envSpec?: EnvironmentSpec | null,
  timeOfDay?: TimeOfDayPreset,
): EnvironmentAmbienceKind | null {
  if (!envSpec && !timeOfDay) return null;
  if (envSpec?.weather === 'rain') return 'rain_soft';
  if (envSpec?.weather === 'wind' || envSpec?.weather === 'falling_leaves') return 'wind_breeze';

  const envType = envSpec?.environmentType;
  if (envType === 'river' || envType === 'beach') return 'water_stream';
  if (envType === 'forest' || envType === 'park' || envType === 'village') {
    return timeOfDay === 'night' || timeOfDay === 'dusk' ? 'night_crickets' : 'forest_birds';
  }
  if (envType === 'mountain' || envType === 'camp') {
    return timeOfDay === 'night' ? 'night_crickets' : 'wind_breeze';
  }
  if (envType === 'city' || envType === 'street' || envType === 'market') return 'city_hum';
  if (
    envType === 'house' ||
    envType === 'bedroom' ||
    envType === 'school' ||
    envType === 'classroom' ||
    envType === 'office' ||
    envType === 'hospital' ||
    envSpec?.kind === 'indoor'
  ) {
    return 'room_tone';
  }
  if (timeOfDay === 'night' || timeOfDay === 'dusk') return 'night_crickets';
  return 'room_tone';
}

/**
 * Generates a subtle procedural environmental ambient bed (24kHz stereo WAV via FFmpeg lavfi)
 * matching Phase 3 scene environment specs (rain, wind, forest birds, night crickets, city, river, indoor room tone).
 */
export async function generateProceduralAmbienceBed(
  outputPath: string,
  durationSeconds: number,
  kind: EnvironmentAmbienceKind,
  volume = 0.045,
): Promise<void> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const safeDur = Math.max(0.5, durationSeconds);
  const fadeDur = Math.min(0.4, safeDur * 0.18);
  const fadeOutStart = Math.max(0, safeDur - fadeDur);

  let expr = '0.18*(2*random(0)-1)';
  let filterChain = 'lowpass=f=420';

  if (kind === 'rain_soft') {
    expr = '0.32*(2*random(0)-1)*(0.82+0.18*sin(2*PI*0.35*t))';
    filterChain = 'highpass=f=500,lowpass=f=3600';
  } else if (kind === 'wind_breeze') {
    expr = '0.30*(2*random(0)-1)*(0.45+0.55*pow(sin(PI*0.22*t),2))';
    filterChain = 'bandpass=f=380:width_type=h:w=360';
  } else if (kind === 'water_stream') {
    expr = '0.28*(2*random(0)-1)*(0.65+0.35*sin(2*PI*0.6*t))';
    filterChain = 'bandpass=f=850:width_type=h:w=750';
  } else if (kind === 'forest_birds') {
    expr =
      '0.16*(2*random(0)-1)+0.22*sin(2*PI*(1850+450*sin(2*PI*6*t))*t)*max(0,sin(2*PI*0.45*t))';
    filterChain = 'highpass=f=220,lowpass=f=3400';
  } else if (kind === 'night_crickets') {
    expr =
      '0.12*(2*random(0)-1)+0.20*sin(2*PI*4100*t)*max(0,sin(2*PI*14*t))*max(0,sin(2*PI*0.5*t))';
    filterChain = 'highpass=f=200,lowpass=f=4800';
  } else if (kind === 'city_hum') {
    expr = '0.24*(2*random(0)-1)+0.16*sin(2*PI*95*t)+0.10*sin(2*PI*190*t)';
    filterChain = 'lowpass=f=520';
  } else {
    // room_tone
    expr = '0.12*(2*random(0)-1)+0.06*sin(2*PI*60*t)';
    filterChain = 'lowpass=f=260';
  }

  const tmpPath = `${outputPath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp.wav`;
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `aevalsrc='${expr}':s=24000:d=${safeDur.toFixed(3)}`,
        '-af',
        `${filterChain},volume=${Math.max(0.01, Math.min(0.25, volume)).toFixed(3)},afade=t=in:st=0:d=${fadeDur.toFixed(3)},afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeDur.toFixed(3)}`,
        '-c:a',
        'pcm_s16le',
        '-ac',
        '2',
        tmpPath,
      ],
      { timeout: 45_000 },
    );
    fs.renameSync(tmpPath, outputPath);
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

/**
 * Concatenates ordered dialogue chunk WAV files into one validated line WAV with smooth
 * natural micro-pauses between chunks. Uses atomic .tmp staging so corrupt files never leak.
 */
export async function concatenateWavSegments(input: {
  segments: Array<{ wavPath: string; pauseAfterMs?: number }>;
  outputWavPath: string;
  sampleRate?: number;
  channels?: number;
}): Promise<WavQualityMetrics> {
  const valid = input.segments.filter((s) => s.wavPath && fs.existsSync(s.wavPath));
  if (valid.length === 0) {
    throw new Error('No existing WAV segments provided for line concatenation.');
  }
  const targetRate = input.sampleRate ?? 24000;
  const targetChannels = input.channels ?? 1;
  const channelLayout = targetChannels === 2 ? 'stereo' : 'mono';
  fs.mkdirSync(path.dirname(input.outputWavPath), { recursive: true });
  const tmpOut = `${input.outputWavPath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp.wav`;

  try {
    if (valid.length === 1) {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          path.resolve(valid[0].wavPath),
          '-af',
          `aformat=sample_rates=${targetRate}:channel_layouts=${channelLayout}`,
          '-c:a',
          'pcm_s16le',
          '-ar',
          String(targetRate),
          '-ac',
          String(targetChannels),
          tmpOut,
        ],
        { timeout: 45_000 },
      );
    } else {
      const inputs: string[] = [];
      const filters: string[] = [];
      const concatLabels: string[] = [];
      valid.forEach((seg, idx) => {
        inputs.push('-i', path.resolve(seg.wavPath));
        const padSec =
          idx < valid.length - 1
            ? Math.max(0.06, Math.min(1.5, (seg.pauseAfterMs ?? 200) / 1000))
            : 0;
        const padFilter = padSec > 0 ? `,apad=pad_dur=${padSec.toFixed(3)}` : '';
        const lbl = `[s${idx}]`;
        filters.push(
          `[${idx}:a]aformat=sample_rates=${targetRate}:channel_layouts=${channelLayout}${padFilter}${lbl}`,
        );
        concatLabels.push(lbl);
      });
      filters.push(`${concatLabels.join('')}concat=n=${valid.length}:v=0:a=1[out]`);
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          ...inputs,
          '-filter_complex',
          filters.join(';'),
          '-map',
          '[out]',
          '-c:a',
          'pcm_s16le',
          '-ar',
          String(targetRate),
          '-ac',
          String(targetChannels),
          tmpOut,
        ],
        { timeout: 60_000 },
      );
    }

    const metrics = inspectWavFile(tmpOut);
    if (metrics.durationSeconds <= 0.05 || metrics.sampleRate < 8000) {
      throw new Error('Concatenated line WAV failed integrity inspection.');
    }
    fs.renameSync(tmpOut, input.outputWavPath);
    return metrics;
  } finally {
    if (fs.existsSync(tmpOut)) {
      try {
        fs.unlinkSync(tmpOut);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

/**
 * Generates or reuses a cached procedural SFX WAV file so identical tags are built once per job.
 */
export async function getOrCreateCachedSfx(
  cacheDir: string,
  tag: NonNullable<MusicCue['sfxTag']>,
): Promise<string> {
  const sfxPath = path.join(cacheDir, 'sfx', `${tag}.wav`);
  if (fs.existsSync(sfxPath) && inspectWavFile(sfxPath).durationSeconds > 0.05) {
    return sfxPath;
  }
  await generateProceduralSfx(sfxPath, tag);
  return sfxPath;
}

/**
 * Prepares cached dialogue TTS WAVs and procedural SFX WAVs for every scene in a manifest.
 * Preserves existing lipSyncCues intact and never exposes credentials or fabricates speech audio.
 */
export async function prepareEpisodeAudioAssets(
  manifest: EpisodeManifest,
  options: {
    cacheDir: string;
    expressive?: boolean;
    language?: string;
    requireTts?: boolean;
    /** Explicit opt-in required to allow Gemini TTS synthesis when a line has no pre-rendered Mithi WAV. Defaults to false. */
    allowGeminiFallback?: boolean;
    synthesizer?: typeof synthesizeDialogueLine;
  },
): Promise<EpisodeAudioPlan> {
  const charById = new Map(manifest.characters.map((c) => [c.id, c]));
  const totalDialogueLines = manifest.scenes.reduce((sum, s) => sum + (s.dialogue?.length ?? 0), 0);
  const preservedLipSyncCueCount = manifest.scenes.reduce((sum, s) => sum + (s.lipSyncCues?.length ?? 0), 0);
  const allowGeminiFallback = options.allowGeminiFallback === true;
  const fallbackGeminiModel: TtsModelId = options.expressive ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';
  let ttsModel: TtsModelId = allowGeminiFallback ? fallbackGeminiModel : 'pre-rendered-mithi';
  let usedGeminiSynthesis = false;
  let preRenderedCount = 0;
  const hasKeyOrMock = Boolean(options.synthesizer) || (allowGeminiFallback && isTtsConfigured());

  let synthesizedCount = 0;
  let cacheHitCount = 0;
  let failedLineCount = 0;
  let sfxCueCount = 0;
  let maxSyncDriftSeconds = 0;
  let blockedMissingCreds = false;
  const errors: string[] = [];
  const planScenes: EpisodeAudioPlan['scenes'] = [];

  for (const scene of manifest.scenes) {
    const musicMood: MusicCue['mood'] = scene.musicCues?.[0]?.mood ?? 'calm';
    const sfxCues: PreparedSfxCue[] = [];
    for (const cue of scene.musicCues ?? []) {
      if (!cue.sfxTag) continue;
      const sfxPath = await getOrCreateCachedSfx(options.cacheDir, cue.sfxTag);
      sfxCues.push({
        tag: cue.sfxTag,
        filePath: sfxPath,
        startOffsetSeconds: Math.max(0, cue.startOffsetSeconds ?? 0),
        volume: Math.min(0.45, Math.max(0.15, (cue.intensity ?? 0.4) * 0.65)),
      });
      sfxCueCount += 1;
    }

    const dialogueClips: PreparedDialogueClip[] = [];
    for (const line of scene.dialogue ?? []) {
      const character = charById.get(line.speakerId);
      const hasLocalOverride = Boolean(line.audioFilePath && fs.existsSync(line.audioFilePath));
      if (!hasLocalOverride && !hasKeyOrMock) {
        blockedMissingCreds = true;
        failedLineCount += 1;
        const msg = allowGeminiFallback
          ? `Line ${scene.id}/${line.id} has no pre-rendered Mithi WAV and GEMINI_API_KEY is not configured.`
          : `Line ${scene.id}/${line.id} has no pre-rendered Mithi WAV (Gemini TTS fallback is disabled by default).`;
        errors.push(msg);
        continue;
      }

      if (!hasLocalOverride && !options.synthesizer && allowGeminiFallback) {
        // Explicit opt-in Gemini backup path: enforce free-tier quota guard before calling upstream.
        const quota = await defaultQuotaGovernance.checkAndRecordUsage({
          category: 'gemini_tts',
          provider: 'google-gemini-tts',
          units: 1,
          usageSource: 'estimated_unreported',
          idempotencyKey: `gemini-tts:${manifest.id}:${scene.id}:${line.id}`,
          productionRunId: manifest.id,
          enforceLimit: true,
        });
        if (!quota.allowed && quota.reason !== 'duplicate') {
          failedLineCount += 1;
          errors.push(`${scene.id}/${line.id}: ${quota.message}`);
          if (options.requireTts) {
            throw new Error(`Gemini TTS backup blocked by free-tier quota at ${scene.id}/${line.id}: ${quota.message}`);
          }
          continue;
        }
        usedGeminiSynthesis = true;
        console.log(
          `[FREE-CHAIN] voice: ${scene.id}/${line.id} missing pre-rendered Mithi WAV -> explicit opt-in backup ${fallbackGeminiModel} invoked.`,
        );
      }

      try {
        const castVoicesInUse = manifest.characters.map((c) => c.voiceId);
        const episodeVoiceRegistry = new Map<string, VoiceId>();
        for (const c of manifest.characters) {
          episodeVoiceRegistry.set(c.id.trim().toLowerCase(), normalizeGeminiVoice(c.voiceId, 'Kore'));
        }
        const resolvedLanguage = options.language
          ? normalizeVoiceLanguage(options.language, '2d_cartoon')
          : manifest.language
            ? normalizeVoiceLanguage(manifest.language, '2d_cartoon')
            : undefined;
        const direction = resolvedLanguage
          ? buildVoiceDirectionForLanguage({
              text: line.text,
              language: resolvedLanguage,
              speakerId: line.speakerId,
              speakerVoiceId: character?.voiceId ?? null,
              characterVoiceStyle: character?.voiceStyle ?? null,
              emotionHint: line.emotion,
              isNarrator: line.speakerId === 'narrator' || !character,
              expressiveModel: Boolean(options.expressive),
              enableVocalBursts: false,
              castVoicesInUse,
              voiceRegistry: episodeVoiceRegistry,
            })
          : null;
        const res = await synthesizeDialogueLineWithCache(line, character, options.cacheDir, {
          expressive: options.expressive,
          language: resolvedLanguage,
          deliveryStyle: direction?.style,
          synthesizer: options.synthesizer,
        });
        if (res.cacheHit) {
          cacheHitCount += 1;
          if (hasLocalOverride) preRenderedCount += 1;
        } else {
          synthesizedCount += 1;
          if (!hasLocalOverride && !options.synthesizer) usedGeminiSynthesis = true;
        }

        const drift = Number(Math.abs(res.durationSeconds - line.estimatedDurationSeconds).toFixed(3));
        if (drift > maxSyncDriftSeconds) maxSyncDriftSeconds = drift;

        dialogueClips.push({
          lineId: line.id,
          sceneId: scene.id,
          speakerId: line.speakerId,
          voiceId: res.voiceId,
          filePath: res.wavPath,
          startOffsetSeconds: line.startOffsetSeconds,
          estimatedDurationSeconds: line.estimatedDurationSeconds,
          actualDurationSeconds: res.durationSeconds,
          durationDriftSeconds: drift,
          cacheHit: res.cacheHit,
          cacheKey: res.cacheKey,
        });
      } catch (err) {
        failedLineCount += 1;
        const msg = err instanceof Error ? err.message : 'TTS generation failed.';
        // Never leak keys in error summaries.
        errors.push(`${scene.id}/${line.id}: ${msg.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]')}`);
        if (options.requireTts) {
          throw new Error(`Required TTS synthesis failed at ${scene.id}/${line.id}: ${msg}`);
        }
      }
    }

    planScenes.push({
      sceneId: scene.id,
      durationSeconds: scene.durationSeconds,
      musicMood,
      dialogueClips,
      sfxCues,
    });
  }

  if (!usedGeminiSynthesis && preRenderedCount > 0) {
    ttsModel = 'pre-rendered-mithi';
  } else if (usedGeminiSynthesis) {
    ttsModel = fallbackGeminiModel;
  }

  let ttsStatus: EpisodeAudioPlan['ttsStatus'] = 'ready';
  let blockerReason: string | null = null;
  if (totalDialogueLines === 0) {
    ttsStatus = 'no_dialogue';
  } else if (blockedMissingCreds && synthesizedCount === 0 && cacheHitCount === 0) {
    ttsStatus = 'blocked_missing_credentials';
    blockerReason = allowGeminiFallback
      ? 'No pre-rendered Mithi WAV files provided and GEMINI_API_KEY is not configured.'
      : 'No pre-rendered Mithi WAV files provided. Generate voices via Mithi on the app server first (Gemini TTS fallback is disabled by default).';
    if (!errors.includes(blockerReason)) errors.push(blockerReason);
  } else if (failedLineCount > 0) {
    ttsStatus = 'partial';
    blockerReason = `${failedLineCount} of ${totalDialogueLines} dialogue line(s) could not be prepared.`;
  }

  return {
    ttsStatus,
    ttsModel,
    blockerReason,
    dialogueLineCount: totalDialogueLines,
    synthesizedCount,
    cacheHitCount,
    failedLineCount,
    preservedLipSyncCueCount,
    sfxCueCount,
    maxSyncDriftSeconds,
    scenes: planScenes,
    errors,
  };
}

export interface SceneAudioAlignmentReport {
  sceneId: string;
  valid: boolean;
  plannedDurationSeconds: number;
  actualMixedDurationSeconds: number;
  extendedBySeconds: number;
  dialogueCount: number;
  missingDialogueFiles: number;
  maxOverlapSeconds: number;
  errors: string[];
  warnings: string[];
}

export function validateSceneAudioAlignment(input: {
  sceneId: string;
  plannedDurationSeconds: number;
  dialogueClips: Array<{ filePath: string; startOffsetSeconds: number }>;
  mixedMetrics: WavQualityMetrics;
  maxAllowedDriftSeconds?: number;
}): SceneAudioAlignmentReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const maxDrift = input.maxAllowedDriftSeconds ?? 0.35;
  let missingDialogueFiles = 0;

  const intervals: Array<{ start: number; end: number }> = [];
  for (const clip of input.dialogueClips) {
    if (!fs.existsSync(clip.filePath)) {
      missingDialogueFiles += 1;
      errors.push(`Missing dialogue WAV file in scene ${input.sceneId}: ${path.basename(clip.filePath)}`);
      continue;
    }
    const m = inspectWavFile(clip.filePath);
    if (m.durationSeconds <= 0.05) {
      errors.push(`Invalid or empty dialogue WAV in scene ${input.sceneId}: ${path.basename(clip.filePath)}`);
      continue;
    }
    const start = Math.max(0, clip.startOffsetSeconds);
    intervals.push({ start, end: start + m.durationSeconds });
  }

  intervals.sort((a, b) => a.start - b.start);
  let maxOverlapSeconds = 0;
  for (let i = 1; i < intervals.length; i += 1) {
    const overlap = intervals[i - 1].end - intervals[i].start;
    if (overlap > maxOverlapSeconds) maxOverlapSeconds = overlap;
  }
  maxOverlapSeconds = Number(Math.max(0, maxOverlapSeconds).toFixed(3));
  if (maxOverlapSeconds > 0.25) {
    warnings.push(`Dialogue clips overlap by up to ${maxOverlapSeconds.toFixed(2)}s in scene ${input.sceneId}.`);
  }

  if (input.mixedMetrics.durationSeconds <= 0.05 || input.mixedMetrics.sampleRate <= 0) {
    errors.push(`Scene ${input.sceneId} mixed audio track has invalid duration or sample rate.`);
  }
  if (input.mixedMetrics.clippedSamples > 0) {
    warnings.push(
      `Scene ${input.sceneId} mixed audio contains ${input.mixedMetrics.clippedSamples} clipped sample(s).`,
    );
  }

  const maxClipEnd = intervals.reduce((mx, iv) => Math.max(mx, iv.end), 0);
  const expectedDur = Math.max(input.plannedDurationSeconds, maxClipEnd);
  const extendedBySeconds = Number(Math.max(0, maxClipEnd - input.plannedDurationSeconds).toFixed(3));
  if (extendedBySeconds > 0.25) {
    warnings.push(
      `Scene ${input.sceneId} dialogue extends ${extendedBySeconds.toFixed(2)}s past planned scene duration (${input.plannedDurationSeconds.toFixed(2)}s).`,
    );
  }
  if (
    input.mixedMetrics.durationSeconds > 0 &&
    Math.abs(input.mixedMetrics.durationSeconds - expectedDur) > maxDrift
  ) {
    errors.push(
      `Scene ${input.sceneId} mixed WAV duration (${input.mixedMetrics.durationSeconds.toFixed(2)}s) drifted from expected (${expectedDur.toFixed(2)}s).`,
    );
  }

  return {
    sceneId: input.sceneId,
    valid: errors.length === 0,
    plannedDurationSeconds: input.plannedDurationSeconds,
    actualMixedDurationSeconds: input.mixedMetrics.durationSeconds,
    extendedBySeconds,
    dialogueCount: input.dialogueClips.length,
    missingDialogueFiles,
    maxOverlapSeconds,
    errors,
    warnings,
  };
}

/**
 * Mixes a scene's procedural music bed, optional Phase 3 environmental ambience, timed dialogue WAVs,
 * and optional SFX cues into one anti-clipped stereo WAV locked precisely to sceneDurationSeconds.
 */
export async function mixSceneAudioTrack(params: {
  workDir: string;
  outputWavPath: string;
  sceneDurationSeconds: number;
  musicMood: MusicCue['mood'];
  sfxTag?: MusicCue['sfxTag'];
  sfxCues?: Array<{ filePath?: string; tag?: NonNullable<MusicCue['sfxTag']>; startOffsetSeconds?: number; volume?: number }>;
  dialogueClips: Array<{ filePath: string; startOffsetSeconds: number; volume?: number }>;
  musicVolume?: number;
  environmentAmbience?: {
    kind?: EnvironmentAmbienceKind | null;
    envSpec?: EnvironmentSpec | null;
    timeOfDay?: TimeOfDayPreset;
    volume?: number;
  } | null;
  boundaryFadeSeconds?: number;
}): Promise<WavQualityMetrics> {
  fs.mkdirSync(params.workDir, { recursive: true });
  fs.mkdirSync(path.dirname(params.outputWavPath), { recursive: true });

  const hasDialogue = params.dialogueClips.some((c) => fs.existsSync(c.filePath));
  let effectiveTrackDuration = Math.max(0.5, params.sceneDurationSeconds);
  for (const clip of params.dialogueClips) {
    if (!fs.existsSync(clip.filePath)) continue;
    const clipMetrics = inspectWavFile(clip.filePath);
    if (clipMetrics.durationSeconds > 0) {
      const clipEnd = Math.max(0, clip.startOffsetSeconds) + clipMetrics.durationSeconds;
      if (clipEnd > effectiveTrackDuration) effectiveTrackDuration = clipEnd;
    }
  }
  const bedVolume = params.musicVolume ?? (hasDialogue ? 0.065 : 0.09);
  const bedPath = path.join(params.workDir, 'music_bed.wav');
  await generateProceduralMusicBed(bedPath, effectiveTrackDuration, params.musicMood, bedVolume);

  const inputs: string[] = ['-i', bedPath];
  const filters: string[] = ['[0:a]aformat=sample_rates=48000:channel_layouts=stereo[bed]'];
  const mixLabels: string[] = ['[bed]'];
  let idx = 1;

  const resolvedAmbienceKind =
    params.environmentAmbience?.kind ??
    (params.environmentAmbience?.envSpec || params.environmentAmbience?.timeOfDay
      ? resolveEnvironmentAmbienceKind(params.environmentAmbience.envSpec, params.environmentAmbience.timeOfDay)
      : null);
  if (resolvedAmbienceKind) {
    const ambPath = path.join(params.workDir, `ambience_${resolvedAmbienceKind}.wav`);
    const weatherGain = params.environmentAmbience?.envSpec?.weatherIntensity
      ? 0.028 + 0.035 * Math.max(0, Math.min(1, params.environmentAmbience.envSpec.weatherIntensity))
      : 0.035;
    await generateProceduralAmbienceBed(
      ambPath,
      effectiveTrackDuration,
      resolvedAmbienceKind,
      params.environmentAmbience?.volume ?? (hasDialogue ? weatherGain * 0.75 : weatherGain),
    );
    if (fs.existsSync(ambPath)) {
      inputs.push('-i', ambPath);
      const lbl = `[amb${idx}]`;
      filters.push(`[${idx}:a]aformat=sample_rates=48000:channel_layouts=stereo${lbl}`);
      mixLabels.push(lbl);
      idx += 1;
    }
  }

  for (const clip of params.dialogueClips) {
    if (!fs.existsSync(clip.filePath)) continue;
    inputs.push('-i', clip.filePath);
    const delayMs = Math.max(0, Math.round(clip.startOffsetSeconds * 1000));
    const vol = Math.min(1.5, Math.max(0.2, clip.volume ?? 1.0));
    const lbl = `[d${idx}]`;
    filters.push(`[${idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${delayMs}|${delayMs},volume=${vol.toFixed(3)}${lbl}`);
    mixLabels.push(lbl);
    idx += 1;
  }

  // Merge legacy single sfxTag + new multi-cue sfxCues array.
  const combinedSfx: Array<{ filePath?: string; tag?: NonNullable<MusicCue['sfxTag']>; startOffsetSeconds?: number; volume?: number }> = [
    ...(params.sfxCues ?? []),
  ];
  if (params.sfxTag && combinedSfx.length === 0) {
    combinedSfx.push({ tag: params.sfxTag, startOffsetSeconds: 0, volume: 0.28 });
  }

  for (const sfx of combinedSfx) {
    let sfxFile = sfx.filePath;
    if (!sfxFile && sfx.tag) {
      sfxFile = path.join(params.workDir, `sfx_${sfx.tag}.wav`);
      await generateProceduralSfx(sfxFile, sfx.tag);
    }
    if (!sfxFile || !fs.existsSync(sfxFile)) continue;
    inputs.push('-i', sfxFile);
    const delayMs = Math.max(0, Math.round((sfx.startOffsetSeconds ?? 0) * 1000));
    const vol = Math.min(0.6, Math.max(0.05, sfx.volume ?? 0.28));
    const lbl = `[sfx${idx}]`;
    filters.push(`[${idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${delayMs}|${delayMs},volume=${vol.toFixed(3)}${lbl}`);
    mixLabels.push(lbl);
    idx += 1;
  }

  const durStr = effectiveTrackDuration.toFixed(3);
  const fadeSec =
    typeof params.boundaryFadeSeconds === 'number' && params.boundaryFadeSeconds > 0
      ? Math.min(0.25, Math.max(0.005, params.boundaryFadeSeconds))
      : 0;
  const fadeOutStart = Math.max(0, effectiveTrackDuration - fadeSec).toFixed(3);
  const fadeFilter =
    fadeSec > 0
      ? `,afade=t=in:st=0:d=${fadeSec.toFixed(3)},afade=t=out:st=${fadeOutStart}:d=${fadeSec.toFixed(3)}`
      : '';
  // Anti-clipping peak limiter (-1.0 dBFS ceiling, no auto-makeup boost) + exact duration trim/pad preserving full dialogue endings.
  filters.push(
    `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.89:attack=2:release=50:level=disabled,atrim=0:${durStr},apad=whole_dur=${durStr}${fadeFilter}[outa]`,
  );

  const tmpOut = `${params.outputWavPath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp.wav`;
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        ...inputs,
        '-filter_complex',
        filters.join(';'),
        '-map',
        '[outa]',
        '-c:a',
        'pcm_s16le',
        '-ar',
        '48000',
        '-ac',
        '2',
        tmpOut,
      ],
      { timeout: 60_000 },
    );
    fs.renameSync(tmpOut, params.outputWavPath);
  } finally {
    if (fs.existsSync(tmpOut)) {
      try {
        fs.unlinkSync(tmpOut);
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  return inspectWavFile(params.outputWavPath);
}

export interface ProsodyConditioningResult {
  wavBuffer: Buffer;
  sampleRate: number;
  channels: number;
  durationSeconds: number;
  applied: boolean;
  filterSummary: string;
}

/**
 * Applies optional, non-destructive FFmpeg post-synthesis acoustic conditioning
 * (gentle per-character pitch shift, speed tuning, soft tail release fade, and -1 dBFS limiter).
 * Falls back cleanly to original WAV bytes if FFmpeg fails or no conditioning is needed.
 */
export async function applyVoiceProsodyConditioning(input: {
  wavBuffer: Buffer;
  pitchSemitones?: number;
  speakingSpeed?: number;
  applyLimiterAndFade?: boolean;
  timeoutMs?: number;
}): Promise<ProsodyConditioningResult> {
  const baseMetrics = inspectWavBuffer(input.wavBuffer);
  if (baseMetrics.durationSeconds <= 0.05 || baseMetrics.sampleRate < 8000) {
    return {
      wavBuffer: input.wavBuffer,
      sampleRate: baseMetrics.sampleRate,
      channels: baseMetrics.channels,
      durationSeconds: baseMetrics.durationSeconds,
      applied: false,
      filterSummary: 'skipped_invalid_input',
    };
  }

  const pitch = Math.max(-4, Math.min(4, input.pitchSemitones ?? 0));
  const speed = Math.max(0.85, Math.min(1.18, input.speakingSpeed ?? 1.0));
  const hasPitch = Math.abs(pitch) >= 0.05;
  const hasSpeed = Math.abs(speed - 1.0) >= 0.015;
  const doPolish = Boolean(input.applyLimiterAndFade);

  if (!hasPitch && !hasSpeed && !doPolish) {
    return {
      wavBuffer: input.wavBuffer,
      sampleRate: baseMetrics.sampleRate,
      channels: baseMetrics.channels,
      durationSeconds: baseMetrics.durationSeconds,
      applied: false,
      filterSummary: 'passthrough',
    };
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-prosody-'));
  const inPath = path.join(workDir, 'in.wav');
  const outPath = path.join(workDir, 'out.wav');

  try {
    fs.writeFileSync(inPath, input.wavBuffer);
    const sr = baseMetrics.sampleRate || 24000;
    const filters: string[] = [];

    let netTempo = speed;
    if (hasPitch) {
      const pitchRatio = Math.pow(2, pitch / 12);
      const shiftedRate = Math.max(4000, Math.round(sr * pitchRatio));
      filters.push(`asetrate=${shiftedRate},aresample=${sr}`);
      netTempo = netTempo / pitchRatio;
    }

    // Clamp atempo to valid range by chaining if ever needed (already ~0.67..1.49 here).
    if (Math.abs(netTempo - 1.0) >= 0.008) {
      let rem = netTempo;
      while (rem < 0.5) {
        filters.push('atempo=0.5000');
        rem /= 0.5;
      }
      while (rem > 2.0) {
        filters.push('atempo=2.0000');
        rem /= 2.0;
      }
      filters.push(`atempo=${rem.toFixed(4)}`);
    }

    if (doPolish || hasPitch || hasSpeed) {
      filters.push('alimiter=limit=0.89:attack=2:release=50:level=disabled');
    }

    const filterChain = filters.join(',');
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        inPath,
        '-af',
        filterChain,
        '-c:a',
        'pcm_s16le',
        '-ar',
        String(sr),
        '-ac',
        String(Math.max(1, baseMetrics.channels)),
        outPath,
      ],
      { timeout: input.timeoutMs ?? 20_000 },
    );

    if (!fs.existsSync(outPath)) {
      return {
        wavBuffer: input.wavBuffer,
        sampleRate: baseMetrics.sampleRate,
        channels: baseMetrics.channels,
        durationSeconds: baseMetrics.durationSeconds,
        applied: false,
        filterSummary: 'fallback_missing_output',
      };
    }

    const outBuf = fs.readFileSync(outPath);
    const outMetrics = inspectWavBuffer(outBuf);
    if (outMetrics.durationSeconds <= 0.05 || outMetrics.rmsAmplitude <= 0.0005) {
      return {
        wavBuffer: input.wavBuffer,
        sampleRate: baseMetrics.sampleRate,
        channels: baseMetrics.channels,
        durationSeconds: baseMetrics.durationSeconds,
        applied: false,
        filterSummary: 'fallback_silent_output',
      };
    }

    return {
      wavBuffer: outBuf,
      sampleRate: outMetrics.sampleRate,
      channels: outMetrics.channels,
      durationSeconds: outMetrics.durationSeconds,
      applied: true,
      filterSummary: filterChain,
    };
  } catch {
    return {
      wavBuffer: input.wavBuffer,
      sampleRate: baseMetrics.sampleRate,
      channels: baseMetrics.channels,
      durationSeconds: baseMetrics.durationSeconds,
      applied: false,
      filterSummary: 'fallback_ffmpeg_error',
    };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup errors
    }
  }
}

export interface EpisodeAudioQcIssue {
  severity: 'error' | 'warning';
  code:
    | 'MISSING_FILE'
    | 'EMPTY_FILE'
    | 'CORRUPT_WAV'
    | 'BAD_SAMPLE_RATE'
    | 'CLIPPING'
    | 'SILENT_AUDIO'
    | 'EXCESS_SILENCE'
    | 'DURATION_MISMATCH'
    | 'LIPSYNC_DRIFT';
  sceneId: string;
  lineId?: string;
  message: string;
}

export interface EpisodeAudioQcReport {
  valid: boolean;
  language: SupportedVoiceLanguage;
  totalDialogueChecked: number;
  missingDialogueCount: number;
  corruptOrEmptyCount: number;
  clippedLineCount: number;
  lipSyncDriftCount: number;
  issues: EpisodeAudioQcIssue[];
  pronunciationAccuracy: 'requires_human_listening';
  emotionalNaturalness: 'requires_human_listening';
  humanListeningRequired: true;
}

/**
 * Performs comprehensive objective episode-level audio & lip-sync quality control
 * across all scenes: empty/missing files, corrupt headers, sample-rate errors,
 * clipping, dead-air silence, duration mismatches, and lip-sync audio drift.
 */
export function inspectEpisodeAudioQuality(input: {
  language: SupportedVoiceLanguage;
  fps?: number;
  scenes: Array<{
    sceneId: string;
    durationSeconds: number;
    dialogue: Array<{
      lineId: string;
      speakerId: string;
      text: string;
      filePath?: string | null;
      startOffsetSeconds: number;
      plannedDurationSeconds: number;
    }>;
    lipSyncCues?: LipSyncCue[];
    mixedAudioPath?: string | null;
  }>;
}): EpisodeAudioQcReport {
  const fps = input.fps ?? 24;
  const issues: EpisodeAudioQcIssue[] = [];
  let totalDialogueChecked = 0;
  let missingDialogueCount = 0;
  let corruptOrEmptyCount = 0;
  let clippedLineCount = 0;
  let lipSyncDriftCount = 0;

  for (const scene of input.scenes) {
    const activeLineEndsBySpeaker = new Map<string, number>();

    for (const line of scene.dialogue) {
      totalDialogueChecked += 1;
      if (!line.filePath || !fs.existsSync(line.filePath)) {
        missingDialogueCount += 1;
        issues.push({
          severity: 'error',
          code: 'MISSING_FILE',
          sceneId: scene.sceneId,
          lineId: line.lineId,
          message: `Missing dialogue WAV file for ${scene.sceneId}/${line.lineId}.`,
        });
        continue;
      }

      const stat = fs.statSync(line.filePath);
      if (!stat.isFile() || stat.size <= 44) {
        corruptOrEmptyCount += 1;
        issues.push({
          severity: 'error',
          code: 'EMPTY_FILE',
          sceneId: scene.sceneId,
          lineId: line.lineId,
          message: `Empty WAV file for ${scene.sceneId}/${line.lineId} (${stat.size} bytes).`,
        });
        continue;
      }

      const buf = fs.readFileSync(line.filePath);
      const rep = inspectVoiceAudioQuality(
        buf,
        input.language,
        line.text,
        line.plannedDurationSeconds,
      );

      if (!rep.valid && rep.errors.some((e) => /RIFF|PCM/i.test(e))) {
        corruptOrEmptyCount += 1;
        issues.push({
          severity: 'error',
          code: 'CORRUPT_WAV',
          sceneId: scene.sceneId,
          lineId: line.lineId,
          message: `Corrupt WAV header/PCM chunk in ${scene.sceneId}/${line.lineId}.`,
        });
        continue;
      }

      if (rep.sampleRate < 8000 || rep.channels < 1) {
        issues.push({
          severity: 'error',
          code: 'BAD_SAMPLE_RATE',
          sceneId: scene.sceneId,
          lineId: line.lineId,
          message: `Invalid WAV sample rate ${rep.sampleRate}Hz in ${scene.sceneId}/${line.lineId}.`,
        });
      } else if (rep.sampleRate < 16000) {
        issues.push({
          severity: 'warning',
          code: 'BAD_SAMPLE_RATE',
          sceneId: scene.sceneId,
          lineId: line.lineId,
          message: `Low sample rate ${rep.sampleRate}Hz in ${scene.sceneId}/${line.lineId} (<16000Hz).`,
        });
      }

      if (rep.isSilent) {
        issues.push({
          severity: 'error',
          code: 'SILENT_AUDIO',
          sceneId: scene.sceneId,
          lineId: line.lineId,
          message: `Silent WAV audio detected in ${scene.sceneId}/${line.lineId}.`,
        });
      } else if (rep.leadingSilenceMs > 600 || rep.trailingSilenceMs > 1200) {
        issues.push({
          severity: 'warning',
          code: 'EXCESS_SILENCE',
          sceneId: scene.sceneId,
          lineId: line.lineId,
          message: `Excess dead-air silence (lead=${rep.leadingSilenceMs}ms, trail=${rep.trailingSilenceMs}ms) in ${scene.sceneId}/${line.lineId}.`,
        });
      }

      if (rep.clippedSamples > 0) {
        clippedLineCount += 1;
        issues.push({
          severity: rep.clippingRatio > 0.02 ? 'error' : 'warning',
          code: 'CLIPPING',
          sceneId: scene.sceneId,
          lineId: line.lineId,
          message: `Audio clipping (${rep.clippedSamples} samples, ${(rep.clippingRatio * 100).toFixed(2)}%) in ${scene.sceneId}/${line.lineId}.`,
        });
      }

      if (
        line.plannedDurationSeconds > 0 &&
        Math.abs(rep.durationSeconds - line.plannedDurationSeconds) > Math.max(2.0, line.plannedDurationSeconds * 0.75)
      ) {
        issues.push({
          severity: 'warning',
          code: 'DURATION_MISMATCH',
          sceneId: scene.sceneId,
          lineId: line.lineId,
          message: `Dialogue WAV duration (${rep.durationSeconds.toFixed(2)}s) differs notably from planned (${line.plannedDurationSeconds.toFixed(2)}s).`,
        });
      }

      if (line.speakerId && line.speakerId !== 'narrator') {
        const audioEndSec = Math.max(0, line.startOffsetSeconds) + rep.durationSeconds;
        const prevEnd = activeLineEndsBySpeaker.get(line.speakerId) ?? 0;
        if (audioEndSec > prevEnd) activeLineEndsBySpeaker.set(line.speakerId, audioEndSec);
      }
    }

    // Check lip-sync cue alignment vs actual dialogue audio bounds
    if (scene.lipSyncCues && scene.lipSyncCues.length > 0) {
      for (const cue of scene.lipSyncCues) {
        if (cue.viseme === 'closed' || cue.openness <= 0.1) continue;
        const speakerAudioEndSec = activeLineEndsBySpeaker.get(cue.speakerId);
        if (speakerAudioEndSec === undefined) continue;
        const maxCueFrameAllowed = Math.round((speakerAudioEndSec + 0.125) * fps);
        if (cue.endFrame > maxCueFrameAllowed) {
          lipSyncDriftCount += 1;
          issues.push({
            severity: 'error',
            code: 'LIPSYNC_DRIFT',
            sceneId: scene.sceneId,
            message: `Speaker '${cue.speakerId}' open mouth cue ends at frame ${cue.endFrame}, past audio end frame ${maxCueFrameAllowed} in scene ${scene.sceneId}.`,
          });
          break;
        }
      }
    }

    if (scene.mixedAudioPath) {
      if (!fs.existsSync(scene.mixedAudioPath)) {
        issues.push({
          severity: 'error',
          code: 'MISSING_FILE',
          sceneId: scene.sceneId,
          message: `Missing mixed scene audio track for ${scene.sceneId}.`,
        });
      } else {
        const mixedMetrics = inspectWavFile(scene.mixedAudioPath);
        if (mixedMetrics.durationSeconds <= 0.05 || mixedMetrics.sampleRate < 8000) {
          issues.push({
            severity: 'error',
            code: 'CORRUPT_WAV',
            sceneId: scene.sceneId,
            message: `Corrupt or empty mixed scene audio in ${scene.sceneId}.`,
          });
        } else if (mixedMetrics.clippedSamples > 0) {
          issues.push({
            severity: 'warning',
            code: 'CLIPPING',
            sceneId: scene.sceneId,
            message: `Mixed scene audio in ${scene.sceneId} has ${mixedMetrics.clippedSamples} clipped sample(s).`,
          });
        }
      }
    }
  }

  return {
    valid: issues.every((i) => i.severity !== 'error'),
    language: input.language,
    totalDialogueChecked,
    missingDialogueCount,
    corruptOrEmptyCount,
    clippedLineCount,
    lipSyncDriftCount,
    issues,
    pronunciationAccuracy: 'requires_human_listening',
    emotionalNaturalness: 'requires_human_listening',
    humanListeningRequired: true,
  };
}
