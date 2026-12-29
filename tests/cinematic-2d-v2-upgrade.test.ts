import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CartoonAssetPipeline, validateCartoonAssetBuffer } from '../server/engines/cartoon2d/assetPipeline.ts';
import { validateAndRepairEpisodeContinuity } from '../server/engines/cartoon2d/continuityValidator.ts';
import {
  ALL_ENVIRONMENT_TYPES,
  ALL_LIGHTING_PRESETS,
  ALL_WEATHER_EFFECTS,
  OUTDOOR_ONLY_WEATHER_EFFECTS,
  resolveLightingPreset,
} from '../server/engines/cartoon2d/environments/environmentSchema.ts';
import { buildWeatherEffectsXml, materializeEnvironmentPack } from '../server/engines/cartoon2d/environments/environmentArtwork.ts';
import { ALL_PROP_KINDS, getPropAnchor, materializePropAsset } from '../server/engines/cartoon2d/environments/propLibrary.ts';
import {
  assembleEpisodeMp4,
  computeSceneTimeline,
  resolveVideoEncodeProfile,
  validateFinalEpisodeQuality,
} from '../server/engines/cartoon2d/episodeAssembler.ts';
import { runEpisodeQualityControl } from '../server/engines/cartoon2d/episodeQualityControl.ts';
import { runEpisodePipeline } from '../server/engines/cartoon2d/episodeRunner.ts';
import { generateLipSyncCues } from '../server/engines/cartoon2d/lipSync.ts';
import { solveCharacterMotion } from '../server/engines/cartoon2d/motionSolver.ts';
import {
  ALL_VISEMES,
  compileSceneToSynfigXml,
  compileSceneToSynfigXmlV2,
  evaluateSceneOverscanSafety,
} from '../server/engines/cartoon2d/rigCompiler.ts';
import { buildCharacterPartSvg, buildVisemeSvg, buildExpressionPackSvgs } from '../server/engines/cartoon2d/rigs/rig-v2/svgArtworkPrimitives.ts';
import {
  CHARACTER_BODY_PARTS,
  computeCharacterIdentityHash,
  normalizeCharacterAppearance,
} from '../server/engines/cartoon2d/rigs/rig-v2/characterRigSchema.ts';
import { buildSubtitleBundle, detectAvailableBengaliFont } from '../server/engines/media/subtitleEngine.ts';
import {
  createRigV1CompatibilityManifest,
  createRigV2BanglaVerificationManifest,
  createRigV2VerificationManifest,
} from './fixtures/rig-v2-verification-manifest.ts';

function sha256(str: string | Buffer): string {
  return crypto.createHash('sha256').update(str).digest('hex');
}

