import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { mixCinematicEpisodeAudio, muxAudioOntoVideo } from '../server/engines/cinematic/audioMixer.ts';
import { runHybridCinematicDispatch } from '../server/engines/cinematic/hybridDispatcher.ts';
import {
  assembleCinematicEpisode,
  buildShotMovementPlan,
  computeExpectedAssembledDuration,
  computeTimelineOffsets,
} from '../server/engines/cinematic/movementEngine.ts';
import {
  createCinematicProviders,
  getCinematicProvider,
  getCinematicProviderPriorityOrder,
  validateRemoteVideoUrl,
} from '../server/engines/cinematic/providers.ts';
import { runCinematicQualityChecks } from '../server/engines/cinematic/qualityControl.ts';
import type {
  CinematicProjectManifest,
  CinematicProviderAdapter,
} from '../server/engines/cinematic/types.ts';
import { runFreeTierChain } from '../server/engines/fallback/freeTierChain.ts';
import { UnifiedQuotaGovernance } from '../server/engines/images/quotaLedger.ts';
import { getNextDailyResetPacificIso } from '../server/config/freeTierLimits.ts';
import { probeMediaStreams } from '../server/worker/artifactProcessor.ts';

const execFileAsync = promisify(execFile);

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    failed += 1;
  }
}

async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function createSampleStillPng(filePath: string, color = '#1e3a5f'): Promise<Buffer> {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=320x180:d=0.1`,
    '-frames:v',
    '1',
    filePath,
  ]);
  return fs.readFileSync(filePath);
}

async function createSampleMp4(filePath: string, durationSec = 2, color = '#224466'): Promise<Buffer> {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=320x180:r=24:d=${durationSec}`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    filePath,
  ]);
  return fs.readFileSync(filePath);
}

