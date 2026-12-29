import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  ALL_ANIMAL_SPECIES,
  ANIMAL_SPECIES_CATALOG,
  buildAnimalDesign,
  computeAnimalIdentityHash,
  detectAnimalsFromStory,
  materializeAnimalAssetPack,
  normalizeSpeciesAction,
  planEpisodeAnimalInteractions,
  solveAnimalMotion,
} from '../server/engines/cartoon2d/animals/index.ts';
import {
  CartoonAssetPipeline,
  validateCartoonAssetBuffer,
} from '../server/engines/cartoon2d/assetPipeline.ts';
import { validateAndRepairEpisodeContinuity } from '../server/engines/cartoon2d/continuityValidator.ts';
import { compileSceneToSynfigXml } from '../server/engines/cartoon2d/rigCompiler.ts';
import type { CharacterDesign, EpisodeManifest, SceneSpec } from '../server/engines/cartoon2d/types.ts';
import { createRigV1CompatibilityManifest } from './fixtures/rig-v2-verification-manifest.ts';

function validateXmlWellFormed(xml: string): void {
  const tmpFile = path.join(os.tmpdir(), `ff-xml-${crypto.randomUUID()}.sif`);
  fs.writeFileSync(tmpFile, xml, 'utf8');
  try {
    execSync(`python3 -c "import xml.etree.ElementTree as ET, sys; ET.parse(sys.argv[1])" "${tmpFile}"`, {
      stdio: 'pipe',
    });
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

function makeHuman(id: string, name: string, role: string): CharacterDesign {
  return {
    id,
    name,
    role,
    description: name,
    personality: 'kind',
    voiceId: 'Puck',
    voiceStyle: 'warm',
    heightScale: 1.0,
    buildScale: 1.0,
    palette: {
      skinHex: '#D8A27A',
      hairHex: '#1F1A17',
      shirtHex: '#2563EB',
      pantsHex: '#334155',
      accentHex: '#F59E0B',
    },
    rigVersion: 'synfig-rig-v2',
  };
}

function baseEpisode(overrides: Partial<EpisodeManifest> & { scenes: SceneSpec[] }): EpisodeManifest {
  return {
    schemaVersion: 1,
    id: overrides.id ?? 'ep_phase_g_test',
    title: overrides.title ?? 'Phase G Test Episode',
    synopsis: overrides.synopsis ?? '',
    genre: 'family',
    audience: 'children',
    language: overrides.language ?? 'en-US',
    fps: 24,
    width: 1280,
    height: 720,
    targetDurationSeconds: 6,
    totalPlannedDurationSeconds: overrides.scenes.reduce((a, s) => a + s.durationSeconds, 0),
    characters: overrides.characters ?? [],
    scenes: overrides.scenes,
    storyArc: { hook: '', setup: '', conflict: '', climax: '', resolution: '' },
    engine: 'synfig',
    secondaryEngineEvaluated: { name: 'OpenToonz', adopted: false, rationale: 'Synfig primary' },
    rigCompilerVersion: overrides.rigCompilerVersion ?? 'synfig-rig-v2',
    createdAt: new Date().toISOString(),
  };
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-phase-g-'));
let passed = 0;
function pass(label: string) {
  passed++;
  console.log(`PASS ${passed}: ${label}`);
}

try {
  // 1. Species catalog completeness (26 species across all 5 categories).
  assert.equal(ALL_ANIMAL_SPECIES.length, 26, 'Expected 26 species in catalog');
  const required = [
    'dog', 'cat', 'cow', 'goat', 'sheep', 'chicken', 'horse',
    'tiger', 'lion', 'elephant', 'deer', 'monkey', 'bear', 'fox',
    'parrot', 'crow', 'eagle', 'duck', 'peacock',
    'fish', 'turtle', 'dolphin', 'whale',
    'butterfly', 'bee', 'rabbit',
  ];
  for (const sp of required) {
    assert.ok(ANIMAL_SPECIES_CATALOG[sp as keyof typeof ANIMAL_SPECIES_CATALOG], `Missing species ${sp}`);
  }
  pass('Catalog includes all 26 required domestic, wild, bird, aquatic, and insect species');

  // 2. Topic-based bilingual detection & zero-unnecessary-animal precision.
  const noAnimal = detectAnimalsFromStory({
    title: 'A cowboy eating a hotdog at school',
    synopsis: 'A cheerful boy reads a catalog about teamwork and education.',
    scenes: [{ id: 's1', title: 'Classroom', actionSummary: 'Students study math quietly.', backgroundDescription: 'School room', dialogue: [] }],
  });
  assert.equal(noAnimal.hasAnimals, false);
  assert.equal(noAnimal.totalAnimalCount, 0);

  const bnDetect = detectAnimalsFromStory({
    title: 'গ্রামের সকাল',
    synopsis: 'একজন কৃষক একটি গরুকে ঘাস খাওয়াচ্ছেন এবং গাছে তিনটি পাখি বসে আছে।',
    scenes: [
      { id: 's1', title: 'মাঠ', actionSummary: 'কৃষক গরুকে খাবার দিচ্ছেন।', backgroundDescription: 'সবুজ গ্রাম', dialogue: [] },
      { id: 's2', title: 'গাছতলা', actionSummary: 'তিনটি পাখি উড়ে গাছে বসল।', backgroundDescription: 'বটগাছ', dialogue: [] },
    ],
  });
  assert.equal(bnDetect.hasAnimals, true);
  assert.equal(bnDetect.detected.find((d) => d.species === 'cow')?.count, 1);
  assert.equal(bnDetect.detected.find((d) => d.species === 'crow')?.count, 3);

  const specificBirdDetect = detectAnimalsFromStory({
    topic: 'Two green parrots fly over a mango tree',
    synopsis: 'The birds land safely on a branch.',
  });
  assert.ok(specificBirdDetect.detected.some((d) => d.species === 'parrot' && d.count === 2));
  assert.ok(!specificBirdDetect.detected.some((d) => d.species === 'crow'), 'Generic "birds" must not double-add crow when parrot is named');
  pass('Bilingual (bn-BD/en-US) detection accurately extracts counts and avoids false positives');

  // 3. Animal asset generation, SVG safety validation & deterministic identity hash.
  const cowA = buildAnimalDesign('cow', 1);
  const cowB = buildAnimalDesign('cow', 1);
  assert.equal(cowA.identityHash, cowB.identityHash);
  assert.equal(computeAnimalIdentityHash(cowA), cowA.identityHash);
  const pack = materializeAnimalAssetPack({ design: cowA, cacheRootDir: path.join(tmpRoot, 'direct-pack') });
  assert.equal(Object.keys(pack.manifest.views).length, 4, 'All 4 views must be generated');
  assert.equal(Object.keys(pack.manifest.expressions).length, 7, 'All 7 expressions must be generated');
  for (const view of ['front', 'three_quarter', 'profile', 'back'] as const) {
    const torsoPath = pack.manifest.views[view].torso;
    const buf = fs.readFileSync(torsoPath);
    const check = validateCartoonAssetBuffer(buf, 'svg');
    assert.equal(check.ok, true, `Invalid SVG for cow ${view}: ${check.error}`);
  }
  const fishPack = materializeAnimalAssetPack({ design: buildAnimalDesign('fish', 1), cacheRootDir: path.join(tmpRoot, 'direct-pack') });
  const fishTorso = fs.readFileSync(fishPack.manifest.views.profile.torso, 'utf8');
  assert.ok(fishTorso.includes('<svg') && fishTorso.includes('ellipse'), 'Fish torso SVG must render aquatic anatomy');
  pass('Animal asset builder produces validated 4-view, 7-expression layered SVG packs with stable hashes');

  // 4. Species-safety normalization (no cow flying/pouncing, no chicken flying/swimming, no elephant jumping).
  assert.equal(normalizeSpeciesAction('cow', 'fly').action, 'walk');
  assert.equal(normalizeSpeciesAction('cow', 'fly').adjusted, true);
  assert.equal(normalizeSpeciesAction('cow', 'pounce').adjusted, true);
  assert.equal(normalizeSpeciesAction('chicken', 'swim').adjusted, true);
  assert.equal(normalizeSpeciesAction('elephant', 'jump').adjusted, true);
  assert.equal(normalizeSpeciesAction('fish', 'walk').action, 'swim');
  const cowFlyAttempt = solveAnimalMotion({
    placement: { animalId: cowA.id, species: 'cow', positionX: 0, facing: 'right', expression: 'neutral', action: 'fly' },
    design: cowA,
    durationSeconds: 3,
    fps: 24,
  });
  assert.ok(cowFlyAttempt.normalizedActions.length === 1 && cowFlyAttempt.safetyWarnings.length === 1);
  assert.ok(cowFlyAttempt.frames.every((f) => f.action !== 'fly' && f.grounded));
  pass('Species safety normalizes impossible actions (cow fly/pounce, chicken swim, elephant jump, fish walk)');

  // 5. Sample Scene A: Bangladeshi farmer feeding a cow (bn-BD).
  const farmer = makeHuman('farmer_karim', 'করিম চাচা', 'farmer');
  const sceneA: SceneSpec = {
    id: 'scene_a_farmer_cow',
    index: 0,
    title: 'কৃষক ও গরু',
    durationSeconds: 6,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'সবুজ বাংলাদেশের গ্রাম',
    timeOfDay: 'morning',
    cameraMove: 'static',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.4,
    characters: [{ characterId: farmer.id, positionX: -1.1, facing: 'right', expression: 'happy', action: 'idle', rigVersion: 'synfig-rig-v2' }],
    dialogue: [{ id: 'd1', speakerId: farmer.id, text: 'আয় লালু, খাবার খাও।', emotion: 'happy', startOffsetSeconds: 0.5, estimatedDurationSeconds: 2.5 }],
    musicCues: [{ mood: 'calm', intensity: 0.4, startOffsetSeconds: 0, durationSeconds: 6, sfxTag: null }],
    actionSummary: 'বাংলাদেশি কৃষক গরুকে খাবার খাওয়াচ্ছেন।',
    environmentSpec: { kind: 'outdoor', environmentType: 'village', weather: 'none' },
  };
  const planA = planEpisodeAnimalInteractions(baseEpisode({
    id: 'ep_scene_a',
    title: 'কৃষক ও গরু',
    synopsis: 'একজন বাংলাদেশি কৃষক একটি গরুকে খাবার খাওয়াচ্ছেন।',
    language: 'bn-BD',
    characters: [farmer],
    scenes: [sceneA],
  }));
  assert.equal(planA.animalCount, 1);
  assert.equal(planA.interactionCount, 1);
  const cowIx = planA.manifest.scenes[0].interactions![0];
  assert.equal(cowIx.kind, 'offer_food_and_feed');
  assert.equal(cowIx.initiatorType, 'human');
  assert.equal(cowIx.responderType, 'animal');

  const pipeline = new CartoonAssetPipeline({ cacheRootDir: path.join(tmpRoot, 'cache'), syncCloudinary: false, enableOptionalFlux: false });
  assert.equal(pipeline.getServiceStatus().paidFallbackEnabled, false, 'Free-first policy must keep paidFallbackEnabled=false');
  const prepA1 = await pipeline.prepareEpisodeAssets(planA.manifest);
  assert.equal(prepA1.animalsGeneratedCount, 1);
  assert.equal(prepA1.animalsCacheHits, 0);
  const prepA2 = await pipeline.prepareEpisodeAssets(planA.manifest);
  assert.equal(prepA2.animalsGeneratedCount, 0);
  assert.equal(prepA2.animalsCacheHits, 1, 'Warm cache must reuse animal SVG pack');
  for (const a of planA.manifest.animals!) a.rigAssetPack = prepA1.animalPacks[a.id];
  const xmlA = compileSceneToSynfigXml(planA.manifest.scenes[0], planA.manifest.characters, {
    fps: 24,
    rigCompilerVersion: 'synfig-rig-v2',
    animals: planA.manifest.animals,
  });
  validateXmlWellFormed(xmlA);
  assert.ok(xmlA.includes('AnimalRigV2_animal_cow_1_cow') && xmlA.includes('AnimalShadow_animal_cow_1'));
  pass('Sample Scene A (Bangladeshi farmer feeding cow) builds cold/warm cached assets and valid Synfig XML');

  // 6. Sample Scene B: Child calling a dog and the dog approaching (en-US).
  const child = makeHuman('child_rafi', 'Rafi', 'child');
  const sceneB: SceneSpec = {
    id: 'scene_b_child_dog',
    index: 0,
    title: 'Calling the Dog',
    durationSeconds: 5,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'Sunny village park',
    timeOfDay: 'day',
    cameraMove: 'static',
    transitionOut: 'cut',
    transitionDurationSeconds: 0,
    characters: [{ characterId: child.id, positionX: -1.4, facing: 'right', expression: 'excited', action: 'wave', rigVersion: 'synfig-rig-v2' }],
    dialogue: [{ id: 'd2', speakerId: child.id, text: 'Come here puppy!', emotion: 'excited', startOffsetSeconds: 0.4, estimatedDurationSeconds: 1.8 }],
    musicCues: [{ mood: 'upbeat', intensity: 0.5, startOffsetSeconds: 0, durationSeconds: 5, sfxTag: null }],
    actionSummary: 'A child calls a dog and the dog runs over happily.',
    environmentSpec: { kind: 'outdoor', environmentType: 'park', weather: 'none' },
  };
  const planB = planEpisodeAnimalInteractions(baseEpisode({
    id: 'ep_scene_b',
    title: 'Child and Dog',
    synopsis: 'A child calls his dog in the park.',
    characters: [child],
    scenes: [sceneB],
  }));
  const dogPlacement = planB.manifest.scenes[0].animals![0];
  const dogDesign = planB.manifest.animals![0];
  const dogMotion = solveAnimalMotion({ placement: dogPlacement, design: dogDesign, durationSeconds: 5, fps: 24 });
  assert.ok(dogMotion.frames[0].rootWorld.x > dogMotion.frames[dogMotion.frames.length - 1].rootWorld.x, 'Dog must approach closer to child');
  assert.ok(dogMotion.frames.some((f) => Math.abs(f.tailWagDeg) > 15), 'Happy dog must wag tail');
  const prepB = await pipeline.prepareEpisodeAssets(planB.manifest);
  dogDesign.rigAssetPack = prepB.animalPacks[dogDesign.id];
  const xmlB = compileSceneToSynfigXml(planB.manifest.scenes[0], planB.manifest.characters, { fps: 24, rigCompilerVersion: 'synfig-rig-v2', animals: planB.manifest.animals });
  validateXmlWellFormed(xmlB);
  assert.ok(xmlB.includes('AnimalRigV2_animal_dog_1_dog'));
  pass('Sample Scene B (child calling dog) coordinates approach motion, tail wag, and valid Synfig XML');

  // 7. Sample Scene C: Tiger and deer interacting in a forest (predator-prey separation).
  const sceneC: SceneSpec = {
    id: 'scene_c_tiger_deer',
    index: 0,
    title: 'Forest Encounter',
    durationSeconds: 6,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'Sundarbans mangrove forest',
    timeOfDay: 'afternoon',
    cameraMove: 'pan_right',
    transitionOut: 'dissolve',
    transitionDurationSeconds: 0.4,
    characters: [],
    dialogue: [],
    musicCues: [{ mood: 'dramatic', intensity: 0.7, startOffsetSeconds: 0, durationSeconds: 6, sfxTag: null }],
    actionSummary: 'A tiger stalks a deer in the forest; the deer alerts and flees.',
    environmentSpec: { kind: 'outdoor', environmentType: 'forest', weather: 'fog' },
  };
  const planC = planEpisodeAnimalInteractions(baseEpisode({
    id: 'ep_scene_c',
    title: 'Tiger and Deer',
    synopsis: 'A tiger and a deer meet in the forest.',
    characters: [],
    scenes: [sceneC],
  }));
  const tigerD = planC.manifest.animals!.find((a) => a.species === 'tiger')!;
  const deerD = planC.manifest.animals!.find((a) => a.species === 'deer')!;
  const tigerP = planC.manifest.scenes[0].animals!.find((a) => a.species === 'tiger')!;
  const deerP = planC.manifest.scenes[0].animals!.find((a) => a.species === 'deer')!;
  const tigerM = solveAnimalMotion({ placement: tigerP, design: tigerD, durationSeconds: 6, fps: 24 });
  const deerM = solveAnimalMotion({ placement: deerP, design: deerD, durationSeconds: 6, fps: 24 });
  let minDist = Infinity;
  for (let i = 0; i < Math.min(tigerM.frames.length, deerM.frames.length); i++) {
    minDist = Math.min(minDist, Math.abs(deerM.frames[i].rootWorld.x - tigerM.frames[i].rootWorld.x));
  }
  assert.ok(minDist > 1.2, `Tiger and deer must keep safe separation without impossible overlap (got minDist=${minDist.toFixed(2)})`);
  const prepC = await pipeline.prepareEpisodeAssets(planC.manifest);
  tigerD.rigAssetPack = prepC.animalPacks[tigerD.id];
  deerD.rigAssetPack = prepC.animalPacks[deerD.id];
  const xmlC = compileSceneToSynfigXml(planC.manifest.scenes[0], [], { fps: 24, rigCompilerVersion: 'synfig-rig-v2', animals: planC.manifest.animals });
  validateXmlWellFormed(xmlC);
  assert.ok(xmlC.includes('tiger') && xmlC.includes('deer'));
  pass('Sample Scene C (tiger & deer forest tension) maintains safe separation and valid Synfig XML');

  // 8. Sample Scene D: Birds flying and landing in a village tree.
  const sceneD: SceneSpec = {
    id: 'scene_d_birds_tree',
    index: 0,
    title: 'Birds in the Tree',
    durationSeconds: 6,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'Village banyan tree at sunrise',
    timeOfDay: 'morning',
    cameraMove: 'static',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.4,
    characters: [],
    dialogue: [],
    musicCues: [{ mood: 'calm', intensity: 0.4, startOffsetSeconds: 0, durationSeconds: 6, sfxTag: null }],
    actionSummary: 'Two parrots fly and land in the village tree.',
    environmentSpec: {
      kind: 'outdoor',
      environmentType: 'village',
      props: [{ id: 'village_tree_1', kind: 'tree', positionX: 1.4, scale: 1.1, plane: 'mid' }],
    },
  };
  const planD = planEpisodeAnimalInteractions(baseEpisode({
    id: 'ep_scene_d',
    title: 'Village Birds',
    synopsis: 'Two parrots fly over the village and land on a tree.',
    characters: [],
    scenes: [sceneD],
  }));
  const birdD = planD.manifest.animals![0];
  const birdP = planD.manifest.scenes[0].animals![0];
  const birdM = solveAnimalMotion({ placement: birdP, design: birdD, durationSeconds: 6, fps: 24 });
  assert.ok(birdM.frames.some((f) => f.action === 'fly' && Math.abs(f.wingFlapDeg) > 10), 'Bird must flap wings during flight');
  assert.ok(birdM.frames.some((f) => f.action === 'land'), 'Bird must decelerate/land');
  assert.ok(birdM.frames[birdM.frames.length - 1].action === 'perch', 'Bird must end perched in tree');
  assert.ok(birdM.frames[0].shadowScaleX < birdM.frames[birdM.frames.length - 1].shadowScaleX + 0.05 || birdM.frames[0].shadowAlpha <= 0.36);
  const prepD = await pipeline.prepareEpisodeAssets(planD.manifest);
  for (const b of planD.manifest.animals!) b.rigAssetPack = prepD.animalPacks[b.id];
  const xmlD = compileSceneToSynfigXml(planD.manifest.scenes[0], [], { fps: 24, rigCompilerVersion: 'synfig-rig-v2', animals: planD.manifest.animals });
  validateXmlWellFormed(xmlD);
  pass('Sample Scene D (birds flying & landing in village tree) covers fly/land/perch with wing articulation and valid Synfig XML');

  // 9. Continuity validation: hash sync, orphan removal & unsafe behavior repair.
  const dirty = structuredClone(planA.manifest);
  dirty.scenes[0].animals![0].assetPackHash = 'bad_stale_hash';
  dirty.scenes[0].animals![0].action = 'pounce';
  dirty.scenes[0].animals!.push({
    animalId: 'ghost_animal_99',
    species: 'fox',
    positionX: 2.0,
    facing: 'left',
    expression: 'neutral',
    action: 'idle',
  });
  const checked = validateAndRepairEpisodeContinuity(dirty, { applyRepairs: true });
  assert.equal(checked.report.passed, true);
  assert.ok(checked.report.issues.some((i) => i.code === 'animal_identity_hash_mismatch'));
  assert.ok(checked.report.issues.some((i) => i.code === 'orphan_animal_placement'));
  assert.ok(checked.report.issues.some((i) => i.code === 'unsafe_animal_behavior_repaired'));
  assert.equal(checked.manifest.scenes[0].animals!.length, 1);
  assert.notEqual(checked.manifest.scenes[0].animals![0].action, 'pounce');
  pass('Continuity validator repairs animal identity hash mismatch, orphan placements, and unsafe actions');

  // 10. Protection: synfig-rig-v1 byte-identity preserved untouched.
  const rcLines = fs.readFileSync('server/engines/cartoon2d/rigCompiler.ts', 'utf8').split('\n');
  const startIdx = rcLines.findIndex((l) => l.startsWith('function compileCharacterRigLayerV1('));
  const v1Body = rcLines.slice(startIdx, startIdx + 407).join('\n');
  const v1SliceHash = crypto.createHash('sha256').update(v1Body, 'utf8').digest('hex');
  assert.equal(v1SliceHash, 'd6d0a5ba7708e6e1d42123f3ed3a5b2c7b32b24fd1842b9ca5fe5f1ac4aaaf85', 'synfig-rig-v1 block must stay byte-identical');
  const { manifest: v1Manifest } = validateAndRepairEpisodeContinuity(createRigV1CompatibilityManifest(), { applyRepairs: true });
  const v1Xml = compileSceneToSynfigXml(v1Manifest.scenes[0], v1Manifest.characters, {
    fps: v1Manifest.fps,
    width: v1Manifest.width,
    height: v1Manifest.height,
    rigCompilerVersion: 'synfig-rig-v1',
  });
  const v1XmlHash = crypto.createHash('sha256').update(v1Xml, 'utf8').digest('hex');
  assert.equal(v1XmlHash, 'ee08d401558126e1000998fb66f2c3a75d14e04f66c6761f899d8db040f8323e', 'v1 compiled XML must stay byte-identical');
  pass('synfig-rig-v1 source function and compiled XML remain 100% byte-identical');

  // 11. Free-first safety check: block human petting wild tiger.
  const wildTiger = buildAnimalDesign('tiger', 1);
  const child2 = makeHuman('child_2', 'Rina', 'child');
  const petTigerScene: SceneSpec = {
    id: 'scene_safety_pet_tiger',
    index: 0,
    title: 'Safety Check',
    durationSeconds: 4,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'Forest edge',
    timeOfDay: 'day',
    cameraMove: 'static',
    transitionOut: 'cut',
    transitionDurationSeconds: 0,
    characters: [{ characterId: child2.id, positionX: -1.5, facing: 'right', expression: 'neutral', action: 'idle', rigVersion: 'synfig-rig-v2' }],
    dialogue: [],
    musicCues: [],
    actionSummary: 'A child tries to pet a tiger gently.',
    environmentSpec: { kind: 'outdoor', environmentType: 'forest' },
  };
  const safePlan = planEpisodeAnimalInteractions(baseEpisode({
    id: 'ep_safety',
    title: 'Safety',
    synopsis: 'A child wants to pet a tiger.',
    characters: [child2],
    scenes: [petTigerScene],
    animals: [wildTiger],
  }));
  assert.ok(safePlan.safetyNotes.some((n) => /blocked petting/i.test(n)), 'Safety planner must block petting a tiger');
  assert.equal(safePlan.manifest.scenes[0].interactions![0].kind, 'observe_wildlife');
  pass('Safety planner blocks petting non-pettable wild predators and downgrades to safe observation');

  console.log(`phase-g-animal-interaction.test.ts: ${passed}/11 PASS`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
