import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import { extractWavRmsEnvelope } from './lipSync.ts';
import type { CharacterDesign, DialogueLine, MusicCue, VoiceId } from './types.ts';

const execFileAsync = promisify(execFile);

// Dedicated v1beta client required for Gemini 3.8 TTS models.
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export interface SynthesizedLineResult {
  lineId: string;
  wavBuffer: Buffer;
  durationSeconds: number;
  rmsEnvelope: number[];
  modelUsed: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
}

function getWavDurationSeconds(wavBuffer: Buffer): number {
  if (wavBuffer.length < 44) return 0;
  let offset = 12;
  let byteRate = 48000;
  let dataSize = 0;
  while (offset + 8 <= wavBuffer.length) {
    const id = wavBuffer.subarray(offset, offset + 4).toString('ascii');
    const size = wavBuffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= wavBuffer.length) {
      byteRate = wavBuffer.readUInt32LE(body + 8);
    } else if (id === 'data') {
      dataSize = Math.min(size, wavBuffer.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  return byteRate > 0 ? Number((dataSize / byteRate).toFixed(3)) : 0;
}

/**
 * Synthesizes a real WAV dialogue clip using Gemini 3.8 TTS (unary WAV 24kHz mono 16-bit LE).
 * Never substitutes fake silent audio on API failure.
 */
export async function synthesizeDialogueLine(
  line: DialogueLine,
  character?: CharacterDesign,
  options: { expressive?: boolean } = {},
): Promise<SynthesizedLineResult> {
  if (!(process.env.GEMINI_API_KEY ?? '').trim()) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const voice: VoiceId = character?.voiceId ?? 'Kore';
  const style = character?.voiceStyle
    ? `${character.voiceStyle}; emotion: ${line.emotion}`
    : `Clear animated narrator; emotion: ${line.emotion}`;
  const modelUsed = options.expressive ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';

  const interaction = await audioAi.interactions.create({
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
          language: 'en-US',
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
 */
export async function generateProceduralSfx(
  outputPath: string,
  tag: NonNullable<MusicCue['sfxTag']>,
): Promise<void> {
  let expr = '0.4*sin(2*PI*880*t)*exp(-6*t)';
  let dur = 0.35;
  if (tag === 'whoosh') {
    expr = '0.35*(2*random(0)-1)*sin(PI*t/0.4)';
    dur = 0.4;
  } else if (tag === 'pop') {
    expr = '0.5*sin(2*PI*(320+900*t)*t)*exp(-14*t)';
    dur = 0.18;
  } else if (tag === 'chime' || tag === 'ding') {
    expr = '0.4*(sin(2*PI*1046.5*t)+0.5*sin(2*PI*1568*t))*exp(-3.5*t)';
    dur = 0.8;
  } else if (tag === 'footsteps') {
    expr = '0.45*sin(2*PI*110*t)*exp(-22*mod(t,0.35))';
    dur = 1.0;
  } else if (tag === 'thunder') {
    expr = '0.4*(2*random(0)-1)*exp(-1.5*t)';
    dur = 1.6;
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
      tag === 'thunder' ? 'lowpass=f=280' : 'highpass=f=60',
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
 * Mixes a scene's music bed, timed dialogue WAVs, and optional SFX into one
 * loudness-normalized stereo WAV locked precisely to sceneDurationSeconds.
 */
export async function mixSceneAudioTrack(params: {
  workDir: string;
  outputWavPath: string;
  sceneDurationSeconds: number;
  musicMood: MusicCue['mood'];
  sfxTag?: MusicCue['sfxTag'];
  dialogueClips: Array<{ filePath: string; startOffsetSeconds: number }>;
}): Promise<void> {
  fs.mkdirSync(params.workDir, { recursive: true });
  const bedPath = path.join(params.workDir, 'music_bed.wav');
  await generateProceduralMusicBed(bedPath, params.sceneDurationSeconds, params.musicMood, 0.08);

  const inputs: string[] = ['-i', bedPath];
  const filters: string[] = ['[0:a]aformat=sample_rates=48000:channel_layouts=stereo[bed]'];
  const mixLabels: string[] = ['[bed]'];
  let idx = 1;

  for (const clip of params.dialogueClips) {
    if (!fs.existsSync(clip.filePath)) continue;
    inputs.push('-i', clip.filePath);
    const delayMs = Math.max(0, Math.round(clip.startOffsetSeconds * 1000));
    const lbl = `[d${idx}]`;
    filters.push(`[${idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${delayMs}|${delayMs},volume=1.15${lbl}`);
    mixLabels.push(lbl);
    idx += 1;
  }

  if (params.sfxTag) {
    const sfxPath = path.join(params.workDir, `sfx_${params.sfxTag}.wav`);
    await generateProceduralSfx(sfxPath, params.sfxTag);
    inputs.push('-i', sfxPath);
    const lbl = `[sfx${idx}]`;
    filters.push(`[${idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=0.35${lbl}`);
    mixLabels.push(lbl);
    idx += 1;
  }

  const durStr = params.sceneDurationSeconds.toFixed(3);
  filters.push(
    `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0,atrim=0:${durStr},apad=whole_dur=${durStr}[outa]`,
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
}