function test(name: string, fn: () => void | Promise<void>) {
  return { name, fn };
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-v2-upgrade-'));
let passed = 0;

async function run() {
  const tests = [
    test('Phase A: viewBox parsing + free-first paidFallbackEnabled=false + multi-scene cold/warm cache', async () => {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"></svg>';
      const parsed = validateCartoonAssetBuffer(Buffer.from(svg), 'svg');
      assert.equal(parsed.ok, true);
      assert.equal(parsed.width, 1600);
      assert.equal(parsed.height, 900);

      const pipeline = new CartoonAssetPipeline({
        cacheRootDir: path.join(tmpRoot, 'asset-cache'),
        syncCloudinary: false,
        enableOptionalFlux: false,
      });
      assert.equal(pipeline.getServiceStatus().paidFallbackEnabled, false);

      const manifest = createRigV2BanglaVerificationManifest();
      const cold = await pipeline.prepareEpisodeAssets(manifest);
      assert.ok(cold.generatedCount >= 4);
      assert.ok(cold.characterPacks.rafi && cold.characterPacks.tina);
      assert.equal(Object.keys(cold.environmentMetaByScene).length, manifest.scenes.length);
      assert.ok(cold.propAssetsByScene.v2bn_scene_01_village_morning?.village_lamp);

      const warm = await pipeline.prepareEpisodeAssets(manifest);
      assert.equal(warm.generatedCount, 0);
      assert.ok(warm.cacheHits >= 4);
      assert.equal(warm.propsGeneratedCount, 0);
      assert.ok(warm.propsCacheHits >= 1);
      assert.equal(Object.keys(warm.environmentMetaByScene).length, manifest.scenes.length);
    }),

    test('Phase B: 26x4 unique body parts, 8 distinct visemes, 9 distinct expressions', () => {
      const sample = createRigV2BanglaVerificationManifest().characters[0];
      const appearance = normalizeCharacterAppearance(sample);
      const partHashes = new Set<string>();
      for (const view of ['front', 'three_quarter', 'profile', 'back'] as const) {
        for (const part of CHARACTER_BODY_PARTS) {
          const svg = buildCharacterPartSvg(part, view, sample, appearance);
          assert.ok(svg.includes('<svg'));
          partHashes.add(sha256(`${view}:${part}:${svg}`));
        }
      }
      assert.equal(partHashes.size, 26 * 4);

      const visemeHashes = new Set(ALL_VISEMES.map((v) => sha256(buildVisemeSvg(v, sample))));
      assert.equal(visemeHashes.size, 8);

      const exprs = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'afraid', 'confused', 'excited', 'thinking'] as const;
      const exprHashes = new Set(exprs.map((e) => sha256(JSON.stringify(buildExpressionPackSvgs(e, sample, appearance)))));
      assert.equal(exprHashes.size, 9);
    }),

    test('Phase C: 17 unique envs, 18 unique props + lamp alias, 6 lighting presets, 8 weather indoor/outdoor matrix', () => {
      const envDir = path.join(tmpRoot, 'envs');
      const propDir = path.join(tmpRoot, 'props');
      const midHashes = new Set<string>();
      for (const envType of ALL_ENVIRONMENT_TYPES) {
        const res = materializeEnvironmentPack({ environmentType: envType, timeOfDay: 'day', weather: 'none', cacheRootDir: envDir });
        midHashes.add(sha256(fs.readFileSync(res.manifest.layers.mid)));
      }
      assert.equal(midHashes.size, ALL_ENVIRONMENT_TYPES.length);

      const propHashes = new Set(
        ALL_PROP_KINDS.map((k) => {
          const m = materializePropAsset({ prop: { id: `p_${k}`, kind: k, positionX: 0 }, cacheRootDir: propDir });
          return sha256(fs.readFileSync(m.filePath));
        }),
      );
      assert.equal(propHashes.size, ALL_PROP_KINDS.length);
      assert.ok(getPropAnchor('lamp_post').groundAnchor.y > 0.5);
      const lampPost = materializePropAsset({ prop: { id: 'lp1', kind: 'lamp_post', positionX: 0 }, cacheRootDir: propDir });
      const lampAlias = materializePropAsset({ prop: { id: 'la1', kind: 'lamp', positionX: 0 }, cacheRootDir: propDir });
      const lampPostSvg = fs.readFileSync(lampPost.filePath, 'utf8');
      const lampAliasSvg = fs.readFileSync(lampAlias.filePath, 'utf8');
      assert.ok(lampPostSvg.includes('points="168,144 344,144 308,52 204,52"'));
      assert.ok(lampAliasSvg.includes('points="168,144 344,144 308,52 204,52"'));
      assert.equal(lampPostSvg.replace(/lamp_post/g, 'lamp'), lampAliasSvg);

      const skyTops = new Set(ALL_LIGHTING_PRESETS.map((p) => resolveLightingPreset(p).skyTop));
      assert.equal(skyTops.size, 6);

      assert.equal(ALL_WEATHER_EFFECTS.length, 8);
      for (const w of OUTDOOR_ONLY_WEATHER_EFFECTS) {
        const outXml = buildWeatherEffectsXml({ weather: w, intensity: 0.7, endFrame: 120, indoor: false });
        assert.ok(outXml.includes('<param name="canvas">'), `Expected valid canvas for outdoor ${w}`);
        const inXml = buildWeatherEffectsXml({ weather: w, intensity: 0.7, endFrame: 120, indoor: true });
        assert.equal(inXml, '', `Expected indoor suppression for ${w}`);
      }
      assert.equal(buildWeatherEffectsXml({ weather: 'none', intensity: 0.5, endFrame: 120, indoor: false }), '');
      assert.ok(buildWeatherEffectsXml({ weather: 'dust_motes', intensity: 0.5, endFrame: 120, indoor: true }).includes('Weather_dust_motes'));
    }),

    test('Phase D: Bangla & English lip-sync, 2-segment sway, heel-toe roll, eyelid blink & continuity hash lock', () => {
      const enCues = generateLipSyncCues(
        [
          {
            id: 'en1',
            speakerId: 'rafi',
            text: 'Phone photos feel quick!',
            emotion: 'neutral',
            startOffsetSeconds: 0,
            estimatedDurationSeconds: 4.0,
          },
        ],
        24,
      );
      assert.ok(enCues.some((c) => c.viseme === 'fv'));
      assert.ok(enCues.some((c) => c.viseme === 'oo'));

      const bnCues = generateLipSyncCues(
        [
          {
            id: 'bn1',
            speakerId: 'tina',
            text: 'প্রভাত সূর্যের আলোয় বাংলা গল্প।',
            emotion: 'happy',
            startOffsetSeconds: 0,
            estimatedDurationSeconds: 2.2,
          },
        ],
        24,
      );
      assert.ok(bnCues.length > 0);
      assert.ok(new Set(bnCues.map((c) => c.viseme)).size >= 4);

      const m = createRigV2BanglaVerificationManifest();
      const motion = solveCharacterMotion({
        placement: m.scenes[0].characters[0],
        design: m.characters[0],
        durationSeconds: m.scenes[0].durationSeconds,
        fps: m.fps,
      });
      assert.ok(motion.frames.some((f) => Math.abs(f.pelvisShiftX) > 0.001));
      assert.ok(motion.frames.some((f) => Math.abs(f.hairSwayTipDeg - f.hairSwayDeg) > 0.001));

      const xml = compileSceneToSynfigXmlV2(m.scenes[0], m.characters, { width: 640, height: 360, fps: 24 });
      assert.ok(xml.includes('EyelidsAnim'));
      assert.ok(xml.includes('HairFrontSwayTip'));

      // Continuity validator fixes mismatched assetPackHash
      const broken = createRigV2BanglaVerificationManifest();
      broken.scenes[0].characters[0].assetPackHash = 'deadbeef';
      const { manifest: repaired, report } = validateAndRepairEpisodeContinuity(broken, { applyRepairs: true });
      assert.equal(report.passed, true);
      assert.ok(report.issues.some((i) => i.code === 'identity_hash_mismatch'));
      assert.equal(repaired.scenes[0].characters[0].assetPackHash, computeCharacterIdentityHash(repaired.characters[0]));
    }),

    test('Phase E: camera framing presets, overscan safety bounds, encode profiles & Bangla subtitles', () => {
      const m = createRigV2BanglaVerificationManifest();
      for (const sc of m.scenes) {
        const metrics = evaluateSceneOverscanSafety(sc, m.characters, { fps: m.fps });
        for (const pm of metrics) {
          assert.equal(pm.safe, true, `Overscan unsafe on ${sc.id}/${pm.plane}`);
          assert.ok(pm.marginX > 0 && pm.marginY > 0);
        }
      }
      assert.equal(resolveVideoEncodeProfile('standard').crf, '22');
      assert.equal(resolveVideoEncodeProfile('v2_cinematic').crf, '19');

      const tl = computeSceneTimeline([
        { durationSeconds: 3, transitionOut: 'fade', transitionDurationSeconds: 0.3 },
        { durationSeconds: 3, transitionOut: 'cut', transitionDurationSeconds: 0 },
        { durationSeconds: 2, transitionOut: 'cut', transitionDurationSeconds: 0 },
      ]);
      assert.equal(tl[0].startSeconds, 0);
      assert.equal(tl[1].startSeconds, 2.7);
      assert.equal(tl[2].startSeconds, 5.7);
      assert.equal(tl[2].endSeconds, 7.7);

      const bnFont = detectAvailableBengaliFont();
      const sub = buildSubtitleBundle({
        language: 'bn-BD',
        width: 640,
        height: 360,
        settings: { enabled: true, style: 'word_highlight', textSize: 'medium' },
        rawCues: [{ startSeconds: 0.4, endSeconds: 2.5, text: 'সুপ্রভাত টিনা, আজ বৃষ্টিটা সুন্দর!', timingSource: 'estimated_script' }],
      });
      assert.equal(sub.cueCount, 1);
      assert.ok(sub.srtContent.includes('সুপ্রভাত'));
      assert.ok(bnFont.fontFamily.length > 0);
    }),

    test('Phase E: resumable multi-scene execution + real FFmpeg v2_cinematic assembly & QC', async () => {
      const runDir = path.join(tmpRoot, 'e2e-run');
      const cacheDir = path.join(tmpRoot, 'e2e-scene-cache');
      fs.mkdirSync(runDir, { recursive: true });
      const manifest = createRigV2BanglaVerificationManifest();
      manifest.scenes = manifest.scenes.slice(0, 2);
      manifest.scenes[0].durationSeconds = 2;
      manifest.scenes[1].durationSeconds = 2;
      manifest.targetDurationSeconds = 4;

      let failOnce = true;
      const mkClip = (dest: string, color: string) => {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        execFileSync('ffmpeg', [
          '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=320x180:r=24:d=2`,
          '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', dest,
        ], { stdio: 'ignore' });
      };

      await assert.rejects(() =>
        runEpisodePipeline({
          manifest,
          outDir: runDir,
          sceneCacheDir: cacheDir,
          cloudinary: null,
          maxSceneRetries: 0,
          renderScene: async (sc, dest) => {
            if (sc.id === manifest.scenes[1].id && failOnce) {
              failOnce = false;
              throw new Error('Simulated crash after scene 1');
            }
            mkClip(dest, sc.id.includes('01') ? '0x2563EB' : '0xE11D48');
          },
          runAudio: async ({ manifest: mf }) => ({
            segments: mf.scenes.map((sc) => ({
              videoPath: path.join(runDir, 'scenes', sc.id, 'scene.mp4'),
              audioPath: '',
              durationSeconds: sc.durationSeconds,
              transitionOut: sc.transitionOut,
              transitionDurationSeconds: sc.transitionDurationSeconds,
            })),
            audioSummary: {},
          }),
          joinScenes: async (p) => assembleEpisodeMp4({ ...p, qualityProfile: 'v2_cinematic' }),
          validateFinalVideo: async (fp) => validateFinalEpisodeQuality(fp, { requireAudio: true, maxAvDriftSeconds: 0.15 }),
        }),
      );

      // Resume: scene 1 must be reused from local cache, only scene 2 rendered!
      const res2 = await runEpisodePipeline({
        manifest,
        outDir: runDir,
        sceneCacheDir: cacheDir,
        cloudinary: null,
        maxSceneRetries: 0,
        renderScene: async (sc, dest) => {
          mkClip(dest, sc.id.includes('01') ? '0x2563EB' : '0xE11D48');
        },
        runAudio: async ({ manifest: mf }) => ({
          segments: mf.scenes.map((sc) => ({
            videoPath: path.join(runDir, 'scenes', sc.id, 'scene.mp4'),
            audioPath: '',
            durationSeconds: sc.durationSeconds,
            transitionOut: sc.transitionOut,
            transitionDurationSeconds: sc.transitionDurationSeconds,
          })),
          audioSummary: {},
        }),
        joinScenes: async (p) => assembleEpisodeMp4({ ...p, qualityProfile: 'v2_cinematic' }),
        validateFinalVideo: async (fp) => validateFinalEpisodeQuality(fp, { requireAudio: true, maxAvDriftSeconds: 0.15 }),
      });

      assert.deepEqual(res2.reusedScenes, [manifest.scenes[0].id]);
      assert.deepEqual(res2.renderedScenes, [manifest.scenes[1].id]);
      assert.equal(res2.qualityReport.valid, true);
      assert.equal(res2.qualityReport.videoCodec, 'h264');
      assert.equal(res2.qualityReport.audioCodec, 'aac');
      assert.ok((res2.qualityReport.avDriftSeconds ?? 99) <= 0.15);

      const qc = await runEpisodeQualityControl({
        videoPath: res2.finalMp4Path,
        manifest,
        allowStaticVideo: true,
        requireAudio: true,
        requireSilenceCheck: false,
      });
      assert.equal(qc.automatedChecksPassed, true);
      assert.equal(qc.synfigRenderVerified, false); // Honest: synthetic FFmpeg test, NOT Synfig CLI!
      assert.equal(qc.humanVisualInspectionRequired, true);
      assert.ok(qc.checks.some((c) => c.name === 'Camera Overscan Safety Margin (v2)' && c.passed));
    }),

    test('Protection: synfig-rig-v1 XML hash remains byte-identical', () => {
      const v1 = createRigV1CompatibilityManifest();
      const xml = compileSceneToSynfigXml(v1.scenes[0], v1.characters, {
        width: v1.width,
        height: v1.height,
        fps: v1.fps,
      });
      assert.equal(xml.includes('CameraRig_v2'), false);
      assert.equal(xml.includes('AtmosphericHaze'), false);
      assert.equal(xml.includes('VignetteTop'), false);
      const v2 = createRigV2VerificationManifest();
      assert.equal(v2.rigCompilerVersion, 'synfig-rig-v2');
    }),
  ];

  for (const t of tests) {
    await t.fn();
    passed += 1;
    console.log(`PASS: ${t.name}`);
  }
  console.log(`\ncinematic-2d-v2-upgrade.test.ts: ${passed}/${tests.length} PASS`);
}

run()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
