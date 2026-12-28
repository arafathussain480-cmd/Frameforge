import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_GROUND_Y,
  DEFAULT_RIG_DIMENSIONS,
  VELOCITY_STOP_EPS,
  forwardKinematicsFromDown,
  solveCharacterMotion,
  solveTwoBoneIk,
} from '../server/engines/cartoon2d/motionSolver.ts';
import {
  ALL_VISEMES,
  RIG_COMPILER_VERSION_V1,
  RIG_COMPILER_VERSION_V2,
  compileSceneToSynfigXml,
  compileSceneToSynfigXmlV1,
  compileSceneToSynfigXmlV2,
  resolveRigCompilerVersion,
} from '../server/engines/cartoon2d/rigCompiler.ts';
import {
  RIG_COMPILER_ENGINE_VERSION,
  computeManifestHash,
  computeSceneContentHash,
} from '../server/engines/cartoon2d/episodeProgress.ts';
import { generateLipSyncCues } from '../server/engines/cartoon2d/lipSync.ts';
import type {
  BackgroundPreset,
  CameraMoveType,
  CharacterDesign,
  EpisodeManifest,
  SceneSpec,
} from '../server/engines/cartoon2d/types.ts';

const execFileAsync = promisify(execFile);

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

function makeCharacter(overrides: Partial<CharacterDesign> = {}): CharacterDesign {
  return {
    id: 'mira',
    name: 'Mira <Lead>',
    role: 'lead',
    description: 'Curious inventor',
    personality: 'Optimistic',
    voiceId: 'Kore',
    voiceStyle: 'Warm',
    heightScale: 1.0,
    buildScale: 1.0,
    palette: {
      skinHex: '#F1C7A3',
      hairHex: '#1F2937',
      shirtHex: '#3B82F6',
      pantsHex: '#1E293B',
      accentHex: '#F59E0B',
    },
    rigVersion: RIG_COMPILER_VERSION_V2,
    ...overrides,
  };
}

function makeScene(overrides: Partial<SceneSpec> = {}): SceneSpec {
  return {
    id: 'scene_01',
    index: 1,
    title: 'Park & Bridge',
    durationSeconds: 6,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'Sunny morning village park',
    timeOfDay: 'day',
    cameraMove: 'pan_right',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.4,
    characters: [
      {
        characterId: 'mira',
        positionX: -1.0,
        facing: 'right',
        expression: 'happy',
        action: 'walk_in_left',
        view: 'three_quarter',
      },
    ],
    dialogue: [
      {
        id: 'd1',
        speakerId: 'mira',
        text: 'Hello! Look at the bright moon over the hill.',
        emotion: 'happy',
        startOffsetSeconds: 0.5,
        estimatedDurationSeconds: 2.2,
      },
    ],
    musicCues: [
      { mood: 'upbeat', intensity: 0.4, startOffsetSeconds: 0, durationSeconds: 6, sfxTag: 'ding' },
    ],
    actionSummary: 'Mira walks in & waves',
    rigCompilerVersion: RIG_COMPILER_VERSION_V2,
    ...overrides,
  };
}

function makeManifest(scenes: SceneSpec[], chars: CharacterDesign[], overrides: Partial<EpisodeManifest> = {}): EpisodeManifest {
  return {
    schemaVersion: 1,
    id: 'ep_phase1a_test',
    title: 'Phase 1A Test',
    synopsis: 'Testing motion solver and rig v2.',
    genre: 'adventure',
    audience: 'all-ages',
    language: 'en-US',
    fps: 24,
    width: 1280,
    height: 720,
    targetDurationSeconds: 6,
    totalPlannedDurationSeconds: 6,
    characters: chars,
    scenes,
    storyArc: { hook: 'h', setup: 's', conflict: 'c', climax: 'cl', resolution: 'r' },
    engine: 'synfig',
    secondaryEngineEvaluated: { name: 'OpenToonz', adopted: false, rationale: 'Synfig XML retained.' },
    createdAt: '2026-12-28T00:00:00.000Z',
    ...overrides,
  };
}

