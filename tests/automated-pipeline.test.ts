import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { ARTIFACTS_DIR } from '../server/store.ts';
import { OrchestrationQueue } from '../server/orchestration/queue.ts';
import { ProductionRunStore } from '../server/orchestration/productionStore.ts';
import {
  PipelineEngine,
  buildStagePlan,
  resolveRunVideoPath,
  resolveDimensions,
  type PipelineRuntimeDeps,
} from '../server/orchestration/pipelineEngine.ts';
import {
  describeMediaElementError,
  resolveProductionVideoPreview,
} from '../src/lib/videoPreview.ts';
import {
  buildDestinationCards,
  buildHorizontalTimeline,
  computeStageTimingHealth,
} from '../src/lib/pipelineTimeline.ts';
import { probeMediaStreams } from '../server/worker/artifactProcessor.ts';
import { publishToYouTube } from '../server/publishing/youtubeAdapter.ts';
import type { EpisodeManifest } from '../server/engines/cartoon2d/types.ts';
import type { CinematicProjectManifest } from '../server/engines/cinematic/types.ts';
import type { ProductionRun } from '../server/orchestration/types.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

function makeFake2dManifest(prompt: string): EpisodeManifest {
  return {
    schemaVersion: 1,
    id: `ep_test_${Date.now().toString(36)}`,
    title: 'Clockwork Lighthouse',
    synopsis: `Automated cartoon story for: ${prompt}`,
    genre: 'adventure',
    audience: 'all-ages',
    fps: 24,
    width: 640,
    height: 360,
    targetDurationSeconds: 10,
    totalPlannedDurationSeconds: 10,
    engine: 'synfig',
    secondaryEngineEvaluated: {
      name: 'OpenToonz',
      adopted: false,
      rationale: 'Synfig primary engine',
    },
    storyArc: {
      hook: 'Beacon flickers out',
      setup: 'Milo climbs the tower',
      conflict: 'Gears jammed before twilight',
      climax: 'Crystal lens aligns',
      resolution: 'Lighthouse shines brightly',
    },
    createdAt: new Date().toISOString(),
    characters: [
      {
        id: 'char_milo',
        name: 'Milo',
        role: 'protagonist',
        description: 'Curious young inventor',
        personality: 'energetic',
        voiceStyle: 'warm',
        heightScale: 1,
        buildScale: 1,
        rigVersion: '1.0',
        palette: {
          shirtHex: '#3B82F6',
          pantsHex: '#1E3A8A',
          skinHex: '#FCD9B6',
          hairHex: '#0F172A',
          accentHex: '#F59E0B',
        },
        voiceId: 'Puck',
      },
    ],
    scenes: [
      {
        id: 'scene_1',
        index: 1,
        title: 'Rooftop Beacon',
        durationSeconds: 5,
        backgroundPreset: 'studio_dusk',
        backgroundDescription: 'Clockwork lighthouse above twilight clouds',
        timeOfDay: 'dusk',
        cameraMove: 'zoom_in',
        transitionOut: 'fade',
        transitionDurationSeconds: 0.4,
        actionSummary: 'Milo examines the dimmed brass lantern.',
        dialogue: [
          {
            id: 'line_1',
            speakerId: 'char_milo',
            text: 'We can relight the clockwork beacon before sunset!',
            emotion: 'surprised',
            startOffsetSeconds: 0.4,
            estimatedDurationSeconds: 2.2,
          },
        ],
        characters: [
          {
            characterId: 'char_milo',
            positionX: 0,
            facing: 'right',
            expression: 'happy',
            action: 'talk',
          },
        ],
        musicCues: [
          {
            mood: 'calm',
            intensity: 0.6,
            startOffsetSeconds: 0,
            durationSeconds: 5,
            sfxTag: 'chime',
          },
        ],
      },
      {
        id: 'scene_2',
        index: 2,
        title: 'Harbor Glow',
        durationSeconds: 5,
        backgroundPreset: 'night_street',
        backgroundDescription: 'Golden beam cutting through starry sky',
        timeOfDay: 'night',
        cameraMove: 'pan_right',
        transitionOut: 'cut',
        transitionDurationSeconds: 0,
        actionSummary: 'The golden beacon illuminates the horizon.',
        dialogue: [
          {
            id: 'line_2',
            speakerId: 'char_milo',
            text: 'Look, the beacon is shining across the clouds!',
            emotion: 'happy',
            startOffsetSeconds: 0.5,
            estimatedDurationSeconds: 2.0,
          },
        ],
        characters: [
          {
            characterId: 'char_milo',
            positionX: 0.5,
            facing: 'left',
            expression: 'happy',
            action: 'celebrate',
          },
        ],
        musicCues: [
          {
            mood: 'upbeat',
            intensity: 0.8,
            startOffsetSeconds: 0,
            durationSeconds: 5,
            sfxTag: 'ding',
          },
        ],
      },
    ],
  };
}

function makeFakeCinematicManifest(prompt: string): CinematicProjectManifest {
  return {
    schemaVersion: 1,
    id: `cin_${Date.now().toString(36)}`,
    pipeline: 'realistic_cinematic',
    title: 'Atmospheric Lighthouse Study',
    logline: prompt,
    providerId: 'runway-api',
    aspectRatio: '16:9',
    targetDurationSeconds: 10,
    estimatedTotalCostUsd: null,
    blockedReason: null,
    createdAt: new Date().toISOString(),
    characters: [
      {
        id: 'narrator',
        name: 'Narrator',
        wardrobe: 'Coastal parka',
        appearanceAnchor: 'Weathered keeper',
        lightingStyle: 'Twilight key light',
        voiceId: 'Kore',
      },
    ],
    shots: [
      {
        id: 'shot_1',
        index: 1,
        durationSeconds: 5,
        location: 'Coastal Cliff',
        cameraLens: '35mm anamorphic',
        subjectAction: 'Keeper ascends stone steps',
        characterIds: ['narrator'],
        visualPrompt: 'Wide aerial drone shot over misty coastal lighthouse at dusk.',
        negativePrompt: 'cartoon, anime',
        cameraMovement: 'Slow dolly forward',
        lighting: 'Golden twilight volumetric fog',
        dialogueText: 'High above the misty coast, the signal awakens.',
        speakerId: 'narrator',
        status: 'planned',
      },
      {
        id: 'shot_2',
        index: 2,
        durationSeconds: 5,
        location: 'Lantern Room',
        cameraLens: '85mm prime',
        subjectAction: 'Fresnel lens rotates into beam',
        characterIds: ['narrator'],
        visualPrompt: 'Close-up lens rotation casting warm amber light.',
        negativePrompt: 'cartoon, anime',
        cameraMovement: 'Subtle rack focus',
        lighting: 'Warm tungsten beam',
        dialogueText: 'Every ship on the horizon sees the beam.',
        speakerId: 'narrator',
        status: 'planned',
      },
    ],
  };
}

async function waitForRunCondition(
  engine: PipelineEngine,
  runId: string,
  predicate: (run: NonNullable<Awaited<ReturnType<PipelineEngine['getRun']>>>) => boolean,
  timeoutMs = 8000,
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const run = await engine.getRun(runId);
    if (run && predicate(run)) return run;
    await new Promise((r) => setTimeout(r, 30));
  }
  const latest = await engine.getRun(runId);
  throw new Error(
    `Timed out waiting for run ${runId} condition (status=${latest?.status}, stage=${latest?.currentStageId}, err=${latest?.errorMessage})`,
  );
}

