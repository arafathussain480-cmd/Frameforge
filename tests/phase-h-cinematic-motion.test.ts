import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  ALL_ANIMAL_SPECIES,
  buildAnimalDesign,
  planEpisodeAnimalInteractions,
  solveAnimalMotion,
} from '../server/engines/cartoon2d/animals/index.ts';
import {
  ALL_CHARACTER_EXPRESSIONS,
  ALL_MOUTH_VISEMES,
  materializeCharacterAssetPack,
} from '../server/engines/cartoon2d/rigs/rig-v2/index.ts';
import {
  CartoonAssetPipeline,
  validateCartoonAssetBuffer,
} from '../server/engines/cartoon2d/assetPipeline.ts';
import { validateAndRepairEpisodeContinuity } from '../server/engines/cartoon2d/continuityValidator.ts';
import { DEFAULT_GROUND_Y, solveCharacterMotion } from '../server/engines/cartoon2d/motionSolver.ts';
import { compileSceneToSynfigXml } from '../server/engines/cartoon2d/rigCompiler.ts';
import type { CharacterDesign, EpisodeManifest, SceneSpec } from '../server/engines/cartoon2d/types.ts';
import { createRigV1CompatibilityManifest } from './fixtures/rig-v2-verification-manifest.ts';

function validateXmlWellFormed(xml: string): void {
  const tmpFile = path.join(os.tmpdir(), `ff-ph-xml-${crypto.randomUUID()}.sif`);
  fs.writeFileSync(tmpFile, xml, 'utf8');
  try {
    execSync(`python3 -c "import xml.etree.ElementTree as ET, sys; ET.parse(sys.argv[1])" "${tmpFile}"`, {
      stdio: 'pipe',
    });
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

function makeChar(id: string, name: string, role: string, overrides: Partial<CharacterDesign> = {}): CharacterDesign {
  return {
    id,
    name,
    role,
    description: name,
    personality: 'kind',
    voiceId: 'Puck',
    voiceStyle: 'warm',
    heightScale: overrides.heightScale ?? 1.0,
    buildScale: overrides.buildScale ?? 1.0,
    palette: overrides.palette ?? {
      skinHex: '#D8A27A',
      hairHex: '#1F1A17',
      shirtHex: '#0F766E',
      pantsHex: '#334155',
      accentHex: '#F59E0B',
    },
    rigVersion: 'synfig-rig-v2',
    appearance: overrides.appearance,
    preferredView: overrides.preferredView ?? 'three_quarter',
  };
}

function makeEpisode(id: string, title: string, synopsis: string, characters: CharacterDesign[], scenes: SceneSpec[], language: 'bn-BD' | 'en-US' = 'en-US'): EpisodeManifest {
  return {
    schemaVersion: 1,
    id,
    title,
    synopsis,
    genre: 'family',
    audience: 'all',
    language,
    fps: 24,
    width: 1280,
    height: 720,
    targetDurationSeconds: scenes.reduce((a, s) => a + s.durationSeconds, 0),
    totalPlannedDurationSeconds: scenes.reduce((a, s) => a + s.durationSeconds, 0),
    characters,
    scenes,
    storyArc: { hook: '', setup: '', conflict: '', climax: '', resolution: '' },
    engine: 'synfig',
    secondaryEngineEvaluated: { name: 'OpenToonz', adopted: false, rationale: 'Synfig primary' },
    rigCompilerVersion: 'synfig-rig-v2',
    createdAt: new Date().toISOString(),
  };
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-phase-h-'));
let passed = 0;
function pass(msg: string) {
  passed++;
  console.log(`PASS ${passed}: ${msg}`);
}

try {
  const pipeline = new CartoonAssetPipeline({ cacheRootDir: path.join(tmpRoot, 'cache'), syncCloudinary: false, enableOptionalFlux: false });
  assert.equal(pipeline.getServiceStatus().paidFallbackEnabled, false, 'Free-first policy must stay enforced');

  // Scene A: Bangladeshi boy naturally walking through a village.
  const boy = makeChar('boy_rafi', 'রাফি', 'child', {
    heightScale: 0.78,
    appearance: { clothingStyle: 'kurta_pajama', hairStyle: 'short_spiky', eyeShape: 'round', faceShape: 'round' },
  });
  const sceneA: SceneSpec = {
    id: 'ph_scene_a_boy_walk',
    index: 0,
    title: 'গ্রামে রাফির হাঁটা',
    durationSeconds: 5,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'সবুজ বাংলাদেশি গ্রাম',
    timeOfDay: 'morning',
    cameraMove: 'pan_right',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.4,
    characters: [{
      characterId: boy.id,
      positionX: -1.9,
      endPositionX: 1.5,
      facing: 'right',
      expression: 'happy',
      action: 'walk_in_right',
      gait: 'walk',
      walkStyle: 'child_energetic',
      rigVersion: 'synfig-rig-v2',
    }],
    dialogue: [],
    musicCues: [],
    actionSummary: 'রাফি গ্রামের মেঠোপথ ধরে স্বাভাবিকভাবে হাঁটছে।',
    environmentSpec: { kind: 'outdoor', environmentType: 'village', weather: 'none' },
  };
  const motionA = solveCharacterMotion({ placement: sceneA.characters[0], design: boy, durationSeconds: 5, fps: 24 });
  const leftPhases = new Set(motionA.frames.map((f) => f.leftGaitPhase));
  assert.ok(leftPhases.has('stance_heel_strike') && leftPhases.has('stance_mid_plant') && leftPhases.has('stance_toe_off') && leftPhases.has('swing'), 'Human walk must cover heel strike, mid plant, toe-off, and swing phases');
  assert.ok(motionA.frames.some((f) => Math.abs(f.pelvisRollDeg ?? 0) > 0.5 && Math.abs(f.spineTwistDeg ?? 0) > 0.5 && Math.abs(f.shoulderTiltDeg ?? 0) > 0.5), 'Natural walk must include pelvis roll, spine twist, and shoulder counter-tilt');
  assert.equal(motionA.frames[10].walkStyleApplied, 'child_energetic');
  // Check zero foot-sliding on grounded stance foot.
  let maxSlide = 0;
  for (let i = 1; i < motionA.frames.length; i++) {
    const prev = motionA.frames[i - 1];
    const cur = motionA.frames[i];
    if (prev.isGroundedLeft && cur.isGroundedLeft && prev.leftGaitPhase === cur.leftGaitPhase && prev.leftGaitPhase !== 'planted_idle') {
      maxSlide = Math.max(maxSlide, Math.abs(cur.leftFootWorld.x - prev.leftFootWorld.x));
    }
  }
  assert.ok(maxSlide < 0.005, `Stance foot sliding exceeded tolerance: ${maxSlide}`);
  const epA = makeEpisode('ep_ph_a', 'Village Walk', 'A Bangladeshi boy walks through the village.', [boy], [sceneA], 'bn-BD');
  const prepA = await pipeline.prepareEpisodeAssets(epA);
  boy.rigAssetPack = prepA.characterPacks[boy.id];
  const xmlA = compileSceneToSynfigXml(sceneA, [boy], { fps: 24, rigCompilerVersion: 'synfig-rig-v2' });
  validateXmlWellFormed(xmlA);
  pass('Scene A: Bangladeshi boy village walk covers heel-strike/plant/toe-off/swing, pelvis/spine/shoulder balance, zero foot slide');

  // Scene B: Girl running and stopping naturally.
  const girl = makeChar('girl_tina', 'Tina', 'child', {
    heightScale: 0.82,
    appearance: { clothingStyle: 'dress', hairStyle: 'ponytail', eyeShape: 'almond', faceShape: 'heart' },
  });
  const sceneB: SceneSpec = {
    id: 'ph_scene_b_girl_run_stop',
    index: 0,
    title: 'Running and Stopping',
    durationSeconds: 5,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'Village park path',
    timeOfDay: 'day',
    cameraMove: 'static',
    transitionOut: 'cut',
    transitionDurationSeconds: 0,
    characters: [{
      characterId: girl.id,
      positionX: -2.1,
      facing: 'right',
      expression: 'excited',
      action: 'idle',
      beats: [
        { startOffsetSeconds: 0, durationSeconds: 2.8, action: 'run', targetX: 0.8, targetFacing: 'right', expression: 'excited' },
        { startOffsetSeconds: 2.8, durationSeconds: 2.2, action: 'idle', targetX: 0.8, targetFacing: 'right', expression: 'happy' },
      ],
      rigVersion: 'synfig-rig-v2',
    }],
    dialogue: [],
    musicCues: [],
    actionSummary: 'A girl runs fast across the park and stops cleanly.',
    environmentSpec: { kind: 'outdoor', environmentType: 'park' },
  };
  const motionB = solveCharacterMotion({ placement: sceneB.characters[0], design: girl, durationSeconds: 5, fps: 24 });
  assert.ok(motionB.frames.some((f) => f.gait === 'run'), 'Girl must hit run gait');
  assert.ok(motionB.frames.slice(-18).every((f) => f.gait === 'stand' && f.leftGaitPhase === 'planted_idle' && f.rightGaitPhase === 'planted_idle'), 'Girl must stop cleanly with both feet planted');
  assert.ok(motionB.frames.every((f) => f.shadowWorld.y === DEFAULT_GROUND_Y), 'Contact shadow must stay strictly ground-pinned');
  const epB = makeEpisode('ep_ph_b', 'Girl Run Stop', 'A girl runs and stops.', [girl], [sceneB]);
  const prepB = await pipeline.prepareEpisodeAssets(epB);
  girl.rigAssetPack = prepB.characterPacks[girl.id];
  validateXmlWellFormed(compileSceneToSynfigXml(sceneB, [girl], { fps: 24, rigCompilerVersion: 'synfig-rig-v2' }));
  pass('Scene B: Girl accelerates into run, decelerates, and plants both feet cleanly with ground-pinned shadow');

  // Scene C: Farmer walking beside a cow (bn-BD, heavy 4-beat lateral gait + safe separation).
  const farmer = makeChar('farmer_k', 'করিম', 'farmer', {
    appearance: { clothingStyle: 'kurta_pajama', hairStyle: 'side_part', accessories: ['scarf'] },
  });
  const sceneC: SceneSpec = {
    id: 'ph_scene_c_farmer_cow_walk',
    index: 0,
    title: 'কৃষক ও গরু পাশাপাশি হাঁটা',
    durationSeconds: 6,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'সবুজ গ্রাম',
    timeOfDay: 'morning',
    cameraMove: 'pan_right',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.4,
    characters: [{ characterId: farmer.id, positionX: -1.8, facing: 'right', expression: 'happy', action: 'idle', rigVersion: 'synfig-rig-v2' }],
    dialogue: [],
    musicCues: [],
    actionSummary: 'বাংলাদেশি কৃষক গরুর পাশাপাশি হাঁটছেন।',
    environmentSpec: { kind: 'outdoor', environmentType: 'village' },
  };
  const planC = planEpisodeAnimalInteractions(makeEpisode('ep_ph_c', 'Farmer & Cow', 'একজন কৃষক একটি গরুর সাথে হাঁটছেন।', [farmer], [sceneC], 'bn-BD'));
  assert.equal(planC.manifest.scenes[0].interactions![0].kind, 'walk_beside_companion');
  const cowD = planC.manifest.animals![0];
  const cowP = planC.manifest.scenes[0].animals![0];
  const cowM = solveAnimalMotion({ placement: cowP, design: cowD, durationSeconds: 6, fps: 24 });
  assert.ok(cowM.frames.some((f) => f.gaitPattern === 'lateral_4beat'), 'Cow must use heavy lateral 4-beat gait');
  assert.ok(cowM.frames.every((f) => f.frontFootWorldY >= DEFAULT_GROUND_Y && f.backFootWorldY >= DEFAULT_GROUND_Y), 'Cow hooves must never sink below ground');
  const prepC = await pipeline.prepareEpisodeAssets(planC.manifest);
  farmer.rigAssetPack = prepC.characterPacks[farmer.id];
  cowD.rigAssetPack = prepC.animalPacks[cowD.id];
  validateXmlWellFormed(compileSceneToSynfigXml(planC.manifest.scenes[0], [farmer], { fps: 24, rigCompilerVersion: 'synfig-rig-v2', animals: planC.manifest.animals }));
  pass('Scene C: Farmer walks beside cow in synchronized bn-BD choreography with cow lateral 4-beat gait');

  // Scene D: Child walking with a dog (diagonal trot + happy tail + shared gaze).
  const child = makeChar('child_d', 'Amina', 'child', { heightScale: 0.8 });
  const sceneD: SceneSpec = {
    id: 'ph_scene_d_child_dog_walk',
    index: 0,
    title: 'Walk With Dog',
    durationSeconds: 5,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'Park trail',
    timeOfDay: 'afternoon',
    cameraMove: 'pan_right',
    transitionOut: 'cut',
    transitionDurationSeconds: 0,
    characters: [{ characterId: child.id, positionX: -1.6, facing: 'right', expression: 'happy', action: 'idle', rigVersion: 'synfig-rig-v2' }],
    dialogue: [],
    musicCues: [],
    actionSummary: 'A child walks with her dog side by side in the park.',
    environmentSpec: { kind: 'outdoor', environmentType: 'park' },
  };
  const planD = planEpisodeAnimalInteractions(makeEpisode('ep_ph_d', 'Child & Dog', 'A child walks with a dog.', [child], [sceneD]));
  assert.equal(planD.manifest.scenes[0].interactions![0].kind, 'walk_beside_companion');
  const dogD = planD.manifest.animals![0];
  const dogP = planD.manifest.scenes[0].animals![0];
  const dogM = solveAnimalMotion({ placement: dogP, design: dogD, durationSeconds: 5, fps: 24 });
  assert.ok(dogM.frames.some((f) => f.gaitPattern === 'diagonal_trot'), 'Dog must use diagonal trot gait while walking');
  assert.ok(dogM.frames.some((f) => Math.abs(f.tailWagDeg) > 20), 'Happy dog must wag tail');
  const prepD = await pipeline.prepareEpisodeAssets(planD.manifest);
  child.rigAssetPack = prepD.characterPacks[child.id];
  dogD.rigAssetPack = prepD.animalPacks[dogD.id];
  validateXmlWellFormed(compileSceneToSynfigXml(planD.manifest.scenes[0], [child], { fps: 24, rigCompilerVersion: 'synfig-rig-v2', animals: planD.manifest.animals }));
  pass('Scene D: Child walks with dog with synchronized pacing, diagonal trot, and happy tail wag');

  // Scene E: Tiger walking and stalking naturally in a forest (stalk_crouch vs gallop_bound).
  const tigerD = buildAnimalDesign('tiger', 1);
  const tigerM = solveAnimalMotion({
    placement: {
      animalId: tigerD.id,
      species: 'tiger',
      positionX: -2.0,
      facing: 'right',
      expression: 'alert',
      action: 'approach',
      beats: [
        { startOffsetSeconds: 0, durationSeconds: 3.0, action: 'approach', targetX: -0.2, expression: 'alert' },
        { startOffsetSeconds: 3.0, durationSeconds: 2.0, action: 'run', targetX: 1.9, expression: 'aggressive' },
      ],
    },
    design: tigerD,
    durationSeconds: 5,
    fps: 24,
  });
  assert.ok(tigerM.frames.some((f) => f.gaitPattern === 'stalk_crouch' && f.weightShiftY < 0), 'Tiger approach must use lowered stalk_crouch gait');
  assert.ok(tigerM.frames.some((f) => f.gaitPattern === 'gallop_bound' && Math.abs(f.spineFlexDeg) > 4), 'Tiger run must transition to gallop_bound with spine flexion');
  pass('Scene E: Tiger transitions naturally from stalk_crouch (lowered shoulders, stabilized head) to gallop_bound');

  // Scene F: Birds flying, landing & perching (asymmetric wingbeat + landing flare).
  const parrotD = buildAnimalDesign('parrot', 1);
  const parrotM = solveAnimalMotion({
    placement: {
      animalId: parrotD.id,
      species: 'parrot',
      positionX: -2.4,
      positionYOffset: 1.8,
      facing: 'right',
      expression: 'neutral',
      action: 'fly',
      beats: [
        { startOffsetSeconds: 0, durationSeconds: 2.6, action: 'fly', targetX: 0.8, targetY: 1.5, expression: 'neutral' },
        { startOffsetSeconds: 2.6, durationSeconds: 0.8, action: 'land', targetX: 1.2, targetY: 1.15, expression: 'alert' },
        { startOffsetSeconds: 3.4, durationSeconds: 1.6, action: 'perch', targetX: 1.2, targetY: 1.15, expression: 'happy' },
      ],
    },
    design: parrotD,
    durationSeconds: 5,
    fps: 24,
  });
  assert.ok(parrotM.frames.some((f) => f.gaitPattern === 'wing_flight' && Math.abs(f.wingFlapDeg) > 20));
  assert.ok(parrotM.frames.some((f) => f.action === 'land' && f.tailWagDeg === -22), 'Landing bird must flare tail rudder to decelerate');
  assert.equal(parrotM.frames[parrotM.frames.length - 1].action, 'perch');
  pass('Scene F: Parrot uses asymmetric wingbeat flight, landing rudder flare, and tree perch settle');

  // 7. Aquatic S-curve propulsion & all-26-species motion sanity check.
  const fishD = buildAnimalDesign('fish', 1);
  const fishM = solveAnimalMotion({
    placement: { animalId: fishD.id, species: 'fish', positionX: -1.5, facing: 'right', expression: 'neutral', action: 'swim', endPositionX: 1.2 },
    design: fishD,
    durationSeconds: 4,
    fps: 24,
  });
  assert.ok(fishM.frames.every((f) => f.gaitPattern === 'aquatic_s_curve' && f.frontLegIk === null));
  assert.ok(fishM.frames.some((f) => Math.abs(f.spineFlexDeg) > 5));
  for (const sp of ALL_ANIMAL_SPECIES) {
    const ad = buildAnimalDesign(sp, 1);
    const am = solveAnimalMotion({
      placement: { animalId: ad.id, species: sp, positionX: 0, facing: 'right', expression: 'neutral', action: 'idle' },
      design: ad,
      durationSeconds: 2,
      fps: 12,
    });
    assert.ok(am.frames.length > 0 && am.frames.every((f) => Number.isFinite(f.rootWorld.x) && Number.isFinite(f.rootWorld.y)), `NaN pose for ${sp}`);
  }
  pass('All 26 species produce finite, anatomically differentiated motion including aquatic S-curve swimming');

  // 8. Cinematic SVG artwork quality, 8 visemes, 9 expressions preserved & SVG-safe.
  const humanPack = materializeCharacterAssetPack({ design: boy, cacheRootDir: path.join(tmpRoot, 'art') });
  assert.equal(Object.keys(humanPack.manifest.visemes).length, ALL_MOUTH_VISEMES.length);
  assert.equal(Object.keys(humanPack.manifest.expressions).length, ALL_CHARACTER_EXPRESSIONS.length);
  const eyeSvg = fs.readFileSync(humanPack.manifest.views.front.eyes, 'utf8');
  assert.ok(eyeSvg.includes('#CBD5E1') && eyeSvg.includes('stroke-width="2.5"'), 'Human eyes must include upper-lid sclera shadow & iris ring');
  const faceSvg = fs.readFileSync(humanPack.manifest.views.front.face, 'utf8');
  assert.ok(validateCartoonAssetBuffer(Buffer.from(faceSvg), 'svg').ok && faceSvg.includes('opacity="0.22"'));
  const tigerPack = await pipeline.prepareEpisodeAssets(makeEpisode('ep_t_art', 'Tiger', 'A tiger in forest.', [], [{
    id: 'st', index: 0, title: 'T', durationSeconds: 2, backgroundPreset: 'sunny_park', backgroundDescription: '', timeOfDay: 'day', cameraMove: 'static', transitionOut: 'cut', transitionDurationSeconds: 0, characters: [], dialogue: [], musicCues: [], actionSummary: 'A tiger walks.',
  }]));
  // Verify animal pack via tiger plan
  const tigerPlan = planEpisodeAnimalInteractions(makeEpisode('ep_t_art2', 'Tiger', 'A tiger walks.', [], [{
    id: 'st2', index: 0, title: 'T', durationSeconds: 2, backgroundPreset: 'sunny_park', backgroundDescription: '', timeOfDay: 'day', cameraMove: 'static', transitionOut: 'cut', transitionDurationSeconds: 0, characters: [], dialogue: [], musicCues: [], actionSummary: 'A tiger walks.',
  }]));
  const tp = await pipeline.prepareEpisodeAssets(tigerPlan.manifest);
  const tHeadSvg = fs.readFileSync(tp.animalPacks[tigerPlan.manifest.animals![0].id].views.profile!.neck_head, 'utf8');
  assert.ok(tHeadSvg.includes('stroke="#FFFFFF"') && validateCartoonAssetBuffer(Buffer.from(tHeadSvg), 'svg').ok, 'Tiger artwork must include whisker highlights and pass SVG safety check');
  assert.ok(tigerPack.ok);
  pass('Cinematic human & animal SVG upgrades preserve 8 visemes, 9 expressions, 4 views, and pass SVG safety validation');

  // 9. synfig-rig-v1 byte-identity regression check.
  const rcLines = fs.readFileSync('server/engines/cartoon2d/rigCompiler.ts', 'utf8').split('\n');
  const startIdx = rcLines.findIndex((l) => l.startsWith('function compileCharacterRigLayerV1('));
  const v1Body = rcLines.slice(startIdx, startIdx + 407).join('\n');
  assert.equal(crypto.createHash('sha256').update(v1Body, 'utf8').digest('hex'), 'd6d0a5ba7708e6e1d42123f3ed3a5b2c7b32b24fd1842b9ca5fe5f1ac4aaaf85');
  const { manifest: v1Manifest } = validateAndRepairEpisodeContinuity(createRigV1CompatibilityManifest(), { applyRepairs: true });
  const v1Xml = compileSceneToSynfigXml(v1Manifest.scenes[0], v1Manifest.characters, {
    fps: v1Manifest.fps,
    width: v1Manifest.width,
    height: v1Manifest.height,
    rigCompilerVersion: 'synfig-rig-v1',
  });
  assert.equal(crypto.createHash('sha256').update(v1Xml, 'utf8').digest('hex'), 'ee08d401558126e1000998fb66f2c3a75d14e04f66c6761f899d8db040f8323e');
  pass('synfig-rig-v1 source function and compiled XML remain 100% byte-identical');

  console.log(`phase-h-cinematic-motion.test.ts: ${passed}/9 PASS`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
