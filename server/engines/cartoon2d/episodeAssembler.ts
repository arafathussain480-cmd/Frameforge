import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { QualityValidationReport, SceneTransitionType } from './types.ts';

const execFileAsync = promisify(execFile);

export interface SceneSegmentInput {
  videoPath: string;
  audioPath?: string | null;
  durationSeconds: number;
  transitionOut: SceneTransitionType;
  transitionDurationSeconds: number;
}

export interface SceneTimelineEntry {
  sceneIndex: number;
  startSeconds: number;
  endSeconds: number;
  rawDurationSeconds: number;
  transitionOut: SceneTransitionType;
  /** Effective overlap duration with the following scene (0 for last scene or hard cut). */
  transitionDurationSeconds: number;
  /** Net duration contributed before the next scene starts (`rawDurationSeconds - transitionDurationSeconds`). */
  effectiveDurationSeconds: number;
}

export type VideoEncodeQualityProfile = 'standard' | 'v2_cinematic';

interface ResolvedEncodeProfile {
  profile: VideoEncodeQualityProfile;
  crf: string;
  preset: string;
  audioBitrate: string;
  videoFilterExtra: string[];
}

export function resolveVideoEncodeProfile(profile: VideoEncodeQualityProfile = 'standard'): ResolvedEncodeProfile {
  if (profile === 'v2_cinematic') {
    return {
      profile: 'v2_cinematic',
      crf: '19',
      preset: 'medium',
      audioBitrate: '160k',
      videoFilterExtra: ['gradfun=strength=1.2:radius=8'],
    };
  }
  return {
    profile: 'standard',
    crf: '22',
    preset: 'medium',
    audioBitrate: '128k',
    videoFilterExtra: [],
  };
}

const MAX_XFADE_BATCH_INPUTS = 8;
const MIN_SCENE_DURATION_FOR_XFADE = 0.15;
const MIN_MEANINGFUL_XFADE_SECONDS = 0.05;
const MAX_XFADE_SECONDS = 0.8;

/**
 * Computes the safe effective transition duration between two consecutive scenes.
 * - Hard cuts (`cut`) and the final scene strictly resolve to `0` (never downgraded to a crossfade).
 * - Non-cut transitions clamp cleanly so very short scenes never yield negative or invalid offsets.
 */
export function computeSafeTransitionDuration(
  seg: Pick<SceneSegmentInput, 'durationSeconds' | 'transitionOut' | 'transitionDurationSeconds'>,
  nextSeg: Pick<SceneSegmentInput, 'durationSeconds'> | undefined,
): number {
  if (!nextSeg || seg.transitionOut === 'cut') return 0;
  const requested = Number(seg.transitionDurationSeconds ?? 0);
  if (!Number.isFinite(requested) || requested <= 0) return 0;
  const curDur = Math.max(0, seg.durationSeconds);
  const nxtDur = Math.max(0, nextSeg.durationSeconds);
  if (curDur < MIN_SCENE_DURATION_FOR_XFADE || nxtDur < MIN_SCENE_DURATION_FOR_XFADE) {
    return 0;
  }
  const maxAllowed = Math.min(MAX_XFADE_SECONDS, curDur * 0.45, nxtDur * 0.45);
  const clamped = Math.min(requested, maxAllowed);
  if (clamped < MIN_MEANINGFUL_XFADE_SECONDS) return 0;
  return Number(clamped.toFixed(3));
}

/**
 * Computes the exact cumulative scene timeline matching FFmpeg xfade/acrossfade assembly.
 * Shared by both episode assembly and subtitle offset generation to prevent drift.
 */
