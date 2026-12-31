import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  ALL_ENVIRONMENT_TYPES,
  ALL_LIGHTING_PRESETS,
  ALL_PROP_KINDS,
  buildWeatherEffectsXml,
  computeEnvironmentPackHash,
  isIndoorEnvironmentType,
  materializeEnvironmentPack,
  getPropAssetPath,
  materializePropAsset,
  resolveCharacterPropInteraction,
  resolveEnvironmentLayerAsset,
  resolveEnvironmentTypeFromScene,
  resolveLightingPreset,
  resolveParallaxDepths,
} from '../server/engines/cartoon2d/environments/index.ts';
import {
  CartoonAssetPipeline,
  validateCartoonAssetBuffer,
} from '../server/engines/cartoon2d/assetPipeline.ts';
import { compileSceneToSynfigXmlV2 } from '../server/engines/cartoon2d/rigCompiler.ts';
import { computeSceneContentHash } from '../server/engines/cartoon2d/episodeProgress.ts';
import { CloudinaryStorageAdapter } from '../server/storage/cloudinaryAdapter.ts';
import { FluxWorkersAiProvider } from '../server/engines/images/fluxProvider.ts';
import { ImageQuotaLedger } from '../server/engines/images/quotaLedger.ts';
import type { CharacterDesign, EnvironmentPropSpec, EpisodeManifest, SceneSpec } from '../server/engines/cartoon2d/types.ts';

function makeTestChar(): CharacterDesign {
  return {
    id: 'tariq',
    name: 'Tariq',
    role: 'lead',
    description: 'Young traveler',
    personality: 'Brave and cheerful',
    voiceId: 'Puck',
    voiceStyle: 'Warm',
    heightScale: 1,
    buildScale: 1,
    palette: {
      skinHex: '#D8A27A',
      hairHex: '#1F2937',
      shirtHex: '#2563EB',
      pantsHex: '#334155',
      accentHex: '#F59E0B',
    },
    rigVersion: 'synfig-rig-v2',
  };
}

function makeEnvScene(overrides: Partial<SceneSpec> = {}): SceneSpec {
  return {
    id: overrides.id ?? 'env_scene_01',
    index: overrides.index ?? 1,
    title: overrides.title ?? 'Market Afternoon',
    durationSeconds: overrides.durationSeconds ?? 6,
    backgroundPreset: overrides.backgroundPreset ?? 'sunny_park',
    backgroundDescription: overrides.backgroundDescription ?? 'Lively outdoor market street',
    timeOfDay: overrides.timeOfDay ?? 'afternoon',
    cameraMove: overrides.cameraMove ?? 'pan_right',
    transitionOut: overrides.transitionOut ?? 'fade',
    transitionDurationSeconds: overrides.transitionDurationSeconds ?? 0.45,
    characters: overrides.characters ?? [
      { characterId: 'tariq', positionX: -0.5, facing: 'right', expression: 'happy', action: 'walk_in_left' },
    ],
    dialogue: overrides.dialogue ?? [],
    musicCues: overrides.musicCues ?? [
      { mood: 'calm', intensity: 0.3, startOffsetSeconds: 0, durationSeconds: 6, sfxTag: null },
    ],
    actionSummary: overrides.actionSummary ?? 'Environment parallax verification',
    rigCompilerVersion: 'synfig-rig-v2',
    ...overrides,
  };
}

function extractLayerOffsetX(xml: string, layerDesc: string): { startX: number; endX: number } | null {
  const idx = xml.indexOf(`desc="${layerDesc}"`);
  if (idx < 0) return null;
  const slice = xml.slice(idx, idx + 1200);
  const matches = [...slice.matchAll(/<waypoint[^>]*>[\s\S]*?<x>([-\d.]+)<\/x>/g)];
  if (matches.length >= 2) {
    return {
      startX: Number(matches[0][1]),
      endX: Number(matches[matches.length - 1][1]),
    };
  }
  const staticMatch = slice.match(/<offset><vector><x>([-\d.]+)<\/x>/);
  if (staticMatch) {
    const val = Number(staticMatch[1]);
    return { startX: val, endX: val };
  }
  return null;
}

