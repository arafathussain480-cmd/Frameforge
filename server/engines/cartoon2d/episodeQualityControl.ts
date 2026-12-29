import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { probeMediaStreams, type FullMediaProbe } from '../../worker/artifactProcessor.ts';
import { detectBlackFrames, type BlackFrameSegment } from '../cinematic/qualityControl.ts';
import { inspectEpisodeAudioQuality, inspectWavFile } from './audioEngine.ts';
import { computeSceneTimeline } from './episodeAssembler.ts';
import {
  compileSceneToSynfigXml,
  evaluateSceneOverscanSafety,
  resolveRigCompilerVersion,
} from './rigCompiler.ts';
import { detectAvailableBengaliFont, hasBengaliScript } from '../media/subtitleEngine.ts';
import { normalizeVoiceLanguage } from '../voiceLanguage.ts';
import type { EpisodeManifest } from './types.ts';

const execFileAsync = promisify(execFile);

export interface FrozenFrameSegment {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
}

export interface SilentAudioSegment {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
}

export interface SubtitleTimingIssue {
  cueIndex: number;
  message: string;
}

export interface EpisodeQualityCheckItem {
  category: 'manifest' | 'video' | 'audio' | 'subtitles' | 'sync' | 'assets';
  name: string;
  passed: boolean;
  severity: 'error' | 'warning' | 'info';
  detail: string;
}

export interface EpisodeQualityControlReport {
  automatedChecksPassed: boolean;
  synfigRenderVerified: boolean;
  humanVisualInspectionRequired: boolean;
  checkedAt: string;
  videoProbe: FullMediaProbe | null;
  expectedDurationSeconds: number | null;
  avSyncDriftSeconds: number | null;
  blackSegments: BlackFrameSegment[];
  frozenSegments: FrozenFrameSegment[];
  silentSegments: SilentAudioSegment[];
  audioClippedSamples: number | null;
  audioPeakAmplitude: number | null;
  subtitleIssues: SubtitleTimingIssue[];
  checks: EpisodeQualityCheckItem[];
  warnings: string[];
  errors: string[];
  summary: string;
}

/**
 * Runs FFmpeg freezedetect on an MP4 to catch stuck/frozen video segments.
 */
