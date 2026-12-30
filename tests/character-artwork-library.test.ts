import assert from 'node:assert/strict';
import { buildFullCharacterReferencePrompt } from '../server/engines/cartoon2d/artwork/characterArtworkLibrary.ts';
import type { CharacterDesign } from '../server/engines/cartoon2d/types.ts';

const character: CharacterDesign = {
  id: 'amina', name: 'Amina', role: 'lead',
  description: 'A young Bangladeshi village storyteller',
  personality: 'Curious and kind', voiceId: 'Kore', voiceStyle: 'warm',
  heightScale: 1, buildScale: 1, rigVersion: 'synfig-rig-v2',
  palette: { skinHex: '#A66F48', hairHex: '#211A18', shirtHex: '#0F766E', pantsHex: '#334155', accentHex: '#EAB308' },
  appearance: { faceShape: 'oval', hairStyle: 'long_wavy', eyeShape: 'almond', eyeColorHex: '#3B2418', eyebrowShape: 'soft_arc', clothingStyle: 'kurta_pajama', shoeStyle: 'sandals', shoeColorHex: '#5B4636', accessories: ['earrings', 'scarf'] },
};

const prompt = buildFullCharacterReferencePrompt(character);
assert.match(prompt, /one complete, professional/);
assert.match(prompt, /full-body character/);
assert.match(prompt, /Amina/);
assert.match(prompt, /Bangladeshi village storyteller/);
assert.match(prompt, /kurta_pajama/);
assert.match(prompt, /long_wavy/);
assert.match(prompt, /#A66F48/);
assert.match(prompt, /not 3D/);
assert.match(prompt, /no watermark/);
assert.ok(prompt.length <= 11500);
console.log('PASS: complete character SDXL prompt preserves character identity, appearance and palette.');