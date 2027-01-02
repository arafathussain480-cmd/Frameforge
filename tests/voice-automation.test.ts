import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { runMithiDiagnostic } from '../scripts/voice/diagnose-mithi.ts';
import { createApp } from '../server.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import {
  SmartCpuGpuManager,
  probeLocalMithiCpuEnvironment,
  validateWorkerUrl,
} from '../server/engines/voice/gpuManager.ts';
import { MithiTinyProvider, MithiV2FlashProvider } from '../server/engines/voice/providers.ts';
import { VoiceAutomationStore } from '../server/engines/voice/voiceStore.ts';
import { segmentDialogueText } from '../server/engines/voiceLanguage.ts';
import {
  VoiceAutomationManager,
  buildTimedEpisodeVoiceWav,
  computeVoiceSegmentCacheKey,
} from '../server/engines/voice/voiceManager.ts';
import type {
  VoiceSynthesisProvider,
  VoiceWorkerHealth,
} from '../server/engines/voice/types.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

function makeTestWavBuffer(durationSeconds = 0.6, sampleRate = 24000, amplitude = 0.3): Buffer {
  const numSamples = Math.max(1200, Math.round(durationSeconds * sampleRate));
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
    const val = Math.round(Math.sin((2 * Math.PI * 330 * i) / sampleRate) * amplitude * 32767);
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-voice-auto-'));
  const origAllowLocal = process.env.VOICE_ALLOW_LOCALHOST_WORKERS;
  const origKaggleUrl = process.env.VOICE_KAGGLE_WORKER_URL;
  const origKaggleToken = process.env.VOICE_KAGGLE_WORKER_TOKEN;

  try {
    await test('1. Mithi-only registry: registers Mithi v2 Flash (bn-BD primary, 10 voices) and Mithi Tiny (en-US primary, 2 voices) with ZERO Gemini TTS', async () => {
      const localCheck = await probeLocalMithiCpuEnvironment();
      assert.equal(localCheck.available, false);
      assert.ok(localCheck.missingPrerequisites.length >= 1);

      const store = new VoiceAutomationStore({
        filePath: path.join(tmpDir, 'voice-store-1.json'),
        usePostgres: false,
      });
      const gpuMgr = new SmartCpuGpuManager();
      const mgr = new VoiceAutomationManager({ store, gpuManager: gpuMgr });
      const status = await mgr.getStatus();

      assert.equal(status.providers.find((p) => p.providerId === 'gemini-tts'), undefined);
      assert.equal(mgr.registry.get('gemini-tts'), undefined);
      assert.throws(() =>
        mgr.registerProvider({
          id: 'gemini-tts',
          displayName: 'Blocked',
          modelName: 'gemini-tts',
          license: { spdx: 'N/A', commercialUseAllowed: false, attributionRequired: false, notes: '' },
          requiresPaidCredits: false,
          freeTierOnly: true,
          supportedLanguages: ['en-US'],
          executionModes: ['cpu'],
          voices: [],
          mapVoiceId: () => 'x',
          getCapability: async () => {
            throw new Error('never');
          },
          synthesizeSegment: async () => {
            throw new Error('never');
          },
        }),
      );

      const flash = status.providers.find((p) => p.providerId === 'mithi-v2-flash');
      assert.ok(flash);
      assert.equal(flash.modelName, 'Oomni/mithi-v2-flash');
      assert.equal(flash.license.spdx, 'Apache-2.0');
      assert.equal(flash.evaluationStatus, 'not_evaluated');
      assert.equal(flash.requiresPaidCredits, false);
      assert.equal(flash.voices.length, 10);
      assert.deepEqual(flash.supportedLanguages, ['bn-BD', 'en-US']);

      const tiny = status.providers.find((p) => p.providerId === 'mithi-tiny');
      assert.ok(tiny);
      assert.equal(tiny.modelName, 'Oomni/mithi-tiny');
      assert.equal(tiny.license.spdx, 'Apache-2.0');
      assert.equal(tiny.evaluationStatus, 'not_evaluated');
      assert.equal(tiny.requiresPaidCredits, false);
      assert.equal(tiny.voices.map((v) => v.id).sort().join(','), 'charvi,satvik');
      assert.deepEqual(tiny.supportedLanguages, ['bn-BD', 'en-US']);

      assert.equal(status.settings.allowGeminiOptionalFallback, false);
      assert.equal(status.settings.allowCrossModelMithiFallback, true);
      assert.equal(status.quota.paidFallbackEnabled, false);
    });

    await test('2. SSRF validation blocks private hosts unless explicitly enabled for local/test worker', () => {
      delete process.env.VOICE_ALLOW_LOCALHOST_WORKERS;
      assert.equal(validateWorkerUrl('http://127.0.0.1:8099').ok, false);
      assert.equal(validateWorkerUrl('https://169.254.169.254/latest').ok, false);
      assert.equal(validateWorkerUrl('https://kaggle-worker.example.com').ok, true);
    });

    await test('3. Language-strict SmartCpuGpuManager routing: bn-BD -> mithi-v2-flash, en-US -> mithi-tiny, rejects gemini-tts & paid providers', async () => {
      const gpuMgr = new SmartCpuGpuManager();
      const store = new VoiceAutomationStore({
        filePath: path.join(tmpDir, 'voice-store-3.json'),
        usePostgres: false,
      });

      const workers: VoiceWorkerHealth[] = [
        {
          workerId: 'local-cpu-worker',
          type: 'local_cpu',
          displayName: 'Local CPU',
          device: 'cpu',
          configured: true,
          available: true,
          healthy: true,
          endpointHost: 'local-subprocess',
          gpuName: null,
          vramMb: null,
          freeQuotaRemainingMinutes: null,
          supportedProviders: ['mithi-v2-flash', 'mithi-tiny'],
          supportedLanguagesByProvider: {
            'mithi-v2-flash': ['bn-BD', 'en-US'],
            'mithi-tiny': ['bn-BD', 'en-US'],
          },
          lastCheckedAt: new Date().toISOString(),
          error: null,
          lifecycleNote: '',
        },
        {
          workerId: 'kaggle-gpu-worker',
          type: 'kaggle_gpu_notebook',
          displayName: 'Kaggle T4',
          device: 'gpu',
          configured: true,
          available: true,
          healthy: true,
          endpointHost: 'kaggle.example.com',
          gpuName: 'Tesla T4',
          vramMb: 15000,
          freeQuotaRemainingMinutes: 120,
          supportedProviders: ['mithi-v2-flash', 'mithi-tiny'],
          supportedLanguagesByProvider: {
            'mithi-v2-flash': ['bn-BD', 'en-US'],
            'mithi-tiny': ['bn-BD', 'en-US'],
          },
          lastCheckedAt: new Date().toISOString(),
          error: null,
          lifecycleNote: '',
        },
      ];

      const baseCaps = [
        {
          providerId: 'paid-voice-sim',
          displayName: 'Paid Voice',
          modelName: 'paid-1',
          license: { spdx: 'Commercial', commercialUseAllowed: true, attributionRequired: false, notes: '' },
          configured: true,
          available: true,
          requiresPaidCredits: true,
          freeTierOnly: false,
          executionModes: ['gpu' as const],
          supportedLanguages: ['en-US' as const, 'bn-BD' as const],
          voices: [],
          evaluationStatus: 'ready' as const,
          qualityBenchmark: {
            sampleCount: 1,
            lastEvaluatedAt: null,
            avgRealtimeFactor: 0.2,
            avgLatencyMs: 200,
            banglaSampleCount: 0,
            englishSampleCount: 1,
            humanListeningVerified: true,
            notes: '',
          },
          quota: {
            dailyMinuteLimit: 100,
            monthlyMinuteLimit: 1000,
            dailyRequestLimit: 0,
            monthlyRequestLimit: 0,
            dailyMinutesUsed: 0,
            monthlyMinutesUsed: 0,
            dailyRequestsUsed: 0,
            monthlyRequestsUsed: 0,
            quotaVerified: true,
            resetsNote: '',
          },
          missingPrerequisites: [],
          notes: '',
        },
        await new MithiV2FlashProvider({ gpuManager: gpuMgr }).getCapability({
          dailyMinutesUsed: 0,
          monthlyMinutesUsed: 0,
          dailyRequestsUsed: 0,
          monthlyRequestsUsed: 0,
          dailyMinuteLimit: 15,
          monthlyMinuteLimit: 300,
          evaluationStatus: 'not_evaluated',
          qualityBenchmark: await store.getQualityBenchmarkSummary('mithi-v2-flash'),
          workers,
        }),
        await new MithiTinyProvider({ gpuManager: gpuMgr }).getCapability({
          dailyMinutesUsed: 0,
          monthlyMinutesUsed: 0,
          dailyRequestsUsed: 0,
          monthlyRequestsUsed: 0,
          dailyMinuteLimit: 15,
          monthlyMinuteLimit: 300,
          evaluationStatus: 'not_evaluated',
          qualityBenchmark: await store.getQualityBenchmarkSummary('mithi-tiny'),
          workers,
        }),
      ];

      // Bengali routes to Mithi v2 Flash on CPU by default.
      const bnPlan = gpuMgr.selectExecutionPlan({
        settings: await store.getSettings(),
        capabilities: baseCaps,
        workers,
        language: 'bn-BD',
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 15,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(bnPlan.eligible, true);
      assert.equal(bnPlan.chosenProviderId, 'mithi-v2-flash');
      assert.equal(bnPlan.executionDevice, 'cpu');

      // English routes to Mithi Tiny on CPU by default.
      const enPlan = gpuMgr.selectExecutionPlan({
        settings: await store.getSettings(),
        capabilities: baseCaps,
        workers,
        language: 'en-US',
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 15,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(enPlan.eligible, true);
      assert.equal(enPlan.chosenProviderId, 'mithi-tiny');
      assert.equal(enPlan.executionDevice, 'cpu');

      // Prefer GPU routes Bengali to Mithi v2 Flash on Kaggle T4, English to Mithi Tiny on Kaggle T4.
      const gpuSettings = await store.updateSettings({ gpuPolicy: 'prefer_gpu_when_healthy' }, 'admin');
      const bnGpuPlan = gpuMgr.selectExecutionPlan({
        settings: gpuSettings,
        capabilities: baseCaps,
        workers,
        language: 'bn-BD',
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 15,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(bnGpuPlan.chosenProviderId, 'mithi-v2-flash');
      assert.equal(bnGpuPlan.executionDevice, 'gpu');
      assert.equal(bnGpuPlan.chosenWorker?.workerId, 'kaggle-gpu-worker');

      const enGpuPlan = gpuMgr.selectExecutionPlan({
        settings: gpuSettings,
        capabilities: baseCaps,
        workers,
        language: 'en-US',
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 15,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(enGpuPlan.chosenProviderId, 'mithi-tiny');
      assert.equal(enGpuPlan.executionDevice, 'gpu');

      // Explicit gemini-tts request is hard-blocked.
      const blockedGemini = gpuMgr.selectExecutionPlan({
        settings: gpuSettings,
        capabilities: baseCaps,
        workers,
        language: 'en-US',
        requestedProvider: 'gemini-tts',
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 15,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(blockedGemini.eligible, false);
      assert.match(blockedGemini.pauseReason ?? '', /Gemini TTS is permanently disabled/i);

      // Language-strict cross-model fallback: Bengali falls back to mithi-tiny ONLY when bn-BD is supported.
      const flashExcluded = gpuMgr.selectExecutionPlan({
        settings: gpuSettings,
        capabilities: baseCaps,
        workers,
        language: 'bn-BD',
        excludedProviderIds: new Set(['mithi-v2-flash']),
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 15,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(flashExcluded.eligible, true);
      assert.equal(flashExcluded.chosenProviderId, 'mithi-tiny');

      const englishOnlyTinyWorkers: VoiceWorkerHealth[] = workers.map((w) => ({
        ...w,
        supportedLanguagesByProvider: {
          'mithi-v2-flash': ['bn-BD'],
          'mithi-tiny': ['en-US'],
        },
      }));
      const refusedWrongLang = gpuMgr.selectExecutionPlan({
        settings: gpuSettings,
        capabilities: baseCaps,
        workers: englishOnlyTinyWorkers,
        language: 'bn-BD',
        excludedProviderIds: new Set(['mithi-v2-flash']),
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 15,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(refusedWrongLang.eligible, false);
      assert.match(refusedWrongLang.pauseReason ?? '', /Gemini TTS and paid fallbacks disabled/i);

      // Daily cap reached pauses without using paid-voice-sim.
      const exhausted = gpuMgr.selectExecutionPlan({
        settings: gpuSettings,
        capabilities: baseCaps,
        workers,
        language: 'en-US',
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 0,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(exhausted.eligible, false);
      assert.match(exhausted.pauseReason ?? '', /daily free voice minute cap/i);
    });

    await test('4. Dual-model mock HTTP Kaggle worker routes bn-BD -> mithi-v2-flash & en-US -> mithi-tiny, pauses cleanly on disconnect with ZERO Gemini fallback', async () => {
      const receivedRequests: Array<{ model: string; lang: string; voice: string }> = [];
      let failAfterCount = 99;
      const kaggleServer = http.createServer((req, res) => {
        if (req.headers.authorization !== 'Bearer secret-kaggle-token') {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
        if (req.url === '/health') {
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              ok: true,
              provider: 'mithi-v2-flash',
              cudaAvailable: true,
              gpuName: 'Tesla T4 (Mock)',
              vramMb: 15109,
              supportedProviders: ['mithi-v2-flash', 'mithi-tiny'],
              models: {
                'mithi-v2-flash': { ok: true, modelLoaded: true, modelRepo: 'Oomni/mithi-v2-flash', supportedLanguages: ['bn', 'en'], missingModelFiles: [] },
                'mithi-tiny': { ok: true, modelLoaded: true, modelRepo: 'Oomni/mithi-tiny', supportedLanguages: ['bn', 'en'], missingModelFiles: [] },
              },
            }),
          );
          return;
        }
        if (req.url === '/synthesize') {
          let raw = '';
          req.on('data', (chunk) => { raw += chunk; });
          req.on('end', () => {
            const body = JSON.parse(raw) as { model?: string; provider?: string; lang?: string; voice?: string };
            const modelId = body.model ?? body.provider ?? 'unknown';
            receivedRequests.push({ model: modelId, lang: body.lang ?? '', voice: body.voice ?? '' });
            if (receivedRequests.length > failAfterCount) {
              res.statusCode = 503;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: 'Kaggle GPU session disconnected mid-job' }));
              return;
            }
            const wav = makeTestWavBuffer(0.7, 24000, 0.35);
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                ok: true,
                provider: modelId,
                modelUsed: modelId === 'mithi-v2-flash' ? 'Oomni/mithi-v2-flash' : 'Oomni/mithi-tiny',
                audioBase64: wav.toString('base64'),
                durationSeconds: 0.7,
                elapsedMs: 95,
                deviceUsed: 'gpu',
                voiceUsed: body.voice ?? 'charvi',
                languageUsed: body.lang ?? 'en',
              }),
            );
          });
          return;
        }
        res.statusCode = 404;
        res.end();
      });

      await new Promise<void>((resolve) => kaggleServer.listen(0, '127.0.0.1', resolve));
      const port = (kaggleServer.address() as AddressInfo).port;

      try {
        process.env.VOICE_ALLOW_LOCALHOST_WORKERS = 'true';
        process.env.VOICE_KAGGLE_WORKER_URL = `http://127.0.0.1:${port}`;
        process.env.VOICE_KAGGLE_WORKER_TOKEN = 'secret-kaggle-token';

        const store = new VoiceAutomationStore({
          filePath: path.join(tmpDir, 'voice-store-4.json'),
          usePostgres: false,
        });
        await store.updateSettings({ gpuPolicy: 'prefer_gpu_when_healthy' }, 'admin');
        const mgr = new VoiceAutomationManager({ store, retryBaseMs: 10 });

        // 2D Cartoon Bengali -> MUST call mithi-v2-flash.
        const bnJob = await mgr.synthesizeEpisodeScript({
          episodeId: 'ep_bn_flash',
          mode: '2d_cartoon',
          language: 'bn-BD',
          idempotencyKey: 'ep_bn_flash:v1',
          cacheDir: path.join(tmpDir, 'cache-4-bn'),
          assembleEpisodeAudio: true,
          lines: [
            { lineId: 'l1', sceneId: 's1', speakerId: 'mina', characterName: 'Mina', requestedVoiceId: 'ahana', text: 'নমস্কার, আজ আমরা একটি সুন্দর গল্প শুনব।' },
          ],
        });
        assert.equal(bnJob.status, 'completed');
        assert.equal(bnJob.segments[0].providerUsed, 'mithi-v2-flash');
        assert.equal(bnJob.segments[0].modelUsed, 'Oomni/mithi-v2-flash');
        assert.equal(bnJob.segments[0].voiceId, 'ahana');
        assert.equal(receivedRequests[0].model, 'mithi-v2-flash');
        assert.equal(receivedRequests[0].lang, 'bn');
        assert.ok(bnJob.mixedEpisodeWavPath && fs.existsSync(bnJob.mixedEpisodeWavPath));

        // Realistic Cinematic English -> MUST call mithi-tiny.
        const enJob = await mgr.synthesizeEpisodeScript({
          episodeId: 'ep_en_tiny',
          mode: 'realistic_cinematic',
          language: 'en-US',
          idempotencyKey: 'ep_en_tiny:v1',
          cacheDir: path.join(tmpDir, 'cache-4-en'),
          assembleEpisodeAudio: true,
          lines: [
            { lineId: 'l1', sceneId: 's1', speakerId: 'narrator', characterName: 'Narrator', requestedVoiceId: 'satvik', isNarrator: true, text: 'The harbor lights reflected across the calm morning water.' },
          ],
        });
        assert.equal(enJob.status, 'completed');
        assert.equal(enJob.segments[0].providerUsed, 'mithi-tiny');
        assert.equal(enJob.segments[0].modelUsed, 'Oomni/mithi-tiny');
        assert.equal(enJob.segments[0].voiceId, 'satvik');
        assert.equal(receivedRequests[1].model, 'mithi-tiny');
        assert.equal(receivedRequests[1].lang, 'en');

        // Mid-job disconnect for bn-BD when Speechify fallback is also unavailable:
        // does NOT pause or expose Mithi errors; fails cleanly preserving segment 1 checkpoint.
        failAfterCount = 3; // Allow 1st segment of next job, fail on 2nd segment.
        const failedJob = await mgr.synthesizeEpisodeScript({
          episodeId: 'ep_disconnect_pause',
          mode: '2d_cartoon',
          language: 'bn-BD',
          idempotencyKey: 'ep_disconnect_pause:v1',
          cacheDir: path.join(tmpDir, 'cache-4-pause'),
          lines: [
            { lineId: 'l1', sceneId: 's1', speakerId: 'a', characterName: 'A', text: 'প্রথম বাক্য সফলভাবে সংরক্ষিত হবে।' },
            { lineId: 'l2', sceneId: 's2', speakerId: 'b', characterName: 'B', text: 'দ্বিতীয় বাক্যে সংযোগ বিচ্ছিন্ন হলে কাজ থামবে।' },
          ],
        });
        assert.equal(failedJob.status, 'failed');
        assert.equal(failedJob.pauseReason, null);
        assert.equal(failedJob.errorMessage, 'Voice generation failed. Please retry.');
        assert.equal(failedJob.completedSegments, 1);
        assert.equal(failedJob.segments[0].status, 'completed');
        assert.equal(failedJob.segments[0].providerUsed, 'mithi-v2-flash');
        assert.equal(failedJob.segments[1].status, 'failed');
        assert.ok(failedJob.segments[0].wavPath && fs.existsSync(failedJob.segments[0].wavPath));

        // Recover worker -> resume skips segment 1 and completes segment 2 only.
        failAfterCount = 99;
        const reqsBeforeResume = receivedRequests.length;
        const resumed = await mgr.resumeVoiceJob(failedJob.voiceJobId, {
          cacheDir: path.join(tmpDir, 'cache-4-pause'),
        });
        assert.ok(resumed);
        assert.equal(resumed.status, 'completed');
        assert.equal(resumed.completedSegments, 2);
        assert.equal(receivedRequests.length, reqsBeforeResume + 1, 'Segment 1 reused checkpoint without regenerating');
      } finally {
        await new Promise<void>((resolve) => kaggleServer.close(() => resolve()));
        delete process.env.VOICE_KAGGLE_WORKER_URL;
        delete process.env.VOICE_KAGGLE_WORKER_TOKEN;
      }
    });

    await test('5. Pause cleanly with preserved checkpoints when all providers become unavailable mid-job, then resume', async () => {
      const store = new VoiceAutomationStore({
        filePath: path.join(tmpDir, 'voice-store-5.json'),
        usePostgres: false,
      });
      let failAfterFirst = true;
      let calls = 0;

      const fakeOpenSourceProvider: VoiceSynthesisProvider = {
        id: 'fake-open-cpu',
        displayName: 'Test CPU Provider',
        modelName: 'test-cpu-1',
        license: { spdx: 'Apache-2.0', commercialUseAllowed: true, attributionRequired: false, notes: '' },
        requiresPaidCredits: false,
        freeTierOnly: true,
        supportedLanguages: ['en-US', 'bn-BD'],
        executionModes: ['cpu'],
        voices: [{ id: 'charvi', label: 'Charvi', gender: 'female', languages: ['en-US', 'bn-BD'] }],
        mapVoiceId: () => 'charvi',
        getCapability: async (ctx) => ({
          providerId: 'fake-open-cpu',
          displayName: 'Test CPU Provider',
          modelName: 'test-cpu-1',
          license: { spdx: 'Apache-2.0', commercialUseAllowed: true, attributionRequired: false, notes: '' },
          configured: true,
          available: !failAfterFirst || calls === 0,
          requiresPaidCredits: false,
          freeTierOnly: true,
          executionModes: ['cpu'],
          supportedLanguages: ['en-US', 'bn-BD'],
          voices: [{ id: 'charvi', label: 'Charvi', gender: 'female', languages: ['en-US', 'bn-BD'] }],
          evaluationStatus: ctx.evaluationStatus,
          qualityBenchmark: ctx.qualityBenchmark,
          quota: {
            dailyMinuteLimit: ctx.dailyMinuteLimit,
            monthlyMinuteLimit: ctx.monthlyMinuteLimit,
            dailyRequestLimit: 0,
            monthlyRequestLimit: 0,
            dailyMinutesUsed: ctx.dailyMinutesUsed,
            monthlyMinutesUsed: ctx.monthlyMinutesUsed,
            dailyRequestsUsed: ctx.dailyRequestsUsed,
            monthlyRequestsUsed: ctx.monthlyRequestsUsed,
            quotaVerified: true,
            resetsNote: '',
          },
          missingPrerequisites: [],
          notes: '',
        }),
        synthesizeSegment: async () => {
          calls += 1;
          return {
            wavBuffer: makeTestWavBuffer(0.7, 24000, 0.35),
            sampleRate: 24000,
            channels: 1,
            durationSeconds: 0.7,
            elapsedMs: 40,
            providerId: 'fake-open-cpu',
            modelUsed: 'test-cpu-1',
            voiceUsed: 'charvi',
            executionDevice: 'cpu',
            workerId: 'local-test',
          };
        },
      };

      const mgr = new VoiceAutomationManager({ store, retryBaseMs: 5 });
      await mgr.updateSettings({ allowCrossModelMithiFallback: false }, 'admin');
      mgr.registerProvider(fakeOpenSourceProvider);

      const splitCheck = segmentDialogueText(
        'Dr. Reed checked the 2.5 meter harbor gauge before dawn. Meanwhile the storm approached.',
        'en-US',
        65,
      );
      assert.equal(splitCheck.length, 2);
      assert.ok(splitCheck[0].includes('Dr. Reed checked the 2.5'));

      calls = 0;
      const pausedMulti = await mgr.synthesizeEpisodeScript({
        episodeId: 'ep_pause_resume_2',
        mode: 'realistic_cinematic',
        language: 'en-US',
        idempotencyKey: 'ep_pause_resume_2:v1',
        preferredProvider: 'fake-open-cpu',
        cacheDir: path.join(tmpDir, 'cache-5b'),
        lines: [
          { lineId: 'l1', sceneId: 's1', speakerId: 'a', characterName: 'A', text: 'First sentence finishes cleanly.' },
          { lineId: 'l2', sceneId: 's2', speakerId: 'b', characterName: 'B', text: 'Second sentence waits for worker recovery.' },
        ],
      });
      assert.equal(pausedMulti.status, 'paused');
      assert.equal(pausedMulti.completedSegments, 1);
      assert.equal(pausedMulti.segments[0].status, 'completed');
      assert.equal(pausedMulti.segments[1].status, 'paused');

      const callsBeforeResume = calls;
      failAfterFirst = false;
      const resumed = await mgr.resumeVoiceJob(pausedMulti.voiceJobId, {
        cacheDir: path.join(tmpDir, 'cache-5b'),
      });
      assert.ok(resumed);
      assert.equal(resumed.status, 'completed');
      assert.equal(resumed.completedSegments, 2);
      assert.equal(calls, callsBeforeResume + 1, 'Segment 1 reused checkpoint without regenerating');
    });

    await test('6. FFmpeg buildTimedEpisodeVoiceWav assembles real stereo 48kHz episode WAV & cache keys isolate Mithi models', async () => {
      const k1 = computeVoiceSegmentCacheKey({
        providerId: 'mithi-v2-flash',
        voiceId: 'charvi',
        language: 'bn-BD',
        emotion: 'normal',
        text: 'স্বাগতম',
      });
      const k2 = computeVoiceSegmentCacheKey({
        providerId: 'mithi-tiny',
        voiceId: 'charvi',
        language: 'bn-BD',
        emotion: 'normal',
        text: 'স্বাগতম',
      });
      assert.notEqual(k1, k2);

      const segPath = path.join(tmpDir, 'seg_mix.wav');
      fs.writeFileSync(segPath, makeTestWavBuffer(0.6, 24000, 0.3));
      const outPath = path.join(tmpDir, 'ep_mix.wav');
      const mixed = await buildTimedEpisodeVoiceWav({
        outputWavPath: outPath,
        totalDurationSeconds: 1.5,
        segments: [
          {
            segmentId: 's1',
            lineId: 'l1',
            sceneId: 'sc1',
            segmentIndex: 0,
            totalSegmentsForLine: 1,
            speakerId: 'narrator',
            characterName: 'Narrator',
            voiceId: 'charvi',
            language: 'en-US',
            emotion: 'narration',
            text: 'Welcome to FrameForge.',
            cacheKey: 'abc',
            status: 'completed',
            providerUsed: 'mithi-tiny',
            workerId: 'local-cpu-worker',
            executionDevice: 'cpu',
            modelUsed: 'Oomni/mithi-tiny',
            wavPath: segPath,
            durationSeconds: 0.6,
            elapsedGenerationMs: 50,
            pauseAfterMs: 300,
            startOffsetSeconds: 0.1,
            cached: false,
            retryCount: 0,
            error: null,
            updatedAt: new Date().toISOString(),
          },
        ],
      });
      assert.equal(mixed.ok, true, mixed.error ?? 'FFmpeg mix failed');
      assert.ok(mixed.durationSeconds >= 1.4);
    });

    await test('7. /api/voice/* and /api/tts/profiles enforce auth, CSRF, RBAC, Mithi-only metadata, and reject gemini-tts', async () => {
      const baseRepo = new FileRepository();
      const memUsers: Array<import('../server/types.ts').DashboardUser> = [];
      const memSessions: Array<import('../server/types.ts').StoredSession> = [];
      const repo: import('../server/db/repository.ts').StateRepository = Object.assign(
        Object.create(Object.getPrototypeOf(baseRepo)),
        baseRepo,
        {
          hasAnyAdminUser: async () => memUsers.some((u) => u.role === 'admin'),
          findUserByEmail: async (email: string) =>
            memUsers.find((u) => u.email.toLowerCase() === email.trim().toLowerCase()) ?? null,
          findUserById: async (id: string) => memUsers.find((u) => u.id === id) ?? null,
          listUsers: async () => [...memUsers],
          createUser: async (u: import('../server/types.ts').DashboardUser) => {
            memUsers.push(u);
            return u;
          },
          createSession: async (s: import('../server/types.ts').StoredSession) => {
            memSessions.push(s);
          },
          findSessionByTokenHash: async (hash: string) =>
            memSessions.find((s) => s.tokenHash === hash) ?? null,
          revokeSessionByTokenHash: async (hash: string) => {
            const idx = memSessions.findIndex((s) => s.tokenHash === hash);
            if (idx >= 0) memSessions.splice(idx, 1);
          },
          pruneExpiredSessions: async () => {},
          appendAuditLog: async () => {},
        },
      );
      const voiceMgr = new VoiceAutomationManager({
        store: new VoiceAutomationStore({
          filePath: path.join(tmpDir, 'api-voice.json'),
          usePostgres: false,
        }),
      });
      const app = createApp({ repoOverride: repo, voiceManagerOverride: voiceMgr });
      const srv = http.createServer(app);
      await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

      try {
        const unauth = await fetch(`${base}/api/voice/status`);
        assert.equal(unauth.status, 401);

        const setupRes = await fetch(`${base}/api/auth/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'admin@frameforge.local', password: 'StrongPassword123!' }),
        });
        assert.equal(setupRes.status, 201);
        const cookie = setupRes.headers.get('set-cookie')!.split(';')[0];
        const setupJson = (await setupRes.json()) as { csrfToken: string };

        // /api/tts/profiles reports Mithi-only architecture.
        const profilesRes = await fetch(`${base}/api/tts/profiles`, {
          headers: { Cookie: cookie },
        });
        assert.equal(profilesRes.status, 200);
        const profilesJson = (await profilesRes.json()) as {
          architecture: string;
          geminiTtsEnabled: boolean;
          providers: string[];
          models: { bengaliPrimary: string; englishPrimary: string };
        };
        assert.equal(profilesJson.architecture, 'mithi-only');
        assert.equal(profilesJson.geminiTtsEnabled, false);
        assert.deepEqual(profilesJson.providers, ['mithi-v2-flash', 'mithi-tiny']);
        assert.equal(profilesJson.models.bengaliPrimary, 'Oomni/mithi-v2-flash');
        assert.equal(profilesJson.models.englishPrimary, 'Oomni/mithi-tiny');

        // Reject gemini-tts in PATCH /api/voice/settings.
        const badGeminiPatch = await fetch(`${base}/api/voice/settings`, {
          method: 'PATCH',
          headers: {
            Cookie: cookie,
            'Content-Type': 'application/json',
            'X-CSRF-Token': setupJson.csrfToken,
          },
          body: JSON.stringify({ preferredProvider: 'gemini-tts' }),
        });
        assert.equal(badGeminiPatch.status, 400);

        const badGeminiFallback = await fetch(`${base}/api/voice/settings`, {
          method: 'PATCH',
          headers: {
            Cookie: cookie,
            'Content-Type': 'application/json',
            'X-CSRF-Token': setupJson.csrfToken,
          },
          body: JSON.stringify({ allowGeminiOptionalFallback: true }),
        });
        assert.equal(badGeminiFallback.status, 400);

        // Missing CSRF token rejected 403.
        const noCsrf = await fetch(`${base}/api/voice/settings`, {
          method: 'PATCH',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ preferredProvider: 'mithi-v2-flash' }),
        });
        assert.equal(noCsrf.status, 403);

        // Admin PATCH with CSRF succeeds for mithi-v2-flash.
        const adminPatch = await fetch(`${base}/api/voice/settings`, {
          method: 'PATCH',
          headers: {
            Cookie: cookie,
            'Content-Type': 'application/json',
            'X-CSRF-Token': setupJson.csrfToken,
          },
          body: JSON.stringify({
            preferredProvider: 'mithi-v2-flash',
            dailyFreeMinuteCap: 12,
          }),
        });
        assert.equal(adminPatch.status, 200);
        const updatedJson = (await adminPatch.json()) as {
          settings: { preferredProvider: string; dailyFreeMinuteCap: number; allowGeminiOptionalFallback: boolean };
        };
        assert.equal(updatedJson.settings.preferredProvider, 'mithi-v2-flash');
        assert.equal(updatedJson.settings.dailyFreeMinuteCap, 12);
        assert.equal(updatedJson.settings.allowGeminiOptionalFallback, false);

        // Operator can switch provider but cannot alter quota caps (403).
        const opCreate = await fetch(`${base}/api/auth/users`, {
          method: 'POST',
          headers: {
            Cookie: cookie,
            'Content-Type': 'application/json',
            'X-CSRF-Token': setupJson.csrfToken,
          },
          body: JSON.stringify({
            email: 'operator@frameforge.local',
            password: 'OperatorPassword123!',
            role: 'operator',
          }),
        });
        assert.equal(opCreate.status, 201);

        const opLogin = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'operator@frameforge.local', password: 'OperatorPassword123!' }),
        });
        assert.equal(opLogin.status, 200);
        const opCookie = opLogin.headers.get('set-cookie')!.split(';')[0];
        const opJson = (await opLogin.json()) as { csrfToken: string };

        const opAllowedRes = await fetch(`${base}/api/voice/settings`, {
          method: 'PATCH',
          headers: {
            Cookie: opCookie,
            'Content-Type': 'application/json',
            'X-CSRF-Token': opJson.csrfToken,
          },
          body: JSON.stringify({ preferredProvider: 'auto' }),
        });
        assert.equal(opAllowedRes.status, 200);

        const opCapRes = await fetch(`${base}/api/voice/settings`, {
          method: 'PATCH',
          headers: {
            Cookie: opCookie,
            'Content-Type': 'application/json',
            'X-CSRF-Token': opJson.csrfToken,
          },
          body: JSON.stringify({ dailyFreeMinuteCap: 50 }),
        });
        assert.equal(opCapRes.status, 403);
      } finally {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    });

    await test('8. Dual-model Python worker checks: check-only reports both models, validates voices per model, and rejects gemini-tts', async () => {
      const checkDiag = await runMithiDiagnostic({ checkOnly: true });
      assert.equal(checkDiag.ok, false);
      assert.equal(checkDiag.modelRepo, 'Oomni/mithi-tiny');
      assert.equal(checkDiag.license, 'Apache-2.0');
      assert.equal(checkDiag.evaluationStatus, 'not_evaluated');
      const env = checkDiag.environment as {
        missingModelFiles?: string[];
        missingDependencies?: string[];
        supportedVoices?: string[];
        supportedLanguages?: string[];
        models?: Record<string, { modelRepo: string; supportedVoices: string[]; primaryForLanguage: string }>;
      };
      assert.ok(Array.isArray(env.missingModelFiles));
      assert.ok(env.missingModelFiles!.includes('config.json'));
      assert.ok(env.missingModelFiles!.includes('chars.json'));
      assert.ok(env.missingModelFiles!.includes('decoder.safetensors'));
      assert.ok(Array.isArray(env.missingDependencies));
      assert.ok(env.missingDependencies!.includes('spacy_model:en_core_web_sm'));
      assert.deepEqual(env.supportedVoices, ['charvi', 'satvik']);
      assert.deepEqual(env.supportedLanguages, ['bn', 'en']);
      assert.ok(env.models?.['mithi-v2-flash']);
      assert.equal(env.models!['mithi-v2-flash'].modelRepo, 'Oomni/mithi-v2-flash');
      assert.equal(env.models!['mithi-v2-flash'].primaryForLanguage, 'bn');
      assert.equal(env.models!['mithi-v2-flash'].supportedVoices.length, 10);
      assert.equal(env.models!['mithi-tiny'].primaryForLanguage, 'en');

      const flashDiag = await runMithiDiagnostic({ checkOnly: true, model: 'mithi-v2-flash' });
      assert.equal(flashDiag.ok, false);
      assert.equal(flashDiag.provider, 'mithi-v2-flash');
      assert.equal(flashDiag.modelRepo, 'Oomni/mithi-v2-flash');

      // Download fails explicitly when huggingface_hub is missing.
      const dlRes = spawnSync(
        'python3',
        ['scripts/voice/mithi_worker.py', '--download-model', '--model', 'mithi-v2-flash', '--model-dir', path.join(tmpDir, 'dl-model')],
        { encoding: 'utf-8' },
      );
      assert.notEqual(dlRes.status, 0);
      assert.match(dlRes.stderr, /huggingface_hub/i);

      // Python worker rejects gemini-tts, unsupported languages, and model-mismatched voices.
      const badGeminiPy = spawnSync(
        'python3',
        ['-c', 'import sys; sys.path.insert(0, "scripts/voice"); import mithi_worker as w; w._normalize_model_id("gemini-tts")'],
        { encoding: 'utf-8' },
      );
      assert.notEqual(badGeminiPy.status, 0);
      assert.match(badGeminiPy.stderr, /Gemini TTS is permanently disabled/i);

      const badLangPy = spawnSync(
        'python3',
        ['-c', 'import sys; sys.path.insert(0, "scripts/voice"); import mithi_worker as w; w._normalize_language("fr")'],
        { encoding: 'utf-8' },
      );
      assert.notEqual(badLangPy.status, 0);
      assert.match(badLangPy.stderr, /Unsupported language/i);

      const flashVoiceOk = spawnSync(
        'python3',
        ['-c', 'import sys; sys.path.insert(0, "scripts/voice"); import mithi_worker as w; print(w._normalize_voice("anirban", "mithi-v2-flash"))'],
        { encoding: 'utf-8' },
      );
      assert.equal(flashVoiceOk.status, 0);
      assert.equal(flashVoiceOk.stdout.trim(), 'anirban');

      const tinyRejectsFlashOnlyVoice = spawnSync(
        'python3',
        ['-c', 'import sys; sys.path.insert(0, "scripts/voice"); import mithi_worker as w; w._normalize_voice("anirban", "mithi-tiny")'],
        { encoding: 'utf-8' },
      );
      assert.notEqual(tinyRejectsFlashOnlyVoice.status, 0);
      assert.match(tinyRejectsFlashOnlyVoice.stderr, /Unsupported voice/i);

      const prov = new MithiV2FlashProvider({ gpuManager: new SmartCpuGpuManager() });
      await assert.rejects(
        () =>
          prov.synthesizeSegment({
            segment: {
              segmentId: 'seg_bad_lang',
              lineId: 'l1',
              sceneId: 's1',
              segmentIndex: 0,
              totalSegmentsForLine: 1,
              speakerId: 's1',
              characterName: 'Test',
              requestedVoiceId: 'charvi',
              isNarrator: false,
              language: 'fr-FR' as unknown as 'en-US',
              emotion: 'normal',
              text: 'Bonjour',
              pauseAfterMs: 250,
            },
            worker: null,
            preferredDevice: 'cpu',
          }),
        /Unsupported language/i,
      );
    });

    await test('9. Health payload & backend parser accurately report unloaded models, stale supportedProviders, and redacted bn-BD diagnostics', async () => {
      // 9a. Python _build_health_payload must return ok=False and empty supportedProviders when load failed.
      const pyFailedLoad = spawnSync(
        'python3',
        [
          '-c',
          [
            'import json, sys',
            'sys.path.insert(0, "scripts/voice")',
            'import mithi_worker as w',
            'orig = w._inspect_environment',
            'def fake_inspect(*args, **kwargs):',
            '    return {"ok": True, "deviceUsed": "cuda", "supportedProviders": ["mithi-v2-flash", "mithi-tiny"], "models": {"mithi-v2-flash": {"ok": True, "modelRepo": "Oomni/mithi-v2-flash", "supportedLanguages": ["bn", "en"]}, "mithi-tiny": {"ok": True, "modelRepo": "Oomni/mithi-tiny", "supportedLanguages": ["bn", "en"]}}}',
            'w._inspect_environment = fake_inspect',
            'pool = {"mithi-v2-flash": {"instance": None, "error": "CUDA OOM"}, "mithi-tiny": {"instance": None, "error": "missing"}}',
            'r_none = w._build_health_payload({}, "cuda", pool)',
            'pool["mithi-v2-flash"]["instance"] = object()',
            'pool["mithi-v2-flash"]["error"] = None',
            'r_flash = w._build_health_payload({}, "cuda", pool)',
            'w._inspect_environment = orig',
            'print(json.dumps({"none": r_none, "flash": r_flash}))',
          ].join('\n'),
        ],
        { encoding: 'utf-8' },
      );
      assert.equal(pyFailedLoad.status, 0, pyFailedLoad.stderr);
      const pyHealth = JSON.parse(pyFailedLoad.stdout) as {
        none: { ok: boolean; modelLoaded: boolean; supportedProviders: string[]; loadError: string; models: Record<string, { ok: boolean }> };
        flash: { ok: boolean; modelLoaded: boolean; supportedProviders: string[]; provider: string; models: Record<string, { ok: boolean }> };
      };
      assert.equal(pyHealth.none.ok, false);
      assert.equal(pyHealth.none.modelLoaded, false);
      assert.deepEqual(pyHealth.none.supportedProviders, []);
      assert.equal(pyHealth.none.models['mithi-v2-flash'].ok, false);
      assert.match(pyHealth.none.loadError, /CUDA OOM/);

      assert.equal(pyHealth.flash.ok, true);
      assert.equal(pyHealth.flash.modelLoaded, true);
      assert.deepEqual(pyHealth.flash.supportedProviders, ['mithi-v2-flash']);
      assert.equal(pyHealth.flash.provider, 'mithi-v2-flash');
      assert.equal(pyHealth.flash.models['mithi-v2-flash'].ok, true);
      assert.equal(pyHealth.flash.models['mithi-tiny'].ok, false);

      // 9b. Backend rejects HTTP 200 with modelLoaded=false or stale unloaded models, and surfaces redacted loadError.
      process.env.VOICE_ALLOW_LOCALHOST_WORKERS = 'true';
      process.env.VOICE_KAGGLE_WORKER_URL = 'https://kaggle-mock.example.com';
      process.env.VOICE_KAGGLE_WORKER_TOKEN = 'secret-token-value';
      const offlineLocal = async () => ({
        available: false,
        healthy: false,
        device: 'cpu' as const,
        gpuName: null,
        vramMb: null,
        supportedProviders: [],
        missingPrerequisites: ['torch'],
        error: 'Local Mithi CPU prerequisites incomplete (python:torch)',
      });

      const mgrUnloaded = new SmartCpuGpuManager({
        localProbe: offlineLocal,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              ok: true,
              modelLoaded: false,
              supportedProviders: ['mithi-v2-flash'],
              loadError: 'mithi-v2-flash failed with Bearer super-secret-token',
              models: {
                'mithi-v2-flash': { ok: true, modelLoaded: false, modelRepo: 'Oomni/mithi-v2-flash', supportedLanguages: ['bn', 'en'], loadError: 'CUDA out of memory' },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      });
      const unloadedWorkers = await mgrUnloaded.probeAllWorkers();
      const kaggleUnloaded = unloadedWorkers.find((w) => w.workerId === 'kaggle-gpu-worker');
      assert.ok(kaggleUnloaded);
      assert.equal(kaggleUnloaded.healthy, false);
      assert.equal(kaggleUnloaded.available, false);
      assert.deepEqual(kaggleUnloaded.supportedProviders, []);
      assert.match(kaggleUnloaded.error ?? '', /mithi-v2-flash failed/);
      assert.ok(!(kaggleUnloaded.error ?? '').includes('super-secret-token'));
      assert.match(kaggleUnloaded.error ?? '', /Bearer \[REDACTED\]/);

      const store = new VoiceAutomationStore({
        filePath: path.join(tmpDir, 'voice-store-9.json'),
        usePostgres: false,
      });
      const flashCap = await new MithiV2FlashProvider({ gpuManager: mgrUnloaded }).getCapability({
        dailyMinutesUsed: 0,
        monthlyMinutesUsed: 0,
        dailyRequestsUsed: 0,
        monthlyRequestsUsed: 0,
        dailyMinuteLimit: 15,
        monthlyMinuteLimit: 300,
        evaluationStatus: 'not_evaluated',
        qualityBenchmark: await store.getQualityBenchmarkSummary('mithi-v2-flash'),
        workers: unloadedWorkers,
      });
      const blockedPlan = mgrUnloaded.selectExecutionPlan({
        settings: await store.getSettings(),
        capabilities: [flashCap],
        workers: unloadedWorkers,
        language: 'bn-BD',
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 15,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(blockedPlan.eligible, false);
      assert.match(blockedPlan.pauseReason ?? '', /^No eligible Mithi voice model \(mithi-v2-flash or mithi-tiny\) is currently healthy for bn-BD\./);
      assert.match(blockedPlan.pauseReason ?? '', /Gemini TTS and paid fallbacks disabled/i);
      assert.match(blockedPlan.pauseReason ?? '', /Diagnostics:.*kaggle-gpu-worker:/);
      assert.ok(!(blockedPlan.pauseReason ?? '').includes('super-secret-token'));

      // 9c. Backend accepts worker when ONLY mithi-v2-flash is loaded and routes bn-BD to it.
      const mgrFlashOnly = new SmartCpuGpuManager({
        localProbe: offlineLocal,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              ok: true,
              modelLoaded: true,
              cudaAvailable: true,
              supportedProviders: ['mithi-v2-flash', 'mithi-tiny'],
              models: {
                'mithi-v2-flash': { ok: true, modelLoaded: true, modelRepo: 'Oomni/mithi-v2-flash', supportedLanguages: ['bn', 'en'] },
                'mithi-tiny': { ok: false, modelLoaded: false, modelRepo: 'Oomni/mithi-tiny', supportedLanguages: ['bn', 'en'], loadError: 'not loaded' },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      });
      const flashWorkers = await mgrFlashOnly.probeAllWorkers();
      const kaggleFlash = flashWorkers.find((w) => w.workerId === 'kaggle-gpu-worker');
      assert.ok(kaggleFlash);
      assert.equal(kaggleFlash.healthy, true);
      assert.deepEqual(kaggleFlash.supportedProviders, ['mithi-v2-flash']);

      const flashOnlySettings = await store.updateSettings({ gpuPolicy: 'prefer_gpu_when_healthy' }, 'admin');
      const flashCapHealthy = await new MithiV2FlashProvider({ gpuManager: mgrFlashOnly }).getCapability({
        dailyMinutesUsed: 0,
        monthlyMinutesUsed: 0,
        dailyRequestsUsed: 0,
        monthlyRequestsUsed: 0,
        dailyMinuteLimit: 15,
        monthlyMinuteLimit: 300,
        evaluationStatus: 'not_evaluated',
        qualityBenchmark: await store.getQualityBenchmarkSummary('mithi-v2-flash'),
        workers: flashWorkers,
      });
      const bnReadyPlan = mgrFlashOnly.selectExecutionPlan({
        settings: flashOnlySettings,
        capabilities: [flashCapHealthy],
        workers: flashWorkers,
        language: 'bn-BD',
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 15,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(bnReadyPlan.eligible, true);
      assert.equal(bnReadyPlan.chosenProviderId, 'mithi-v2-flash');
      assert.equal(bnReadyPlan.executionDevice, 'gpu');

      delete process.env.VOICE_KAGGLE_WORKER_URL;
      delete process.env.VOICE_KAGGLE_WORKER_TOKEN;
    });

    console.log(`\nResults: ${passed} passed`);
  } finally {
    if (origAllowLocal === undefined) delete process.env.VOICE_ALLOW_LOCALHOST_WORKERS;
    else process.env.VOICE_ALLOW_LOCALHOST_WORKERS = origAllowLocal;
    if (origKaggleUrl === undefined) delete process.env.VOICE_KAGGLE_WORKER_URL;
    else process.env.VOICE_KAGGLE_WORKER_URL = origKaggleUrl;
    if (origKaggleToken === undefined) delete process.env.VOICE_KAGGLE_WORKER_TOKEN;
    else process.env.VOICE_KAGGLE_WORKER_TOKEN = origKaggleToken;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
