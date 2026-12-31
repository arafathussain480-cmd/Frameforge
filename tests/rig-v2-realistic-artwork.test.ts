import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { materializeCharacterAssetPack } from '../server/engines/cartoon2d/rigs/rig-v2/index.ts';
import { CartoonAssetPipeline, validateCartoonAssetBuffer } from '../server/engines/cartoon2d/assetPipeline.ts';
import { compileSceneToSynfigXmlV2 } from '../server/engines/cartoon2d/rigCompiler.ts';
import type { CharacterDesign, EpisodeManifest, SceneSpec } from '../server/engines/cartoon2d/types.ts';

function makeCharacter(): CharacterDesign {
  return {
    id: 'amina',
    name: 'Amina',
    role: 'lead',
    description: 'A young Bangladeshi village storyteller',
    personality: 'Curious and kind',
    voiceId: 'Kore',
    voiceStyle: 'warm',
    heightScale: 1,
    buildScale: 1,
    rigVersion: 'synfig-rig-v2',
    palette: {
      skinHex: '#A66F48',
      hairHex: '#211A18',
      shirtHex: '#0F766E',
      pantsHex: '#334155',
      accentHex: '#EAB308',
    },
    appearance: {
      faceShape: 'oval',
      hairStyle: 'long_wavy',
      eyeShape: 'almond',
      eyeColorHex: '#3B2418',
      eyebrowShape: 'soft_arc',
      clothingStyle: 'kurta_pajama',
      shoeStyle: 'sandals',
      shoeColorHex: '#5B4636',
      accessories: ['earrings', 'scarf'],
    },
  };
}

function makeScene(): SceneSpec {
  return {
    id: 'village_artwork_scene',
    index: 1,
    title: 'Village Morning',
    durationSeconds: 3,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'A quiet Bangladeshi village beside green paddy fields',
    timeOfDay: 'morning',
    cameraMove: 'pan_right',
    transitionOut: 'cut',
    transitionDurationSeconds: 0.2,
    characters: [{
      characterId: 'amina',
      positionX: 0,
      facing: 'right',
      expression: 'happy',
      action: 'talk',
      view: 'three_quarter',
    }],
    dialogue: [],
    musicCues: [],
    actionSummary: 'Amina talks beside a rural homestead',
    rigCompilerVersion: 'synfig-rig-v2',
    environmentSpec: {
      kind: 'outdoor',
      environmentType: 'village',
      weather: 'none',
      props: [
        { id: 'tree_1', kind: 'tree', positionX: -1.8, positionY: -1.1, scale: 0.8, plane: 'mid' },
        { id: 'sign_1', kind: 'signboard', positionX: 1.8, positionY: -0.8, scale: 0.55, plane: 'foreground', tintHex: '#B77945' },
      ],
    },
  };
}

