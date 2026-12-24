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
  if (pair === 'th' || pair === 'sh' || pair === 'ch') return 'ee';
  if (pair === 'oo' || pair === 'ou' || pair === 'ow') return 'oo';
  if (pair === 'ee' || pair === 'ea' || pair === 'ie') return 'ee';
  if (ch === 'm' || ch === 'b' || ch === 'p') return 'mbp';
  if (ch === 'f' || ch === 'v') return 'fv';
  if (ch === 'a' || ch === 'h') return 'ah';
  if (ch === 'o') return 'oh';
  if (ch === 'u' || ch === 'w' || ch === 'q') return 'oo';
  if (ch === 'e' || ch === 'i' || ch === 'y') return 'ee';
  if (ch === ' ' || ch === '.' || ch === ',' || ch === '!' || ch === '?' || ch === ';' || ch === ':') {
    return 'closed';
  }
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

  const peak = Math.max(0.001, ...rawRms);
  return rawRms.map((v) => Number(Math.min(1, v / peak).toFixed(3)));
}

export function estimateDialogueDurationSeconds(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  // Natural cartoon dialogue pace (~145 words/min = 2.42 words/sec) plus brief pause.
  return Math.max(1.2, Number((words / 2.42 + 0.45).toFixed(2)));
}