async function assertValidXml(xml: string, tmpDir: string, label: string): Promise<void> {
  const filePath = path.join(tmpDir, `${label.replace(/[^a-zA-Z0-9_-]/g, '_')}.sif`);
  fs.writeFileSync(filePath, xml, 'utf-8');
  await execFileAsync('python3', [
    '-c',
    'import sys, xml.etree.ElementTree as ET; ET.parse(sys.argv[1])',
    filePath,
  ]);
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-phase1a-test-'));
  try {
    console.log('Running FrameForge Phase 1A motionSolver + rigCompiler v2 tests...');

    // 1. Two-bone IK accuracy and stability
    await test('solveTwoBoneIk yields accurate FK match and clamps safely without NaN', () => {
      const root = { x: 0.13, y: -0.28 };
      const target = { x: 0.22, y: -0.84 };
      const len1 = 0.34;
      const len2 = 0.34;
      const ik = solveTwoBoneIk(root, target, len1, len2, 1);
      assert.equal(ik.clamped, false);
      const fk = forwardKinematicsFromDown(root, len1, ik.upperAngleDeg, len2, ik.lowerAngleDeg);
      const err = Math.hypot(fk.end.x - target.x, fk.end.y - target.y);
      assert.ok(err < 1e-4, `Expected FK error < 1e-4, got ${err}`);

      // Over-extended unreachable target clamps cleanly.
      const farIk = solveTwoBoneIk(root, { x: 4.0, y: -4.0 }, len1, len2, 1);
      assert.equal(farIk.clamped, true);
      assert.ok(Number.isFinite(farIk.upperAngleDeg) && Number.isFinite(farIk.lowerAngleDeg));

      // Coincident root/target (0 distance) never produces NaN.
      const zeroIk = solveTwoBoneIk(root, root, len1, len2, -1);
      assert.equal(zeroIk.clamped, true);
      assert.ok(Number.isFinite(zeroIk.upperAngleDeg) && Number.isFinite(zeroIk.lowerAngleDeg));
    });

    // 2. Foot-ground contact pinning (drift <= 0.005) for walk/run, both facings & scales
    await test('Stance feet stay pinned to groundY with drift <= 0.005 (FK verified, walk & run, L/R)', () => {
      const configs = [
        { label: 'walk-right', facing: 'right' as const, action: 'walk_in_left' as const, positionX: 1.2, gait: 'walk' as const, h: 1.0, b: 1.0 },
        { label: 'walk-left', facing: 'left' as const, action: 'walk_in_right' as const, positionX: -1.1, gait: 'walk' as const, h: 1.15, b: 0.92 },
        { label: 'run-right', facing: 'right' as const, action: 'idle' as const, positionX: -2.4, endPositionX: 2.2, gait: 'run' as const, h: 0.85, b: 1.18 },
      ];
      const dims = DEFAULT_RIG_DIMENSIONS;

      for (const cfg of configs) {
        const design = makeCharacter({ heightScale: cfg.h, buildScale: cfg.b });
        const motion = solveCharacterMotion({
          placement: {
            characterId: design.id,
            positionX: cfg.positionX,
            endPositionX: cfg.endPositionX,
            facing: cfg.facing,
            expression: 'neutral',
            action: cfg.action,
            gait: cfg.gait,
          },
          design,
          durationSeconds: 5,
          fps: 24,
          groundY: DEFAULT_GROUND_Y,
        });

        let prevLeftAnchor: number | null = null;
        let prevRightAnchor: number | null = null;
        let maxWorldYErr = 0;
        let maxSlideErr = 0;
        let groundedCount = 0;

        for (const p of motion.frames) {
          const checkFoot = (
            grounded: boolean,
            footWorld: { x: number; y: number },
            hipX: number,
            ik: { upperAngleDeg: number; lowerAngleDeg: number },
            prevAnchor: number | null,
          ): number | null => {
            if (!grounded) return null;
            groundedCount += 1;
            assert.ok(Math.abs(footWorld.y - DEFAULT_GROUND_Y) <= 0.005, `${cfg.label}: target footY drifted`);
            const fk = forwardKinematicsFromDown(
              { x: hipX, y: dims.hipOffsetY },
              dims.upperLegLength,
              ik.upperAngleDeg,
              dims.lowerLegLength,
              ik.lowerAngleDeg,
            );
            const fkWorldX = p.rootWorld.x + fk.end.x * (p.dir * p.bScale);
            const fkWorldY = p.rootWorld.y + fk.end.y * p.hScale;
            const yErr = Math.abs(fkWorldY - DEFAULT_GROUND_Y);
            maxWorldYErr = Math.max(maxWorldYErr, yErr);
            assert.ok(yErr <= 0.005, `${cfg.label} frame ${p.frame}: FK footY err ${yErr.toFixed(5)} > 0.005`);
            if (prevAnchor !== null) {
              const slide = Math.abs(fkWorldX - prevAnchor);
              maxSlideErr = Math.max(maxSlideErr, slide);
              assert.ok(slide <= 0.005, `${cfg.label} frame ${p.frame}: stance foot slid ${slide.toFixed(5)} > 0.005`);
            }
            return fkWorldX;
          };

          prevLeftAnchor = checkFoot(p.isGroundedLeft, p.leftFootWorld, -dims.hipOffsetX, p.leftLegIk, prevLeftAnchor);
          prevRightAnchor = checkFoot(p.isGroundedRight, p.rightFootWorld, dims.hipOffsetX, p.rightLegIk, prevRightAnchor);
        }

        assert.ok(groundedCount > 20, `${cfg.label}: expected grounded frames`);
        assert.ok(maxWorldYErr <= 0.005 && maxSlideErr <= 0.005);
      }
    });

    // 3. Legs stop swinging when horizontal velocity is zero
    await test('Legs stop swinging completely when horizontal velocity is zero (idle & post-walk stop)', () => {
      const design = makeCharacter();
      const motion = solveCharacterMotion({
        placement: {
          characterId: design.id,
          positionX: 0.2,
          facing: 'right',
          expression: 'happy',
          action: 'walk_in_left',
        },
        design,
        durationSeconds: 6,
        fps: 24,
      });

      const stoppedFrames = motion.frames.filter((p) => Math.abs(p.velocityX) < VELOCITY_STOP_EPS && p.frame > 10);
      assert.ok(stoppedFrames.length >= 24, 'walk_in_left must stop cleanly before end of 6s scene');

      // Compare consecutive stopped frames — leg angles and foot world positions must remain completely static.
      let maxLegDeltaDeg = 0;
      for (let i = 1; i < stoppedFrames.length; i += 1) {
        const a = stoppedFrames[i - 1];
        const b = stoppedFrames[i];
        if (b.frame !== a.frame + 1) continue;
        assert.equal(b.gait, 'stand');
        assert.equal(b.isGroundedLeft, true);
        assert.equal(b.isGroundedRight, true);
        const dL = Math.abs(b.leftLegIk.upperAngleDeg - a.leftLegIk.upperAngleDeg);
        const dR = Math.abs(b.rightLegIk.upperAngleDeg - a.rightLegIk.upperAngleDeg);
        maxLegDeltaDeg = Math.max(maxLegDeltaDeg, dL, dR);
      }
      assert.ok(maxLegDeltaDeg < 0.15, `Expected stopped leg swing delta < 0.15 deg, got ${maxLegDeltaDeg.toFixed(3)}`);
    });

    // 4. Opposite arm and leg swing + left arm is animated
    await test('Walk cycle drives opposite arm/leg swing on BOTH left and right arms', () => {
      const design = makeCharacter();
      const motion = solveCharacterMotion({
        placement: {
          characterId: design.id,
          positionX: -2.4,
          endPositionX: 2.4,
          facing: 'right',
          expression: 'neutral',
          action: 'idle',
          gait: 'walk',
        },
        design,
        durationSeconds: 4,
        fps: 24,
      });

      const moving = motion.frames.filter((p) => Math.abs(p.velocityX) > 0.4);
      assert.ok(moving.length > 20);

      let leftArmRange = { min: Infinity, max: -Infinity };
      let rightArmRange = { min: Infinity, max: -Infinity };
      let corrLeftSide = 0;
      let corrRightSide = 0;
      const mean = (vals: number[]) => vals.reduce((s, v) => s + v, 0) / vals.length;
      const legL = moving.map((p) => p.leftLegIk.upperAngleDeg);
      const legR = moving.map((p) => p.rightLegIk.upperAngleDeg);
      const armL = moving.map((p) => p.leftArmIk.upperAngleDeg);
      const armR = moving.map((p) => p.rightArmIk.upperAngleDeg);
      const mLegL = mean(legL);
      const mLegR = mean(legR);
      const mArmL = mean(armL);
      const mArmR = mean(armR);

      for (let i = 0; i < moving.length; i += 1) {
        leftArmRange.min = Math.min(leftArmRange.min, armL[i]);
        leftArmRange.max = Math.max(leftArmRange.max, armL[i]);
        rightArmRange.min = Math.min(rightArmRange.min, armR[i]);
        rightArmRange.max = Math.max(rightArmRange.max, armR[i]);
        corrLeftSide += (legL[i] - mLegL) * (armL[i] - mArmL);
        corrRightSide += (legR[i] - mLegR) * (armR[i] - mArmR);
      }

      assert.ok(leftArmRange.max - leftArmRange.min > 12, 'Left arm must swing visibly (no longer static)');
      assert.ok(rightArmRange.max - rightArmRange.min > 12, 'Right arm must swing visibly');
      assert.ok(corrLeftSide < 0, `Expected opposite left arm/leg swing (negative covariance), got ${corrLeftSide}`);
      assert.ok(corrRightSide < 0, `Expected opposite right arm/leg swing (negative covariance), got ${corrRightSide}`);
    });

    // 5. Shadow stays grounded across jump and scales subtly while airborne
    await test('Character shadow stays strictly pinned to groundY during jumping & shrinks airborne', () => {
      const design = makeCharacter();
      const motion = solveCharacterMotion({
        placement: {
          characterId: design.id,
          positionX: 0,
          facing: 'right',
          expression: 'happy',
          action: 'idle',
          gait: 'jump',
        },
        design,
        durationSeconds: 3,
        fps: 24,
        groundY: DEFAULT_GROUND_Y,
      });

      const grounded = motion.frames.find((p) => p.isGroundedLeft && p.isGroundedRight);
      const airborne = motion.frames.reduce((best, cur) => (cur.rootWorld.y > best.rootWorld.y ? cur : best));
      assert.ok(grounded && airborne);
      assert.ok(airborne.rootWorld.y - grounded.rootWorld.y > 0.35, 'Jump must raise body height');
      assert.ok(airborne.shadowScaleX < grounded.shadowScaleX, 'Airborne shadow must shrink subtly');

      for (const p of motion.frames) {
        assert.equal(p.shadowWorld.y, DEFAULT_GROUND_Y, `Shadow Y lifted on frame ${p.frame}`);
        assert.equal(p.shadowWorld.x, p.rootWorld.x, 'Shadow X must track character root X');
      }
    });

    // 6. V2 transitions between stand -> walk -> run -> jump deterministically
    await test('Multi-beat transitions (stand -> walk -> run -> jump) are deterministic and finite', () => {
      const design = makeCharacter();
      const placement = {
        characterId: design.id,
        positionX: -2.0,
        facing: 'right' as const,
        expression: 'neutral' as const,
        action: 'idle' as const,
        beats: [
          { startOffsetSeconds: 0, durationSeconds: 1.0, action: 'stand' as const },
          { startOffsetSeconds: 1.0, durationSeconds: 1.5, action: 'walk' as const, targetX: -0.4 },
          { startOffsetSeconds: 2.5, durationSeconds: 1.2, action: 'run' as const, targetX: 1.8 },
          { startOffsetSeconds: 3.7, durationSeconds: 1.3, action: 'jump' as const, expression: 'surprised' as const },
        ],
      };
      const m1 = solveCharacterMotion({ placement, design, durationSeconds: 5, fps: 24 });
      const m2 = solveCharacterMotion({ placement, design, durationSeconds: 5, fps: 24 });
      assert.deepEqual(m1, m2, 'Motion solver must be strictly deterministic');
      const gaitsSeen = new Set(m1.frames.map((f) => f.gait));
      assert.ok(gaitsSeen.has('stand') && gaitsSeen.has('walk') && gaitsSeen.has('run') && gaitsSeen.has('jump'));
    });

    // 7. V2 XML validation across ALL 6 presets x 4 times of day x 6 camera moves (including shake)
    await test('compileSceneToSynfigXmlV2 emits valid XML for all presets, times of day, and camera moves', async () => {
      const presets: BackgroundPreset[] = ['studio_dusk', 'sunny_park', 'cozy_room', 'night_street', 'classroom', 'mountain_path'];
      const times: Array<SceneSpec['timeOfDay']> = ['morning', 'day', 'dusk', 'night'];
      const moves: CameraMoveType[] = ['static', 'pan_left', 'pan_right', 'zoom_in', 'zoom_out', 'shake'];
      const char = makeCharacter({
        rigAssetPack: { packId: 'hero-pack', version: '2.0', partUrls: { torso: 'assets/mira_torso.png' } },
      });

      for (const preset of presets) {
        for (const tod of times) {
          const scene = makeScene({ backgroundPreset: preset, timeOfDay: tod, cameraMove: 'pan_right' });
          scene.lipSyncCues = generateLipSyncCues(scene.dialogue, 24);
          const xml = compileSceneToSynfigXmlV2(scene, [char], { width: 1280, height: 720, fps: 24 });
          await assertValidXml(xml, tmpDir, `${preset}_${tod}`);

          // Five parallax planes must always exist.
          assert.ok(xml.includes('desc="Plane_0_Sky"'));
          assert.ok(xml.includes('desc="Plane_1_FarBg"'));
          assert.ok(xml.includes('desc="Plane_2_MidBg"'));
          assert.ok(xml.includes('desc="Plane_3_Actors"'));
          assert.ok(xml.includes('desc="Plane_4_Foreground"'));

          // Phase 2 asset import hook present when partUrls supplied.
          assert.ok(xml.includes('<layer type="import"'));
          assert.ok(xml.includes('assets/mira_torso.png'));

          // Distinct indoor vs outdoor templates.
          if (preset === 'cozy_room' || preset === 'classroom') {
            assert.ok(xml.includes('desc="IndoorFloor"'));
            assert.ok(!xml.includes('desc="CloudDrift"'), `Indoor preset ${preset} must not render drifting clouds`);
            assert.ok(!xml.includes('desc="FarRidge1"'), `Indoor preset ${preset} must not render outdoor hills`);
          } else {
            assert.ok(xml.includes('desc="GroundPlane"'));
            assert.ok(!xml.includes('desc="IndoorFloor"'));
          }
        }
      }

      for (const move of moves) {
        const scene = makeScene({ cameraMove: move, cameraTargetCharacterId: move === 'shake' ? undefined : 'mira' });
        const xml = compileSceneToSynfigXmlV2(scene, [char], { width: 1280, height: 720, fps: 24 });
        await assertValidXml(xml, tmpDir, `cam_${move}`);
        if (move === 'shake') {
          const planeIdx = xml.indexOf('desc="Plane_3_Actors"');
          assert.ok(planeIdx >= 0, 'Expected Plane_3_Actors');
          const canvasIdx = xml.indexOf('<param name="canvas">', planeIdx);
          assert.ok(canvasIdx > planeIdx, 'Expected Plane_3_Actors canvas');
          const transformOnly = xml.slice(planeIdx, canvasIdx);
          assert.ok(transformOnly.includes('<angle><animated type="angle">'), 'Shake camera must animate angle');
          assert.ok(transformOnly.includes('<offset><animated type="vector">'), 'Shake camera must animate offset');
          const angleVals = Array.from(transformOnly.matchAll(/<angle value="(-?\d+\.\d+)"\/>/g)).map((m) => Number(m[1]));
          assert.ok(angleVals.some((v) => Math.abs(v) > 0.05), 'Shake camera must produce non-zero roll angles');
        }
      }
    });

    // 8. Eight distinct viseme switch shapes + MouthPivot/Head decoupling
    await test('V2 generates 8 distinct mouth/viseme shapes and does NOT rotate Head with mouthTilt', async () => {
      const char = makeCharacter();
      const scene = makeScene({
        characters: [{ characterId: 'mira', positionX: 0, facing: 'right', expression: 'angry', action: 'talk' }],
      });
      scene.lipSyncCues = ALL_VISEMES.map((viseme, idx) => ({
        speakerId: 'mira',
        startFrame: idx * 6,
        endFrame: idx * 6 + 5,
        viseme,
        openness: idx === 0 ? 0.08 : 0.75,
      }));

      const xml = compileSceneToSynfigXml(scene, [char], { width: 1280, height: 720, fps: 24 });
      await assertValidXml(xml, tmpDir, 'visemes_8');

      assert.ok(xml.includes('<layer type="switch" active="true" version="0.1" desc="MouthVisemeSwitch">'));
      const switchBodies = new Set<string>();
      for (const v of ALL_VISEMES) {
        const marker = `desc="viseme_${v}"`;
        const start = xml.indexOf(marker);
        assert.ok(start >= 0, `Missing viseme group ${v}`);
        const end = xml.indexOf('</canvas></param></layer>', start);
        const body = xml.slice(start + marker.length, end);
        assert.ok(body.length > 20, `Empty viseme ${v}`);
        switchBodies.add(body);
      }
      assert.equal(switchBodies.size, 8, 'All 8 viseme shapes must be structurally distinct');

      // MouthPivot carries angry mouthTilt (5.0 deg); Head uses animated secondary headTiltDeg (not fixed 4.0/5.0).
      const mouthBlock = xml.slice(xml.indexOf('desc="MouthPivot"'), xml.indexOf('desc="MouthVisemeSwitch"'));
      assert.ok(mouthBlock.includes('<angle value="5.0"/>'), 'Angry mouthTilt should be applied on MouthPivot');
      const headBlock = xml.slice(xml.indexOf('desc="Char_mira_Mira &lt;Lead&gt;_Head"'), xml.indexOf('desc="Eyes"'));
      assert.ok(!headBlock.includes('<angle value="5.0"/>'), 'Head must NOT inherit mouthTilt angle');
      assert.ok(headBlock.includes('<animated type="angle">'), 'Head uses secondary motion animated angle');
      assert.ok(xml.includes('desc="Char_mira_Mira &lt;Lead&gt;_LeftArmPivot_Upper"'), 'Left arm must be articulated in v2');
      assert.ok(xml.includes('desc="Char_mira_Mira &lt;Lead&gt;_RightArmPivot_Upper"'), 'Right arm must be articulated in v2');
      assert.ok(xml.includes('desc="PupilsGaze"'), 'Gaze-driven pupil layer must exist');
      assert.ok(xml.includes('desc="Char_mira_Mira &lt;Lead&gt;_Shadow"'), 'Shadow layer must exist separately from character root');
    });

    // 9. Differential 5-plane parallax check
    await test('5 parallax planes receive strictly distinct displacement scales during pan_right', () => {
      const char = makeCharacter();
      const scene = makeScene({ cameraMove: 'pan_right' });
      const xml = compileSceneToSynfigXmlV2(scene, [char], { width: 1280, height: 720, fps: 24 });

      const firstX = (planeDesc: string): number => {
        const block = xml.slice(xml.indexOf(`desc="${planeDesc}"`), xml.indexOf(`desc="${planeDesc}"`) + 500);
        const m = block.match(/<vector><x>(-?\d+\.\d+)<\/x>/);
        assert.ok(m, `Missing offset X on ${planeDesc}`);
        return Math.abs(Number(m[1]));
      };

      const p0 = firstX('Plane_0_Sky');
      const p1 = firstX('Plane_1_FarBg');
      const p2 = firstX('Plane_2_MidBg');
      const p3 = firstX('Plane_3_Actors');
      const p4 = firstX('Plane_4_Foreground');
      assert.equal(p0, 0);
      assert.ok(p0 < p1 && p1 < p2 && p2 < p3 && p3 < p4, `Expected monotonic parallax magnitudes: ${p0} < ${p1} < ${p2} < ${p3} < ${p4}`);
    });

    // 10. V1 compatibility and fallback routing
    await test('Legacy synfig-rig-v1 manifests remain valid and route to v1 compiler verbatim', async () => {
      const v1Char = makeCharacter({ rigVersion: RIG_COMPILER_VERSION_V1 });
      const v1Scene = makeScene({ rigCompilerVersion: undefined });
      assert.equal(resolveRigCompilerVersion(v1Scene, [v1Char]), RIG_COMPILER_VERSION_V1);

      const viaRouter = compileSceneToSynfigXml(v1Scene, [v1Char], { width: 1280, height: 720, fps: 24 });
      const directV1 = compileSceneToSynfigXmlV1(v1Scene, [v1Char], { width: 1280, height: 720, fps: 24 });
      assert.equal(viaRouter, directV1);
      await assertValidXml(viaRouter, tmpDir, 'legacy_v1');
      assert.ok(viaRouter.includes('desc="CameraRig"'));
      assert.ok(viaRouter.includes('desc="MouthPivot"'));
      assert.ok(!viaRouter.includes('desc="CameraRig_v2"'));
    });

    // 11. Cache versioning invalidates old v1 scenes and asset pack updates
    await test('episodeProgress hashes include compiler version and asset pack hash', () => {
      const v1Char = makeCharacter({ rigVersion: RIG_COMPILER_VERSION_V1 });
      const v1Scene = makeScene({ rigCompilerVersion: undefined });
      const v1Manifest = makeManifest([v1Scene], [v1Char]);

      const v2Char = makeCharacter({ rigVersion: RIG_COMPILER_VERSION_V2 });
      const v2Scene = makeScene({ rigCompilerVersion: RIG_COMPILER_VERSION_V2 });
      const v2Manifest = makeManifest([v2Scene], [v2Char], { rigCompilerVersion: RIG_COMPILER_VERSION_V2 });

      assert.ok(RIG_COMPILER_ENGINE_VERSION.length > 0);
      assert.equal(computeSceneContentHash(v1Manifest, v1Scene), computeSceneContentHash(v1Manifest, v1Scene));
      assert.notEqual(
        computeSceneContentHash(v1Manifest, v1Scene),
        computeSceneContentHash(v2Manifest, v2Scene),
        'v1 and v2 scenes must never share cache hashes',
      );
      assert.notEqual(
        computeManifestHash(v1Manifest),
        computeManifestHash(v2Manifest),
        'v1 and v2 manifests must never share hashes',
      );
      assert.notEqual(
        computeSceneContentHash(v2Manifest, v2Scene, { assetPackHashOverride: 'pack-a' }),
        computeSceneContentHash(v2Manifest, v2Scene, { assetPackHashOverride: 'pack-b' }),
        'Changing assetPackHash must invalidate cached scene',
      );
      assert.notEqual(
        computeSceneContentHash(v2Manifest, v2Scene, { compilerVersionOverride: 'v2.0' }),
        computeSceneContentHash(v2Manifest, v2Scene, { compilerVersionOverride: 'v2.1' }),
        'Changing compilerVersion must invalidate cached scene',
      );
    });

    console.log(`\nALL ${passed} PHASE 1A TESTS PASSED.`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('FAIL:', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
