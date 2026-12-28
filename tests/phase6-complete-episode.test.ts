import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  mixSceneAudioTrack,
  prepareEpisodeAudioAssets,
} from '../server/engines/cartoon2d/audioEngine.ts';
import { validateAndRepairEpisodeContinuity } from '../server/engines/cartoon2d/continuityValidator.ts';
import { assembleEpisodeMp4, computeSceneTimeline } from '../server/engines/cartoon2d/episodeAssembler.ts';
import { runEpisodeQualityControl } from '../server/engines/cartoon2d/episodeQualityControl.ts';
import {
  acquireEpisodeRenderLock,
  cleanOrphanedTempFiles,
  releaseEpisodeRenderLock,
  runEpisodePipeline,
} from '../server/engines/cartoon2d/episodeRunner.ts';
import { solveCharacterMotion } from '../server/engines/cartoon2d/motionSolver.ts';
import { compileSceneToSynfigXml } from '../server/engines/cartoon2d/rigCompiler.ts';
import type { CharacterDesign, EpisodeManifest, SceneSpec } from '../server/engines/cartoon2d/types.ts';
import { applyFinalSubtitlesAndLogo } from '../server/engines/media/finalPostProcessor.ts';
import { buildSubtitleBundle, writeSubtitleSidecars } from '../server/engines/media/subtitleEngine.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { PipelineEngine } from '../server/orchestration/pipelineEngine.ts';
import { ProductionRunStore } from '../server/orchestration/productionStore.ts';
import { OrchestrationQueue } from '../server/orchestration/queue.ts';
import { ARTIFACTS_DIR } from '../server/store.ts';
import { probeMediaStreams } from '../server/worker/artifactProcessor.ts';

const execFileAsync = promisify(execFile);

function createToneWavBuffer(durationSeconds = 0.7, freqHz = 330, sampleRate = 24000): Buffer {
  const numSamples = Math.max(1, Math.floor(durationSeconds * sampleRate));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const env = 0.35 * (0.65 + 0.35 * Math.sin((2 * Math.PI * 3.5 * i) / sampleRate));
    const sample = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * env;
    buf.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
  }
  return buf;
}

function makeCharacters(rigVersion: 'synfig-rig-v1' | 'synfig-rig-v2' = 'synfig-rig-v2'): CharacterDesign[] {
  return [
    {
      id: 'char_ari',
      name: 'Ari',
      role: 'protagonist',
      description: 'Energetic explorer',
      personality: 'curious',
      voiceId: 'Puck',
      voiceStyle: 'bright',
      heightScale: 1.0,
      buildScale: 1.0,
      rigVersion,
      palette: {
        skinHex: '#F2C6A0',
        hairHex: '#1F2937',
        shirtHex: '#2563EB',
        pantsHex: '#1E293B',
        accentHex: '#F59E0B',
      },
    },
    {
      id: 'char_tara',
      name: 'Tara',
      role: 'partner',
      description: 'Thoughtful inventor',
      personality: 'clever',
      voiceId: 'Kore',
      voiceStyle: 'warm',
      heightScale: 0.96,
      buildScale: 0.95,
      rigVersion,
      palette: {
        skinHex: '#E8B892',
        hairHex: '#3F2316',
        shirtHex: '#10B981',
        pantsHex: '#334155',
        accentHex: '#EC4899',
      },
    },
  ];
}