async function run() {
  const savedEnv = { ...process.env };
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-pipeline-test-'));
  const runsBackupPath = path.resolve(process.cwd(), 'data', 'production-runs.json');
  const hadExistingRunsFile = fs.existsSync(runsBackupPath);
  const previousRunsFileContent = hadExistingRunsFile ? fs.readFileSync(runsBackupPath, 'utf-8') : null;
  const stateBackupPath = path.resolve(process.cwd(), 'data', 'state.json');
  const hadExistingStateFile = fs.existsSync(stateBackupPath);
  const previousStateFileContent = hadExistingStateFile ? fs.readFileSync(stateBackupPath, 'utf-8') : null;
  const createdArtifactFiles: string[] = [];

  const resetLocalFiles = () => {
    if (fs.existsSync(runsBackupPath)) fs.rmSync(runsBackupPath, { force: true });
    if (fs.existsSync(stateBackupPath)) fs.rmSync(stateBackupPath, { force: true });
  };

  try {
    process.env.PERSISTENCE_BACKEND = 'file';
    process.env.YOUTUBE_CLIENT_ID = 'yt-client-id-secret';
    process.env.YOUTUBE_CLIENT_SECRET = 'yt-client-secret-value';
    process.env.YOUTUBE_REFRESH_TOKEN = 'yt-refresh-token-value';

    fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
    const sampleMp4Path = path.join(ARTIFACTS_DIR, `pipeline_test_${Date.now()}.mp4`);
    createdArtifactFiles.push(sampleMp4Path);

    // Generate a real, ffprobe-valid H.264 + AAC MP4 using ffmpeg
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1.5:size=640x360:rate=24',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1.5',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        sampleMp4Path,
      ],
      { stdio: 'ignore' },
    );

    await test('Selected aspect ratio always wins over a stale mismatched resolution preset', () => {
      assert.deepEqual(resolveDimensions('9:16', '1280x720'), { resolution: '720x1280', width: 720, height: 1280 });
      assert.deepEqual(resolveDimensions('16:9', '1080x1920'), { resolution: '1280x720', width: 1280, height: 720 });
      assert.deepEqual(resolveDimensions('9:16', '1080x1920'), { resolution: '1080x1920', width: 1080, height: 1920 });
      assert.deepEqual(resolveDimensions('16:9', '1920x1080'), { resolution: '1920x1080', width: 1920, height: 1080 });
    });

    await test('Stage plan adapts dynamically to 2D vs Realistic and selected publishing destinations', () => {
      const storageOnly2d = buildStagePlan('2d_cartoon', []);
      assert.ok(!storageOnly2d.some((s) => s.id === 'facebook_publishing'));
      assert.ok(!storageOnly2d.some((s) => s.id === 'youtube_publishing'));
      assert.ok(storageOnly2d.some((s) => s.id === 'animation_rendering'));

      const full2d = buildStagePlan('2d_cartoon', ['facebook_page', 'youtube']);
      assert.ok(full2d.some((s) => s.id === 'owner_approval'));
      assert.ok(full2d.some((s) => s.id === 'facebook_publishing'));
      assert.ok(full2d.some((s) => s.id === 'youtube_publishing'));
      assert.deepEqual(full2d.find((s) => s.id === 'facebook_publishing')?.dependsOn, ['owner_approval']);
      const final2d = full2d.find((s) => s.id === 'final_completion');
      assert.deepEqual(final2d?.dependsOn, ['cloudinary_upload', 'facebook_publishing', 'youtube_publishing']);

      const cinematic = buildStagePlan('realistic_cinematic', ['youtube']);
      assert.ok(cinematic.some((s) => s.id === 'video_generation'));
      assert.ok(!cinematic.some((s) => s.id === 'animation_rendering'));
      assert.ok(!cinematic.some((s) => s.id === 'lip_sync_processing'));
      assert.ok(cinematic.some((s) => s.id === 'owner_approval'));
      assert.ok(!cinematic.some((s) => s.id === 'facebook_publishing'));
      assert.ok(cinematic.some((s) => s.id === 'youtube_publishing'));
    });

    await test('End-to-end 2D pipeline runs automatically through FFprobe QA, Cloudinary, Facebook+YouTube, and Final Report', async () => {
      resetLocalFiles();
      const repo = new FileRepository();
      const store = new ProductionRunStore();
      const queue = new OrchestrationQueue();
      let cloudinaryUploadCount = 0;

      const deps: PipelineRuntimeDeps = {
        store,
        queue,
        repo,
        backoffBaseMs: 5,
        plan2d: async ({ prompt }) => makeFake2dManifest(prompt),
        planCinematic: async ({ prompt }) => makeFakeCinematicManifest(prompt),
        synthesizeTts: async (line) => ({
          lineId: line.id,
          wavBuffer: Buffer.alloc(1600, 1),
          durationSeconds: 1.8,
          rmsEnvelope: [0.2, 0.5, 0.3],
          modelUsed: 'gemini-3.8-flash-lite-tts',
        }),
        render2dEpisode: async () => {
          const probe = await probeMediaStreams(sampleMp4Path);
          return {
            ok: true,
            blocked: false,
            permanent: false,
            externalRunId: 'gh_run_101',
            externalRunUrl: 'https://github.com/example/runs/101',
            localVideoPath: sampleMp4Path,
            probe,
            framesRendered: 240,
            error: null,
          };
        },
        generateCinematicVideo: async () => ({
          ok: false,
          blocked: true,
          permanent: true,
          localVideoPath: null,
          probe: null,
          error: 'Not configured',
        }),
        probeMedia: probeMediaStreams,
        uploadToCloudinary: async ({ run }) => {
          cloudinaryUploadCount += 1;
          return {
            ok: true,
            assetId: `cld_${run.id}`,
            publicId: `frameforge/productions/${run.id}`,
            secureUrl: `https://res.cloudinary.com/demo/video/upload/frameforge/${run.id}.mp4`,
            checksumSha256: 'abc123sha256',
            sizeBytes: fs.statSync(sampleMp4Path).size,
            error: null,
          };
        },
        publishDestination: async ({ platform }) => ({
          result: {
            platform,
            status: 'published',
            pageId: platform === 'youtube' ? null : 'pg_1',
            pageName: platform === 'youtube' ? null : 'FrameForge Studio Page',
            postId: `${platform}_post_99`,
            postUrl:
              platform === 'youtube'
                ? 'https://www.youtube.com/watch?v=test_vid_99'
                : 'https://www.facebook.com/pg_1/videos/99',
            attempts: 1,
            error: null,
            publishedAt: new Date().toISOString(),
          },
        }),
      };

      const engine = new PipelineEngine(deps);
      const app = createApp({ repoOverride: repo, pipelineEngineOverride: engine });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      try {
        // Bootstrap admin
        const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify({ email: 'admin@frameforge.test', password: 'StrongPassword123!' }),
        });
        assert.equal(setupRes.status, 201);
        const adminCookie = setupRes.headers.get('set-cookie')?.split(';')[0] ?? '';
        const adminSetupJson = (await setupRes.json()) as { csrfToken: string };

        // Create second operator + viewer for RBAC & ownership tests
        await fetch(`${baseUrl}/api/auth/users`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: adminCookie,
            'X-CSRF-Token': adminSetupJson.csrfToken,
          },
          body: JSON.stringify({ email: 'op2@frameforge.test', password: 'OperatorPassword123!', role: 'operator' }),
        });
        await fetch(`${baseUrl}/api/auth/users`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: adminCookie,
            'X-CSRF-Token': adminSetupJson.csrfToken,
          },
          body: JSON.stringify({ email: 'viewer@frameforge.test', password: 'ViewerPassword123!', role: 'viewer' }),
        });

        const opLogin = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify({ email: 'op2@frameforge.test', password: 'OperatorPassword123!' }),
        });
        const opCookie = opLogin.headers.get('set-cookie')?.split(';')[0] ?? '';
        const opCsrf = ((await opLogin.json()) as { csrfToken: string }).csrfToken;

        const viewerLogin = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify({ email: 'viewer@frameforge.test', password: 'ViewerPassword123!' }),
        });
        const viewerCookie = viewerLogin.headers.get('set-cookie')?.split(';')[0] ?? '';
        const viewerCsrf = ((await viewerLogin.json()) as { csrfToken: string }).csrfToken;

        // Viewer cannot start production
        const viewerDeny = await fetch(`${baseUrl}/api/pipeline/runs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: viewerCookie,
            'X-CSRF-Token': viewerCsrf,
          },
          body: JSON.stringify({
            prompt: 'Test prompt for viewer denial',
            mode: '2d_cartoon',
            durationSeconds: 15,
            aspectRatio: '16:9',
            resolution: '640x360',
            fps: 24,
            destinations: [],
            publishConfig: { ownerAuthorized: false },
          }),
        });
        assert.equal(viewerDeny.status, 403);

        // Missing CSRF fails
        const noCsrf = await fetch(`${baseUrl}/api/pipeline/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: opCookie },
          body: JSON.stringify({ prompt: 'Valid prompt', mode: '2d_cartoon' }),
        });
        assert.equal(noCsrf.status, 403);

        // Long-run (>120s) without confirmation rejected
        const unconfirmedLong = await fetch(`${baseUrl}/api/pipeline/runs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: opCookie,
            'X-CSRF-Token': opCsrf,
          },
          body: JSON.stringify({
            prompt: 'Long run guardrail check',
            mode: '2d_cartoon',
            durationSeconds: 600,
            destinations: [],
            publishConfig: { ownerAuthorized: false },
          }),
        });
        assert.equal(unconfirmedLong.status, 400);

        // Operator starts automated run with idempotency key
        const startRes = await fetch(`${baseUrl}/api/pipeline/runs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: opCookie,
            'X-CSRF-Token': opCsrf,
            'Idempotency-Key': 'run-idem-e2e-1',
          },
          body: JSON.stringify({
            title: 'Clockwork Lighthouse Episode',
            prompt: 'Two inventors relight a glowing clockwork lighthouse above the clouds',
            mode: '2d_cartoon',
            durationSeconds: 15,
            aspectRatio: '16:9',
            resolution: '640x360',
            fps: 24,
            destinations: ['facebook_page', 'youtube'],
            publishConfig: {
              title: 'Clockwork Lighthouse Ep 1',
              description: 'Automated cartoon release',
              caption: 'Watch now!',
              hashtags: ['#Animation', '#FrameForge'],
              privacyStatus: 'private',
              ownerAuthorized: true,
              autoApprovePublishing: true,
            },
          }),
        });
        assert.equal(startRes.status, 201);
        const { run: createdRun } = (await startRes.json()) as { run: { id: string } };

        // Duplicate idempotency key deduplicates cleanly
        const dupRes = await fetch(`${baseUrl}/api/pipeline/runs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: opCookie,
            'X-CSRF-Token': opCsrf,
            'Idempotency-Key': 'run-idem-e2e-1',
          },
          body: JSON.stringify({
            prompt: 'Duplicate prompt click',
            mode: '2d_cartoon',
            durationSeconds: 15,
            destinations: [],
            publishConfig: { ownerAuthorized: false },
          }),
        });
        assert.equal(dupRes.status, 200);
        const dupBody = (await dupRes.json()) as { deduplicated: boolean; run: { id: string } };
        assert.equal(dupBody.deduplicated, true);
        assert.equal(dupBody.run.id, createdRun.id);

        // Admin can access, wait for completion, and check SSE endpoint + MP4 video stream
        const completed = await waitForRunCondition(
          engine,
          createdRun.id,
          (r) => r.status === 'completed',
        );
        assert.equal(cloudinaryUploadCount, 1);
        assert.equal(completed.finalReport?.completed, true);
        assert.equal(completed.finalReport?.qualityCheckPassed, true);
        assert.equal(completed.finalReport?.cloudinaryUploaded, true);
        assert.equal(completed.finalReport?.facebookSelected, true);
        assert.equal(completed.finalReport?.youtubeSelected, true);
        assert.equal(completed.finalReport?.facebookResult?.status, 'published');
        assert.equal(completed.finalReport?.youtubeResult?.status, 'published');
        assert.equal(completed.finalReport?.publishedUrls.length, 2);

        // SSE snapshot verification
        const sseAbort = new AbortController();
        const sseRes = await fetch(`${baseUrl}/api/pipeline/runs/${createdRun.id}/events`, {
          headers: { Cookie: opCookie },
          signal: sseAbort.signal,
        });
        assert.equal(sseRes.status, 200);
        assert.match(sseRes.headers.get('content-type') ?? '', /text\/event-stream/);
        const reader = sseRes.body!.getReader();
        const chunk = await reader.read();
        const sseText = new TextDecoder().decode(chunk.value);
        assert.match(sseText, /event: snapshot/);
        assert.match(sseText, new RegExp(createdRun.id));
        sseAbort.abort();

        // Video range/stream check
        const vidRes = await fetch(`${baseUrl}/api/pipeline/runs/${createdRun.id}/video`, {
          headers: { Cookie: opCookie },
        });
        assert.equal(vidRes.status, 200);
        assert.match(vidRes.headers.get('content-type') ?? '', /video\/mp4/);
      } finally {
        server.close();
      }
    });

    await test('Realistic Cinematic mode blocks cleanly without paid approval or credentials and never falls back to Synfig', async () => {
      resetLocalFiles();
      const repo = new FileRepository();
      const store = new ProductionRunStore();
      const queue = new OrchestrationQueue();
      let synfigCalled = false;

      const engine = new PipelineEngine({
        store,
        queue,
        repo,
        backoffBaseMs: 5,
        plan2d: async ({ prompt }) => makeFake2dManifest(prompt),
        planCinematic: async ({ prompt }) => makeFakeCinematicManifest(prompt),
        synthesizeTts: async (line) => ({
          lineId: line.id,
          wavBuffer: Buffer.alloc(1600, 1),
          durationSeconds: 1.5,
          rmsEnvelope: [0.3],
          modelUsed: 'gemini-3.8-flash-lite-tts',
        }),
        render2dEpisode: async () => {
          synfigCalled = true;
          throw new Error('Synfig must never be invoked for realistic_cinematic mode');
        },
        fluxProvider: {
          getConfiguration: () => ({
            providerId: 'cloudflare-workers-ai-flux',
            modelId: '@cf/black-forest-labs/flux-2-klein-4b',
            configured: true,
            mode: 'cloudflare_rest',
            missingEnvVars: [],
            maxReferenceImages: 4,
            paidFallbackEnabled: false,
            notes: 'mock',
          }),
          generateImage: async (req: { requestId: string }) => ({
            ok: true,
            blocked: false,
            quotaExhausted: false,
            rateLimited: false,
            transient: false,
            requestId: req.requestId,
            providerId: 'cloudflare-workers-ai-flux',
            modelId: '@cf/black-forest-labs/flux-2-klein-4b',
            imageBuffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            imageInfo: {
              ok: true,
              mimeType: 'image/png',
              extension: 'png',
              width: 1024,
              height: 576,
              sizeBytes: 8,
              checksumSha256: 'mocksha',
              error: null,
            },
            usage: { source: 'estimated_unreported', neurons: null, raw: null },
            referenceIdsUsed: [],
            attempts: 1,
            error: null,
          }),
        } as unknown as import('../server/engines/images/fluxProvider.ts').FluxWorkersAiProvider,
        uploadImageToCloudinary: async ({ key }) => ({
          ok: true,
          assetId: 'mock_asset',
          publicUrl: `https://res.cloudinary.com/demo/image/upload/${key}`,
          checksumSha256: 'mocksha',
          sizeBytes: 8,
          error: null,
        }),
        generateCinematicVideo: async () => ({
          ok: false,
          blocked: true,
          permanent: true,
          localVideoPath: null,
          probe: null,
          error: 'Runway API requires server credentials (RUNWAY_API_KEY) and explicit paid approval.',
        }),
        probeMedia: probeMediaStreams,
        uploadToCloudinary: async () => {
          throw new Error('Should not upload without generated video');
        },
        publishDestination: async () => {
          throw new Error('Should not publish without generated video');
        },
      });

      const { run } = await engine.startProductionRun({
        ownerUserId: 'usr_1',
        prompt: 'Photorealistic coastal storm sequence',
        mode: 'realistic_cinematic',
        cinematicProviderId: 'runway-api',
        durationSeconds: 10,
        aspectRatio: '16:9',
        resolution: '1280x720',
        fps: 24,
        destinations: ['youtube'],
        publishConfig: {
          title: 'Coastal Storm',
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
          ownerAuthorized: true,
          autoPublishSelected: true,
        },
      });

      const blockedRun = await waitForRunCondition(engine, run.id, (r) => r.status === 'blocked');
      assert.equal(synfigCalled, false);
      assert.equal(blockedRun.finalReport, null);
      assert.equal(blockedRun.stages.find((s) => s.id === 'story_generation')?.status, 'completed');
      assert.equal(blockedRun.stages.find((s) => s.id === 'video_generation')?.status, 'blocked');
      assert.match(blockedRun.blockerReason ?? '', /RUNWAY_API_KEY|approval/i);
    });

    await test('Transient errors retry with exponential backoff; partial publish failure preserves Facebook & retries only YouTube', async () => {
      resetLocalFiles();
      const repo = new FileRepository();
      const store = new ProductionRunStore();
      const queue = new OrchestrationQueue();
      let renderAttempts = 0;
      let fbCalls = 0;
      let ytCalls = 0;
      let ytShouldFail = true;

      const engine = new PipelineEngine({
        store,
        queue,
        repo,
        backoffBaseMs: 5,
        plan2d: async ({ prompt }) => makeFake2dManifest(prompt),
        planCinematic: async ({ prompt }) => makeFakeCinematicManifest(prompt),
        synthesizeTts: async (line) => ({
          lineId: line.id,
          wavBuffer: Buffer.alloc(1600, 1),
          durationSeconds: 1.5,
          rmsEnvelope: [0.3],
          modelUsed: 'gemini-3.8-flash-lite-tts',
        }),
        render2dEpisode: async () => {
          renderAttempts += 1;
          if (renderAttempts === 1) {
            return {
              ok: false,
              blocked: false,
              permanent: false,
              externalRunId: null,
              externalRunUrl: null,
              localVideoPath: null,
              probe: null,
              framesRendered: null,
              error: 'GitHub temporary 502 Bad Gateway',
            };
          }
          return {
            ok: true,
            blocked: false,
            permanent: false,
            externalRunId: 'gh_2',
            externalRunUrl: null,
            localVideoPath: sampleMp4Path,
            probe: await probeMediaStreams(sampleMp4Path),
            framesRendered: 120,
            error: null,
          };
        },
        generateCinematicVideo: async () => {
          throw new Error('unused');
        },
        probeMedia: probeMediaStreams,
        uploadToCloudinary: async ({ run }) => ({
          ok: true,
          assetId: `cld_${run.id}`,
          publicId: `frameforge/${run.id}`,
          secureUrl: `https://res.cloudinary.com/demo/video/upload/${run.id}.mp4`,
          checksumSha256: 'hash1',
          sizeBytes: 2048,
          error: null,
        }),
        publishDestination: async ({ platform }) => {
          if (platform === 'facebook_page') {
            fbCalls += 1;
            return {
              result: {
                platform,
                status: 'published',
                pageId: 'pg_1',
                pageName: 'Studio Page',
                postId: 'fb_post_777',
                postUrl: 'https://www.facebook.com/pg_1/videos/777',
                attempts: 1,
                error: null,
                publishedAt: new Date().toISOString(),
              },
            };
          }
          ytCalls += 1;
          if (ytShouldFail) {
            return {
              transient: true,
              blocked: false,
              result: {
                platform: 'youtube',
                status: 'failed',
                pageId: null,
                pageName: null,
                postId: null,
                postUrl: null,
                attempts: 1,
                error: 'YouTube temporary 503 service unavailable',
                publishedAt: null,
              },
            };
          }
          return {
            result: {
              platform: 'youtube',
              status: 'published',
              pageId: null,
              pageName: null,
              postId: 'yt_777',
              postUrl: 'https://www.youtube.com/watch?v=yt_777',
              attempts: 1,
              error: null,
              publishedAt: new Date().toISOString(),
            },
          };
        },
      });

      const { run } = await engine.startProductionRun({
        ownerUserId: 'usr_1',
        prompt: 'Retry & partial publishing resilience test',
        mode: '2d_cartoon',
        durationSeconds: 15,
        aspectRatio: '16:9',
        resolution: '640x360',
        fps: 24,
        destinations: ['facebook_page', 'youtube'],
        publishConfig: {
          title: 'Resilience Test',
          description: '',
          caption: '',
          hashtags: [],
          thumbnailUrl: null,
          privacyStatus: 'private',
          scheduledPublishTime: null,
          facebookPageId: 'pg_1',
          youtubeTags: [],
          youtubeCategoryId: '1',
          youtubePlaylistId: null,
          ownerAuthorized: true,
          autoPublishSelected: true,
          autoApprovePublishing: true,
        },
      });

      const failedRun = await waitForRunCondition(engine, run.id, (r) => r.status === 'failed');
      assert.equal(renderAttempts, 2, 'Animation rendering should have retried transient 502 once and succeeded');
      assert.equal(fbCalls, 1);
      assert.equal(failedRun.stages.find((s) => s.id === 'facebook_publishing')?.status, 'completed');
      assert.equal(failedRun.stages.find((s) => s.id === 'youtube_publishing')?.status, 'failed');
      assert.equal(failedRun.finalReport, null);

      // Now allow YouTube to succeed and retry the run -> Facebook MUST NOT be called a second time
      ytShouldFail = false;
      await engine.retryRun(run.id);
      const recovered = await waitForRunCondition(engine, run.id, (r) => r.status === 'completed');
      assert.equal(fbCalls, 1, 'Facebook publish result must be preserved without duplicate posting');
      assert.ok(ytCalls > 1);
      assert.equal(recovered.finalReport?.completed, true);
      assert.equal(recovered.finalReport?.facebookResult?.postId, 'fb_post_777');
      assert.equal(recovered.finalReport?.youtubeResult?.postId, 'yt_777');
    });

    await test('Pause and Resume preserve already-completed stage checkpoints', async () => {
      resetLocalFiles();
      const repo = new FileRepository();
      const store = new ProductionRunStore();
      const queue = new OrchestrationQueue();
      let storyPlanCount = 0;

      const engine = new PipelineEngine({
        store,
        queue,
        repo,
        backoffBaseMs: 5,
        plan2d: async ({ prompt }) => {
          storyPlanCount += 1;
          await new Promise((r) => setTimeout(r, 80));
          return makeFake2dManifest(prompt);
        },
        planCinematic: async ({ prompt }) => makeFakeCinematicManifest(prompt),
        synthesizeTts: async (line) => ({
          lineId: line.id,
          wavBuffer: Buffer.alloc(1600, 1),
          durationSeconds: 1.5,
          rmsEnvelope: [0.3],
          modelUsed: 'gemini-3.8-flash-lite-tts',
        }),
        render2dEpisode: async () => ({
          ok: true,
          blocked: false,
          permanent: false,
          externalRunId: null,
          externalRunUrl: null,
          localVideoPath: sampleMp4Path,
          probe: await probeMediaStreams(sampleMp4Path),
          framesRendered: 100,
          error: null,
        }),
        generateCinematicVideo: async () => {
          throw new Error('unused');
        },
        probeMedia: probeMediaStreams,
        uploadToCloudinary: async ({ run }) => ({
          ok: true,
          assetId: `cld_${run.id}`,
          publicId: `frameforge/${run.id}`,
          secureUrl: `https://res.cloudinary.com/demo/video/upload/${run.id}.mp4`,
          checksumSha256: 'hash2',
          sizeBytes: 2048,
          error: null,
        }),
        publishDestination: async () => {
          throw new Error('unused');
        },
      });

      const { run } = await engine.startProductionRun({
        ownerUserId: 'usr_1',
        prompt: 'Pause and resume preservation test',
        mode: '2d_cartoon',
        durationSeconds: 15,
        aspectRatio: '16:9',
        resolution: '640x360',
        fps: 24,
        destinations: [],
        publishConfig: {
          title: 'Pause Test',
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
        },
      });

      await waitForRunCondition(
        engine,
        run.id,
        (r) => r.stages.find((s) => s.id === 'story_generation')?.status === 'completed',
      );
      const paused = await engine.pauseRun(run.id);
      assert.equal(paused?.status, 'paused');

      await engine.resumeRun(run.id);
      const finished = await waitForRunCondition(engine, run.id, (r) => r.status === 'completed');
      assert.equal(storyPlanCount, 1, 'Story planning must not re-run after resume');
      assert.equal(finished.finalReport?.completed, true);
    });

    await test('YouTube adapter handles OAuth token refresh, resumable MP4 upload, permanent 401 errors, and secret redaction', async () => {
      const happyFetch: typeof fetch = async (url, init) => {
        const u = String(url);
        if (u.includes('oauth2.googleapis.com/token')) {
          return new Response(JSON.stringify({ access_token: 'ya29.fake_access_token' }), { status: 200 });
        }
        if (u.includes('upload/youtube/v3/videos') && init?.method === 'POST') {
          return new Response(null, {
            status: 200,
            headers: { Location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=up1' },
          });
        }
        if (u.includes('upload_id=up1') && init?.method === 'PUT') {
          return new Response(JSON.stringify({ id: 'ytVideo123' }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: 'unexpected url' }), { status: 500 });
      };

      const res = await publishToYouTube({
        videoUrl: 'https://res.cloudinary.com/demo/video/upload/v1/ep.mp4',
        localVideoPath: sampleMp4Path,
        title: 'Test YouTube Upload',
        description: 'Automated test',
        privacyStatus: 'private',
        fetchImpl: happyFetch,
      });
      assert.equal(res.ok, true);
      assert.equal(res.postId, 'ytVideo123');
      assert.equal(res.postUrl, 'https://www.youtube.com/watch?v=ytVideo123');

      const badAuthFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            error: 'invalid_client',
            error_description: 'Secret yt-client-secret-value or ya29.leakedtoken rejected',
          }),
          { status: 401 },
        );
      const denied = await publishToYouTube({
        videoUrl: 'https://res.cloudinary.com/demo/video/upload/v1/ep.mp4',
        localVideoPath: sampleMp4Path,
        title: 'Bad Auth',
        description: '',
        fetchImpl: badAuthFetch,
      });
      assert.equal(denied.ok, false);
      assert.equal(denied.permanentError, true);
      assert.ok(!denied.error?.includes('yt-client-secret-value'));
      assert.ok(!denied.error?.includes('ya29.leakedtoken'));
    });

    await test('Video preview state gating prevents premature/black player and verifies HTTP Range/HEAD MP4 streaming', async () => {
      resetLocalFiles();
      const repo = new FileRepository();
      const store = new ProductionRunStore();
      const queue = new OrchestrationQueue();
      const engine = new PipelineEngine({ store, queue, repo, backoffBaseMs: 5 });
      const app = createApp({ repoOverride: repo, pipelineEngineOverride: engine });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      const tempMp4Path = path.join(ARTIFACTS_DIR, `preview_verify_${Date.now()}.mp4`);
      fs.copyFileSync(sampleMp4Path, tempMp4Path);
      createdArtifactFiles.push(tempMp4Path);
      const expectedBytes = fs.readFileSync(tempMp4Path);
      const verifiedProbe = await probeMediaStreams(tempMp4Path);
      assert.equal(verifiedProbe.valid, true);

      try {
        const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify({ email: 'previewadmin@frameforge.test', password: 'StrongPassword123!' }),
        });
        assert.equal(setupRes.status, 201);
        const cookie = setupRes.headers.get('set-cookie')?.split(';')[0] ?? '';

        const now = new Date().toISOString();
        const stages = buildStagePlan('2d_cartoon', []);
        for (const st of stages) {
          if (st.order <= 9) st.status = 'completed';
          else if (st.id === 'audio_mixing') st.status = 'running';
        }

        const inProgressRun: ProductionRun = {
          id: 'prod_preview_verify_1',
          idempotencyKey: 'idem_preview_verify_1',
          ownerUserId: 'env_admin',
          title: 'Preview Verification Artifact Run',
          prompt: 'Verify MP4 streaming without dispatching worker',
          mode: '2d_cartoon',
          cinematicProviderId: null,
          durationSeconds: 15,
          aspectRatio: '16:9',
          resolution: '640x360',
          fps: 24,
          status: 'running',
          currentStageId: 'audio_mixing',
          linkedJobId: null,
          publishJobId: null,
          destinations: [],
          publishConfig: {
            title: 'Preview Verification',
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
          },
          storyboard: null,
          stages,
          assets: {
            // Even if animation_rendering set localVideoPath + probe early, quality_verification has NOT completed yet.
            localVideoPath: path.basename(tempMp4Path),
            videoProbe: verifiedProbe,
          },
          logs: [],
          finalReport: null,
          blockerReason: null,
          errorMessage: null,
          estimatedCostUsd: 0,
          createdAt: now,
          updatedAt: now,
          startedAt: now,
          completedAt: null,
        };
        await store.save(inProgressRun, 'snapshot');

        // Basename path resolves safely inside ARTIFACTS_DIR
        assert.equal(resolveRunVideoPath(inProgressRun), path.resolve(tempMp4Path));

        // 1. While still in audio_mixing (quality_verification incomplete), preview state stays 'rendering' and video endpoint returns 409
        const earlyRunJson = (await (await fetch(`${baseUrl}/api/pipeline/runs/${inProgressRun.id}`, {
          headers: { Cookie: cookie },
        })).json()) as { run: ProductionRun };
        const renderingPreview = resolveProductionVideoPreview(
          earlyRunJson.run as never,
          (id) => `/api/pipeline/runs/${id}/video`,
        );
        assert.equal(renderingPreview.kind, 'rendering');

        const earlyVidRes = await fetch(`${baseUrl}/api/pipeline/runs/${inProgressRun.id}/video`, {
          headers: { Cookie: cookie },
        });
        assert.equal(earlyVidRes.status, 409);

        // 2. Unauthenticated request returns 401
        const unauthVidRes = await fetch(`${baseUrl}/api/pipeline/runs/${inProgressRun.id}/video`);
        assert.equal(unauthVidRes.status, 401);

        // 3. Mark quality_verification completed -> now preview is 'playable' and streams real MP4 with Range + HEAD support
        await store.mutate(inProgressRun.id, (r) => {
          for (const st of r.stages) st.status = 'completed';
          r.status = 'completed';
          r.currentStageId = null;
          r.completedAt = now;
          r.finalReport = {
            completed: true,
            completedAt: now,
            mode: '2d_cartoon',
            durationSeconds: verifiedProbe.durationSeconds,
            resolution: '640x360',
            fps: 24,
            videoCodec: verifiedProbe.videoCodec,
            audioCodec: verifiedProbe.audioCodec,
            qualityCheckPassed: true,
            qualitySummary: 'FFprobe passed',
            cloudinaryUploaded: false,
            cloudinaryUrl: null,
            cloudinaryAssetId: null,
            facebookSelected: false,
            facebookResult: null,
            youtubeSelected: false,
            youtubeResult: null,
            publishedUrls: [],
            totalProductionTimeMs: 1200,
            warnings: [],
          };
        });

        const readyRunJson = (await (await fetch(`${baseUrl}/api/pipeline/runs/${inProgressRun.id}`, {
          headers: { Cookie: cookie },
        })).json()) as { run: ProductionRun };
        assert.equal(readyRunJson.run.assets.localVideoAvailable, true);
        const playablePreview = resolveProductionVideoPreview(
          readyRunJson.run as never,
          (id) => `/api/pipeline/runs/${id}/video`,
        );
        assert.equal(playablePreview.kind, 'playable');

        const headRes = await fetch(`${baseUrl}/api/pipeline/runs/${inProgressRun.id}/video`, {
          method: 'HEAD',
          headers: { Cookie: cookie },
        });
        assert.equal(headRes.status, 200);
        assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
        assert.equal(headRes.headers.get('content-type'), 'video/mp4');
        assert.equal(Number(headRes.headers.get('content-length')), expectedBytes.length);

        const rangeRes = await fetch(`${baseUrl}/api/pipeline/runs/${inProgressRun.id}/video`, {
          headers: { Cookie: cookie, Range: 'bytes=0-1023' },
        });
        assert.equal(rangeRes.status, 206);
        assert.equal(rangeRes.headers.get('content-range'), `bytes 0-1023/${expectedBytes.length}`);
        const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
        assert.equal(rangeBuf.length, 1024);
        assert.equal(rangeBuf.subarray(4, 8).toString('ascii'), 'ftyp');
        assert.ok(rangeBuf.equals(expectedBytes.subarray(0, 1024)));

        const fullRes = await fetch(`${baseUrl}/api/pipeline/runs/${inProgressRun.id}/video`, {
          headers: { Cookie: cookie },
        });
        assert.equal(fullRes.status, 200);
        const fullBuf = Buffer.from(await fullRes.arrayBuffer());
        assert.ok(fullBuf.equals(expectedBytes));

        const badRangeRes = await fetch(`${baseUrl}/api/pipeline/runs/${inProgressRun.id}/video`, {
          headers: { Cookie: cookie, Range: `bytes=${expectedBytes.length + 500}-` },
        });
        assert.equal(badRangeRes.status, 416);

        // 4. Simulate ephemeral disk cleanup -> API must NOT report missing local file as playable (prevents black 404 player)
        fs.unlinkSync(tempMp4Path);
        const afterWipeJson = (await (await fetch(`${baseUrl}/api/pipeline/runs/${inProgressRun.id}`, {
          headers: { Cookie: cookie },
        })).json()) as { run: ProductionRun };
        assert.equal(afterWipeJson.run.assets.localVideoAvailable, false);
        assert.equal(afterWipeJson.run.assets.localVideoPath, null);
        const ephemeralMissingPreview = resolveProductionVideoPreview(
          afterWipeJson.run as never,
          (id) => `/api/pipeline/runs/${id}/video`,
        );
        assert.equal(ephemeralMissingPreview.kind, 'unavailable_ephemeral');

        const missingVidRes = await fetch(`${baseUrl}/api/pipeline/runs/${inProgressRun.id}/video`, {
          headers: { Cookie: cookie },
        });
        assert.equal(missingVidRes.status, 404);
        assert.match(describeMediaElementError(4, 404, 'Local video file is unavailable'), /unavailable/i);
        assert.match(describeMediaElementError(4, 401), /401/);
      } finally {
        server.close();
      }
    });

    await test('Owner approval gate pauses before social posting and supports Approve, Cancel Publishing, Request Changes, and Independent Destination Retry', async () => {
      resetLocalFiles();
      const repo = new FileRepository();
      const store = new ProductionRunStore();
      const queue = new OrchestrationQueue();
      let fbCalls = 0;
      let ytCalls = 0;
      let ytShouldFail = false;

      const engine = new PipelineEngine({
        store,
        queue,
        repo,
        backoffBaseMs: 5,
        plan2d: async ({ prompt }) => makeFake2dManifest(prompt),
        planCinematic: async ({ prompt }) => makeFakeCinematicManifest(prompt),
        synthesizeTts: async (line) => ({
          lineId: line.id,
          wavBuffer: Buffer.alloc(1600, 1),
          durationSeconds: 1.5,
          rmsEnvelope: [0.3],
          modelUsed: 'gemini-3.8-flash-lite-tts',
        }),
        render2dEpisode: async () => ({
          ok: true,
          blocked: false,
          permanent: false,
          externalRunId: 'gh_gate_1',
          externalRunUrl: null,
          localVideoPath: sampleMp4Path,
          probe: await probeMediaStreams(sampleMp4Path),
          framesRendered: 120,
          error: null,
        }),
        generateCinematicVideo: async () => {
          throw new Error('unused');
        },
        probeMedia: probeMediaStreams,
        uploadToCloudinary: async ({ run }) => ({
          ok: true,
          assetId: `cld_${run.id}`,
          publicId: `frameforge/${run.id}`,
          secureUrl: `https://res.cloudinary.com/demo/video/upload/${run.id}.mp4`,
          checksumSha256: 'sha256_gate',
          sizeBytes: fs.statSync(sampleMp4Path).size,
          error: null,
        }),
        publishDestination: async ({ platform }) => {
          if (platform === 'facebook_page') {
            fbCalls += 1;
            return {
              result: {
                platform,
                status: 'published',
                pageId: 'pg_gate',
                pageName: 'Gate Page',
                postId: 'fb_gate_1',
                postUrl: 'https://www.facebook.com/pg_gate/videos/1',
                attempts: 1,
                error: null,
                publishedAt: new Date().toISOString(),
              },
            };
          }
          ytCalls += 1;
          if (ytShouldFail) {
            return {
              transient: false,
              blocked: false,
              result: {
                platform: 'youtube',
                status: 'failed',
                pageId: null,
                pageName: 'YouTube Data API v3',
                postId: null,
                postUrl: null,
                attempts: 1,
                error: 'YouTube upload rejected: quota limit',
                publishedAt: null,
              },
            };
          }
          return {
            result: {
              platform: 'youtube',
              status: 'published',
              pageId: null,
              pageName: 'YouTube Data API v3',
              postId: 'yt_gate_1',
              postUrl: 'https://www.youtube.com/watch?v=yt_gate_1',
              attempts: 1,
              error: null,
              publishedAt: new Date().toISOString(),
            },
          };
        },
      });

      const app = createApp({ repoOverride: repo, pipelineEngineOverride: engine });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      try {
        const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify({ email: 'gateadmin@frameforge.test', password: 'StrongPassword123!' }),
        });
        assert.equal(setupRes.status, 201);
        const cookie = setupRes.headers.get('set-cookie')?.split(';')[0] ?? '';
        const csrf = ((await setupRes.json()) as { csrfToken: string }).csrfToken;

        // 1. Start run with default autoApprovePublishing=false
        const startRes = await fetch(`${baseUrl}/api/pipeline/runs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: cookie,
            'X-CSRF-Token': csrf,
          },
          body: JSON.stringify({
            title: 'Approval Gate Test',
            prompt: 'A clockwork fox calibrates a mountain observatory',
            mode: '2d_cartoon',
            durationSeconds: 15,
            aspectRatio: '16:9',
            resolution: '640x360',
            fps: 24,
            destinations: ['facebook_page', 'youtube'],
            publishConfig: {
              title: 'Observatory Fox',
              privacyStatus: 'private',
              ownerAuthorized: true,
            },
          }),
        });
        assert.equal(startRes.status, 201);
        const run1 = ((await startRes.json()) as { run: ProductionRun }).run;

        const awaiting = await waitForRunCondition(
          engine,
          run1.id,
          (r) => r.status === 'paused' && r.assets.ownerApproval?.status === 'pending_review',
        );
        assert.equal(fbCalls, 0, 'Facebook publishing must wait for owner approval');
        assert.equal(ytCalls, 0, 'YouTube publishing must wait for owner approval');
        assert.equal(awaiting.assets.publishResults?.facebook_page?.status, 'waiting_approval');
        assert.equal(awaiting.assets.publishResults?.youtube?.status, 'waiting_approval');
        assert.equal(awaiting.stages.find((s) => s.id === 'quality_verification')?.status, 'completed');
        assert.equal(awaiting.stages.find((s) => s.id === 'cloudinary_upload')?.status, 'completed');

        // 2. Request changes -> clears video & restarts cleanly back to pending_review
        const changeRes = await fetch(`${baseUrl}/api/pipeline/runs/${run1.id}/request-changes`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: cookie,
            'X-CSRF-Token': csrf,
          },
          body: JSON.stringify({ note: 'Add brighter twilight stars' }),
        });
        assert.equal(changeRes.status, 200);
        const changedRun = await waitForRunCondition(
          engine,
          run1.id,
          (r) => r.status === 'paused' && r.assets.ownerApproval?.status === 'pending_review',
        );
        assert.match(changedRun.prompt, /Add brighter twilight stars/);
        assert.equal(fbCalls, 0);

        // 3. Force YouTube failure while Facebook succeeds, then approve via HTTP API
        ytShouldFail = true;
        const approveRes = await fetch(`${baseUrl}/api/pipeline/runs/${run1.id}/approve`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: cookie,
            'X-CSRF-Token': csrf,
          },
          body: JSON.stringify({}),
        });
        assert.equal(approveRes.status, 200);

        const partialFail = await waitForRunCondition(engine, run1.id, (r) => r.status === 'failed');
        assert.equal(fbCalls, 1);
        assert.equal(ytCalls, 1);
        assert.equal(partialFail.assets.publishResults?.facebook_page?.status, 'published');
        assert.equal(partialFail.assets.publishResults?.facebook_page?.postId, 'fb_gate_1');
        assert.equal(partialFail.assets.publishResults?.youtube?.status, 'failed');

        // 4. Independent YouTube retry via HTTP endpoint preserves Facebook and retries ONLY YouTube
        ytShouldFail = false;
        const retryYtRes = await fetch(`${baseUrl}/api/pipeline/runs/${run1.id}/publish/youtube/retry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: cookie,
            'X-CSRF-Token': csrf,
          },
        });
        assert.equal(retryYtRes.status, 200);

        const completedAfterYtRetry = await waitForRunCondition(
          engine,
          run1.id,
          (r) => r.status === 'completed',
        );
        assert.equal(fbCalls, 1, 'Independent YouTube retry must not re-post to Facebook');
        assert.equal(ytCalls, 2);
        assert.equal(completedAfterYtRetry.finalReport?.facebookResult?.postId, 'fb_gate_1');
        assert.equal(completedAfterYtRetry.finalReport?.youtubeResult?.postId, 'yt_gate_1');

        // 5. Second run: owner cancels publishing -> keeps video & skips social posts
        const startRes2 = await fetch(`${baseUrl}/api/pipeline/runs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: cookie,
            'X-CSRF-Token': csrf,
          },
          body: JSON.stringify({
            title: 'Cancel Publishing Keeps Video',
            prompt: 'A quiet lantern boat drifts across a mirror lake',
            mode: '2d_cartoon',
            durationSeconds: 15,
            aspectRatio: '16:9',
            resolution: '640x360',
            fps: 24,
            destinations: ['facebook_page', 'youtube'],
            publishConfig: {
              title: 'Lantern Boat',
              privacyStatus: 'private',
              ownerAuthorized: true,
            },
          }),
        });
        assert.equal(startRes2.status, 201);
        const run2 = ((await startRes2.json()) as { run: ProductionRun }).run;

        await waitForRunCondition(
          engine,
          run2.id,
          (r) => r.status === 'paused' && r.assets.ownerApproval?.status === 'pending_review',
        );

        const cancelPubRes = await fetch(`${baseUrl}/api/pipeline/runs/${run2.id}/cancel-publishing`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: cookie,
            'X-CSRF-Token': csrf,
          },
          body: JSON.stringify({ reason: 'Download locally only' }),
        });
        assert.equal(cancelPubRes.status, 200);

        const completedNoSocial = await waitForRunCondition(
          engine,
          run2.id,
          (r) => r.status === 'completed',
        );
        assert.equal(fbCalls, 1, 'Cancelled publishing must never invoke Facebook adapter');
        assert.equal(ytCalls, 2, 'Cancelled publishing must never invoke YouTube adapter');
        assert.equal(completedNoSocial.assets.ownerApproval?.status, 'publishing_cancelled');
        assert.equal(completedNoSocial.assets.publishResults?.facebook_page?.status, 'skipped');
        assert.equal(completedNoSocial.assets.publishResults?.youtube?.status, 'skipped');
        assert.equal(completedNoSocial.finalReport?.cloudinaryUploaded, true);
        assert.equal(completedNoSocial.finalReport?.publishedUrls.length, 0);
      } finally {
        server.close();
      }
    });

    await test('Timeline mapper adapts steps cleanly, computes slow-with-heartbeat vs stuck detection, and formats destination cards', () => {
      const stages2d = buildStagePlan('2d_cartoon', ['facebook_page', 'youtube'], 30);
      const baseNow = Date.parse('2026-12-24T10:00:00.000Z');
      stages2d[0].status = 'completed';
      stages2d[0].startedAt = '2026-12-24T09:50:00.000Z';
      stages2d[0].completedAt = '2026-12-24T09:50:01.000Z';
      stages2d[0].durationMs = 1000;
      const renderStage = stages2d.find((s) => s.id === 'animation_rendering')!;
      renderStage.status = 'running';
      renderStage.startedAt = '2026-12-24T09:50:00.000Z';
      renderStage.lastActivityAt = '2026-12-24T09:59:50.000Z';
      renderStage.expectedDurationMs = 180_000;
      renderStage.progressPercent = null;

      const sampleRun: ProductionRun = {
        id: 'prod_timeline_test',
        idempotencyKey: 'idem_timeline',
        ownerUserId: 'usr_1',
        title: 'Timeline Diagnostics Run',
        prompt: 'Verify timeline steps',
        mode: '2d_cartoon',
        cinematicProviderId: null,
        durationSeconds: 30,
        aspectRatio: '16:9',
        resolution: '1280x720',
        fps: 24,
        status: 'running',
        currentStageId: 'animation_rendering',
        linkedJobId: null,
        publishJobId: null,
        destinations: ['facebook_page', 'youtube'],
        publishConfig: {
          title: 'Timeline Test',
          description: '',
          caption: '',
          hashtags: [],
          thumbnailUrl: null,
          privacyStatus: 'private',
          scheduledPublishTime: null,
          facebookPageId: null,
          youtubeTags: [],
          youtubeCategoryId: '22',
          youtubePlaylistId: null,
          ownerAuthorized: true,
          autoPublishSelected: true,
          autoApprovePublishing: false,
        },
        storyboard: null,
        stages: stages2d,
        assets: {
          videoProbe: {
            valid: true,
            width: 1280,
            height: 720,
            fps: 24,
            durationSeconds: 30,
            videoCodec: 'h264',
            audioCodec: 'aac',
            sizeBytes: 1024,
            error: null,
          },
          cloudinary: {
            uploaded: true,
            assetId: 'cld_tl',
            publicId: 'frameforge/tl',
            secureUrl: 'https://res.cloudinary.com/demo/video/upload/tl.mp4',
            checksumSha256: 'abc',
            sizeBytes: 1024,
            thumbnailUrl: null,
          },
          ownerApproval: {
            status: 'approved',
            requestedAt: '2026-12-24T09:55:00.000Z',
            decidedAt: '2026-12-24T09:56:00.000Z',
            decidedBy: 'usr_1',
            mode: 'manual',
            note: null,
          },
          publishResults: {
            facebook_page: {
              platform: 'facebook_page',
              status: 'published',
              pageId: 'pg1',
              pageName: 'Studio Page',
              postId: 'fb_99',
              postUrl: 'https://www.facebook.com/pg1/videos/99',
              attempts: 1,
              error: null,
              publishedAt: '2026-12-24T09:57:00.000Z',
            },
            youtube: {
              platform: 'youtube',
              status: 'failed',
              pageId: null,
              pageName: 'YouTube Data API v3',
              postId: null,
              postUrl: null,
              attempts: 1,
              error: 'Temporary upload error',
              publishedAt: null,
            },
          },
        },
        logs: [],
        finalReport: null,
        blockerReason: null,
        errorMessage: null,
        estimatedCostUsd: 0,
        createdAt: '2026-12-24T09:50:00.000Z',
        updatedAt: '2026-12-24T09:59:50.000Z',
        startedAt: '2026-12-24T09:50:00.000Z',
        completedAt: null,
      };

      const steps = buildHorizontalTimeline(sampleRun as never, baseNow);
      assert.equal(steps.length, 9, '2D + FB + YT run has all 9 horizontal timeline steps');
      const renderStep = steps.find((s) => s.key === 'production_render')!;
      assert.equal(renderStep.progressPercent, null);
      assert.match(renderStep.progressText, /progress unavailable/i);
      assert.equal(renderStep.isSlowActive, true, 'Recent 10s heartbeat marks slow active, not stuck');
      assert.equal(renderStep.isStuck, false);

      // Now simulate stale heartbeat (> 120s) -> marks isStuck=true
      renderStage.lastActivityAt = '2026-12-24T09:55:00.000Z';
      const stuckTiming = computeStageTimingHealth([renderStage], baseNow, false);
      assert.equal(stuckTiming.isStuck, true);
      assert.ok(stuckTiming.stuckReason);

      // Independent destination cards
      const cards = buildDestinationCards(sampleRun as never);
      assert.equal(cards.length, 2);
      const fbCard = cards.find((c) => c.key === 'facebook')!;
      const ytCard = cards.find((c) => c.key === 'youtube')!;
      assert.equal(fbCard.statusLabel, 'Published successfully');
      assert.equal(fbCard.canRetry, false);
      assert.equal(ytCard.statusLabel, 'Failed');
      assert.equal(ytCard.canRetry, true);

      // Storage-only cinematic run only renders 6 stages
      const cinStages = buildStagePlan('realistic_cinematic', [], 30);
      const cinRun: ProductionRun = {
        ...sampleRun,
        mode: 'realistic_cinematic',
        destinations: [],
        stages: cinStages,
        assets: {},
      };
      const cinSteps = buildHorizontalTimeline(cinRun as never, baseNow);
      assert.equal(cinSteps.length, 6);
      assert.ok(!cinSteps.some((s) => s.key === 'owner_approval' || s.key === 'facebook_publishing' || s.key === 'youtube_publishing'));
      assert.equal(cinSteps.find((s) => s.key === 'production_render')?.shortTitle, 'Cinematic Gen');
    });

    console.log(`\nAutomated pipeline tests: ${passed} passed`);
  } finally {
    process.env = savedEnv;
    for (const file of createdArtifactFiles) {
      if (fs.existsSync(file)) fs.rmSync(file, { force: true });
    }
    if (hadExistingRunsFile && previousRunsFileContent !== null) {
      fs.writeFileSync(runsBackupPath, previousRunsFileContent, 'utf-8');
    } else if (fs.existsSync(runsBackupPath)) {
      fs.rmSync(runsBackupPath, { force: true });
    }
    if (hadExistingStateFile && previousStateFileContent !== null) {
      fs.writeFileSync(stateBackupPath, previousStateFileContent, 'utf-8');
    } else if (fs.existsSync(stateBackupPath)) {
      fs.rmSync(stateBackupPath, { force: true });
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
