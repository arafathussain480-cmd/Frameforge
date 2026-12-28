import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  concatenateWavSegments,
  generateProceduralAmbienceBed,
  inspectWavFile,
  mixSceneAudioTrack,
  resolveEnvironmentAmbienceKind,
  validateSceneAudioAlignment,
} from '../server/engines/cartoon2d/audioEngine.ts';
import type { EpisodeManifest } from '../server/engines/cartoon2d/types.ts';
import { SmartCpuGpuManager } from '../server/engines/voice/gpuManager.ts';
import { MithiTinyProvider, MithiV2FlashProvider } from '../server/engines/voice/providers.ts';
import { VoiceProviderError, type VoiceWorkerHealth } from '../server/engines/voice/types.ts';
import {
  cleanupOrphanedVoiceTempFiles,
  VoiceAutomationManager,
} from '../server/engines/voice/voiceManager.ts';
import { VoiceAutomationStore } from '../server/engines/voice/voiceStore.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { PipelineEngine, buildStagePlan } from '../server/orchestration/pipelineEngine.ts';
import { ProductionRunStore } from '../server/orchestration/productionStore.ts';
import type { ProductionRun } from '../server/orchestration/types.ts';

const execFileAsync = promisify(execFile);

function makeWavBuffer(durationSec = 0.7, sampleRate = 24000, amplitude = 0.45, freqHz = 320): Buffer {
  const numSamples = Math.max(1, Math.floor(durationSec * sampleRate));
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
  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const sample = Math.round(amplitude * 32767 * Math.sin(2 * Math.PI * freqHz * t));
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

const offlineLocalProbe = async () => ({
  available: false,
  healthy: false,
  device: 'cpu' as const,
  gpuName: null,
  vramMb: null,
  supportedProviders: [],
  missingPrerequisites: ['torch'],
  error: 'Local CPU offline for mock worker test',
});

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

async function main(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-phase4-'));
  const savedAllowLocal = process.env.VOICE_ALLOW_LOCALHOST_WORKERS;
  const savedKaggleUrl = process.env.VOICE_KAGGLE_WORKER_URL;
  const savedKaggleTok = process.env.VOICE_KAGGLE_WORKER_TOKEN;
  const savedColabUrl = process.env.VOICE_COLAB_WORKER_URL;
  const savedColabTok = process.env.VOICE_COLAB_WORKER_TOKEN;

  try {
    console.log('--- Phase 4: Intelligent Voice & Audio Automation Tests ---');

    await test('1. Honest capability audit reports Mithi native-control truth, disabled Gemini TTS, and OpenRouter non-TTS status', async () => {
      const store = new VoiceAutomationStore({
        filePath: path.join(tmpRoot, 'store-1.json'),
        usePostgres: false,
      });
      const vm = new VoiceAutomationManager({ store, localProbe: offlineLocalProbe });
      const status = await vm.getStatus();

      assert.equal(status.providers.length, 2);
      for (const p of status.providers) {
        assert.equal(p.supportsSpeechGeneration, true);
        assert.equal(p.supportsNativeEmotionControl, false);
        assert.equal(p.supportsNativePitchControl, false);
        assert.equal(p.supportsNativeSpeedControl, false);
        assert.equal(p.requiresPaidCredits, false);
      }
      assert.equal(status.externalCapabilities?.geminiTts.enabled, false);
      assert.equal(status.externalCapabilities?.geminiTts.supportsSpeechGeneration, true);
      assert.equal(status.externalCapabilities?.openRouterTts.supportsSpeechGeneration, false);
      assert.equal(status.externalCapabilities?.openRouterTts.capability, 'text_chat_completions_only');
    });

    await test('2. Rate-limit (429), timeout, corrupt audio rejection, diagnostics, and automatic fallback', async () => {
      process.env.VOICE_ALLOW_LOCALHOST_WORKERS = 'true';
      process.env.VOICE_KAGGLE_WORKER_URL = 'https://kaggle-mock.example.com';
      process.env.VOICE_KAGGLE_WORKER_TOKEN = 'tok-k';
      process.env.VOICE_COLAB_WORKER_URL = 'https://colab-mock.example.com';
      process.env.VOICE_COLAB_WORKER_TOKEN = 'tok-c';

      let kaggleAttempts = 0;
      let colabCalls = 0;

      const fetchMock = async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/health')) {
          return new Response(
            JSON.stringify({
              ok: true,
              modelLoaded: true,
              cudaAvailable: true,
              supportedProviders: ['mithi-v2-flash', 'mithi-tiny'],
              models: {
                'mithi-v2-flash': { ok: true, modelLoaded: true, supportedLanguages: ['bn', 'en'] },
                'mithi-tiny': { ok: true, modelLoaded: true, supportedLanguages: ['bn', 'en'] },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
        if (url.startsWith('https://kaggle-mock.example.com')) {
          kaggleAttempts += 1;
          // Rate limit 429 on Kaggle worker
          return new Response(
            JSON.stringify({ ok: false, error: 'Too many requests', retryAfterSeconds: 0.01 }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'retry-after': '0.01' } },
          );
        }

        colabCalls += 1;
        // First Colab call with mithi-v2-flash simulates timeout/bad wav? Let colab succeed cleanly on fallback
        return new Response(
          JSON.stringify({
            ok: true,
            modelUsed: body.model === 'mithi-tiny' ? 'Oomni/mithi-tiny' : 'Oomni/mithi-v2-flash',
            voiceUsed: 'charvi',
            audioBase64: makeWavBuffer(0.6).toString('base64'),
            elapsedMs: 12,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };

      const store = new VoiceAutomationStore({
        filePath: path.join(tmpRoot, 'store-2.json'),
        usePostgres: false,
      });
      await store.updateSettings({ gpuPolicy: 'prefer_gpu_when_healthy' }, 'admin');
      const vm = new VoiceAutomationManager({
        store,
        localProbe: offlineLocalProbe,
        fetchImpl: fetchMock as typeof fetch,
        retryBaseMs: 5,
      });

      const job = await vm.synthesizeEpisodeScript({
        episodeId: 'ep_rate_limit',
        mode: '2d_cartoon',
        language: 'bn-BD',
        cacheDir: path.join(tmpRoot, 'cache-2'),
        maxSegmentAttempts: 2,
        lines: [
          {
            lineId: 'l_rl',
            sceneId: 's1',
            speakerId: 'mina',
            characterName: 'Mina',
            requestedVoiceId: 'charvi',
            text: 'বৃষ্টি থামার পর আমরা মাঠে যাব।',
          },
        ],
      });

      assert.equal(job.status, 'completed');
      assert.equal(job.stage, 'completed');
      assert.equal(job.progressPercent, 100);
      assert.equal(kaggleAttempts, 2, 'Kaggle worker retried transiently up to maxSegmentAttempts=2');
      assert.equal(colabCalls, 1, 'Colab worker picked up seamlessly after Kaggle cooldown');
      assert.equal(job.segments[0].workerId, 'colab-gpu-worker');
      assert.ok((job.failureDiagnostics?.length ?? 0) >= 2, 'Failure diagnostics recorded rate-limit attempts');
      assert.equal(job.failureDiagnostics?.[0].errorCode, 'RATE_LIMITED');
      assert.ok(vm.gpuManager.getWorkerCooldown('kaggle-gpu-worker') !== null, 'Kaggle worker placed on temporary cooldown');

      // Also verify corrupt audio & AbortError timeout classification directly on MithiV2FlashProvider
      const badAudioProvider = new MithiV2FlashProvider({
        gpuManager: vm.gpuManager,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              ok: true,
              audioBase64: Buffer.from('NOT_A_WAV').toString('base64'),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )) as typeof fetch,
      });
      const fakeWorker: VoiceWorkerHealth = {
        workerId: 'kaggle-gpu-worker',
        type: 'kaggle_gpu_notebook',
        displayName: 'Kaggle',
        device: 'gpu',
        configured: true,
        available: true,
        healthy: true,
        endpointHost: 'kaggle-mock.example.com',
        gpuName: 'T4',
        vramMb: 16000,
        freeQuotaRemainingMinutes: 100,
        supportedProviders: ['mithi-v2-flash'],
        lastCheckedAt: new Date().toISOString(),
        error: null,
        lifecycleNote: '',
      };

      await assert.rejects(
        () =>
          badAudioProvider.synthesizeSegment({
            worker: fakeWorker,
            segment: {
              segmentId: 's1',
              lineId: 'l1',
              sceneId: 'sc1',
              segmentIndex: 0,
              totalSegmentsForLine: 1,
              speakerId: 'mina',
              characterName: 'Mina',
              requestedVoiceId: 'charvi',
              isNarrator: false,
              language: 'bn-BD',
              emotion: 'normal',
              text: 'Test',
              pauseAfterMs: 300,
            },
          }),
        (err: unknown) => err instanceof VoiceProviderError && err.code === 'INVALID_AUDIO',
      );

      const timeoutProvider = new MithiTinyProvider({
        gpuManager: vm.gpuManager,
        fetchImpl: (async () => {
          const e = new Error('The operation was aborted due to timeout');
          e.name = 'AbortError';
          throw e;
        }) as typeof fetch,
      });
      await assert.rejects(
        () =>
          timeoutProvider.synthesizeSegment({
            worker: fakeWorker,
            segment: {
              segmentId: 's2',
              lineId: 'l2',
              sceneId: 'sc1',
              segmentIndex: 0,
              totalSegmentsForLine: 1,
              speakerId: 'raju',
              characterName: 'Raju',
              requestedVoiceId: 'satvik',
              isNarrator: false,
              language: 'en-US',
              emotion: 'normal',
              text: 'Timeout test',
              pauseAfterMs: 300,
            },
          }),
        (err: unknown) => err instanceof VoiceProviderError && err.code === 'TIMEOUT' && err.transient,
      );
    });

    await test('3. Concurrent duplicate-job idempotency lock prevents double synthesis & cleans stale temp files', async () => {
      const store = new VoiceAutomationStore({
        filePath: path.join(tmpRoot, 'store-3.json'),
        usePostgres: false,
      });
      let synthCalls = 0;
      const vm = new VoiceAutomationManager({
        store,
        localProbe: offlineLocalProbe,
        testSynthesizer: async (line) => {
          synthCalls += 1;
          await new Promise((r) => setTimeout(r, 35));
          return {
            lineId: line.id,
            wavBuffer: makeWavBuffer(0.55),
            durationSeconds: 0.55,
            rmsEnvelope: [0.3, 0.4],
            modelUsed: 'gemini-3.8-flash-lite-tts',
          };
        },
      });

      const cacheDir = path.join(tmpRoot, 'cache-3');
      fs.mkdirSync(path.join(cacheDir, 'voice-segments'), { recursive: true });
      const staleTmp = path.join(cacheDir, 'voice-segments', 'orphan_partial.wav.123.tmp');
      fs.writeFileSync(staleTmp, Buffer.from('garbage'));
      assert.equal(fs.existsSync(staleTmp), true);

      const req = {
        episodeId: 'ep_concurrent',
        mode: '2d_cartoon' as const,
        language: 'bn-BD' as const,
        idempotencyKey: 'concurrent:lock:v1',
        cacheDir,
        lines: [
          {
            lineId: 'l_c1',
            sceneId: 's1',
            speakerId: 'mina',
            characterName: 'Mina',
            requestedVoiceId: 'Kore',
            text: 'একই কাজের জন্য দুবার কল হবে না।',
          },
        ],
      };

      const [jobA, jobB] = await Promise.all([
        vm.synthesizeEpisodeScript(req),
        vm.synthesizeEpisodeScript(req),
      ]);

      assert.equal(jobA.voiceJobId, jobB.voiceJobId, 'Concurrent calls share one VoiceJobRecord');
      assert.equal(synthCalls, 1, 'Synthesizer called only once despite concurrent requests');
      assert.equal(fs.existsSync(staleTmp), false, 'Orphaned .tmp file cleaned up automatically');
      assert.equal(cleanupOrphanedVoiceTempFiles(cacheDir), 0);
    });

    await test('4. Multi-segment dialogue lines merge into full WAV and reach PipelineEngine manifest2d cleanly', async () => {
      const store = new ProductionRunStore();
      const repo = new FileRepository();
      const voiceStore = new VoiceAutomationStore({
        filePath: path.join(tmpRoot, 'store-4.json'),
        usePostgres: false,
      });

      const longBanglaDialogue =
        'সকালবেলা নদীর তীরে হালকা কুয়াশা জমে ছিল। পাখিরা গাছের ডালে বসে মিষ্টি সুরে গান গাইছিল। আমরা সবাই মিলে নৌকায় উঠে ওপারে যাওয়ার জন্য প্রস্তুত হলাম। পথে নানা রঙের ফুল আর সবুজ ধানক্ষেত দেখতে দেখতে আমাদের সবার মন আনন্দে ভরে গেল এবং আমরা সারাদিন গল্প করলাম।';
      assert.ok(longBanglaDialogue.length > 230);

      let synthCalls = 0;
      const vm = new VoiceAutomationManager({
        store: voiceStore,
        localProbe: offlineLocalProbe,
        testSynthesizer: async (line) => {
          synthCalls += 1;
          return {
            lineId: line.id,
            wavBuffer: makeWavBuffer(0.75, 24000, 0.45, 300 + synthCalls * 40),
            durationSeconds: 0.75,
            rmsEnvelope: [0.35, 0.45],
            modelUsed: 'gemini-3.8-flash-lite-tts',
          };
        },
      });

      const manifest: EpisodeManifest = {
        schemaVersion: 1,
        id: 'ep_multiseg',
        title: 'Multi-segment Test',
        synopsis: 'Test multi-segment merging',
        genre: 'drama',
        audience: 'family',
        language: 'bn-BD',
        fps: 24,
        width: 640,
        height: 360,
        targetDurationSeconds: 10,
        totalPlannedDurationSeconds: 10,
        engine: 'synfig',
        secondaryEngineEvaluated: { name: 'OpenToonz', adopted: false, rationale: 'Test' },
        createdAt: new Date().toISOString(),
        storyArc: { hook: 'h', setup: 's', conflict: 'c', climax: 'cl', resolution: 'r' },
        characters: [
          {
            id: 'mina',
            name: 'Mina',
            role: 'lead',
            description: 'Lead',
            personality: 'Warm',
            voiceId: 'Kore',
            voiceStyle: 'Warm',
            heightScale: 1,
            buildScale: 1,
            palette: { skinHex: '#F1C7A3', hairHex: '#1F2937', shirtHex: '#3B82F6', pantsHex: '#1E293B', accentHex: '#F59E0B' },
            rigVersion: 'synfig-rig-v1',
          },
        ],
        scenes: [
          {
            id: 'sc1',
            index: 1,
            title: 'Riverbank',
            durationSeconds: 6,
            backgroundPreset: 'sunny_park',
            backgroundDescription: 'River',
            timeOfDay: 'morning',
            cameraMove: 'static',
            transitionOut: 'fade',
            transitionDurationSeconds: 0.4,
            actionSummary: 'Speaks long dialogue',
            characters: [{ characterId: 'mina', positionX: 0, facing: 'right', expression: 'happy', action: 'talk' }],
            dialogue: [
              {
                id: 'line_long',
                speakerId: 'mina',
                text: longBanglaDialogue,
                emotion: 'happy',
                startOffsetSeconds: 0.3,
                estimatedDurationSeconds: 4.5,
              },
            ],
            musicCues: [{ mood: 'calm', intensity: 0.3, startOffsetSeconds: 0, durationSeconds: 6 }],
          },
        ],
      };

      const dummyOut = path.join(tmpRoot, 'dummy.mp4');
      fs.writeFileSync(dummyOut, Buffer.alloc(2048));
      const engine = new PipelineEngine({
        store,
        repo,
        voiceManager: vm,
        synthesizeTts: async (line) => ({
          lineId: line.id,
          wavBuffer: makeWavBuffer(0.75),
          durationSeconds: 0.75,
          rmsEnvelope: [0.3],
          modelUsed: 'gemini-3.8-flash-lite-tts',
        }),
        render2dEpisode: async () => ({
          ok: true,
          blocked: false,
          permanent: false,
          externalRunId: 'mock',
          externalRunUrl: null,
          localVideoPath: dummyOut,
          probe: null,
          framesRendered: 144,
          progress: null,
          error: null,
        }),
      });

      const now = new Date().toISOString();
      const run: ProductionRun = {
        id: `prod_p4_${Date.now().toString(36)}`,
        idempotencyKey: `idem_p4_${Date.now().toString(36)}`,
        ownerUserId: 'test',
        title: 'Multi-seg Run',
        prompt: 'Test',
        mode: '2d_cartoon',
        cinematicProviderId: null,
        ttsLanguage: 'bn-BD',
        voiceProvider: 'auto',
        durationSeconds: 10,
        aspectRatio: '16:9',
        resolution: '640x360',
        fps: 24,
        status: 'running',
        currentStageId: 'voice_generation',
        linkedJobId: null,
        publishJobId: null,
        destinations: [],
        publishConfig: {
          title: 'Test',
          description: '',
          caption: '',
          hashtags: [],
          thumbnailUrl: null,
          privacyStatus: 'private',
          scheduledPublishTime: null,
          facebookPageId: null,
          youtubeTags: [],
          youtubeCategoryId: '1',
          youtubePlaylistId: null,
          ownerAuthorized: false,
          autoPublishSelected: false,
          autoApprovePublishing: false,
        },
        storyboard: null,
        stages: buildStagePlan('2d_cartoon', [], 10),
        assets: { manifest2d: manifest },
        logs: [],
        finalReport: null,
        blockerReason: null,
        errorMessage: null,
        estimatedCostUsd: 0,
        actualCostUsd: null,
        costKnown: true,
        maxCostPerRunUsd: null,
        createdAt: now,
        updatedAt: now,
        startedAt: now,
        completedAt: null,
      };
      await store.save(run, 'snapshot');

      const execStage = (stageId: string) =>
        (engine as unknown as { executeSingleStage: (id: string, st: string) => Promise<void> }).executeSingleStage(
          run.id,
          stageId,
        );

      await execStage('voice_generation');
      const postVoice = await store.getById(run.id);
      assert.ok(postVoice?.assets.voiceJobId);
      const savedJob = await vm.store.getJobById(postVoice.assets.voiceJobId!);
      assert.ok(savedJob);
      assert.ok(savedJob.segments.length >= 2, 'Long line split cleanly into >=2 chunks');
      const mergedWavPath = savedJob.mergedLineWavPaths?.line_long;
      assert.ok(mergedWavPath && fs.existsSync(mergedWavPath), 'Merged line WAV created on disk');

      const mergedMetrics = inspectWavFile(mergedWavPath!);
      assert.ok(
        mergedMetrics.durationSeconds >= 1.5,
        `Merged WAV duration (${mergedMetrics.durationSeconds}s) must include all chunks (>1.5s)`,
      );

      const manifestLine = postVoice.assets.manifest2d!.scenes[0].dialogue[0];
      assert.equal(
        manifestLine.audioFilePath,
        mergedWavPath,
        'manifest2d line.audioFilePath points to full merged WAV, not just chunk 1',
      );
      if (mergedWavPath) {
        try {
          fs.unlinkSync(mergedWavPath);
        } catch {
          // ignore
        }
      }
      for (const s of savedJob.segments) {
        if (s.wavPath && fs.existsSync(s.wavPath)) {
          fs.unlinkSync(s.wavPath);
        }
      }
    });

    await test('5. Environment ambient SFX mapping, real FFmpeg ambience mixing, boundary fades, and audio alignment validator', async () => {
      assert.equal(resolveEnvironmentAmbienceKind({ environmentType: 'forest', weather: 'rain' }, 'day'), 'rain_soft');
      assert.equal(resolveEnvironmentAmbienceKind({ environmentType: 'forest', weather: 'none' }, 'night'), 'night_crickets');
      assert.equal(resolveEnvironmentAmbienceKind({ environmentType: 'forest', weather: 'none' }, 'day'), 'forest_birds');
      assert.equal(resolveEnvironmentAmbienceKind({ environmentType: 'city', weather: 'none' }, 'day'), 'city_hum');
      assert.equal(resolveEnvironmentAmbienceKind({ environmentType: 'classroom', kind: 'indoor' }, 'day'), 'room_tone');

      const ambPath = path.join(tmpRoot, 'rain_amb.wav');
      await generateProceduralAmbienceBed(ambPath, 1.5, 'rain_soft', 0.05);
      const ambMetrics = inspectWavFile(ambPath);
      assert.ok(ambMetrics.durationSeconds >= 1.45);
      assert.ok(ambMetrics.rmsAmplitude > 0.001);

      const seg1 = path.join(tmpRoot, 'c1.wav');
      const seg2 = path.join(tmpRoot, 'c2.wav');
      const merged = path.join(tmpRoot, 'c_merged.wav');
      fs.writeFileSync(seg1, makeWavBuffer(0.45, 24000, 0.5, 300));
      fs.writeFileSync(seg2, makeWavBuffer(0.55, 24000, 0.5, 420));
      const concatMetrics = await concatenateWavSegments({
        segments: [
          { wavPath: seg1, pauseAfterMs: 220 },
          { wavPath: seg2, pauseAfterMs: 0 },
        ],
        outputWavPath: merged,
      });
      assert.ok(concatMetrics.durationSeconds >= 1.15, `Concat duration=${concatMetrics.durationSeconds}`);

      const sceneMixOut = path.join(tmpRoot, 'scene_env_mix.wav');
      const mixMetrics = await mixSceneAudioTrack({
        workDir: path.join(tmpRoot, 'env_mix_work'),
        outputWavPath: sceneMixOut,
        sceneDurationSeconds: 3.0,
        musicMood: 'calm',
        sfxCues: [{ tag: 'thunder', startOffsetSeconds: 0.4, volume: 0.35 }],
        dialogueClips: [{ filePath: merged, startOffsetSeconds: 0.8 }],
        environmentAmbience: {
          envSpec: { environmentType: 'forest', weather: 'rain', weatherIntensity: 0.7 },
          timeOfDay: 'night',
        },
        boundaryFadeSeconds: 0.025,
      });
      assert.equal(mixMetrics.clippedSamples, 0);
      assert.equal(mixMetrics.sampleRate, 48000);
      assert.ok(Math.abs(mixMetrics.durationSeconds - 3.0) <= 0.03);

      const goodAlign = validateSceneAudioAlignment({
        sceneId: 'sc1',
        plannedDurationSeconds: 3.0,
        dialogueClips: [{ filePath: merged, startOffsetSeconds: 0.8 }],
        mixedMetrics: mixMetrics,
      });
      assert.equal(goodAlign.valid, true);
      assert.equal(goodAlign.missingDialogueFiles, 0);

      const badAlign = validateSceneAudioAlignment({
        sceneId: 'sc1',
        plannedDurationSeconds: 3.0,
        dialogueClips: [{ filePath: path.join(tmpRoot, 'missing_file.wav'), startOffsetSeconds: 0.5 }],
        mixedMetrics: mixMetrics,
      });
      assert.equal(badAlign.valid, false);
      assert.equal(badAlign.missingDialogueFiles, 1);
    });

    await test('6. worker/render_episode.sh passes bash -n syntax validation after Phase 4 changes', async () => {
      await execFileAsync('bash', ['-n', 'worker/render_episode.sh']);
    });

    console.log(`\nALL ${passed} PHASE 4 VOICE AUTOMATION TESTS PASSED.`);
  } finally {
    if (savedAllowLocal === undefined) delete process.env.VOICE_ALLOW_LOCALHOST_WORKERS;
    else process.env.VOICE_ALLOW_LOCALHOST_WORKERS = savedAllowLocal;
    if (savedKaggleUrl === undefined) delete process.env.VOICE_KAGGLE_WORKER_URL;
    else process.env.VOICE_KAGGLE_WORKER_URL = savedKaggleUrl;
    if (savedKaggleTok === undefined) delete process.env.VOICE_KAGGLE_WORKER_TOKEN;
    else process.env.VOICE_KAGGLE_WORKER_TOKEN = savedKaggleTok;
    if (savedColabUrl === undefined) delete process.env.VOICE_COLAB_WORKER_URL;
    else process.env.VOICE_COLAB_WORKER_URL = savedColabUrl;
    if (savedColabTok === undefined) delete process.env.VOICE_COLAB_WORKER_TOKEN;
    else process.env.VOICE_COLAB_WORKER_TOKEN = savedColabTok;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FAIL:', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
