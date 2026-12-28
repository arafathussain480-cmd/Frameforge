import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  ALL_CHARACTER_EXPRESSIONS,
  ALL_CHARACTER_VIEWS,
  ALL_MOUTH_VISEMES,
  CHARACTER_BODY_PARTS,
  computeCharacterIdentityHash,
  getViewDrawOrder,
  materializeCharacterAssetPack,
  normalizeCharacterAppearance,
  resolveCharacterPartAsset,
  resolveCharacterVisemeAsset,
} from '../server/engines/cartoon2d/rigs/rig-v2/index.ts';
import {
  bindEpisodeCharactersToLibrary,
  mapLibraryProfileToCartoonDesign,
} from '../server/engines/cartoon2d/characterLibraryBridge.ts';
import { compileSceneToSynfigXml, compileSceneToSynfigXmlV2 } from '../server/engines/cartoon2d/rigCompiler.ts';
import { validateCartoonAssetBuffer } from '../server/engines/cartoon2d/assetPipeline.ts';
import { computeSceneContentHash } from '../server/engines/cartoon2d/episodeProgress.ts';
import { CharacterReferenceStore } from '../server/engines/cinematic/characterStore.ts';
import type { CharacterDesign, EpisodeManifest, SceneSpec } from '../server/engines/cartoon2d/types.ts';

function makeCharacter(overrides: Partial<CharacterDesign> = {}): CharacterDesign {
  return {
    id: overrides.id ?? 'rafi_hero',
    name: overrides.name ?? 'Rafi',
    role: overrides.role ?? 'lead',
    description: overrides.description ?? 'Curious young inventor wearing a teal kurta and glasses.',
    personality: overrides.personality ?? 'Warm, curious, expressive',
    voiceId: overrides.voiceId ?? 'Puck',
    voiceStyle: overrides.voiceStyle ?? 'Friendly teen',
    heightScale: overrides.heightScale ?? 1.0,
    buildScale: overrides.buildScale ?? 1.0,
    palette: overrides.palette ?? {
      skinHex: '#D8A27A',
      hairHex: '#1C1917',
      shirtHex: '#0F766E',
      pantsHex: '#334155',
      accentHex: '#F59E0B',
    },
    rigVersion: overrides.rigVersion ?? 'synfig-rig-v2',
    preferredView: overrides.preferredView ?? 'three_quarter',
    appearance: overrides.appearance ?? {
      faceShape: 'round',
      hairStyle: 'short_spiky',
      eyeShape: 'round',
      eyeColorHex: '#2C1A11',
      eyebrowShape: 'soft_arc',
      clothingStyle: 'kurta_pajama',
      shoeStyle: 'sneakers',
      shoeColorHex: '#1E293B',
      accessories: ['glasses', 'scarf'],
    },
    ...overrides,
  };
}

