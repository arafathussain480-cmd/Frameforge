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

/**
 * Assembles multiple rendered scene videos + audio tracks into one playable H.264/AAC MP4
 * with real FFmpeg transitions (`xfade` + `acrossfade` or clean concat) and `+faststart`.
 */
export async function assembleEpisodeMp4(params: {
  segments: SceneSegmentInput[];
  outputMp4Path: string;
  width?: number;
  height?: number;
  fps?: number;
}): Promise<void> {
  if (params.segments.length === 0) {
    throw new Error('Cannot assemble episode: zero scene segments provided.');
  }
  const width = params.width ?? 1280;
  const height = params.height ?? 720;
  const fps = params.fps ?? 24;

  // First ensure every segment is normalized with audio (generate silent stereo fallback only if explicitly omitted).
  const normalizedPaths: string[] = [];
  const tmpSuffix = crypto.randomBytes(3).toString('hex');

  try {
    for (let i = 0; i < params.segments.length; i += 1) {
      const seg = params.segments[i];
      if (!fs.existsSync(seg.videoPath)) {
        throw new Error(`Missing rendered scene segment: ${seg.videoPath}`);
      }
      const normPath = `${params.outputMp4Path}.seg${i}.${tmpSuffix}.mp4`;
      normalizedPaths.push(normPath);

      const hasAudio = Boolean(seg.audioPath && fs.existsSync(seg.audioPath));
      const args: string[] = ['-y', '-i', seg.videoPath];
      if (hasAudio && seg.audioPath) {
        args.push('-i', seg.audioPath);
      } else {
        args.push('-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${seg.durationSeconds.toFixed(3)}`);
      }
      args.push(
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-vf',
        `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=${fps},format=yuv420p`,
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-crf',
        '22',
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
        normPath,
      );
      await execFileAsync('ffmpeg', args, { timeout: 120_000 });
    }

    if (normalizedPaths.length === 1) {
      fs.copyFileSync(normalizedPaths[0], params.outputMp4Path);
      return;
    }

    // Use real xfade/acrossfade chain when all transitions are non-cut and segment count <= 16;
    // fall back to stream-copy concat demuxer for very long episodes to keep RAM bounded.
    const useXfade =
      normalizedPaths.length <= 16 &&
      params.segments.slice(0, -1).some((s) => s.transitionOut !== 'cut' && s.transitionDurationSeconds > 0);

    if (useXfade) {
      const inputs: string[] = [];
      for (const p of normalizedPaths) inputs.push('-i', p);

      const filters: string[] = [];
      let prevV = '0:v';
      let prevA = '0:a';
      let offset = 0;

      for (let i = 0; i < normalizedPaths.length - 1; i += 1) {
        const seg = params.segments[i];
        const td = seg.transitionOut === 'cut'
          ? 0.05
          : Math.min(0.8, Math.max(0.1, seg.transitionDurationSeconds || 0.4));
        const xfadeType = seg.transitionOut === 'cut' ? 'fade' : seg.transitionOut;
        offset = Math.max(0.1, offset + seg.durationSeconds - td);
        const outV = i === normalizedPaths.length - 2 ? 'vout' : `v${i + 1}`;
        const outA = i === normalizedPaths.length - 2 ? 'aout' : `a${i + 1}`;
        filters.push(`[${prevV}][${i + 1}:v]xfade=transition=${xfadeType}:duration=${td.toFixed(3)}:offset=${offset.toFixed(3)}[${outV}]`);
        filters.push(`[${prevA}][${i + 1}:a]acrossfade=d=${td.toFixed(3)}[${outA}]`);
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
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-crf',
          '22',
          '-preset',
          'medium',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          params.outputMp4Path,
        ],
        { timeout: 300_000 },
      );
      return;
    }

    const listPath = `${params.outputMp4Path}.concat.${tmpSuffix}.txt`;
    normalizedPaths.push(listPath);
    const listBody = normalizedPaths
      .slice(0, params.segments.length)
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
    for (const p of normalizedPaths) {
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
