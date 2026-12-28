import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  assembleCinematicEpisode,
  buildKenBurnsFilterGraph,
  buildLayeredParallaxFilterGraph,
  buildShotMovementPlan,
  computeExpectedAssembledDuration,
  listMovementProfiles,
  renderCinematicShotClip,
  selectMotionProfileForShot,
} from '../server/engines/cinematic/movementEngine.ts';
import {
  BANGLA_DEFAULT_LANGUAGE,
  NARRATOR_DEFAULT_VOICE,
  applyOptionalVocalBurst,
  buildBanglaVoiceDirection,
  detectBanglaDeliveryEmotion,
  segmentBanglaText,
  synthesizeBanglaLineWithCache,
  validateTtsAudioQuality,
} from '../server/engines/cinematic/banglaTts.ts';
import { runCinematicQualityChecks } from '../server/engines/cinematic/qualityControl.ts';
import { computeTtsCacheKey } from '../server/engines/cartoon2d/audioEngine.ts';
import {
  ImageQuotaLedger,
  QUOTA_CATEGORIES,
  UnifiedQuotaGovernance,
} from '../server/engines/images/quotaLedger.ts';
import { calculateCinematicMonthlyCapacity } from '../server/capacity/calculator.ts';
import { CloudinaryStorageAdapter } from '../server/storage/cloudinaryAdapter.ts';

const execFileAsync = promisify(execFile);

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

