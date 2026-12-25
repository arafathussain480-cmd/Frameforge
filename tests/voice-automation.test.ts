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
import { MithiTinyProvider } from '../server/engines/voice/providers.ts';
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
    await test('1. Mithi Tiny honesty & license: reports Apache-2.0, unverified evaluationStatus, and real missing deps locally', async () => {
      const localCheck = await probeLocalMithiCpuEnvironment();
      // Local AI Studio container intentionally lacks PyTorch / Oomni/mithi-tiny weights.
      assert.equal(localCheck.available, false);
      assert.ok(localCheck.missingPrerequisites.length >= 1);

      const store = new VoiceAutomationStore({
        filePath: path.join(tmpDir, 'voice-store-1.json'),
        usePostgres: false,
      });
      const gpuMgr = new SmartCpuGpuManager();
      const mgr = new VoiceAutomationManager({ store, gpuManager: gpuMgr });
      const status = await mgr.getStatus();

      const mithi = status.providers.find((p) => p.providerId === 'mithi-tiny');
      assert.ok(mithi);
      assert.equal(mithi.license.spdx, 'Apache-2.0');
      assert.equal(mithi.license.commercialUseAllowed, true);
      assert.equal(mithi.evaluationStatus, 'not_evaluated');
      assert.equal(mithi.requiresPaidCredits, false);
      assert.equal(mithi.voices.map((v) => v.id).sort().join(','), 'charvi,satvik');
      assert.deepEqual(mithi.supportedLanguages, ['bn-BD', 'en-US']);
      assert.equal(status.quota.paidFallbackEnabled, false);
    });

    await test('2. SSRF validation blocks private hosts unless explicitly enabled for local/test worker', () => {
      delete process.env.VOICE_ALLOW_LOCALHOST_WORKERS;
      assert.equal(validateWorkerUrl('http://127.0.0.1:8099').ok, false);
      assert.equal(validateWorkerUrl('https://169.254.169.254/latest').ok, false);
      assert.equal(validateWorkerUrl('https://kaggle-worker.example.com').ok, true);
    });

    await test('3. SmartCpuGpuManager prefers CPU for Mithi Tiny by default, respects GPU policy when healthy, and blocks paid providers', async () => {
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
          supportedProviders: ['mithi-tiny'],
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
          supportedProviders: ['mithi-tiny'],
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
          supportedLanguages: ['en-US' as const],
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

      // Default policy keeps Mithi Tiny on CPU.
      const cpuFirst = gpuMgr.selectExecutionPlan({
        settings: await store.getSettings(),
        capabilities: baseCaps,
        workers,
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 15,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(cpuFirst.eligible, true);
      assert.equal(cpuFirst.chosenProviderId, 'mithi-tiny');
      assert.equal(cpuFirst.executionDevice, 'cpu');

      // Prefer GPU when healthy routes to Kaggle T4.
      const gpuPolicySettings = await store.updateSettings({ gpuPolicy: 'prefer_gpu_when_healthy' }, 'admin');
      const gpuPlan = gpuMgr.selectExecutionPlan({
        settings: gpuPolicySettings,
        capabilities: baseCaps,
        workers,
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 15,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(gpuPlan.eligible, true);
      assert.equal(gpuPlan.chosenProviderId, 'mithi-tiny');
      assert.equal(gpuPlan.executionDevice, 'gpu');
      assert.equal(gpuPlan.chosenWorker?.workerId, 'kaggle-gpu-worker');

      // Daily cap reached pauses without using paid-voice-sim.
      const exhausted = gpuMgr.selectExecutionPlan({
        settings: gpuPolicySettings,
        capabilities: baseCaps,
        workers,
        estimatedAudioSeconds: 5,
        quotaRemainingDailyMinutes: 0,
        quotaRemainingMonthlyMinutes: 300,
      });
      assert.equal(exhausted.eligible, false);
      assert.match(exhausted.pauseReason ?? '', /daily free voice minute cap/i);
    });

    await test('4. Mock HTTP Kaggle GPU worker -> falls back mid-job to CPU worker without re-synthesizing checkpointed segment', async () => {
      let kaggleCalls = 0;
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
              provider: 'mithi-tiny',
              cudaAvailable: true,
              gpuName: 'Tesla T4 (Mock)',
              vramMb: 15109,
              supportedProviders: ['mithi-tiny'],
            }),
          );
          return;
        }
        if (req.url === '/synthesize') {
          kaggleCalls += 1;
          // Succeed on first segment, then simulate GPU session disconnect/crash on second segment!
          if (kaggleCalls === 1) {
            const wav = makeTestWavBuffer(0.75, 24000, 0.35);
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                ok: true,
                audioBase64: wav.toString('base64'),
                durationSeconds: 0.75,
                elapsedMs: 120,
                deviceUsed: 'gpu',
              }),
            );
          } else {
            res.statusCode = 503;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: 'Kaggle GPU session disconnected mid-job' }));
          }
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

        let geminiFallbackCalls = 0;
        const mgr = new VoiceAutomationManager({
          store,
          retryBaseMs: 10,
          geminiSynthesizer: async (line) => {
            geminiFallbackCalls += 1;
            return {
              lineId: line.id,
              wavBuffer: makeTestWavBuffer(0.65, 24000, 0.3),
              durationSeconds: 0.65,
              rmsEnvelope: [0.25],
              modelUsed: 'gemini-3.8-flash-lite-tts',
            };
          },
        });

        const job = await mgr.synthesizeEpisodeScript({
          episodeId: 'ep_fallback_1',
          mode: '2d_cartoon',
          language: 'bn-BD',
          idempotencyKey: 'ep_fallback_1:voice',
          cacheDir: path.join(tmpDir, 'cache-4'),
          assembleEpisodeAudio: true,
          lines: [
            {
              lineId: 'l1',
              sceneId: 's1',
              speakerId: 'mina',
              characterName: 'Mina',
              requestedVoiceId: 'Kore',
              text: 'প্রথম বাক্যটি খুব সুন্দর।',
              startOffsetSeconds: 0,
            },
            {
              lineId: 'l2',
              sceneId: 's1',
              speakerId: 'narrator',
              characterName: 'Narrator',
              requestedVoiceId: 'Charon',
              isNarrator: true,
              text: 'দ্বিতীয় বাক্যে জিপিইউ ডিসকানেক্ট হলেও সিপিইউ ফলব্যাক কাজ করবে।',
              startOffsetSeconds: 1.0,
            },
          ],
        });

        assert.equal(job.status, 'completed');
        assert.equal(job.completedSegments, 2);
        assert.equal(kaggleCalls, 3);
        assert.equal(geminiFallbackCalls, 1);
        assert.equal(job.segments[0].executionDevice, 'gpu');
        assert.equal(job.segments[0].providerUsed, 'mithi-tiny');
        assert.equal(job.segments[1].executionDevice, 'cpu');
        assert.equal(job.segments[1].providerUsed, 'gemini-tts');
        assert.ok(job.mixedEpisodeWavPath && fs.existsSync(job.mixedEpisodeWavPath));

        // Deterministic cache + idempotency check: second call must NEVER re-invoke Kaggle or Gemini!
        const replay = await mgr.synthesizeEpisodeScript({
          episodeId: 'ep_fallback_1',
          mode: '2d_cartoon',
          language: 'bn-BD',
          idempotencyKey: 'ep_fallback_1:voice',
          cacheDir: path.join(tmpDir, 'cache-4'),
          lines: [
            {
              lineId: 'l1',
              sceneId: 's1',
              speakerId: 'mina',
              characterName: 'Mina',
              requestedVoiceId: 'Kore',
              text: 'প্রথম বাক্যটি খুব সুন্দর।',
            },
          ],
        });
        assert.equal(replay.voiceJobId, job.voiceJobId);
        assert.equal(kaggleCalls, 3);
        assert.equal(geminiFallbackCalls, 1);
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
      await mgr.updateSettings({ allowGeminiOptionalFallback: false }, 'admin');
      mgr.registerProvider(fakeOpenSourceProvider);

      const pausedJob = await mgr.synthesizeEpisodeScript({
        episodeId: 'ep_pause_resume',
        mode: 'realistic_cinematic',
        language: 'en-US',
        idempotencyKey: 'ep_pause_resume:v1',
        preferredProvider: 'fake-open-cpu',
        cacheDir: path.join(tmpDir, 'cache-5'),
        lines: [
          {
            lineId: 'l1',
            sceneId: 's1',
            speakerId: 'narrator',
            characterName: 'Narrator',
            text: 'Dr. Reed checked the 2.5 meter harbor gauge before dawn. Meanwhile the storm approached.',
          },
        ],
      });

      // Sentence boundary splitting keeps "Dr." and "2.5" intact!
      const splitCheck = segmentDialogueText(
        'Dr. Reed checked the 2.5 meter harbor gauge before dawn. Meanwhile the storm approached.',
        'en-US',
        65,
      );
      assert.equal(splitCheck.length, 2);
      assert.ok(splitCheck[0].includes('Dr. Reed checked the 2.5'));
      assert.equal(pausedJob.totalSegments, 1);
      assert.equal(pausedJob.status, 'completed');

      // Force multi-segment pause test with fresh provider call counter:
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

      // Recover provider -> resume from checkpoint -> segment 1 MUST NOT regenerate!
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

    await test('6. FFmpeg buildTimedEpisodeVoiceWav assembles real stereo 48kHz episode WAV & cache keys isolate provider/language', async () => {
      const k1 = computeVoiceSegmentCacheKey({
        providerId: 'mithi-tiny',
        voiceId: 'charvi',
        language: 'bn-BD',
        emotion: 'normal',
        text: 'স্বাগতম',
      });
      const k2 = computeVoiceSegmentCacheKey({
        providerId: 'gemini-tts',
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

    await test('7. /api/voice/* endpoints enforce auth, CSRF, and admin RBAC on quota cap updates', async () => {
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
        // Unauthenticated fails 401.
        const unauth = await fetch(`${base}/api/voice/status`);
        assert.equal(unauth.status, 401);

        // Setup initial admin.
        const setupRes = await fetch(`${base}/api/auth/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'admin@frameforge.local', password: 'StrongPassword123!' }),
        });
        assert.equal(setupRes.status, 201);
        const cookie = setupRes.headers.get('set-cookie')!.split(';')[0];
        const setupJson = (await setupRes.json()) as { csrfToken: string };

        // Authenticated GET /api/voice/status works.
        const statusRes = await fetch(`${base}/api/voice/status`, {
          headers: { Cookie: cookie },
        });
        assert.equal(statusRes.status, 200);
        const statusJson = (await statusRes.json()) as { settings: { preferredProvider: string } };
        assert.equal(statusJson.settings.preferredProvider, 'auto');

        // Missing CSRF token rejected 403.
        const noCsrf = await fetch(`${base}/api/voice/settings`, {
          method: 'PATCH',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ preferredProvider: 'mithi-tiny' }),
        });
        assert.equal(noCsrf.status, 403);

        // Admin PATCH with CSRF succeeds.
        const adminPatch = await fetch(`${base}/api/voice/settings`, {
          method: 'PATCH',
          headers: {
            Cookie: cookie,
            'Content-Type': 'application/json',
            'X-CSRF-Token': setupJson.csrfToken,
          },
          body: JSON.stringify({
            preferredProvider: 'mithi-tiny',
            dailyFreeMinuteCap: 12,
          }),
        });
        assert.equal(adminPatch.status, 200);
        const updatedJson = (await adminPatch.json()) as {
          settings: { preferredProvider: string; dailyFreeMinuteCap: number };
        };
        assert.equal(updatedJson.settings.preferredProvider, 'mithi-tiny');
        assert.equal(updatedJson.settings.dailyFreeMinuteCap, 12);

        // Operator can update execution settings (200) but cannot alter quota caps (403).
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

    await test('8. Phase 2 readiness: check-only, self-test honesty, download failure reporting, and explicit unsupported language/voice errors', async () => {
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
      };
      assert.ok(Array.isArray(env.missingModelFiles));
      assert.ok(env.missingModelFiles!.includes('config.json'));
      assert.ok(env.missingModelFiles!.includes('chars.json'));
      assert.ok(env.missingModelFiles!.includes('decoder.safetensors'));
      assert.ok(Array.isArray(env.missingDependencies));
      assert.ok(env.missingDependencies!.includes('spacy_model:en_core_web_sm'));
      assert.deepEqual(env.supportedVoices, ['charvi', 'satvik']);
      assert.deepEqual(env.supportedLanguages, ['bn', 'en']);

      const diagOutDir = path.join(tmpDir, 'diag-wav-out');
      const selfDiag = await runMithiDiagnostic({
        checkOnly: false,
        outDir: diagOutDir,
      });
      assert.equal(selfDiag.ok, false);
      assert.equal(selfDiag.evaluationStatus, 'not_evaluated');
      assert.equal(selfDiag.samples.length, 0);

      // Download fails explicitly when huggingface_hub is missing (never pretends weights downloaded).
      const dlRes = spawnSync(
        'python3',
        ['scripts/voice/mithi_worker.py', '--download-model', '--model-dir', path.join(tmpDir, 'dl-model')],
        { encoding: 'utf-8' },
      );
      assert.notEqual(dlRes.status, 0);
      assert.match(dlRes.stderr, /huggingface_hub/i);

      // Unsupported language fails explicitly in both Python worker and MithiTinyProvider (never silently coerces).
      const badLangPy = spawnSync(
        'python3',
        [
          '-c',
          'import sys; sys.path.insert(0, "scripts/voice"); import mithi_worker as w; w._normalize_language("fr")',
        ],
        { encoding: 'utf-8' },
      );
      assert.notEqual(badLangPy.status, 0);
      assert.match(badLangPy.stderr, /Unsupported language/i);

      const badVoicePy = spawnSync(
        'python3',
        [
          '-c',
          'import sys; sys.path.insert(0, "scripts/voice"); import mithi_worker as w; w._normalize_voice("fakevoice")',
        ],
        { encoding: 'utf-8' },
      );
      assert.notEqual(badVoicePy.status, 0);
      assert.match(badVoicePy.stderr, /Unsupported voice/i);

      const prov = new MithiTinyProvider({ gpuManager: new SmartCpuGpuManager() });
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
