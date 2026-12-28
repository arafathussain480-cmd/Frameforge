import fs from 'node:fs';
import type { DialogueLine, LipSyncCue, MouthViseme } from './types.ts';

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
  // Punctuation / pauses (English & Bangla dari '।')
  if (
    ch === ' ' || ch === '.' || ch === ',' || ch === '!' || ch === '?' ||
    ch === ';' || ch === ':' || ch === '।' || ch === '—' || ch === '-'
  ) {
    return 'closed';
  }
  // Bangla Unicode viseme mapping (vowels, matras, labials, sibilants)
  if (ch === 'অ' || ch === 'আ' || ch === 'া' || ch === 'হ' || ch === 'খ' || ch === 'গ' || ch === 'ঘ') return 'ah';
  if (ch === 'ই' || ch === 'ঈ' || ch === 'ি' || ch === 'ী' || ch === 'এ' || ch === 'ে' || ch === 'ঐ' || ch === 'ৈ' || ch === 'য' || ch === 'য়' || ch === 'শ' || ch === 'ষ' || ch === 'স' || ch === 'চ' || ch === 'ছ' || ch === 'জ' || ch === 'ঝ') return 'ee';
  if (ch === 'ও' || ch === 'ো' || ch === 'ঔ' || ch === 'ৌ') return 'oh';
  if (ch === 'উ' || ch === 'ঊ' || ch === 'ু' || ch === 'ূ') return 'oo';
  if (ch === 'প' || ch === 'ব' || ch === 'ভ' || ch === 'ম') return 'mbp';
  if (ch === 'ফ') return 'fv';
  if (/[\u0980-\u09FF]/.test(ch)) return 'wide';

  // English Latin digraphs & single letters
  if (pair === 'th' || pair === 'sh' || pair === 'ch') return 'ee';
  if (pair === 'oo' || pair === 'ou' || pair === 'ow') return 'oo';
  if (pair === 'ee' || pair === 'ea' || pair === 'ie') return 'ee';
  if (ch === 'm' || ch === 'b' || ch === 'p') return 'mbp';
  if (ch === 'f' || ch === 'v') return 'fv';
  if (ch === 'a' || ch === 'h') return 'ah';
  if (ch === 'o') return 'oh';
  if (ch === 'u' || ch === 'w' || ch === 'q') return 'oo';
  if (ch === 'e' || ch === 'i' || ch === 'y') return 'ee';
  return 'wide';
}

/**
 * Generates frame-accurate lip-sync mouth cues (24 fps default) from dialogue lines.
 * Supports optional audio RMS energy envelopes (from real WAV TTS output) so mouth
 * openness locks to actual speech timing and silences.
 */
export function generateLipSyncCues(
  lines: DialogueLine[],
  fps = 24,
  rmsEnvelopesByLineId?: Record<string, number[]>,
): LipSyncCue[] {
  const cues: LipSyncCue[] = [];

  for (const line of lines) {
    if (!line.speakerId || line.speakerId === 'narrator') continue;
    const durationSec = Math.max(0.25, line.actualDurationSeconds ?? line.estimatedDurationSeconds);
    const startFrame = Math.max(0, Math.round(line.startOffsetSeconds * fps));
    const totalFrames = Math.max(3, Math.round(durationSec * fps));
    const text = line.text.toLowerCase().trim();
    const chars = Array.from(text);
    if (chars.length === 0) continue;

    // Group roughly 2-3 frames per phoneme step for crisp readable cartoon mouth shapes.
    const framesPerViseme = Math.max(2, Math.min(4, Math.floor(totalFrames / Math.max(1, chars.length / 2))));
    const env = rmsEnvelopesByLineId?.[line.id];

    let cursorFrame = startFrame;
    const lineEndFrame = startFrame + totalFrames;
    let charIdx = 0;

    while (cursorFrame < lineEndFrame && charIdx < chars.length) {
      const pair = text.slice(charIdx, charIdx + 2);
      const step = pair === 'th' || pair === 'sh' || pair === 'ch' || pair === 'oo' || pair === 'ee' ? 2 : 1;
      let viseme = charPairToViseme(pair);
      const nextFrame = Math.min(lineEndFrame, cursorFrame + framesPerViseme);

      // Modulate openness with actual TTS WAV RMS envelope when available.
      let openness = VISEME_OPENNESS[viseme];
      if (env && env.length > 0) {
        const ratio = (cursorFrame - startFrame) / Math.max(1, totalFrames);
        const envIdx = Math.min(env.length - 1, Math.max(0, Math.floor(ratio * env.length)));
        const energy = env[envIdx];
        if (energy < 0.08) {
          viseme = 'closed';
          openness = 0.08;
        } else {
          openness = Math.min(1, Math.max(0.2, openness * 0.5 + energy * 0.65));
        }
      }

      const prev = cues[cues.length - 1];
      if (prev && prev.speakerId === line.speakerId && prev.viseme === viseme && prev.endFrame === cursorFrame) {
        prev.endFrame = nextFrame;
        prev.openness = Math.max(prev.openness, openness);
      } else {
        cues.push({
          speakerId: line.speakerId,
          startFrame: cursorFrame,
          endFrame: nextFrame,
          viseme,
          openness: Number(openness.toFixed(3)),
        });
      }

      cursorFrame = nextFrame;
      charIdx += step;
    }

    // Ensure mouth cleanly closes at the end of every spoken line.
    cues.push({
      speakerId: line.speakerId,
      startFrame: lineEndFrame,
      endFrame: lineEndFrame + 2,
      viseme: 'closed',
      openness: 0.08,
    });
  }

  return cues;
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
      line.audioFilePath && fs.existsSync(line.audioFilePath)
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
