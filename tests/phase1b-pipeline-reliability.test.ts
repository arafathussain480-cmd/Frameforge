import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { inspectWavFile, mixSceneAudioTrack } from '../server/engines/cartoon2d/audioEngine.ts';
import {
  assembleEpisodeMp4,
  computeSafeTransitionDuration,
  computeSceneTimeline,
  validateFinalEpisodeQuality,
} from '../server/engines/cartoon2d/episodeAssembler.ts';
import { analyzeSceneFrameHashes } from '../server/engines/cartoon2d/episodeProgress.ts';
import {
  computeEpisodeLipSyncAudioSignature,
  isValidWavFileOnDisk,
  recomputeEpisodeLipSync,
} from '../server/engines/cartoon2d/lipSync.ts';
import type { EpisodeManifest } from '../server/engines/cartoon2d/types.ts';
import { buildSubtitleBundle } from '../server/engines/media/subtitleEngine.ts';
import { VoiceAutomationManager } from '../server/engines/voice/voiceManager.ts';
import { VoiceAutomationStore } from '../server/engines/voice/voiceStore.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { buildStagePlan, PipelineEngine } from '../server/orchestration/pipelineEngine.ts';
import { ProductionRunStore } from '../server/orchestration/productionStore.ts';
import type { ProductionRun } from '../server/orchestration/types.ts';

const execFileAsync = promisify(execFile);

function makePcmWav(durationSeconds: number, fn: (t: number, dur: number) => number, sampleRate = 24000): Buffer {
  const numSamples = Math.max(1, Math.floor(durationSeconds * sampleRate));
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
    const sample = Math.max(-1, Math.min(1, fn(t, durationSeconds)));
    buf.writeInt16LE(Math.round(sample * 30000), 44 + i * 2);
  }
  return buf;
}

