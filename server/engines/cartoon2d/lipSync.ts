import crypto from 'node:crypto';
import fs from 'node:fs';
import type { DialogueLine, EpisodeManifest, LipSyncCue, MouthViseme } from './types.ts';

const VISEME_OPENNESS: Record<MouthViseme, number> = {
  closed: 0.08,
  mbp: 0.12,
  fv: 0.30,
  oo: 0.45,
  ee: 0.55,
  oh: 0.72,
  wide: 0.85,
  ah: 1.0,
};

function charPairToViseme(pair: string): MouthViseme {
  const ch = pair[0] ?? ' ';
  const next = pair[1] ?? '';
  // Punctuation / pauses (English & Bangla dari '।')
  if (
    ch === ' ' || ch === '.' || ch === ',' || ch === '!' || ch === '?' ||
    ch === ';' || ch === ':' || ch === '।' || ch === '—' || ch === '-'
  ) {
    return 'closed';
  }
  // Bangla Unicode conjuncts, modifiers & viseme mapping (vowels, matras, labials, sibilants)
  if (pair === '্র' || pair === '্য' || ch === 'ৃ') return 'ee';
  if (ch === '্') return 'wide'; // Hasanta conjunct linker (short transitional consonant cluster)
  if (ch === 'ং' || ch === 'ঁ') return 'oo'; // Anusvara / chandrabindu nasal rounding
  if (ch === 'অ' || ch === 'আ' || ch === 'া' || ch === 'হ' || ch === 'খ' || ch === 'গ' || ch === 'ঘ') return 'ah';
  if (ch === 'ই' || ch === 'ঈ' || ch === 'ি' || ch === 'ী' || ch === 'এ' || ch === 'ে' || ch === 'ঐ' || ch === 'ৈ' || ch === 'য' || ch === 'য়' || ch === 'শ' || ch === 'ষ' || ch === 'স' || ch === 'চ' || ch === 'ছ' || ch === 'জ' || ch === 'ঝ') return 'ee';
  if (ch === 'ও' || ch === 'ো' || ch === 'ঔ' || ch === 'ৌ') return 'oh';
  if (ch === 'উ' || ch === 'ঊ' || ch === 'ু' || ch === 'ূ') return 'oo';
  if (ch === 'প' || ch === 'ব' || ch === 'ভ' || ch === 'ম') return 'mbp';
  if (ch === 'ফ') return 'fv';
  if (/[\u0980-\u09FF]/.test(ch)) return 'wide';

  // English Latin digraphs & single letters
  if (pair === 'ph') return 'fv';
  if (pair === 'qu') return 'oo';
  if (pair === 'th' || pair === 'sh' || pair === 'ch') return 'ee';
  if (pair === 'oo' || pair === 'ou' || pair === 'ow') return 'oo';
  if (pair === 'ee' || pair === 'ea' || pair === 'ie') return 'ee';
  if (pair === 'ng') return 'wide';
  // Silent word-final 'e' before space or punctuation closes gently into neutral mouth.
  if (ch === 'e' && (next === '' || next === ' ' || /[.,!?;:—-]/.test(next))) return 'closed';
  if (ch === 'm' || ch === 'b' || ch === 'p') return 'mbp';
  if (ch === 'f' || ch === 'v') return 'fv';
  if (ch === 'a' || ch === 'h') return 'ah';
  if (ch === 'o') return 'oh';
  if (ch === 'u' || ch === 'w' || ch === 'q') return 'oo';
  if (ch === 'e' || ch === 'i' || ch === 'y') return 'ee';
  return 'wide';
}

export interface LipSyncGenerationOptions {
  /** Optional total scene frame count ceiling; prevents mouth animation past scene end. */
  maxSceneFrames?: number | null;
}

/**
 * Generates frame-accurate lip-sync mouth cues (24 fps default) from dialogue lines.
 * Supports optional audio RMS energy envelopes (from real WAV TTS output) so mouth
 * openness locks to actual active speech timing, stays closed during leading/trailing
 * silence, and resolves overlapping cues cleanly per character speaker.
 */