async function main() {
  // This is a renderer/rig compatibility fixture, not a production artwork run.
  // Production remains strict-by-default; strict-raster-artwork.test.ts verifies that gate.
  const previousHostedRasterPolicy = process.env.REQUIRE_HOSTED_RASTER_ARTWORK;
  process.env.REQUIRE_HOSTED_RASTER_ARTWORK = 'false';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'frameforge-realistic-art-'));
  try {
    const character = makeCharacter();
    const directPack = materializeCharacterAssetPack({ design: character, cacheRootDir: tmp });
    const front = directPack.manifest.views.front as Record<string, string>;
    const face = fs.readFileSync(front.face, 'utf8');
    const torso = fs.readFileSync(front.torso, 'utf8');
    const thigh = fs.readFileSync(front.left_thigh, 'utf8');
    const hair = fs.readFileSync(front.hair_front, 'utf8');

    assert.match(face, /linearGradient/);
    assert.match(face, /E98B83|ellipse/);
    assert.match(torso, /stroke-dasharray|stroke-width/);
    assert.notEqual(torso, thigh, 'Torso and leg must not reuse the same placeholder silhouette');
    assert.match(fs.readFileSync(front.left_upper_arm, 'utf8'), /M256 -8 C166 -8/, 'Upper arm must overlap the shoulder and elbow pivots');
    assert.match(fs.readFileSync(front.right_forearm, 'utf8'), /M256 -10 C180 -10/, 'Forearm must overlap the elbow and wrist pivots');
    assert.match(hair, /long_wavy|Q|C/);
    assert.match(hair, /url\(#g_hair_front_front_hf\)/);
    assert.match(fs.readFileSync(front.left_hand, 'utf8'), /M202 242 Q190 198 190 92/, 'Hand must contain distinct articulated finger silhouettes');
    assert.match(fs.readFileSync(front.left_hand, 'utf8'), /M206 302 Q256 326 306 302/, 'Hand must include palm crease detail');
    assert.match(fs.readFileSync(front.eyes, 'utf8'), /l-10 -9/, 'Eyes must include individual eyelash details');
    assert.match(thigh, /url\(#g_left_thigh_front_th\)/);
    assert.match(thigh, /M154 0 C130 42/, 'Thigh must use a tapered anatomical silhouette, not a capsule');
    assert.match(fs.readFileSync(front.left_shin, 'utf8'), /M164 0 Q256 -18/, 'Shin must taper naturally and overlap knee/ankle joints');
    assert.match(fs.readFileSync(front.left_forearm, 'utf8'), /url\(#g_left_forearm_front_fa\)/);
    assert.match(fs.readFileSync(front.left_forearm, 'utf8'), /M256 -10 C180 -10/, 'Forearm must extend into elbow and wrist connectors');
    assert.notEqual(
      fs.readFileSync(directPack.manifest.views.profile.face, 'utf8'),
      face,
      'Profile artwork must differ from front artwork',
    );

    const visemeFiles = Object.values(directPack.manifest.visemes);
    assert.equal(new Set(visemeFiles.map((p) => fs.readFileSync(p, 'utf8'))).size, 8);
    const partFiles = Object.values(directPack.manifest.views).flatMap((view: any) => Object.values(view) as string[]);
    assert.equal(partFiles.length, 26 * 4);
    for (const file of [...partFiles, ...visemeFiles]) {
      const check = validateCartoonAssetBuffer(fs.readFileSync(file), 'svg');
      assert.equal(check.ok, true, `Invalid generated SVG: ${file}`);
    }

    const alternate = makeCharacter();
    alternate.id = 'raihan';
    alternate.appearance = {
      ...alternate.appearance!,
      hairStyle: 'short_spiky',
      eyeShape: 'round',
      clothingStyle: 'hoodie',
      shoeStyle: 'boots',
    };
    const alternatePack = materializeCharacterAssetPack({ design: alternate, cacheRootDir: tmp });
    const alternateFront = alternatePack.manifest.views.front as Record<string, string>;
    assert.match(fs.readFileSync(alternateFront.eyes, 'utf8'), /ellipse/);
    assert.match(fs.readFileSync(alternateFront.torso, 'utf8'), /M118 76|M226 114/, 'Hoodie torso must include its body and drawstrings');
    assert.match(fs.readFileSync(alternateFront.left_foot, 'utf8'), /M128 96/, 'Boot footwear must use the tall boot silhouette');

    const scene = makeScene();
    const episode = {
      schemaVersion: 1,
      id: 'realistic_artwork_test',
      title: 'Village Artwork Test',
      synopsis: 'Rig artwork integration test',
      genre: 'family',
      audience: 'general',
      language: 'bn-BD',
      fps: 24,
      width: 1280,
      height: 720,
      targetDurationSeconds: 3,
      totalPlannedDurationSeconds: 3,
      rigCompilerVersion: 'synfig-rig-v2',
      characters: [character],
      scenes: [scene],
      storyArc: { hook: 'h', setup: 's', conflict: 'c', climax: 'c', resolution: 'r' },
      engine: 'synfig',
      secondaryEngineEvaluated: { name: 'OpenToonz', adopted: false, rationale: 'Synfig compatibility' },
      createdAt: new Date().toISOString(),
    } as EpisodeManifest;

    const pipeline = new CartoonAssetPipeline({
      cacheRootDir: path.join(tmp, 'pipeline-cache'),
      cloudinary: { getConfiguration: () => ({ configured: false }) },
      fluxProvider: { getConfiguration: () => ({ configured: false }) },
      syncCloudinary: false,
      enableOptionalFlux: false,
      requireRasterized: true,
    });
    const result = await pipeline.prepareEpisodeAssets(episode);

    assert.equal(result.generatedCount, 2, 'One character pack and one environment pack should be generated');
    assert.ok(character.rigAssetPack?.views?.three_quarter?.face);
    assert.match(character.rigAssetPack!.views!.three_quarter!.face!, /\.png$/i, 'Synfig must receive rasterized character PNGs');
    assert.ok(fs.existsSync(character.rigAssetPack!.views!.three_quarter!.face!));
    for (const layer of ['sky', 'far', 'mid', 'ground', 'foreground'] as const) {
      const asset = scene.environmentSpec?.layerAssetUrls?.[layer];
      assert.ok(asset && fs.existsSync(asset), `Scene is missing connected ${layer} environment asset`);
      assert.match(asset!, /\.png$/i, `Synfig must receive rasterized ${layer} environment PNG`);
      const environmentPng = validateCartoonAssetBuffer(fs.readFileSync(asset!), 'png');
      assert.equal(environmentPng.width, 1600, `${layer} PNG width must be full-resolution 1600px`);
      assert.equal(environmentPng.height, 900, `${layer} PNG height must be full-resolution 900px`);
    }
    const midSvgPath = scene.environmentSpec!.layerAssetUrls!.mid!.replace(/\.w\d+h\d+\.png$/i, '.svg');
    const farSvgPath = scene.environmentSpec!.layerAssetUrls!.far!.replace(/\.w\d+h\d+\.png$/i, '.svg');
    const groundSvgPath = scene.environmentSpec!.layerAssetUrls!.ground!.replace(/\.w\d+h\d+\.png$/i, '.svg');
    const midVillageSvg = fs.readFileSync(midSvgPath, 'utf8');
    const groundVillageSvg = fs.readFileSync(groundSvgPath, 'utf8');
    assert.match(midVillageSvg, /tinRibs|tinRoof/, 'Village houses must use detailed tin-roof artwork');
    assert.match(midVillageSvg, /data-detail="bambooGrove"/, 'Village midground must include bamboo vegetation');
    assert.match(midVillageSvg, /data-detail="villageFence"/, 'Village midground must include a rural fence');
    assert.match(groundVillageSvg, /data-detail="pondReeds"/, 'Village pond must include reeds and shoreline vegetation');
    assert.match(groundVillageSvg, /B9653F/, 'Village ground must include a detailed clay water pot');
    assert.match(fs.readFileSync(farSvgPath, 'utf8'), /farRiceRows/, 'Village distance plane must include paddy-field texture');
    assert.match(fs.readFileSync(groundSvgPath, 'utf8'), /riceTexture/, 'Village ground plane must include rice and grass detail');
    assert.match(fs.readFileSync(groundSvgPath, 'utf8'), /M1070 900/, 'Village ground plane must include a visible pond');

    for (const prop of scene.environmentSpec?.props ?? []) {
      assert.ok(prop.assetUrl && fs.existsSync(prop.assetUrl), `Prop ${prop.id} is missing its rasterized asset`);
      assert.match(prop.assetUrl!, /\.png$/i, `Synfig must receive rasterized prop PNG for ${prop.id}`);
    }

    const xml = compileSceneToSynfigXmlV2(scene, [character], { width: 1280, height: 720, fps: 24 });
    assert.ok(xml.includes('Char_amina_Amina_LeftLeg_UpperAsset'), 'Legs must use illustrated tapered thigh artwork');
    assert.ok(xml.includes('Char_amina_Amina_LeftLeg_LowerAsset'), 'Legs must use illustrated tapered shin artwork');
    assert.ok(xml.includes('Char_amina_Amina_LeftArmPivot_UpperAsset'), 'Arms must use illustrated upper-arm artwork');
    assert.ok(xml.includes('Char_amina_Amina_LeftArmPivot_LowerAsset'), 'Arms must use illustrated forearm artwork');
    assert.ok(!xml.includes('Connector'), 'Character joints must not render as detached circular connector caps');
    assert.ok(xml.includes('OutdoorSkyAsset'));
    const skyLayerStart = xml.indexOf('desc="OutdoorSkyAsset"');
    assert.ok(skyLayerStart >= 0);
    const skyLayerXml = xml.slice(skyLayerStart, skyLayerStart + 1200);
    assert.ok(
      skyLayerXml.includes('<x>-4.480</x>') &&
      skyLayerXml.includes('<x>4.480</x>') &&
      skyLayerXml.includes('<y>2.520</y>') &&
      skyLayerXml.includes('<y>-2.520</y>'),
      'Environment artwork must use full-frame 16:9 import bounds',
    );
    assert.ok(xml.includes(scene.environmentSpec!.layerAssetUrls!.sky!));
    assert.ok(xml.includes(character.rigAssetPack!.views!.three_quarter!.face!));
    assert.ok(xml.includes(character.rigAssetPack!.views!.three_quarter!.torso!));
    assert.ok(xml.includes(scene.environmentSpec!.props![0].assetUrl!));
    assert.ok(xml.includes(scene.environmentSpec!.props![1].assetUrl!));

    const second = await pipeline.prepareEpisodeAssets(episode);
    assert.equal(second.generatedCount, 0);
    assert.equal(second.cacheHits, 2);
    console.log('PASS: detailed character parts, 8 unique visemes, 4 views, five connected village planes, prop assets and Synfig XML integration.');
  } finally {
    if (previousHostedRasterPolicy === undefined) delete process.env.REQUIRE_HOSTED_RASTER_ARTWORK;
    else process.env.REQUIRE_HOSTED_RASTER_ARTWORK = previousHostedRasterPolicy;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('Rig V2 realistic artwork test FAILED:', error);
  process.exit(1);
});
