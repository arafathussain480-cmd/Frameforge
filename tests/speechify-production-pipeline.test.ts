import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createApp } from '../server.ts';
import { createSessionForUser, createStoreUser, SESSION_COOKIE_NAME } from '../server/auth.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { inspectWavBuffer } from '../server/engines/cartoon2d/audioEngine.ts';
import { isValidWavFileOnDisk } from '../server/engines/cartoon2d/lipSync.ts';
import type { CharacterDesign, EpisodeManifest } from '../server/engines/cartoon2d/types.ts';
import { muxAudioOntoVideo } from '../server/engines/cinematic/audioMixer.ts';
import { CharacterReferenceStore } from '../server/engines/cinematic/characterStore.ts';
import type { CinematicProjectManifest } from '../server/engines/cinematic/types.ts';
import {
  clearWorkingFemaleBanglaVoiceCache,
  convertMp3BufferToWav,
} from '../server/engines/voice/speechifyTts.ts';
import { getVoiceFallbackDiagnostics } from '../server/engines/voice/voiceFallbackDiagnostics.ts';
import { VoiceAutomationManager } from '../server/engines/voice/voiceManager.ts';
import { VoiceAutomationStore } from '../server/engines/voice/voiceStore.ts';
import { PipelineEngine } from '../server/orchestration/pipelineEngine.ts';
import { ProductionRunStore } from '../server/orchestration/productionStore.ts';
import { OrchestrationQueue } from '../server/orchestration/queue.ts';
import { buildManifestWithSignedAssets } from '../server/orchestration/remoteRender.ts';
import type { PipelineStageId } from '../server/orchestration/types.ts';
import { probeMediaStreams } from '../server/worker/artifactProcessor.ts';

const execFileAsync = promisify(execFile);

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runStage(engine: PipelineEngine, runId: string, stageId: PipelineStageId): Promise<void> {
  return (engine as unknown as {
    executeSingleStage(id: string, stage: PipelineStageId): Promise<void>;
  }).executeSingleStage(runId, stageId);
}

function makeChar2d(overrides: Partial<CharacterDesign> & { id: string; name: string }): CharacterDesign {
  return {
    role: 'lead',
    description: 'Bangladeshi cartoon character',
    personality: 'kind',
    voiceId: 'Puck',
    voiceStyle: 'natural warm storytelling',
    heightScale: 1,
    buildScale: 1,
    palette: {
      skinHex: '#f1c27d',
      hairHex: '#111827',
      shirtHex: '#2563eb',
      pantsHex: '#1f2937',
      accentHex: '#f59e0b',
    },
    rigVersion: 'synfig-rig-v1',
    ...overrides,
  };
}

function make2dManifest(params: {
  id: string;
  title: string;
  characters: CharacterDesign[];
  dialogue: EpisodeManifest['scenes'][number]['dialogue'];
}): EpisodeManifest {
  return {
    schemaVersion: 1,
    id: params.id,
    title: params.title,
    synopsis: params.title,
    genre: 'family',
    audience: 'general',
    language: 'bn-BD',
    fps: 24,
    width: 640,
    height: 360,
    targetDurationSeconds: 6,
    totalPlannedDurationSeconds: 6,
    characters: params.characters,
    scenes: [
      {
        id: 'scene_1',
        index: 0,
        title: 'Scene 1',
        durationSeconds: 6,
        backgroundPreset: 'sunny_park',
        backgroundDescription: 'Sunny Dhaka courtyard',
        timeOfDay: 'day',
        cameraMove: 'static',
        transitionOut: 'fade',
        transitionDurationSeconds: 0.4,
        characters: [],
        dialogue: params.dialogue,
        musicCues: [],
        actionSummary: 'Characters greet and converse.',
        lipSyncCues: [],
      },
    ],
    storyArc: {
      hook: 'Greeting',
      setup: 'Morning courtyard',
      conflict: 'None',
      climax: 'Conversation',
      resolution: 'Smile',
    },
    engine: 'synfig',
    secondaryEngineEvaluated: {
      name: 'OpenToonz',
      adopted: false,
      rationale: 'Synfig selected for primary 2D pipeline.',
    },
    createdAt: new Date().toISOString(),
  };
}