export function generateLipSyncCues(
  lines: DialogueLine[],
  fps = 24,
  rmsEnvelopesByLineId?: Record<string, number[]>,
  options?: LipSyncGenerationOptions,
): LipSyncCue[] {
  const rawCues: LipSyncCue[] = [];
  const sceneFrameCeiling =
    typeof options?.maxSceneFrames === 'number' && options.maxSceneFrames > 0
      ? Math.round(options.maxSceneFrames)
      : null;
  const maxCoarticGapFrames = Math.max(1, Math.round(fps * 0.08));

  for (const line of lines) {
    if (!line.speakerId || line.speakerId === 'narrator') continue;
    const durationSec = Math.max(0.25, line.actualDurationSeconds ?? line.estimatedDurationSeconds);
    const startFrame = Math.max(0, Math.round(line.startOffsetSeconds * fps));
    const totalFrames = Math.max(3, Math.round(durationSec * fps));
    const text = line.text.toLowerCase().trim();
    const chars = Array.from(text);
    if (chars.length === 0) continue;

    const lineEndFrame =
      sceneFrameCeiling !== null
        ? Math.min(sceneFrameCeiling, startFrame + totalFrames)
        : startFrame + totalFrames;
    if (lineEndFrame <= startFrame) continue;

    const env = rmsEnvelopesByLineId?.[line.id];
    let activeStartFrame = startFrame;
    let activeEndFrame = lineEndFrame;

    if (env && env.length > 0) {
      let firstActive = -1;
      let lastActive = -1;
      for (let idx = 0; idx < env.length; idx += 1) {
        if (env[idx] >= 0.08) {
          if (firstActive === -1) firstActive = idx;
          lastActive = idx;
        }
      }

      if (firstActive === -1) {
        // Silent WAV: keep mouth closed throughout the line window.
        rawCues.push({
          speakerId: line.speakerId,
          startFrame,
          endFrame: lineEndFrame,
          viseme: 'closed',
          openness: 0.08,
        });
        continue;
      }

      const spanFrames = lineEndFrame - startFrame;
      activeStartFrame = startFrame + Math.floor((firstActive / env.length) * spanFrames);
      activeEndFrame = Math.min(
        lineEndFrame,
        startFrame + Math.max(firstActive + 1, Math.ceil(((lastActive + 1) / env.length) * spanFrames)),
      );
      if (activeEndFrame <= activeStartFrame) {
        activeEndFrame = Math.min(lineEndFrame, activeStartFrame + 1);
      }
      if (activeStartFrame > startFrame) {
        rawCues.push({
          speakerId: line.speakerId,
          startFrame,
          endFrame: activeStartFrame,
          viseme: 'closed',
          openness: 0.08,
        });
      }
    }

    const activeSpanFrames = Math.max(1, activeEndFrame - activeStartFrame);
    // Group roughly 2-4 frames per phoneme step across active speech span.
    const framesPerViseme = Math.max(
      1,
      Math.min(4, Math.floor(activeSpanFrames / Math.max(1, chars.length / 2))),
    );

    let cursorFrame = activeStartFrame;
    let charIdx = 0;

    while (cursorFrame < activeEndFrame && charIdx < chars.length) {
      const pair = text.slice(charIdx, charIdx + 2);
      const isTwoCharUnit =
        pair === 'ph' || pair === 'qu' || pair === 'th' || pair === 'sh' ||
        pair === 'ch' || pair === 'oo' || pair === 'ee' || pair === 'ea' ||
        pair === 'ie' || pair === 'ou' || pair === 'ow' || pair === 'ng' ||
        pair === '্র' || pair === '্য';
      const step = isTwoCharUnit ? 2 : 1;
      let viseme = charPairToViseme(pair);
      const isHardPause = /[.,!?;:।—-]/.test(pair[0] ?? '');
      const nextFrame = Math.min(activeEndFrame, cursorFrame + framesPerViseme);

      // Modulate openness with actual TTS WAV RMS envelope when available.
      let openness = VISEME_OPENNESS[viseme];
      if (env && env.length > 0) {
        const ratio = (cursorFrame - startFrame) / Math.max(1, lineEndFrame - startFrame);
        const envIdx = Math.min(env.length - 1, Math.max(0, Math.floor(ratio * env.length)));
        const energy = env[envIdx];
        if (energy < 0.08) {
          viseme = 'closed';
          openness = 0.08;
        } else {
          openness = Math.min(1, Math.max(0.2, openness * 0.5 + energy * 0.65));
        }
      }

      const prev = rawCues[rawCues.length - 1];
      if (prev && prev.speakerId === line.speakerId && prev.viseme === viseme && prev.endFrame === cursorFrame) {
        prev.endFrame = nextFrame;
        prev.openness = Math.max(prev.openness, openness);
      } else {
        rawCues.push({
          speakerId: line.speakerId,
          startFrame: cursorFrame,
          endFrame: nextFrame,
          viseme,
          openness: Number(openness.toFixed(3)),
          ...(isHardPause ? { hardPause: true } : {}),
        } as LipSyncCue);
      }

      cursorFrame = nextFrame;
      charIdx += step;
    }

    // Ensure mouth closes cleanly right when spoken audio ends (never animating into silence tail).
    const closeStart = activeEndFrame;
    const closeTargetEnd =
      sceneFrameCeiling !== null
        ? Math.min(sceneFrameCeiling, closeStart + 2)
        : activeEndFrame < lineEndFrame
          ? lineEndFrame
          : closeStart + 2;
    const closeEnd = Math.max(closeStart + 1, closeTargetEnd);
    if (sceneFrameCeiling === null || closeStart < sceneFrameCeiling) {
      rawCues.push({
        speakerId: line.speakerId,
        startFrame: closeStart,
        endFrame: sceneFrameCeiling !== null ? Math.min(sceneFrameCeiling, closeEnd) : closeEnd,
        viseme: 'closed',
        openness: 0.08,
      });
    }
  }

  // Resolve any overlapping frames independently per speaker while preserving multi-character concurrency.
  const bySpeaker = new Map<string, Array<LipSyncCue & { hardPause?: boolean }>>();
  const speakerOrder: string[] = [];
  for (const cue of rawCues as Array<LipSyncCue & { hardPause?: boolean }>) {
    if (cue.endFrame <= cue.startFrame) continue;
    if (!bySpeaker.has(cue.speakerId)) {
      bySpeaker.set(cue.speakerId, []);
      speakerOrder.push(cue.speakerId);
    }
    bySpeaker.get(cue.speakerId)!.push(cue);
  }

  const resolved: LipSyncCue[] = [];
  for (const speakerId of speakerOrder) {
    const sorted = bySpeaker
      .get(speakerId)!
      .sort((a, b) => a.startFrame - b.startFrame || a.endFrame - b.endFrame);
    const cleaned: Array<LipSyncCue & { hardPause?: boolean }> = [];
    for (const cue of sorted) {
      while (cleaned.length > 0 && cleaned[cleaned.length - 1].endFrame > cue.startFrame) {
        const prev = cleaned[cleaned.length - 1];
        if (prev.startFrame < cue.startFrame) {
          prev.endFrame = cue.startFrame;
          break;
        }
        // Duplicate/fully overshadowed cue starting at >= current startFrame
        if (prev.viseme === 'closed' && cue.viseme !== 'closed') {
          cleaned.pop();
        } else {
          cue.startFrame = prev.endFrame;
          break;
        }
      }
      if (cue.endFrame <= cue.startFrame) continue;
      const last = cleaned[cleaned.length - 1];
      if (last && last.viseme === cue.viseme && last.endFrame === cue.startFrame) {
        last.endFrame = cue.endFrame;
        last.openness = Math.max(last.openness, cue.openness);
        last.hardPause = Boolean(last.hardPause || cue.hardPause);
      } else {
        cleaned.push(cue);
      }
    }

    // Co-articulate ultra-short (< ~80ms) non-punctuation closed gaps between open vowels/consonants
    // so rapid speech flows naturally without blurring deliberate mbp/fv closures or punctuation pauses.
    const coarticulated: LipSyncCue[] = [];
    for (let i = 0; i < cleaned.length; i += 1) {
      const cur = cleaned[i];
      const prev = coarticulated[coarticulated.length - 1];
      const next = cleaned[i + 1];
      const curDur = cur.endFrame - cur.startFrame;
      if (
        cur.viseme === 'closed' &&
        !cur.hardPause &&
        curDur < maxCoarticGapFrames &&
        prev &&
        next &&
        prev.viseme !== 'closed' &&
        next.viseme !== 'closed' &&
        prev.viseme !== 'mbp' &&
        prev.viseme !== 'fv' &&
        next.viseme !== 'mbp' &&
        next.viseme !== 'fv' &&
        prev.endFrame === cur.startFrame &&
        cur.endFrame === next.startFrame
      ) {
        prev.endFrame = cur.endFrame;
        continue;
      }
      const { hardPause: _hp, ...cleanCue } = cur;
      coarticulated.push(cleanCue);
    }

    resolved.push(...coarticulated);
  }

  return resolved;
}