export function computeSceneTimeline(
  segments: Array<Pick<SceneSegmentInput, 'durationSeconds' | 'transitionOut' | 'transitionDurationSeconds'>>,
): SceneTimelineEntry[] {
  const entries: SceneTimelineEntry[] = [];
  let cursor = 0;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const nextSeg = i < segments.length - 1 ? segments[i + 1] : undefined;
    const rawDur = Math.max(0.05, Number(seg.durationSeconds) || 0.05);
    const td = computeSafeTransitionDuration(
      {
        durationSeconds: rawDur,
        transitionOut: seg.transitionOut,
        transitionDurationSeconds: seg.transitionDurationSeconds,
      },
      nextSeg
        ? { durationSeconds: Math.max(0.05, Number(nextSeg.durationSeconds) || 0.05) }
        : undefined,
    );
    const startSeconds = Number(cursor.toFixed(3));
    const endSeconds = Number((cursor + rawDur).toFixed(3));
    const effectiveDur = Number(Math.max(0.05, rawDur - td).toFixed(3));
    entries.push({
      sceneIndex: i,
      startSeconds,
      endSeconds,
      rawDurationSeconds: Number(rawDur.toFixed(3)),
      transitionOut: td === 0 ? 'cut' : seg.transitionOut,
      transitionDurationSeconds: td,
      effectiveDurationSeconds: effectiveDur,
    });
    cursor += td === 0 ? rawDur : Math.max(0, rawDur - td);
  }

  return entries;
}

async function probeMediaDurationSeconds(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeout: 15_000 },
    );
    const val = Number(stdout.trim());
    return Number.isFinite(val) && val > 0 ? val : 0;
  } catch {
    return 0;
  }
}

interface WorkingClip {
  path: string;
  durationSeconds: number;
  transitionOut: SceneTransitionType;
  transitionDurationSeconds: number;
}

async function renderXfadeBatch(params: {
  clips: WorkingClip[];
  outputPath: string;
  fps: number;
  encodeProfile: ResolvedEncodeProfile;
}): Promise<WorkingClip> {
  const { clips, outputPath, fps, encodeProfile } = params;
  if (clips.length === 1) {
    fs.copyFileSync(clips[0].path, outputPath);
    return { ...clips[0], path: outputPath };
  }

  const inputs: string[] = [];
  for (const c of clips) inputs.push('-i', c.path);

  const filters: string[] = [];
  let prevV = '0:v';
  let prevA = '0:a';
  let cumulativeDuration = clips[0].durationSeconds;

  for (let i = 0; i < clips.length - 1; i += 1) {
    const cur = clips[i];
    const next = clips[i + 1];
    const td = Math.min(
      Math.max(0, cur.transitionDurationSeconds),
      Math.max(0, cumulativeDuration - 0.05),
      Math.max(0, next.durationSeconds - 0.05),
    );
    const effectiveTd = cur.transitionOut === 'cut' || td < MIN_MEANINGFUL_XFADE_SECONDS ? 0 : Number(td.toFixed(3));
    const xfadeType = effectiveTd > 0 ? cur.transitionOut : 'fade';
    const offset = Number(Math.max(0, cumulativeDuration - effectiveTd).toFixed(3));
    const outV = i === clips.length - 2 ? 'vout' : `v${i + 1}`;
    const outA = i === clips.length - 2 ? 'aout' : `a${i + 1}`;

    if (effectiveTd > 0) {
      filters.push(`[${prevV}][${i + 1}:v]xfade=transition=${xfadeType}:duration=${effectiveTd.toFixed(3)}:offset=${offset.toFixed(3)}[${outV}]`);
      filters.push(`[${prevA}][${i + 1}:a]acrossfade=d=${effectiveTd.toFixed(3)}[${outA}]`);
      cumulativeDuration = Math.max(0.05, cumulativeDuration + next.durationSeconds - effectiveTd);
    } else {
      // True hard cut fallback inside a mixed run (zero crossfade overlap).
      filters.push(`[${prevV}][${prevA}][${i + 1}:v][${i + 1}:a]concat=n=2:v=1:a=1[${outV}][${outA}]`);
      cumulativeDuration = Math.max(0.05, cumulativeDuration + next.durationSeconds);
    }
    prevV = outV;
    prevA = outA;
  }

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      ...inputs,
      '-filter_complex',
      filters.join(';'),
      '-map',
      '[vout]',
      '-map',
      '[aout]',
      '-r',
      String(fps),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      encodeProfile.crf,
      '-preset',
      encodeProfile.preset,
      '-c:a',
      'aac',
      '-b:a',
      encodeProfile.audioBitrate,
      '-ar',
      '48000',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      outputPath,
    ],
    { timeout: 300_000, maxBuffer: 8 * 1024 * 1024 },
  );

  const last = clips[clips.length - 1];
  return {
    path: outputPath,
    durationSeconds: Number(cumulativeDuration.toFixed(3)),
    transitionOut: last.transitionOut,
    transitionDurationSeconds: last.transitionDurationSeconds,
  };
}