function makeCinematicManifest(params: {
  id: string;
  title: string;
  speakerName: string;
  dialogueText: string;
}): CinematicProjectManifest {
  return {
    schemaVersion: 1,
    id: params.id,
    pipeline: 'realistic_cinematic',
    title: params.title,
    logline: params.title,
    aspectRatio: '16:9',
    language: 'bn-BD',
    targetDurationSeconds: 4,
    providerId: 'runway-api',
    characters: [
      {
        id: 'c_char_1',
        name: params.speakerName,
        wardrobe: 'traditional kurta',
        appearanceAnchor: 'Bangladeshi lead character',
        lightingStyle: 'warm sunset light',
        voiceId: 'Kore',
      },
    ],
    shots: [
      {
        id: 'shot_1',
        index: 0,
        durationSeconds: 4,
        location: 'Dhaka rooftop',
        cameraLens: '35mm',
        cameraMovement: 'static',
        lighting: 'warm twilight',
        subjectAction: 'Speaking dialogue naturally',
        characterIds: ['c_char_1'],
        visualPrompt: 'Close-up in warm twilight',
        negativePrompt: 'blurry, distorted',
        dialogueText: params.dialogueText,
        speakerId: 'c_char_1',
        status: 'planned',
      },
    ],
    estimatedTotalCostUsd: 0,
    blockedReason: null,
    createdAt: new Date().toISOString(),
  };
}

let cachedSampleMp344k: Buffer | null = null;
async function getRealSampleMp3Buffer(): Promise<Buffer> {
  if (cachedSampleMp344k) return cachedSampleMp344k;
  const tmpMp3 = path.join(os.tmpdir(), `ff_test_tone_${process.pid}.mp3`);
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=520:sample_rate=44100:duration=0.45',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '64k',
      tmpMp3,
    ],
    { timeout: 15_000 },
  );
  cachedSampleMp344k = fs.readFileSync(tmpMp3);
  fs.rmSync(tmpMp3, { force: true });
  return cachedSampleMp344k;
}

function makeSilentWavBuffer(durationSec = 0.25, sampleRate = 24000): Buffer {
  const numSamples = Math.max(1, Math.floor(durationSec * sampleRate));
  const dataBytes = numSamples * 2;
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
  return buf;
}

async function createSilentVideoFile(outPath: string, durationSec = 2): Promise<void> {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=c=#1e293b:s=320x240:r=24:d=${durationSec}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      outPath,
    ],
    { timeout: 20_000 },
  );
}

const STANDARD_CATALOG = [
  { id: 'abhijit', display_name: 'Abhijit', gender: 'male', locale: 'bn-IN' },
  { id: 'aaliya', display_name: 'Aaliya', gender: 'female', locale: 'en-IN' },
  { id: 'aishwarya', display_name: 'Aishwarya', gender: 'female', locale: 'en-IN' },
];

const NATIVE_BANGLA_FEMALE_CATALOG = [
  { id: 'abhijit', display_name: 'Abhijit', gender: 'male', locale: 'bn-IN' },
  { id: 'bn_bd_girl_nadiya', display_name: 'Nadiya', gender: 'female', locale: 'bn-BD' },
];

function createHarness(tmpDir: string, options: {
  fetchFn: typeof fetch;
}) {
  const repo = new FileRepository();
  const store = new ProductionRunStore({
    filePath: path.join(tmpDir, 'runs.json'),
    usePostgres: false,
  });
  const queue = new OrchestrationQueue();
  queue.enqueue = () => ({ accepted: false, position: 0 });
  const charStore = new CharacterReferenceStore({
    filePath: path.join(tmpDir, 'chars.json'),
    usePostgres: false,
  });
  const voiceStore = new VoiceAutomationStore({
    filePath: path.join(tmpDir, 'voice-store.json'),
    usePostgres: false,
  });
  const speechifyOptions = {
    apiKey: 'sp_test_prod_pipeline_123456',
    fetchFn: options.fetchFn,
    cacheDir: path.join(tmpDir, 'sp-cache'),
    usageFilePath: path.join(tmpDir, 'sp-usage.json'),
    pronunciationFilePath: path.join(tmpDir, 'sp-pron.json'),
    usePostgresOverride: false,
  };
  const voiceManager = new VoiceAutomationManager({
    store: voiceStore,
    characterStore: charStore,
    mithiHealthTimeoutMs: 50,
    retryBaseMs: 5,
    speechifyOptions,
  });
  return { repo, store, queue, charStore, voiceStore, speechifyOptions, voiceManager };
}