/**
 * Extracts normalized per-window RMS energy (0..1) directly from a 16-bit PCM WAV buffer
 * (matching Gemini 3.8 TTS unary output: RIFF WAV, 24 kHz mono 16-bit LE).
 */
export function extractWavRmsEnvelope(wavBuffer: Buffer, windowsPerSecond = 24): number[] {
  if (wavBuffer.length < 44) return [];
  const riff = wavBuffer.subarray(0, 4).toString('ascii');
  if (riff !== 'RIFF') return [];

  // Parse chunks safely to locate 'fmt ' and 'data' chunks.
  let offset = 12;
  let sampleRate = 24000;
  let channels = 1;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (chunkId === 'fmt ' && chunkSize >= 16 && bodyStart + 16 <= wavBuffer.length) {
      channels = wavBuffer.readUInt16LE(bodyStart + 2);
      sampleRate = wavBuffer.readUInt32LE(bodyStart + 4);
      bitsPerSample = wavBuffer.readUInt16LE(bodyStart + 14);
    } else if (chunkId === 'data') {
      dataStart = bodyStart;
      dataSize = Math.min(chunkSize, wavBuffer.length - bodyStart);
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataStart < 0 || dataSize <= 0 || bitsPerSample !== 16 || channels < 1 || sampleRate <= 0) {
    return [];
  }

  const bytesPerFrame = channels * 2;
  const totalFrames = Math.floor(dataSize / bytesPerFrame);
  const windowFrames = Math.max(1, Math.floor(sampleRate / Math.max(1, windowsPerSecond)));
  const rawRms: number[] = [];

  for (let start = 0; start < totalFrames; start += windowFrames) {
    const end = Math.min(totalFrames, start + windowFrames);
    let sumSq = 0;
    let count = 0;
    for (let f = start; f < end; f += 1) {
      const sample = wavBuffer.readInt16LE(dataStart + f * bytesPerFrame) / 32768;
      sumSq += sample * sample;
      count += 1;
    }
    rawRms.push(count > 0 ? Math.sqrt(sumSq / count) : 0);
  }

  if (rawRms.length === 0) return [];
  const maxRaw = Math.max(...rawRms);
  // Treat true silence / ultra-low digital noise floor as strictly silent (never amplify hiss into mouth motion).
  if (maxRaw < 0.003) {
    return rawRms.map(() => 0);
  }
  return rawRms.map((v) => Number(Math.min(1, v / maxRaw).toFixed(3)));
}