async function main() {
  // Exercise the legacy environment/renderer fixtures independently of production AI availability.
  // The strict production gate is covered by dedicated strict-raster tests.
  const previousHostedRasterPolicy = process.env.REQUIRE_HOSTED_RASTER_ARTWORK;
  process.env.REQUIRE_HOSTED_RASTER_ARTWORK = 'false';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-phase3-test-'));
  let passed = 0;

  try {
    // 1. All 17 environment types generate valid 5-plane painted SVG packs
    assert.equal(ALL_ENVIRONMENT_TYPES.length, 17, 'Expected 17 environment types');
    const t0 = performance.now();
    for (const envType of ALL_ENVIRONMENT_TYPES) {
      const { manifest } = materializeEnvironmentPack({
        environmentType: envType,
        timeOfDay: isIndoorEnvironmentType(envType) ? 'day' : 'sunset',
        weather: isIndoorEnvironmentType(envType) ? 'dust_motes' : 'clouds',
        cacheRootDir: tmpDir,
      });
      for (const layerName of ['sky', 'far', 'mid', 'ground', 'foreground'] as const) {
        const layerPath = manifest.layers[layerName];
        assert.ok(layerPath && fs.existsSync(layerPath), `Missing ${envType}/${layerName} SVG`);
        const check = validateCartoonAssetBuffer(fs.readFileSync(layerPath), 'svg');
        assert.equal(check.ok, true, `Invalid SVG for ${envType}/${layerName}: ${check.error}`);
        assert.equal(check.width, 1600);
        assert.equal(check.height, 900);
      }
    }
    const envGenMs = Number((performance.now() - t0).toFixed(2));
    assert.equal(
      resolveEnvironmentTypeFromScene({ backgroundPreset: 'cozy_room', backgroundDescription: 'Hospital ward' }),
      'hospital',
    );
    assert.equal(
      resolveEnvironmentTypeFromScene({ backgroundPreset: 'sunny_park', backgroundDescription: 'Sandy beach waves' }),
      'beach',
    );
    console.log(`PASS 1: All 17 environment types (85 layered 1600×900 SVGs) generated & validated in ${envGenMs}ms`);
    passed += 1;

    // 2. Five-plane parallax depth separation & custom parallaxDepths
    const char = makeTestChar();
    const customDepths = { sky: 0.0, far: 0.12, mid: 0.42, actors: 1.0, foreground: 1.35 };
    const resolvedDepths = resolveParallaxDepths(customDepths);
    assert.deepEqual(resolvedDepths, customDepths);

    const panScene = makeEnvScene({
      cameraMove: 'pan_right',
      environmentSpec: {
        environmentType: 'village',
        kind: 'outdoor',
        weather: 'falling_leaves',
        weatherIntensity: 0.7,
        parallaxDepths: customDepths,
        groundY: -1.65,
      },
    });
    const panXml = compileSceneToSynfigXmlV2(panScene, [char], { width: 1280, height: 720, fps: 24 });
    const skyShift = extractLayerOffsetX(panXml, 'Plane_0_Sky');
    const farShift = extractLayerOffsetX(panXml, 'Plane_1_FarBg');
    const midShift = extractLayerOffsetX(panXml, 'Plane_2_MidBg');
    const fgShift = extractLayerOffsetX(panXml, 'Plane_4_Foreground');
    assert.ok(skyShift && farShift && midShift && fgShift, 'Expected parallax plane descriptors in XML');
    const dFar = Math.abs(farShift.endX - farShift.startX);
    const dMid = Math.abs(midShift.endX - midShift.startX);
    const dFg = Math.abs(fgShift.endX - fgShift.startX);
    assert.ok(dFar > 0, 'Far plane should move during pan_right');
    assert.ok(dMid > dFar, `Mid plane (${dMid}) must displace faster than far plane (${dFar})`);
    assert.ok(dFg > dMid, `Foreground plane (${dFg}) must displace faster than mid plane (${dMid})`);
    assert.ok(panXml.includes('Plane_3_Actors') && panXml.includes('GroundPlane'), 'Ground/actors plane must be present in 5-plane stack');
    console.log(`PASS 2: 5-plane parallax distinct speeds verified (far=${dFar.toFixed(3)}, mid=${dMid.toFixed(3)}, fg=${dFg.toFixed(3)})`);
    passed += 1;

    // 3. All 18 reusable props & character-prop interactions (hold skips world duplicate)
    assert.equal(ALL_PROP_KINDS.length, 18, 'Expected 18 prop kinds');
    for (const kind of ALL_PROP_KINDS) {
      const propSpec: EnvironmentPropSpec = {
        id: `prop_${kind}`,
        kind,
        positionX: 0.8,
        positionY: -1.4,
        scale: 1,
        plane: 'mid',
        state: kind === 'door' ? 'open' : 'default',
      };
      const builtProp = materializePropAsset({ prop: propSpec, cacheRootDir: tmpDir });
      assert.ok(fs.existsSync(builtProp.filePath), `Missing prop SVG for ${kind}`);
      const check = validateCartoonAssetBuffer(fs.readFileSync(builtProp.filePath), 'svg');
      assert.equal(check.ok, true, `Invalid prop SVG for ${kind}: ${check.error}`);
    }

    const bookProp: EnvironmentPropSpec = {
      id: 'book_1',
      kind: 'book',
      positionX: 0.2,
      positionY: -1.2,
      scale: 0.9,
      plane: 'mid',
    };
    const doorProp: EnvironmentPropSpec = {
      id: 'door_1',
      kind: 'door',
      positionX: 1.5,
      positionY: -1.5,
      scale: 1.0,
      plane: 'mid',
      state: 'open',
    };
    const chairProp: EnvironmentPropSpec = {
      id: 'ch_1',
      kind: 'chair',
      positionX: 0.4,
      positionY: -1.6,
      scale: 1,
      plane: 'mid',
    };
    const holdResolved = resolveCharacterPropInteraction(
      {
        characterId: 'tariq',
        positionX: 0,
        facing: 'right',
        expression: 'thinking',
        action: 'talk',
        interaction: { propId: 'book_1', kind: 'hold', hand: 'right' },
      },
      [bookProp, doorProp],
    );
    assert.ok(holdResolved, 'Expected resolved hold interaction');
    assert.equal(holdResolved.attachToCharacterHand, true);
    assert.equal(holdResolved.supported, true);

    const sitResolved = resolveCharacterPropInteraction(
      {
        characterId: 'tariq',
        positionX: 0.4,
        facing: 'right',
        expression: 'neutral',
        action: 'idle',
        interaction: { propId: 'ch_1', kind: 'sit' },
      },
      [chairProp],
    );
    assert.ok(sitResolved, 'Expected resolved sit interaction');
    assert.equal(sitResolved.attachToCharacterHand, false);
    assert.equal(sitResolved.targetPositionX, 0.4);

    const doorResolved = resolveCharacterPropInteraction(
      {
        characterId: 'tariq',
        positionX: 0.9,
        facing: 'right',
        expression: 'surprised',
        action: 'point',
        interaction: { propId: 'door_1', kind: 'open_door' },
      },
      [doorProp],
    );
    assert.ok(doorResolved && doorResolved.propStateOverride === 'open');

    const interactionScene = makeEnvScene({
      characters: [
        {
          characterId: 'tariq',
          positionX: 0,
          facing: 'right',
          expression: 'thinking',
          action: 'talk',
          interaction: { propId: 'book_1', kind: 'hold', hand: 'right' },
        },
      ],
      environmentSpec: {
        environmentType: 'classroom',
        kind: 'indoor',
        props: [bookProp, doorProp],
        groundY: -1.7,
      },
    });
    const interactXml = compileSceneToSynfigXmlV2(interactionScene, [char], { width: 1280, height: 720, fps: 24 });
    assert.ok(interactXml.includes('HeldProp_book_1'), 'Held prop should be attached inside character hand rig');
    assert.ok(interactXml.includes('Prop_door_1'), 'Non-held prop should remain in world plane');
    assert.ok(!interactXml.includes('desc="Prop_book_1"'), 'Held prop must not be duplicated in world plane');
    assert.ok(!interactXml.includes('desc="Prop_book_1_book"'), 'Held prop fallback rect must not be duplicated in world plane');
    const ownershipOnlyScene = makeEnvScene({
      characters: [{
        characterId: 'tariq',
        positionX: 0,
        facing: 'right',
        expression: 'happy',
        action: 'talk',
      }],
      environmentSpec: {
        environmentType: 'classroom',
        kind: 'indoor',
        props: [{ ...bookProp, heldByCharacterId: 'tariq' }],
        groundY: -1.7,
      },
    });
    const ownershipOnlyXml = compileSceneToSynfigXmlV2(ownershipOnlyScene, [char], { width: 1280, height: 720, fps: 24 });
    assert.ok(ownershipOnlyXml.includes('HeldProp_book_1'), 'heldByCharacterId alone must attach the prop to the owning character hand');
    assert.ok(!ownershipOnlyXml.includes('desc="Prop_book_1"'), 'ownership-attached props must not also render in the world plane');

    const greenTreePath = getPropAssetPath({
      prop: { id: 'tree_green', kind: 'tree', positionX: 0, tintHex: '#16803C' },
      cacheRootDir: tmpDir,
    });
    const redTreePath = getPropAssetPath({
      prop: { id: 'tree_red', kind: 'tree', positionX: 0, tintHex: '#B91C1C' },
      cacheRootDir: tmpDir,
    });
    assert.notEqual(greenTreePath, redTreePath, 'Different prop tints must never share a cached SVG path');

    const closedDoor = materializePropAsset({
      prop: { id: 'door_closed', kind: 'door', positionX: 0, state: 'closed' },
      cacheRootDir: tmpDir,
    });
    const openDoor = materializePropAsset({
      prop: { id: 'door_open', kind: 'door', positionX: 0, state: 'open' },
      cacheRootDir: tmpDir,
    });
    assert.notEqual(closedDoor.filePath, openDoor.filePath, 'Door states must use separate cached assets');
    const openDoorSvg = fs.readFileSync(openDoor.filePath, 'utf8');
    assert.ok(openDoorSvg.includes('data-state="open"'));
    assert.ok(openDoorSvg.includes('rotate(-62 128 56)'), 'Open door artwork must show the door leaf rotated');
    assert.throws(
      () => materializePropAsset({ kind: 'unknown_prop', cacheRootDir: tmpDir }),
      /Unsupported environment prop kind/,
      'Unknown prop kinds must fail clearly instead of silently rendering a generic placeholder',
    );
    const safeTint = materializePropAsset({
      prop: { id: 'safe_tint', kind: 'chair', positionX: 0, tintHex: 'red\" onload=\"alert(1)' },
      cacheRootDir: tmpDir,
    });
    assert.ok(fs.readFileSync(safeTint.filePath, 'utf8').includes('data-tint="#B77945"'), 'Invalid tint input must use a safe fallback');
    const safeState = materializePropAsset({
      prop: { id: 'safe_state', kind: 'door', positionX: 0, state: 'open" onload="alert(1)' as any },
      cacheRootDir: tmpDir,
    });
    assert.ok(fs.readFileSync(safeState.filePath, 'utf8').includes('data-state="default"'), 'Invalid prop state must fall back safely');
    console.log('PASS 3: All 18 props validated & hold/sit/open_door character interactions wired without duplication');
    passed += 1;

    // 4. All 6 lighting presets + indoor vs outdoor weather compatibility
    assert.equal(ALL_LIGHTING_PRESETS.length, 6, 'Expected 6 time-of-day lighting presets');
    const skyTopColors = new Set<string>();
    for (const preset of ALL_LIGHTING_PRESETS) {
      const grade = resolveLightingPreset(preset);
      assert.ok(grade.skyTop.startsWith('#') && grade.ambientHex.startsWith('#'));
      skyTopColors.add(grade.skyTop);
    }
    assert.equal(skyTopColors.size, 6, 'Each lighting preset should define a distinct sky palette');

    const outdoorRain = buildWeatherEffectsXml({ weather: 'rain', intensity: 0.8, endFrame: 48, indoor: false });
    const indoorRain = buildWeatherEffectsXml({ weather: 'rain', intensity: 0.8, endFrame: 48, indoor: true });
    const indoorDust = buildWeatherEffectsXml({ weather: 'dust_motes', intensity: 0.6, endFrame: 48, indoor: true });
    assert.ok(outdoorRain.includes('Weather_rain'), 'Outdoor rain must render particles');
    assert.equal(indoorRain, '', 'Rain must NEVER appear inside indoor environments');
    assert.ok(indoorDust.includes('Weather_dust_motes'), 'Dust motes should work indoors');
    console.log('PASS 4: 6 lighting presets verified & indoor/outdoor weather rules enforced');
    passed += 1;

    // 5. Missing environment asset recovery & asset security/alpha validation
    const missingLayer = resolveEnvironmentLayerAsset(
      { layerAssetUrls: { sky: path.join(tmpDir, 'nonexistent_sky.svg') } },
      'sky',
    );
    assert.equal(missingLayer.source, 'fallback_procedural');
    assert.ok(missingLayer.fallbackReason);

    const xssSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><script>alert(1)</script></svg>');
    assert.equal(validateCartoonAssetBuffer(xssSvg, 'svg').ok, false, 'SVG with <script> must be rejected');

    const badBuf = Buffer.from('not-an-image');
    assert.equal(validateCartoonAssetBuffer(badBuf, 'png').ok, false, 'Corrupt image buffer must be rejected');

    // Minimal valid 1x1 RGBA PNG header check (colorType = 6 at byte 25)
    const tinyRgbaPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    );
    const pngCheck = validateCartoonAssetBuffer(tinyRgbaPng, 'png');
    assert.equal(pngCheck.ok, true);
    assert.equal(pngCheck.format, 'png');
    assert.equal(pngCheck.hasTransparency, true, 'RGBA PNG must detect transparency support');
    console.log('PASS 5: Missing layer fallback, SVG XSS rejection, corrupt rejection & PNG alpha check verified');
    passed += 1;

    // 6. Cache versioning, episode hash invalidation & unconfigured Cloudinary/FLUX fail-closed safety
    const hashMorning = computeEnvironmentPackHash({ environmentType: 'mountain', timeOfDay: 'morning', weather: 'fog' });
    const hashNight = computeEnvironmentPackHash({ environmentType: 'mountain', timeOfDay: 'night', weather: 'fog' });
    const hashRain = computeEnvironmentPackHash({ environmentType: 'mountain', timeOfDay: 'night', weather: 'rain' });
    assert.notEqual(hashMorning, hashNight, 'Changing lighting preset must change environment pack hash');
    assert.notEqual(hashNight, hashRain, 'Changing weather must change environment pack hash');

    const isolatedQuota = new ImageQuotaLedger({ filePath: path.join(tmpDir, 'quota.json') });
    const savedEnv = {
      CF_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
      CF_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
      CLD_NAME: process.env.CLOUDINARY_CLOUD_NAME,
      CLD_KEY: process.env.CLOUDINARY_API_KEY,
      CLD_SECRET: process.env.CLOUDINARY_API_SECRET,
      CLD_URL: process.env.CLOUDINARY_URL,
    };
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;
    delete process.env.CLOUDINARY_URL;

    let res1;
    let res2;
    let firstMs = 0;
    let secondMs = 0;
    const ep: EpisodeManifest = {
      schemaVersion: 1,
      id: 'ep_env_cache',
      title: 'Mountain Journey',
      synopsis: 'Cache & service fallback test',
      genre: 'adventure',
      audience: 'general',
      language: 'en-US',
      fps: 24,
      width: 1280,
      height: 720,
      targetDurationSeconds: 10,
      totalPlannedDurationSeconds: 10,
      rigCompilerVersion: 'synfig-rig-v2',
      characters: [char],
      scenes: [
        makeEnvScene({
          id: 'sc_mtn',
          environmentSpec: {
            environmentType: 'mountain',
            kind: 'outdoor',
            weather: 'fog',
            groundY: -1.65,
            props: [{ id: 'camp_1', kind: 'campfire', positionX: 0.9, positionY: -1.6, scale: 1, plane: 'mid' }],
          },
        }),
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

    try {
      const unconfiguredFlux = new FluxWorkersAiProvider({ quotaLedger: isolatedQuota });
      const unconfiguredCld = new CloudinaryStorageAdapter();
      const pipeline = new CartoonAssetPipeline({
        cacheRootDir: tmpDir,
        cloudinary: unconfiguredCld,
        fluxProvider: unconfiguredFlux,
        syncCloudinary: true,
        enableOptionalFlux: true,
      });
      const status = pipeline.getServiceStatus();
      assert.equal(status.cloudinaryConfigured, false);
      assert.equal(status.fluxConfigured, false);
      assert.equal(status.paidFallbackEnabled, false);

      const tRun1 = performance.now();
      res1 = await pipeline.prepareEpisodeAssets(ep);
      firstMs = Number((performance.now() - tRun1).toFixed(2));
      assert.equal(res1.generatedCount, 2, 'First run should generate 1 character pack + 1 env pack');
      assert.equal(res1.cacheHits, 0);
      assert.equal(res1.cloudinaryStatus.configured, false);
      assert.equal(res1.cloudinaryStatus.uploadedCount, 0);
      assert.equal(res1.fluxStatus.attempted, false);
      assert.ok(res1.fluxStatus.skippedReason, 'Unconfigured FLUX must explain safe skip reason');

      const tRun2 = performance.now();
      res2 = await pipeline.prepareEpisodeAssets(ep);
      secondMs = Number((performance.now() - tRun2).toFixed(2));
      assert.equal(res2.cacheHits, 2, 'Second run must hit cache for both character & environment packs');
      assert.equal(res2.generatedCount, 0);

      // A partial cached manifest must be treated as a cache miss and rebuilt.
      const envHash = computeEnvironmentPackHash({ environmentType: 'mountain', timeOfDay: 'afternoon', weather: 'fog' });
      const envMarker = path.join(tmpDir, 'environments', 'mountain', envHash, 'pack.json');
      fs.writeFileSync(envMarker, JSON.stringify({ packId: 'broken-cache', layers: { sky: path.join(tmpDir, 'missing-sky.svg') } }));
      const res3 = await pipeline.prepareEpisodeAssets(ep);
      assert.equal(res3.generatedCount, 1, 'Incomplete environment cache must be rebuilt');
      assert.equal(res3.cacheHits, 1, 'Valid character cache should remain reusable');
      const rebuiltManifest = JSON.parse(fs.readFileSync(envMarker, 'utf8'));
      assert.deepEqual(Object.keys(rebuiltManifest.layers).sort(), ['far', 'foreground', 'ground', 'mid', 'sky']);
    } finally {
      if (savedEnv.CF_ACCOUNT_ID !== undefined) process.env.CLOUDFLARE_ACCOUNT_ID = savedEnv.CF_ACCOUNT_ID;
      if (savedEnv.CF_TOKEN !== undefined) process.env.CLOUDFLARE_API_TOKEN = savedEnv.CF_TOKEN;
      if (savedEnv.CLD_NAME !== undefined) process.env.CLOUDINARY_CLOUD_NAME = savedEnv.CLD_NAME;
      if (savedEnv.CLD_KEY !== undefined) process.env.CLOUDINARY_API_KEY = savedEnv.CLD_KEY;
      if (savedEnv.CLD_SECRET !== undefined) process.env.CLOUDINARY_API_SECRET = savedEnv.CLD_SECRET;
      if (savedEnv.CLD_URL !== undefined) process.env.CLOUDINARY_URL = savedEnv.CLD_URL;
    }

    const hashBeforeEnvEdit = computeSceneContentHash(ep, ep.scenes[0]);
    ep.scenes[0].environmentSpec!.packHash = 'updated_env_hash';
    const hashAfterEnvEdit = computeSceneContentHash(ep, ep.scenes[0]);
    assert.notEqual(hashBeforeEnvEdit, hashAfterEnvEdit, 'Changing environment packHash must invalidate scene cache hash');
    console.log(`PASS 6: Asset cache versioning (run1=${firstMs}ms, cacheHit=${secondMs}ms), unconfigured Cloudinary & fail-closed FLUX verified`);
    passed += 1;

    console.log(`\nALL ${passed}/6 Phase 3 environment tests PASSED.`);
  } finally {
    if (previousHostedRasterPolicy === undefined) delete process.env.REQUIRE_HOSTED_RASTER_ARTWORK;
    else process.env.REQUIRE_HOSTED_RASTER_ARTWORK = previousHostedRasterPolicy;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Phase 3 test FAILED:', err);
  process.exit(1);
});
