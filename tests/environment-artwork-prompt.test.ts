import assert from 'node:assert/strict';
import { buildEnvironmentArtworkPrompt } from '../server/engines/cartoon2d/environments/environmentArtworkPrompt.ts';

const prompt = buildEnvironmentArtworkPrompt({
  environmentType: 'rural_bangladesh',
  sceneTitle: 'Morning beside the village pond',
  actionSummary: 'A quiet village wakes beside the pond',
  backgroundDescription: 'A Bangladeshi village pond, bamboo fencing, tin-roof homes and banana trees',
  timeOfDay: 'morning',
  weather: 'light mist',
});

assert.match(prompt, /rural_bangladesh/);
assert.match(prompt, /Bangladeshi village pond/);
assert.match(prompt, /bamboo fencing/);
assert.match(prompt, /layered foreground\/midground\/background/);
assert.match(prompt, /coherent lighting/);
assert.match(prompt, /no characters/);
assert.match(prompt, /no lettering/);
assert.match(prompt, /strictly 2D animation background/);
assert.match(prompt, /not 3D/);
assert.match(prompt, /not photorealistic/);
assert.ok(prompt.length <= 11_500);

const fallbackPrompt = buildEnvironmentArtworkPrompt({
  environmentType: 'indoor_home',
  sceneTitle: 'A family room',
  timeOfDay: 'evening',
  weather: 'clear',
});
assert.match(fallbackPrompt, /Story action: A family room/);
assert.match(fallbackPrompt, /Visual description: A family room/);
console.log('PASS: environment artwork prompts preserve scene context, Bangladeshi detail, layered 2D composition and character separation.');