test('1 & 2. Bangla male and female characters generate production dialogue via Speechify in PipelineEngine', async () => {
  clearWorkingFemaleBanglaVoiceCache();
  const tmpDir = makeTempDir('ff_sp_prod_1_2_');
  const sampleMp3 = await getRealSampleMp3Buffer();
  const synthCalls: Array<{ voice_id: string; model: string; language: string }> = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.split('?')[0].endsWith('/voices')) {
      return new Response(JSON.stringify(NATIVE_BANGLA_FEMALE_CATALOG), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { voice_id: string; model: string; language: string };
    synthCalls.push(body);
    return new Response(JSON.stringify({ audio_data: sampleMp3.toString('base64') }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const h = createHarness(tmpDir, { fetchFn: fakeFetch });
    const boy = await h.charStore.createProfile({
      ownerUserId: 'u1',
      name: 'Rafi',
      styleMode: '2d_cartoon',
      gender: 'boy',
      voiceId: 'Puck',
      immutableTraits: { canonicalAppearance: 'Bangladeshi schoolboy' },
    });
    const girl = await h.charStore.createProfile({
      ownerUserId: 'u1',
      name: 'Mina',
      styleMode: '2d_cartoon',
      gender: 'girl',
      voiceId: 'Kore',
      immutableTraits: { canonicalAppearance: 'Bangladeshi schoolgirl' },
    });

    const uniqueTag = Date.now().toString(36);
    const manifest2d = make2dManifest({
      id: `ep_sp_1_2_${uniqueTag}`,
      title: 'Boy & Girl Direct Speechify',
      characters: [
        makeChar2d({ id: 'char_boy', characterProfileId: boy.id, name: 'Rafi', voiceId: 'Puck' }),
        makeChar2d({ id: 'char_girl', characterProfileId: girl.id, name: 'Mina', voiceId: 'Kore', role: 'supporting' }),
      ],
      dialogue: [
        {
          id: 'line_boy',
          speakerId: 'char_boy',
          text: `আসসালামু আলাইকুম। আজ জল অনেক ঠান্ডা, নম্বর ${uniqueTag}।`,
          startOffsetSeconds: 0.2,
          estimatedDurationSeconds: 2.2,
          emotion: 'neutral',
        },
        {
          id: 'line_girl',
          speakerId: 'char_girl',
          text: `ওয়ালাইকুমুস সালাম। আমি এখন স্কুলে যাব, পর্ব ${uniqueTag}।`,
          startOffsetSeconds: 2.6,
          estimatedDurationSeconds: 2.2,
          emotion: 'happy',
        },
      ],
    });

    const engine = new PipelineEngine({
      store: h.store,
      queue: h.queue,
      repo: h.repo,
      characterStore: h.charStore,
      voiceManager: h.voiceManager,
      speechifyOptions: h.speechifyOptions,
      plan2d: async () => structuredClone(manifest2d),
      planCinematic: async () => {
        throw new Error('unused');
      },
      render2dEpisode: async () => ({
        ok: false,
        blocked: true,
        permanent: true,
        externalRunId: null,
        externalRunUrl: null,
        localVideoPath: null,
        probe: null,
        framesRendered: null,
        error: 'not dispatched',
      }),
      generateCinematicVideo: async () => ({
        ok: false,
        blocked: true,
        permanent: true,
        localVideoPath: null,
        probe: null,
        error: 'unused',
      }),
      probeMedia: probeMediaStreams,
    });

    const { run } = await engine.startProductionRun({
      ownerUserId: 'u1',
      prompt: 'Bangla dialogue voice test',
      mode: '2d_cartoon',
      ttsLanguage: 'bn-BD',
      voiceProvider: 'speechify',
      durationSeconds: 10,
      destinations: ['manual_package'],
      publishConfig: { ownerAuthorized: true },
    });

    await h.store.mutate(run.id, (latest) => {
      latest.assets.manifest2d = manifest2d;
    }, 'stage_update');

    await runStage(engine, run.id, 'voice_generation');
    const afterDirect = await h.store.getById(run.id);
    assert.ok(afterDirect);
    assert.ok(afterDirect.assets.voiceJobId, 'speechify run must record voiceJobId');
    assert.equal(afterDirect.assets.voiceAssets?.length, 2);
    const dLines = afterDirect.assets.manifest2d!.scenes[0].dialogue;
    assert.ok(isValidWavFileOnDisk(dLines[0].audioFilePath), 'boy WAV must exist and be valid RIFF');
    assert.ok(isValidWavFileOnDisk(dLines[1].audioFilePath), 'girl WAV must exist and be valid RIFF');
    assert.equal(afterDirect.assets.voiceAssets![0].voiceId, 'abhijit');
    assert.equal(afterDirect.assets.voiceAssets![1].voiceId, 'bn_bd_girl_nadiya');
    assert.equal(synthCalls[0]?.voice_id, 'abhijit');
    assert.equal(synthCalls[1]?.voice_id, 'bn_bd_girl_nadiya');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2b & 3. Cross-locale + raised-pitch female fallback & two distinct characters assign distinct voices', async () => {
  clearWorkingFemaleBanglaVoiceCache();
  const tmpDir = makeTempDir('ff_sp_prod_2b_3_');
  const sampleMp3 = await getRealSampleMp3Buffer();
  const usedVoices: string[] = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.split('?')[0].endsWith('/voices')) {
      return new Response(JSON.stringify(STANDARD_CATALOG), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { voice_id: string };
    usedVoices.push(body.voice_id);
    if (body.voice_id === 'aishwarya') {
      return new Response(JSON.stringify({ error: 'cannot speak Bangla' }), { status: 400 });
    }
    return new Response(JSON.stringify({ audio_data: sampleMp3.toString('base64') }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const h = createHarness(tmpDir, { fetchFn: fakeFetch });
    const boy = await h.charStore.createProfile({
      ownerUserId: 'u1',
      name: 'Tariq',
      styleMode: '2d_cartoon',
      gender: 'boy',
      voiceId: 'Puck',
      immutableTraits: { canonicalAppearance: 'Bangladeshi boy character' },
    });
    const girl = await h.charStore.createProfile({
      ownerUserId: 'u1',
      name: 'Sadia',
      styleMode: '2d_cartoon',
      gender: 'girl',
      voiceId: 'Kore',
      immutableTraits: { canonicalAppearance: 'Bangladeshi girl character' },
    });

    const job = await h.voiceManager.synthesizeEpisodeScript({
      episodeId: 'ep_two_distinct',
      mode: '2d_cartoon',
      language: 'bn-BD',
      ownerUserId: 'u1',
      preferredProvider: 'auto',
      cacheDir: path.join(tmpDir, 'job-cache'),
      assembleEpisodeAudio: false,
      lines: [
        { lineId: 'l1', sceneId: 's1', speakerId: boy.id, characterProfileId: boy.id, characterName: 'Tariq', text: 'কেমন আছো বোন?' },
        { lineId: 'l2', sceneId: 's1', speakerId: girl.id, characterProfileId: girl.id, characterName: 'Sadia', text: 'আলহামদুলিল্লাহ, ভালো আছি ভাইয়া।' },
      ],
    });

    assert.equal(job.status, 'completed');
    assert.equal(job.segments[0].voiceId, 'abhijit');
    assert.equal(job.segments[1].voiceId, 'aaliya');
    assert.notEqual(job.segments[0].voiceId, job.segments[1].voiceId);
    assert.ok(usedVoices.includes('abhijit'));
    assert.ok(usedVoices.includes('aaliya'));

    // Also confirm FFmpeg pitch conversion on a 44.1kHz MP3 works cleanly (+2 semitones fallback path)
    const pitchedWav = await convertMp3BufferToWav(sampleMp3, { pitchSemitones: 2 });
    const metrics = inspectWavBuffer(pitchedWav.wavBuffer);
    assert.ok(metrics.durationSeconds > 0.25, `expected valid pitched WAV duration, got ${metrics.durationSeconds}`);
    assert.equal(metrics.sampleRate, 24000);
    assert.ok(metrics.peakAmplitude > 0.05, 'pitched WAV must contain non-silent audio');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4 & 5. Saved character voiceId & manual voice override are respected across realistic_cinematic & parallel 2d_cartoon', async () => {
  clearWorkingFemaleBanglaVoiceCache();
  const tmpDir = makeTempDir('ff_sp_prod_4_5_');
  const sampleMp3 = await getRealSampleMp3Buffer();
  const synthCalls: string[] = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.split('?')[0].endsWith('/voices')) {
      return new Response(JSON.stringify(STANDARD_CATALOG), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { voice_id: string };
    synthCalls.push(body.voice_id);
    return new Response(JSON.stringify({ audio_data: sampleMp3.toString('base64') }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const h = createHarness(tmpDir, { fetchFn: fakeFetch });
    const app = createApp({
      repoOverride: h.repo,
      characterStoreOverride: h.charStore,
      voiceManagerOverride: h.voiceManager,
    });
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const admin = await createStoreUser(
        { email: `sp_admin_${Date.now()}@sp-test.local`, password: 'StrongPassword123!', role: 'admin' },
        h.repo,
      );
      const sess = await createSessionForUser(
        { id: admin.id, email: admin.email, role: admin.role, source: 'store' },
        h.repo,
      );
      const cookie = `${SESSION_COOKIE_NAME}=${sess.rawToken}`;
      const csrf = sess.csrfToken;

      const savedGirl = await h.charStore.createProfile({
        ownerUserId: admin.id,
        name: 'Ayesha',
        styleMode: 'realistic_cinematic',
        gender: 'girl',
        voiceId: 'Kore',
        speechifyVoiceId: 'aaliya',
        speechifySpeed: 0.92,
        speechifyPitch: 0,
        immutableTraits: { canonicalAppearance: 'Bangladeshi young woman in twilight' },
      });

      // Manual voice override via PATCH /api/characters/:id/voice
      const patchRes = await fetch(`${baseUrl}/api/characters/${savedGirl.id}/voice`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'FrameForge',
          Origin: baseUrl,
          Cookie: cookie,
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({
          speechifyVoiceId: 'aishwarya',
          speechifySpeed: 0.9,
          speechifyPitch: 1,
        }),
      });
      assert.equal(patchRes.status, 200);

      const engine = new PipelineEngine({
        store: h.store,
        queue: h.queue,
        repo: h.repo,
        characterStore: h.charStore,
        voiceManager: h.voiceManager,
        speechifyOptions: h.speechifyOptions,
        plan2d: async () => { throw new Error('unused'); },
        planCinematic: async () => { throw new Error('unused'); },
        render2dEpisode: async () => ({
          ok: false,
          blocked: true,
          permanent: true,
          externalRunId: null,
          externalRunUrl: null,
          localVideoPath: null,
          probe: null,
          framesRendered: null,
          error: 'unused',
        }),
        generateCinematicVideo: async () => ({
          ok: false,
          blocked: true,
          permanent: true,
          localVideoPath: null,
          probe: null,
          error: 'unused',
        }),
        probeMedia: probeMediaStreams,
      });

      const uniqueTag = Date.now().toString(36);
      const cinematicManifest = makeCinematicManifest({
        id: `cin_${uniqueTag}`,
        title: 'Cinematic Override Test',
        speakerName: 'Ayesha',
        dialogueText: `আজ আকাশটা খুব সুন্দর ${uniqueTag}।`,
      });

      const { run } = await engine.startProductionRun({
        ownerUserId: admin.id,
        prompt: 'Cinematic override test',
        mode: 'realistic_cinematic',
        ttsLanguage: 'bn-BD',
        voiceProvider: 'speechify',
        durationSeconds: 6,
        destinations: ['manual_package'],
        publishConfig: { ownerAuthorized: true },
      });
      await h.store.mutate(run.id, (latest) => {
        latest.assets.manifestCinematic = cinematicManifest;
      }, 'stage_update');

      await runStage(engine, run.id, 'voice_generation');
      const updatedRun = await h.store.getById(run.id);
      assert.ok(updatedRun);
      assert.equal(updatedRun.assets.voiceAssets?.[0]?.voiceId, 'aishwarya', 'must record manual override voiceId');
      assert.equal(synthCalls[0], 'aishwarya', 'must use manual override voiceId saved on profile');
      assert.ok(isValidWavFileOnDisk(updatedRun.assets.mixedVoiceWavPath), 'mixedVoiceWavPath must exist and be valid RIFF');

      // Also verify 2D cartoon without characterProfileId pre-populated resolves profile by name & honors PATCH override
      const { run: unlinkedRun } = await engine.startProductionRun({
        ownerUserId: admin.id,
        prompt: 'Parallel character race check',
        mode: '2d_cartoon',
        ttsLanguage: 'bn-BD',
        voiceProvider: 'speechify',
        durationSeconds: 6,
        destinations: ['manual_package'],
        publishConfig: { ownerAuthorized: true },
      });
      await h.store.mutate(unlinkedRun.id, (latest) => {
        latest.assets.manifest2d = make2dManifest({
          id: `unlinked_2d_${uniqueTag}`,
          title: 'Unlinked 2D Profile Race Fix',
          characters: [
            makeChar2d({
              id: 'sp_ayesha',
              name: 'Ayesha',
              voiceId: 'Kore', // legacy voiceId triggers CharacterReferenceStore lookup by name -> finds PATCH'd 'aishwarya'
            }),
          ],
          dialogue: [
            {
              id: 'dl_manual',
              speakerId: 'sp_ayesha',
              text: `সবাই ভালো থাকো ${uniqueTag}।`,
              startOffsetSeconds: 0.1,
              estimatedDurationSeconds: 2,
              emotion: 'neutral',
            },
          ],
        });
      }, 'stage_update');

      await runStage(engine, unlinkedRun.id, 'voice_generation');
      const resolvedUnlinked = await h.store.getById(unlinkedRun.id);
      assert.equal(resolvedUnlinked?.assets.voiceAssets?.[0]?.voiceId, 'aishwarya', 'must resolve saved profile manual override even without pre-bound characterProfileId');
    } finally {
      server.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('6. Multiple dialogue chunks (>220/400 chars & multi-sentence Bangla) synthesize cleanly and merge into single valid WAV', async () => {
  clearWorkingFemaleBanglaVoiceCache();
  const tmpDir = makeTempDir('ff_sp_prod_6_');
  const sampleMp3 = await getRealSampleMp3Buffer();
  let chunkCallCount = 0;

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.split('?')[0].endsWith('/voices')) {
      return new Response(JSON.stringify(STANDARD_CATALOG), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    chunkCallCount += 1;
    return new Response(JSON.stringify({ audio_data: sampleMp3.toString('base64') }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const h = createHarness(tmpDir, { fetchFn: fakeFetch });
    const longBanglaText =
      'ঢাকার সকালবেলা আকাশ পরিষ্কার ছিল। ' +
      'পাখিরা গাছের ডালে বসে মিষ্টি সুরে গান গাইছিল! ' +
      'রাফি ও মিনা তাদের বইখাতা গুছিয়ে স্কুলের উদ্দেশ্যে রওনা হলো। ' +
      'পথে তারা নদীর ধারে একটু দাঁড়িয়ে সুন্দর বাতাস অনুভব করল? ' +
      'তারপর তারা দ্রুত পায়ে হেঁটে সময়মতো শ্রেণিকক্ষে পৌঁছে গেল এবং সবার সাথে কুশল বিনিময় করল। ' +
      'আজকের দিনটি তাদের সবার কাছে সত্যিই স্মরণীয় হয়ে থাকল!';

    const job = await h.voiceManager.synthesizeEpisodeScript({
      episodeId: 'ep_multi_chunk_merge',
      mode: '2d_cartoon',
      language: 'bn-BD',
      preferredProvider: 'speechify',
      cacheDir: path.join(tmpDir, 'cache'),
      assembleEpisodeAudio: true,
      lines: [
        {
          lineId: 'long_line_1',
          sceneId: 'scene_1',
          speakerId: 'narrator',
          characterName: 'Narrator',
          isNarrator: true,
          text: longBanglaText,
        },
      ],
    });

    assert.equal(job.status, 'completed');
    assert.ok(chunkCallCount >= 2, `expected multiple chunk HTTP calls, got ${chunkCallCount}`);
    assert.ok(job.segments.length >= 2, `expected multiple segment checkpoints, got ${job.segments.length}`);
    const mergedWav = job.mergedLineWavPaths?.long_line_1;
    assert.ok(mergedWav && isValidWavFileOnDisk(mergedWav), 'mergedLineWavPaths must point to valid non-empty merged WAV');
    const mergedDur = inspectWavBuffer(fs.readFileSync(mergedWav)).durationSeconds;
    assert.ok(mergedDur > 0.7, `expected combined duration > 0.7s across merged chunks, got ${mergedDur}`);
    assert.ok(job.mixedEpisodeWavPath && isValidWavFileOnDisk(job.mixedEpisodeWavPath));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('7 & 8. Empty/corrupt/silent Speechify audio and API failure fail cleanly with USER_SAFE_VOICE_ERROR and diagnostics (no silent bypass)', async () => {
  clearWorkingFemaleBanglaVoiceCache();

  // Case 7a: Empty audio_data
  {
    const tmpDir = makeTempDir('ff_sp_prod_7a_');
    try {
      const h = createHarness(tmpDir, {
        fetchFn: async (input) => {
          if (String(input).split('?')[0].endsWith('/voices')) {
            return new Response(JSON.stringify(STANDARD_CATALOG), { status: 200 });
          }
          return new Response(JSON.stringify({ audio_data: '' }), { status: 200 });
        },
      });
      const job = await h.voiceManager.synthesizeEpisodeScript({
        episodeId: 'ep_empty_audio',
        mode: '2d_cartoon',
        language: 'bn-BD',
        preferredProvider: 'speechify',
        cacheDir: path.join(tmpDir, 'cache'),
        lines: [{ lineId: 'l1', sceneId: 's1', speakerId: 'boy_1', characterName: 'Rafi', text: 'হ্যালো বন্ধু।' }],
      });
      assert.equal(job.status, 'failed');
      assert.match(job.errorMessage ?? '', /Voice generation failed\. Please retry\./);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // Case 7b: All-zero silent WAV returned by upstream
  {
    const tmpDir = makeTempDir('ff_sp_prod_7b_');
    try {
      const silentWavB64 = makeSilentWavBuffer(0.3).toString('base64');
      const h = createHarness(tmpDir, {
        fetchFn: async (input) => {
          if (String(input).split('?')[0].endsWith('/voices')) {
            return new Response(JSON.stringify(STANDARD_CATALOG), { status: 200 });
          }
          return new Response(JSON.stringify({ audio_data: silentWavB64 }), { status: 200 });
        },
      });
      const job = await h.voiceManager.synthesizeEpisodeScript({
        episodeId: 'ep_silent_wav',
        mode: '2d_cartoon',
        language: 'bn-BD',
        preferredProvider: 'speechify',
        cacheDir: path.join(tmpDir, 'cache'),
        lines: [{ lineId: 'l1', sceneId: 's1', speakerId: 'boy_1', characterName: 'Rafi', text: 'হ্যালো বন্ধু।' }],
      });
      assert.equal(job.status, 'failed');
      assert.match(job.errorMessage ?? '', /Voice generation failed\. Please retry\./);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // Case 8: Upstream 500 error in full PipelineEngine records diagnostic and fails stage instead of silent video assembly
  {
    const tmpDir = makeTempDir('ff_sp_prod_8_');
    try {
      const h = createHarness(tmpDir, {
        fetchFn: async (input) => {
          if (String(input).split('?')[0].endsWith('/voices')) {
            return new Response(JSON.stringify(STANDARD_CATALOG), { status: 200 });
          }
          return new Response(JSON.stringify({ error: 'Upstream quota down' }), { status: 500 });
        },
      });
      const engine = new PipelineEngine({
        store: h.store,
        queue: h.queue,
        repo: h.repo,
        characterStore: h.charStore,
        voiceManager: h.voiceManager,
        speechifyOptions: h.speechifyOptions,
        plan2d: async () => { throw new Error('unused'); },
        planCinematic: async () => { throw new Error('unused'); },
        render2dEpisode: async () => ({
          ok: false,
          blocked: true,
          permanent: true,
          externalRunId: null,
          externalRunUrl: null,
          localVideoPath: null,
          probe: null,
          framesRendered: null,
          error: 'unused',
        }),
        generateCinematicVideo: async () => ({
          ok: false,
          blocked: true,
          permanent: true,
          localVideoPath: null,
          probe: null,
          error: 'unused',
        }),
        probeMedia: probeMediaStreams,
      });

      const { run } = await engine.startProductionRun({
        ownerUserId: 'u1',
        prompt: 'Speechify failure check',
        mode: '2d_cartoon',
        ttsLanguage: 'bn-BD',
        voiceProvider: 'speechify',
        durationSeconds: 6,
        destinations: ['manual_package'],
        publishConfig: { ownerAuthorized: true },
      });
      await h.store.mutate(run.id, (latest) => {
        latest.assets.manifest2d = make2dManifest({
          id: 'ep_fail_check',
          title: 'Fail Check',
          characters: [makeChar2d({ id: 'c1', name: 'Rafi' })],
          dialogue: [
            { id: 'l_err', speakerId: 'c1', text: 'পরীক্ষা চলছে।', startOffsetSeconds: 0, estimatedDurationSeconds: 2, emotion: 'neutral' },
          ],
        });
      }, 'stage_update');

      await assert.rejects(
        () => runStage(engine, run.id, 'voice_generation'),
        /Voice generation failed\. Please retry\./,
      );
      const diags = getVoiceFallbackDiagnostics(10);
      assert.ok(diags.some((d) => d.episodeId === run.id && d.speechifySucceeded === false), 'must log Speechify failure diagnostic');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('9. Produced Speechify audio reaches BOTH 2D cartoon remote render manifest (audioUrl) AND Realistic Cinematic MP4 muxer (audio stream verified by ffprobe)', async () => {
  clearWorkingFemaleBanglaVoiceCache();
  const tmpDir = makeTempDir('ff_sp_prod_9_');
  const sampleMp3 = await getRealSampleMp3Buffer();

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.split('?')[0].endsWith('/voices')) {
      return new Response(JSON.stringify(NATIVE_BANGLA_FEMALE_CATALOG), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ audio_data: sampleMp3.toString('base64') }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const h = createHarness(tmpDir, { fetchFn: fakeFetch });
    const engine = new PipelineEngine({
      store: h.store,
      queue: h.queue,
      repo: h.repo,
      characterStore: h.charStore,
      voiceManager: h.voiceManager,
      speechifyOptions: h.speechifyOptions,
      plan2d: async () => { throw new Error('unused'); },
      planCinematic: async () => { throw new Error('unused'); },
      render2dEpisode: async () => ({
        ok: false,
        blocked: true,
        permanent: true,
        externalRunId: null,
        externalRunUrl: null,
        localVideoPath: null,
        probe: null,
        framesRendered: null,
        error: 'unused',
      }),
      generateCinematicVideo: async () => ({
        ok: false,
        blocked: true,
        permanent: true,
        localVideoPath: null,
        probe: null,
        error: 'unused',
      }),
      probeMedia: probeMediaStreams,
    });

    const uniqueTag = Date.now().toString(36);

    // Part A: 2D cartoon signed manifest carries Speechify audioUrl + actualDurationSeconds
    const manifest2d = make2dManifest({
      id: `ep_2d_handoff_${uniqueTag}`,
      title: 'Assembler Handoff 2D',
      characters: [makeChar2d({ id: 'c_boy', name: 'Arif' })],
      dialogue: [
        {
          id: 'dl_1',
          speakerId: 'c_boy',
          text: `আজ আমরা পার্কে খেলব ${uniqueTag}! তারপর বিকেলে বাড়ি ফিরে যাব!`,
          startOffsetSeconds: 0.1,
          estimatedDurationSeconds: 2,
          emotion: 'happy',
        },
      ],
    });

    const { run: run2d } = await engine.startProductionRun({
      ownerUserId: 'u1',
      prompt: '2D assembler audio handoff',
      mode: '2d_cartoon',
      ttsLanguage: 'bn-BD',
      voiceProvider: 'speechify',
      durationSeconds: 6,
      destinations: ['manual_package'],
      publishConfig: { ownerAuthorized: true },
    });
    await h.store.mutate(run2d.id, (latest) => {
      latest.assets.manifest2d = manifest2d;
    }, 'stage_update');

    await runStage(engine, run2d.id, 'voice_generation');
    const after2d = await h.store.getById(run2d.id);
    assert.ok(after2d?.assets.voiceJobId);

    const signedManifest = await buildManifestWithSignedAssets({
      runId: run2d.id,
      manifest: after2d.assets.manifest2d!,
      voiceJobId: after2d.assets.voiceJobId,
      appUrl: 'https://frameforge.example.com',
      voiceStore: h.voiceStore,
    });
    const signedLine = signedManifest.scenes[0].dialogue[0];
    assert.ok(
      signedLine.audioUrl?.startsWith(`https://frameforge.example.com/api/pipeline/runs/${run2d.id}/voice/`),
      `expected remote render audioUrl, got ${signedLine.audioUrl}`,
    );
    assert.ok((signedLine.actualDurationSeconds ?? 0) > 0.2);

    // Part B: Realistic Cinematic mixedVoiceWavPath muxes into real MP4 verified with ffprobe
    const cinematicManifest = makeCinematicManifest({
      id: `ep_cin_handoff_${uniqueTag}`,
      title: 'Assembler Handoff Cinematic',
      speakerName: 'Mina',
      dialogueText: `নদীর বাতাস খুব শান্ত ${uniqueTag}।`,
    });
    const { run: runCin } = await engine.startProductionRun({
      ownerUserId: 'u1',
      prompt: 'Cinematic assembler audio handoff',
      mode: 'realistic_cinematic',
      ttsLanguage: 'bn-BD',
      voiceProvider: 'speechify',
      durationSeconds: 4,
      destinations: ['manual_package'],
      publishConfig: { ownerAuthorized: true },
    });
    await h.store.mutate(runCin.id, (latest) => {
      latest.assets.manifestCinematic = cinematicManifest;
    }, 'stage_update');

    await runStage(engine, runCin.id, 'voice_generation');
    const afterCin = await h.store.getById(runCin.id);
    const mixedVoicePath = afterCin?.assets.mixedVoiceWavPath;
    assert.ok(mixedVoicePath && isValidWavFileOnDisk(mixedVoicePath));

    const silentMp4 = path.join(tmpDir, 'silent.mp4');
    const finalMp4 = path.join(tmpDir, 'final_with_speechify.mp4');
    await createSilentVideoFile(silentMp4, 2);
    const mux = await muxAudioOntoVideo({
      inputMp4Path: silentMp4,
      audioWavPath: mixedVoicePath,
      outputMp4Path: finalMp4,
    });
    assert.equal(mux.ok, true, `mux failed: ${mux.error}`);
    const probe = await probeMediaStreams(finalMp4);
    assert.equal(probe.valid, true, `ffprobe failed: ${probe.error}`);
    assert.ok(probe.audioCodec, `final assembled MP4 MUST have audio stream, got ${JSON.stringify(probe)}`);
    assert.ok((probe.durationSeconds ?? 0) > 0.5, `expected duration > 0.5s, got ${probe.durationSeconds}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
