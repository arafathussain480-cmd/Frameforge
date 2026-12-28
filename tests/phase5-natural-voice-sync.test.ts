import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectExtendedVoiceEmotion,
  getEmotionAcousticPreset,
  inspectVoiceAudioQuality,
  normalizeTextForSpeech,
} from '../server/engines/voiceLanguage.ts';
import {
  applyVoiceProsodyConditioning,
  inspectEpisodeAudioQuality,
  inspectWavBuffer,
} from '../server/engines/cartoon2d/audioEngine.ts';
import {
  computeSceneLipSyncAudioSignature,
  generateLipSyncCues,
  recomputeEpisodeLipSync,
} from '../server/engines/cartoon2d/lipSync.ts';
import type { EpisodeManifest } from '../server/engines/cartoon2d/types.ts';
import { CharacterVoiceProfileStore } from '../server/engines/voice/voiceProfileStore.ts';
import {
  VoiceAutomationManager,
  computeVoiceSegmentCacheKey,
} from '../server/engines/voice/voiceManager.ts';
import { VoiceAutomationStore } from '../server/engines/voice/voiceStore.ts';

let passed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function makeSegmentedWav(opts: {
  sampleRate?: number;
  leadingSilenceSec?: number;
  activeSpeechSec?: number;
  trailingSilenceSec?: number;
  amplitude?: number;
  freqHz?: number;
} = {}): Buffer {
  const sr = opts.sampleRate ?? 24000;
  const lead = Math.round(sr * (opts.leadingSilenceSec ?? 0));
  const speech = Math.round(sr * (opts.activeSpeechSec ?? 0.8));
  const trail = Math.round(sr * (opts.trailingSilenceSec ?? 0));
  const total = Math.max(1, lead + speech + trail);
  const dataSize = total * 2;
  const amp = opts.amplitude ?? 0.45;
  const freq = opts.freqHz ?? 260;

  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < total; i += 1) {
    let val = 0;
    if (i >= lead && i < lead + speech) {
      const local = i - lead;
      const env = 0.5 + 0.5 * Math.abs(Math.sin((2 * Math.PI * 3.2 * local) / sr));
      const fadeSamples = Math.min(Math.round(sr * 0.04), Math.floor(speech / 3));
      const edgeFade =
        local > speech - fadeSamples ? Math.max(0, (speech - local) / Math.max(1, fadeSamples)) : 1;
      val = Math.round(
        Math.max(-32768, Math.min(32767, amp * env * edgeFade * 32767 * Math.sin((2 * Math.PI * freq * i) / sr))),
      );
    }
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf;
}