function makeTestWavBuffer(durationSec = 1.0, sampleRate = 24000, amplitude = 0.4): Buffer {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const val = Math.max(-1, Math.min(1, Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude));
    buf.writeInt16LE(Math.round(val * 32767), 44 + i * 2);
  }
  return buf;
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-prompt2-test-'));
  try {
    await test('Movement profile catalog includes all cinematic profiles and avoids back-to-back repeats', () => {
      const profiles = listMovementProfiles();
      assert.ok(profiles.length >= 12);
      const shots = [
        {
          id: 'shot_01', index: 1, durationSeconds: 4, location: 'City', cameraLens: '24mm',
          cameraMovement: 'Slow establishing wide pan', lighting: 'Dawn', subjectAction: 'Street awakens',
          characterIds: [], visualPrompt: 'City at dawn', negativePrompt: '', dialogueText: '', speakerId: null, status: 'planned' as const,
        },
        {
          id: 'shot_02', index: 2, durationSeconds: 4, location: 'Alley', cameraLens: '50mm',
          cameraMovement: 'Mystery shadow pull back', lighting: 'Night fog', subjectAction: 'Silhouette stops',
          characterIds: [], visualPrompt: 'Foggy alley', negativePrompt: '', dialogueText: '', speakerId: null, status: 'planned' as const,
        },
        {
          id: 'shot_03', index: 3, durationSeconds: 4, location: 'Alley', cameraLens: '50mm',
          cameraMovement: 'Mystery shadow pull back', lighting: 'Night fog', subjectAction: 'Turns slowly',
          characterIds: [], visualPrompt: 'Foggy alley turn', negativePrompt: '', dialogueText: '', speakerId: null, status: 'planned' as const,
        },
      ];
      const plan = buildShotMovementPlan(shots, { intensity: 'balanced' });
      assert.equal(plan.length, 3);
      assert.equal(plan[0].profileId, 'wide_establish');
      assert.equal(plan[1].profileId, 'mystery_reveal');
      assert.notEqual(plan[2].profileId, plan[1].profileId);
      assert.equal(plan[0].parallaxMode, 'ken_burns_flat');
      assert.equal(plan[2].transitionOut, 'cut');
    });

    await test('Ken Burns filter graph uses even dims, bounded oversample, exact frames, and yuv420p', () => {
      const plan = selectMotionProfileForShot({
        id: 's1', index: 1, durationSeconds: 3, cameraMovement: 'tilt up', cameraLens: '35mm',
        lighting: 'Day', subjectAction: 'Looks up', dialogueText: '',
      });
      const kb = buildKenBurnsFilterGraph({ width: 640, height: 360, fps: 24, plan });
      assert.equal(kb.mode, 'ken_burns_flat');
      assert.equal(kb.totalFrames, 72);
      assert.ok(kb.filter.includes('zoompan='));
      assert.ok(kb.filter.includes('setsar=1'));
      assert.ok(kb.filter.includes('format=yuv420p'));
      assert.ok(kb.honestyNote.toLowerCase().includes('ken burns'));
    });

    await test('Layered parallax refuses fake parallax for 1 image and activates only for >= 2 distinct real layers', async () => {
      const bgPath = path.join(tmpDir, 'layer_bg.png');
      const fgPath = path.join(tmpDir, 'layer_fg.png');
      await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=0x1e3a8a:s=320x180:d=1', '-frames:v', '1', bgPath]);
      await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=0x22c55e@0.5:s=320x180:d=1', '-vf', 'format=rgba', '-frames:v', '1', fgPath]);

      const plan = selectMotionProfileForShot({
        id: 's_para', index: 1, durationSeconds: 2, cameraMovement: 'pan right', cameraLens: '35mm',
        lighting: 'Day', subjectAction: 'Walk', dialogueText: '',
      });

      const flatGraph = buildLayeredParallaxFilterGraph({
        width: 320, height: 180, fps: 24, plan,
        layers: { backgroundPath: bgPath },
      });
      assert.equal(flatGraph.mode, 'ken_burns_flat');

      const dupGraph = buildLayeredParallaxFilterGraph({
        width: 320, height: 180, fps: 24, plan,
        layers: { backgroundPath: bgPath, foregroundPath: bgPath },
      });
      assert.equal(dupGraph.mode, 'ken_burns_flat');

      const realGraph = buildLayeredParallaxFilterGraph({
        width: 320, height: 180, fps: 24, plan,
        layers: { backgroundPath: bgPath, foregroundPath: fgPath },
      });
      assert.equal(realGraph.mode, 'layered_parallax');
      assert.equal(realGraph.inputPaths.length, 2);
      assert.ok(realGraph.filterComplex.includes('overlay='));
    });

    await test('Real FFmpeg shot render, xfade assembly, and QC pass (plus blackdetect catches pure black MP4)', async () => {
      const img1 = path.join(tmpDir, 'shot1.png');
      const img2 = path.join(tmpDir, 'shot2.png');
      await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=s=320x180:d=1', '-frames:v', '1', img1]);
      await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'smptebars=s=320x180:d=1', '-frames:v', '1', img2]);

      const plan1 = selectMotionProfileForShot({
        id: 's1', index: 1, durationSeconds: 1.5, cameraMovement: 'zoom in', cameraLens: '35mm',
        lighting: 'Day', subjectAction: 'A', dialogueText: '',
      }, { isFirstShot: true });
      const plan2 = selectMotionProfileForShot({
        id: 's2', index: 2, durationSeconds: 1.5, cameraMovement: 'pan left', cameraLens: '50mm',
        lighting: 'Day', subjectAction: 'B', dialogueText: '',
      }, { previousProfile: plan1.profileId, isLastShot: true });

      const clip1 = path.join(tmpDir, 'clip1.mp4');
      const clip2 = path.join(tmpDir, 'clip2.mp4');
      const r1 = await renderCinematicShotClip({ imagePath: img1, outputMp4Path: clip1, width: 320, height: 180, fps: 24, plan: plan1 });
      const r2 = await renderCinematicShotClip({ imagePath: img2, outputMp4Path: clip2, width: 320, height: 180, fps: 24, plan: plan2 });
      assert.equal(r1.ok, true, r1.error ?? 'clip1 failed');
      assert.equal(r2.ok, true, r2.error ?? 'clip2 failed');
      assert.equal(r1.mode, 'ken_burns_flat');

      const outMp4 = path.join(tmpDir, 'assembled.mp4');
      const expectedDur = computeExpectedAssembledDuration([
        { durationSeconds: 1.5, transitionOut: plan1.transitionOut, transitionDurationSeconds: plan1.transitionDurationSeconds },
        { durationSeconds: 1.5, transitionOut: plan2.transitionOut, transitionDurationSeconds: plan2.transitionDurationSeconds },
      ]);
      const assembled = await assembleCinematicEpisode({
        segments: [
          { clipPath: clip1, durationSeconds: 1.5, transitionOut: plan1.transitionOut, transitionDurationSeconds: plan1.transitionDurationSeconds },
          { clipPath: clip2, durationSeconds: 1.5, transitionOut: plan2.transitionOut, transitionDurationSeconds: plan2.transitionDurationSeconds },
        ],
        outputMp4Path: outMp4,
        width: 320,
        height: 180,
        fps: 24,
      });
      assert.equal(assembled.ok, true, assembled.error ?? 'assembly failed');

      const qcPass = await runCinematicQualityChecks({
        videoPath: outMp4,
        expectedWidth: 320,
        expectedHeight: 180,
        expectedFps: 24,
        expectedDurationSeconds: expectedDur,
        requireAudio: false,
      });
      assert.equal(qcPass.passed, true, `QC failed: ${qcPass.errors.join('; ')}`);

      // Pure black MP4 should fail blackdetect check.
      const blackMp4 = path.join(tmpDir, 'black.mp4');
      await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:d=2:r=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', blackMp4]);
      const qcBlack = await runCinematicQualityChecks({ videoPath: blackMp4, requireAudio: false });
      assert.equal(qcBlack.passed, false);
      assert.ok(qcBlack.blackSegments.length >= 1);
    });

    await test('Bangla (bn-BD) TTS direction preserves voice identity, narrator separation, vocal burst gating, and cache isolation', async () => {
      assert.equal(BANGLA_DEFAULT_LANGUAGE, 'bn-BD');
      assert.equal(detectBanglaDeliveryEmotion('হাহা, এটা দারুণ মজা!'), 'funny');
      assert.equal(detectBanglaDeliveryEmotion('আমার খুব মন খারাপ লাগছে।'), 'sad');
      assert.equal(detectBanglaDeliveryEmotion('ফিসফিস করে বলো, কেউ যেন না শোনে।'), 'whisper');
      assert.equal(detectBanglaDeliveryEmotion('আজকের গল্প শুরু হলো।', null, true), 'narration');

      // Vocal burst tags NEVER added to lite model or neutral/sad lines.
      assert.equal(applyOptionalVocalBurst('হাহা দারুণ!', 'funny', 'gemini-3.8-flash-lite-tts', true).applied, false);
      assert.equal(applyOptionalVocalBurst('মন খারাপ', 'sad', 'gemini-3.8-flash-tts', true).applied, false);
      assert.equal(applyOptionalVocalBurst('হাহা দারুণ!', 'funny', 'gemini-3.8-flash-tts', true).applied, true);

      // Distinct narrator voice when cast uses default narrator voice.
      const narratorDir = buildBanglaVoiceDirection({
        text: 'ঢাকার পুরনো গলিতে সন্ধ্যা নেমে এলো।',
        isNarrator: true,
        castVoicesInUse: [NARRATOR_DEFAULT_VOICE, 'Kore'],
      });
      assert.equal(narratorDir.language, 'bn-BD');
      assert.notEqual(narratorDir.voiceId, NARRATOR_DEFAULT_VOICE);
      assert.notEqual(narratorDir.voiceId, 'Kore');

      // Bangla sentence segmentation on । marker.
      const segs = segmentBanglaText('প্রথম বাক্য এখানে শেষ। দ্বিতীয় বাক্য একটু বড় করে লেখা হলো। তৃতীয় বাক্য এখানে!', 45);
      assert.ok(segs.length >= 2);

      // Cache key isolation between en-US (v1) and bn-BD (v2).
      const enKey = computeTtsCacheKey({ text: 'Hello', voiceId: 'Kore', style: 'Calm', modelUsed: 'gemini-3.8-flash-lite-tts' });
      const bnKey = computeTtsCacheKey({ text: 'Hello', voiceId: 'Kore', style: 'Calm', modelUsed: 'gemini-3.8-flash-lite-tts', language: 'bn-BD' });
      assert.notEqual(enKey, bnKey);

      // Mocked synthesis cache reuse & WAV quality check.
      let synthCalls = 0;
      const fakeWav = makeTestWavBuffer(1.2, 24000, 0.35);
      const mockSynth = async (line: { id: string }, _char?: unknown, opts?: { language?: string }) => {
        synthCalls += 1;
        assert.equal(opts?.language, 'bn-BD');
        return {
          lineId: line.id,
          wavBuffer: fakeWav,
          durationSeconds: 1.2,
          rmsEnvelope: [0.3],
          modelUsed: 'gemini-3.8-flash-lite-tts' as const,
        };
      };
      const cacheDir = path.join(tmpDir, 'tts-cache');
      const first = await synthesizeBanglaLineWithCache({
        lineId: 'bn_1', text: 'তুমি কেমন আছো?', speakerId: 'rima', speakerVoiceId: 'Kore',
        cacheDir, synthesizer: mockSynth as never,
      });
      const second = await synthesizeBanglaLineWithCache({
        lineId: 'bn_1', text: 'তুমি কেমন আছো?', speakerId: 'rima', speakerVoiceId: 'Kore',
        cacheDir, synthesizer: mockSynth as never,
      });
      assert.equal(synthCalls, 1);
      assert.equal(first.audio.cacheHit, false);
      assert.equal(second.audio.cacheHit, true);
      assert.equal(first.quality.valid, true);

      const clippedCheck = validateTtsAudioQuality(makeTestWavBuffer(0.5, 24000, 1.0));
      assert.ok(clippedCheck.metrics.clippedSamples > 0 || clippedCheck.metrics.peakAmplitude > 0.99);
    });

    await test('Unified 11-category quota governance enforces fail-closed limits, pause/resume, idempotency, and zero double counting', async () => {
      const ledgerFile = path.join(tmpDir, 'img-ledger.json');
      const govFile = path.join(tmpDir, 'gov.json');
      const imgLedger = new ImageQuotaLedger({ filePath: ledgerFile, usePostgres: false });
      const gov = new UnifiedQuotaGovernance({ imageLedger: imgLedger, filePath: govFile, usePostgres: false });

      const initial = await gov.getSummary();
      assert.equal(initial.categories.length, QUOTA_CATEGORIES.length);
      assert.equal(QUOTA_CATEGORIES.length, 11);
      assert.ok(QUOTA_CATEGORIES.includes('openrouter_planning'));
      assert.equal(initial.paidFallbackEnabled, false);

      // Fail-closed before verification.
      const blocked = await gov.checkAndRecordUsage({
        category: 'gemini_tts', provider: 'gemini', units: 1, usageSource: 'estimated_unreported',
      });
      assert.equal(blocked.allowed, false);
      assert.equal(blocked.reason, 'unverified_limit');

      // Configure verified cap & test enforcement + idempotency.
      await gov.updateCategoryConfig('gemini_tts', { dailyLimit: 2, monthlyLimit: 5, verified: true }, 'admin-1');
      const ok1 = await gov.checkAndRecordUsage({
        category: 'gemini_tts', provider: 'gemini', units: 1, usageSource: 'estimated_unreported', idempotencyKey: 'tts-k1',
      });
      assert.equal(ok1.allowed, true);
      const dup = await gov.checkAndRecordUsage({
        category: 'gemini_tts', provider: 'gemini', units: 1, usageSource: 'estimated_unreported', idempotencyKey: 'tts-k1',
      });
      assert.equal(dup.allowed, false);
      assert.equal(dup.reason, 'duplicate');
      const ok2 = await gov.checkAndRecordUsage({
        category: 'gemini_tts', provider: 'gemini', units: 1, usageSource: 'provider_reported', idempotencyKey: 'tts-k2',
      });
      assert.equal(ok2.allowed, true);
      const overDaily = await gov.checkAndRecordUsage({
        category: 'gemini_tts', provider: 'gemini', units: 1, usageSource: 'estimated_unreported', idempotencyKey: 'tts-k3',
      });
      assert.equal(overDaily.allowed, false);
      assert.equal(overDaily.reason, 'daily_limit_reached');

      // Global pause / resume.
      await gov.setGlobalPaused(true, 'admin-1');
      await gov.updateCategoryConfig('gemini_planning', { dailyLimit: 10, monthlyLimit: 100, verified: true }, 'admin-1');
      const pausedHit = await gov.checkAndRecordUsage({
        category: 'gemini_planning', provider: 'gemini', units: 1, usageSource: 'estimated_unreported',
      });
      assert.equal(pausedHit.allowed, false);
      assert.equal(pausedHit.reason, 'global_paused');
      await gov.setGlobalPaused(false, 'admin-1');
      const afterResume = await gov.checkAndRecordUsage({
        category: 'gemini_planning', provider: 'gemini', units: 1, usageSource: 'estimated_unreported',
      });
      assert.equal(afterResume.allowed, true);

      const finalSum = await gov.getSummary();
      const ttsCat = finalSum.categories.find((c) => c.config.category === 'gemini_tts')!;
      assert.equal(ttsCat.dailyUsed, 2);
      assert.equal(ttsCat.providerReportedMonthly, 1);
      assert.equal(ttsCat.estimatedUnreportedMonthly, 1);
    });

    await test('Cinematic capacity report & Cloudinary tracked usage helper report honest estimates', () => {
      const cap = calculateCinematicMonthlyCapacity({ episodesPerMonth: 30, episodeDurationMinutes: 10 });
      assert.equal(cap.target.totalFinishedMinutesPerMonth, 300);
      assert.equal(cap.target.mandatoryPaidAiSpendUsd, 0);
      assert.equal(cap.benchmarkStatus, 'not_proven_until_real_authorized_benchmark');
      assert.equal(cap.cloudinary.multiBitrateMatrix.length, 4);
      assert.ok(cap.githubActions.inspectedWorkflows.length >= 2);

      const tracked = CloudinaryStorageAdapter.summarizeTrackedUsage({
        productionVideos: [{ sizeBytes: 1000, uploaded: true }, { sizeBytes: 0, uploaded: false, failed: true }],
        sceneImages: [{ sizeBytes: 500, status: 'generated' }, { sizeBytes: 500, status: 'reused' }],
        characterRefs: [{ sizeBytes: 250, status: 'approved' }],
        thumbnails: [{ sizeBytes: 300, hasComposited: true }],
      });
      assert.equal(tracked.dataSource, 'tracked_metadata_estimate');
      assert.equal(tracked.totalStoredBytes, 2050);
      assert.equal(tracked.failedUploads, 1);
      assert.equal(tracked.duplicateSkipped, 1);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

void run();
