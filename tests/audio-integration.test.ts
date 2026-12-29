import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeTtsCacheKey,
  generateProceduralSfx,
  getOrCreateCachedSfx,
  inspectWavFile,
  mixSceneAudioTrack,
  prepareEpisodeAudioAssets,
  synthesizeDialogueLineWithCache,
  type SynthesizedLineResult,
} from '../server/engines/cartoon2d/audioEngine.ts';
import { extractWavRmsEnvelope } from '../server/engines/cartoon2d/lipSync.ts';
import { buildSceneAudioCues } from '../server/engines/cartoon2d/sceneAudioDirector.ts';
import type { CharacterDesign, DialogueLine, EpisodeManifest, MusicCue } from '../server/engines/cartoon2d/types.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

function makeTestWav(durationSeconds: number, amplitude = 0.6, freqHz = 360, sampleRate = 24000): Buffer {
  const totalSamples = Math.max(1, Math.round(durationSeconds * sampleRate));
  const dataBytes = totalSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < totalSamples; i += 1) {
    const raw = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude;
    const clamped = Math.max(-1, Math.min(1, raw));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buf;
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-audio-test-'));
  const savedKey = process.env.GEMINI_API_KEY;

  try {
    await test('All 7 procedural SFX tags generate valid non-silent WAVs and cache cleanly', async () => {
      const tags: Array<NonNullable<MusicCue['sfxTag']>> = [
        'whoosh',
        'pop',
        'ding',
        'footsteps',
        'applause',
        'chime',
        'thunder',
      ];
      const cacheDir = path.join(tmpRoot, 'sfx-cache');
      for (const tag of tags) {
        const directPath = path.join(tmpRoot, `direct_${tag}.wav`);
        await generateProceduralSfx(directPath, tag);
        const metrics = inspectWavFile(directPath);
        assert.ok(metrics.durationSeconds >= 0.15, `${tag} duration too short`);
        assert.ok(metrics.rmsAmplitude > 0.01, `${tag} appears silent`);
        assert.equal(metrics.clippedSamples, 0, `${tag} clipped`);

        const cachedPath = await getOrCreateCachedSfx(cacheDir, tag);
        const firstMtime = fs.statSync(cachedPath).mtimeMs;
        const cachedAgain = await getOrCreateCachedSfx(cacheDir, tag);
        assert.equal(cachedAgain, cachedPath);
        assert.equal(fs.statSync(cachedAgain).mtimeMs, firstMtime);
      }
    });

    await test('TTS cache key is deterministic and prevents duplicate synthesis calls', async () => {
      const keyA = computeTtsCacheKey({
        text: 'Hello FrameForge!',
        voiceId: 'Kore',
        style: 'Bright; emotion: happy',
        modelUsed: 'gemini-3.8-flash-lite-tts',
      });
      const keyB = computeTtsCacheKey({
        text: '  Hello FrameForge!  ',
        voiceId: 'Kore',
        style: 'Bright; emotion: happy',
        modelUsed: 'gemini-3.8-flash-lite-tts',
      });
      const keyDiffVoice = computeTtsCacheKey({
        text: 'Hello FrameForge!',
        voiceId: 'Puck',
        style: 'Bright; emotion: happy',
        modelUsed: 'gemini-3.8-flash-lite-tts',
      });
      assert.equal(keyA, keyB);
      assert.notEqual(keyA, keyDiffVoice);

      const mira: CharacterDesign = {
        id: 'mira',
        name: 'Mira',
        role: 'lead',
        description: 'Inventor',
        personality: 'Bright',
        voiceId: 'Kore',
        voiceStyle: 'Bright lead',
        heightScale: 1,
        buildScale: 1,
        palette: { skinHex: '#F1C7A3', hairHex: '#1F2937', shirtHex: '#3B82F6', pantsHex: '#1E293B', accentHex: '#F59E0B' },
        rigVersion: 'synfig-rig-v1',
      };
      const line: DialogueLine = {
        id: 'dl_cache_1',
        speakerId: 'mira',
        text: 'Testing deterministic cache reuse.',
        emotion: 'happy',
        startOffsetSeconds: 1.0,
        estimatedDurationSeconds: 2.0,
      };
      let synthCalls = 0;
      const mockSynth = async (l: DialogueLine, c?: CharacterDesign): Promise<SynthesizedLineResult> => {
        synthCalls += 1;
        assert.equal(c?.voiceId, 'Kore');
        const wavBuffer = makeTestWav(2.0, 0.55);
        return {
          lineId: l.id,
          wavBuffer,
          durationSeconds: 2.0,
          rmsEnvelope: extractWavRmsEnvelope(wavBuffer, 24),
          modelUsed: 'gemini-3.8-flash-lite-tts',
        };
      };

      const cacheDir = path.join(tmpRoot, 'tts-cache');
      const first = await synthesizeDialogueLineWithCache(line, mira, cacheDir, { synthesizer: mockSynth });
      assert.equal(first.cacheHit, false);
      assert.equal(first.voiceId, 'Kore');
      assert.equal(synthCalls, 1);

      const second = await synthesizeDialogueLineWithCache(line, mira, cacheDir, { synthesizer: mockSynth });
      assert.equal(second.cacheHit, true);
      assert.equal(second.cacheKey, first.cacheKey);
      assert.equal(second.wavPath, first.wavPath);
      assert.equal(synthCalls, 1);
    });

    await test('prepareEpisodeAudioAssets reports honest Mithi-only blocker by default and accepts pre-rendered Mithi WAVs', async () => {
      delete process.env.GEMINI_API_KEY;
      const manifest = JSON.parse(
        fs.readFileSync(path.resolve(process.cwd(), 'manifests/benchmark-10min-2d.json'), 'utf-8'),
      ) as EpisodeManifest;

      // Default: Gemini TTS fallback is disabled; blocker points to Mithi pre-rendered WAVs.
      const plan = await prepareEpisodeAudioAssets(manifest, {
        cacheDir: path.join(tmpRoot, 'blocked-cache'),
        requireTts: false,
      });

      assert.equal(plan.ttsStatus, 'blocked_missing_credentials');
      assert.equal(plan.ttsModel, 'pre-rendered-mithi');
      assert.equal(
        plan.blockerReason,
        'No pre-rendered Mithi WAV files provided. Generate voices via Mithi on the app server first (Gemini TTS fallback is disabled by default).',
      );
      assert.equal(plan.dialogueLineCount, 80);
      assert.equal(plan.synthesizedCount, 0);
      assert.equal(plan.preservedLipSyncCueCount, 2112);
      assert.equal(plan.sfxCueCount, 15);

      // Even if GEMINI_API_KEY is present, Gemini TTS MUST stay disabled by default without allowGeminiFallback: true.
      process.env.GEMINI_API_KEY = 'fake-test-key-not-used';
      const defaultDisabledWithKey = await prepareEpisodeAudioAssets(manifest, {
        cacheDir: path.join(tmpRoot, 'blocked-with-key-cache'),
        requireTts: false,
      });
      assert.equal(defaultDisabledWithKey.ttsStatus, 'blocked_missing_credentials');
      assert.equal(defaultDisabledWithKey.ttsModel, 'pre-rendered-mithi');
      assert.ok(
        defaultDisabledWithKey.blockerReason?.includes('Gemini TTS fallback is disabled by default'),
        'Gemini TTS fallback must stay disabled unless explicitly opted in',
      );
      delete process.env.GEMINI_API_KEY;

      // Explicit opt-in with missing key reports the GEMINI_API_KEY blocker honestly.
      const optInBlocked = await prepareEpisodeAudioAssets(manifest, {
        cacheDir: path.join(tmpRoot, 'opt-in-blocked-cache'),
        requireTts: false,
        allowGeminiFallback: true,
      });
      assert.equal(optInBlocked.ttsStatus, 'blocked_missing_credentials');
      assert.equal(
        optInBlocked.blockerReason,
        'No pre-rendered Mithi WAV files provided and GEMINI_API_KEY is not configured.',
      );

      // Valid pre-rendered Mithi WAVs are accepted with ttsModel='pre-rendered-mithi' and ttsStatus='ready'.
      const mithiWavPath = path.join(tmpRoot, 'mithi_prerendered_line.wav');
      fs.writeFileSync(mithiWavPath, makeTestWav(1.5, 0.45, 300));
      const miniManifest: EpisodeManifest = {
        ...manifest,
        id: 'ep_mithi_prerendered_test',
        scenes: [
          {
            ...manifest.scenes[0],
            dialogue: [
              {
                ...manifest.scenes[0].dialogue[0],
                id: 'dl_mithi_1',
                audioFilePath: mithiWavPath,
                estimatedDurationSeconds: 1.5,
              },
            ],
            musicCues: [],
          },
        ],
      };
      const mithiPlan = await prepareEpisodeAudioAssets(miniManifest, {
        cacheDir: path.join(tmpRoot, 'mithi-prerendered-cache'),
        requireTts: false,
      });
      assert.equal(mithiPlan.ttsStatus, 'ready');
      assert.equal(mithiPlan.ttsModel, 'pre-rendered-mithi');
      assert.equal(mithiPlan.blockerReason, null);
      assert.equal(mithiPlan.dialogueLineCount, 1);
      assert.equal(mithiPlan.cacheHitCount, 1);
      assert.equal(mithiPlan.synthesizedCount, 0);
      assert.equal(mithiPlan.failedLineCount, 0);
      assert.equal(mithiPlan.scenes[0].dialogueClips[0].filePath, mithiWavPath);
    });

    await test('mixSceneAudioTrack mixes dialogue + SFX + music with zero clipping and exact duration lock', async () => {
      const dlgPath = path.join(tmpRoot, 'hot_dialogue.wav');
      // Deliberately hot dialogue (amplitude 0.98) stacked with SFX + music to verify limiter prevents clipping.
      fs.writeFileSync(dlgPath, makeTestWav(1.8, 0.98, 420));
      const sfxPath = await getOrCreateCachedSfx(path.join(tmpRoot, 'mix-sfx-cache'), 'chime');

      const outMix = path.join(tmpRoot, 'scene_mix.wav');
      const metrics = await mixSceneAudioTrack({
        workDir: path.join(tmpRoot, 'mix-work'),
        outputWavPath: outMix,
        sceneDurationSeconds: 5.0,
        musicMood: 'upbeat',
        sfxCues: [{ tag: 'chime', filePath: sfxPath, startOffsetSeconds: 0.2, volume: 0.45 }],
        dialogueClips: [
          { filePath: dlgPath, startOffsetSeconds: 1.0, volume: 1.4 },
          { filePath: dlgPath, startOffsetSeconds: 1.0, volume: 1.2 },
        ],
      });

      assert.equal(metrics.sampleRate, 48000);
      assert.equal(metrics.channels, 2);
      assert.ok(Math.abs(metrics.durationSeconds - 5.0) <= 0.02, `duration drift too high: ${metrics.durationSeconds}s`);
      assert.equal(metrics.clippedSamples, 0, `expected zero clipped samples, got ${metrics.clippedSamples}`);
      assert.ok(metrics.peakAmplitude <= 0.99, `peak exceeded safe ceiling: ${metrics.peakAmplitude}`);
      assert.ok(metrics.rmsAmplitude > 0.05, 'mixed track appears too quiet');
    });


    await test('story-directed scene cues flow through cached SFX preparation into the real FFmpeg scene mix', async () => {
      const cues = buildSceneAudioCues({
        durationSeconds: 6,
        mood: 'dramatic',
        backgroundDescription: 'A rainy Bangladeshi village beside a river at night',
        actionSummary: 'A character runs along the wet path and jumps into the river',
        environmentType: 'village',
        weather: 'rain',
        timeOfDay: 'night',
        actions: ['run', 'jump into river'],
      });
      assert.ok(cues.some((cue) => cue.sfxTag === 'rain'));
      assert.ok(cues.some((cue) => cue.sfxTag === 'water' || cue.sfxTag === 'splash'));
      assert.ok(cues.some((cue) => cue.sfxTag === 'whoosh' || cue.sfxTag === 'footsteps'));

      const manifest = {
        id: 'story-audio-integration',
        title: 'Rainy village test',
        synopsis: 'A story-aware sound mix test',
        language: 'bn-BD',
        totalPlannedDurationSeconds: 6,
        fps: 24,
        width: 640,
        height: 360,
        characters: [],
        scenes: [{
          id: 'rainy-village',
          title: 'River crossing',
          durationSeconds: 6,
          backgroundPreset: 'sunny_park',
          backgroundDescription: 'Rainy village riverbank',
          timeOfDay: 'night',
          musicCues: cues,
          dialogue: [],
          characters: [],
          transitionOut: 'cut',
          transitionDurationSeconds: 0,
        }],
      } as unknown as EpisodeManifest;
      const plan = await prepareEpisodeAudioAssets(manifest, {
        cacheDir: path.join(tmpRoot, 'story-sfx-cache'),
      });
      assert.ok(plan.scenes[0].sfxCues.length >= 3);
      const output = path.join(tmpRoot, 'story-directed-mix.wav');
      const metrics = await mixSceneAudioTrack({
        workDir: path.join(tmpRoot, 'story-directed-work'),
        outputWavPath: output,
        sceneDurationSeconds: 6,
        musicMood: plan.scenes[0].musicMood,
        sfxCues: plan.scenes[0].sfxCues,
        dialogueClips: [],
        environmentAmbience: {
          envSpec: { kind: 'outdoor', environmentType: 'village', weather: 'rain', weatherIntensity: 0.8 },
          timeOfDay: 'night',
        },
      });
      assert.equal(metrics.sampleRate, 48000);
      assert.equal(metrics.clippedSamples, 0);
      assert.ok(Math.abs(metrics.durationSeconds - 6) <= 0.02);
      assert.ok(metrics.rmsAmplitude > 0.005);
    });

    await test('10-minute benchmark manifest preserves voices, 2,112 lipSyncCues, 15 SFX, and reuses all 80 cached TTS lines', async () => {
      const manifest = JSON.parse(
        fs.readFileSync(path.resolve(process.cwd(), 'manifests/benchmark-10min-2d.json'), 'utf-8'),
      ) as EpisodeManifest;
      assert.equal(manifest.scenes.length, 15);
      assert.equal(manifest.totalPlannedDurationSeconds, 600);
      assert.equal(manifest.fps, 24);
      assert.equal(manifest.characters.find((c) => c.id === 'mira')?.voiceId, 'Kore');
      assert.equal(manifest.characters.find((c) => c.id === 'leo')?.voiceId, 'Puck');
      assert.equal(manifest.characters.find((c) => c.id === 'tara')?.voiceId, 'Zephyr');

      const seenVoices = new Set<string>();
      let calls = 0;
      const mockSynth = async (line: DialogueLine, char?: CharacterDesign): Promise<SynthesizedLineResult> => {
        calls += 1;
        seenVoices.add(char?.voiceId ?? 'unknown');
        const wavBuffer = makeTestWav(line.estimatedDurationSeconds, 0.5, 320);
        return {
          lineId: line.id,
          wavBuffer,
          durationSeconds: line.estimatedDurationSeconds,
          rmsEnvelope: extractWavRmsEnvelope(wavBuffer, 24),
          modelUsed: 'gemini-3.8-flash-lite-tts',
        };
      };

      const benchCache = path.join(tmpRoot, 'bench-cache');
      const run1 = await prepareEpisodeAudioAssets(manifest, {
        cacheDir: benchCache,
        synthesizer: mockSynth,
      });
      assert.equal(run1.ttsStatus, 'ready');
      assert.equal(run1.dialogueLineCount, 80);
      assert.equal(run1.synthesizedCount, 80);
      assert.equal(run1.cacheHitCount, 0);
      assert.equal(run1.preservedLipSyncCueCount, 2112);
      assert.equal(run1.sfxCueCount, 15);
      assert.equal(run1.maxSyncDriftSeconds, 0);
      assert.deepEqual([...seenVoices].sort(), ['Kore', 'Puck', 'Zephyr']);
      assert.equal(calls, 80);

      // Second run must hit 100% cache (zero new synthesizer API calls)
      const run2 = await prepareEpisodeAudioAssets(manifest, {
        cacheDir: benchCache,
        synthesizer: mockSynth,
      });
      assert.equal(run2.synthesizedCount, 0);
      assert.equal(run2.cacheHitCount, 80);
      assert.equal(calls, 80);

      // Verify Scene 1 full mixed WAV (5 real mocked dialogue clips + chime SFX + upbeat music bed)
      const s1 = run2.scenes[0];
      const s1Out = path.join(tmpRoot, 'scene_01_full_mix.wav');
      const s1Metrics = await mixSceneAudioTrack({
        workDir: path.join(tmpRoot, 's1-work'),
        outputWavPath: s1Out,
        sceneDurationSeconds: s1.durationSeconds,
        musicMood: s1.musicMood,
        sfxCues: s1.sfxCues,
        dialogueClips: s1.dialogueClips.map((c) => ({ filePath: c.filePath, startOffsetSeconds: c.startOffsetSeconds })),
      });
      assert.equal(s1Metrics.clippedSamples, 0);
      assert.ok(Math.abs(s1Metrics.durationSeconds - s1.durationSeconds) <= 0.02);
    });

    console.log(`\naudio-integration.test.ts: ${passed}/${passed} checks passed (MOCKED TTS synthesizer + REAL FFmpeg mixing/SFX — live Gemini TTS quota NOT consumed).`);
  } finally {
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedKey;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
