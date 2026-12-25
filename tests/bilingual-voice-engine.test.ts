import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BANGLA_VOICE_PROFILES,
  ENGLISH_DELIVERY_PROFILES,
  DEFAULT_CARTOON_LANGUAGE,
  DEFAULT_CINEMATIC_LANGUAGE,
  DEFAULT_NARRATOR_VOICE,
  SUPPORTED_GEMINI_VOICES,
  buildVoiceDirectionForLanguage,
  detectVoiceDeliveryEmotion,
  inspectVoiceAudioQuality,
  isQuestionDialogue,
  normalizeGeminiVoice,
  resolveConsistentCharacterVoice,
  segmentDialogueText,
  type SupportedVoiceLanguage,
} from '../server/engines/voiceLanguage.ts';
import {
  synthesizeDialogueLineWithCache,
  type synthesizeDialogueLine,
} from '../server/engines/cartoon2d/audioEngine.ts';
import type { CharacterDesign, VoiceId } from '../server/engines/cartoon2d/types.ts';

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

/**
 * Generates a synthetic PCM 16-bit mono WAV buffer with configurable leading silence,
 * active speech burst (with optional internal gap), trailing silence, amplitude, and fade-out.
 */
function makeSyntheticWav(opts: {
  sampleRate?: number;
  leadingSilenceMs?: number;
  speechMs?: number;
  internalGapMs?: number;
  trailingSilenceMs?: number;
  amplitude?: number;
  fadeOutEnding?: boolean;
  envelopeModulation?: boolean;
} = {}): Buffer {
  const sampleRate = opts.sampleRate ?? 24000;
  const lead = Math.floor((sampleRate * (opts.leadingSilenceMs ?? 80)) / 1000);
  const speech = Math.floor((sampleRate * (opts.speechMs ?? 1200)) / 1000);
  const gap = Math.floor((sampleRate * (opts.internalGapMs ?? 0)) / 1000);
  const trail = Math.floor((sampleRate * (opts.trailingSilenceMs ?? 120)) / 1000);
  const totalSamples = lead + speech + gap + trail;
  const dataSize = totalSamples * 2;
  const amp = opts.amplitude ?? 0.45;
  const fadeOut = opts.fadeOutEnding ?? true;
  const modulate = opts.envelopeModulation ?? true;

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

  const halfSpeech = Math.floor(speech / 2);
  const fadeSamples = Math.min(Math.floor(sampleRate * 0.08), halfSpeech);

  for (let i = 0; i < totalSamples; i += 1) {
    let val = 0;
    const inFirstHalf = i >= lead && i < lead + halfSpeech;
    const inSecondHalf = i >= lead + halfSpeech + gap && i < lead + speech + gap;
    if (inFirstHalf || inSecondHalf) {
      const localIdx = inFirstHalf ? i - lead : i - lead - gap;
      let env = modulate ? 0.45 + 0.55 * Math.abs(Math.sin((2 * Math.PI * 3.5 * localIdx) / sampleRate)) : 1;
      if (fadeOut && localIdx > speech - fadeSamples) {
        env *= Math.max(0, (speech - localIdx) / fadeSamples);
      }
      val = Math.round(
        Math.max(-32768, Math.min(32767, amp * env * 32767 * Math.sin((2 * Math.PI * 220 * i) / sampleRate))),
      );
    }
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf;
}

const BANGLA_SCENES = {
  normal: { speakerId: 'mina', voice: 'Kore' as VoiceId, text: 'আজ বিকেলে আমরা নদীর পাড়ে হাঁটতে যাব।' },
  funny: { speakerId: 'raju', voice: 'Puck' as VoiceId, text: 'হাহা, তুমি ছাতাটা উল্টো করে ধরেছ!' },
  emotional: { speakerId: 'mina', voice: 'Kore' as VoiceId, text: 'তোমার এই ভালোবাসা আমি চিরদিন মনে রাখব, তুমি অনেক কৃতজ্ঞতা পাওয়ার যোগ্য।' },
  excited: { speakerId: 'raju', voice: 'Puck' as VoiceId, text: 'দারুণ! আমরা অবশেষে প্রতিযোগিতাটা জিতেছি!' },
  narration: { speakerId: 'narrator', voice: 'Charon' as VoiceId, text: 'রাতের অন্ধকারে পুরনো শহরের প্রতিটি আলো ধীরে ধীরে নিভে এলো।' },
  question: { speakerId: 'mina', voice: 'Kore' as VoiceId, text: 'তুমি কি আজ সন্ধ্যায় ফিরছ?' },
  whisper: { speakerId: 'mina', voice: 'Kore' as VoiceId, text: 'ফিসফিস করে কথা বলো, কেউ যেন শুনতে না পায়।' },
  anger: { speakerId: 'raju', voice: 'Puck' as VoiceId, text: 'থামো! একই ভুল বারবার করে আমি খুব বিরক্ত।' },
  disappointed: { speakerId: 'mina', voice: 'Kore' as VoiceId, text: 'আমি আশা করেছিলাম ট্রেনটা সময়মতো আসবে, কিন্তু খুব হতাশ হলাম।' },
};

const ENGLISH_SCENES = {
  normal: { speakerId: 'mina', voice: 'Kore' as VoiceId, text: 'Let us walk down by the river this afternoon.' },
  funny: { speakerId: 'raju', voice: 'Puck' as VoiceId, text: 'Haha, you are holding the umbrella upside down!' },
  emotional: { speakerId: 'mina', voice: 'Kore' as VoiceId, text: 'I will cherish your kindness forever, thank you so much.' },
  excited: { speakerId: 'raju', voice: 'Puck' as VoiceId, text: 'Amazing! We finally won the tournament!' },
  narration: { speakerId: 'narrator', voice: 'Charon' as VoiceId, text: 'As night settled over the old harbor, every lantern flickered quiet and low.' },
  question: { speakerId: 'mina', voice: 'Kore' as VoiceId, text: 'Are you coming back before evening?' },
  whisper: { speakerId: 'mina', voice: 'Kore' as VoiceId, text: 'Whisper quietly so nobody hears us in the hall.' },
  anger: { speakerId: 'raju', voice: 'Puck' as VoiceId, text: 'Stop! I am frustrated that we keep repeating the same mistake.' },
  disappointed: { speakerId: 'mina', voice: 'Kore' as VoiceId, text: 'I was really disappointed when the last ferry left early.' },
};

async function main() {
  await test('1. Equal-quality delivery profile parity across Bangla (bn-BD) and English (en-US)', () => {
    assert.equal(DEFAULT_CARTOON_LANGUAGE, 'bn-BD');
    assert.equal(DEFAULT_CINEMATIC_LANGUAGE, 'en-US');
    assert.equal(BANGLA_VOICE_PROFILES.length, ENGLISH_DELIVERY_PROFILES.length);
    assert.equal(BANGLA_VOICE_PROFILES.length, 11);

    const bnIds = BANGLA_VOICE_PROFILES.map((p) => p.id).sort();
    const enIds = ENGLISH_DELIVERY_PROFILES.map((p) => p.id).sort();
    assert.deepEqual(bnIds, enIds);

    for (const p of BANGLA_VOICE_PROFILES) {
      assert.match(p.speechMetadataStyle, /Bangladeshi Bangla \(bn-BD\)/);
      assert.match(p.speechMetadataStyle, /breathing rhythm/i);
      assert.match(p.speechMetadataStyle, /not robotic or monotonous/i);
      assert.doesNotMatch(p.speechMetadataStyle, /English \(en-US\)/);
      assert.ok(p.breathingRhythmNote.length > 10);
    }
    for (const p of ENGLISH_DELIVERY_PROFILES) {
      assert.match(p.speechMetadataStyle, /English \(en-US\)/);
      assert.match(p.speechMetadataStyle, /breathing rhythm/i);
      assert.match(p.speechMetadataStyle, /not robotic or monotonous/i);
      assert.doesNotMatch(p.speechMetadataStyle, /Bangladeshi Bangla/i);
      assert.ok(p.breathingRhythmNote.length > 10);
    }
  });

  await test('2. Five core emotional contexts (normal, funny, emotional, excited, narration) in BOTH Bangla and English', () => {
    const cases: Array<[keyof typeof BANGLA_SCENES, string, boolean]> = [
      ['normal', 'normal', false],
      ['funny', 'funny', false],
      ['emotional', 'emotional', false],
      ['excited', 'excited', false],
      ['narration', 'narration', true],
    ];

    const checkLanguage = (
      lang: SupportedVoiceLanguage,
      scenes: typeof BANGLA_SCENES,
    ) => {
      for (const [key, expectedEmotion, isNarrator] of cases) {
        const scene = scenes[key];
        assert.equal(
          detectVoiceDeliveryEmotion(scene.text, null, isNarrator),
          expectedEmotion,
          `${lang} ${key} emotion mismatch`,
        );

        // Standard (lite) model: NEVER injects vocal burst tags.
        const liteDir = buildVoiceDirectionForLanguage({
          text: scene.text,
          language: lang,
          speakerId: scene.speakerId,
          speakerVoiceId: scene.voice,
          isNarrator,
          expressiveModel: false,
          enableVocalBursts: true,
        });
        assert.equal(liteDir.emotion, expectedEmotion);
        assert.equal(liteDir.expressiveBurstApplied, false);
        assert.doesNotMatch(liteDir.directedText, /<laugh>|<gasp>/);

        // Expressive (flagship) model: ONLY genuine funny dialogue gets <laugh>.
        const flashDir = buildVoiceDirectionForLanguage({
          text: scene.text,
          language: lang,
          speakerId: scene.speakerId,
          speakerVoiceId: scene.voice,
          isNarrator,
          expressiveModel: true,
          enableVocalBursts: true,
        });
        if (key === 'funny') {
          assert.equal(flashDir.expressiveBurstApplied, true);
          assert.match(flashDir.directedText, /^<laugh>/);
        } else {
          assert.equal(flashDir.expressiveBurstApplied, false, `${lang} ${key} must NOT force vocal burst`);
          assert.doesNotMatch(flashDir.directedText, /<laugh>|<gasp>/);
        }
      }
    };

    checkLanguage('bn-BD', BANGLA_SCENES);
    checkLanguage('en-US', ENGLISH_SCENES);
  });

  await test('3. Question intonation, whisper, anger/frustration, and disappointment in Bangla & English', () => {
    for (const [lang, scenes] of [
      ['bn-BD', BANGLA_SCENES],
      ['en-US', ENGLISH_SCENES],
    ] as const) {
      // Calm question keeps `normal` emotion (not forced surprise) + rising question intonation.
      assert.equal(isQuestionDialogue(scenes.question.text), true);
      const qDir = buildVoiceDirectionForLanguage({
        text: scenes.question.text,
        language: lang,
        speakerId: scenes.question.speakerId,
        speakerVoiceId: scenes.question.voice,
      });
      assert.equal(qDir.emotion, 'normal');
      assert.equal(qDir.isQuestion, true);
      assert.match(qDir.style, /questioning intonation/i);
      assert.ok(qDir.pauseAfterMs >= 420);

      const wDir = buildVoiceDirectionForLanguage({ text: scenes.whisper.text, language: lang, speakerVoiceId: 'Kore' });
      assert.equal(wDir.emotion, 'whisper');
      assert.match(wDir.style, /whisper/i);

      const aDir = buildVoiceDirectionForLanguage({ text: scenes.anger.text, language: lang, speakerVoiceId: 'Puck' });
      assert.equal(aDir.emotion, 'anger');
      assert.match(aDir.style, /without shouting or clipping/i);

      const dDir = buildVoiceDirectionForLanguage({ text: scenes.disappointed.text, language: lang, speakerVoiceId: 'Kore' });
      assert.equal(dDir.emotion, 'disappointed');
      assert.match(dDir.style, /disappointed/i);

      // Happy hint maps to `excited`, NEVER `funny` (no forced laugh).
      const happyDir = buildVoiceDirectionForLanguage({
        text: lang === 'bn-BD' ? 'আজকের দিনটা খুব সুন্দর।' : 'Today is such a bright day.',
        language: lang,
        emotionHint: 'happy',
        expressiveModel: true,
        enableVocalBursts: true,
      });
      assert.equal(happyDir.emotion, 'excited');
      assert.equal(happyDir.expressiveBurstApplied, false);
    }
  });

  await test('4. Character voice consistency holds across entire episode and Bangla <-> English switches', () => {
    const registry = new Map<string, VoiceId>();
    const castVoices: VoiceId[] = ['Kore', 'Puck'];

    const minaBn = buildVoiceDirectionForLanguage({
      text: BANGLA_SCENES.normal.text,
      language: 'bn-BD',
      speakerId: 'mina',
      speakerVoiceId: 'Kore',
      castVoicesInUse: castVoices,
      voiceRegistry: registry,
    });
    const minaEn = buildVoiceDirectionForLanguage({
      text: ENGLISH_SCENES.normal.text,
      language: 'en-US',
      speakerId: 'mina',
      speakerVoiceId: 'Fenrir', // Attempted drift must be blocked by episode registry lock!
      castVoicesInUse: castVoices,
      voiceRegistry: registry,
    });
    assert.equal(minaBn.voiceId, 'Kore');
    assert.equal(minaEn.voiceId, 'Kore');

    const narratorVoice = resolveConsistentCharacterVoice({
      speakerId: 'narrator',
      isNarrator: true,
      narratorVoiceId: 'Kore', // Collides with cast; must pick distinct voice!
      castVoicesInUse: castVoices,
      voiceRegistry: registry,
    });
    assert.ok(SUPPORTED_GEMINI_VOICES.includes(narratorVoice));
    assert.equal(castVoices.includes(narratorVoice), false);
    assert.equal(normalizeGeminiVoice('unsupported_voice', DEFAULT_NARRATOR_VOICE), DEFAULT_NARRATOR_VOICE);
  });

  await test('5. Bilingual text segmentation handles Bangla danda (।) and English abbreviations/decimals cleanly', () => {
    const bnChunks = segmentDialogueText(
      'প্রথম বাক্যটি এখানে শেষ হলো। দ্বিতীয় বাক্যটিতে একটু বেশি বিবরণ যোগ করা হলো! তৃতীয় প্রশ্নটি কি শোনা যাচ্ছে?',
      'bn-BD',
      55,
    );
    assert.ok(bnChunks.length >= 2);
    assert.ok(bnChunks.every((c) => c.length > 0));

    const enChunks = segmentDialogueText(
      'Dr. Rahman arrived at 3.5 hours past noon. He looked around carefully! Did anyone see the note?',
      'en-US',
      55,
    );
    assert.ok(enChunks.length >= 2);
    assert.ok(enChunks[0].includes('Dr. Rahman'));
    assert.ok(enChunks[0].includes('3.5'));
  });

  await test('6. Audio quality inspector detects clipping, dead-air silences, abrupt endings, pacing, and enforces human listening honesty', () => {
    // Clean, well-paced natural sample
    const cleanEn = makeSyntheticWav({ leadingSilenceMs: 60, speechMs: 2200, trailingSilenceMs: 120, amplitude: 0.45, fadeOutEnding: true });
    const repClean = inspectVoiceAudioQuality(cleanEn, 'en-US', 'Let us walk down by the river today.', 2.4);
    assert.equal(repClean.valid, true);
    assert.equal(repClean.clippedSamples, 0);
    assert.equal(repClean.abruptEndingDetected, false);
    assert.equal(repClean.paceAssessment, 'natural');
    assert.equal(repClean.pronunciationAccuracy, 'requires_human_listening');
    assert.equal(repClean.emotionalNaturalness, 'requires_human_listening');
    assert.equal(repClean.humanListeningRequired, true);

    // Severe clipping fails validation
    const clipped = makeSyntheticWav({ amplitude: 1.5, speechMs: 1000 });
    const repClip = inspectVoiceAudioQuality(clipped, 'bn-BD', 'আজ বিকেলে হাঁটতে যাব।');
    assert.equal(repClip.valid, false);
    assert.ok(repClip.clippedSamples > 0);
    assert.ok(repClip.errors.some((e) => /clipping/i.test(e)));

    // Leading silence, internal pause, trailing silence, abrupt ending
    const flawed = makeSyntheticWav({
      leadingSilenceMs: 600,
      speechMs: 1600,
      internalGapMs: 1100,
      trailingSilenceMs: 1100,
      amplitude: 0.45,
      fadeOutEnding: true,
    });
    const repFlawed = inspectVoiceAudioQuality(flawed, 'bn-BD', 'আজকের গল্প শুরু।');
    assert.ok(repFlawed.leadingSilenceMs >= 500);
    assert.ok(repFlawed.longestInternalSilenceMs >= 1000);
    assert.ok(repFlawed.trailingSilenceMs >= 1000);
    assert.ok(repFlawed.warnings.some((w) => /leading dead-air/i.test(w)));
    assert.ok(repFlawed.warnings.some((w) => /internal pause/i.test(w)));
    assert.ok(repFlawed.warnings.some((w) => /trailing silence/i.test(w)));

    const cutOff = makeSyntheticWav({ speechMs: 1000, trailingSilenceMs: 0, amplitude: 0.5, fadeOutEnding: false, envelopeModulation: false });
    const repCut = inspectVoiceAudioQuality(cutOff, 'en-US', 'This line cuts off sharply.');
    assert.equal(repCut.abruptEndingDetected, true);
    assert.ok(repCut.warnings.some((w) => /abrupt sentence ending/i.test(w)));
    assert.ok(repCut.warnings.some((w) => /narrow dynamic range/i.test(w)));
  });

  await test('7. Mocked bilingual synthesis keeps Bangla & English caches isolated with zero real API calls', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-bilingual-'));
    try {
      const calls: Array<{ language?: string; voiceId?: string; style?: string }> = [];
      const mockSynth: typeof synthesizeDialogueLine = async (line, char, opts) => {
        calls.push({ language: opts?.language, voiceId: char?.voiceId, style: opts?.deliveryStyle });
        return {
          lineId: line.id,
          wavBuffer: makeSyntheticWav({ speechMs: 1200 }),
          durationSeconds: 1.2,
          rmsEnvelope: [0.3, 0.4],
          modelUsed: opts?.expressive ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts',
        };
      };

      const char: CharacterDesign = {
        id: 'mina',
        name: 'Mina',
        role: 'lead',
        description: 'Lead',
        personality: 'warm',
        voiceId: 'Kore',
        voiceStyle: 'Warm young lead',
        heightScale: 1,
        buildScale: 1,
        palette: { skinHex: '#F1C7A3', hairHex: '#1F2937', shirtHex: '#3B82F6', pantsHex: '#1E293B', accentHex: '#F59E0B' },
        rigVersion: 'v1',
      };

      const bnDir = buildVoiceDirectionForLanguage({
        text: BANGLA_SCENES.excited.text,
        language: 'bn-BD',
        speakerId: 'mina',
        speakerVoiceId: 'Kore',
      });
      const enDir = buildVoiceDirectionForLanguage({
        text: ENGLISH_SCENES.excited.text,
        language: 'en-US',
        speakerId: 'mina',
        speakerVoiceId: 'Kore',
      });

      const rBn = await synthesizeDialogueLineWithCache(
        { id: 'bn_exc', speakerId: 'mina', text: bnDir.directedText, emotion: 'happy', startOffsetSeconds: 0, estimatedDurationSeconds: 1.2 },
        char,
        tmpDir,
        { language: bnDir.language, deliveryStyle: bnDir.style, synthesizer: mockSynth },
      );
      const rEn = await synthesizeDialogueLineWithCache(
        { id: 'en_exc', speakerId: 'mina', text: enDir.directedText, emotion: 'happy', startOffsetSeconds: 0, estimatedDurationSeconds: 1.2 },
        char,
        tmpDir,
        { language: enDir.language, deliveryStyle: enDir.style, synthesizer: mockSynth },
      );
      const rBnCached = await synthesizeDialogueLineWithCache(
        { id: 'bn_exc_2', speakerId: 'mina', text: bnDir.directedText, emotion: 'happy', startOffsetSeconds: 0, estimatedDurationSeconds: 1.2 },
        char,
        tmpDir,
        { language: bnDir.language, deliveryStyle: bnDir.style, synthesizer: mockSynth },
      );

      assert.equal(rBn.cacheHit, false);
      assert.equal(rEn.cacheHit, false);
      assert.equal(rBnCached.cacheHit, true);
      assert.notEqual(rBn.cacheKey, rEn.cacheKey);
      assert.equal(calls.length, 2);
      assert.equal(calls[0].voiceId, 'Kore');
      assert.equal(calls[1].voiceId, 'Kore');
      assert.equal(calls[0].language, 'bn-BD');
      assert.equal(calls[1].language, 'en-US');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  console.log(`\nBilingual voice engine results: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
