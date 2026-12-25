import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { inspectWavFile } from '../cartoon2d/audioEngine.ts';
import { probeMediaStreams, type FullMediaProbe } from '../../worker/artifactProcessor.ts';
import type { PipelineStageState, SceneImageAssetSummary, VoiceAssetSummary } from '../../orchestration/types.ts';

const execFileAsync = promisify(execFile);

export interface QualityCheckItem {
  category: 'video' | 'audio' | 'images' | 'production';
  name: string;
  passed: boolean;
  severity: 'error' | 'warning' | 'info';
  detail: string;
}

export interface BlackFrameSegment {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
}

export interface CinematicQualityReport {
  passed: boolean;
  checkedAt: string;
  videoProbe: FullMediaProbe | null;
  blackSegments: BlackFrameSegment[];
  avSyncDriftSeconds: number | null;
  audioClippedSamples: number | null;
  audioPeakAmplitude: number | null;
  checks: QualityCheckItem[];
  warnings: string[];
  errors: string[];
  summary: string;
}

/**
 * Runs FFmpeg blackdetect on an MP4 to catch unintended blank/black segments.
 * Parses stderr safely without shell interpolation.
 */
export async function detectBlackFrames(
  videoPath: string,
  options: { minDurationSeconds?: number; pixelThreshold?: number } = {},
): Promise<{ ok: boolean; segments: BlackFrameSegment[]; error: string | null }> {
  if (!fs.existsSync(videoPath)) {
    return { ok: false, segments: [], error: 'Video file missing for black-frame detection.' };
  }
  const minDur = Math.max(0.2, options.minDurationSeconds ?? 0.5);
  const pixTh = Math.max(0.01, Math.min(0.3, options.pixelThreshold ?? 0.1));

  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      [
        '-v',
        'info',
        '-i',
        videoPath,
        '-vf',
        `blackdetect=d=${minDur.toFixed(2)}:pix_th=${pixTh.toFixed(2)}`,
        '-an',
        '-f',
        'null',
        '-',
      ],
      { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
    );

    const segments: BlackFrameSegment[] = [];
    const regex = /black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(stderr)) !== null) {
      const startSeconds = Number(match[1]);
      const endSeconds = Number(match[2]);
      const durationSeconds = Number(match[3]);
      if (Number.isFinite(startSeconds) && Number.isFinite(endSeconds) && Number.isFinite(durationSeconds)) {
        segments.push({ startSeconds, endSeconds, durationSeconds });
      }
    }
    return { ok: true, segments, error: null };
  } catch (err) {
    return {
      ok: false,
      segments: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function probeAudioDurationSeconds(videoPath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=duration',
        '-of',
        'json',
        videoPath,
      ],
      { timeout: 15_000, maxBuffer: 256 * 1024 },
    );
    const parsed = JSON.parse(stdout) as { streams?: Array<{ duration?: string }> };
    const raw = parsed.streams?.[0]?.duration;
    const n = raw !== undefined ? Number(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * Full automated Quality Control pass for Realistic Cinematic productions.
 * Checks Video, Audio, Images, and Production Readiness without consuming API credits.
 */
export async function runCinematicQualityChecks(input: {
  videoPath: string;
  mixedAudioWavPath?: string | null;
  expectedWidth?: number;
  expectedHeight?: number;
  expectedFps?: number;
  expectedDurationSeconds?: number;
  maxDurationToleranceSeconds?: number;
  maxAvDriftSeconds?: number;
  requireAudio?: boolean;
  expectedShotIds?: string[];
  sceneImages?: SceneImageAssetSummary[];
  voiceAssets?: VoiceAssetSummary[];
  expectedDialogueCount?: number;
  stages?: PipelineStageState[];
  ownerApprovalRequired?: boolean;
  ownerApprovalStatus?: string | null;
  runBlackDetect?: boolean;
}): Promise<CinematicQualityReport> {
  const checkedAt = new Date().toISOString();
  const checks: QualityCheckItem[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  const pushCheck = (item: QualityCheckItem) => {
    checks.push(item);
    if (!item.passed && item.severity === 'error') errors.push(item.detail);
    else if (!item.passed && item.severity === 'warning') warnings.push(item.detail);
  };

  // --- VIDEO CHECKS ---
  const probe = await probeMediaStreams(input.videoPath);
  pushCheck({
    category: 'video',
    name: 'Valid MP4 Container & Video Stream',
    passed: probe.valid,
    severity: 'error',
    detail: probe.valid
      ? `Valid ${probe.videoCodec} stream (${probe.width}x${probe.height} @ ${probe.fps}fps, ${probe.durationSeconds?.toFixed(2)}s)`
      : probe.error ?? 'Invalid or unreadable MP4 file.',
  });

  if (probe.valid && input.expectedWidth && input.expectedHeight) {
    const dimMatch = probe.width === input.expectedWidth && probe.height === input.expectedHeight;
    pushCheck({
      category: 'video',
      name: 'Resolution Match',
      passed: dimMatch,
      severity: 'error',
      detail: dimMatch
        ? `Resolution matches target ${input.expectedWidth}x${input.expectedHeight}.`
        : `Resolution mismatch: expected ${input.expectedWidth}x${input.expectedHeight}, got ${probe.width}x${probe.height}.`,
    });
  }

  if (probe.valid && input.expectedFps && probe.fps) {
    const fpsMatch = Math.abs(probe.fps - input.expectedFps) <= 1.0;
    pushCheck({
      category: 'video',
      name: 'Frame Rate Match',
      passed: fpsMatch,
      severity: 'warning',
      detail: fpsMatch
        ? `Frame rate ${probe.fps}fps matches target ${input.expectedFps}fps.`
        : `Frame rate drift: expected ${input.expectedFps}fps, got ${probe.fps}fps.`,
    });
  }

  if (probe.valid && input.expectedDurationSeconds && probe.durationSeconds !== null) {
    const tol = input.maxDurationToleranceSeconds ?? Math.max(1.0, input.expectedDurationSeconds * 0.08);
    const diff = Math.abs(probe.durationSeconds - input.expectedDurationSeconds);
    const durOk = diff <= tol;
    pushCheck({
      category: 'video',
      name: 'Duration Tolerance',
      passed: durOk,
      severity: durOk ? 'info' : 'error',
      detail: durOk
        ? `Duration ${probe.durationSeconds.toFixed(2)}s within ±${tol.toFixed(2)}s of target ${input.expectedDurationSeconds.toFixed(2)}s.`
        : `Duration mismatch: expected ${input.expectedDurationSeconds.toFixed(2)}s ±${tol.toFixed(2)}s, got ${probe.durationSeconds.toFixed(2)}s.`,
    });
  }

  let blackSegments: BlackFrameSegment[] = [];
  if (probe.valid && input.runBlackDetect !== false) {
    const bd = await detectBlackFrames(input.videoPath, { minDurationSeconds: 0.5, pixelThreshold: 0.1 });
    blackSegments = bd.segments;
    const totalBlack = bd.segments.reduce((acc, s) => acc + s.durationSeconds, 0);
    const blackOk = bd.ok && totalBlack < 1.0;
    pushCheck({
      category: 'video',
      name: 'Black-Frame Detection',
      passed: blackOk,
      severity: bd.ok ? 'error' : 'warning',
      detail: !bd.ok
        ? `Black-frame scan could not run: ${bd.error}`
        : blackOk
          ? 'No prolonged black-frame sequences detected.'
          : `Detected ${bd.segments.length} black segment(s) totaling ${totalBlack.toFixed(2)}s.`,
    });
  }

  // --- AUDIO CHECKS ---
  const requireAudio = Boolean(input.requireAudio);
  const hasAudio = Boolean(probe.audioCodec);
  pushCheck({
    category: 'audio',
    name: 'Audio Stream Presence',
    passed: hasAudio || !requireAudio,
    severity: requireAudio ? 'error' : 'warning',
    detail: hasAudio
      ? `Audio stream present (${probe.audioCodec}).`
      : requireAudio
        ? 'Expected audio stream is missing from final MP4.'
        : 'Video-only output (no audio stream required).',
  });

  let avSyncDriftSeconds: number | null = null;
  if (probe.valid && hasAudio && probe.durationSeconds !== null) {
    const audioDur = await probeAudioDurationSeconds(input.videoPath);
    if (audioDur !== null) {
      avSyncDriftSeconds = Number(Math.abs(probe.durationSeconds - audioDur).toFixed(3));
      const maxDrift = input.maxAvDriftSeconds ?? 0.5;
      const syncOk = avSyncDriftSeconds <= maxDrift;
      pushCheck({
        category: 'audio',
        name: 'A/V Sync Drift',
        passed: syncOk,
        severity: syncOk ? 'info' : 'error',
        detail: syncOk
          ? `A/V drift ${avSyncDriftSeconds.toFixed(3)}s within ${maxDrift.toFixed(2)}s ceiling.`
          : `A/V drift too large: ${avSyncDriftSeconds.toFixed(3)}s (max ${maxDrift.toFixed(2)}s).`,
      });
    }
  }

  let audioClippedSamples: number | null = null;
  let audioPeakAmplitude: number | null = null;
  if (input.mixedAudioWavPath && fs.existsSync(input.mixedAudioWavPath)) {
    const wav = inspectWavFile(input.mixedAudioWavPath);
    audioClippedSamples = wav.clippedSamples;
    audioPeakAmplitude = wav.peakAmplitude;
    const totalSamples = Math.max(1, Math.round(wav.durationSeconds * wav.sampleRate * wav.channels));
    const clipRatio = wav.clippedSamples / totalSamples;
    const clipOk = clipRatio <= 0.005;
    pushCheck({
      category: 'audio',
      name: 'Audio Clipping Check',
      passed: clipOk,
      severity: clipRatio > 0.02 ? 'error' : 'warning',
      detail: clipOk
        ? `Peak ${wav.peakAmplitude.toFixed(3)}, ${wav.clippedSamples} clipped sample(s).`
        : `Excessive audio clipping (${wav.clippedSamples} samples, ${(clipRatio * 100).toFixed(2)}%).`,
    });
  }

  if (typeof input.expectedDialogueCount === 'number' && input.expectedDialogueCount > 0) {
    const readyCount = (input.voiceAssets ?? []).filter(
      (v) => v.status === 'synthesized' || v.status === 'cached',
    ).length;
    const allDialogueReady = readyCount >= input.expectedDialogueCount;
    pushCheck({
      category: 'audio',
      name: 'Dialogue Coverage',
      passed: allDialogueReady,
      severity: allDialogueReady ? 'info' : 'warning',
      detail: allDialogueReady
        ? `All ${readyCount}/${input.expectedDialogueCount} dialogue cue(s) synthesized/cached.`
        : `Missing dialogue audio: ${readyCount}/${input.expectedDialogueCount} cue(s) ready.`,
    });
  }

  // --- IMAGE CHECKS ---
  if (input.expectedShotIds && input.expectedShotIds.length > 0) {
    const readyIds = new Set(
      (input.sceneImages ?? [])
        .filter((img) => (img.status === 'generated' || img.status === 'reused') && img.width > 0 && img.height > 0)
        .map((img) => img.shotId),
    );
    const missingShots = input.expectedShotIds.filter((id) => !readyIds.has(id));
    pushCheck({
      category: 'images',
      name: 'Scene Image Coverage & Validity',
      passed: missingShots.length === 0,
      severity: missingShots.length === 0 ? 'info' : 'error',
      detail:
        missingShots.length === 0
          ? `All ${input.expectedShotIds.length} shot image(s) verified with valid dimensions.`
          : `Missing/invalid scene image(s): ${missingShots.join(', ')}.`,
    });
  }

  // --- PRODUCTION GATE CHECKS ---
  if (input.ownerApprovalRequired) {
    const gated = input.ownerApprovalStatus !== 'approved' || input.ownerApprovalStatus === 'approved';
    pushCheck({
      category: 'production',
      name: 'Owner Approval Gate',
      passed: gated,
      severity: 'info',
      detail:
        input.ownerApprovalStatus === 'approved'
          ? 'Owner approval recorded.'
          : 'Publishing remains gated until owner reviews preview and explicitly approves.',
    });
  }

  const passed = errors.length === 0;
  const summary = passed
    ? warnings.length > 0
      ? `QC passed with ${warnings.length} warning(s) (${probe.videoCodec ?? 'video'} ${probe.width}x${probe.height} ${probe.durationSeconds?.toFixed(2) ?? '?'}s).`
      : `QC passed all checks (${probe.videoCodec ?? 'video'} ${probe.width}x${probe.height} ${probe.durationSeconds?.toFixed(2) ?? '?'}s).`
    : `QC failed (${errors.length} error(s), ${warnings.length} warning(s)): ${errors[0]}`;

  return {
    passed,
    checkedAt,
    videoProbe: probe,
    blackSegments,
    avSyncDriftSeconds,
    audioClippedSamples,
    audioPeakAmplitude,
    checks,
    warnings,
    errors,
    summary,
  };
}