function makeTestManifest(id: string): EpisodeManifest {
  return {
    schemaVersion: 1,
    id,
    title: 'Phase 1B Test Episode',
    synopsis: 'Testing reliability',
    genre: 'test',
    audience: 'engineering',
    language: 'bn-BD',
    fps: 24,
    width: 320,
    height: 180,
    targetDurationSeconds: 6,
    totalPlannedDurationSeconds: 6,
    engine: 'synfig',
    secondaryEngineEvaluated: {
      name: 'OpenToonz',
      adopted: false,
      rationale: 'Preserved Synfig.',
    },
    createdAt: '2026-12-28T00:00:00.000Z',
    storyArc: { hook: 'h', setup: 's', conflict: 'c', climax: 'cl', resolution: 'r' },
    characters: [
      {
        id: 'mira',
        name: 'Mira',
        role: 'lead',
        description: 'Lead',
        personality: 'Kind',
        voiceId: 'Kore',
        voiceStyle: 'Warm',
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
    ],
    scenes: [
      {
        id: 'sc1',
        index: 1,
        title: 'Scene 1',
        durationSeconds: 3,
        backgroundPreset: 'sunny_park',
        backgroundDescription: 'Park',
        timeOfDay: 'day',
        cameraMove: 'static',
        transitionOut: 'fade',
        transitionDurationSeconds: 0.4,
        actionSummary: 'Talks',
        characters: [
          { characterId: 'mira', positionX: 0, facing: 'right', expression: 'happy', action: 'talk' },
        ],
        dialogue: [
          {
            id: 'l1',
            speakerId: 'mira',
            text: 'আমি ভালো আছি বন্ধু',
            emotion: 'happy',
            startOffsetSeconds: 0.2,
            estimatedDurationSeconds: 1.0,
          },
        ],
        musicCues: [{ mood: 'calm', intensity: 0.2, startOffsetSeconds: 0, durationSeconds: 3 }],
      },
      {
        id: 'sc2',
        index: 2,
        title: 'Scene 2',
        durationSeconds: 3,
        backgroundPreset: 'cozy_room',
        backgroundDescription: 'Room',
        timeOfDay: 'dusk',
        cameraMove: 'static',
        transitionOut: 'cut',
        transitionDurationSeconds: 0,
        actionSummary: 'Replies',
        characters: [
          { characterId: 'mira', positionX: 0, facing: 'right', expression: 'neutral', action: 'talk' },
        ],
        dialogue: [
          {
            id: 'l2',
            speakerId: 'mira',
            text: 'Hello there friend',
            emotion: 'neutral',
            startOffsetSeconds: 0.2,
            estimatedDurationSeconds: 1.0,
          },
        ],
        musicCues: [{ mood: 'calm', intensity: 0.2, startOffsetSeconds: 0, durationSeconds: 3 }],
      },
    ],
  };
}

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

async function main(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-phase1b-'));
  try {
    console.log('--- Phase 1B: 2D Cartoon Production Pipeline Reliability ---');

    await test('1. WAV validation, stale cue invalidation, and Bangla/English lip-sync signature updates', () => {
      const m = makeTestManifest('lip_sync_sig');
      const wavA = path.join(tmpRoot, 'line_a.wav');
      const wavB = path.join(tmpRoot, 'line_b.wav');
      const badWav = path.join(tmpRoot, 'corrupt.wav');

      // First half silent, second half loud
      fs.writeFileSync(wavA, makePcmWav(1.0, (t) => (t < 0.5 ? 0 : 0.7 * Math.sin(2 * Math.PI * 300 * t))));
      // Opposite: first half loud, second half silent
      fs.writeFileSync(wavB, makePcmWav(1.0, (t) => (t < 0.5 ? 0.7 * Math.sin(2 * Math.PI * 300 * t) : 0)));
      fs.writeFileSync(badWav, Buffer.from('NOT_A_WAV_FILE_DATA_00000000000000000000000000'));

      assert.equal(isValidWavFileOnDisk(wavA), true);
      assert.equal(isValidWavFileOnDisk(badWav), false);
      assert.equal(isValidWavFileOnDisk(path.join(tmpRoot, 'does_not_exist.wav')), false);

      // Seed stale bogus cue that must be wiped out on recompute.
      m.scenes[0].lipSyncCues = [{ speakerId: 'ghost', startFrame: 0, endFrame: 50, viseme: 'ah', openness: 1.0 }];
      m.scenes[0].dialogue[0].audioFilePath = wavA;
      m.scenes[1].dialogue[0].audioFilePath = wavB;

      const r1 = recomputeEpisodeLipSync(m);
      assert.equal(r1.totalWavLines, 2, 'Both Bangla and English WAVs must be processed');
      assert.equal(
        m.scenes[0].lipSyncCues!.some((c) => c.speakerId === 'ghost'),
        false,
        'Stale lipSyncCues must be invalidated before recomputing',
      );
      const earlyClosedA = m.scenes[0].lipSyncCues!.filter(
        (c) => c.viseme === 'closed' && c.startFrame <= 9 && c.endFrame >= 15,
      ).length;
      assert.ok(earlyClosedA >= 1, 'Bangla line with silent first half must have closed cue covering early frames');

      // Replace WAV A bytes in place with WAV B envelope — signature must change and cues update.
      const sig1 = computeEpisodeLipSyncAudioSignature(m);
      assert.equal(sig1, r1.signature);
      fs.copyFileSync(wavB, wavA);
      const sig2 = computeEpisodeLipSyncAudioSignature(m);
      assert.notEqual(sig2, sig1, 'Signature must change when WAV file bytes are replaced');

      const r2 = recomputeEpisodeLipSync(m);
      assert.equal(r2.signature, sig2);
      const lateClosedA = m.scenes[0].lipSyncCues!.filter(
        (c) => c.viseme === 'closed' && c.startFrame <= 21 && c.endFrame >= 27,
      ).length;
      assert.ok(lateClosedA >= 1, 'Replaced WAV with silent second half must move closed cue to late frames');
    });

    await test('2. VOICE-FILES-GUARD regenerates missing WAVs, recomputes lip-sync, avoids repeat TTS when valid, and refreshes on replaced WAV', async () => {
      const origCwd = process.cwd();
      const testWorkDir = path.join(tmpRoot, 'engine-cwd');
      fs.mkdirSync(testWorkDir, { recursive: true });
      process.chdir(testWorkDir);
      try {
        const store = new ProductionRunStore();
        const repo = new FileRepository();
        const voiceStore = new VoiceAutomationStore({
          filePath: path.join(testWorkDir, 'voice-store.json'),
          usePostgres: false,
        });

        let synthCallCount = 0;
        let wavePhase = 0;
        const synthFn = async (line: { id: string; text: string }) => {
          synthCallCount += 1;
          const wav =
            wavePhase === 0
              ? makePcmWav(0.8, (t) => (t < 0.4 ? 0 : 0.7 * Math.sin(2 * Math.PI * 330 * t)))
              : makePcmWav(0.8, (t) => (t < 0.4 ? 0.7 * Math.sin(2 * Math.PI * 330 * t) : 0));
          return {
            lineId: line.id,
            wavBuffer: wav,
            durationSeconds: 0.8,
            rmsEnvelope: [],
            modelUsed: 'gemini-3.8-flash-lite-tts' as const,
          };
        };

        const vm = new VoiceAutomationManager({ store: voiceStore, testSynthesizer: synthFn });
        const dispatchedRuns: ProductionRun[] = [];
        const outVideo = path.join(tmpRoot, 'dummy-out.mp4');
        fs.writeFileSync(outVideo, Buffer.alloc(4096, 1));

        const engine = new PipelineEngine({
          store,
          repo,
          voiceManager: vm,
          synthesizeTts: synthFn,
          render2dEpisode: async (run) => {
            dispatchedRuns.push(JSON.parse(JSON.stringify(run)) as ProductionRun);
            return {
              ok: true,
              blocked: false,
              permanent: false,
              externalRunId: 'test-run',
              externalRunUrl: null,
              localVideoPath: outVideo,
              probe: {
                valid: true,
                videoCodec: 'h264',
                audioCodec: 'aac',
                width: 320,
                height: 180,
                fps: 24,
                durationSeconds: 6,
                sizeBytes: 4096,
                error: null,
              },
              framesRendered: 144,
              progress: null,
              error: null,
            };
          },
        });

        const createdPaths = new Set<string>();
        const runNonce = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const now = new Date().toISOString();
        const created: ProductionRun = {
          id: `prod_phase1b_${runNonce}`,
          idempotencyKey: `idem_${runNonce}`,
          ownerUserId: 'test-owner',
          title: 'Phase 1B Voice Guard Test',
          prompt: 'Test voice guard recovery',
          mode: '2d_cartoon',
          cinematicProviderId: null,
          ttsLanguage: 'bn-BD',
          voiceProvider: 'auto',
          durationSeconds: 10,
          aspectRatio: '16:9',
          resolution: '320x180',
          fps: 24,
          status: 'running',
          currentStageId: 'animation_rendering',
          linkedJobId: null,
          publishJobId: null,
          destinations: [],
          publishConfig: {
            title: 'Phase 1B Voice Guard Test',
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
            ownerAuthorized: false,
            autoPublishSelected: false,
            autoApprovePublishing: false,
          },
          storyboard: null,
          stages: buildStagePlan('2d_cartoon', [], 10),
          assets: {},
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
        const manifest = makeTestManifest(created.id);
        manifest.scenes[0].dialogue[0].text = `আমি ভালো আছি বন্ধু ${runNonce}`;
        manifest.scenes[1].dialogue[0].text = `Hello there friend ${runNonce}`;
        // Inject stale cue pointing at nonexistent speaker.
        manifest.scenes[0].lipSyncCues = [
          { speakerId: 'stale_speaker', startFrame: 0, endFrame: 20, viseme: 'ah', openness: 1 },
        ];
        created.assets.manifest2d = manifest;
        await store.save(created, 'snapshot');

        const execStage = (stageId: string) =>
          (engine as unknown as { executeSingleStage: (id: string, st: string) => Promise<void> }).executeSingleStage(
            created.id,
            stageId,
          );

        try {
          // (A) First render: no WAVs exist yet -> VOICE-FILES-GUARD must regenerate voices AND recompute lip-sync!
          await execStage('animation_rendering');
          assert.ok(synthCallCount >= 2, `Expected TTS generation for 2 lines, got ${synthCallCount}`);
          const dispatch1 = dispatchedRuns[0];
          for (const sc of dispatch1.assets.manifest2d?.scenes ?? []) {
            for (const dl of sc.dialogue ?? []) {
              if (dl.audioFilePath) {
                createdPaths.add(dl.audioFilePath);
                createdPaths.add(dl.audioFilePath.replace(/\.wav$/i, '.json'));
              }
            }
          }
          assert.ok(dispatch1.assets.lipSyncAudioSignature, 'Signature must be stored after recovery');
          assert.equal(
            dispatch1.assets.manifest2d!.scenes[0].lipSyncCues!.some((c) => c.speakerId === 'stale_speaker'),
            false,
            'Stale cues must be invalidated and replaced before render2dEpisode dispatch',
          );
          const firstRunSig = dispatch1.assets.lipSyncAudioSignature;
          const callsAfterFirst = synthCallCount;

          // (B) Second render with valid untouched WAVs -> MUST NOT trigger repeated TTS!
          await execStage('animation_rendering');
          assert.equal(synthCallCount, callsAfterFirst, 'Valid WAVs must NOT cause unnecessary repeat TTS');
          assert.equal(dispatchedRuns[1].assets.lipSyncAudioSignature, firstRunSig);

          // (C) Replace one WAV file in place (simulating updated voice audio) -> NO repeat TTS, BUT lip-sync MUST recompute!
          wavePhase = 1;
          const l1WavPath = dispatchedRuns[1].assets.manifest2d!.scenes[0].dialogue[0].audioFilePath!;
          assert.ok(fs.existsSync(l1WavPath));
          fs.writeFileSync(
            l1WavPath,
            makePcmWav(0.8, (t) => (t < 0.4 ? 0.7 * Math.sin(2 * Math.PI * 440 * t) : 0)),
          );
          await execStage('animation_rendering');
          assert.equal(synthCallCount, callsAfterFirst, 'Valid replaced WAV must NOT trigger unnecessary repeat TTS');
          const thirdRunSig = dispatchedRuns[2].assets.lipSyncAudioSignature;
          assert.notEqual(thirdRunSig, firstRunSig, 'Signature must update after replaced WAV lip-sync recompute');
          assert.ok(
            dispatchedRuns[2].assets.manifest2d!.scenes[0].lipSyncCues!.every((c) => c.speakerId === 'mira'),
            'Recomputed cues must stay mapped to the right character',
          );
        } finally {
          for (const p of createdPaths) {
            try {
              if (fs.existsSync(p)) fs.unlinkSync(p);
            } catch {
              // Ignore cleanup errors
            }
          }
        }
      } finally {
        process.chdir(origCwd);
      }
    });

    await test('3. Hard cuts vs fades, transition type preservation, and very short scene clamping', () => {
      assert.equal(
        computeSafeTransitionDuration(
          { durationSeconds: 2.0, transitionOut: 'cut', transitionDurationSeconds: 0.5 },
          { durationSeconds: 2.0 },
        ),
        0,
        'Hard cut must always resolve to 0s overlap (never converted to 0.05s fade)',
      );
      assert.equal(
        computeSafeTransitionDuration(
          { durationSeconds: 0.1, transitionOut: 'fade', transitionDurationSeconds: 0.5 },
          { durationSeconds: 0.4 },
        ),
        0,
        'Very short scenes (<0.15s) must safely fall back to 0s overlap',
      );
      const clamped = computeSafeTransitionDuration(
        { durationSeconds: 0.4, transitionOut: 'wipeleft', transitionDurationSeconds: 0.7 },
        { durationSeconds: 0.5 },
      );
      assert.ok(clamped > 0 && clamped <= 0.18 + 1e-6, `Expected clamped <= 0.18s, got ${clamped}`);

      const tl = computeSceneTimeline([
        { durationSeconds: 2.0, transitionOut: 'fade', transitionDurationSeconds: 0.4 },
        { durationSeconds: 1.5, transitionOut: 'cut', transitionDurationSeconds: 0.3 },
        { durationSeconds: 2.0, transitionOut: 'dissolve', transitionDurationSeconds: 0.5 },
        { durationSeconds: 1.0, transitionOut: 'fade', transitionDurationSeconds: 0.4 },
      ]);
      assert.equal(tl[0].startSeconds, 0);
      assert.equal(tl[0].transitionOut, 'fade');
      assert.equal(tl[0].transitionDurationSeconds, 0.4);
      assert.equal(tl[1].startSeconds, 1.6);
      assert.equal(tl[1].transitionOut, 'cut');
      assert.equal(tl[1].transitionDurationSeconds, 0);
      assert.equal(tl[2].startSeconds, 3.1);
      assert.equal(tl[2].transitionOut, 'dissolve');
      assert.equal(tl[2].transitionDurationSeconds, 0.45, 'Clamped to 45% of shortest adjacent scene (1.0 * 0.45)');
      assert.equal(tl[3].startSeconds, 4.65);
      assert.equal(tl[3].transitionDurationSeconds, 0, 'Final scene must have 0s outgoing transition');
    });

    await test('4. FFmpeg assembly with >16 scenes (18 mixed transitions + hard cuts) preserves exact timeline', async () => {
      const segDir = path.join(tmpRoot, 'seg18');
      fs.mkdirSync(segDir, { recursive: true });
      const src = path.join(segDir, 'clip.mp4');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=teal:s=160x90:d=0.5:r=24',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=0.5',
        '-shortest',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '64k',
        src,
      ]);

      const transitions = ['fade', 'wipeleft', 'dissolve', 'cut', 'wiperight'] as const;
      const segments = Array.from({ length: 18 }, (_, i) => ({
        videoPath: src,
        audioPath: null,
        durationSeconds: 0.5,
        transitionOut: transitions[i % transitions.length],
        transitionDurationSeconds: transitions[i % transitions.length] === 'cut' ? 0 : 0.15,
      }));
      const tl = computeSceneTimeline(segments);
      const last = tl[tl.length - 1];
      const expectedTotal = last.startSeconds + last.rawDurationSeconds;

      const outMp4 = path.join(segDir, 'ep18.mp4');
      await assembleEpisodeMp4({
        segments,
        outputMp4Path: outMp4,
        width: 160,
        height: 90,
        fps: 24,
      });

      const qa = await validateFinalEpisodeQuality(outMp4, {
        requireAudio: true,
        expectedMinDurationSeconds: expectedTotal - 0.5,
        maxAvDriftSeconds: 0.75,
      });
      assert.equal(qa.valid, true, `QA failed: ${qa.errors.join('; ')}`);
      assert.ok(
        qa.videoDurationSeconds !== null && Math.abs(qa.videoDurationSeconds - expectedTotal) <= 0.45,
        `Expected ~${expectedTotal.toFixed(2)}s across 18 scenes with mixed cuts+xfades, got ${qa.videoDurationSeconds}s`,
      );
    });

    await test('5. Complete dialogue endings preserved (no premature -shortest truncation)', async () => {
      const dDir = path.join(tmpRoot, 'dialogue_end');
      fs.mkdirSync(dDir, { recursive: true });
      const shortVideo = path.join(dDir, 'short.mp4');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:d=0.6:r=24',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-an',
        shortVideo,
      ]);

      // Dialogue WAV runs 1.1s (0.5s longer than scene/video!) with a distinct tone burst in 0.9s..1.1s.
      const dialogueWav = path.join(dDir, 'ending.wav');
      fs.writeFileSync(
        dialogueWav,
        makePcmWav(1.1, (t) => (t >= 0.85 ? 0.8 * Math.sin(2 * Math.PI * 660 * t) : 0.1 * Math.sin(2 * Math.PI * 220 * t))),
      );

      const mixedWav = path.join(dDir, 'mixed.wav');
      const mixMetrics = await mixSceneAudioTrack({
        workDir: path.join(dDir, 'mixwork'),
        outputWavPath: mixedWav,
        sceneDurationSeconds: 0.6,
        musicMood: 'calm',
        dialogueClips: [{ filePath: dialogueWav, startOffsetSeconds: 0.0 }],
      });
      assert.ok(
        mixMetrics.durationSeconds >= 1.05,
        `mixSceneAudioTrack must preserve full 1.1s dialogue ending, got ${mixMetrics.durationSeconds}s`,
      );

      const outMp4 = path.join(dDir, 'full_ending.mp4');
      await assembleEpisodeMp4({
        segments: [
          {
            videoPath: shortVideo,
            audioPath: mixedWav,
            durationSeconds: 0.6,
            transitionOut: 'cut',
            transitionDurationSeconds: 0,
          },
        ],
        outputMp4Path: outMp4,
        width: 160,
        height: 90,
        fps: 24,
      });

      const qa = await validateFinalEpisodeQuality(outMp4, {
        requireAudio: true,
        expectedMinDurationSeconds: 1.0,
        maxAvDriftSeconds: 0.3,
      });
      assert.equal(qa.valid, true, `QA failed: ${qa.errors.join('; ')}`);
      assert.ok(
        qa.audioDurationSeconds !== null && qa.audioDurationSeconds >= 1.05,
        `Final MP4 audio must retain full dialogue ending (>=1.05s), got ${qa.audioDurationSeconds}s`,
      );
      assert.ok(
        qa.videoDurationSeconds !== null && qa.videoDurationSeconds >= 1.05,
        `Final MP4 video must pad to match full dialogue ending (>=1.05s), got ${qa.videoDurationSeconds}s`,
      );

      // Extract audio tail (0.88s..1.08s) and verify the ending tone burst survived!
      const tailWav = path.join(dDir, 'tail.wav');
      await execFileAsync('ffmpeg', [
        '-y', '-ss', '0.88', '-t', '0.20', '-i', outMp4,
        '-vn', '-c:a', 'pcm_s16le', '-ac', '1', '-ar', '24000', tailWav,
      ]);
      const tailMetrics = inspectWavFile(tailWav);
      assert.ok(tailMetrics.rmsAmplitude > 0.1, `Dialogue ending burst was truncated (RMS=${tailMetrics.rmsAmplitude})`);
    });

    await test('6. Subtitle chronological ordering and overlap trimming without drifting into wrong intervals', () => {
      const bundle = buildSubtitleBundle({
        rawCues: [
          { startSeconds: 2.0, endSeconds: 3.5, text: 'Second line', timingSource: 'audio_wav_duration' },
          { startSeconds: 0.4, endSeconds: 2.4, text: 'First overlapping line', timingSource: 'audio_wav_duration' },
          { startSeconds: 3.5, endSeconds: 4.8, text: 'আমি বাংলা বলছি', timingSource: 'tts_timestamps' },
        ],
        language: 'bn-BD',
        width: 640,
        height: 360,
        settings: { enabled: true, style: 'word_highlight', textSize: 'medium' },
      });

      assert.equal(bundle.cues.length, 3);
      assert.equal(bundle.cues[0].text, 'First overlapping line');
      assert.equal(bundle.cues[0].startSeconds, 0.4);
      assert.equal(bundle.cues[0].endSeconds, 2.0, 'Overlapping earlier cue must trim back to next cue start');
      assert.equal(bundle.cues[1].startSeconds, 2.0, 'Next cue must stay inside its dialogue interval');
      assert.equal(bundle.cues[1].endSeconds, 3.5);
      assert.equal(bundle.cues[2].startSeconds, 3.5);
      assert.equal(bundle.cues[2].endSeconds, 4.8);
      for (const c of bundle.cues) {
        const lastWordEnd = c.words[c.words.length - 1]?.endSeconds ?? c.endSeconds;
        assert.ok(lastWordEnd <= c.endSeconds + 1e-6, 'Word highlight timing must not overrun cue end');
      }
    });

    await test('7. Multi-frame static detection catches broken/frozen renders without falsely rejecting valid poses', () => {
      assert.equal(analyzeSceneFrameHashes([]).status, 'broken');

      const allSame = Array.from({ length: 96 }, () => 'aaa');
      assert.equal(analyzeSceneFrameHashes(allSame).status, 'frozen');
      assert.equal(analyzeSceneFrameHashes(allSame, { allowStaticScene: true }).status, 'ok');

      // Legitimate scene: starts and ends in identical pose, moves in the middle!
      const startEndSame = Array.from({ length: 96 }, (_, i) => (i > 12 && i < 80 ? `h${i}` : 'pose0'));
      assert.equal(
        analyzeSceneFrameHashes(startEndSame).status,
        'ok',
        'Must NOT falsely reject a scene whose first and last frames match when mid frames animate',
      );

      // Suspect stall: long repeated run of 5/7 sampled frames, yet still not hard-failed as frozen.
      const stalled = Array.from({ length: 96 }, (_, i) => (i < 72 ? 'stall' : `end${i}`));
      const stalledReport = analyzeSceneFrameHashes(stalled);
      assert.equal(stalledReport.status, 'suspect_stalled');
      assert.ok(stalledReport.maxConsecutiveDuplicateRun >= 4);
    });

    await test('8. worker/render_episode.sh passes bash syntax check', async () => {
      await execFileAsync('bash', ['-n', 'worker/render_episode.sh']);
    });

    console.log(`\nALL ${passed} PHASE 1B RELIABILITY TESTS PASSED.`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FAIL:', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
