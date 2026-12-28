import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { formatSubtitlesSrt, type SubtitleCue, type SupportedVoiceLanguage } from '../voiceLanguage.ts';
import type { SubtitleSettings, SubtitleTextSize } from '../../settings/mediaSettings.ts';

export type SubtitleTimingSource = 'tts_timestamps' | 'audio_wav_duration' | 'estimated_script';

export interface TimedWord {
  word: string;
  startSeconds: number;
  endSeconds: number;
  durationCs: number; // ASS karaoke centiseconds
}

export interface TimedSubtitleCue extends SubtitleCue {
  timingSource: SubtitleTimingSource;
  words: TimedWord[];
}

export interface BuiltSubtitleBundle {
  language: SupportedVoiceLanguage;
  timingSource: SubtitleTimingSource;
  cueCount: number;
  fontFamily: string;
  srtContent: string;
  assContent: string;
  cues: TimedSubtitleCue[];
}

/**
 * Resolves the default subtitle language for each pipeline:
 * - 2D cartoon episodes -> Bangla (bn-BD)
 * - Realistic cinematic videos -> English (en-US)
 * Respects explicit spoken audio language if provided so subtitles always match what is spoken.
 */
export function resolveSubtitleLanguageForMode(
  mode: '2d_cartoon' | 'realistic_cinematic',
  spokenLanguage?: string | null,
): SupportedVoiceLanguage {
  if (spokenLanguage) {
    const lower = spokenLanguage.trim().toLowerCase();
    if (lower.startsWith('bn')) return 'bn-BD';
    if (lower.startsWith('en')) return 'en-US';
  }
  return mode === '2d_cartoon' ? 'bn-BD' : 'en-US';
}

export function hasBengaliScript(text: string): boolean {
  return /[\u0980-\u09FF]/.test(text);
}

/**
 * Detects whether a font matching Bangla script is installed via fontconfig.
 * Falls back to 'Noto Sans Bengali' so libass still picks up bundled Noto fonts if present.
 */
export function detectAvailableBengaliFont(): { fontFamily: string; installed: boolean } {
  try {
    const out = execFileSync('fc-list', [':lang=bn', 'family'], {
      encoding: 'utf-8',
      timeout: 5_000,
    });
    const lines = out
      .split(/\r?\n/)
      .map((l) => l.split(',')[0].trim())
      .filter(Boolean);
    if (lines.some((f) => f.toLowerCase() === 'noto sans bengali')) {
      return { fontFamily: 'Noto Sans Bengali', installed: true };
    }
    if (lines.some((f) => f.toLowerCase().includes('bengali') || f.toLowerCase().includes('noto'))) {
      return { fontFamily: lines[0], installed: true };
    }
    if (lines.length > 0) {
      return { fontFamily: lines[0], installed: true };
    }
    return { fontFamily: 'Noto Sans Bengali', installed: false };
  } catch {
    return { fontFamily: 'Noto Sans Bengali', installed: false };
  }
}

export function selectSubtitleFont(language: SupportedVoiceLanguage, sampleText = ''): string {
  if (language === 'bn-BD' || hasBengaliScript(sampleText)) {
    return detectAvailableBengaliFont().fontFamily;
  }
  return 'DejaVu Sans';
}

/**
 * Splits a cue text into timed words distributed proportionally by character weight
 * (respecting grapheme length for Bangla conjuncts/matras) within [startSeconds, endSeconds].
 */
export function buildWordTimings(
  text: string,
  startSeconds: number,
  endSeconds: number,
): TimedWord[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const rawWords = clean.split(' ').filter(Boolean);
  const totalDur = Math.max(0.3, endSeconds - startSeconds);
  const totalCs = Math.max(rawWords.length * 5, Math.round(totalDur * 100));

  // Weight words slightly by visible character count (+1 floor for short function words).
  const weights = rawWords.map((w) => Math.max(1, Array.from(w).length));
  const weightSum = weights.reduce((a, b) => a + b, 0);

  let cursorSec = startSeconds;
  let remainingCs = totalCs;
  return rawWords.map((word, idx) => {
    const isLast = idx === rawWords.length - 1;
    const cs = isLast
      ? Math.max(5, remainingCs)
      : Math.max(5, Math.min(remainingCs - (rawWords.length - idx - 1) * 5, Math.round((weights[idx] / weightSum) * totalCs)));
    remainingCs -= cs;
    const durSec = cs / 100;
    const wStart = cursorSec;
    const wEnd = isLast ? endSeconds : Math.min(endSeconds, cursorSec + durSec);
    cursorSec = wEnd;
    return {
      word,
      startSeconds: Number(wStart.toFixed(3)),
      endSeconds: Number(wEnd.toFixed(3)),
      durationCs: cs,
    };
  });
}

/**
 * Splits long cues into chunks that fit cleanly on at most 2 lines.
 * Preserves Bangla words (including যুক্তাক্ষর) intact without mid-word splitting.
 */
