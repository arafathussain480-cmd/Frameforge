import type { MusicCue, SceneSpec } from './types.ts';

const VALID_MOODS = new Set<MusicCue['mood']>(['upbeat', 'calm', 'mysterious', 'dramatic', 'comedic', 'resolution']);

function contains(text: string, terms: string[]): boolean {
  return terms.some((term) => text.includes(term));
}

/**
 * Creates a scene-specific score bed plus timed, layered procedural effects.
 * No network calls or paid providers are used; audioEngine renders the cue tags locally with FFmpeg.
 */
export function buildSceneAudioCues(input: {
  durationSeconds: number;
  mood: MusicCue['mood'];
  sfxTag?: MusicCue['sfxTag'];
  backgroundDescription?: string;
  actionSummary?: string;
  environmentType?: string;
  weather?: string;
  timeOfDay?: string;
  actions?: string[];
  dialogue?: Array<{ text: string; emotion: string }>;
}): MusicCue[] {
  const duration = Math.max(1, Number.isFinite(input.durationSeconds) ? input.durationSeconds : 1);
  const text = [
    input.backgroundDescription,
    input.actionSummary,
    input.environmentType,
    input.weather,
    input.timeOfDay,
    ...(input.actions ?? []),
    ...(input.dialogue ?? []).map((line) => line.text),
  ].join(' ').toLowerCase();
  const cues: MusicCue[] = [{
    mood: VALID_MOODS.has(input.mood) ? input.mood : 'calm',
    intensity: 0.34,
    startOffsetSeconds: 0,
    durationSeconds: duration,
    sfxTag: null,
  }];
  const add = (tag: NonNullable<MusicCue['sfxTag']>, at: number, intensity = 0.42) => {
    const start = Math.max(0, Math.min(Math.max(0, duration - 0.15), at));
    if (cues.some((cue) => cue.sfxTag === tag && Math.abs(cue.startOffsetSeconds - start) < 0.8)) return;
    cues.push({ mood: input.mood, intensity, startOffsetSeconds: Number(start.toFixed(2)), durationSeconds: Math.min(duration - start, 2.5), sfxTag: tag });
  };

  if (input.sfxTag) add(input.sfxTag, Math.min(0.8, duration * 0.12), 0.48);
  if (contains(text, ['village', 'গ্রাম', 'paddy', 'ধানক্ষেত', 'garden', 'বাগান', 'forest', 'জঙ্গল'])) {
    add('birds', 0.15, 0.28);
    if (contains(text, ['morning', 'সকাল', 'dawn'])) add('birds', Math.min(duration * 0.62, duration - 0.2), 0.24);
  }
  if (contains(text, ['river', 'pond', 'পুকুর', 'নদী', 'boat', 'নৌকা', 'water', 'জল'])) add('water', duration * 0.36, 0.30);
  if (contains(text, ['rain', 'বৃষ্টি', 'storm', 'ঝড়', 'thunder'])) {
    add('rain', 0.12, 0.38);
    if (contains(text, ['storm', 'ঝড়', 'thunder'])) add('thunder', duration * 0.55, 0.5);
  }
  if (contains(text, ['market', 'বাজার', 'crowd', 'হাট'])) add('crowd', duration * 0.18, 0.28);
  if (contains(text, ['night', 'রাত', 'cricket', 'ঝিঁঝিঁ'])) add('crickets', 0.2, 0.25);
  if (contains(text, ['walk', 'walking', 'run', 'running', 'হাঁটে', 'দৌড়', 'দৌড়'])) add('footsteps', duration * 0.24, 0.32);
  if (contains(text, ['door', 'দরজা', 'open', 'opens'])) add('door', duration * 0.42, 0.34);
  if (contains(text, ['splash', 'jump into', 'jumps into', 'jumped into', 'পানিতে ঝাঁপ', 'ছিটকে'])) add('splash', duration * 0.52, 0.38);
  if (contains(text, ['fire', 'campfire', 'আগুন'])) add('fire_crackle', 0.18, 0.26);
  if (contains(text, ['wind', 'ঝোড়ো হাওয়া', 'breeze'])) add('wind', 0.1, 0.22);

  for (const line of input.dialogue ?? []) {
    if (line.emotion === 'surprised' || line.emotion === 'afraid') add('whoosh', Math.min(duration - 0.1, duration * 0.48), 0.28);
    if (line.emotion === 'excited' || line.emotion === 'happy') add('chime', Math.min(duration - 0.1, duration * 0.72), 0.24);
  }
  if (input.actions?.some((action) => /jump|run|turn|wave|celebrate|point/i.test(action))) {
    add('whoosh', duration * 0.68, 0.3);
  }
  return cues;
}