async function createSampleVoiceWav(filePath: string, durationSec = 1.6): Promise<void> {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:sample_rate=48000:duration=${durationSec}`,
    '-c:a',
    'pcm_s16le',
    '-ac',
    '2',
    filePath,
  ]);
}

function makeManifest(shotCount = 2): CinematicProjectManifest {
  const shots = Array.from({ length: shotCount }, (_, idx) => ({
    id: `shot_${idx + 1}`,
    index: idx + 1,
    durationSeconds: 3,
    location: 'Dhaka Rain Street',
    cameraLens: '35mm anamorphic',
    cameraMovement: idx === 0 ? 'slow push in' : 'pan right',
    lighting: 'warm sodium streetlamp reflections in rain',
    subjectAction: idx === 0 ? 'walks slowly under umbrella' : 'turns toward camera',
    characterIds: ['char_1'],
    visualPrompt: `Shot ${idx + 1} photorealistic live-action man in charcoal trench coat on wet cobblestone`,
    negativePrompt: 'cartoon, anime, 3d render',
    dialogueText: idx === 0 ? 'The rain hides the signal tonight.' : 'Stay close to the harbor.',
    speakerId: 'char_1',
    status: 'planned' as const,
  }));

  return {
    schemaVersion: 1,
    id: 'run_hybrid_test',
    pipeline: 'realistic_cinematic',
    title: 'Harbor Signal',
    logline: 'A courier uncovers a wet-street signal near the harbor.',
    aspectRatio: '16:9',
    language: 'en-US',
    targetDurationSeconds: shotCount * 3,
    providerId: 'runway-api',
    lightingBible: 'Warm sodium key light with cool cyan rain shadows, 35mm cinema grain',
    colorPalette: 'slate blue, amber sodium, charcoal',
    characters: [
      {
        id: 'char_1',
        name: 'Tariq',
        wardrobe: 'charcoal wool trench coat',
        appearanceAnchor: 'South Asian man in his 30s with short black beard',
        lightingStyle: 'naturalistic cinema rim light',
        voiceId: 'Charon',
        immutableTraits: {
          canonicalAppearance: 'South Asian man mid-30s, oval face, dark brown eyes',
          facialStructure: 'defined jawline, short trimmed beard',
          ageAppearance: '34',
          hairstyle: 'short dark wavy hair damp from rain',
          eyeDescription: 'dark brown steady gaze',
          fixedClothing: 'wet charcoal trench coat',
          accessories: 'brass wristwatch',
          visualFeatures: 'photorealistic cinema skin texture',
        },
      },
    ],
    shots,
    estimatedTotalCostUsd: null,
    blockedReason: null,
    createdAt: new Date().toISOString(),
  };
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff_hybrid_cinematic_'));

  try {
    // 1. Provider priority order & disable flags & SSRF protection
    await test('Provider priority respects default order, env override, disable flags, and SSRF protection', async () => {
      await withEnv(
        {
          CINEMATIC_PROVIDER_ORDER: undefined,
          CINEMATIC_DISABLE_RUNWAY: undefined,
          RUNWAY_API_KEY: 'stub-runway-key',
        },
        async () => {
          assert.deepEqual(getCinematicProviderPriorityOrder(), ['runway-api', 'veo-3.1-fast', 'luma-api']);
          assert.deepEqual(getCinematicProviderPriorityOrder('luma-api'), ['luma-api', 'runway-api', 'veo-3.1-fast']);

          process.env.CINEMATIC_PROVIDER_ORDER = 'veo-3.1-fast,luma-api';
          assert.deepEqual(getCinematicProviderPriorityOrder(), ['veo-3.1-fast', 'luma-api', 'runway-api']);

          process.env.CINEMATIC_DISABLE_RUNWAY = 'true';
          const runwayCap = getCinematicProvider('runway-api')!.getCapability({
            paidApiCallsEnabled: true,
            freeFirstOnly: false,
          });
          assert.equal(runwayCap.availability, 'disabled_by_config');
          assert.equal(runwayCap.implementationStatus, 'disabled_by_config');

          assert.equal(validateRemoteVideoUrl('https://cdn.example.com/clip.mp4').ok, true);
          assert.equal(validateRemoteVideoUrl('http://127.0.0.1:8080/clip.mp4').ok, false);
          assert.equal(validateRemoteVideoUrl('https://169.254.169.254/latest/meta-data').ok, false);
        },
      );
    });

    // 2. Real HTTP adapter contracts (Runway gen4_turbo, Veo 3.1 Fast, Luma Ray-2) + header leakage safety
    await test('Runway, Veo 3.1 Fast, and Luma adapters call official endpoints without leaking keys to CDN hosts', async () => {
      const sampleMp4 = await createSampleMp4(path.join(tmpRoot, 'adapter_sample.mp4'), 2);
      const stillPng = await createSampleStillPng(path.join(tmpRoot, 'adapter_still.png'));

      const seenRequests: Array<{ url: string; headers: Record<string, string>; body?: string }> = [];
      const mockFetch = (async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        const hdrs: Record<string, string> = {};
        if (init?.headers) {
          const h = new Headers(init.headers);
          h.forEach((v, k) => {
            hdrs[k.toLowerCase()] = v;
          });
        }
        seenRequests.push({
          url,
          headers: hdrs,
          body: typeof init?.body === 'string' ? init.body : undefined,
        });

        if (url === 'https://api.dev.runwayml.com/v1/image_to_video') {
          return new Response(JSON.stringify({ id: 'rw_task_1' }), { status: 200 });
        }
        if (url === 'https://api.dev.runwayml.com/v1/tasks/rw_task_1') {
          return new Response(
            JSON.stringify({
              id: 'rw_task_1',
              status: 'SUCCEEDED',
              output: ['https://cdn.runway-signed.example.com/rw_out.mp4'],
            }),
            { status: 200 },
          );
        }
        if (url.includes(':predictLongRunning')) {
          return new Response(JSON.stringify({ name: 'operations/veo_op_1' }), { status: 200 });
        }
        if (url.includes('/operations/veo_op_1')) {
          return new Response(
            JSON.stringify({
              done: true,
              response: {
                generateVideoResponse: {
                  generatedSamples: [{ video: { uri: 'https://generativelanguage.googleapis.com/v1beta/files/veo_1:download' } }],
                },
              },
            }),
            { status: 200 },
          );
        }
        if (url === 'https://api.lumalabs.ai/dream-machine/v1/generations') {
          return new Response(JSON.stringify({ id: 'luma_gen_1', state: 'queued' }), { status: 201 });
        }
        if (url === 'https://api.lumalabs.ai/dream-machine/v1/generations/luma_gen_1') {
          return new Response(
            JSON.stringify({
              id: 'luma_gen_1',
              state: 'completed',
              assets: { video: 'https://storage.cdn.example.com/luma_1.mp4' },
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('.mp4') || url.includes(':download')) {
          return new Response(new Uint8Array(sampleMp4), { status: 200 });
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch;

      await withEnv(
        {
          RUNWAY_API_KEY: 'rw_secret_key_test',
          GEMINI_API_KEY: 'AIzaTestFakeKeyNotReal123456',
          LUMA_API_KEY: 'luma_secret_key_test',
        },
        async () => {
          const adapters = createCinematicProviders(mockFetch);
          const settings = { paidApiCallsEnabled: true, freeFirstOnly: false };
          const manifest = makeManifest(1);
          const shot = manifest.shots[0];

          const runway = adapters.find((a) => a.providerId === 'runway-api')!;
          const rwSub = await runway.submitShot!(
            {
              shot,
              characters: manifest.characters,
              aspectRatio: '16:9',
              keyframeBytes: stillPng,
              keyframeMimeType: 'image/png',
              lightingBible: manifest.lightingBible,
            },
            settings,
          );
          assert.equal(rwSub.ok, true);
          assert.equal(rwSub.externalJobId, 'rw_task_1');
          const rwPoll = await runway.pollShot!('rw_task_1', settings);
          assert.equal(rwPoll.status, 'completed');
          const rwDl = await runway.downloadShot!(rwPoll.outputVideoUrl!, path.join(tmpRoot, 'rw.mp4'), settings);
          assert.equal(rwDl.ok, true);
          const cdnReq = seenRequests.find((r) => r.url === 'https://cdn.runway-signed.example.com/rw_out.mp4');
          assert.equal(cdnReq?.headers['authorization'], undefined);

          const veo = adapters.find((a) => a.providerId === 'veo-3.1-fast')!;
          const veoSub = await veo.submitShot!(
            { shot, characters: manifest.characters, aspectRatio: '16:9', keyframeBytes: stillPng },
            settings,
          );
          assert.equal(veoSub.ok, true);
          const veoPoll = await veo.pollShot!(veoSub.externalJobId!, settings);
          assert.equal(veoPoll.status, 'completed');
          const veoDl = await veo.downloadShot!(veoPoll.outputVideoUrl!, path.join(tmpRoot, 'veo.mp4'), settings);
          assert.equal(veoDl.ok, true);
          const veoDownloadReq = seenRequests.find((r) => r.url.includes(':download'));
          assert.equal(veoDownloadReq?.headers['x-goog-api-key'], 'AIzaTestFakeKeyNotReal123456');

          const luma = adapters.find((a) => a.providerId === 'luma-api')!;
          const lumaSub = await luma.submitShot!(
            {
              shot,
              characters: manifest.characters,
              aspectRatio: '16:9',
              keyframeImageUrl: 'https://res.cloudinary.com/demo/image/upload/s1.png',
              endKeyframeImageUrl: 'https://res.cloudinary.com/demo/image/upload/s2.png',
            },
            settings,
          );
          assert.equal(lumaSub.ok, true);
          const lumaSubmitBody = JSON.parse(
            seenRequests.find((r) => r.url.endsWith('/generations'))!.body!,
          ) as { keyframes?: { frame0?: unknown; frame1?: unknown } };
          assert.ok(lumaSubmitBody.keyframes?.frame0);
          assert.ok(lumaSubmitBody.keyframes?.frame1);
        },
      );
    });

    // 3. Circuit breaker: 401 auth fail on Runway -> 429 quota on Veo -> Corrupt MP4 on Luma -> FLUX Still-Motion fallback
    await test('Hybrid dispatcher trips 401/429 circuit breakers, rejects corrupt MP4 via FFprobe, and completes via FLUX still-motion fallback', async () => {
      const stillPng = await createSampleStillPng(path.join(tmpRoot, 'cb_still.png'));
      const manifest = makeManifest(2);
      manifest.shots.forEach((s) => {
        s.generatedImage = {
          requestId: 'r1',
          providerId: 'cloudflare-workers-ai-flux',
          modelId: '@cf/black-forest-labs/flux-2-klein-4b',
          cloudinaryAssetId: 'a1',
          cloudinaryPublicId: `p_${s.id}`,
          secureUrl: `https://res.cloudinary.com/demo/image/upload/${s.id}.png`,
          checksumSha256: 'abc',
          contentType: 'image/png',
          width: 320,
          height: 180,
          sizeBytes: stillPng.length,
          promptUsed: s.visualPrompt,
          referenceIdsUsed: [],
          usageSource: 'estimated_unreported',
          neuronsUsed: null,
          generatedAt: new Date().toISOString(),
        };
      });

      const callCounts = { runway: 0, veo: 0, luma: 0 };
      const corruptMp4File = path.join(tmpRoot, 'corrupt_luma.mp4');
      fs.writeFileSync(corruptMp4File, Buffer.alloc(2048, 0x41)); // garbage bytes > 1KB, invalid MP4!

      const fakeProviders: CinematicProviderAdapter[] = [
        {
          providerId: 'runway-api',
          getCapability: () => ({
            providerId: 'runway-api', displayName: 'Runway', modelName: 'gen4_turbo', configured: true,
            requiresPaidCredits: true, freeTierClaimed: false, freeQuotaNote: '', maxClipDurationSeconds: 10,
            supportedResolutions: ['720p'], supportsCharacterReference: true, supportsAudio: false,
            availability: 'ready_paid_approved', missingEnvVars: [], estimatedCostPerSecondUsd: 0.05,
          }),
          submitShot: async () => {
            callCounts.runway += 1;
            return {
              ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
              failureKind: 'auth_failed', httpStatus: 401, error: 'HTTP 401: Invalid Runway token',
            };
          },
          pollShot: async (id) => ({
            ok: false, externalJobId: id, status: 'failed', outputVideoUrl: null,
            actualCostUsd: null, costKnown: false, failureKind: 'auth_failed', httpStatus: 401, error: 'unused',
          }),
          downloadShot: async (_url, destPath) => ({
            ok: false, filePath: destPath, sizeBytes: 0, checksumSha256: null,
            failureKind: 'auth_failed', httpStatus: 401, error: 'unused',
          }),
          generateShot: async () => ({ ok: false, status: 'failed', clipPath: null, error: 'unused' }),
        },
        {
          providerId: 'veo-3.1-fast',
          getCapability: () => ({
            providerId: 'veo-3.1-fast', displayName: 'Veo', modelName: 'veo-3.1-fast-generate-001', configured: true,
            requiresPaidCredits: true, freeTierClaimed: false, freeQuotaNote: '', maxClipDurationSeconds: 8,
            supportedResolutions: ['720p'], supportsCharacterReference: true, supportsAudio: true,
            availability: 'ready_paid_approved', missingEnvVars: [], estimatedCostPerSecondUsd: 0.1,
          }),
          submitShot: async () => {
            callCounts.veo += 1;
            return {
              ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
              failureKind: 'quota_rate_limit', httpStatus: 429, error: 'HTTP 429: Rate limit reached',
            };
          },
          pollShot: async (id) => ({
            ok: false, externalJobId: id, status: 'failed', outputVideoUrl: null,
            actualCostUsd: null, costKnown: false, failureKind: 'quota_rate_limit', httpStatus: 429, error: 'unused',
          }),
          downloadShot: async (_url, destPath) => ({
            ok: false, filePath: destPath, sizeBytes: 0, checksumSha256: null,
            failureKind: 'quota_rate_limit', httpStatus: 429, error: 'unused',
          }),
          generateShot: async () => ({ ok: false, status: 'failed', clipPath: null, error: 'unused' }),
        },
        {
          providerId: 'luma-api',
          getCapability: () => ({
            providerId: 'luma-api', displayName: 'Luma', modelName: 'ray-2', configured: true,
            requiresPaidCredits: true, freeTierClaimed: false, freeQuotaNote: '', maxClipDurationSeconds: 9,
            supportedResolutions: ['720p'], supportsCharacterReference: true, supportsAudio: false,
            availability: 'ready_paid_approved', missingEnvVars: [], estimatedCostPerSecondUsd: 0.04,
          }),
          submitShot: async () => {
            callCounts.luma += 1;
            return {
              ok: true, externalJobId: 'luma_bad_mp4', status: 'queued', estimatedCostUsd: 0.2, costKnown: true,
              failureKind: null, httpStatus: 201, error: null,
            };
          },
          pollShot: async (id) => ({
            ok: true, externalJobId: id, status: 'completed', outputVideoUrl: 'https://cdn.example.com/bad.mp4',
            actualCostUsd: null, costKnown: false, failureKind: null, httpStatus: 200, error: null,
          }),
          downloadShot: async (_url, destPath) => {
            fs.copyFileSync(corruptMp4File, destPath);
            return {
              ok: true, filePath: destPath, sizeBytes: 2048, checksumSha256: 'bad',
              failureKind: null, httpStatus: 200, error: null,
            };
          },
          generateShot: async () => ({ ok: false, status: 'failed', clipPath: null, error: 'unused' }),
        },
      ];

      const workDir = path.join(tmpRoot, 'cb_work');
      const res = await runHybridCinematicDispatch({
        manifest,
        workDir,
        width: 320,
        height: 180,
        fps: 24,
        settings: { paidApiCallsEnabled: true, freeFirstOnly: false },
        engineMode: 'paid_ai_video',
        providerOrder: ['runway-api', 'veo-3.1-fast', 'luma-api'],
        providers: fakeProviders,
        pollIntervalMs: 0,
        retryDelayMs: 0,
        downloadImage: async () => ({ ok: true, data: stillPng, contentType: 'image/png', error: null }),
        probeMedia: probeMediaStreams,
      });

      assert.equal(res.ok, true);
      assert.equal(callCounts.runway, 1); // tripped on shot 1, skipped on shot 2!
      assert.equal(callCounts.veo, 1); // tripped on shot 1, skipped on shot 2!
      assert.equal(callCounts.luma, 2); // Luma failed FFprobe per shot -> still-image fallback rescued both
      assert.equal(res.report.outputGenerationMode, 'photorealistic_still_image_motion');
      assert.equal(res.report.stillMotionFallbackShots, 2);
      assert.equal(manifest.shots[0].attemptHistory?.some((a) => a.failureKind === 'invalid_video_file'), true);
      assert.equal(res.report.circuitBreakerTripped['runway-api']?.failureKind, 'auth_failed');
      assert.equal(res.report.circuitBreakerTripped['veo-3.1-fast']?.failureKind, 'quota_rate_limit');
    });

    // 4. Hybrid execution + budget guardrail + unknown cost handling + crash-safe resume (no duplicate billing)
    await test('Hybrid dispatcher mixes AI + still-motion fallback on budget cap, preserves unknown cost, and resumes pending job without re-submitting', async () => {
      const stillPng = await createSampleStillPng(path.join(tmpRoot, 'hybrid_still.png'));
      const validMp4 = await createSampleMp4(path.join(tmpRoot, 'valid_ai.mp4'), 3, '#335577');
      const manifest = makeManifest(2);
      manifest.shots.forEach((s) => {
        s.generatedImage = {
          requestId: 'r1', providerId: 'flux', modelId: 'flux', cloudinaryAssetId: 'a',
          cloudinaryPublicId: `p_${s.id}`, secureUrl: `https://res.cloudinary.com/demo/image/upload/${s.id}.png`,
          checksumSha256: 'abc', contentType: 'image/png', width: 320, height: 180, sizeBytes: stillPng.length,
          promptUsed: s.visualPrompt, referenceIdsUsed: [], usageSource: 'estimated_unreported', neuronsUsed: null,
          generatedAt: new Date().toISOString(),
        };
      });

      // Simulate crash recovery state on shot 1 (already submitted externalJobId!)
      manifest.shots[0].externalJobId = 'rw_pending_99';
      manifest.shots[0].externalJobProviderId = 'runway-api';

      let submitCalls = 0;
      let pollCalls = 0;
      const providers: CinematicProviderAdapter[] = [
        {
          providerId: 'runway-api',
          getCapability: () => ({
            providerId: 'runway-api', displayName: 'Runway', modelName: 'gen4_turbo', configured: true,
            requiresPaidCredits: true, freeTierClaimed: false, freeQuotaNote: '', maxClipDurationSeconds: 10,
            supportedResolutions: ['720p'], supportsCharacterReference: true, supportsAudio: false,
            availability: 'ready_paid_approved', missingEnvVars: [], estimatedCostPerSecondUsd: 0.05,
          }),
          submitShot: async () => {
            submitCalls += 1;
            return {
              ok: true, externalJobId: 'new_should_not_run', status: 'queued', estimatedCostUsd: 0.25, costKnown: true,
              failureKind: null, httpStatus: 200, error: null,
            };
          },
          pollShot: async (id) => {
            pollCalls += 1;
            return {
              ok: true, externalJobId: id, status: 'completed', outputVideoUrl: 'https://cdn.example.com/ok.mp4',
              actualCostUsd: null, costKnown: false, failureKind: null, httpStatus: 200, error: null,
            };
          },
          downloadShot: async (_url, destPath) => {
            fs.writeFileSync(destPath, validMp4);
            return {
              ok: true, filePath: destPath, sizeBytes: validMp4.length, checksumSha256: 'oksha',
              failureKind: null, httpStatus: 200, error: null,
            };
          },
          generateShot: async () => ({ ok: false, status: 'failed', clipPath: null, error: 'unused' }),
        },
      ];

      // Shot 1 resumes pending job rw_pending_99 ($0.15 est, or unknown actual -> budget cap $0.10 stops shot 2 from calling Runway!)
      const res = await runHybridCinematicDispatch({
        manifest,
        workDir: path.join(tmpRoot, 'hybrid_resume_work'),
        width: 320,
        height: 180,
        fps: 24,
        settings: { paidApiCallsEnabled: true, freeFirstOnly: false },
        engineMode: 'paid_ai_video',
        providerOrder: ['runway-api'],
        providers,
        maxCostPerRunUsd: 0.1, // prevents shot 2 ($0.15 est) from spending!
        pollIntervalMs: 0,
        downloadImage: async () => ({ ok: true, data: stillPng, contentType: 'image/png', error: null }),
        probeMedia: probeMediaStreams,
      });

      assert.equal(res.ok, true);
      assert.equal(pollCalls, 1); // resumed rw_pending_99
      assert.equal(submitCalls, 0); // NEVER re-submitted shot 1, and shot 2 blocked by $0.10 budget cap!
      assert.equal(res.report.outputGenerationMode, 'hybrid_ai_and_still_motion');
      assert.equal(res.report.aiVideoShots, 1);
      assert.equal(res.report.stillMotionFallbackShots, 1);
      assert.equal(res.report.cost.budgetExceeded, true);
    });

    // 5. Real FFmpeg xfade assembly + timeline offset math + audio mixing w/ ducking + QC + owner approval gate
    await test('End-to-end FFmpeg cinematic assembly mixes voiceover with ducked music bed, aligns xfade subtitles, and enforces QC gates', async () => {
      const workDir = path.join(tmpRoot, 'full_av_work');
      const manifest = makeManifest(2);
      const clip1 = path.join(workDir, 'shot_1.mp4');
      const clip2 = path.join(workDir, 'shot_2.mp4');
      await createSampleMp4(clip1, 3, '#2b4c7e');
      await createSampleMp4(clip2, 3, '#7e4c2b');

      const plan = buildShotMovementPlan(manifest.shots, { intensity: 'balanced' });
      const segments = [
        { clipPath: clip1, durationSeconds: plan[0].durationSeconds, transitionOut: plan[0].transitionOut, transitionDurationSeconds: plan[0].transitionDurationSeconds },
        { clipPath: clip2, durationSeconds: plan[1].durationSeconds, transitionOut: plan[1].transitionOut, transitionDurationSeconds: plan[1].transitionDurationSeconds },
      ];

      const offsets = computeTimelineOffsets(segments);
      const expectedDur = computeExpectedAssembledDuration(segments);
      assert.ok(offsets[1].startSeconds < 3.0, 'xfade overlap shifts shot 2 start offset earlier');

      const rawMp4 = path.join(workDir, 'raw.mp4');
      const assembled = await assembleCinematicEpisode({
        segments,
        outputMp4Path: rawMp4,
        width: 320,
        height: 180,
        fps: 24,
      });
      assert.equal(assembled.ok, true);

      const voiceWav = path.join(workDir, 'voice.wav');
      await createSampleVoiceWav(voiceWav, 1.8);
      const mixedWav = path.join(workDir, 'mixed.wav');
      const mix = await mixCinematicEpisodeAudio({
        manifest,
        workDir,
        outputWavPath: mixedWav,
        targetDurationSeconds: expectedDur,
        voiceWavPath: voiceWav,
        timelineOffsets: offsets,
      });
      assert.equal(mix.ok, true);
      assert.equal(mix.duckingApplied, true);
      assert.equal(mix.hasDialogue, true);
      assert.ok(Math.abs((mix.metrics?.durationSeconds ?? 0) - expectedDur) <= 0.05);

      const finalMp4 = path.join(workDir, 'final.mp4');
      fs.copyFileSync(rawMp4, finalMp4);
      const mux = await muxAudioOntoVideo({ inputMp4Path: finalMp4, audioWavPath: mixedWav, outputMp4Path: finalMp4 });
      assert.equal(mux.ok, true);

      const qcPending = await runCinematicQualityChecks({
        videoPath: finalMp4,
        mixedAudioWavPath: mixedWav,
        expectedWidth: 320,
        expectedHeight: 180,
        expectedFps: 24,
        expectedDurationSeconds: expectedDur,
        requireAudio: true,
        ownerApprovalRequired: true,
        ownerApprovalStatus: 'pending_review',
      });
      assert.equal(qcPending.passed, true); // warning doesn't block preview upload
      assert.equal(qcPending.checks.find((c) => c.name === 'Owner Approval Gate')?.passed, false);

      const qcApproved = await runCinematicQualityChecks({
        videoPath: finalMp4,
        mixedAudioWavPath: mixedWav,
        expectedWidth: 320,
        expectedHeight: 180,
        expectedFps: 24,
        expectedDurationSeconds: expectedDur,
        requireAudio: true,
        ownerApprovalRequired: true,
        ownerApprovalStatus: 'approved',
      });
      assert.equal(qcApproved.checks.find((c) => c.name === 'Owner Approval Gate')?.passed, true);
      assert.ok(qcApproved.videoProbe?.audioCodec);
    });

    // 6. Free-tier fallback chain: never switches on 401/403 auth, switches on 404/empty JSON, refunds ledger reservation
    await test('freeTierChain refunds quota on failure, switches on 404/malformed JSON, and stops immediately on 401 auth errors', async () => {
      const gov = new UnifiedQuotaGovernance({ filePath: path.join(tmpRoot, 'gov-quota.json'), usePostgres: false });
      const ptReset = getNextDailyResetPacificIso(new Date('2026-07-15T12:00:00Z'));
      assert.ok(ptReset.endsWith('Z'));

      // Verify reserveOnly + failed_refunded does not increment dailyUsed on QuotaGovernanceLedger
      const reserved = await gov.checkAndRecordUsage({
        category: 'gemini_planning',
        provider: 'google-gemini-api',
        units: 1,
        usageSource: 'estimated_unreported',
        idempotencyKey: 'test-refund-1',
        enforceLimit: false,
        reserveOnly: true,
      });
      assert.equal(reserved.allowed, true);
      await gov.finalizeUsageEvent(reserved.event.id, 'failed_refunded', '404 deprecated');
      const afterRefund = await gov.getSummary();
      assert.equal(afterRefund.categories.find((c) => c.config.category === 'gemini_planning')?.dailyUsed, 0);

      let secondCalledAfterAuth = false;
      const authChain = await runFreeTierChain<{ ok: boolean }>({
        job: 'story_script',
        enforceQuota: false,
        candidates: [
          {
            id: 'c1',
            label: 'Primary Gemini',
            provider: 'google-gemini-api',
            model: 'gemini-3.5-flash',
            requiresPaidCredits: false,
            available: true,
            execute: async () => {
              throw new Error('401 UNAUTHENTICATED: API key invalid');
            },
          },
          {
            id: 'c2',
            label: 'Fallback Gemini',
            provider: 'google-gemini-api',
            model: 'gemini-3.5-flash-lite',
            requiresPaidCredits: false,
            available: true,
            execute: async () => {
              secondCalledAfterAuth = true;
              return { ok: true };
            },
          },
        ],
      });
      assert.equal(authChain.ok, false);
      assert.equal(secondCalledAfterAuth, false);

      // Now test 404 deprecated fallback -> succeeds on second candidate
      const chainRes = await runFreeTierChain<{ title: string }>({
        job: 'story_script',
        enforceQuota: false,
        candidates: [
          {
            id: 'd1',
            label: 'Deprecated Gemini',
            provider: 'google-gemini-api',
            model: 'gemini-deprecated-model',
            requiresPaidCredits: false,
            available: true,
            execute: async () => {
              throw new Error('404 NOT_FOUND: model deprecated');
            },
          },
          {
            id: 'd2',
            label: 'Active Fallback',
            provider: 'google-gemini-api',
            model: 'gemini-3.5-flash-lite',
            requiresPaidCredits: false,
            available: true,
            execute: async () => ({ title: 'Recovered Plan' }),
          },
        ],
      });
      assert.equal(chainRes.ok, true);
      assert.equal(chainRes.selectedModel, 'gemini-3.5-flash-lite');
      assert.equal(chainRes.value?.title, 'Recovered Plan');
      assert.equal(chainRes.fallbackUsed, true);
    });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

void run();