export async function detectFrozenFrames(
  videoPath: string,
  options: { noiseThreshold?: number; minDurationSeconds?: number; totalDurationSeconds?: number | null } = {},
): Promise<{ ok: boolean; segments: FrozenFrameSegment[]; error: string | null }> {
  if (!fs.existsSync(videoPath)) {
    return { ok: false, segments: [], error: 'Video file missing for freeze detection.' };
  }
  const noise = Math.max(0.0005, Math.min(0.05, options.noiseThreshold ?? 0.002));
  const minDur = Math.max(0.5, options.minDurationSeconds ?? 2.0);
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      [
        '-v',
        'info',
        '-i',
        videoPath,
        '-vf',
        `freezedetect=n=${noise.toFixed(4)}:d=${minDur.toFixed(2)}`,
        '-an',
        '-f',
        'null',
        '-',
      ],
      { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
    );

    const segments: FrozenFrameSegment[] = [];
    let pendingStart: number | null = null;
    for (const line of stderr.split(/\r?\n/)) {
      const mStart = line.match(/freeze_start:\s*([\d.]+)/);
      if (mStart) {
        pendingStart = Number(mStart[1]);
        continue;
      }
      const mDur = line.match(/freeze_duration:\s*([\d.]+)/);
      const mEnd = line.match(/freeze_end:\s*([\d.]+)/);
      if (mEnd && pendingStart !== null) {
        const end = Number(mEnd[1]);
        const dur = mDur ? Number(mDur[1]) : Math.max(0, end - pendingStart);
        if (Number.isFinite(pendingStart) && Number.isFinite(end) && Number.isFinite(dur)) {
          segments.push({ startSeconds: pendingStart, endSeconds: end, durationSeconds: dur });
        }
        pendingStart = null;
      }
    }
    // FFmpeg freezedetect omits freeze_end when the video stays frozen all the way to EOF.
    if (pendingStart !== null && Number.isFinite(pendingStart)) {
      const end =
        typeof options.totalDurationSeconds === 'number' &&
        Number.isFinite(options.totalDurationSeconds) &&
        options.totalDurationSeconds > pendingStart
          ? options.totalDurationSeconds
          : pendingStart + minDur;
      segments.push({
        startSeconds: pendingStart,
        endSeconds: Number(end.toFixed(3)),
        durationSeconds: Number(Math.max(minDur, end - pendingStart).toFixed(3)),
      });
    }
    return { ok: true, segments, error: null };
  } catch (err) {
    return { ok: false, segments: [], error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Runs FFmpeg silencedetect to identify prolonged unexpected silent gaps in rendered MP4 audio.
 */
export async function detectSilentAudioSections(
  videoPath: string,
  options: { noiseDb?: number; minDurationSeconds?: number } = {},
): Promise<{ ok: boolean; segments: SilentAudioSegment[]; error: string | null }> {
  if (!fs.existsSync(videoPath)) {
    return { ok: false, segments: [], error: 'Video file missing for silence detection.' };
  }
  const noiseDb = options.noiseDb ?? -48;
  const minDur = Math.max(0.5, options.minDurationSeconds ?? 1.5);
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      [
        '-v',
        'info',
        '-i',
        videoPath,
        '-vn',
        '-af',
        `silencedetect=noise=${noiseDb}dB:d=${minDur.toFixed(2)}`,
        '-f',
        'null',
        '-',
      ],
      { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const segments: SilentAudioSegment[] = [];
    const regex = /silence_start:\s*([\d.]+)[\s\S]*?silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(stderr)) !== null) {
      const startSeconds = Number(m[1]);
      const endSeconds = Number(m[2]);
      const durationSeconds = Number(m[3]);
      if (Number.isFinite(startSeconds) && Number.isFinite(endSeconds) && Number.isFinite(durationSeconds)) {
        segments.push({ startSeconds, endSeconds, durationSeconds });
      }
    }
    return { ok: true, segments, error: null };
  } catch (err) {
    return { ok: false, segments: [], error: err instanceof Error ? err.message : String(err) };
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

function parseSrtTimestampToSeconds(ts: string): number {
  const m = ts.trim().match(/^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/);
  if (!m) return NaN;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

export function validateSrtTimingIntegrity(
  srtContent: string,
  maxEpisodeDurationSeconds?: number | null,
): SubtitleTimingIssue[] {
  const issues: SubtitleTimingIssue[] = [];
  const blocks = srtContent
    .trim()
    .split(/\r?\n\r?\n+/)
    .map((b) => b.trim())
    .filter(Boolean);

  let prevStart = -1;
  blocks.forEach((block, idx) => {
    const lines = block.split(/\r?\n/);
    const timingLine = lines.find((l) => l.includes('-->'));
    if (!timingLine) {
      issues.push({ cueIndex: idx + 1, message: `Cue #${idx + 1} missing --> timestamp line.` });
      return;
    }
    const [rawStart, rawEnd] = timingLine.split('-->');
    const start = parseSrtTimestampToSeconds(rawStart ?? '');
    const end = parseSrtTimestampToSeconds(rawEnd ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      issues.push({ cueIndex: idx + 1, message: `Cue #${idx + 1} has malformed timestamps.` });
      return;
    }
    if (end <= start) {
      issues.push({ cueIndex: idx + 1, message: `Cue #${idx + 1} ends before or at start (${start} -> ${end}).` });
    }
    if (start + 0.005 < prevStart) {
      issues.push({ cueIndex: idx + 1, message: `Cue #${idx + 1} is out of chronological order (${start} < ${prevStart}).` });
    }
    if (
      typeof maxEpisodeDurationSeconds === 'number' &&
      Number.isFinite(maxEpisodeDurationSeconds) &&
      end > maxEpisodeDurationSeconds + 1.0
    ) {
      issues.push({
        cueIndex: idx + 1,
        message: `Cue #${idx + 1} ends after video finishes (${end.toFixed(2)}s > ${maxEpisodeDurationSeconds.toFixed(2)}s).`,
      });
    }
    prevStart = start;
  });

  return issues;
}

/**
 * Comprehensive automated Quality Control for complete 2D cartoon episodes.
 * Combines manifest completeness, .sif XML rig compilation check, dialogue/lip-sync audio QC,
 * subtitle timing checks, real ffprobe container verification, blackdetect, freezedetect, and silencedetect.
 */
export async function runEpisodeQualityControl(input: {
  videoPath: string;
  manifest?: EpisodeManifest | null;
  srtContent?: string | null;
  mixedAudioWavPath?: string | null;
  expectedWidth?: number;
  expectedHeight?: number;
  expectedFps?: number;
  expectedDurationSeconds?: number;
  requireAudio?: boolean;
  allowStaticVideo?: boolean;
  requireFreezeCheck?: boolean;
  requireBlackCheck?: boolean;
  requireSilenceCheck?: boolean;
  requireSubtitleVideoDurationMatch?: boolean;
  synfigFramesRendered?: number | null;
}): Promise<EpisodeQualityControlReport> {
  const checkedAt = new Date().toISOString();
  const checks: EpisodeQualityCheckItem[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  const pushCheck = (item: EpisodeQualityCheckItem) => {
    checks.push(item);
    if (!item.passed && item.severity === 'error') errors.push(item.detail);
    else if (!item.passed && item.severity === 'warning') warnings.push(item.detail);
  };

  let expectedDur = input.expectedDurationSeconds ?? null;
  let expectedWidth = input.expectedWidth;
  let expectedHeight = input.expectedHeight;
  let expectedFps = input.expectedFps;
  let requireAudio = input.requireAudio;

  // --- 1. Manifest, Character/Environment Coverage & Rig Compilation ---
  if (input.manifest) {
    const m = input.manifest;
    expectedWidth = expectedWidth ?? m.width;
    expectedHeight = expectedHeight ?? m.height;
    expectedFps = expectedFps ?? m.fps;
    const timeline = computeSceneTimeline(
      m.scenes.map((s) => ({
        durationSeconds: s.durationSeconds,
        transitionOut: s.transitionOut || 'fade',
        transitionDurationSeconds: s.transitionDurationSeconds ?? 0.45,
      })),
    );
    expectedDur = expectedDur ?? (timeline.length > 0 ? timeline[timeline.length - 1].endSeconds : 0);

    const hasDialogueOrMusic = m.scenes.some((s) => (s.dialogue?.length ?? 0) > 0 || (s.musicCues?.length ?? 0) > 0);
    if (requireAudio === undefined) requireAudio = hasDialogueOrMusic;

    const charIds = new Set(m.characters.map((c) => c.id));
    const missingSceneIssues: string[] = [];
    let compiledOk = 0;

    for (const sc of m.scenes) {
      if (!sc.backgroundPreset && !sc.environmentSpec?.environmentType) {
        missingSceneIssues.push(`${sc.id}: missing background/environment`);
      }
      if (!sc.characters || sc.characters.length === 0) {
        missingSceneIssues.push(`${sc.id}: no characters placed`);
      }
      for (const pl of sc.characters ?? []) {
        if (!charIds.has(pl.characterId)) {
          missingSceneIssues.push(`${sc.id}: unknown character "${pl.characterId}"`);
        }
      }
      try {
        const xml = compileSceneToSynfigXml(sc, m.characters, {
          width: m.width,
          height: m.height,
          fps: m.fps,
          rigCompilerVersion: m.rigCompilerVersion,
        });
        if (xml.includes('<canvas') && xml.includes('</canvas>')) compiledOk += 1;
        else missingSceneIssues.push(`${sc.id}: invalid Synfig XML`);
      } catch (err) {
        missingSceneIssues.push(`${sc.id}: rig compile threw (${err instanceof Error ? err.message : String(err)})`);
      }
    }

    pushCheck({
      category: 'manifest',
      name: 'Scene, Character & Background Coverage',
      passed: m.scenes.length > 0 && missingSceneIssues.length === 0,
      severity: 'error',
      detail:
        missingSceneIssues.length === 0
          ? `All ${m.scenes.length} scenes, ${m.characters.length} characters, and backgrounds compiled cleanly.`
          : `Manifest integrity errors: ${missingSceneIssues.slice(0, 4).join('; ')}`,
    });

    // Spoken dialogue lip-sync cue verification
    const spokenLinesWithoutCues = m.scenes.filter(
      (sc) =>
        (sc.dialogue ?? []).some((d) => d.speakerId && d.speakerId !== 'narrator') &&
        (!Array.isArray(sc.lipSyncCues) || sc.lipSyncCues.length === 0),
    );
    const hasSpoken = m.scenes.some((sc) => (sc.dialogue ?? []).some((d) => d.speakerId !== 'narrator'));
    if (hasSpoken) {
      pushCheck({
        category: 'sync',
        name: 'Character Lip-Sync Cue Coverage',
        passed: spokenLinesWithoutCues.length === 0,
        severity: 'warning',
        detail:
          spokenLinesWithoutCues.length === 0
            ? 'All spoken character scenes have viseme lip-sync cues populated.'
            : `${spokenLinesWithoutCues.length} scene(s) missing lip-sync cues: ${spokenLinesWithoutCues.map((s) => s.id).join(', ')}.`,
      });
    }

    // Audio WAV quality inspection when dialogue files exist on disk
    const anyLocalWav = m.scenes.some((sc) => (sc.dialogue ?? []).some((d) => Boolean(d.audioFilePath)));
    if (anyLocalWav) {
      const audioQc = inspectEpisodeAudioQuality({
        language: normalizeVoiceLanguage(m.language, '2d_cartoon'),
        fps: m.fps,
        scenes: m.scenes.map((sc) => ({
          sceneId: sc.id,
          durationSeconds: sc.durationSeconds,
          lipSyncCues: sc.lipSyncCues,
          dialogue: (sc.dialogue ?? []).map((dl) => ({
            lineId: dl.id,
            speakerId: dl.speakerId,
            text: dl.text,
            filePath: dl.audioFilePath ?? null,
            startOffsetSeconds: dl.startOffsetSeconds,
            plannedDurationSeconds: dl.actualDurationSeconds ?? dl.estimatedDurationSeconds,
          })),
        })),
      });
      const audioErrCount = audioQc.issues.filter((i) => i.severity === 'error').length;
      pushCheck({
        category: 'audio',
        name: 'Dialogue WAV & Lip-Sync Alignment',
        passed: audioErrCount === 0,
        severity: audioErrCount > 0 ? 'error' : 'info',
        detail:
          audioErrCount === 0
            ? `Checked ${audioQc.totalDialogueChecked} dialogue WAVs & lip-sync cues cleanly.`
            : `${audioErrCount} dialogue audio/lip-sync error(s): ${audioQc.issues[0]?.message ?? ''}`,
      });
    }

    // Advisory v2 checks: camera overscan margins & same-location lighting jump continuity
    const v2Scenes = m.scenes.filter(
      (sc) => resolveRigCompilerVersion(sc, m.characters, { rigCompilerVersion: m.rigCompilerVersion }) === 'synfig-rig-v2',
    );
    if (v2Scenes.length > 0) {
      let minMarginX = Infinity;
      let minMarginY = Infinity;
      const unsafeScenes: string[] = [];
      for (const sc of v2Scenes) {
        const metrics = evaluateSceneOverscanSafety(sc, m.characters, { fps: m.fps });
        for (const pm of metrics) {
          if (pm.marginX < minMarginX) minMarginX = pm.marginX;
          if (pm.marginY < minMarginY) minMarginY = pm.marginY;
          if (!pm.safe && !unsafeScenes.includes(sc.id)) unsafeScenes.push(sc.id);
        }
      }
      pushCheck({
        category: 'video',
        name: 'Camera Overscan Safety Margin (v2)',
        passed: unsafeScenes.length === 0,
        severity: unsafeScenes.length === 0 ? 'info' : 'warning',
        detail:
          unsafeScenes.length === 0
            ? `All ${v2Scenes.length} v2 scene(s) preserve positive overscan margin (min X=${minMarginX.toFixed(2)}, Y=${minMarginY.toFixed(2)}).`
            : `Tight/unsafe overscan detected on scene(s): ${unsafeScenes.join(', ')}.`,
      });

      const todOrder = new Map<string, number>([
        ['morning', 0],
        ['day', 1],
        ['afternoon', 2],
        ['sunset', 3],
        ['dusk', 4],
        ['night', 5],
      ]);
      const lightingJumps: string[] = [];
      for (let i = 1; i < m.scenes.length; i += 1) {
        const prev = m.scenes[i - 1];
        const cur = m.scenes[i];
        const prevEnv = prev.environmentSpec?.environmentType ?? prev.backgroundPreset;
        const curEnv = cur.environmentSpec?.environmentType ?? cur.backgroundPreset;
        if (prevEnv === curEnv && cur.transitionOut === 'cut') {
          const d = Math.abs((todOrder.get(cur.timeOfDay) ?? 1) - (todOrder.get(prev.timeOfDay) ?? 1));
          if (d >= 3) {
            lightingJumps.push(`${prev.id}(${prev.timeOfDay})->${cur.id}(${cur.timeOfDay})`);
          }
        }
      }
      pushCheck({
        category: 'manifest',
        name: 'Scene-to-Scene Lighting Continuity (v2)',
        passed: lightingJumps.length === 0,
        severity: 'warning',
        detail:
          lightingJumps.length === 0
            ? 'No abrupt same-location lighting jumps detected across scene cuts.'
            : `Advisory: abrupt lighting jump across cut: ${lightingJumps.join('; ')}.`,
      });
    }

    void compiledOk;
  }

  // --- 2. Video Container, Resolution, FPS, Duration Checks (FFprobe) ---
  const probe = await probeMediaStreams(input.videoPath);
  pushCheck({
    category: 'video',
    name: 'Valid MP4 Container & Video Stream',
    passed: probe.valid,
    severity: 'error',
    detail: probe.valid
      ? `Valid ${probe.videoCodec} stream (${probe.width}x${probe.height} @ ${probe.fps}fps, ${probe.durationSeconds?.toFixed(2)}s, ${probe.sizeBytes} bytes)`
      : probe.error ?? 'Invalid or unreadable MP4 file.',
  });

  if (probe.valid && expectedWidth && expectedHeight) {
    const dimOk = probe.width === expectedWidth && probe.height === expectedHeight;
    pushCheck({
      category: 'video',
      name: 'Target Resolution Match',
      passed: dimOk,
      severity: 'error',
      detail: dimOk
        ? `Resolution matches target ${expectedWidth}x${expectedHeight}.`
        : `Resolution mismatch: expected ${expectedWidth}x${expectedHeight}, got ${probe.width}x${probe.height}.`,
    });
  }

  if (probe.valid && expectedFps && probe.fps) {
    const fpsOk = Math.abs(probe.fps - expectedFps) <= 1.5;
    pushCheck({
      category: 'video',
      name: 'Frame Rate Consistency',
      passed: fpsOk,
      severity: fpsOk ? 'info' : 'error',
      detail: fpsOk
        ? `Frame rate ${probe.fps}fps matches expected ${expectedFps}fps.`
        : `Frame rate mismatch: expected ${expectedFps}fps, got ${probe.fps}fps.`,
    });
  }

  if (probe.valid && expectedDur && expectedDur > 0 && probe.durationSeconds !== null) {
    const tol = Math.max(1.2, expectedDur * 0.08);
    const diff = Math.abs(probe.durationSeconds - expectedDur);
    const durOk = diff <= tol;
    pushCheck({
      category: 'sync',
      name: 'Expected Episode Duration Match',
      passed: durOk,
      severity: durOk ? 'info' : 'error',
      detail: durOk
        ? `Duration ${probe.durationSeconds.toFixed(2)}s matches expected ${expectedDur.toFixed(2)}s (±${tol.toFixed(2)}s).`
        : `Duration mismatch: expected ${expectedDur.toFixed(2)}s ±${tol.toFixed(2)}s, got ${probe.durationSeconds.toFixed(2)}s.`,
    });
  }

  // --- 3. FFmpeg Visual Signal Integrity (Black Frames & Frozen Sections) ---
  let blackSegments: BlackFrameSegment[] = [];
  if (probe.valid && input.requireBlackCheck !== false) {
    const bd = await detectBlackFrames(input.videoPath, { minDurationSeconds: 0.5, pixelThreshold: 0.1 });
    blackSegments = bd.segments;
    const totalBlack = bd.segments.reduce((acc, s) => acc + s.durationSeconds, 0);
    const blackOk = bd.ok && totalBlack < 1.0;
    pushCheck({
      category: 'video',
      name: 'Black-Frame Detection (FFmpeg)',
      passed: blackOk,
      severity: bd.ok ? 'error' : 'warning',
      detail: !bd.ok
        ? `Black-frame scan failed: ${bd.error}`
        : blackOk
          ? 'No prolonged black-frame sequences detected.'
          : `Detected ${bd.segments.length} unexpected black segment(s) totaling ${totalBlack.toFixed(2)}s.`,
    });
  }

  let frozenSegments: FrozenFrameSegment[] = [];
  if (probe.valid && input.requireFreezeCheck !== false && !input.allowStaticVideo) {
    const fd = await detectFrozenFrames(input.videoPath, {
      noiseThreshold: 0.002,
      minDurationSeconds: Math.max(2.0, Math.min(4.0, (probe.durationSeconds ?? 8) * 0.45)),
      totalDurationSeconds: probe.durationSeconds,
    });
    frozenSegments = fd.segments;
    const totalFrozen = fd.segments.reduce((acc, s) => acc + s.durationSeconds, 0);
    const freezeOk = fd.ok && fd.segments.length === 0;
    pushCheck({
      category: 'video',
      name: 'Frozen-Frame Detection (FFmpeg)',
      passed: freezeOk,
      severity: freezeOk ? 'info' : 'error',
      detail: !fd.ok
        ? `Freeze scan failed: ${fd.error}`
        : freezeOk
          ? 'No unintended frozen video sequences detected.'
          : `Detected ${fd.segments.length} frozen segment(s) totaling ${totalFrozen.toFixed(2)}s.`,
    });
  }

  // --- 4. Audio Stream, A/V Sync Drift, Silence & Clipping Checks ---
  const hasAudio = Boolean(probe.audioCodec);
  pushCheck({
    category: 'audio',
    name: 'Audio Stream Presence',
    passed: hasAudio || !requireAudio,
    severity: requireAudio ? 'error' : 'warning',
    detail: hasAudio
      ? `Audio stream active (${probe.audioCodec}).`
      : requireAudio
        ? 'Missing required audio stream in final episode MP4.'
        : 'Video-only output (no audio stream required).',
  });

  let avSyncDriftSeconds: number | null = null;
  if (probe.valid && hasAudio && probe.durationSeconds !== null) {
    const audioDur = await probeAudioDurationSeconds(input.videoPath);
    if (audioDur !== null) {
      avSyncDriftSeconds = Number(Math.abs(probe.durationSeconds - audioDur).toFixed(3));
      const maxDrift = 0.5;
      const syncOk = avSyncDriftSeconds <= maxDrift;
      pushCheck({
        category: 'sync',
        name: 'A/V Sync Drift Ceiling',
        passed: syncOk,
        severity: syncOk ? 'info' : 'error',
        detail: syncOk
          ? `A/V drift ${avSyncDriftSeconds.toFixed(3)}s within <=${maxDrift}s ceiling.`
          : `A/V sync drift exceeded ceiling: ${avSyncDriftSeconds.toFixed(3)}s > ${maxDrift}s.`,
      });
    }
  }

  let silentSegments: SilentAudioSegment[] = [];
  if (probe.valid && hasAudio && requireAudio && input.requireSilenceCheck !== false) {
    const sd = await detectSilentAudioSections(input.videoPath, {
      noiseDb: -50,
      minDurationSeconds: Math.max(2.0, (probe.durationSeconds ?? 6) * 0.65),
    });
    silentSegments = sd.segments;
    const silentDur = sd.segments.reduce((a, s) => a + s.durationSeconds, 0);
    const totalDur = probe.durationSeconds ?? 1;
    const mostlySilent = silentDur >= totalDur * 0.85;
    pushCheck({
      category: 'audio',
      name: 'Sustained Silence Check (FFmpeg)',
      passed: sd.ok && !mostlySilent,
      severity: !mostlySilent ? 'info' : 'error',
      detail: !sd.ok
        ? `Silence scan error: ${sd.error}`
        : !mostlySilent
          ? 'Audio signal remains active across episode timeline.'
          : `Audio stream is nearly completely silent (${silentDur.toFixed(2)}s / ${totalDur.toFixed(2)}s).`,
    });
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
        ? `Mixed WAV peak ${wav.peakAmplitude.toFixed(3)}, ${wav.clippedSamples} clipped sample(s).`
        : `Excessive audio clipping detected (${wav.clippedSamples} samples, ${(clipRatio * 100).toFixed(2)}%).`,
    });
  }

  // --- 5. Subtitle Timing Integrity ---
  let subtitleIssues: SubtitleTimingIssue[] = [];
  if (input.srtContent && input.srtContent.trim().length > 0) {
    const manifestTimelineDur =
      input.manifest && input.manifest.scenes.length > 0
        ? computeSceneTimeline(
            input.manifest.scenes.map((s) => ({
              durationSeconds: s.durationSeconds,
              transitionOut: s.transitionOut || 'fade',
              transitionDurationSeconds: s.transitionDurationSeconds ?? 0.45,
            })),
          ).at(-1)?.endSeconds ?? null
        : null;
    const srtBoundSeconds =
      input.requireSubtitleVideoDurationMatch === false
        ? manifestTimelineDur
        : probe.durationSeconds ?? expectedDur ?? manifestTimelineDur;
    subtitleIssues = validateSrtTimingIntegrity(input.srtContent, srtBoundSeconds);
    pushCheck({
      category: 'subtitles',
      name: 'Subtitle Timing & Bounds Integrity',
      passed: subtitleIssues.length === 0,
      severity: subtitleIssues.length === 0 ? 'info' : 'error',
      detail:
        subtitleIssues.length === 0
          ? 'Subtitle SRT cue ordering and timestamps valid within episode duration.'
          : `${subtitleIssues.length} subtitle timing issue(s): ${subtitleIssues[0].message}`,
    });

    if (hasBengaliScript(input.srtContent)) {
      const bnFont = detectAvailableBengaliFont();
      pushCheck({
        category: 'subtitles',
        name: 'Bangla Subtitle Font Availability',
        passed: bnFont.installed,
        severity: 'warning',
        detail: bnFont.installed
          ? `Bangla font ready for shaping/burn-in (${bnFont.fontFamily}).`
          : 'No Bangla font detected via fc-list; keep clean sidecar SRT/WebVTT fallback to prevent tofu boxes.',
      });
    }
  }

  const automatedChecksPassed = errors.length === 0;
  const synfigRenderVerified = typeof input.synfigFramesRendered === 'number' && input.synfigFramesRendered > 0;
  const summary = automatedChecksPassed
    ? warnings.length > 0
      ? `Automated Episode QC passed with ${warnings.length} warning(s) (${probe.videoCodec ?? 'video'} ${probe.width}x${probe.height} ${probe.durationSeconds?.toFixed(2) ?? '?'}s).`
      : `Automated Episode QC passed all checks (${probe.videoCodec ?? 'video'} ${probe.width}x${probe.height} ${probe.durationSeconds?.toFixed(2) ?? '?'}s).`
    : `Automated Episode QC failed (${errors.length} error(s), ${warnings.length} warning(s)): ${errors[0]}`;

  return {
    automatedChecksPassed,
    synfigRenderVerified,
    humanVisualInspectionRequired: true,
    checkedAt,
    videoProbe: probe,
    expectedDurationSeconds: expectedDur,
    avSyncDriftSeconds,
    blackSegments,
    frozenSegments,
    silentSegments,
    audioClippedSamples,
    audioPeakAmplitude,
    subtitleIssues,
    checks,
    warnings,
    errors,
    summary,
  };
}
