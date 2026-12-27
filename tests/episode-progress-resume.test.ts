import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EpisodeProgressTracker,
  buildSceneCacheFilePath,
  buildSceneCacheKey,
  buildSceneStoragePublicId,
  computeManifestHash,
  computeSceneContentHash,
  initOrLoadEpisodeProgress,
  loadProgressRecord,
} from '../server/engines/cartoon2d/episodeProgress.ts';
import {
  runEpisodePipeline,
  type SceneCloudinaryClient,
} from '../server/engines/cartoon2d/episodeRunner.ts';
import type {
  EpisodeManifest,
  QualityValidationReport,
  SceneSpec,
} from '../server/engines/cartoon2d/types.ts';
import { CloudinaryStorageAdapter } from '../server/storage/cloudinaryAdapter.ts';
import {
  PROGRESS_STALE_MS,
  shouldShowRunningLight,
} from '../src/components/EpisodeProgressTracker.tsx';

function makeScene(id: string, index: number, text: string): SceneSpec {
  return {
    id,
    index,
    title: `Scene ${index + 1}`,
    durationSeconds: 3,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'Bright park',
    timeOfDay: 'day',
    cameraMove: 'static',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.4,
    characters: [
      {
        characterId: 'hero',
        positionX: 0,
        facing: 'right',
        expression: 'happy',
        action: 'talk',
      },
    ],
    dialogue: [
      {
        id: `d_${id}`,
        speakerId: 'hero',
        text,
        emotion: 'happy',
        startOffsetSeconds: 0.2,
        estimatedDurationSeconds: 1.5,
      },
    ],
    musicCues: [
      {
        mood: 'upbeat',
        intensity: 0.4,
        startOffsetSeconds: 0,
        durationSeconds: 3,
        sfxTag: null,
      },
    ],
    actionSummary: `Hero says ${text}`,
  };
}

function makeManifest(id: string, scenes: SceneSpec[]): EpisodeManifest {
  return {
    schemaVersion: 1,
    id,
    title: `Episode ${id}`,
    synopsis: 'Test synopsis',
    genre: 'comedy',
    audience: 'all-ages',
    language: 'en-US',
    fps: 24,
    width: 640,
    height: 360,
    targetDurationSeconds: scenes.length * 3,
    totalPlannedDurationSeconds: scenes.length * 3,
    characters: [
      {
        id: 'hero',
        name: 'Hero',
        role: 'lead',
        description: 'Friendly cartoon lead',
        personality: 'cheerful',
        voiceId: 'Puck',
        voiceStyle: 'warm',
        heightScale: 1,
        buildScale: 1,
        palette: {
          skinHex: '#f1c27d',
          hairHex: '#2b1b12',
          shirtHex: '#2563eb',
          pantsHex: '#1e293b',
          accentHex: '#facc15',
        },
        rigVersion: '1.0',
      },
    ],
    scenes,
    storyArc: {
      hook: 'hook',
      setup: 'setup',
      conflict: 'conflict',
      climax: 'climax',
      resolution: 'resolution',
    },
    engine: 'synfig',
    secondaryEngineEvaluated: {
      name: 'OpenToonz',
      adopted: false,
      rationale: 'Synfig selected for deterministic XML rigs.',
    },
    createdAt: '2026-12-27T00:00:00.000Z',
  };
}

function makeQaReport(filePath: string): QualityValidationReport {
  const sizeBytes = fs.existsSync(filePath) ? fs.statSync(filePath).size : 1024;
  return {
    valid: true,
    filePath,
    sizeBytes,
    checksumSha256: 'abc123',
    hasVideo: true,
    hasAudio: true,
    videoCodec: 'h264',
    audioCodec: 'aac',
    width: 640,
    height: 360,
    fps: 24,
    videoDurationSeconds: 9,
    audioDurationSeconds: 9,
    avDriftSeconds: 0.01,
    errors: [],
    warnings: [],
  };
}