async function main() {
  console.log('\n--- Phase 5: Natural Voice Quality & Synchronization Tests ---');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-phase5-'));

  try {
    await test('1. Bangla & English speech normalization, pronunciation overrides, and extended emotion presets', () => {
      // Preserves valid Bangla conjunct ZWJ while stripping orphan ZWS/BOM, expands ড. & মো.
      const bnRaw = '\uFEFFড. করিম এলেন...র‍্যাব\u200Dযান্ড—সবাই শুনল।\u200Bআমাকে বাঁচাও, খুব ভয় লাগছে!';
      const bnNorm = normalizeTextForSpeech(bnRaw, 'bn-BD', { 'র‍্যাবযান্ড': 'র‍্যাপিড' });
      assert.ok(bnNorm.includes('ডক্টর করিম'), `Expected Bangla title expansion, got: ${bnNorm}`);
      assert.ok(!bnNorm.includes('\uFEFF') && !bnNorm.includes('\u200B'), 'Invisible control chars stripped');
      assert.ok(bnNorm.includes(', '), 'Ellipsis/em-dash shaped into natural pause punctuation');

      // English normalization expands e.g./vs. safely without breaking decimal 3.5 or custom pronunciation
      const enRaw = 'Dr. Rahman said e.g. 3.5 hours vs. Zephaniah...let us go!';
      const enNorm = normalizeTextForSpeech(enRaw, 'en-US', { Zephaniah: 'Zef-uh-ny-uh' });
      assert.ok(enNorm.includes('for example'), 'e.g. expanded cleanly');
      assert.ok(enNorm.includes('versus'), 'vs. expanded cleanly');
      assert.ok(enNorm.includes('3.5'), 'Decimal 3.5 preserved intact');
      assert.ok(enNorm.includes('Zef-uh-ny-uh'), 'Custom pronunciation dictionary applied');

      assert.equal(detectExtendedVoiceEmotion('খুব ভয় লাগছে, পালাও!'), 'fear');
      assert.equal(detectExtendedVoiceEmotion('I am terrified right now.', 'afraid'), 'fear');
      assert.equal(detectExtendedVoiceEmotion('সব ঠিক হয়ে যাবে, শান্ত হও।'), 'calm');
      assert.equal(getEmotionAcousticPreset('fear').speedMultiplier > 1.0, true);
      assert.equal(getEmotionAcousticPreset('calm').speedMultiplier < 1.0, true);
    });

    await test('2. Persistent CharacterVoiceProfileStore locks character voice, pitch, speed, and pronunciation across episodes', async () => {
      const profilePath = path.join(tmpRoot, 'profiles.json');
      const store1 = new CharacterVoiceProfileStore({ filePath: profilePath });
      const created = await store1.upsertProfile({
        characterId: 'mina',
        characterProfileId: 'cprof_mina_lead',
        name: 'Mina',
        defaultVoiceId: 'charvi',
        pitchSemitones: 1.5,
        speakingSpeed: 1.05,
        pronunciationMap: { Dighirpar: 'Dee-gheer-par' },
        baselineEmotion: 'excited',
        deliveryNotes: 'Bright upbeat young protagonist',
      });
      assert.equal(created.pitchSemitones, 1.5);
      assert.equal(created.speakingSpeed, 1.05);

      // Re-instantiate store from disk (simulating a later episode/restart) and attempt voice drift
      const store2 = new CharacterVoiceProfileStore({ filePath: profilePath });
      const resolved = await store2.resolveForSpeaker({
        characterProfileId: 'cprof_mina_lead',
        characterId: 'mina',
        characterName: 'Mina',
        requestedVoiceId: 'Fenrir',
      });
      assert.equal(resolved.voiceId, 'charvi', 'Persistent voice profile overrides ad-hoc drift');
      assert.equal(resolved.pitchSemitones, 1.5);
      assert.equal(resolved.speakingSpeed, 1.05);
      assert.equal(resolved.pronunciationMap.Dighirpar, 'Dee-gheer-par');

      // Ensure narrator never steals a cast voice when unresolved
      const nar = await store2.resolveForSpeaker({
        characterId: 'narrator',
        characterName: 'Narrator',
        isNarrator: true,
        requestedVoiceId: 'Kore',
        castVoicesInUse: ['Kore', 'Puck'],
      });
      assert.notEqual(nar.voiceId, 'Kore');
    });

    await test('3. Real FFmpeg prosody conditioning, anti-clipping limiter, and VoiceAutomationManager integration', async () => {
      // Loud 1.3 amplitude input clips before limiter, clean after applyVoiceProsodyConditioning
      const loudBuf = makeSegmentedWav({ amplitude: 1.35, activeSpeechSec: 0.9 });
      const before = inspectWavBuffer(loudBuf);
      assert.ok(before.clippedSamples > 0, 'Pre-limiter hot waveform has clipped samples');

      const conditioned = await applyVoiceProsodyConditioning({
        wavBuffer: loudBuf,
        pitchSemitones: 1.5,
        speakingSpeed: 1.06,
        applyLimiterAndFade: true,
      });
      assert.equal(conditioned.applied, true);
      const after = inspectWavBuffer(conditioned.wavBuffer);
      assert.ok(after.durationSeconds > 0.5, `Conditioned duration valid (${after.durationSeconds}s)`);
      assert.ok(after.peakAmplitude <= 0.95, `Peak safely limited (${after.peakAmplitude})`);
      assert.equal(after.clippedSamples, 0, 'Zero clipped samples after FFmpeg prosody + limiter');

      // Verify cache key separation for different pitch/speed traits
      const k1 = computeVoiceSegmentCacheKey({
        providerId: 'mithi-v2-flash',
        voiceId: 'charvi',
        language: 'bn-BD',
        emotion: 'normal',
        text: 'Hello',
        pitchSemitones: 0,
        speakingSpeed: 1.0,
      });
      const k2 = computeVoiceSegmentCacheKey({
        providerId: 'mithi-v2-flash',
        voiceId: 'charvi',
        language: 'bn-BD',
        emotion: 'normal',
        text: 'Hello',
        pitchSemitones: 1.5,
        speakingSpeed: 1.05,
      });
      assert.notEqual(k1, k2, 'Different pitch/speed produces isolated cache keys');

      // Full VoiceAutomationManager synthesis run with persistent profile & post-processing audit
      const profStore = new CharacterVoiceProfileStore({ filePath: path.join(tmpRoot, 'vm-profiles.json') });
      await profStore.upsertProfile({
        characterId: 'raju',
        name: 'Raju',
        defaultVoiceId: 'satvik',
        pitchSemitones: -1.5,
        speakingSpeed: 0.94,
        pronunciationMap: { 'ফ্রেমফোর্জ': 'ফ্রেম ফোর্জ' },
      });

      const seenTexts: string[] = [];
      const seenVoices: string[] = [];
      const vm = new VoiceAutomationManager({
        store: new VoiceAutomationStore({ filePath: path.join(tmpRoot, 'vm-store.json'), usePostgres: false }),
        profileStore: profStore,
        localProbe: async () => ({
          available: false,
          healthy: false,
          device: 'cpu',
          gpuName: null,
          vramMb: null,
          supportedProviders: [],
          missingPrerequisites: [],
          error: null,
        }),
        testSynthesizer: async (line, char) => {
          seenTexts.push(line.text);
          seenVoices.push(char?.voiceId ?? '');
          return {
            lineId: line.id,
            wavBuffer: makeSegmentedWav({ activeSpeechSec: 0.85 }),
            durationSeconds: 0.85,
            rmsEnvelope: [0.4, 0.5],
            modelUsed: 'pre-rendered-mithi',
          };
        },
      });

      const job = await vm.synthesizeEpisodeScript({
        episodeId: 'ep_p5_prosody',
        mode: '2d_cartoon',
        language: 'bn-BD',
        cacheDir: path.join(tmpRoot, 'vm-cache'),
        lines: [
          {
            lineId: 'l1',
            sceneId: 's1',
            speakerId: 'raju',
            characterName: 'Raju',
            requestedVoiceId: 'Puck', // Drift should be overridden by stored profile!
            text: 'ফ্রেমফোর্জ এখন প্রস্তুত...',
          },
        ],
      });

      assert.equal(job.status, 'completed');
      assert.ok(seenTexts[0].includes('ফ্রেম ফোর্জ'), 'Custom pronunciation normalized before synthesis');
      assert.equal(job.segments[0].voiceId, 'satvik', 'Persistent voice profile enforced');
      assert.equal(job.segments[0].postProcessing?.nativeEmotionControl, false, 'Honest native capability flag');
      assert.equal(job.segments[0].postProcessing?.acousticPostProcessingApplied, true, 'FFmpeg prosody applied');
      assert.equal(job.segments[0].postProcessing?.pitchSemitones, -1.5);
      if (job.segments[0].wavPath) {
        const outMetrics = inspectWavBuffer(fs.readFileSync(job.segments[0].wavPath));
        assert.ok(outMetrics.durationSeconds > 0.7, 'Prosody-processed WAV written to disk validly');
      }
    });

    await test('4. Advanced lip-sync: WAV active-speech window alignment, silence closure, overlap resolution, and stale invalidation', async () => {
      // Case A: WAV has 0.5s leading silence, 0.75s active speech, 0.5s trailing silence (total 1.75s)
      const leadTrailWavPath = path.join(tmpRoot, 'lead_trail.wav');
      fs.writeFileSync(
        leadTrailWavPath,
        makeSegmentedWav({ leadingSilenceSec: 0.5, activeSpeechSec: 0.75, trailingSilenceSec: 0.5 }),
      );
      const manifest: EpisodeManifest = {
        schemaVersion: 1,
        id: 'ep_ls_p5',
        title: 'LipSync Test',
        synopsis: 'Test active speech lock',
        genre: 'drama',
        audience: 'family',
        language: 'en-US',
        fps: 24,
        width: 640,
        height: 360,
        targetDurationSeconds: 5,
        totalPlannedDurationSeconds: 5,
        engine: 'synfig',
        secondaryEngineEvaluated: { name: 'OpenToonz', adopted: false, rationale: 'Test' },
        createdAt: new Date().toISOString(),
        storyArc: { hook: 'h', setup: 's', conflict: 'c', climax: 'cl', resolution: 'r' },
        characters: [],
        scenes: [
          {
            id: 'sc1',
            index: 1,
            title: 'Test',
            durationSeconds: 4,
            backgroundPreset: 'sunny_park',
            backgroundDescription: 'Park',
            timeOfDay: 'day',
            cameraMove: 'static',
            transitionOut: 'fade',
            transitionDurationSeconds: 0.3,
            actionSummary: 'Speak',
            characters: [],
            dialogue: [
              {
                id: 'line_pauses',
                speakerId: 'mina',
                text: 'Hello my friend today',
                emotion: 'neutral',
                startOffsetSeconds: 0,
                estimatedDurationSeconds: 1.75,
                actualDurationSeconds: 1.75,
                audioFilePath: leadTrailWavPath,
              },
            ],
            musicCues: [],
            lipSyncCues: [
              { speakerId: 'mina', startFrame: 99, endFrame: 120, viseme: 'ah', openness: 1.0 },
            ],
          },
        ],
      };

      const sigBefore = computeSceneLipSyncAudioSignature(manifest.scenes[0].dialogue, 24);
      const res = recomputeEpisodeLipSync(manifest);
      const cues = manifest.scenes[0].lipSyncCues!;
      assert.equal(res.totalWavLines, 1);

      // Verify NO open mouth cues during leading 0..10 frames (0.5s * 24 = 12) or trailing 31..42 frames
      const openCues = cues.filter((c) => c.viseme !== 'closed');
      assert.ok(openCues.length > 0, 'Active spoken frames have open viseme cues');
      assert.ok(openCues[0].startFrame >= 10, `Mouth stayed closed during leading silence (started at f${openCues[0].startFrame})`);
      assert.ok(openCues[openCues.length - 1].endFrame <= 32, `Mouth closed before trailing dead air (ended at f${openCues[openCues.length - 1].endFrame})`);
      assert.equal(cues[cues.length - 1].viseme, 'closed', 'Final cue explicitly closes mouth');

      // Case B: Replace WAV -> signature changes and stale cues invalidate automatically
      fs.writeFileSync(
        leadTrailWavPath,
        makeSegmentedWav({ leadingSilenceSec: 0.1, activeSpeechSec: 1.4, trailingSilenceSec: 0.25 }),
      );
      const sigAfter = computeSceneLipSyncAudioSignature(manifest.scenes[0].dialogue, 24);
      assert.notEqual(sigBefore, sigAfter, 'Audio signature detects WAV replacement');

      // Case C: Overlapping same-speaker lines resolve without conflicting frames, distinct speakers stay independent
      const overlapCues = generateLipSyncCues(
        [
          {
            id: 'ov1',
            speakerId: 'mina',
            text: 'First sentence',
            emotion: 'neutral',
            startOffsetSeconds: 0.0,
            estimatedDurationSeconds: 1.2,
          },
          {
            id: 'ov2',
            speakerId: 'mina',
            text: 'Interrupting immediately',
            emotion: 'neutral',
            startOffsetSeconds: 0.8,
            estimatedDurationSeconds: 1.0,
          },
          {
            id: 'ov3',
            speakerId: 'raju',
            text: 'I speak concurrently',
            emotion: 'neutral',
            startOffsetSeconds: 0.5,
            estimatedDurationSeconds: 1.0,
          },
        ],
        24,
      );
      const minaCues = overlapCues.filter((c) => c.speakerId === 'mina');
      const rajuCues = overlapCues.filter((c) => c.speakerId === 'raju');
      assert.ok(rajuCues.length > 0, 'Distinct character Raju preserves concurrent cues');
      for (let i = 1; i < minaCues.length; i += 1) {
        assert.ok(
          minaCues[i].startFrame >= minaCues[i - 1].endFrame,
          `Same-speaker cues never overlap: prev=${minaCues[i - 1].endFrame}, curr=${minaCues[i].startFrame}`,
        );
      }
    });

    await test('5. Comprehensive audio & lip-sync QC catches missing, empty, corrupt, bad sample rate, clipping, silence, and A/V drift', () => {
      const validWav = path.join(tmpRoot, 'qc_ok.wav');
      const emptyWav = path.join(tmpRoot, 'qc_empty.wav');
      const corruptWav = path.join(tmpRoot, 'qc_corrupt.wav');
      const lowSrWav = path.join(tmpRoot, 'qc_lowsr.wav');
      const clippedWav = path.join(tmpRoot, 'qc_clip.wav');
      const silentWav = path.join(tmpRoot, 'qc_silent.wav');

      fs.writeFileSync(validWav, makeSegmentedWav({ activeSpeechSec: 1.2, sampleRate: 24000 }));
      fs.writeFileSync(emptyWav, Buffer.alloc(44));
      fs.writeFileSync(corruptWav, Buffer.from('BAD_HEADER_NOT_RIFF_DATA_BYTES_0000000000000000000000'));
      fs.writeFileSync(lowSrWav, makeSegmentedWav({ activeSpeechSec: 1.0, sampleRate: 4000 }));
      fs.writeFileSync(clippedWav, makeSegmentedWav({ activeSpeechSec: 1.0, amplitude: 1.6 }));
      fs.writeFileSync(silentWav, makeSegmentedWav({ activeSpeechSec: 0.0, leadingSilenceSec: 1.0, amplitude: 0 }));

      // Clean report passes
      const cleanQc = inspectEpisodeAudioQuality({
        language: 'bn-BD',
        fps: 24,
        scenes: [
          {
            sceneId: 's_ok',
            durationSeconds: 3,
            dialogue: [
              {
                lineId: 'dl_ok',
                speakerId: 'mina',
                text: 'আজ আকাশ খুব সুন্দর।',
                filePath: validWav,
                startOffsetSeconds: 0.2,
                plannedDurationSeconds: 1.2,
              },
            ],
            lipSyncCues: [{ speakerId: 'mina', startFrame: 5, endFrame: 28, viseme: 'ah', openness: 0.8 }],
          },
        ],
      });
      assert.equal(cleanQc.valid, true);
      assert.equal(cleanQc.humanListeningRequired, true);
      assert.equal(cleanQc.pronunciationAccuracy, 'requires_human_listening');
      assert.equal(cleanQc.emotionalNaturalness, 'requires_human_listening');

      // Defective report flags every injected defect accurately
      const defectiveQc = inspectEpisodeAudioQuality({
        language: 'en-US',
        fps: 24,
        scenes: [
          {
            sceneId: 's_bad',
            durationSeconds: 4,
            dialogue: [
              { lineId: 'm', speakerId: 'mina', text: 'Missing', filePath: path.join(tmpRoot, 'nope.wav'), startOffsetSeconds: 0, plannedDurationSeconds: 1 },
              { lineId: 'e', speakerId: 'mina', text: 'Empty', filePath: emptyWav, startOffsetSeconds: 0, plannedDurationSeconds: 1 },
              { lineId: 'c', speakerId: 'mina', text: 'Corrupt', filePath: corruptWav, startOffsetSeconds: 0, plannedDurationSeconds: 1 },
              { lineId: 'sr', speakerId: 'mina', text: 'Low rate', filePath: lowSrWav, startOffsetSeconds: 0, plannedDurationSeconds: 1 },
              { lineId: 'cl', speakerId: 'mina', text: 'Clipped', filePath: clippedWav, startOffsetSeconds: 0, plannedDurationSeconds: 1 },
              { lineId: 'si', speakerId: 'mina', text: 'Silent', filePath: silentWav, startOffsetSeconds: 0, plannedDurationSeconds: 1 },
              { lineId: 'drift', speakerId: 'raju', text: 'Short audio', filePath: validWav, startOffsetSeconds: 0, plannedDurationSeconds: 1.2 },
            ],
            lipSyncCues: [
              // Raju's validWav ends at 1.2s = frame 28.8; frame 70 is way out of sync!
              { speakerId: 'raju', startFrame: 60, endFrame: 70, viseme: 'oh', openness: 0.9 },
            ],
          },
        ],
      });

      assert.equal(defectiveQc.valid, false);
      const codes = new Set(defectiveQc.issues.map((i) => i.code));
      for (const expectedCode of [
        'MISSING_FILE',
        'EMPTY_FILE',
        'CORRUPT_WAV',
        'BAD_SAMPLE_RATE',
        'CLIPPING',
        'SILENT_AUDIO',
        'LIPSYNC_DRIFT',
      ] as const) {
        assert.ok(codes.has(expectedCode), `Expected QC issue code ${expectedCode}, got: ${Array.from(codes).join(', ')}`);
      }

      // Single-buffer low sample rate check
      const singleRep = inspectVoiceAudioQuality(fs.readFileSync(lowSrWav), 'en-US', 'Hello world');
      assert.equal(singleRep.valid, false);
      assert.ok(singleRep.errors.some((e) => /Invalid WAV audio format/i.test(e)));
    });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\nPhase 5 natural voice & sync results: ${passed} passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
