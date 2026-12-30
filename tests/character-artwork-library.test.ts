import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { hasTransparentPngPixels } from '../server/engines/cartoon2d/artwork/pngTransparency.ts';
import { attachGeneratedPartsToRigViews, buildCharacterPartPrompt, buildCharacterViewReferencePrompt, buildFullCharacterReferencePrompt } from '../server/engines/cartoon2d/artwork/characterArtworkLibrary.ts';
import { resolveCharacterPartAsset } from '../server/engines/cartoon2d/rigs/rig-v2/characterRigSchema.ts';
import { SdxlArtworkProvider, SdxlArtworkProviderError } from '../server/engines/cartoon2d/artwork/sdxlArtworkProvider.ts';
import type { CharacterDesign } from '../server/engines/cartoon2d/types.ts';
import { CHARACTER_BODY_PARTS } from '../server/engines/cartoon2d/rigs/rig-v2/characterRigSchema.ts';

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
assert.match(prompt, /Transparent background/);
assert.ok(prompt.length <= 11500);
console.log('PASS: complete character SDXL prompt preserves character identity, appearance and palette.');

function pngChunk(type: string, payload: Buffer): Buffer {
  const out = Buffer.alloc(12 + payload.length);
  out.writeUInt32BE(payload.length, 0);
  out.write(type, 4, 4, 'ascii');
  payload.copy(out, 8);
  // CRC is not needed by the decoder under test; retain the correct PNG chunk layout.
  return out;
}

function onePixelRgbaPng(alpha: number): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = deflateSync(Buffer.from([0, 40, 90, 120, alpha]));
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

assert.equal(hasTransparentPngPixels(onePixelRgbaPng(0)), true, 'transparent RGBA pixel must be detected');
assert.equal(hasTransparentPngPixels(onePixelRgbaPng(128)), true, 'partially transparent RGBA pixel must be detected');
assert.equal(hasTransparentPngPixels(onePixelRgbaPng(255)), false, 'opaque RGBA pixel must not be called a cutout');
assert.equal(hasTransparentPngPixels(Buffer.from('not a png')), false, 'invalid data must fail closed');

function pngWithInvalidSecondRow(): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  // First row is transparent; second row uses unsupported filter 5.
  const idat = deflateSync(Buffer.from([0, 40, 90, 120, 0, 5, 20, 30, 40]));
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

assert.equal(hasTransparentPngPixels(pngWithInvalidSecondRow()), false, 'later malformed rows must invalidate the entire PNG');
console.log('PASS: full-body artwork requests alpha cutouts and PNG transparency is verified from decoded pixels.');


const proceduralViews = {
  front: { left_hand: 'assets/cache/front-left-hand.svg' },
  three_quarter: { left_hand: 'assets/cache/three-quarter-left-hand.svg', torso: 'assets/cache/three-quarter-torso.svg' },
  profile: { left_hand: 'assets/cache/profile-left-hand.svg' },
  back: { left_hand: 'assets/cache/back-left-hand.svg' },
};
const generatedParts = { left_hand: 'assets/cache/generated/left_hand.png', torso: 'assets/cache/generated/torso.png' };
const attachedViews = attachGeneratedPartsToRigViews(proceduralViews, generatedParts);
assert.equal(attachedViews.front?.left_hand, proceduralViews.front.left_hand, 'front view must keep its own artwork');
assert.equal(attachedViews.profile?.left_hand, proceduralViews.profile.left_hand, 'profile view must keep its own artwork');
assert.equal(attachedViews.back?.left_hand, proceduralViews.back.left_hand, 'back view must keep its own artwork');
assert.equal(attachedViews.three_quarter?.left_hand, generatedParts.left_hand, 'three-quarter view must use generated SDXL part');
assert.equal(attachedViews.three_quarter?.torso, generatedParts.torso, 'generated torso must override procedural three-quarter torso');
assert.equal(resolveCharacterPartAsset({ views: attachedViews }, 'three_quarter', 'left_hand').url, generatedParts.left_hand, 'Synfig rig resolver must select generated part');
assert.equal(resolveCharacterPartAsset({ views: attachedViews }, 'front', 'left_hand').url, proceduralViews.front.left_hand, 'Synfig rig resolver must retain front fallback');
assert.equal(attachGeneratedPartsToRigViews(proceduralViews, {}), proceduralViews, 'empty generated parts must not alter rig views');