export interface WavEnvelopeExtractionResult {
  envelope: number[];
  ok: boolean;
  error: string | null;
}

/**
 * Safely reads a synthesized WAV file (e.g. Mithi output) from disk and extracts
 * its real normalized RMS energy envelope. Never fabricates fake amplitude data on failure.
 */
export function extractWavRmsEnvelopeFromFile(
  filePath: string | null | undefined,
  windowsPerSecond = 24,
): WavEnvelopeExtractionResult {
  if (!filePath || typeof filePath !== 'string' || !filePath.trim()) {
    return { envelope: [], ok: false, error: 'Missing WAV file path.' };
  }
  try {
    if (!fs.existsSync(filePath)) {
      return { envelope: [], ok: false, error: 'WAV file does not exist on disk.' };
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 44) {
      return { envelope: [], ok: false, error: 'WAV file is empty or truncated.' };
    }
    const wavBuf = fs.readFileSync(filePath);
    const envelope = extractWavRmsEnvelope(wavBuf, windowsPerSecond);
    if (envelope.length === 0) {
      return { envelope: [], ok: false, error: 'Invalid or unsupported WAV PCM header.' };
    }
    return { envelope, ok: true, error: null };
  } catch (err) {
    return {
      envelope: [],
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to read WAV file.',
    };
  }
}