export function wrapWordsIntoTwoLineLines(words: TimedWord[], maxCharsPerLine: number): string[] {
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const candidate = current ? `${current} ${w.word}` : w.word;
    const visibleLen = Array.from(candidate).length;
    if (current && visibleLen > maxCharsPerLine) {
      lines.push(current);
      current = w.word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Splits a single cue into one or more sub-cues so that no frame ever shows more than 2 lines.
 */
export function splitCueToMaxTwoLines(
  cue: TimedSubtitleCue,
  maxCharsPerLine = 34,
): TimedSubtitleCue[] {
  const words = cue.words.length > 0 ? cue.words : buildWordTimings(cue.text, cue.startSeconds, cue.endSeconds);
  if (words.length === 0) return [];

  const maxChunkChars = maxCharsPerLine * 2;
  const totalChars = Array.from(words.map((w) => w.word).join(' ')).length;
  if (totalChars <= maxChunkChars) {
    return [{ ...cue, words }];
  }

  const chunks: TimedSubtitleCue[] = [];
  let buf: TimedWord[] = [];
  let bufLen = 0;

  for (const w of words) {
    const wordLen = Array.from(w.word).length;
    const addLen = buf.length === 0 ? wordLen : wordLen + 1;
    if (buf.length > 0 && bufLen + addLen > maxChunkChars) {
      chunks.push({
        startSeconds: buf[0].startSeconds,
        endSeconds: buf[buf.length - 1].endSeconds,
        speakerName: cue.speakerName,
        text: buf.map((x) => x.word).join(' '),
        timingSource: cue.timingSource,
        words: buf,
      });
      buf = [w];
      bufLen = wordLen;
    } else {
      buf.push(w);
      bufLen += addLen;
    }
  }
  if (buf.length > 0) {
    chunks.push({
      startSeconds: buf[0].startSeconds,
      endSeconds: buf[buf.length - 1].endSeconds,
      speakerName: cue.speakerName,
      text: buf.map((x) => x.word).join(' '),
      timingSource: cue.timingSource,
      words: buf,
    });
  }
  return chunks;
}

function escapeAssText(text: string): string {
  // Remove ASS override braces/control chars from spoken dialogue text so rendering stays safe.
  return text.replace(/[{}\\]/g, '').replace(/\r?\n/g, ' ');
}

function formatAssTimestamp(seconds: number): string {
  const safeCs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(safeCs / 360_000);
  const m = Math.floor((safeCs % 360_000) / 6_000);
  const s = Math.floor((safeCs % 6_000) / 100);
  const cs = safeCs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function fontSizeForVideo(width: number, height: number, size: SubtitleTextSize, isBangla: boolean): number {
  const base = Math.round(Math.min(width * 0.042, height * 0.068));
  const mult = size === 'small' ? 0.82 : size === 'large' ? 1.18 : 1.0;
  const bnAdjust = isBangla ? 1.08 : 1.0;
  return Math.max(16, Math.min(72, Math.round(base * mult * bnAdjust)));
}

function formatWordChunkLines(
  words: TimedWord[],
  maxCharsPerLine: number,
  karaoke: boolean,
): string {
  if (words.length === 0) return '';
  const lineBuckets: TimedWord[][] = [[]];
  let curLen = 0;

  for (const w of words) {
    const wl = Array.from(w.word).length;
    const add = lineBuckets[lineBuckets.length - 1].length === 0 ? wl : wl + 1;
    if (
      lineBuckets.length < 2 &&
      lineBuckets[lineBuckets.length - 1].length > 0 &&
      curLen + add > maxCharsPerLine
    ) {
      lineBuckets.push([w]);
      curLen = wl;
    } else {
      lineBuckets[lineBuckets.length - 1].push(w);
      curLen += add;
    }
  }

  return lineBuckets
    .filter((b) => b.length > 0)
    .map((bucket) =>
      bucket
        .map((w) => {
          const safe = escapeAssText(w.word);
          return karaoke ? `{\\kf${w.durationCs}}${safe}` : safe;
        })
        .join(' '),
    )
    .join('\\N');
}

export function buildSubtitleBundle(input: {
  rawCues: Array<{
    startSeconds: number;
    endSeconds: number;
    text: string;
    speakerName?: string;
    timingSource: SubtitleTimingSource;
  }>;
  language: SupportedVoiceLanguage;
  width: number;
  height: number;
  settings: SubtitleSettings;
}): BuiltSubtitleBundle {
  const sampleText = input.rawCues.map((c) => c.text).join(' ');
  const isBangla = input.language === 'bn-BD' || hasBengaliScript(sampleText);
  const fontFamily = selectSubtitleFont(input.language, sampleText);
  const maxCharsPerLine = input.settings.textSize === 'large' ? 28 : input.settings.textSize === 'small' ? 42 : 34;

  // Determine overall timing source honestly (most reliable source used across spoken cues).
  const sources = new Set(input.rawCues.map((c) => c.timingSource));
  const timingSource: SubtitleTimingSource = sources.has('tts_timestamps')
    ? 'tts_timestamps'
    : sources.has('audio_wav_duration')
      ? 'audio_wav_duration'
      : 'estimated_script';

  const sortedRawCues = input.rawCues
    .map((rc, originalIndex) => ({ rc, originalIndex }))
    .sort((a, b) => {
      const ds = a.rc.startSeconds - b.rc.startSeconds;
      if (Math.abs(ds) > 1e-6) return ds;
      const de = a.rc.endSeconds - b.rc.endSeconds;
      if (Math.abs(de) > 1e-6) return de;
      return a.originalIndex - b.originalIndex;
    })
    .map((item) => item.rc);

  const normalizedCues: TimedSubtitleCue[] = [];
  for (const rc of sortedRawCues) {
    const cleanText = rc.text.replace(/\s+/g, ' ').trim();
    if (!cleanText) continue;
    const start = Math.max(0, rc.startSeconds);
    const end = Math.max(start + 0.05, rc.endSeconds);
    const words = buildWordTimings(cleanText, start, end);
    const baseCue: TimedSubtitleCue = {
      startSeconds: start,
      endSeconds: end,
      speakerName: rc.speakerName?.trim() || undefined,
      text: cleanText,
      timingSource: rc.timingSource,
      words,
    };
    const chunks = splitCueToMaxTwoLines(baseCue, maxCharsPerLine);
    normalizedCues.push(...chunks);
  }

  // Enforce strict chronological ordering and trim unintended overlaps strictly by pulling
  // the earlier cue's end back (never pushing the following cue outside its dialogue interval).
  normalizedCues.sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);
  for (let i = 0; i < normalizedCues.length - 1; i += 1) {
    const cur = normalizedCues[i];
    const next = normalizedCues[i + 1];
    if (cur.endSeconds > next.startSeconds) {
      const trimmedEnd = Math.max(cur.startSeconds + 0.05, next.startSeconds);
      if (trimmedEnd < cur.endSeconds) {
        cur.endSeconds = Number(trimmedEnd.toFixed(3));
        cur.words = buildWordTimings(cur.text, cur.startSeconds, cur.endSeconds);
      }
    }
  }

  const srt = formatSubtitlesSrt(
    normalizedCues.map((c) => ({
      startSeconds: c.startSeconds,
      endSeconds: c.endSeconds,
      speakerName: c.speakerName,
      text: c.text,
    })),
    input.language,
  );

  const fontSize = fontSizeForVideo(input.width, input.height, input.settings.textSize, isBangla);
  const marginV = Math.max(20, Math.round(input.height * 0.08));
  const marginLR = Math.max(24, Math.round(input.width * 0.08));
  const outline = Math.max(2, Math.round(fontSize * 0.1));
  const shadow = Math.max(1, Math.round(fontSize * 0.05));
  const karaoke = input.settings.style === 'word_highlight';

  // ASS colors are &HAABBGGRR:
  // PrimaryColour (highlight/filled word) = bright yellow #FFD400 -> &H0000D4FF
  // SecondaryColour (unspoken word before karaoke sweep) = crisp white #FFFFFF -> &H00FFFFFF
  // OutlineColour = deep dark #0A0D12 -> &H00120D0A
  // BackColour = soft translucent black -> &H80000000
  const primaryColour = karaoke ? '&H0000D4FF' : '&H00FFFFFF';
  const secondaryColour = '&H00FFFFFF';

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${input.width}`,
    `PlayResY: ${input.height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontFamily},${fontSize},${primaryColour},${secondaryColour},&H00120D0A,&H80000000,-1,0,0,0,100,100,0,0,1,${outline},${shadow},2,${marginLR},${marginLR},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events = normalizedCues.map((c) => {
    const startTs = formatAssTimestamp(c.startSeconds);
    const endTs = formatAssTimestamp(c.endSeconds);
    const body = formatWordChunkLines(c.words, maxCharsPerLine, karaoke);
    return `Dialogue: 0,${startTs},${endTs},Default,,0,0,0,,{\\fad(80,100)}${body}`;
  });

  return {
    language: input.language,
    timingSource,
    cueCount: normalizedCues.length,
    fontFamily,
    srtContent: srt.srtContent,
    assContent: `${header.join('\n')}\n${events.join('\n')}\n`,
    cues: normalizedCues,
  };
}

export function writeSubtitleSidecars(params: {
  srtPath: string;
  assPath?: string;
  bundle: BuiltSubtitleBundle;
}): void {
  fs.writeFileSync(params.srtPath, params.bundle.srtContent, 'utf-8');
  if (params.assPath) {
    fs.writeFileSync(params.assPath, params.bundle.assContent, 'utf-8');
  }
}
