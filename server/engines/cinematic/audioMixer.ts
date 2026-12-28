import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  generateProceduralMusicBed,
  getOrCreateCachedSfx,
  inspectWavFile,
  type WavQualityMetrics,
} from '../cartoon2d/audioEngine.ts';
import type { MusicCue } from '../cartoon2d/types.ts';
import type { SegmentTimelineOffset } from './movementEngine.ts';
import type { CinematicProjectManifest } from './types.ts';

const execFileAsync = promisify(execFile);

export interface CinematicAudioMixResult {
  ok: boolean;
  outputWavPath: string;
  metrics: WavQualityMetrics | null;
  mood: MusicCue['mood'];
  hasDialogue: boolean;
  hasMusicBed: boolean;
  sfxCount: number;
  duckingApplied: boolean;
  error: string | null;
}

export function inferCinematicMood(manifest: CinematicProjectManifest): MusicCue['mood'] {
  const text = [
    manifest.logline,
    manifest.lightingBible,
    ...manifest.shots.map((s) => `${s.lighting} ${s.subjectAction} ${s.dialogueText}`),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (/mystery|shadow|dark|night|thriller|suspense|fog|rain|storm|danger|রহস্য|অন্ধকার/.test(text)) {
    return 'mysterious';
  }
  if (/sad|grief|tear|memory|loss|lonely|quiet|farewell|emotional|দুঃখ|কান্না|স্মৃতি/.test(text)) {
    return 'dramatic';
  }
  if (/chase|run|journey|travel|mountain|city|fast|adventure|অভিযান/.test(text)) {
    return 'upbeat';
  }
  if (/smile|joy|celebrate|warm|happy|sunlight|festival|হাসি|আনন্দ/.test(text)) {
    return 'resolution';
  }
  return 'calm';
}

function inferShotSfxTag(subjectAction: string): MusicCue['sfxTag'] | null {
  const lower = (subjectAction ?? '').toLowerCase();
  if (/thunder|lightning|storm/.test(lower)) return 'thunder';
  if (/walk|step|footstep|pace|corridor|street/.test(lower)) return 'footsteps';
  if (/car|whoosh|rush|pass|wind|sweep/.test(lower)) return 'whoosh';
  if (/bell|doorbell|chime|phone|notification/.test(lower)) return 'chime';
  return null;
}

/**
 * Mixes cinematic Mithi voiceover/dialogue WAV with procedural mood-matched ambient score,
 * automatic dialogue-triggered ducking (sidechaincompress), procedural SFX cues locked to shot offsets,
 * and anti-clipping loudness normalization trimmed/padded to exact targetDurationSeconds.
 */
export async function mixCinematicEpisodeAudio(params: {
  manifest: CinematicProjectManifest;
  workDir: string;
  outputWavPath: string;
  targetDurationSeconds: number;
  voiceWavPath?: string | null;
  timelineOffsets?: SegmentTimelineOffset[];
}): Promise<CinematicAudioMixResult> {
  const safeDur = Math.max(0.5, Number(params.targetDurationSeconds) || params.manifest.targetDurationSeconds || 5);
  const durStr = safeDur.toFixed(3);
  const mood = inferCinematicMood(params.manifest);

  fs.mkdirSync(params.workDir, { recursive: true });
  fs.mkdirSync(path.dirname(params.outputWavPath), { recursive: true });

  const hasVoice = Boolean(params.voiceWavPath && fs.existsSync(params.voiceWavPath) && inspectWavFile(params.voiceWavPath).durationSeconds > 0.05);
  const bedPath = path.join(params.workDir, 'cinematic_music_bed.wav');

  try {
    // Generate slightly fuller music bed when ducked under dialogue so silence breathes naturally.
    await generateProceduralMusicBed(bedPath, safeDur, mood, hasVoice ? 0.14 : 0.1);

    const sfxEntries: Array<{ filePath: string; offsetSec: number; volume: number }> = [];
    for (let i = 0; i < params.manifest.shots.length; i += 1) {
      if (sfxEntries.length >= 4) break;
      const shot = params.manifest.shots[i];
      const tag = inferShotSfxTag(shot.subjectAction);
      if (!tag) continue;
      const sfxFile = await getOrCreateCachedSfx(params.workDir, tag);
      const offsetSec = params.timelineOffsets?.[i]?.startSeconds ?? 0;
      if (offsetSec < safeDur - 0.25) {
        sfxEntries.push({ filePath: sfxFile, offsetSec, volume: 0.22 });
      }
    }

    const inputs: string[] = ['-i', bedPath];
    const filters: string[] = ['[0:a]aformat=sample_rates=48000:channel_layouts=stereo[bedraw]'];
    const mixLabels: string[] = [];
    let nextInputIdx = 1;
    let duckingApplied = false;

    if (hasVoice && params.voiceWavPath) {
      inputs.push('-i', params.voiceWavPath);
      const vIdx = nextInputIdx;
      nextInputIdx += 1;
      // Split voice: one copy goes cleanly into the final mix, the other keys sidechain ducking on the music bed.
      filters.push(
        `[${vIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=1.08,asplit=2[voice_mix][voice_sc]`,
      );
      filters.push(
        '[bedraw][voice_sc]sidechaincompress=threshold=0.025:ratio=6:attack=35:release=380:makeup=1[bed_ducked]',
      );
      mixLabels.push('[bed_ducked]', '[voice_mix]');
      duckingApplied = true;
    } else {
      mixLabels.push('[bedraw]');
    }

    for (const sfx of sfxEntries) {
      if (!fs.existsSync(sfx.filePath)) continue;
      inputs.push('-i', sfx.filePath);
      const sIdx = nextInputIdx;
      nextInputIdx += 1;
      const delayMs = Math.max(0, Math.round(sfx.offsetSec * 1000));
      const lbl = `[sfx${sIdx}]`;
      filters.push(
        `[${sIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${delayMs}|${delayMs},volume=${sfx.volume.toFixed(3)}${lbl}`,
      );
      mixLabels.push(lbl);
    }

    const mixStage =
      mixLabels.length === 1
        ? `${mixLabels[0]}anull[mixed]`
        : `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0[mixed]`;

    filters.push(mixStage);
    filters.push(
      `[mixed]alimiter=limit=0.89:attack=2:release=50:level=disabled,atrim=0:${durStr},apad=whole_dur=${durStr}[outa]`,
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
      { timeout: 90_000, maxBuffer: 2 * 1024 * 1024 },
    );

    const metrics = inspectWavFile(params.outputWavPath);
    if (metrics.durationSeconds <= 0.1) {
      return {
        ok: false,
        outputWavPath: params.outputWavPath,
        metrics,
        mood,
        hasDialogue: hasVoice,
        hasMusicBed: true,
        sfxCount: sfxEntries.length,
        duckingApplied,
        error: 'Cinematic audio mix produced an empty WAV file.',
      };
    }

    return {
      ok: true,
      outputWavPath: params.outputWavPath,
      metrics,
      mood,
      hasDialogue: hasVoice,
      hasMusicBed: true,
      sfxCount: sfxEntries.length,
      duckingApplied,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      outputWavPath: params.outputWavPath,
      metrics: null,
      mood,
      hasDialogue: hasVoice,
      hasMusicBed: false,
      sfxCount: 0,
      duckingApplied: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Muxes a pre-mixed WAV audio stream onto an assembled MP4 without re-encoding video
 * using an atomic temp-file swap.
 */
export async function muxAudioOntoVideo(params: {
  inputMp4Path: string;
  audioWavPath: string;
  outputMp4Path: string;
}): Promise<{ ok: boolean; error: string | null }> {
  if (!fs.existsSync(params.inputMp4Path)) {
    return { ok: false, error: 'Video file missing before audio mux.' };
  }
  if (!fs.existsSync(params.audioWavPath)) {
    return { ok: false, error: 'Mixed audio WAV missing before audio mux.' };
  }
  fs.mkdirSync(path.dirname(params.outputMp4Path), { recursive: true });
  const tmpOut = `${params.outputMp4Path}.${process.pid}.${Date.now()}.mux.mp4`;
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        path.resolve(params.inputMp4Path),
        '-i',
        path.resolve(params.audioWavPath),
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-shortest',
        '-movflags',
        '+faststart',
        tmpOut,
      ],
      { timeout: 90_000, maxBuffer: 2 * 1024 * 1024 },
    );
    fs.renameSync(tmpOut, params.outputMp4Path);
    return { ok: true, error: null };
  } catch (err) {
    if (fs.existsSync(tmpOut)) {
      try {
        fs.unlinkSync(tmpOut);
      } catch {
        // ignore cleanup failure
      }
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