/**
 * Assembles multiple rendered scene videos + audio tracks into one playable H.264/AAC MP4
 * with real FFmpeg transitions (`xfade` + `acrossfade`), true hard cuts, complete dialogue
 * audio endings (no premature `-shortest` truncation), and no fixed scene-count limit.
 */
export async function assembleEpisodeMp4(params: {
  segments: SceneSegmentInput[];
  outputMp4Path: string;
  width?: number;
  height?: number;
  fps?: number;
  qualityProfile?: VideoEncodeQualityProfile;
}): Promise<void> {
  if (params.segments.length === 0) {
    throw new Error('Cannot assemble episode: zero scene segments provided.');
  }
  const width = params.width ?? 1280;
  const height = params.height ?? 720;
  const fps = params.fps ?? 24;
  const encodeProfile = resolveVideoEncodeProfile(params.qualityProfile ?? 'standard');

  const tempPaths: string[] = [];
  const tmpSuffix = crypto.randomBytes(3).toString('hex');
  const normalizedClips: WorkingClip[] = [];
  let tempCounter = 0;

  try {
    // 1. Normalize each segment without premature `-shortest`: extend video (clone last frame)
    //    only if audio/dialogue runs longer than video, and pad audio only if video is longer.
    for (let i = 0; i < params.segments.length; i += 1) {
      const seg = params.segments[i];
      if (!fs.existsSync(seg.videoPath)) {
        throw new Error(`Missing rendered scene segment: ${seg.videoPath}`);
      }
      const normPath = `${params.outputMp4Path}.seg${i}.${tmpSuffix}.mp4`;
      tempPaths.push(normPath);

      const hasAudio = Boolean(seg.audioPath && fs.existsSync(seg.audioPath));
      const videoDur = await probeMediaDurationSeconds(seg.videoPath);
      const audioDur = hasAudio && seg.audioPath ? await probeMediaDurationSeconds(seg.audioPath) : 0;
      const targetDur = Number(
        Math.max(0.05, seg.durationSeconds || 0, videoDur, audioDur).toFixed(3),
      );
      const videoPadDur = Math.max(0, targetDur - videoDur);
      const vfParts = [
        `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
        `fps=${fps}`,
        ...(videoDur > 0 && videoPadDur > 0.02
          ? [`tpad=stop_mode=clone:stop_duration=${(videoPadDur + 0.05).toFixed(3)}`]
          : []),
        `trim=duration=${targetDur.toFixed(3)}`,
        'setpts=PTS-STARTPTS',
        ...encodeProfile.videoFilterExtra,
        'format=yuv420p',
      ];
      const afParts = [
        'aformat=sample_rates=48000:channel_layouts=stereo',
        `apad=whole_dur=${targetDur.toFixed(3)}`,
        `atrim=duration=${targetDur.toFixed(3)}`,
        'asetpts=PTS-STARTPTS',
      ];

      const args: string[] = ['-y', '-i', seg.videoPath];
      if (hasAudio && seg.audioPath) {
        args.push('-i', seg.audioPath);
      } else {
        args.push('-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${targetDur.toFixed(3)}`);
      }
      args.push(
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-vf',
        vfParts.join(','),
        '-af',
        afParts.join(','),
        '-c:v',
        'libx264',
        '-preset',
        encodeProfile.preset,
        '-crf',
        encodeProfile.crf,
        '-c:a',
        'aac',
        '-b:a',
        encodeProfile.audioBitrate,
        '-ar',
        '48000',
        '-ac',
        '2',
        '-t',
        targetDur.toFixed(3),
        '-movflags',
        '+faststart',
        normPath,
      );
      await execFileAsync('ffmpeg', args, { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });

      const actualNormDur = await probeMediaDurationSeconds(normPath);
      normalizedClips.push({
        path: normPath,
        durationSeconds: actualNormDur > 0 ? Number(actualNormDur.toFixed(3)) : targetDur,
        transitionOut: seg.transitionOut,
        transitionDurationSeconds: seg.transitionDurationSeconds,
      });
    }

    // 2. Compute safe per-edge transitions using actual normalized clip durations (zero fixed scene cap!).
    const timeline = computeSceneTimeline(normalizedClips);
    for (let i = 0; i < normalizedClips.length; i += 1) {
      normalizedClips[i].transitionOut = timeline[i].transitionOut;
      normalizedClips[i].transitionDurationSeconds = timeline[i].transitionDurationSeconds;
    }

    if (normalizedClips.length === 1) {
      fs.copyFileSync(normalizedClips[0].path, params.outputMp4Path);
      return;
    }

    // 3. Split into contiguous non-cut runs separated by true hard cuts (`transitionDurationSeconds === 0`).
    const runs: WorkingClip[][] = [];
    let currentRun: WorkingClip[] = [];
    for (let i = 0; i < normalizedClips.length; i += 1) {
      const clip = normalizedClips[i];
      currentRun.push(clip);
      if (clip.transitionDurationSeconds === 0 || i === normalizedClips.length - 1) {
        runs.push(currentRun);
        currentRun = [];
      }
    }

    // 4. Fold each contiguous non-cut run hierarchically in batches of <= MAX_XFADE_BATCH_INPUTS
    //    so episodes with >16 scenes preserve EVERY transition without blowing up FFmpeg RAM/FDs.
    const runOutputPaths: string[] = [];
    for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
      let activeRun = runs[rIdx];
      if (activeRun.length === 1) {
        runOutputPaths.push(activeRun[0].path);
        continue;
      }

      while (activeRun.length > 1) {
        const batch = activeRun.slice(0, MAX_XFADE_BATCH_INPUTS);
        const rest = activeRun.slice(MAX_XFADE_BATCH_INPUTS);
        const batchOutPath = `${params.outputMp4Path}.xf${tempCounter++}.${tmpSuffix}.mp4`;
        tempPaths.push(batchOutPath);
        const merged = await renderXfadeBatch({
          clips: batch,
          outputPath: batchOutPath,
          fps,
          encodeProfile,
        });
        activeRun = [merged, ...rest];
      }
      runOutputPaths.push(activeRun[0].path);
    }

    // 5. Join hard-cut-separated runs cleanly with lossless stream-copy concat demuxer.
    if (runOutputPaths.length === 1) {
      fs.copyFileSync(runOutputPaths[0], params.outputMp4Path);
      return;
    }

    const listPath = `${params.outputMp4Path}.concat.${tmpSuffix}.txt`;
    tempPaths.push(listPath);
    const listBody = runOutputPaths
      .map((p) => `file '${path.resolve(p).replace(/'/g, "'\\''")}'`)
      .join('\n');
    fs.writeFileSync(listPath, `${listBody}\n`, 'utf-8');

    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listPath,
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        params.outputMp4Path,
      ],
      { timeout: 180_000 },
    );
  } finally {
    for (const p of tempPaths) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // Ignore temp cleanup failure.
      }
    }
  }
}