function makeInMemoryCloudinary(options?: {
  configured?: boolean;
  failUploads?: boolean;
}): {
  client: SceneCloudinaryClient;
  uploadedKeys: string[];
  checkCalls: string[];
  downloadCalls: string[];
  store: Map<string, { data: Buffer; url: string }>;
} {
  const configured = options?.configured ?? true;
  const failUploads = options?.failUploads ?? false;
  const uploadedKeys: string[] = [];
  const checkCalls: string[] = [];
  const downloadCalls: string[] = [];
  const store = new Map<string, { data: Buffer; url: string }>();

  const client: SceneCloudinaryClient = {
    isConfigured: () => configured,
    checkExists: async (key) => {
      checkCalls.push(key);
      const item = store.get(key);
      return { exists: Boolean(item), url: item?.url ?? null };
    },
    downloadScene: async (key) => {
      downloadCalls.push(key);
      const item = store.get(key);
      if (!item) return { ok: false, data: null, message: 'not found' };
      return { ok: true, data: Buffer.from(item.data), message: 'ok' };
    },
    uploadVideo: async ({ key, data }) => {
      if (failUploads) {
        return {
          ok: false,
          publicId: null,
          secureUrl: null,
          message: 'simulated upload outage',
        };
      }
      uploadedKeys.push(key);
      const url = `https://res.cloudinary.com/demo/video/upload/v123/${key}`;
      store.set(key, { data: Buffer.from(data), url });
      return { ok: true, publicId: key.replace(/\.mp4$/, ''), secureUrl: url, message: 'ok' };
    },
  };

  return { client, uploadedKeys, checkCalls, downloadCalls, store };
}

