import assert from 'node:assert/strict';
import { buildSceneAudioCues } from '../server/engines/cartoon2d/sceneAudioDirector.ts';

const village = buildSceneAudioCues({
  durationSeconds: 12,
  mood: 'calm',
  backgroundDescription: 'Bangladeshi village beside a pond and green paddy fields',
  actionSummary: 'A child walks along the village path in the morning',
  environmentType: 'village',
  timeOfDay: 'morning',
  actions: ['walk'],
});
assert.equal(village[0].mood, 'calm');
assert.ok(village.some((cue) => cue.sfxTag === 'birds'), 'village scenes should add bird ambience');
assert.ok(village.some((cue) => cue.sfxTag === 'water'), 'pond scenes should add water ambience');
assert.ok(village.some((cue) => cue.sfxTag === 'footsteps'), 'walking scenes should add footsteps');
assert.ok(village.every((cue) => cue.startOffsetSeconds >= 0 && cue.startOffsetSeconds < 12));

const storm = buildSceneAudioCues({
  durationSeconds: 8,
  mood: 'dramatic',
  backgroundDescription: 'A storm with heavy rain and thunder',
  weather: 'rain',
  timeOfDay: 'night',
  dialogue: [{ text: 'What was that?', emotion: 'afraid' }],
});
assert.ok(storm.some((cue) => cue.sfxTag === 'rain'));
assert.ok(storm.some((cue) => cue.sfxTag === 'thunder'));
assert.ok(storm.some((cue) => cue.sfxTag === 'crickets'));
assert.ok(storm.some((cue) => cue.sfxTag === 'whoosh'));

const market = buildSceneAudioCues({
  durationSeconds: 10,
  mood: 'upbeat',
  backgroundDescription: 'A busy village market',
  actionSummary: 'The child opens a wooden door and jumps into a pond',
});
assert.ok(market.some((cue) => cue.sfxTag === 'crowd'));
assert.ok(market.some((cue) => cue.sfxTag === 'door'));
assert.ok(market.some((cue) => cue.sfxTag === 'splash'));

console.log('PASS scene audio director: story-aware ambience, timed actions, weather and emotional cues');