assert.equal(CHARACTER_BODY_PARTS.length, 26, 'the production part library must cover all 26 articulated slots');
for (const part of CHARACTER_BODY_PARTS) {
  const partPrompt = buildCharacterPartPrompt(character, part);
  assert.match(partPrompt, new RegExp(part));
  assert.match(partPrompt, /Amina/);
  assert.match(partPrompt, /#A66F48/);
  assert.match(partPrompt, /exactly ONE isolated/);
  assert.match(partPrompt, /Transparent background/);
  assert.ok(partPrompt.length <= 11500);
}
assert.match(buildCharacterPartPrompt(character, 'left_hand'), /left hand only/);
assert.match(buildCharacterPartPrompt(character, 'right_hand'), /right hand only/);
console.log('PASS: all 26 isolated rig-part prompts preserve character identity, palette and per-part scope.');

for (const view of ['front', 'three_quarter', 'profile', 'back'] as const) {
  const viewPrompt = buildCharacterViewReferencePrompt(character, view);
  assert.match(viewPrompt, new RegExp(view.replace('_', '[-_ ]?')));
  assert.match(viewPrompt, /same person/);
  assert.match(viewPrompt, /Transparent background/);
  assert.match(buildCharacterPartPrompt(character, 'left_hand', view), new RegExp(view));
}
assert.match(buildCharacterViewReferencePrompt(character, 'profile'), /90-degree side profile/);
assert.match(buildCharacterViewReferencePrompt(character, 'back'), /rear view facing away/);
console.log('PASS: four camera-view prompts preserve character identity and specify distinct turnaround angles.');

const originalStrictMode = process.env.REQUIRE_SDXL_ARTWORK;
process.env.REQUIRE_SDXL_ARTWORK = 'true';
try {
  const strictViews = {
    front: { left_hand: 'assets/generated/front-left-hand.png' },
    three_quarter: { left_hand: 'assets/generated/three-quarter-left-hand.png' },
    profile: { left_hand: 'assets/generated/profile-left-hand.png' },
    back: { left_hand: 'assets/generated/back-left-hand.png' },
  };
  for (const view of ['front', 'three_quarter', 'profile', 'back'] as const) {
    const resolved = resolveCharacterPartAsset({ views: strictViews }, view, 'left_hand');
    assert.equal(resolved.url, strictViews[view].left_hand);
    assert.equal(resolved.fallbackReason, null);
  }
  const blockedLegacy = resolveCharacterPartAsset({
    views: {
      front: { left_hand: 'assets/legacy/front-left-hand.svg' },
      three_quarter: { left_hand: 'assets/legacy/three-quarter-left-hand.png' },
      profile: { left_hand: 'assets/legacy/profile-left-hand.svg' },
      back: { left_hand: 'assets/legacy/back-left-hand.svg' },
    },
  }, 'front', 'left_hand');
  assert.equal(blockedLegacy.url, null, 'strict mode must reject legacy SVG view artwork');
} finally {
  if (originalStrictMode === undefined) delete process.env.REQUIRE_SDXL_ARTWORK;
  else process.env.REQUIRE_SDXL_ARTWORK = originalStrictMode;
}
console.log('PASS: strict rig resolver selects native SDXL PNG parts across all four views and rejects SVG.');


const provider = new SdxlArtworkProvider();
async function expectInvalidArtworkRequest(request: Record<string, unknown>, message: string): Promise<void> {
  try {
    await provider.generate({ requestId: 'part-contract-test', kind: 'character_part', prompt: 'isolated cartoon part', ...request } as any);
    assert.fail(message);
  } catch (error) {
    assert.ok(error instanceof SdxlArtworkProviderError, message);
    assert.equal((error as SdxlArtworkProviderError).code, 'invalid_request', message);
  }
}
await expectInvalidArtworkRequest({ characterPart: 'wing', characterId: 'amina', characterIdentityKey: 'stable-amina-key' }, 'unknown body parts must be rejected');
await expectInvalidArtworkRequest({ characterPart: 'left_hand', characterId: 'amina' }, 'character parts must include a stable identity key');
await expectInvalidArtworkRequest({ characterPart: 'left_hand', characterIdentityKey: 'stable-amina-key' }, 'character parts must include a character id');
try {
  await provider.generate({ requestId: 'wrong-kind', kind: 'character_reference', prompt: 'full character', characterPart: 'left_hand' } as any);
  assert.fail('characterPart must not leak into non-part requests');
} catch (error) {
  assert.ok(error instanceof SdxlArtworkProviderError);
  assert.equal((error as SdxlArtworkProviderError).code, 'invalid_request');
}
console.log('PASS: SDXL character-part requests reject unknown parts and require stable character identity.');
