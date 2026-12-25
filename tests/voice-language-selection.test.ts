import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_CARTOON_LANGUAGE,
  DEFAULT_CINEMATIC_LANGUAGE,
  DEFAULT_NARRATOR_VOICE,
  DEFAULT_VOICE_LANGUAGE_BY_MODE,
  buildScriptLanguageInstruction,
  buildVoiceDirectionForLanguage,
  formatSubtitlesSrt,
  normalizeVoiceLanguage,
  type SupportedVoiceLanguage,
} from '../server/engines/voiceLanguage.ts';
import {
  computeTtsCacheKey,
  prepareEpisodeAudioAssets,
  synthesizeDialogueLineWithCache,
  type synthesizeDialogueLine,
} from '../server/engines/cartoon2d/audioEngine.ts';
import type { CharacterDesign, EpisodeManifest } from '../server/engines/cartoon2d/types.ts';
import type { CinematicProjectManifest } from '../server/engines/cinematic/types.ts';
import {
  PipelineEngine,
  buildStagePlan,
  type PipelineRuntimeDeps,
} from '../server/orchestration/pipelineEngine.ts';
import { ProductionRunStore } from '../server/orchestration/productionStore.ts';
import { OrchestrationQueue } from '../server/orchestration/queue.ts';
import { FileRepository } from '../server/db/fileRepository.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${name}`);
    console.error(`      ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  }
}

function makeTestWavBuffer(durationSec = 0.6, sampleRate = 24000, amplitude = 0.35): Buffer {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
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
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(amplitude * 32767 * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

function makeSample2dManifest(language: SupportedVoiceLanguage, dialogueText: string): EpisodeManifest {
  const narratorText =
    language === 'en-US'
      ? 'Morning light drifted across the quiet park.'
      : 'সকালের আলো নীরব পার্কে ছড়িয়ে পড়ল।';
  return {
    schemaVersion: 1,
    id: `ep_lang_${language}`,
    title: language === 'en-US' ? 'The Morning Kite' : 'সকালের ঘুড়ি',
    synopsis: 'Short test episode.',
    genre: 'family-adventure',
    audience: 'general',
    language,
    fps: 24,
    width: 1280,
    height: 720,
    targetDurationSeconds: 15,
    totalPlannedDurationSeconds: 15,
    characters: [
      {
        id: 'mina',
        name: 'Mina',
        role: 'lead',
        description: 'Curious young explorer',
        personality: 'optimistic',
        voiceId: 'Kore',
        voiceStyle: 'Warm energetic youth',
        heightScale: 1,
        buildScale: 1,
        palette: {
          skinHex: '#F1C7A3',
          hairHex: '#1F2937',
          shirtHex: '#3B82F6',
          pantsHex: '#1E293B',
          accentHex: '#F59E0B',
        },
        rigVersion: 'synfig-rig-v1',
      },
      {
        id: 'raju',
        name: 'Raju',
        role: 'supporting',
        description: 'Calm friend',
        personality: 'thoughtful',
        voiceId: 'Puck',
        voiceStyle: 'Playful clear tenor',
        heightScale: 1,
        buildScale: 1,
        palette: {
          skinHex: '#E8B894',
          hairHex: '#111827',
          shirtHex: '#10B981',
          pantsHex: '#334155',
          accentHex: '#F97316',
        },
        rigVersion: 'synfig-rig-v1',
      },
    ],
    scenes: [
      {
        id: 'scene_01',
        index: 1,
        title: 'Opening',
        durationSeconds: 15,
        backgroundPreset: 'sunny_park',
        backgroundDescription: 'Park',
        timeOfDay: 'morning',
        cameraMove: 'static',
        transitionOut: 'fade',
        transitionDurationSeconds: 0.45,
        characters: [
          { characterId: 'mina', positionX: -1.1, facing: 'right', expression: 'happy', action: 'wave' },
          { characterId: 'raju', positionX: 1.1, facing: 'left', expression: 'neutral', action: 'talk' },
        ],
        dialogue: [
          { id: 'sc1_dl0', speakerId: 'narrator', text: narratorText, emotion: 'neutral', startOffsetSeconds: 0.5, estimatedDurationSeconds: 2.5 },
          { id: 'sc1_dl1', speakerId: 'mina', text: dialogueText, emotion: 'happy', startOffsetSeconds: 3.5, estimatedDurationSeconds: 2.0 },
          { id: 'sc1_dl2', speakerId: 'raju', text: language === 'en-US' ? 'I brought the string.' : 'আমি সুতা এনেছি।', emotion: 'neutral', startOffsetSeconds: 6.0, estimatedDurationSeconds: 2.0 },
          { id: 'sc1_dl3', speakerId: 'mina', text: language === 'en-US' ? 'Let us fly it now!' : 'চলো এখনই ওড়াই!', emotion: 'happy', startOffsetSeconds: 8.5, estimatedDurationSeconds: 2.0 },
        ],
        musicCues: [{ mood: 'upbeat', intensity: 0.3, startOffsetSeconds: 0, durationSeconds: 15, sfxTag: null }],
        actionSummary: 'Friends prepare a kite.',
      },
    ],
    storyArc: {
      hook: 'Hook',
      setup: 'Setup',
      conflict: 'Conflict',
      climax: 'Climax',
      resolution: 'Resolution',
    },
    engine: 'synfig',
    secondaryEngineEvaluated: { name: 'OpenToonz', adopted: false, rationale: 'Test' },
    createdAt: new Date().toISOString(),
  };
}

function makeSampleCinematicManifest(language: SupportedVoiceLanguage): CinematicProjectManifest {
  return {
    schemaVersion: 1,
    id: `cin_lang_${language}`,
    pipeline: 'realistic_cinematic',
    title: language === 'en-US' ? 'Harbor at Dusk' : 'সন্ধ্যার বন্দর',
    logline: 'Test cinematic sequence.',
    aspectRatio: '16:9',
    language,
    targetDurationSeconds: 12,
    providerId: 'gemini-omni-1.2-flash',
    characters: [
      {
        id: 'elena',
        name: 'Elena',
        wardrobe: 'Dark trench coat',
        appearanceAnchor: 'Woman in early 30s',
        lightingStyle: 'Cool blue hour',
        voiceId: 'Kore',
      },
    ],
    shots: [
      {
        id: 'shot_01',
        index: 1,
        durationSeconds: 4,
        location: 'Harbor',
        cameraLens: '35mm',
        cameraMovement: 'Slow push in',
        lighting: 'Blue hour',
        subjectAction: 'Fog rolls across water',
        characterIds: [],
        visualPrompt: 'Wide harbor shot at blue hour',
        negativePrompt: 'cartoon',
        dialogueText: language === 'en-US' ? 'The tide turned before anyone noticed.' : 'কেউ টের পাওয়ার আগেই জোয়ার ঘুরে গেল।',
        speakerId: null,
        status: 'planned',
      },
      {
        id: 'shot_02',
        index: 2,
        durationSeconds: 4,
        location: 'Pier',
        cameraLens: '50mm',
        cameraMovement: 'Static',
        lighting: 'Warm lantern',
        subjectAction: 'Elena looks toward the horizon',
        characterIds: ['elena'],
        visualPrompt: 'Medium close-up of Elena on pier',
        negativePrompt: 'cartoon',
        dialogueText: language === 'en-US' ? 'Are you sure the ferry is still running?' : 'তুমি কি নিশ্চিত ফেরি এখনো চলছে?',
        speakerId: 'elena',
        status: 'planned',
      },
      {
        id: 'shot_03',
        index: 3,
        durationSeconds: 4,
        location: 'Pier',
        cameraLens: '50mm',
        cameraMovement: 'Slow pan',
        lighting: 'Warm lantern',
        subjectAction: 'Elena checks her watch',
        characterIds: ['elena'],
        visualPrompt: 'Elena checks wrist watch',
        negativePrompt: 'cartoon',
        dialogueText: language === 'en-US' ? 'We have five minutes left.' : 'আমাদের হাতে আর পাঁচ মিনিট আছে।',
        speakerId: 'elena',
        status: 'planned',
      },
    ],
    estimatedTotalCostUsd: 0,
    blockedReason: null,
    createdAt: new Date().toISOString(),
  };
}

function makeMinimalDeps(overrides: Partial<PipelineRuntimeDeps> = {}): PipelineRuntimeDeps {
  const repo = new FileRepository();
  const store = new ProductionRunStore();
  const queue = new OrchestrationQueue(1);
  return {
    store,
    queue,
    repo,
    backoffBaseMs: 5,
    plan2d: async ({ language }) =>
      makeSample2dManifest(
        language ?? 'bn-BD',
        language === 'en-US' ? 'Good morning, Raju!' : 'সুপ্রভাত, রাজু!',
      ),
    planCinematic: async ({ language }) => makeSampleCinematicManifest(language ?? 'en-US'),
    synthesizeTts: async (line) => ({
      lineId: line.id,
      wavBuffer: makeTestWavBuffer(0.6),
      durationSeconds: 0.6,
      rmsEnvelope: [0.2, 0.3],
      modelUsed: 'gemini-3.8-flash-lite-tts',
    }),
    render2dEpisode: async () => ({
      ok: false,
      blocked: true,
      permanent: true,
      externalRunId: null,
      externalRunUrl: null,
      localVideoPath: null,
      probe: null,
      framesRendered: null,
      error: 'Stopped for unit test',
    }),
    generateCinematicVideo: async () => ({
      ok: false,
      blocked: true,
      permanent: true,
      localVideoPath: null,
      probe: null,
      error: 'Stopped for unit test',
    }),
    probeMedia: async () => ({
      valid: true,
      hasVideo: true,
      hasAudio: true,
      videoCodec: 'h264',
      audioCodec: 'aac',
      width: 1280,
      height: 720,
      fps: 24,
      durationSeconds: 12,
      videoDurationSeconds: 12,
      audioDurationSeconds: 12,
      avDriftSeconds: 0,
      sizeBytes: 1000,
      error: null,
    }),
    uploadToCloudinary: async () => ({
      ok: false,
      assetId: null,
      publicId: null,
      secureUrl: null,
      checksumSha256: null,
      sizeBytes: 0,
      error: 'Stopped for unit test',
    }),
    publishDestination: async ({ platform }) => ({
      result: {
        platform,
        status: 'skipped',
        pageId: null,
        pageName: null,
        postId: null,
        postUrl: null,
        attempts: 0,
        error: null,
        publishedAt: null,
      },
    }),
    ...overrides,
  };
}

async function waitForRunTerminal(engine: PipelineEngine, runId: string, maxMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const cur = await engine.getRun(runId);
    if (!cur) throw new Error('Run disappeared');
    if (
      cur.status === 'failed' ||
      cur.status === 'blocked' ||
      cur.status === 'completed' ||
      cur.status === 'cancelled'
    ) {
      return cur;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  const last = await engine.getRun(runId);
  if (!last) throw new Error('Run disappeared');
  return last;
}

async function runUntilStageCompleted(engine: PipelineEngine, runId: string, maxMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const cur = await engine.getRun(runId);
    if (!cur) throw new Error('Run disappeared');
    const voiceStage = cur.stages.find((s) => s.id === 'voice_generation');
    if (
      voiceStage?.status === 'completed' ||
      cur.status === 'failed' ||
      cur.status === 'blocked' ||
      cur.status === 'completed'
    ) {
      return cur;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  const last = await engine.getRun(runId);
  if (!last) throw new Error('Run disappeared');
  return last;
}

async function main() {
  // 1. Realistic Cinematic defaults to English (en-US)
  await test('1. Realistic Cinematic defaults to English (en-US)', async () => {
    assert.equal(DEFAULT_CINEMATIC_LANGUAGE, 'en-US');
    assert.equal(DEFAULT_VOICE_LANGUAGE_BY_MODE.realistic_cinematic, 'en-US');
    assert.equal(normalizeVoiceLanguage(undefined, 'realistic_cinematic'), 'en-US');
    assert.equal(normalizeVoiceLanguage('', 'realistic_cinematic'), 'en-US');
    assert.equal(normalizeVoiceLanguage('english', 'realistic_cinematic'), 'en-US');

    const deps = makeMinimalDeps();
    const engine = new PipelineEngine(deps);
    const { run } = await engine.startProductionRun({
      ownerUserId: 'test_user',
      prompt: 'A quiet harbor mystery at blue hour',
      mode: 'realistic_cinematic',
      cinematicEngine: 'still_image_cinematic',
      durationSeconds: 12,
    });
    assert.equal(run.ttsLanguage, 'en-US');
    await waitForRunTerminal(engine, run.id);
  });

  // 2. 2D Cartoon defaults to Bangla (bn-BD)
  await test('2. 2D Cartoon defaults to Bangla (bn-BD)', async () => {
    assert.equal(DEFAULT_CARTOON_LANGUAGE, 'bn-BD');
    assert.equal(DEFAULT_VOICE_LANGUAGE_BY_MODE['2d_cartoon'], 'bn-BD');
    assert.equal(normalizeVoiceLanguage(undefined, '2d_cartoon'), 'bn-BD');
    assert.equal(normalizeVoiceLanguage('', '2d_cartoon'), 'bn-BD');
    assert.equal(normalizeVoiceLanguage('bangla', '2d_cartoon'), 'bn-BD');

    const deps = makeMinimalDeps();
    const engine = new PipelineEngine(deps);
    const { run } = await engine.startProductionRun({
      ownerUserId: 'test_user',
      prompt: 'Friends flying a kite in the park',
      mode: '2d_cartoon',
      durationSeconds: 15,
    });
    assert.equal(run.ttsLanguage, 'bn-BD');
    await waitForRunTerminal(engine, run.id);
  });

  // 3. 2D Cartoon language can be switched to English (en-US)
  await test('3. 2D Cartoon language switches cleanly to English (en-US)', async () => {
    assert.equal(normalizeVoiceLanguage('en-US', '2d_cartoon'), 'en-US');
    const deps = makeMinimalDeps();
    const engine = new PipelineEngine(deps);
    const { run } = await engine.startProductionRun({
      ownerUserId: 'test_user',
      prompt: 'Friends flying a kite in the morning',
      mode: '2d_cartoon',
      ttsLanguage: 'en-US',
      durationSeconds: 15,
    });
    assert.equal(run.ttsLanguage, 'en-US');
    await waitForRunTerminal(engine, run.id);
  });

  // 4. Selected language reaches Gemini script generation
  await test('4. Selected language reaches Gemini script planners and instructions prohibit word-for-word translation', async () => {
    const en2dInst = buildScriptLanguageInstruction('en-US', '2d_cartoon');
    assert.match(en2dInst, /English \(en-US\)/);
    assert.match(en2dInst, /Do NOT translate word-for-word from Bangla/i);

    const bn2dInst = buildScriptLanguageInstruction('bn-BD', '2d_cartoon');
    assert.match(bn2dInst, /Bangla \(bn-BD/);

    const enCinInst = buildScriptLanguageInstruction('en-US', 'realistic_cinematic');
    assert.match(enCinInst, /English \(en-US\)/);
    assert.match(enCinInst, /Do NOT switch to Bangla/i);

    let captured2dLang: string | undefined;
    let capturedCinLang: string | undefined;

    const deps2d = makeMinimalDeps({
      plan2d: async (input) => {
        captured2dLang = input.language;
        return makeSample2dManifest(input.language ?? 'bn-BD', 'Hello there!');
      },
    });
    const engine2d = new PipelineEngine(deps2d);
    const res2d = await engine2d.startProductionRun({
      ownerUserId: 'test_user',
      prompt: 'English cartoon adventure',
      mode: '2d_cartoon',
      ttsLanguage: 'en-US',
      durationSeconds: 15,
    });
    await waitForRunTerminal(engine2d, res2d.run.id);
    assert.equal(captured2dLang, 'en-US');

    const depsCin = makeMinimalDeps({
      planCinematic: async (input) => {
        capturedCinLang = input.language;
        return makeSampleCinematicManifest(input.language ?? 'en-US');
      },
    });
    const engineCin = new PipelineEngine(depsCin);
    const resCin = await engineCin.startProductionRun({
      ownerUserId: 'test_user',
      prompt: 'Cinematic harbor drama',
      mode: 'realistic_cinematic',
      cinematicEngine: 'still_image_cinematic',
      durationSeconds: 12,
    });
    await waitForRunTerminal(engineCin, resCin.run.id);
    assert.equal(capturedCinLang, 'en-US');
  });

  // 5 & 6 & 7. Selected language reaches TTS generation for narrator & characters with consistent voice IDs
  await test('5-7. TTS receives matching language & style (no Bangla leak into English), narrator and characters match language, and voice IDs stay consistent', async () => {
    const enDir = buildVoiceDirectionForLanguage({
      text: 'Haha, that was funny!',
      language: 'en-US',
      speakerVoiceId: 'Kore',
      isNarrator: false,
      expressiveModel: true,
      enableVocalBursts: true,
      castVoicesInUse: ['Kore', 'Puck'],
    });
    assert.equal(enDir.language, 'en-US');
    assert.match(enDir.style, /English \(en-US\)/);
    assert.doesNotMatch(enDir.style, /Bangladeshi Bangla/i);
    assert.equal(enDir.emotion, 'funny');
    assert.equal(enDir.expressiveBurstApplied, true);
    assert.match(enDir.directedText, /^<laugh>/);

    // Lite model never injects vocal burst tags
    const liteDir = buildVoiceDirectionForLanguage({
      text: 'Haha, that was funny!',
      language: 'en-US',
      speakerVoiceId: 'Kore',
      expressiveModel: false,
      enableVocalBursts: true,
    });
    assert.equal(liteDir.expressiveBurstApplied, false);
    assert.doesNotMatch(liteDir.directedText, /<laugh>/);

    // Neutral English line never gets forced emotional effects
    const neutralDir = buildVoiceDirectionForLanguage({
      text: 'We leave at sunrise.',
      language: 'en-US',
      speakerVoiceId: 'Puck',
      expressiveModel: true,
      enableVocalBursts: true,
    });
    assert.equal(neutralDir.emotion, 'normal');
    assert.equal(neutralDir.expressiveBurstApplied, false);

    // Narrator gets a distinct voice from cast when collision occurs
    const narrDir = buildVoiceDirectionForLanguage({
      text: 'The city slept beneath the rain.',
      language: 'en-US',
      isNarrator: true,
      narratorVoiceId: 'Kore',
      castVoicesInUse: ['Kore', 'Puck'],
    });
    assert.notEqual(narrDir.voiceId, 'Kore');
    assert.notEqual(narrDir.voiceId, 'Puck');
    assert.match(narrDir.style, /English \(en-US\)/);

    // Run 2D Cartoon in English through PipelineEngine and verify every TTS call
    const ttsCalls2d: Array<{ speakerId: string; voiceId?: string; language?: string; style?: string; text: string }> = [];
    const deps2d = makeMinimalDeps({
      synthesizeTts: async (line, char, opts) => {
        ttsCalls2d.push({
          speakerId: line.speakerId,
          voiceId: char?.voiceId,
          language: opts?.language,
          style: opts?.deliveryStyle,
          text: line.text,
        });
        return {
          lineId: line.id,
          wavBuffer: makeTestWavBuffer(0.6),
          durationSeconds: 0.6,
          rmsEnvelope: [0.2],
          modelUsed: 'gemini-3.8-flash-lite-tts',
        };
      },
    });
    const engine2d = new PipelineEngine(deps2d);
    const { run: run2d } = await engine2d.startProductionRun({
      ownerUserId: 'test_user',
      prompt: 'Morning kite adventure',
      mode: '2d_cartoon',
      ttsLanguage: 'en-US',
      durationSeconds: 15,
    });
    const finished2d = await runUntilStageCompleted(engine2d, run2d.id);
    await waitForRunTerminal(engine2d, run2d.id);
    assert.ok(ttsCalls2d.length === 4, `Expected 4 TTS calls (1 narrator + 3 character), got ${ttsCalls2d.length}`);
    for (const call of ttsCalls2d) {
      assert.equal(call.language, 'en-US');
      assert.match(call.style ?? '', /English \(en-US\)/);
      assert.doesNotMatch(call.style ?? '', /Bangladeshi Bangla/i);
    }
    const minaVoices = ttsCalls2d.filter((c) => c.speakerId === 'mina').map((c) => c.voiceId);
    assert.deepEqual(minaVoices, ['Kore', 'Kore']);
    const narratorCall = ttsCalls2d.find((c) => c.speakerId === 'narrator');
    assert.ok(narratorCall);
    assert.equal(narratorCall.voiceId, DEFAULT_NARRATOR_VOICE);
    assert.notEqual(narratorCall.voiceId, 'Kore');
    assert.notEqual(narratorCall.voiceId, 'Puck');
    assert.equal(finished2d.assets.voiceAssets?.every((v) => v.language === 'en-US'), true);

    // Run Realistic Cinematic with default language (English) and verify every TTS call
    const ttsCallsCin: Array<{ speakerId: string; voiceId?: string; language?: string; style?: string }> = [];
    const depsCin = makeMinimalDeps({
      synthesizeTts: async (line, char, opts) => {
        ttsCallsCin.push({
          speakerId: line.speakerId,
          voiceId: char?.voiceId,
          language: opts?.language,
          style: opts?.deliveryStyle,
        });
        return {
          lineId: line.id,
          wavBuffer: makeTestWavBuffer(0.6),
          durationSeconds: 0.6,
          rmsEnvelope: [0.2],
          modelUsed: 'gemini-3.8-flash-lite-tts',
        };
      },
    });
    const engineCin = new PipelineEngine(depsCin);
    const { run: runCin } = await engineCin.startProductionRun({
      ownerUserId: 'test_user',
      prompt: 'Harbor dusk story',
      mode: 'realistic_cinematic',
      cinematicEngine: 'still_image_cinematic',
      durationSeconds: 12,
    });
    await waitForRunTerminal(engineCin, runCin.id);
    assert.ok(ttsCallsCin.length >= 1);
    for (const call of ttsCallsCin) {
      assert.equal(call.language, 'en-US');
      assert.match(call.style ?? '', /English \(en-US\)/);
      assert.doesNotMatch(call.style ?? '', /Bangladeshi Bangla/i);
    }

    // Batch prepareEpisodeAudioAssets respects manifest language (bn-BD)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-batch-lang-'));
    try {
      const batchCalls: Array<{ language?: string; style?: string }> = [];
      const mockSynth: typeof synthesizeDialogueLine = async (line, _char, opts) => {
        batchCalls.push({ language: opts?.language, style: opts?.deliveryStyle });
        return {
          lineId: line.id,
          wavBuffer: makeTestWavBuffer(0.5),
          durationSeconds: 0.5,
          rmsEnvelope: [0.2],
          modelUsed: 'gemini-3.8-flash-lite-tts',
        };
      };
      const bnManifest = makeSample2dManifest('bn-BD', 'দারুণ সকাল!');
      await prepareEpisodeAudioAssets(bnManifest, { cacheDir: tmpDir, synthesizer: mockSynth });
      assert.equal(batchCalls.length, 4);
      for (const c of batchCalls) {
        assert.equal(c.language, 'bn-BD');
        assert.match(c.style ?? '', /Bangladeshi Bangla \(bn-BD\)/);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // 8. Bangla and English audio caches remain separate
  await test('8. Bangla and English TTS audio caches never collide', async () => {
    const keyEn = computeTtsCacheKey({
      text: 'Hello',
      voiceId: 'Kore',
      style: 'Natural English',
      modelUsed: 'gemini-3.8-flash-lite-tts',
      language: 'en-US',
      deliveryStyle: 'Natural conversational English (en-US)',
    });
    const keyBn = computeTtsCacheKey({
      text: 'Hello',
      voiceId: 'Kore',
      style: 'Natural Bangla',
      modelUsed: 'gemini-3.8-flash-lite-tts',
      language: 'bn-BD',
      deliveryStyle: 'Natural conversational Bangladeshi Bangla (bn-BD)',
    });
    assert.notEqual(keyEn, keyBn);

    // Same text, same deliveryStyle string, ONLY language differs -> still different hash!
    const keyLangOnlyEn = computeTtsCacheKey({
      text: 'Shared text',
      voiceId: 'Kore',
      style: 'Same',
      modelUsed: 'gemini-3.8-flash-lite-tts',
      language: 'en-US',
      deliveryStyle: 'Same delivery',
    });
    const keyLangOnlyBn = computeTtsCacheKey({
      text: 'Shared text',
      voiceId: 'Kore',
      style: 'Same',
      modelUsed: 'gemini-3.8-flash-lite-tts',
      language: 'bn-BD',
      deliveryStyle: 'Same delivery',
    });
    assert.notEqual(keyLangOnlyEn, keyLangOnlyBn);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-cache-lang-'));
    try {
      let synthCount = 0;
      const mockSynth: typeof synthesizeDialogueLine = async (line) => {
        synthCount += 1;
        return {
          lineId: line.id,
          wavBuffer: makeTestWavBuffer(0.5),
          durationSeconds: 0.5,
          rmsEnvelope: [0.2],
          modelUsed: 'gemini-3.8-flash-lite-tts',
        };
      };
      const char: CharacterDesign = {
        id: 'mina',
        name: 'Mina',
        role: 'lead',
        description: 'Lead',
        personality: 'warm',
        voiceId: 'Kore',
        voiceStyle: 'Warm',
        heightScale: 1,
        buildScale: 1,
        palette: { skinHex: '#F1C7A3', hairHex: '#111111', shirtHex: '#3B82F6', pantsHex: '#1E293B', accentHex: '#F59E0B' },
        rigVersion: 'v1',
      };
      const line = { id: 'l1', speakerId: 'mina', text: 'Shared line', emotion: 'neutral' as const, startOffsetSeconds: 0, estimatedDurationSeconds: 1 };

      const rEn1 = await synthesizeDialogueLineWithCache(line, char, tmpDir, { language: 'en-US', deliveryStyle: 'English neutral', synthesizer: mockSynth });
      const rBn1 = await synthesizeDialogueLineWithCache(line, char, tmpDir, { language: 'bn-BD', deliveryStyle: 'Bangla neutral', synthesizer: mockSynth });
      const rEn2 = await synthesizeDialogueLineWithCache(line, char, tmpDir, { language: 'en-US', deliveryStyle: 'English neutral', synthesizer: mockSynth });

      assert.equal(rEn1.cacheHit, false);
      assert.equal(rBn1.cacheHit, false);
      assert.equal(rEn2.cacheHit, true);
      assert.notEqual(rEn1.cacheKey, rBn1.cacheKey);
      assert.equal(synthCount, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // 9. Subtitles follow the selected language
  await test('9. Subtitles (SRT) preserve selected episode language for both English and Bangla', async () => {
    const enSrt = formatSubtitlesSrt(
      [
        { startSeconds: 0.5, endSeconds: 3.0, text: 'Morning light drifted across the park.' },
        { startSeconds: 3.5, endSeconds: 5.5, speakerName: 'Mina', text: 'Good morning, Raju!' },
      ],
      'en-US',
    );
    assert.equal(enSrt.language, 'en-US');
    assert.equal(enSrt.cueCount, 2);
    assert.match(enSrt.srtContent, /00:00:00,500 --> 00:00:03,000/);
    assert.match(enSrt.srtContent, /Mina: Good morning, Raju!/);

    const bnSrt = formatSubtitlesSrt(
      [
        { startSeconds: 0.5, endSeconds: 3.0, text: 'সকালের আলো পার্কে ছড়িয়ে পড়ল।' },
        { startSeconds: 3.5, endSeconds: 5.5, speakerName: 'Mina', text: 'সুপ্রভাত, রাজু!' },
      ],
      'bn-BD',
    );
    assert.equal(bnSrt.language, 'bn-BD');
    assert.equal(bnSrt.cueCount, 2);
    assert.match(bnSrt.srtContent, /সকালের আলো পার্কে ছড়িয়ে পড়ল।/);
    assert.match(bnSrt.srtContent, /Mina: সুপ্রভাত, রাজু!/);

    // Also verify script_preparation populates run.assets.subtitles in selected language
    const deps = makeMinimalDeps();
    const engine = new PipelineEngine(deps);
    const { run } = await engine.startProductionRun({
      ownerUserId: 'test_user',
      prompt: 'Bangla test story',
      mode: '2d_cartoon',
      durationSeconds: 15,
    });
    const finished = await waitForRunTerminal(engine, run.id);
    assert.equal(finished.storyboard?.language, 'bn-BD');
    assert.equal(finished.assets.subtitles?.language, 'bn-BD');
    assert.ok((finished.assets.subtitles?.cueCount ?? 0) > 0);
    assert.match(finished.assets.subtitles?.srtContent ?? '', /সকালের আলো/);
  });

  // 10. Existing 2D Cartoon pipeline behavior remains unchanged
  await test('10. Existing 2D Cartoon stage sequence remains intact', () => {
    const stages = buildStagePlan('2d_cartoon', []);
    const ids = stages.map((s) => s.id);
    assert.deepEqual(ids, [
      'prompt_received',
      'story_generation',
      'script_preparation',
      'storyboard_creation',
      'scene_planning',
      'character_asset_prep',
      'voice_generation',
      'lip_sync_processing',
      'animation_rendering',
      'audio_mixing',
      'video_assembly',
      'quality_verification',
      'cloudinary_upload',
      'final_completion',
    ]);
    const withPublish = buildStagePlan('2d_cartoon', ['youtube']).map((s) => s.id);
    assert.ok(withPublish.includes('owner_approval'));
    assert.ok(withPublish.includes('youtube_publishing'));
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
