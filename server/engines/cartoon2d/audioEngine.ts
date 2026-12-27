import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import { extractWavRmsEnvelope } from './lipSync.ts';
import {
  buildVoiceDirectionForLanguage,
  normalizeGeminiVoice,
  normalizeVoiceLanguage,
} from '../voiceLanguage.ts';
import { defaultQuotaGovernance } from '../images/quotaLedger.ts';
import type { CharacterDesign, DialogueLine, EpisodeManifest, MusicCue, VoiceId } from './types.ts';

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

/**
 * Mixes a scene's procedural music bed, timed dialogue WAVs, and optional SFX cues into one
 * anti-clipped stereo WAV locked precisely to sceneDurationSeconds.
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
}): Promise<WavQualityMetrics> {
  fs.mkdirSync(params.workDir, { recursive: true });
  fs.mkdirSync(path.dirname(params.outputWavPath), { recursive: true });

  const hasDialogue = params.dialogueClips.some((c) => fs.existsSync(c.filePath));
  const bedVolume = params.musicVolume ?? (hasDialogue ? 0.065 : 0.09);
  const bedPath = path.join(params.workDir, 'music_bed.wav');
  await generateProceduralMusicBed(bedPath, params.sceneDurationSeconds, params.musicMood, bedVolume);

  const inputs: string[] = ['-i', bedPath];
  const filters: string[] = ['[0:a]aformat=sample_rates=48000:channel_layouts=stereo[bed]'];
  const mixLabels: string[] = ['[bed]'];
  let idx = 1;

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

  const durStr = params.sceneDurationSeconds.toFixed(3);
  // Anti-clipping peak limiter (-1.0 dBFS ceiling, no auto-makeup boost) + exact duration trim/pad for locked A/V sync.
  filters.push(
    `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.89:attack=2:release=50:level=disabled,atrim=0:${durStr},apad=whole_dur=${durStr}[outa]`,
  );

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
      params.outputWavPath,
    ],
    { timeout: 60_000 },
  );

  return inspectWavFile(params.outputWavPath);
}