export interface DialogueRmsBatchResult {
  envelopes: Record<string, number[]>;
  extractedCount: number;
  fallbackCount: number;
  warnings: string[];
}

/**
 * Builds a lineId -> RMS envelope map strictly from real WAV files referenced by dialogue lines
 * (or optional voiceSegmentId -> wavPath lookup). Lines without valid WAVs are omitted so
 * generateLipSyncCues() uses its safe neutral text-timing fallback without fake RMS data.
 */
export function buildRmsEnvelopesForDialogueLines(
  lines: DialogueLine[],
  windowsPerSecond = 24,
  options: { segmentWavPathById?: Map<string, string> } = {},
): DialogueRmsBatchResult {
  const envelopes: Record<string, number[]> = {};
  const warnings: string[] = [];
  let extractedCount = 0;
  let fallbackCount = 0;

  for (const line of lines) {
    if (!line.speakerId || line.speakerId === 'narrator') continue;
    const candidatePath =
      line.audioFilePath && isValidWavFileOnDisk(line.audioFilePath)
        ? line.audioFilePath
        : line.voiceSegmentId && options.segmentWavPathById?.has(line.voiceSegmentId)
          ? options.segmentWavPathById.get(line.voiceSegmentId)
          : line.audioFilePath;

    if (!candidatePath) {
      fallbackCount += 1;
      continue;
    }
    const res = extractWavRmsEnvelopeFromFile(candidatePath, windowsPerSecond);
    if (res.ok && res.envelope.length > 0) {
      envelopes[line.id] = res.envelope;
      extractedCount += 1;
    } else {
      fallbackCount += 1;
      warnings.push(`Line ${line.id} (${line.speakerId}): ${res.error ?? 'WAV RMS extraction failed.'}`);
    }
  }

  return { envelopes, extractedCount, fallbackCount, warnings };
}

export function estimateDialogueDurationSeconds(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  // Natural cartoon dialogue pace (~145 words/min = 2.42 words/sec) plus brief pause.
  return Math.max(1.2, Number((words / 2.42 + 0.45).toFixed(2)));
}

/**
 * Verifies that a WAV file exists on disk, is non-empty, and has a valid RIFF/WAVE header.
 */
export function isValidWavFileOnDisk(filePath: string | null | undefined): boolean {
  if (!filePath || typeof filePath !== 'string' || !filePath.trim()) return false;
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 44) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const header = Buffer.alloc(12);
      const read = fs.readSync(fd, header, 0, 12, 0);
      if (read < 12) return false;
      return (
        header.subarray(0, 4).toString('ascii') === 'RIFF' &&
        header.subarray(8, 12).toString('ascii') === 'WAVE'
      );
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function resolveDialogueWavPath(
  line: DialogueLine,
  segmentWavPathById?: Map<string, string>,
): string | null {
  if (line.audioFilePath && isValidWavFileOnDisk(line.audioFilePath)) {
    return line.audioFilePath;
  }
  if (line.voiceSegmentId && segmentWavPathById?.has(line.voiceSegmentId)) {
    const segPath = segmentWavPathById.get(line.voiceSegmentId) ?? null;
    if (segPath && isValidWavFileOnDisk(segPath)) return segPath;
  }
  if (line.audioFilePath && fs.existsSync(line.audioFilePath)) {
    return line.audioFilePath;
  }
  return null;
}