function makeBaseManifest(
  characters: CharacterDesign[],
  scenes: SceneSpec[],
  overrides: Partial<EpisodeManifest> = {},
): EpisodeManifest {
  return {
    schemaVersion: 1,
    id: overrides.id ?? `ep_p6_${Date.now().toString(36)}`,
    title: overrides.title ?? 'Phase 6 Complete Episode',
    synopsis: overrides.synopsis ?? 'End-to-end 2D cartoon continuity & QC episode.',
    genre: 'family-adventure',
    audience: 'all-ages',
    language: overrides.language ?? 'en-US',
    fps: overrides.fps ?? 24,
    width: overrides.width ?? 320,
    height: overrides.height ?? 180,
    targetDurationSeconds: scenes.reduce((s, x) => s + x.durationSeconds, 0),
    totalPlannedDurationSeconds: scenes.reduce((s, x) => s + x.durationSeconds, 0),
    storyArc: {
      hook: 'Missing blueprint triggers a search',
      setup: 'Ari & Tara enter the workshop',
      conflict: 'A jammed latch blocks the courtyard door',
      climax: 'They coordinate to open the door and retrieve the lantern',
      resolution: 'Both celebrate in the park',
    },
    engine: 'synfig',
    secondaryEngineEvaluated: {
      name: 'OpenToonz',
      adopted: false,
      rationale: 'Synfig headless CLI primary',
    },
    rigCompilerVersion: overrides.rigCompilerVersion ?? 'synfig-rig-v2',
    createdAt: new Date().toISOString(),
    characters,
    scenes,
    ...overrides,
  };
}

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`PASS [${passed}]: ${name}`);
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-phase6-'));
  const runsBackupPath = path.resolve(process.cwd(), 'data', 'production-runs.json');
  const hadRuns = fs.existsSync(runsBackupPath);
  const prevRuns = hadRuns ? fs.readFileSync(runsBackupPath, 'utf-8') : null;
  const createdArtifacts: string[] = [];

  try {
    // ------------------------------------------------------------------
    // Test 1: Story-to-Scene Continuity Validation & Automatic Repair
    // ------------------------------------------------------------------
    await test('Continuity validator repairs missing speakers, spatial jumps, exit->reentry, orphan/duplicate props, door states & facing', () => {
      const chars = makeCharacters('synfig-rig-v2');
      const scenes: SceneSpec[] = [
        {
          id: 'scene_01',
          index: 1,
          title: 'Workshop Pick Up',
          durationSeconds: 4,
          backgroundPreset: 'cozy_room',
          backgroundDescription: 'Cozy wooden workshop',
          timeOfDay: 'morning',
          cameraMove: 'static',
          transitionOut: 'fade',
          transitionDurationSeconds: 0.3,
          actionSummary: 'Ari grabs the lantern and opens the door while Tara asks a question.',
          characters: [
            {
              characterId: 'char_ari',
              positionX: -1.8,
              facing: 'left',
              expression: 'happy',
              action: 'talk',
              interaction: { propId: 'prop_lantern_1', kind: 'pick_up', hand: 'right' },
            },
            // Duplicate char_ari placement + unknown char placement + Tara missing despite speaking!
            {
              characterId: 'char_ari',
              positionX: 0.5,
              facing: 'left',
              expression: 'neutral',
              action: 'idle',
            },
            {
              characterId: 'char_ghost',
              positionX: 0.2,
              facing: 'left',
              expression: 'neutral',
              action: 'idle',
            },
          ],
          dialogue: [
            {
              id: 's1_d1',
              speakerId: 'char_ari',
              text: 'Wait until I grab the lantern.',
              emotion: 'happy',
              startOffsetSeconds: 0.3,
              estimatedDurationSeconds: 1.5,
            },
            {
              id: 's1_d2',
              speakerId: 'char_tara',
              text: 'Let us head toward the main door.',
              emotion: 'neutral',
              startOffsetSeconds: 1.9,
              estimatedDurationSeconds: 1.5,
            },
          ],
          musicCues: [{ mood: 'calm', intensity: 0.35, startOffsetSeconds: 0, durationSeconds: 4, sfxTag: null }],
        },
        {
          id: 'scene_02',
          index: 2,
          title: 'Workshop Exit & Door Open',
          durationSeconds: 4,
          backgroundPreset: 'cozy_room',
          backgroundDescription: 'Same room near the exit',
          timeOfDay: 'morning',
          cameraMove: 'pan_right',
          transitionOut: 'fade',
          transitionDurationSeconds: 0.3,
          cameraTargetCharacterId: 'char_missing_target',
          environmentSpec: {
            kind: 'indoor',
            environmentType: 'house',
            props: [{ id: 'prop_door_main', kind: 'door', positionX: 1.9, plane: 'mid', state: 'closed' }],
          },
          actionSummary: 'Ari crosses the room and opens the main door before exiting right.',
          characters: [
            {
              characterId: 'char_ari',
              // Spatial jump from -1.8 to +1.7 in same location!
              positionX: 1.7,
              facing: 'right',
              expression: 'excited',
              action: 'exit_right',
              interaction: { propId: 'prop_door_main', kind: 'open_door', hand: 'right' },
            },
            {
              characterId: 'char_tara',
              positionX: 0.4,
              facing: 'right',
              expression: 'happy',
              action: 'talk',
              // Holding the same lantern as Ari if unguarded vs orphan prop
              interaction: { propId: 'prop_lantern_1', kind: 'hold', hand: 'right' },
            },
          ],
          dialogue: [],
          musicCues: [{ mood: 'upbeat', intensity: 0.4, startOffsetSeconds: 0, durationSeconds: 4, sfxTag: null }],
        },
        {
          id: 'scene_03',
          index: 3,
          title: 'Door Remains Open',
          durationSeconds: 4,
          backgroundPreset: 'cozy_room',
          backgroundDescription: 'Room check',
          timeOfDay: 'morning',
          cameraMove: 'static',
          transitionOut: 'cut',
          transitionDurationSeconds: 0,
          environmentSpec: {
            kind: 'indoor',
            environmentType: 'house',
            props: [{ id: 'prop_door_main', kind: 'door', positionX: 1.9, plane: 'mid' }],
          },
          actionSummary: 'Ari re-enters after exiting right; Tara holds prop.',
          characters: [
            {
              characterId: 'char_ari',
              positionX: 0.8,
              facing: 'left',
              expression: 'happy',
              action: 'idle',
            },
            {
              characterId: 'char_tara',
              positionX: 0.2,
              facing: 'left',
              expression: 'happy',
              action: 'talk',
              interaction: { propId: 'prop_book_1', kind: 'hold', hand: 'left' },
            },
          ],
          dialogue: [
            {
              id: 's3_d1',
              speakerId: 'char_tara',
              text: 'The door is already wide open!',
              emotion: 'happy',
              startOffsetSeconds: 0.5,
              estimatedDurationSeconds: 1.6,
            },
          ],
          musicCues: [{ mood: 'resolution', intensity: 0.35, startOffsetSeconds: 0, durationSeconds: 4, sfxTag: null }],
        },
      ];

      const manifest = makeBaseManifest(chars, scenes);
      const { manifest: fixed, report } = validateAndRepairEpisodeContinuity(manifest, { applyRepairs: true });

      assert.equal(report.passed, true, `Continuity failed: ${report.errors.join(', ')}`);
      assert.ok(report.repairCount >= 6, `Expected multiple repairs, got ${report.repairCount}`);

      // Scene 1: Tara auto-placed on stage, duplicate Ari & ghost removed, orphan lantern materialized, gaze aligned
      const s1Chars = fixed.scenes[0].characters;
      assert.equal(s1Chars.length, 2);
      assert.ok(s1Chars.some((c) => c.characterId === 'char_tara'));
      assert.ok(s1Chars.some((c) => c.gaze?.mode === 'character'));
      assert.ok(fixed.scenes[0].environmentSpec?.props?.some((p) => p.id === 'prop_lantern_1'));

      // Scene 2: Ari spatial jump smoothed (positionX started at -1.8 -> endPositionX 1.7), orphan camera target cleared, door opened
      const s2Ari = fixed.scenes[1].characters.find((c) => c.characterId === 'char_ari')!;
      assert.equal(s2Ari.positionX, -1.8);
      assert.equal(s2Ari.endPositionX, 1.7);
      assert.equal(fixed.scenes[1].cameraTargetCharacterId, undefined);
      assert.equal(fixed.scenes[1].environmentSpec?.props?.find((p) => p.id === 'prop_door_main')?.state, 'open');

      // Scene 3: Ari exited right in scene 2 -> walk_in_left in scene 3; door open state propagated
      const s3Ari = fixed.scenes[2].characters.find((c) => c.characterId === 'char_ari')!;
      assert.equal(s3Ari.action, 'walk_in_left');
      assert.equal(fixed.scenes[2].environmentSpec?.props?.find((p) => p.id === 'prop_door_main')?.state, 'open');
    });

    // ------------------------------------------------------------------
    // Test 2: Full Motion Rig Actions (turn, sit, walk, run, pick_up, hold, open_door) + Synfig V1/V2 XML
    // ------------------------------------------------------------------
    await test('Motion solver & rigCompiler v2 animate turn, sit, run, pick_up/hold & open_door while v1 stays intact', () => {
      const charsV2 = makeCharacters('synfig-rig-v2');
      const charsV1 = makeCharacters('synfig-rig-v1');

      const sceneV2: SceneSpec = {
        id: 'sc_actions',
        index: 1,
        title: 'Action & Prop Showcase',
        durationSeconds: 4,
        backgroundPreset: 'cozy_room',
        backgroundDescription: 'Test stage',
        timeOfDay: 'day',
        cameraMove: 'zoom_in',
        transitionOut: 'cut',
        transitionDurationSeconds: 0,
        actionSummary: 'Ari sits then turns to open the door while Tara points.',
        rigCompilerVersion: 'synfig-rig-v2',
        environmentSpec: {
          kind: 'indoor',
          environmentType: 'house',
          props: [
            { id: 'prop_chair_1', kind: 'chair', positionX: -1.4, plane: 'mid' },
            { id: 'prop_door_1', kind: 'door', positionX: 1.5, plane: 'mid', state: 'closed' },
          ],
        },
        characters: [
          {
            characterId: 'char_ari',
            positionX: -1.4,
            facing: 'left',
            expression: 'happy',
            action: 'idle',
            gaze: { mode: 'character', targetCharacterId: 'char_tara' },
            interaction: { propId: 'prop_chair_1', kind: 'sit' },
            beats: [
              {
                startOffsetSeconds: 1.6,
                durationSeconds: 2.0,
                action: 'turn',
                targetFacing: 'right',
                propInteraction: { propId: 'prop_door_1', kind: 'open_door', hand: 'right' },
              },
            ],
          },
          {
            characterId: 'char_tara',
            positionX: 0.4,
            endPositionX: 1.3,
            facing: 'right',
            expression: 'excited',
            action: 'point',
            gait: 'run',
            interaction: { propId: 'prop_door_1', kind: 'open_door', hand: 'right' },
          },
        ],
        dialogue: [],
        musicCues: [],
      };

      // Motion solver checks
      const solvedAri = solveCharacterMotion({
        placement: sceneV2.characters[0],
        design: charsV2[0],
        durationSeconds: sceneV2.durationSeconds,
        fps: 24,
        scenePlacements: sceneV2.characters,
      });
      const sitFrame = solvedAri.frames[Math.round(0.5 * 24)];
      const standRootY = -1.2 + (0.68 * 0.90) - (-0.28); // groundY + standingHipHeight - hipOffsetY = -0.308
      const turnMidFrame = solvedAri.frames[Math.round(1.82 * 24)];
      assert.ok(
        sitFrame.rootWorld.y < standRootY - 0.1,
        `Seated beat should lower rootWorld.y below ${standRootY.toFixed(3)}, got ${sitFrame.rootWorld.y}`,
      );
      assert.ok(
        Math.abs(turnMidFrame.squashScaleX) < 0.95,
        `Expected smooth turn squashScaleX modulation during beat turn, got ${turnMidFrame.squashScaleX}`,
      );
      const solvedTara = solveCharacterMotion({
        placement: sceneV2.characters[1],
        design: charsV2[1],
        durationSeconds: sceneV2.durationSeconds,
        fps: 24,
        scenePlacements: sceneV2.characters,
      });
      assert.ok(
        solvedTara.frames.some((f) => Math.abs(f.rightArmIk.upperAngleDeg) > 15),
        'Expected open_door + point motion to articulate right arm joints',
      );

      // Rig V2 XML compiles door switch + v2 layers cleanly
      const xmlV2 = compileSceneToSynfigXml(sceneV2, charsV2, {
        width: 640,
        height: 360,
        fps: 24,
        rigCompilerVersion: 'synfig-rig-v2',
      });
      assert.ok(xmlV2.includes('<canvas') && xmlV2.includes('</canvas>'));
      assert.ok(
        xmlV2.includes('DoorStateSwitch_prop_door_1') &&
          xmlV2.includes('door_closed') &&
          xmlV2.includes('door_open'),
      );

      // Rig V1 compatibility untouched
      const sceneV1: SceneSpec = {
        ...sceneV2,
        rigCompilerVersion: 'synfig-rig-v1',
        characters: sceneV2.characters.map((c) => ({ ...c, rigVersion: 'synfig-rig-v1' as const })),
      };
      const xmlV1 = compileSceneToSynfigXml(sceneV1, charsV1, {
        width: 640,
        height: 360,
        fps: 24,
        rigCompilerVersion: 'synfig-rig-v1',
      });
      assert.ok(xmlV1.includes('<canvas') && xmlV1.includes('GroundPlane') && !xmlV1.includes('CameraRig_v2'));
    });

    // ------------------------------------------------------------------
    // Test 3: >16 Scene (18-Scene) Real FFmpeg Assembly + Subtitles + Episode QC
    // ------------------------------------------------------------------
    await test('18-scene animated MP4 assembly with mixed transitions, real dialogue/BGM/SFX audio, SRT burn & full automated QC passes', async () => {
      const longRoot = path.join(tmpRoot, 'long_18');
      fs.mkdirSync(longRoot, { recursive: true });
      const chars = makeCharacters('synfig-rig-v2');

      const transitions: SceneSpec['transitionOut'][] = ['cut', 'fade', 'wipeleft', 'wiperight', 'dissolve'];
      const scenes: SceneSpec[] = [];
      const wavDir = path.join(longRoot, 'wavs');
      fs.mkdirSync(wavDir, { recursive: true });

      // Generate one animated base clip (moving scrolling pattern so NOT frozen and NOT black!)
      const animatedBaseMp4 = path.join(longRoot, 'base_moving.mp4');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=1.2',
        '-f', 'lavfi', '-i', 'sine=frequency=260:sample_rate=24000:duration=1.2',
        '-shortest',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '64k',
        animatedBaseMp4,
      ]);

      for (let i = 0; i < 18; i += 1) {
        const idx = i + 1;
        const wavPath = path.join(wavDir, `dl_${idx}.wav`);
        fs.writeFileSync(wavPath, createToneWavBuffer(0.65, 280 + idx * 15));
        scenes.push({
          id: `scene_${String(idx).padStart(2, '0')}`,
          index: idx,
          title: `Chapter ${idx}`,
          durationSeconds: 1.2,
          backgroundPreset: idx % 2 === 0 ? 'sunny_park' : 'cozy_room',
          backgroundDescription: `Scene ${idx} backdrop`,
          timeOfDay: 'day',
          cameraMove: 'pan_right',
          transitionOut: idx === 18 ? 'cut' : transitions[i % transitions.length],
          transitionDurationSeconds: idx === 18 || transitions[i % transitions.length] === 'cut' ? 0 : 0.2,
          characters: [
            { characterId: 'char_ari', positionX: -0.9, facing: 'right', expression: 'happy', action: 'talk' },
            { characterId: 'char_tara', positionX: 0.9, facing: 'left', expression: 'happy', action: 'idle' },
          ],
          dialogue: [
            {
              id: `line_${idx}`,
              speakerId: idx % 2 === 0 ? 'char_tara' : 'char_ari',
              text: `Scene ${idx} action dialogue check.`,
              emotion: 'happy',
              startOffsetSeconds: 0.15,
              estimatedDurationSeconds: 0.65,
              actualDurationSeconds: 0.65,
              audioFilePath: wavPath,
            },
          ],
          musicCues: [
            {
              mood: idx % 2 === 0 ? 'upbeat' : 'calm',
              intensity: 0.3,
              startOffsetSeconds: 0,
              durationSeconds: 1.2,
              sfxTag: idx % 3 === 0 ? 'chime' : null,
            },
          ],
          actionSummary: `Scene ${idx} action`,
        });
      }

      const rawManifest = makeBaseManifest(chars, scenes, {
        id: 'ep_18_scenes',
        width: 320,
        height: 180,
        fps: 24,
      });
      const { manifest } = validateAndRepairEpisodeContinuity(rawManifest, { applyRepairs: true });

      const audioDir = path.join(longRoot, 'audio');
      const audioPlan = await prepareEpisodeAudioAssets(manifest, {
        cacheDir: audioDir,
        requireTts: true,
        allowGeminiFallback: false,
      });
      assert.equal(audioPlan.ttsStatus, 'ready');
      assert.equal(audioPlan.scenes.length, 18);

      const mixedAudioPaths: string[] = [];
      for (let sIdx = 0; sIdx < manifest.scenes.length; sIdx += 1) {
        const sc = manifest.scenes[sIdx];
        const planSc = audioPlan.scenes[sIdx];
        const outWav = path.join(audioDir, `${sc.id}_mixed.wav`);
        await mixSceneAudioTrack({
          workDir: path.join(audioDir, 'work', sc.id),
          outputWavPath: outWav,
          sceneDurationSeconds: sc.durationSeconds,
          musicMood: planSc.musicMood,
          sfxCues: planSc.sfxCues.map((x) => ({
            filePath: x.filePath,
            startOffsetSeconds: x.startOffsetSeconds,
          })),
          dialogueClips: planSc.dialogueClips.map((d) => ({
            filePath: d.filePath,
            startOffsetSeconds: d.startOffsetSeconds,
          })),
        });
        mixedAudioPaths.push(outWav);
      }

      const finalMp4 = path.join(longRoot, 'episode_18.mp4');
      await assembleEpisodeMp4({
        segments: manifest.scenes.map((sc, sIdx) => ({
          videoPath: animatedBaseMp4,
          audioPath: mixedAudioPaths[sIdx],
          durationSeconds: sc.durationSeconds,
          transitionOut: sc.transitionOut,
          transitionDurationSeconds: sc.transitionDurationSeconds,
        })),
        outputMp4Path: finalMp4,
        width: 320,
        height: 180,
        fps: 24,
      });

      const timeline = computeSceneTimeline(
        manifest.scenes.map((s) => ({
          durationSeconds: s.durationSeconds,
          transitionOut: s.transitionOut,
          transitionDurationSeconds: s.transitionDurationSeconds,
        })),
      );
      const subtitleCues = manifest.scenes.map((sc, si) => ({
        startSeconds: timeline[si].startSeconds + 0.15,
        endSeconds: timeline[si].startSeconds + 0.8,
        speakerName: 'Ari',
        text: sc.dialogue[0].text,
      }));
      const srtBundle = buildSubtitleBundle({
        rawCues: subtitleCues.map((c) => ({
          startSeconds: c.startSeconds,
          endSeconds: c.endSeconds,
          text: `${c.speakerName}: ${c.text}`,
          timingSource: 'audio_wav_duration',
        })),
        language: 'en-US',
        width: 320,
        height: 180,
        settings: { enabled: true, style: 'full_line', textSize: 'medium' },
      });
      const srtPath = path.join(longRoot, 'episode_18.srt');
      const assPath = path.join(longRoot, 'episode_18.ass');
      writeSubtitleSidecars({ srtPath, assPath, bundle: srtBundle });

      const subBurn = await applyFinalSubtitlesAndLogo({
        inputMp4Path: finalMp4,
        outputMp4Path: finalMp4,
        width: 320,
        height: 180,
        assPath,
        subtitleSettings: { enabled: true, style: 'full_line', textSize: 'medium' },
        logoSettings: { enabled: false, position: 'bottom_left', size: 'medium', opacity: 0.85, logo: null },
      });
      assert.equal(subBurn.ok, true);

      const qc = await runEpisodeQualityControl({
        videoPath: finalMp4,
        manifest,
        srtContent: srtBundle.srtContent,
        expectedWidth: 320,
        expectedHeight: 180,
        expectedFps: 24,
        requireBlackCheck: true,
        requireFreezeCheck: true,
        requireSilenceCheck: true,
      });

      assert.equal(qc.automatedChecksPassed, true, `18-scene QC errors: ${qc.errors.join(' | ')}`);
      assert.equal(qc.synfigRenderVerified, false, 'synfigRenderVerified must remain honestly false when Synfig CLI was not executed');
      assert.equal(qc.humanVisualInspectionRequired, true);
      assert.equal(qc.blackSegments.length, 0);
      assert.equal(qc.frozenSegments.length, 0);
      assert.ok(qc.avSyncDriftSeconds !== null && qc.avSyncDriftSeconds <= 0.5);
    });

    // ------------------------------------------------------------------
    // Test 4: Automated Episode QC Negative Defect Detection
    // ------------------------------------------------------------------
    await test('Automated Episode QC catches injected black frames, frozen video, silent audio, wrong dimensions & bad SRT timing', async () => {
      const qcDir = path.join(tmpRoot, 'qc_neg');
      fs.mkdirSync(qcDir, { recursive: true });

      // A. Pure black + frozen + silent video (3 seconds)
      const blackFrozenSilentMp4 = path.join(qcDir, 'black_frozen_silent.mp4');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=24:d=3.0',
        '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=3.0',
        '-shortest',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        blackFrozenSilentMp4,
      ]);

      const badSrt = `1\n00:00:02,000 --> 00:00:01,000\nReversed cue\n\n2\n00:00:01,500 --> 00:00:08,000\nOut of bounds\n`;
      const failQc = await runEpisodeQualityControl({
        videoPath: blackFrozenSilentMp4,
        srtContent: badSrt,
        expectedWidth: 1280,
        expectedHeight: 720,
        expectedFps: 30,
        expectedDurationSeconds: 10,
        requireAudio: true,
        requireBlackCheck: true,
        requireFreezeCheck: true,
        requireSilenceCheck: true,
      });

      assert.equal(failQc.automatedChecksPassed, false);
      assert.ok(failQc.blackSegments.length >= 1, 'Expected blackdetect to flag black segment');
      assert.ok(failQc.frozenSegments.length >= 1, 'Expected freezedetect to flag frozen segment');
      assert.ok(failQc.silentSegments.length >= 1, 'Expected silencedetect to flag silent audio');
      assert.ok(failQc.subtitleIssues.length >= 2, 'Expected SRT validator to flag reversed & overrunning cues');
      assert.ok(failQc.errors.some((e) => e.includes('Resolution mismatch')));
      assert.ok(failQc.errors.some((e) => e.includes('Frame rate mismatch')));
      assert.ok(failQc.errors.some((e) => e.includes('Duration mismatch')));
    });

    // ------------------------------------------------------------------
    // Test 5: Failure Recovery, Temp Cleanup & Duplicate Render Lock
    // ------------------------------------------------------------------
    await test('Render pipeline retries failed scene with temp cleanup, resumes cached scenes, and enforces PID render lock', async () => {
      const recDir = path.join(tmpRoot, 'recovery');
      fs.mkdirSync(recDir, { recursive: true });
      const chars = makeCharacters('synfig-rig-v2');
      const scenes: SceneSpec[] = [1, 2, 3].map((i) => ({
        id: `scene_0${i}`,
        index: i,
        title: `Scene ${i}`,
        durationSeconds: 1.5,
        backgroundPreset: 'sunny_park',
        backgroundDescription: 'Park',
        timeOfDay: 'day',
        cameraMove: 'static',
        transitionOut: 'cut',
        transitionDurationSeconds: 0,
        characters: [{ characterId: 'char_ari', positionX: 0, facing: 'right', expression: 'happy', action: 'idle' }],
        dialogue: [],
        musicCues: [],
        actionSummary: `Scene ${i}`,
      }));
      const manifest = makeBaseManifest(chars, scenes, { id: 'ep_rec_1' });

      // Stale orphan .tmp file should get cleaned automatically
      fs.writeFileSync(path.join(recDir, 'stale_orphan.tmp'), 'junk');

      const dummyMp4 = path.join(tmpRoot, 'dummy_scene.mp4');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=1.5',
        '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=24000:duration=1.5',
        '-shortest',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        dummyMp4,
      ]);

      let scene2Attempts = 0;
      const renderCounts: Record<string, number> = {};

      const firstRun = await runEpisodePipeline({
        manifest,
        outDir: recDir,
        sceneCacheDir: path.join(recDir, 'scene-cache'),
        maxSceneRetries: 2,
        renderScene: async (sc, targetMp4) => {
          renderCounts[sc.id] = (renderCounts[sc.id] ?? 0) + 1;
          if (sc.id === 'scene_02') {
            scene2Attempts += 1;
            if (scene2Attempts === 1) {
              // Simulate crash writing partial bad file + leftover .tmp
              fs.mkdirSync(path.dirname(targetMp4), { recursive: true });
              fs.writeFileSync(targetMp4, 'corrupt-half-mp4');
              fs.writeFileSync(`${targetMp4}.part`, 'partial');
              throw new Error('Transient Synfig worker timeout on scene_02');
            }
          }
          fs.copyFileSync(dummyMp4, targetMp4);
        },
        runAudio: async ({ manifest: m }) => ({
          segments: m.scenes.map((sc) => ({
            videoPath: path.join(recDir, 'scenes', sc.id, 'scene.mp4'),
            audioPath: '',
            durationSeconds: sc.durationSeconds,
            transitionOut: sc.transitionOut,
            transitionDurationSeconds: sc.transitionDurationSeconds,
          })),
          audioSummary: { ok: true },
        }),
        joinScenes: async ({ outputMp4Path }) => {
          fs.copyFileSync(dummyMp4, outputMp4Path);
        },
        validateFinalVideo: async () => ({
          valid: true,
          filePath: path.join(recDir, 'episode.mp4'),
          fileExists: true,
          sizeBytes: fs.statSync(dummyMp4).size,
          checksumSha256: null,
          hasVideo: true,
          hasAudio: true,
          videoCodec: 'h264',
          audioCodec: 'aac',
          width: 320,
          height: 180,
          fps: 24,
          videoDurationSeconds: 1.5,
          audioDurationSeconds: 1.5,
          avDriftSeconds: 0,
          warnings: [],
          errors: [],
        }),
      });

      assert.equal(scene2Attempts, 2);
      assert.equal(renderCounts.scene_01, 1);
      assert.equal(renderCounts.scene_02, 2);
      assert.equal(renderCounts.scene_03, 1);
      assert.equal(fs.existsSync(path.join(recDir, 'stale_orphan.tmp')), false);
      assert.equal(fs.existsSync(path.join(recDir, '.render.lock')), false, 'Render lock must be released');
      assert.equal(firstRun.progress.status, 'completed');

      // Resume pass: unchanged manifest reuses all 3 cached scenes with ZERO renders!
      const resumeRun = await runEpisodePipeline({
        manifest,
        outDir: recDir,
        sceneCacheDir: path.join(recDir, 'scene-cache'),
        renderScene: async (sc) => {
          renderCounts[sc.id] = (renderCounts[sc.id] ?? 0) + 1;
          throw new Error(`Scene ${sc.id} should have been cached!`);
        },
        runAudio: async ({ manifest: m }) => ({
          segments: m.scenes.map((sc) => ({
            videoPath: path.join(recDir, 'scenes', sc.id, 'scene.mp4'),
            audioPath: '',
            durationSeconds: sc.durationSeconds,
            transitionOut: sc.transitionOut,
            transitionDurationSeconds: sc.transitionDurationSeconds,
          })),
          audioSummary: { ok: true },
        }),
        joinScenes: async ({ outputMp4Path }) => {
          fs.copyFileSync(dummyMp4, outputMp4Path);
        },
        validateFinalVideo: async () => ({
          valid: true,
          filePath: path.join(recDir, 'episode.mp4'),
          fileExists: true,
          sizeBytes: fs.statSync(dummyMp4).size,
          checksumSha256: null,
          hasVideo: true,
          hasAudio: true,
          videoCodec: 'h264',
          audioCodec: 'aac',
          width: 320,
          height: 180,
          fps: 24,
          videoDurationSeconds: 1.5,
          audioDurationSeconds: 1.5,
          avDriftSeconds: 0,
          warnings: [],
          errors: [],
        }),
      });
      assert.deepEqual(resumeRun.reusedScenes.sort(), ['scene_01', 'scene_02', 'scene_03']);
      assert.equal(resumeRun.renderedScenes.length, 0);

      // Active PID lock blocks duplicate concurrent worker, stale dead-PID lock recovers cleanly
      const lockDir = path.join(tmpRoot, 'lock_test');
      fs.mkdirSync(lockDir, { recursive: true });
      const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore' });
      try {
        fs.writeFileSync(
          path.join(lockDir, '.render.lock'),
          JSON.stringify({ pid: sleeper.pid, runLabel: 'other_worker', createdAt: new Date().toISOString() }),
        );
        assert.throws(() => acquireEpisodeRenderLock(lockDir, 'new_worker'), /Duplicate render prevented/);
      } finally {
        sleeper.kill();
      }
      // Dead PID lock is safely overridden
      fs.writeFileSync(
        path.join(lockDir, '.render.lock'),
        JSON.stringify({ pid: 999999, runLabel: 'dead_worker', createdAt: new Date().toISOString() }),
      );
      const lockPath = acquireEpisodeRenderLock(lockDir, 'recovery_worker');
      assert.ok(fs.existsSync(lockPath));
      releaseEpisodeRenderLock(lockPath);
      assert.equal(cleanOrphanedTempFiles(lockDir), 0);
    });

    // ------------------------------------------------------------------
    // Test 6: Complete End-to-End 2D Cartoon Production Workflow in PipelineEngine
    // ------------------------------------------------------------------
    await test('End-to-end PipelineEngine 2d_cartoon production connects continuity, WAV voice, lip-sync, SRT refresh, QC & completion', async () => {
      if (fs.existsSync(runsBackupPath)) fs.rmSync(runsBackupPath, { force: true });
      fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

      const chars = makeCharacters('synfig-rig-v2');
      const rawManifest = makeBaseManifest(
        chars,
        [
          {
            id: 'scene_01',
            index: 1,
            title: 'Park Meeting',
            durationSeconds: 3.0,
            backgroundPreset: 'sunny_park',
            backgroundDescription: 'Bright park',
            timeOfDay: 'morning',
            cameraMove: 'zoom_in',
            transitionOut: 'fade',
            transitionDurationSeconds: 0.3,
            characters: [{ characterId: 'char_ari', positionX: -1.1, facing: 'right', expression: 'happy', action: 'talk' }],
            dialogue: [
              {
                id: 'e2e_l1',
                speakerId: 'char_ari',
                text: 'Tara, did you find the brass lantern?',
                emotion: 'happy',
                startOffsetSeconds: 0.3,
                estimatedDurationSeconds: 1.2,
              },
              {
                id: 'e2e_l2',
                // Deliberately missing Tara from scene_01.characters so Continuity Validator auto-places Tara!
                speakerId: 'char_tara',
                text: 'Yes, let us open the gate now!',
                emotion: 'excited',
                startOffsetSeconds: 1.6,
                estimatedDurationSeconds: 1.0,
              },
            ],
            musicCues: [{ mood: 'upbeat', intensity: 0.35, startOffsetSeconds: 0, durationSeconds: 3.0, sfxTag: 'ding' }],
            actionSummary: 'Ari & Tara meet in the park',
          },
          {
            id: 'scene_02',
            index: 2,
            title: 'Gate Opens',
            durationSeconds: 3.0,
            backgroundPreset: 'sunny_park',
            backgroundDescription: 'Park gate',
            timeOfDay: 'morning',
            cameraMove: 'pan_right',
            transitionOut: 'cut',
            transitionDurationSeconds: 0,
            characters: [
              { characterId: 'char_ari', positionX: -0.9, facing: 'right', expression: 'happy', action: 'talk' },
              { characterId: 'char_tara', positionX: 1.0, facing: 'left', expression: 'happy', action: 'celebrate' },
            ],
            dialogue: [
              {
                id: 'e2e_l3',
                speakerId: 'char_ari',
                text: 'Here we go!',
                emotion: 'excited',
                startOffsetSeconds: 0.4,
                estimatedDurationSeconds: 0.9,
              },
            ],
            musicCues: [{ mood: 'resolution', intensity: 0.4, startOffsetSeconds: 0, durationSeconds: 3.0, sfxTag: null }],
            actionSummary: 'They cheer together',
          },
        ],
        {
          id: 'ep_e2e_p6',
          width: 640,
          height: 360,
          fps: 24,
        },
      );

      // Expected timeline duration = 3.0 + 3.0 - 0.3 = 5.7s; build a matching 5.7s animated + audio MP4
      const e2eMp4Path = path.join(ARTIFACTS_DIR, `phase6_e2e_${Date.now()}.mp4`);
      createdArtifacts.push(e2eMp4Path);
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=5.7',
        '-f', 'lavfi', '-i', 'sine=frequency=320:sample_rate=24000:duration=5.7',
        '-shortest',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k',
        e2eMp4Path,
      ]);

      const engine = new PipelineEngine({
        store: new ProductionRunStore(),
        queue: new OrchestrationQueue(),
        repo: new FileRepository(),
        backoffBaseMs: 5,
        plan2d: async () => rawManifest,
        synthesizeTts: async (line) => {
          const wav = createToneWavBuffer(0.95, 360);
          return {
            lineId: line.id,
            wavBuffer: wav,
            durationSeconds: 0.95,
            rmsEnvelope: [0.3, 0.55, 0.4, 0.25],
            modelUsed: 'gemini-3.8-flash-lite-tts',
          };
        },
        render2dEpisode: async (r) => {
          const probe = await probeMediaStreams(e2eMp4Path);
          return {
            ok: true,
            blocked: false,
            permanent: false,
            externalRunId: 'p6_e2e_1',
            externalRunUrl: null,
            localVideoPath: e2eMp4Path,
            probe,
            framesRendered: 137,
            error: null,
            progress: {
              schemaVersion: 1,
              episodeId: r.assets.manifest2d?.id ?? 'ep_e2e_p6',
              manifestHash: 'p6hash',
              status: 'completed',
              updatedAt: new Date().toISOString(),
              startedAt: new Date().toISOString(),
              endedAt: new Date().toISOString(),
              error: null,
              scenes: (r.assets.manifest2d?.scenes ?? []).map((sc) => ({
                episodeId: 'ep_e2e_p6',
                manifestHash: 'p6hash',
                sceneId: sc.id,
                sceneHash: `${sc.id}_h`,
                cacheKey: `ep:${sc.id}`,
                status: 'done',
                reused: false,
                startedAt: new Date().toISOString(),
                endedAt: new Date().toISOString(),
                error: null,
                filePath: e2eMp4Path,
                cloudinaryUrl: null,
                cloudinaryPublicId: null,
              })),
              assembly: {
                audio: { id: 'audio', label: 'Audio', status: 'done', startedAt: null, endedAt: null, error: null, filePath: null, cloudinaryUrl: null, previewUrl: null },
                join: { id: 'join', label: 'Join', status: 'done', startedAt: null, endedAt: null, error: null, filePath: null, cloudinaryUrl: null, previewUrl: null },
                final_video: { id: 'final_video', label: 'Final', status: 'done', startedAt: null, endedAt: null, error: null, filePath: e2eMp4Path, cloudinaryUrl: null, previewUrl: null },
              },
            },
          };
        },
        probeMedia: probeMediaStreams,
        uploadToCloudinary: async ({ run }) => ({
          ok: true,
          assetId: `cld_${run.id}`,
          publicId: `frameforge/${run.id}/episode`,
          secureUrl: `https://res.cloudinary.com/demo/video/upload/${run.id}.mp4`,
          checksumSha256: 'sha256e2e',
          sizeBytes: fs.statSync(e2eMp4Path).size,
          error: null,
        }),
      });

      const { run } = await engine.startProductionRun({
        ownerUserId: 'usr_p6',
        title: 'Phase 6 Full Production Test',
        prompt: 'Ari and Tara find a brass lantern and unlock the park gate.',
        mode: '2d_cartoon',
        ttsLanguage: 'en-US',
        durationSeconds: 15,
        aspectRatio: '16:9',
        resolution: '640x360',
        fps: 24,
        destinations: [],
      });

      const startMs = Date.now();
      let latest = await engine.getRun(run.id);
      while (latest && latest.status !== 'completed' && latest.status !== 'failed' && latest.status !== 'blocked') {
        if (Date.now() - startMs > 15_000) {
          throw new Error(`Timed out waiting for Phase 6 PipelineEngine run (${latest.currentStageId})`);
        }
        await new Promise((r) => setTimeout(r, 40));
        latest = await engine.getRun(run.id);
      }

      assert.equal(latest?.status, 'completed', `Pipeline failed: ${latest?.errorMessage ?? 'unknown'}`);
      assert.ok(latest?.assets.continuityReport?.passed, 'Continuity report must pass');
      assert.ok((latest?.assets.continuityReport?.repairCount ?? 0) >= 1, 'Continuity validator should have auto-repaired missing Tara placement');
      assert.equal(latest?.assets.compiledSifCount, 2);
      assert.ok((latest?.assets.lipSyncCueCount ?? 0) > 0, 'Lip-sync cues should be generated from real WAV envelopes');
      assert.equal(latest?.assets.subtitles?.timingSource, 'audio_wav_duration', 'Subtitle timings should update to actual WAV durations');
      assert.equal(latest?.assets.cartoonQualityReport?.automatedChecksPassed, true);
      assert.equal(latest?.assets.cartoonQualityReport?.synfigRenderVerified, true, 'Mocked episodeProgress reported rendered frames');
      assert.equal(latest?.finalReport?.completed, true);
      assert.equal(latest?.finalReport?.qualityCheckPassed, true);
    });

    console.log(`\nALL ${passed} PHASE 6 TESTS PASSED.`);
  } finally {
    for (const p of createdArtifacts) {
      if (fs.existsSync(p)) fs.rmSync(p, { force: true });
    }
    if (hadRuns && prevRuns !== null) {
      fs.mkdirSync(path.dirname(runsBackupPath), { recursive: true });
      fs.writeFileSync(runsBackupPath, prevRuns, 'utf-8');
    } else if (!hadRuns && fs.existsSync(runsBackupPath)) {
      fs.rmSync(runsBackupPath, { force: true });
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FAIL:', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