async function runTests() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-progress-resume-'));

  try {
    // 1. Test progress record transitions and retry reusing already-done scenes.
    {
      const outDir = path.join(tmpRoot, 'case1-partial-retry');
      const progressPath = path.join(outDir, 'progress.json');
      const logs: string[] = [];
      const manifest = makeManifest('ep_alpha', [
        makeScene('scene_01', 0, 'Hello'),
        makeScene('scene_02', 1, 'World'),
        makeScene('scene_03', 2, 'Again'),
      ]);

      // First run: scene_01 and scene_02 succeed, scene_03 fails.
      let failedOnce = false;
      await assert.rejects(
        () =>
          runEpisodePipeline({
            manifest,
            outDir,
            progressPath,
            cloudinary: makeInMemoryCloudinary({ configured: false }).client,
            logger: (m) => logs.push(m),
            renderScene: async (scene, targetPath) => {
              if (scene.id === 'scene_03' && !failedOnce) {
                failedOnce = true;
                throw new Error('Synfig crashed on scene_03');
              }
              fs.writeFileSync(targetPath, `video:${scene.id}`);
            },
            runAudio: async () => ({
              segments: manifest.scenes.map((s) => ({
                videoPath: path.join(outDir, 'scenes', s.id, 'scene.mp4'),
                audioPath: path.join(outDir, 'scenes', s.id, 'audio.wav'),
                durationSeconds: s.durationSeconds,
                transitionOut: s.transitionOut,
                transitionDurationSeconds: s.transitionDurationSeconds,
              })),
              audioSummary: { ttsStatus: 'no_dialogue' },
            }),
            joinScenes: async ({ outputMp4Path }) => {
              fs.writeFileSync(outputMp4Path, 'final-episode-mp4');
            },
            validateFinalVideo: async (finalPath) => makeQaReport(finalPath),
          }),
        /Synfig crashed on scene_03/,
      );

      const afterFail = loadProgressRecord(progressPath);
      assert.ok(afterFail, 'progress.json must exist after failure');
      assert.equal(afterFail.episodeId, 'ep_alpha');
      assert.equal(afterFail.manifestHash, computeManifestHash(manifest));
      assert.equal(afterFail.status, 'failed');
      assert.equal(afterFail.scenes[0].status, 'done');
      assert.equal(afterFail.scenes[0].sceneId, 'scene_01');
      assert.ok(afterFail.scenes[0].startedAt && afterFail.scenes[0].endedAt);
      assert.ok(afterFail.scenes[0].filePath);
      assert.equal(afterFail.scenes[1].status, 'done');
      assert.equal(afterFail.scenes[2].status, 'failed');
      assert.match(afterFail.scenes[2].error ?? '', /Synfig crashed on scene_03/);
      assert.equal(afterFail.assembly.audio.status, 'waiting');
      assert.equal(afterFail.assembly.join.status, 'waiting');
      assert.equal(afterFail.assembly.final_video.status, 'waiting');

      // Second run (retry): scene_01 and scene_02 reused, ONLY scene_03 rendered.
      logs.length = 0;
      const res = await runEpisodePipeline({
        manifest,
        outDir,
        progressPath,
        cloudinary: makeInMemoryCloudinary({ configured: false }).client,
        logger: (m) => logs.push(m),
        renderScene: async (scene, targetPath) => {
          fs.writeFileSync(targetPath, `video:${scene.id}:retry`);
        },
        runAudio: async () => ({
          segments: manifest.scenes.map((s) => ({
            videoPath: path.join(outDir, 'scenes', s.id, 'scene.mp4'),
            audioPath: path.join(outDir, 'scenes', s.id, 'audio.wav'),
            durationSeconds: s.durationSeconds,
            transitionOut: s.transitionOut,
            transitionDurationSeconds: s.transitionDurationSeconds,
          })),
          audioSummary: { ttsStatus: 'no_dialogue' },
        }),
        joinScenes: async ({ outputMp4Path }) => {
          fs.writeFileSync(outputMp4Path, 'final-episode-mp4');
        },
        validateFinalVideo: async (finalPath) => makeQaReport(finalPath),
      });

      assert.deepEqual(res.reusedScenes, ['scene_01', 'scene_02']);
      assert.deepEqual(res.renderedScenes, ['scene_03']);
      assert.ok(logs.some((l) => l.includes('Scene scene_01: reused')));
      assert.ok(logs.some((l) => l.includes('Scene scene_02: reused')));
      assert.ok(logs.some((l) => l.includes('Scene scene_03: rendering')));
      assert.equal(res.progress.status, 'completed');
      assert.equal(res.progress.scenes[0].reused, true);
      assert.equal(res.progress.scenes[1].reused, true);
      assert.equal(res.progress.scenes[2].reused, false);
      assert.equal(res.progress.assembly.audio.status, 'done');
      assert.equal(res.progress.assembly.join.status, 'done');
      assert.equal(res.progress.assembly.final_video.status, 'done');
      assert.ok(res.progress.assembly.final_video.filePath?.endsWith('episode.mp4'));
      console.log('PASS: Partial retry reuses done scenes and renders only missing scene');
    }

    // 2. Test changed scene is re-rendered while unchanged scenes are reused.
    {
      const outDir = path.join(tmpRoot, 'case2-changed-scene');
      const manifestV1 = makeManifest('ep_edit', [
        makeScene('scene_01', 0, 'Original 1'),
        makeScene('scene_02', 1, 'Original 2'),
        makeScene('scene_03', 2, 'Original 3'),
      ]);

      await runEpisodePipeline({
        manifest: manifestV1,
        outDir,
        cloudinary: makeInMemoryCloudinary({ configured: false }).client,
        logger: () => {},
        renderScene: async (scene, targetPath) => {
          fs.writeFileSync(targetPath, `v1:${scene.id}`);
        },
        runAudio: async () => ({ segments: [], audioSummary: {} }),
        joinScenes: async ({ outputMp4Path }) => fs.writeFileSync(outputMp4Path, 'v1'),
        validateFinalVideo: async (p) => makeQaReport(p),
      });

      const manifestV2 = makeManifest('ep_edit', [
        makeScene('scene_01', 0, 'Original 1'),
        makeScene('scene_02', 1, 'Updated dialogue for scene 2'),
        makeScene('scene_03', 2, 'Original 3'),
      ]);

      assert.notEqual(computeManifestHash(manifestV1), computeManifestHash(manifestV2));
      assert.equal(
        computeSceneContentHash(manifestV1, manifestV1.scenes[0]),
        computeSceneContentHash(manifestV2, manifestV2.scenes[0]),
      );
      assert.notEqual(
        computeSceneContentHash(manifestV1, manifestV1.scenes[1]),
        computeSceneContentHash(manifestV2, manifestV2.scenes[1]),
      );

      const res2 = await runEpisodePipeline({
        manifest: manifestV2,
        outDir,
        cloudinary: makeInMemoryCloudinary({ configured: false }).client,
        logger: () => {},
        renderScene: async (scene, targetPath) => {
          fs.writeFileSync(targetPath, `v2:${scene.id}`);
        },
        runAudio: async () => ({ segments: [], audioSummary: {} }),
        joinScenes: async ({ outputMp4Path }) => fs.writeFileSync(outputMp4Path, 'v2'),
        validateFinalVideo: async (p) => makeQaReport(p),
      });

      assert.deepEqual(res2.reusedScenes, ['scene_01', 'scene_03']);
      assert.deepEqual(res2.renderedScenes, ['scene_02']);
      assert.equal(res2.progress.manifestHash, computeManifestHash(manifestV2));
      console.log('PASS: Changed scene re-renders while unchanged scenes are reused');
    }

    // 3. Test different episodes never reuse each other's cached scenes.
    {
      const sharedCacheDir = path.join(tmpRoot, 'shared-scene-cache');
      const scenes = [makeScene('scene_01', 0, 'Same dialogue')];
      const epA = makeManifest('episode_A', scenes);
      const epB = makeManifest('episode_B', scenes);

      const hashA = computeSceneContentHash(epA, epA.scenes[0]);
      const hashB = computeSceneContentHash(epB, epB.scenes[0]);
      assert.notEqual(
        buildSceneCacheKey(epA.id, computeManifestHash(epA), hashA),
        buildSceneCacheKey(epB.id, computeManifestHash(epB), hashB),
      );
      assert.notEqual(
        buildSceneCacheFilePath(sharedCacheDir, epA.id, 'scene_01', hashA),
        buildSceneCacheFilePath(sharedCacheDir, epB.id, 'scene_01', hashB),
      );
      assert.notEqual(
        buildSceneStoragePublicId(epA.id, 'scene_01', hashA),
        buildSceneStoragePublicId(epB.id, 'scene_01', hashB),
      );

      await runEpisodePipeline({
        manifest: epA,
        outDir: path.join(tmpRoot, 'case3-epA'),
        sceneCacheDir: sharedCacheDir,
        cloudinary: makeInMemoryCloudinary({ configured: false }).client,
        logger: () => {},
        renderScene: async (scene, targetPath) => fs.writeFileSync(targetPath, `epA:${scene.id}`),
        runAudio: async () => ({ segments: [], audioSummary: {} }),
        joinScenes: async ({ outputMp4Path }) => fs.writeFileSync(outputMp4Path, 'epA'),
        validateFinalVideo: async (p) => makeQaReport(p),
      });

      const resB = await runEpisodePipeline({
        manifest: epB,
        outDir: path.join(tmpRoot, 'case3-epB'),
        sceneCacheDir: sharedCacheDir,
        cloudinary: makeInMemoryCloudinary({ configured: false }).client,
        logger: () => {},
        renderScene: async (scene, targetPath) => fs.writeFileSync(targetPath, `epB:${scene.id}`),
        runAudio: async () => ({ segments: [], audioSummary: {} }),
        joinScenes: async ({ outputMp4Path }) => fs.writeFileSync(outputMp4Path, 'epB'),
        validateFinalVideo: async (p) => makeQaReport(p),
      });

      assert.deepEqual(resB.reusedScenes, []);
      assert.deepEqual(resB.renderedScenes, ['scene_01']);
      console.log('PASS: Different episodes never reuse each other\'s cached scenes');
    }

    // 4. Test assembly failure followed by retry does NOT re-render any scenes.
    {
      const outDir = path.join(tmpRoot, 'case4-assembly-fail');
      const progressPath = path.join(outDir, 'progress.json');
      const manifest = makeManifest('ep_join_retry', [
        makeScene('scene_01', 0, 'One'),
        makeScene('scene_02', 1, 'Two'),
      ]);

      let renderCalls = 0;
      await assert.rejects(
        () =>
          runEpisodePipeline({
            manifest,
            outDir,
            progressPath,
            cloudinary: makeInMemoryCloudinary({ configured: false }).client,
            logger: () => {},
            renderScene: async (scene, targetPath) => {
              renderCalls += 1;
              fs.writeFileSync(targetPath, `scene:${scene.id}`);
            },
            runAudio: async () => ({ segments: [], audioSummary: {} }),
            joinScenes: async () => {
              throw new Error('FFmpeg concat failed: disk full');
            },
            validateFinalVideo: async (p) => makeQaReport(p),
          }),
        /FFmpeg concat failed/,
      );

      assert.equal(renderCalls, 2);
      const afterJoinFail = loadProgressRecord(progressPath);
      assert.ok(afterJoinFail);
      assert.equal(afterJoinFail.status, 'failed');
      assert.equal(afterJoinFail.scenes[0].status, 'done');
      assert.equal(afterJoinFail.scenes[1].status, 'done');
      assert.equal(afterJoinFail.assembly.audio.status, 'done');
      assert.equal(afterJoinFail.assembly.join.status, 'failed');
      assert.match(afterJoinFail.assembly.join.error ?? '', /FFmpeg concat failed/);
      assert.equal(afterJoinFail.assembly.final_video.status, 'waiting');

      const retryRes = await runEpisodePipeline({
        manifest,
        outDir,
        progressPath,
        cloudinary: makeInMemoryCloudinary({ configured: false }).client,
        logger: () => {},
        renderScene: async (scene, targetPath) => {
          renderCalls += 1;
          fs.writeFileSync(targetPath, `should-not-render:${scene.id}`);
        },
        runAudio: async () => ({ segments: [], audioSummary: {} }),
        joinScenes: async ({ outputMp4Path }) => {
          fs.writeFileSync(outputMp4Path, 'recovered-episode');
        },
        validateFinalVideo: async (p) => makeQaReport(p),
      });

      assert.equal(renderCalls, 2, 'retry after assembly failure must not re-render scenes');
      assert.deepEqual(retryRes.reusedScenes, ['scene_01', 'scene_02']);
      assert.deepEqual(retryRes.renderedScenes, []);
      assert.equal(retryRes.progress.status, 'completed');
      assert.equal(retryRes.progress.assembly.audio.status, 'done');
      assert.equal(retryRes.progress.assembly.join.status, 'done');
      assert.equal(retryRes.progress.assembly.final_video.status, 'done');
      console.log('PASS: Assembly failure retry skips all scene renders and finishes assembly');
    }

    // 5. Test progress record captures waiting/rendering/done/failed & assembly step statuses directly.
    {
      const progressPath = path.join(tmpRoot, 'case5-tracker', 'progress.json');
      const manifest = makeManifest('ep_tracker', [
        makeScene('scene_01', 0, 'A'),
        makeScene('scene_02', 1, 'B'),
      ]);
      const rec = initOrLoadEpisodeProgress({ manifest, progressPath });
      assert.equal(rec.scenes[0].status, 'waiting');
      assert.equal(rec.scenes[1].status, 'waiting');
      assert.equal(rec.assembly.audio.status, 'waiting');
      assert.equal(rec.assembly.join.status, 'waiting');
      assert.equal(rec.assembly.final_video.status, 'waiting');

      const tracker = new EpisodeProgressTracker(rec, progressPath);
      await tracker.markSceneRendering('scene_01');
      assert.equal(loadProgressRecord(progressPath)?.scenes[0].status, 'rendering');
      assert.equal(loadProgressRecord(progressPath)?.scenes[1].status, 'waiting');

      await tracker.markSceneDone('scene_01', { filePath: '/tmp/s1.mp4' });
      await tracker.markSceneFailed('scene_02', 'boom');
      const s = loadProgressRecord(progressPath);
      assert.equal(s?.scenes[0].status, 'done');
      assert.equal(s?.scenes[0].filePath, '/tmp/s1.mp4');
      assert.equal(s?.scenes[1].status, 'failed');
      assert.equal(s?.scenes[1].error, 'boom');
      assert.equal(s?.status, 'failed');

      await tracker.markAssemblyWorking('audio');
      assert.equal(loadProgressRecord(progressPath)?.assembly.audio.status, 'working');
      await tracker.markAssemblyDone('audio');
      await tracker.markAssemblyFailed('join', 'concat error');
      const s2 = loadProgressRecord(progressPath);
      assert.equal(s2?.assembly.audio.status, 'done');
      assert.equal(s2?.assembly.join.status, 'failed');
      assert.equal(s2?.assembly.join.error, 'concat error');
      assert.equal(s2?.assembly.final_video.status, 'waiting');
      console.log('PASS: Progress record immediately persists every scene and assembly transition');
    }

    // 6. Test Cloudinary reuse across cold local cache, upload-once deduplication, fail-safe outage, and preview URL.
    {
      const cloud = makeInMemoryCloudinary({ configured: true });
      const manifest = makeManifest('ep_cloud', [
        makeScene('scene_01', 0, 'Cloud one'),
        makeScene('scene_02', 1, 'Cloud two'),
      ]);

      // Run 1 on runner A: renders and uploads each scene once + final episode once.
      const run1 = await runEpisodePipeline({
        manifest,
        outDir: path.join(tmpRoot, 'case6-runnerA'),
        cloudinary: cloud.client,
        logger: () => {},
        renderScene: async (scene, targetPath) => fs.writeFileSync(targetPath, `cloud:${scene.id}`),
        runAudio: async () => ({ segments: [], audioSummary: {} }),
        joinScenes: async ({ outputMp4Path }) => fs.writeFileSync(outputMp4Path, 'final-cloud'),
        validateFinalVideo: async (p) => makeQaReport(p),
      });
      assert.equal(cloud.uploadedKeys.length, 3, '2 scenes + 1 final video uploaded once');
      assert.ok(run1.cloudinaryUrl?.includes('res.cloudinary.com'));
      assert.ok(
        run1.previewUrl?.includes('/video/upload/f_auto,q_auto:eco,w_640,c_limit/'),
        `Expected transformed preview URL, got: ${run1.previewUrl}`,
      );
      assert.equal(
        CloudinaryStorageAdapter.buildPreviewVideoUrl(null),
        null,
      );
      assert.equal(
        CloudinaryStorageAdapter.buildPreviewVideoUrl('https://example.com/video.mp4'),
        null,
      );

      // Run 2 on fresh runner B (empty local dir & cache): reuses BOTH scenes from Cloudinary, uploads 0 times!
      const run2 = await runEpisodePipeline({
        manifest,
        outDir: path.join(tmpRoot, 'case6-runnerB'),
        cloudinary: cloud.client,
        logger: () => {},
        renderScene: async () => {
          throw new Error('Should not re-render scene when present on Cloudinary');
        },
        runAudio: async () => ({ segments: [], audioSummary: {} }),
        joinScenes: async ({ outputMp4Path }) => fs.writeFileSync(outputMp4Path, 'final-cloud'),
        validateFinalVideo: async (p) => makeQaReport(p),
      });
      assert.deepEqual(run2.reusedScenes, ['scene_01', 'scene_02']);
      assert.deepEqual(run2.renderedScenes, []);
      assert.equal(cloud.downloadCalls.length, 2);
      assert.equal(cloud.uploadedKeys.length, 3, 'no duplicate uploads on retry');

      // Fail-safe: Cloudinary upload failure must NEVER fail rendering or lose finished files.
      const failingCloud = makeInMemoryCloudinary({ configured: true, failUploads: true });
      const failSafeRes = await runEpisodePipeline({
        manifest,
        outDir: path.join(tmpRoot, 'case6-failsafe'),
        cloudinary: failingCloud.client,
        logger: () => {},
        renderScene: async (scene, targetPath) => fs.writeFileSync(targetPath, `local:${scene.id}`),
        runAudio: async () => ({ segments: [], audioSummary: {} }),
        joinScenes: async ({ outputMp4Path }) => fs.writeFileSync(outputMp4Path, 'local-final'),
        validateFinalVideo: async (p) => makeQaReport(p),
      });
      assert.equal(failSafeRes.progress.status, 'completed');
      assert.equal(failSafeRes.cloudinaryUrl, null);
      assert.equal(failSafeRes.previewUrl, null);
      assert.equal(fs.existsSync(failSafeRes.finalMp4Path), true);
      console.log('PASS: Cloudinary reuses scenes on fresh runner, deduplicates uploads, builds preview URL, and fails safely');
    }

    // 7. Test running-light safety helper stops immediately on failure/stop/pause/cancel/complete/stale.
    {
      const now = Date.parse('2026-12-27T12:00:00.000Z');
      const freshIso = new Date(now - 5_000).toISOString();
      const staleIso = new Date(now - PROGRESS_STALE_MS - 1_000).toISOString();
      const baseRecord = initOrLoadEpisodeProgress({
        manifest: makeManifest('ep_light', [makeScene('scene_01', 0, 'Hi')]),
        progressPath: path.join(tmpRoot, 'case7-light', 'progress.json'),
        now: freshIso,
      });

      assert.equal(
        shouldShowRunningLight({ ...baseRecord, status: 'running', updatedAt: freshIso }, 'running', now),
        true,
      );
      assert.equal(
        shouldShowRunningLight({ ...baseRecord, status: 'running', updatedAt: freshIso }, 'retrying', now),
        true,
      );
      assert.equal(
        shouldShowRunningLight({ ...baseRecord, status: 'running', updatedAt: staleIso }, 'running', now),
        false,
        'light must stop when updates are stale',
      );
      for (const haltedRunStatus of ['failed', 'blocked', 'cancelled', 'paused', 'completed'] as const) {
        assert.equal(
          shouldShowRunningLight(
            { ...baseRecord, status: 'running', updatedAt: freshIso },
            haltedRunStatus,
            now,
          ),
          false,
          `light must be OFF for runStatus=${haltedRunStatus}`,
        );
      }
      for (const haltedProgressStatus of ['failed', 'stopped', 'completed', 'waiting'] as const) {
        assert.equal(
          shouldShowRunningLight(
            { ...baseRecord, status: haltedProgressStatus, updatedAt: freshIso },
            'running',
            now,
          ),
          false,
          `light must be OFF for progress.status=${haltedProgressStatus}`,
        );
      }
      console.log('PASS: Running light turns ON only when active+fresh and strictly OFF on failure/stop/stale');
    }

    console.log('\nALL 7 TEST GROUPS PASSED.');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('FAIL:', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