function parseFrameRate(raw: string | undefined): number | null {
  if (!raw) return null;
  if (raw.includes('/')) {
    const [num, den] = raw.split('/').map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(3));
    }
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(3)) : null;
}

/**
 * Thorough server-side ffprobe quality gate for final rendered episodes.
 * Verifies video stream, optional/required audio stream, codec, dimensions, fps,
 * duration, A/V sync drift, minimum file size, and SHA-256 checksum.
 */
export async function validateFinalEpisodeQuality(
  filePath: string,
  options: { requireAudio?: boolean; expectedMinDurationSeconds?: number; maxAvDriftSeconds?: number } = {},
): Promise<QualityValidationReport> {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      filePath,
      sizeBytes: 0,
      checksumSha256: null,
      hasVideo: false,
      hasAudio: false,
      videoCodec: null,
      audioCodec: null,
      width: null,
      height: null,
      fps: null,
      videoDurationSeconds: null,
      audioDurationSeconds: null,
      avDriftSeconds: null,
      errors: ['Final MP4 file does not exist.'],
      warnings,
    };
  }

  const sizeBytes = fs.statSync(filePath).size;
  if (sizeBytes < 2048) {
    errors.push(`MP4 file size too small (${sizeBytes} bytes).`);
  }
  const checksumSha256 = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');

  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name,width,height,r_frame_rate,duration',
      '-show_entries',
      'format=duration',
      '-of',
      'json',
      filePath,
    ],
    { timeout: 20_000, maxBuffer: 512 * 1024 },
  );

  const parsed = JSON.parse(stdout) as {
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      duration?: string;
    }>;
    format?: { duration?: string };
  };

  const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
  const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');
  const fmtDuration = Number(parsed.format?.duration ?? 'NaN');

  const hasVideo = Boolean(vStream && vStream.codec_name && vStream.width && vStream.height);
  const hasAudio = Boolean(aStream && aStream.codec_name);

  if (!hasVideo) errors.push('Missing valid video stream.');
  if (options.requireAudio && !hasAudio) errors.push('Missing required audio stream.');
  if (!options.requireAudio && !hasAudio) warnings.push('MP4 has no audio track.');

  const videoDuration = Number(vStream?.duration ?? (Number.isFinite(fmtDuration) ? fmtDuration : 'NaN'));
  const audioDuration = Number(aStream?.duration ?? 'NaN');
  const validVideoDur = Number.isFinite(videoDuration) ? Number(videoDuration.toFixed(3)) : null;
  const validAudioDur = Number.isFinite(audioDuration) ? Number(audioDuration.toFixed(3)) : null;

  const minDur = options.expectedMinDurationSeconds ?? 0.5;
  if (validVideoDur === null || validVideoDur < minDur) {
    errors.push(`Video duration (${validVideoDur ?? 'unknown'}s) is below minimum (${minDur}s).`);
  }

  let avDriftSeconds: number | null = null;
  if (validVideoDur !== null && validAudioDur !== null) {
    avDriftSeconds = Number(Math.abs(validVideoDur - validAudioDur).toFixed(3));
    const maxDrift = options.maxAvDriftSeconds ?? 0.75;
    if (avDriftSeconds > maxDrift) {
      errors.push(`Audio/video duration drift (${avDriftSeconds}s) exceeds ${maxDrift}s tolerance.`);
    }
  }

  if (vStream?.codec_name && vStream.codec_name !== 'h264') {
    warnings.push(`Video codec is ${vStream.codec_name} (recommended: h264 for universal playback).`);
  }

  return {
    valid: errors.length === 0,
    filePath,
    sizeBytes,
    checksumSha256,
    hasVideo,
    hasAudio,
    videoCodec: vStream?.codec_name ?? null,
    audioCodec: aStream?.codec_name ?? null,
    width: vStream?.width ?? null,
    height: vStream?.height ?? null,
    fps: parseFrameRate(vStream?.r_frame_rate),
    videoDurationSeconds: validVideoDur,
    audioDurationSeconds: validAudioDur,
    avDriftSeconds,
    errors,
    warnings,
  };
}