function makeScene(characters: SceneSpec['characters'], overrides: Partial<SceneSpec> = {}): SceneSpec {
  return {
    id: overrides.id ?? 'scene_01',
    index: overrides.index ?? 1,
    title: overrides.title ?? 'Village Morning',
    durationSeconds: overrides.durationSeconds ?? 6,
    backgroundPreset: overrides.backgroundPreset ?? 'sunny_park',
    backgroundDescription: overrides.backgroundDescription ?? 'Bright village park with trees',
    timeOfDay: overrides.timeOfDay ?? 'morning',
    cameraMove: overrides.cameraMove ?? 'static',
    transitionOut: overrides.transitionOut ?? 'fade',
    transitionDurationSeconds: overrides.transitionDurationSeconds ?? 0.45,
    characters,
    dialogue: overrides.dialogue ?? [
      {
        id: 'd1',
        speakerId: characters[0]?.characterId ?? 'rafi_hero',
        text: 'Hello everyone! Today we build something amazing.',
        emotion: 'excited',
        startOffsetSeconds: 0.4,
        estimatedDurationSeconds: 2.8,
      },
    ],
    musicCues: overrides.musicCues ?? [
      { mood: 'upbeat', intensity: 0.3, startOffsetSeconds: 0, durationSeconds: 6, sfxTag: null },
    ],
    actionSummary: overrides.actionSummary ?? 'Expressive dialogue with view switch and gestures',
    rigCompilerVersion: overrides.rigCompilerVersion ?? 'synfig-rig-v2',
    ...overrides,
  };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-phase2-test-'));
  let passed = 0;

  try {
    // 1. Complete rig-v2 asset pack generation: 26 parts × 4 views + 8 visemes + 9 expressions
    const rafi = makeCharacter();
    const t0 = performance.now();
    const built = materializeCharacterAssetPack({
      design: rafi,
      cacheRootDir: tmpDir,
      activeView: 'three_quarter',
    });
    const genMs = Number((performance.now() - t0).toFixed(2));
    assert.equal(ALL_CHARACTER_VIEWS.length, 4, 'Expected 4 character views');
    assert.equal(ALL_CHARACTER_EXPRESSIONS.length, 9, 'Expected 9 facial expressions');
    assert.equal(ALL_MOUTH_VISEMES.length, 8, 'Expected 8 mouth visemes');
    assert.equal(CHARACTER_BODY_PARTS.length, 26, 'Expected 26 master rig body parts');

    let validatedSvgCount = 0;
    for (const view of ALL_CHARACTER_VIEWS) {
      const partMap = built.manifest.views[view];
      assert.ok(partMap, `Missing view map for ${view}`);
      for (const part of CHARACTER_BODY_PARTS) {
        const filePath = partMap[part];
        assert.ok(filePath && fs.existsSync(filePath), `Missing SVG asset for ${view}/${part}`);
        const buf = fs.readFileSync(filePath);
        const check = validateCartoonAssetBuffer(buf, 'svg');
        assert.equal(check.ok, true, `Invalid SVG for ${view}/${part}: ${check.error}`);
        assert.equal(check.format, 'svg');
        assert.equal(check.hasTransparency, true);
        validatedSvgCount += 1;
      }
    }
    for (const viseme of ALL_MOUTH_VISEMES) {
      const vPath = built.manifest.visemes[viseme];
      assert.ok(vPath && fs.existsSync(vPath), `Missing viseme SVG for ${viseme}`);
      const buf = fs.readFileSync(vPath);
      const check = validateCartoonAssetBuffer(buf, 'svg');
      assert.equal(check.ok, true, `Invalid SVG for viseme ${viseme}: ${check.error}`);
      const text = buf.toString('utf-8');
      assert.ok(text.includes('<path') || text.includes('<ellipse') || text.includes('<rect'), `Viseme ${viseme} SVG should contain artwork shapes`);
      validatedSvgCount += 1;
    }
    console.log(`PASS 1: Materialized & validated ${validatedSvgCount} rig-v2 SVG assets in ${genMs}ms`);
    passed += 1;

    // 2. Character identity consistency across scenes/episodes & hash sensitivity
    const rafiClone = makeCharacter();
    const hashA = computeCharacterIdentityHash(rafi);
    const hashB = computeCharacterIdentityHash(rafiClone);
    assert.equal(hashA, hashB, 'Identical character design must yield identical identity hash');

    const rafiModifiedOutfit = makeCharacter({
      palette: { ...rafi.palette, shirtHex: '#DC2626' },
      appearance: { ...rafi.appearance, clothingStyle: 'jacket_pants' },
    });
    assert.notEqual(
      computeCharacterIdentityHash(rafiModifiedOutfit),
      hashA,
      'Changing outfit/palette must yield a new identity hash to prevent stale cache collisions',
    );
    const norm = normalizeCharacterAppearance(rafi);
    assert.equal(norm.clothingStyle, 'kurta_pajama');
    assert.deepEqual(norm.accessories, ['glasses', 'scarf']);
    console.log('PASS 2: Character identity hash is deterministic across episodes & outfit-sensitive');
    passed += 1;

    // 3. Missing / corrupt asset fallback never crashes and reports fallback reason
    const damagedPack = {
      ...built.rigAssetPack,
      views: {
        ...built.rigAssetPack.views,
        front: {
          ...(built.rigAssetPack.views?.front ?? {}),
          torso: path.join(tmpDir, 'does_not_exist_torso.svg'),
        },
      },
      visemes: {
        ...built.rigAssetPack.visemes,
        oh: path.join(tmpDir, 'does_not_exist_oh.svg'),
      },
    };
    const rafiDamaged: CharacterDesign = { ...rafi, rigAssetPack: damagedPack };
    const fallbackPart = resolveCharacterPartAsset(rafiDamaged.rigAssetPack, 'front', 'torso');
    assert.equal(fallbackPart.source, 'fallback_procedural');
    assert.ok(fallbackPart.fallbackReason, 'Expected fallbackReason when SVG file is missing');
    const fallbackViseme = resolveCharacterVisemeAsset(rafiDamaged.rigAssetPack, 'oh');
    assert.equal(fallbackViseme.source, 'fallback_procedural');

    const fallbackXml = compileSceneToSynfigXmlV2(
      makeScene([{ characterId: rafiDamaged.id, positionX: 0, facing: 'right', expression: 'happy', action: 'talk' }]),
      [rafiDamaged],
      { width: 1280, height: 720, fps: 24 },
    );
    assert.ok(fallbackXml.includes('<canvas') && fallbackXml.includes('</canvas>'));
    assert.ok(!fallbackXml.includes('does_not_exist_torso.svg'), 'Broken SVG path must never leak into Synfig XML');
    console.log('PASS 3: Missing asset fallback safely degrades to procedural shapes without broken imports');
    passed += 1;

    // 4. View switching & draw order (front, three_quarter, profile, back hides face features)
    const frontOrder = getViewDrawOrder('front');
    const threeQOrder = getViewDrawOrder('three_quarter');
    const profileOrder = getViewDrawOrder('profile');
    const backOrder = getViewDrawOrder('back');
    assert.ok(frontOrder.length >= 10 && threeQOrder.length >= 10 && profileOrder.length >= 10 && backOrder.length >= 8);
    assert.ok(
      backOrder.indexOf('hair_back') > backOrder.indexOf('head') || backOrder.includes('hair_front'),
      'Back view draw order must layer hair over back of head',
    );
    const rafiReady: CharacterDesign = { ...rafi, rigAssetPack: built.rigAssetPack };
    const backXml = compileSceneToSynfigXmlV2(
      makeScene([
        {
          characterId: rafiReady.id,
          positionX: 0,
          facing: 'right',
          expression: 'neutral',
          action: 'idle',
          view: 'back',
        },
      ]),
      [rafiReady],
      { width: 1280, height: 720, fps: 24 },
    );
    assert.ok(backXml.includes('_HairBackCover'), 'Back view must render hair cover over back of head');
    assert.ok(!backXml.includes('desc="Eyes"'), 'Back view must hide eyes');
    assert.ok(!backXml.includes('desc="MouthVisemeSwitch"'), 'Back view must hide mouth visemes');
    assert.ok(!backXml.includes('desc="BrowL"'), 'Back view must hide eyebrows');
    console.log('PASS 4: All 4 character views have ordered draw stacks and back view hides facial features');
    passed += 1;

    // 5. All 9 facial expressions + animated per-beat brow/eyelid waypoints + all 8 viseme SVG imports
    const exprScene = makeScene(
      [
        {
          characterId: rafiReady.id,
          positionX: -0.6,
          facing: 'right',
          expression: 'neutral',
          action: 'talk',
          beats: ALL_CHARACTER_EXPRESSIONS.map((expression, i) => ({
            startOffsetSeconds: i * 0.5,
            durationSeconds: 0.5,
            action: i % 2 === 0 ? 'talk' : 'point',
            expression,
            targetView: ALL_CHARACTER_VIEWS[i % ALL_CHARACTER_VIEWS.length],
          })),
        },
      ],
      {
        durationSeconds: 5,
        lipSyncCues: ALL_MOUTH_VISEMES.map((viseme, i) => ({
          speakerId: rafiReady.id,
          startFrame: i * 12,
          endFrame: (i + 1) * 12 - 1,
          viseme,
          openness: 0.7,
        })),
      },
    );
    const tc0 = performance.now();
    const exprXml = compileSceneToSynfigXmlV2(exprScene, [rafiReady], { width: 1280, height: 720, fps: 24 });
    const compileMs = Number((performance.now() - tc0).toFixed(2));
    assert.ok(exprXml.includes('desc="BrowL"') && exprXml.includes('desc="BrowR"'), 'Missing animated brow layers');
    assert.ok(exprXml.includes('<animated type="angle">'), 'Brows must have animated angle waypoints across beats');
    assert.ok(exprXml.includes('desc="Eyes"'), 'Missing animated eyes layer');
    for (const viseme of ALL_MOUTH_VISEMES) {
      assert.ok(exprXml.includes(`desc="viseme_${viseme}"`), `Missing mouth viseme group for ${viseme}`);
      assert.ok(exprXml.includes(`${viseme}.svg`), `Missing SVG import for viseme ${viseme}`);
    }
    assert.ok(exprXml.includes('<layer type="import"'), 'Rig v2 must emit Synfig import layers for SVG part artwork');
    console.log(`PASS 5: All 9 expressions, animated brow/eye waypoints, and 8 viseme SVG imports compiled in ${compileMs}ms`);
    passed += 1;

    // 6. Default compiler remains synfig-rig-v1 (opt-in protection preserved)
    const defaultXml = compileSceneToSynfigXml(
      makeScene([{ characterId: rafiReady.id, positionX: 0, facing: 'right', expression: 'afraid', action: 'talk' }], {
        rigCompilerVersion: undefined,
      }),
      [{ ...rafiReady, rigVersion: 'synfig-rig-v1' }],
      { width: 1280, height: 720, fps: 24 },
    );
    assert.ok(!defaultXml.includes('CameraRig_v2'), 'Default compiler without v2 opt-in must remain synfig-rig-v1');
    assert.ok(defaultXml.includes('<canvas') && defaultXml.includes('</canvas>'));
    console.log('PASS 6: synfig-rig-v1 remains default & supports extended expressions safely');
    passed += 1;

    // 7. Existing shared Character Library bridge (non-destructive profile mapping + reference link)
    const storeFile = path.join(tmpDir, 'character-library.json');
    const charStore = new CharacterReferenceStore({ filePath: storeFile, usePostgres: false });
    const profile = await charStore.createProfile({
      id: 'lib_mina',
      ownerUserId: 'user_test_1',
      name: 'Mina',
      styleMode: '2d_cartoon',
      voiceId: 'Kore',
      immutableTraits: {
        canonicalAppearance: 'Warm brown skin, cheerful expressive face',
        hairstyle: 'Long wavy black hair with side ponytail',
        eyeDescription: 'Bright dark brown eyes',
        fixedClothing: 'Crimson jacket and navy trousers',
        accessories: 'Round glasses and yellow scarf',
        visualFeatures: 'Energetic science student',
      },
    });
    const refAdd = await charStore.addReference({
      characterId: profile.id,
      ownerUserId: 'user_test_1',
      label: 'Front Turnaround',
      cloudinaryAssetId: null,
      cloudinaryPublicId: 'test/mina_front',
      secureUrl: 'https://res.cloudinary.com/demo/image/upload/mina_front.png',
      checksumSha256: crypto.createHash('sha256').update('mina-ref-bytes').digest('hex'),
      contentType: 'image/png',
      width: 512,
      height: 512,
      sizeBytes: 12345,
      source: 'upload',
      autoApprove: true,
      approvedBy: 'user_test_1',
      setPrimary: true,
    });
    assert.ok(refAdd, 'Failed to add approved reference to test CharacterReferenceStore');

    const mappedMina = mapLibraryProfileToCartoonDesign(profile);
    assert.equal(mappedMina.characterProfileId, 'lib_mina');
    assert.equal(mappedMina.appearance?.hairStyle, 'ponytail');
    assert.ok(mappedMina.appearance?.accessories?.includes('glasses'));
    assert.ok(mappedMina.appearance?.accessories?.includes('scarf'));
    assert.equal(mappedMina.palette.shirtHex, '#BE123C', 'Crimson jacket trait should map to crimson hex');
    assert.equal(mappedMina.palette.skinHex, '#A66F48', 'Warm brown skin trait should map deterministically');

    const episodeManifest: EpisodeManifest = {
      schemaVersion: 1,
      id: 'ep_lib_test',
      title: 'Two Friends',
      synopsis: 'Library integration test',
      genre: 'family',
      audience: 'kids',
      language: 'bn-BD',
      fps: 24,
      width: 1280,
      height: 720,
      targetDurationSeconds: 12,
      totalPlannedDurationSeconds: 12,
      rigCompilerVersion: 'synfig-rig-v2',
      characters: [
        rafi,
        {
          ...mappedMina,
          id: 'mina_ep',
          rigVersion: 'synfig-rig-v2',
          appearance: { ...mappedMina.appearance, clothingStyle: 'dress', shoeStyle: 'loafers' },
        },
      ],
      scenes: [
        makeScene([
          { characterId: rafi.id, positionX: -1.2, facing: 'right', expression: 'happy', action: 'wave' },
          { characterId: 'mina_ep', positionX: 1.2, facing: 'left', expression: 'confused', action: 'talk' },
        ]),
      ],
      storyArc: { hook: 'h', setup: 's', conflict: 'c', climax: 'cl', resolution: 'r' },
      engine: 'synfig',
      secondaryEngineEvaluated: {
        name: 'OpenToonz',
        adopted: false,
        rationale: 'Synfig selected for headless CI compatibility.',
      },
      createdAt: new Date().toISOString(),
    };

    const bindRes = await bindEpisodeCharactersToLibrary({
      manifest: episodeManifest,
      ownerUserId: 'user_test_1',
      productionRunId: 'run_phase2_001',
      characterStore: charStore,
      cacheRootDir: tmpDir,
      materializeRigPacks: true,
    });
    assert.equal(bindRes.matchedProfiles.length, 1);
    assert.equal(bindRes.matchedProfiles[0].profileId, 'lib_mina');
    assert.equal(bindRes.matchedProfiles[0].referenceLinked, true);
    assert.equal(bindRes.materializedPackCount, 2);
    assert.ok(episodeManifest.characters[0].rigAssetPack?.hash);
    assert.ok(episodeManifest.characters[1].rigAssetPack?.hash);

    // Confirm multi-character compilation keeps both distinct characters & outfits in the same scene
    const multiXml = compileSceneToSynfigXmlV2(episodeManifest.scenes[0], episodeManifest.characters, {
      width: 1280,
      height: 720,
      fps: 24,
    });
    assert.ok(multiXml.includes(rafi.id) && multiXml.includes('mina_ep'));
    assert.notEqual(
      episodeManifest.characters[0].rigAssetPack?.hash,
      episodeManifest.characters[1].rigAssetPack?.hash,
    );
    const sceneHashBefore = computeSceneContentHash(episodeManifest, episodeManifest.scenes[0]);
    episodeManifest.characters[1].rigAssetPack!.hash = 'different_hash_99';
    const sceneHashAfter = computeSceneContentHash(episodeManifest, episodeManifest.scenes[0]);
    assert.notEqual(sceneHashBefore, sceneHashAfter, 'Updating character rigAssetPack hash must invalidate scene cache');
    console.log('PASS 7: Shared Character Library bridge links profiles/refs & multi-character scene compiles cleanly');
    passed += 1;

    console.log(`\nALL ${passed}/7 Phase 2 character tests PASSED.`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Phase 2 test FAILED:', err);
  process.exit(1);
});