function sha256FileSafe(filePath: string | null): string {
  if (!filePath) return 'missing';
  try {
    if (!isValidWavFileOnDisk(filePath)) return 'invalid';
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 24);
  } catch {
    return 'unreadable';
  }
}

/**
 * Computes a deterministic content fingerprint for a scene's lip-sync inputs,
 * including the SHA-256 of each dialogue line's current WAV file on disk.
 * Changes whenever any WAV is regenerated, replaced, edited, or disappears.
 */
export function computeSceneLipSyncAudioSignature(
  lines: DialogueLine[],
  fps = 24,
  options: { segmentWavPathById?: Map<string, string> } = {},
): string {
  const entries = (lines ?? [])
    .filter((l) => Boolean(l.speakerId && l.speakerId !== 'narrator'))
    .map((line) => {
      const wavPath = resolveDialogueWavPath(line, options.segmentWavPathById);
      return {
        id: line.id,
        speakerId: line.speakerId,
        text: line.text.trim(),
        startOffsetSeconds: Number((line.startOffsetSeconds ?? 0).toFixed(3)),
        durationSeconds: Number((line.actualDurationSeconds ?? line.estimatedDurationSeconds ?? 0).toFixed(3)),
        wavHash: sha256FileSafe(wavPath),
      };
    });
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ v: 1, fps, entries }), 'utf-8')
    .digest('hex')
    .slice(0, 24);
}

/**
 * Computes a deterministic content fingerprint across all scenes of a 2D episode manifest.
 */
export function computeEpisodeLipSyncAudioSignature(
  manifest: Pick<EpisodeManifest, 'fps' | 'scenes'>,
  options: { segmentWavPathById?: Map<string, string> } = {},
): string {
  const sceneEntries = (manifest.scenes ?? []).map((scene) => ({
    sceneId: scene.id,
    sig: computeSceneLipSyncAudioSignature(scene.dialogue ?? [], manifest.fps, options),
  }));
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ v: 1, fps: manifest.fps, sceneEntries }), 'utf-8')
    .digest('hex')
    .slice(0, 24);
}

export interface RecomputeEpisodeLipSyncResult {
  totalCues: number;
  totalWavLines: number;
  totalFallbackLines: number;
  warnings: string[];
  signature: string;
  sceneSignatures: Record<string, string>;
}

/**
 * Invalidates stale lipSyncCues across every scene and regenerates fresh cues
 * strictly from the current dialogue audio files on disk (with safe neutral fallback
 * when a WAV is unavailable). Preserves Bangla and English phoneme mappings.
 */
export function recomputeEpisodeLipSync(
  manifest: Pick<EpisodeManifest, 'fps' | 'scenes'>,
  options: { segmentWavPathById?: Map<string, string> } = {},
): RecomputeEpisodeLipSyncResult {
  let totalCues = 0;
  let totalWavLines = 0;
  let totalFallbackLines = 0;
  const warnings: string[] = [];
  const sceneSignatures: Record<string, string> = {};

  for (const scene of manifest.scenes) {
    // Explicitly invalidate any prior cues before rebuilding for this scene.
    scene.lipSyncCues = [];
    const dialogue = scene.dialogue ?? [];
    const rmsBatch = buildRmsEnvelopesForDialogueLines(dialogue, manifest.fps, {
      segmentWavPathById: options.segmentWavPathById,
    });
    totalWavLines += rmsBatch.extractedCount;
    totalFallbackLines += rmsBatch.fallbackCount;
    warnings.push(...rmsBatch.warnings);
    const cues = generateLipSyncCues(dialogue, manifest.fps, rmsBatch.envelopes);
    scene.lipSyncCues = cues;
    totalCues += cues.length;
    sceneSignatures[scene.id] = computeSceneLipSyncAudioSignature(dialogue, manifest.fps, options);
  }

  return {
    totalCues,
    totalWavLines,
    totalFallbackLines,
    warnings,
    signature: computeEpisodeLipSyncAudioSignature(manifest, options),
    sceneSignatures,
  };
}

