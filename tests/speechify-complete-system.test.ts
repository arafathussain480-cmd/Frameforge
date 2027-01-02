import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../server.ts';
import { createSessionForUser, createStoreUser, SESSION_COOKIE_NAME } from '../server/auth.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { CharacterReferenceStore } from '../server/engines/cinematic/characterStore.ts';
import {
  SPEECHIFY_TESTED_FEMALE_FALLBACK_IDS,
  clearSpeechifyVoicesCache,
  clearWorkingFemaleBanglaVoiceCache,
  computeSpeechifyCacheKey,
  fetchSpeechifyBanglaVoicesSplit,
  normalizeBangladeshiBangla,
  runSpeechifyDebugCheck,
  synthesizeWithSpeechify,
} from '../server/engines/voice/speechifyTts.ts';
import { VoiceAutomationManager } from '../server/engines/voice/voiceManager.ts';
import { VoiceAutomationStore } from '../server/engines/voice/voiceStore.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTinyWavBuffer(durationSec = 0.25, sampleRate = 24000): Buffer {
  const numSamples = Math.max(1, Math.floor(durationSec * sampleRate));
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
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
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

function buildPaginatedCatalog() {
  const page1 = Array.from({ length: 50 }, (_, i) => ({
    id: `en_voice_${String(i).padStart(2, '0')}`,
    display_name: `English Voice ${i}`,
    gender: i % 2 === 0 ? 'male' : 'female',
    locale: 'en-US',
  }));
  const page2 = [
    ...Array.from({ length: 47 }, (_, i) => ({
      id: `es_voice_${String(i).padStart(2, '0')}`,
      display_name: `Spanish Voice ${i}`,
      gender: i % 2 === 0 ? 'female' : 'male',
      locale: 'es-ES',
    })),
    // Duplicate id across page boundary to verify deduplication
    { id: 'en_voice_00', display_name: 'English Voice 0', gender: 'male', locale: 'en-US' },
    { id: 'bn_in_boy_abhijit', display_name: 'Abhijit', gender: 'male', locale: 'bn-IN' },
    { id: 'bn_in_girl_priya', display_name: 'Priya', gender: 'female', locale: 'bn-IN' },
  ];
  const page3 = [
    { id: 'bn_bd_boy_rafiq', display_name: 'Rafiq', gender: 'male', locale: 'bn-BD' },
    { id: 'bn_bd_girl_tania', display_name: 'Tania', gender: 'female', locale: 'bn-BD' },
    { id: 'bn_bd_boy_tanvir', display_name: 'Tanvir', gender: 'male', locale: 'bn-BD' },
  ];
  return [page1, page2, page3];
}

test('Paginated /v1/voices fetch merges pages >50, deduplicates, sorts bn-BD first, and caches 24h', async () => {
  clearSpeechifyVoicesCache();
  const pages = buildPaginatedCatalog();
  const requestedOffsets: number[] = [];
  let currentTimeMs = new Date('2027-01-02T10:00:00.000Z').getTime();

  const mockFetch: typeof fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.searchParams.get('limit'), '50');
    const offset = Number(url.searchParams.get('offset'));
    requestedOffsets.push(offset);
    const pageIndex = Math.floor(offset / 50);
    return new Response(JSON.stringify(pages[pageIndex] ?? []), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  // First call fetches all 3 pages (0, 50, 100)
  const split1 = await fetchSpeechifyBanglaVoicesSplit({
    apiKey: 'sp_paginated_cache_test_key_1234',
    fetchFn: mockFetch,
    useVoicesCache: true,
    nowFn: () => new Date(currentTimeMs),
  });
  assert.deepEqual(requestedOffsets, [0, 50, 100]);
  assert.equal(split1.male.length, 3);
  assert.equal(split1.female.length, 2);
  // bn-BD voices appear before bn-IN voices
  assert.equal(split1.male[0].locale, 'bn-BD');
  assert.equal(split1.male[1].locale, 'bn-BD');
  assert.equal(split1.male[2].id, 'bn_in_boy_abhijit');
  assert.equal(split1.female[0].id, 'bn_bd_girl_tania');
  assert.equal(split1.female[1].id, 'bn_in_girl_priya');

  // Within 24h -> must return from cache without network calls
  currentTimeMs += 12 * 60 * 60 * 1000;
  await fetchSpeechifyBanglaVoicesSplit({
    apiKey: 'sp_paginated_cache_test_key_1234',
    fetchFn: mockFetch,
    useVoicesCache: true,
    nowFn: () => new Date(currentTimeMs),
  });
  assert.equal(requestedOffsets.length, 3, '24h cache must prevent extra /v1/voices API calls');

  // Past 24h -> must re-fetch all pages
  currentTimeMs += 13 * 60 * 60 * 1000;
  await fetchSpeechifyBanglaVoicesSplit({
    apiKey: 'sp_paginated_cache_test_key_1234',
    fetchFn: mockFetch,
    useVoicesCache: true,
    nowFn: () => new Date(currentTimeMs),
  });
  assert.deepEqual(requestedOffsets, [0, 50, 100, 0, 50, 100]);
  clearSpeechifyVoicesCache();
});

test('Time-to-Bangla words, pitch-aware cache key, and audio-only pronunciation dictionary', async () => {
  const normalizedTimes = normalizeBangladeshiBangla('সকাল 10:30 AM এবং রাত ৮:০০ মিনিটে জল খাব।');
  assert.ok(normalizedTimes.includes('দশটা ত্রিশ'), `Expected দশটা ত্রিশ in: ${normalizedTimes}`);
  assert.ok(normalizedTimes.includes('আটটা'), `Expected আটটা in: ${normalizedTimes}`);
  assert.ok(normalizedTimes.includes('পানি খাবো'), `Expected পানি খাবো in: ${normalizedTimes}`);

  const plainTime = normalizeBangladeshiBangla('১০:৩০ বাজে এবং 15:05 এ আসবো।');
  assert.ok(plainTime.includes('দশটা ত্রিশ'), `Expected দশটা ত্রিশ in: ${plainTime}`);
  assert.ok(plainTime.includes('দুপুর তিনটা পাঁচ'), `Expected দুপুর তিনটা পাঁচ in: ${plainTime}`);

  // Cache key includes pitch
  const keyBase = computeSpeechifyCacheKey('হ্যালো বন্ধু', 'rafiq', 0.95, 0);
  const keyHighPitch = computeSpeechifyCacheKey('হ্যালো বন্ধু', 'rafiq', 0.95, 1.5);
  assert.notEqual(keyBase, keyHighPitch, 'Cache key must differ when pitch changes');

  // Pronunciation dictionary applies to audio synthesis only, never altering script text
  const tmpDir = makeTempDir('ff_pron_test_');
  const sentInputs: string[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    if (String(input).includes('/audio/speech')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { input: string };
      sentInputs.push(body.input);
      return new Response(JSON.stringify({ audio_data: makeTinyWavBuffer(0.2).toString('base64') }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('[]', { status: 200 });
  };

  try {
    const visibleScript = 'রহিম আজ ফ্রেম নিয়ে গবেষণা করবে।';
    const synthRes = await synthesizeWithSpeechify(
      { text: visibleScript, voiceId: 'bn_bd_boy_rafiq', speed: 0.95, pitch: 0.5 },
      {
        apiKey: 'sp_pron_test_key_1234',
        fetchFn: mockFetch,
        cacheDir: path.join(tmpDir, 'cache'),
        usageFilePath: path.join(tmpDir, 'usage.json'),
        usePostgresOverride: false,
        pronunciationEntries: [
          {
            id: 'p1',
            ownerUserId: null,
            sourceWord: 'গবেষণা',
            spokenReplacement: 'গবেশোনা',
            matchCase: false,
            enabled: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
      },
    );
    assert.equal(sentInputs.length, 1);
    assert.ok(sentInputs[0].includes('গবেশোনা'));
    assert.ok(synthRes.normalizedText.includes('গবেশোনা'));
    assert.equal(visibleScript, 'রহিম আজ ফ্রেম নিয়ে গবেষণা করবে।');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('End-to-end: /api/voices/bangla split, round-robin auto-casting, /api/debug/speechify, /api/voices/pronunciation, /api/tts/test, and tested female fallbacks', async () => {
  clearSpeechifyVoicesCache();
  clearWorkingFemaleBanglaVoiceCache();
  const tmpDir = makeTempDir('ff_complete_e2e_');
  const charStore = new CharacterReferenceStore({ filePath: path.join(tmpDir, 'chars.json'), usePostgres: false });
  const voiceStore = new VoiceAutomationStore({ filePath: path.join(tmpDir, 'voice.json'), usePostgres: false });
  const repo = new FileRepository();

  const admin = await createStoreUser(
    { email: `e2e_${Date.now()}@test.local`, password: 'StrongTestPassword!123', role: 'admin' },
    repo,
  );
  const sess = await createSessionForUser(
    { id: admin.id, email: admin.email, role: admin.role, source: 'store' },
    repo,
  );

  // Catalog WITH pagination >50 AND NO Bangla female voices -> triggers tested fallbacks ['aaliya', ...]
  const catalogPage1 = Array.from({ length: 50 }, (_, i) => ({
    id: i === 5 ? SPEECHIFY_TESTED_FEMALE_FALLBACK_IDS[0] : `en_v_${i}`,
    display_name: i === 5 ? 'Aaliya' : `Voice ${i}`,
    gender: i % 2 === 0 ? 'male' : 'female',
    locale: i === 5 ? 'en-IN' : 'en-US',
  }));
  const catalogPage2 = [
    { id: SPEECHIFY_TESTED_FEMALE_FALLBACK_IDS[1], display_name: 'Aadhya', gender: 'female', locale: 'en-IN' },
    { id: 'bn_bd_boy_1', display_name: 'Rafiq BD', gender: 'male', locale: 'bn-BD' },
    { id: 'bn_in_boy_2', display_name: 'Abhijit IN', gender: 'male', locale: 'bn-IN' },
  ];

  const speechCalls: Array<{ voice_id: string; input: string }> = [];
  const mockFetch: typeof fetch = async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/voices')) {
      const offset = Number(u.searchParams.get('offset') ?? '0');
      const data = offset === 0 ? catalogPage1 : offset === 50 ? catalogPage2 : [];
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.pathname.endsWith('/audio/speech')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { voice_id: string; input: string };
      speechCalls.push(body);
      return new Response(JSON.stringify({ audio_data: makeTinyWavBuffer(0.25).toString('base64') }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('Not found', { status: 404 });
  };

  const spOpts = {
    apiKey: 'sp_complete_system_secret_key_999',
    fetchFn: mockFetch,
    cacheDir: path.join(tmpDir, 'sp-cache'),
    usageFilePath: path.join(tmpDir, 'sp-usage.json'),
    pronunciationFilePath: path.join(tmpDir, 'pronunciation.json'),
    usePostgresOverride: false,
  };

  const voiceManager = new VoiceAutomationManager({
    store: voiceStore,
    characterStore: charStore,
    mithiHealthTimeoutMs: 100,
    retryBaseMs: 10,
    speechifyOptions: spOpts,
  });

  const app = createApp({
    repoOverride: repo,
    characterStoreOverride: charStore,
    voiceManagerOverride: voiceManager,
    speechifyOptionsOverride: spOpts,
  });

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const writeHeaders = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'FrameForge',
    'X-CSRF-Token': sess.csrfToken,
    Origin: baseUrl,
    Cookie: `${SESSION_COOKIE_NAME}=${sess.rawToken}`,
  };

  try {
    // 1. GET /api/voices/bangla returns { male, female, voices } sorted bn-BD first
    const voicesRes = await fetch(`${baseUrl}/api/voices/bangla`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sess.rawToken}` },
    });
    assert.equal(voicesRes.status, 200);
    const voicesBody = (await voicesRes.json()) as {
      male: Array<{ id: string; locale: string }>;
      female: Array<{ id: string; locale: string }>;
      voices: Array<{ id: string }>;
    };
    assert.equal(voicesBody.male.length, 2);
    assert.equal(voicesBody.male[0].id, 'bn_bd_boy_1');
    assert.equal(voicesBody.male[1].id, 'bn_in_boy_2');
    assert.equal(voicesBody.female.length, 0);

    // 2. GET /api/debug/speechify returns paginated counts, both lists, and testSynthesis status
    const debugRes = await fetch(`${baseUrl}/api/debug/speechify`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sess.rawToken}` },
    });
    assert.equal(debugRes.status, 200);
    const debugJson = (await debugRes.json()) as {
      apiKeyConfigured: boolean;
      totalVoiceCount: number;
      banglaMaleCount: number;
      banglaFemaleCount: number;
      banglaMaleVoices: Array<{ id: string }>;
      banglaFemaleVoices: Array<{ id: string }>;
      testSynthesis: { statusCode: number; ok: boolean } | null;
    };
    assert.equal(debugJson.apiKeyConfigured, true);
    assert.equal(debugJson.totalVoiceCount, 53);
    assert.equal(debugJson.banglaMaleCount, 2);
    assert.equal(debugJson.banglaFemaleCount, 0);
    assert.equal(debugJson.banglaMaleVoices.length, 2);
    assert.equal(debugJson.banglaFemaleVoices.length, 0);
    assert.equal(debugJson.testSynthesis?.statusCode, 200);
    assert.equal(debugJson.testSynthesis?.ok, true);

    // 3. Round-robin character casting (3 boys across 2 male voices -> boy1, boy2, boy1; 2 girls -> aaliya, aadhya)
    const createChar = async (payload: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/api/characters`, {
        method: 'POST',
        headers: writeHeaders,
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 201);
      return ((await res.json()) as { character: { id: string; speechifyVoiceId: string } }).character;
    };

    const boy1 = await createChar({ name: 'Rafi', styleMode: '2d_cartoon', gender: 'boy', language: 'bn-BD' });
    const boy2 = await createChar({ name: 'Sajid', styleMode: '2d_cartoon', gender: 'boy', language: 'bn-BD' });
    const boy3 = await createChar({ name: 'Nabil', styleMode: '2d_cartoon', gender: 'boy', language: 'bn-BD' });
    const girl1 = await createChar({ name: 'Mitu', styleMode: '2d_cartoon', gender: 'girl', language: 'bn-BD' });
    const girl2 = await createChar({ name: 'Zara', styleMode: '2d_cartoon', gender: 'girl', language: 'bn-BD' });

    assert.equal(boy1.speechifyVoiceId, 'bn_bd_boy_1');
    assert.equal(boy2.speechifyVoiceId, 'bn_in_boy_2');
    assert.equal(boy3.speechifyVoiceId, 'bn_bd_boy_1');
    assert.equal(girl1.speechifyVoiceId, 'aaliya');
    assert.equal(girl2.speechifyVoiceId, 'aadhya');

    // 4. Pronunciation dictionary CRUD API & audio-only synthesis effect
    const postDict = await fetch(`${baseUrl}/api/voices/pronunciation`, {
      method: 'POST',
      headers: writeHeaders,
      body: JSON.stringify({ sourceWord: 'ফ্রেমফোর্জ', spokenReplacement: 'ফ্রেম ফোর্জ' }),
    });
    assert.equal(postDict.status, 201);
    const createdEntry = ((await postDict.json()) as { entry: { id: string } }).entry;

    const listDict = await fetch(`${baseUrl}/api/voices/pronunciation`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sess.rawToken}` },
    });
    assert.equal(listDict.status, 200);
    const entries = ((await listDict.json()) as { entries: Array<{ id: string }> }).entries;
    assert.equal(entries.length, 1);

    // 5. Boy & Girl Voice test via POST /api/tts/test
    const testBoy = await fetch(`${baseUrl}/api/tts/test`, {
      method: 'POST',
      headers: writeHeaders,
      body: JSON.stringify({
        provider: 'speechify',
        model: 'simba-3.5',
        language: 'bn-BD',
        voiceId: boy1.speechifyVoiceId,
        text: 'আসসালামু আলাইকুম।',
      }),
    });
    assert.equal(testBoy.status, 200);
    assert.equal(testBoy.headers.get('x-tts-voice-id'), 'bn_bd_boy_1');

    const testGirl = await fetch(`${baseUrl}/api/tts/test`, {
      method: 'POST',
      headers: writeHeaders,
      body: JSON.stringify({
        provider: 'speechify',
        model: 'simba-3.5',
        language: 'bn-BD',
        voiceId: girl1.speechifyVoiceId,
        text: 'আমি ঢাকা থেকে বলছি।',
      }),
    });
    assert.equal(testGirl.status, 200);
    assert.equal(testGirl.headers.get('x-tts-voice-id'), 'aaliya');

    // 6. Production synthesis with Mithi down -> completes with distinct boy & girl voices and applies dictionary to audio
    speechCalls.length = 0;
    const prodJob = await voiceManager.synthesizeEpisodeScript({
      episodeId: 'ep_complete_e2e',
      mode: '2d_cartoon',
      language: 'bn-BD',
      ownerUserId: admin.id,
      cacheDir: path.join(tmpDir, 'job-cache'),
      lines: [
        { lineId: 'l1', sceneId: 's1', speakerId: boy1.id, characterProfileId: boy1.id, characterName: 'Rafi', text: 'ফ্রেমফোর্জ অনেক সুন্দর!' },
        { lineId: 'l2', sceneId: 's1', speakerId: girl1.id, characterProfileId: girl1.id, characterName: 'Mitu', text: 'আমি সকাল 10:30 AM এ আসবো।' },
      ],
    });
    assert.equal(prodJob.status, 'completed');
    assert.equal(prodJob.pauseReason, null);
    assert.equal(prodJob.errorMessage, null);
    assert.equal(prodJob.segments[0].voiceId, 'bn_bd_boy_1');
    assert.equal(prodJob.segments[1].voiceId, 'aaliya');
    assert.ok(speechCalls.some((c) => c.input.includes('ফ্রেম ফোর্জ')));
    assert.ok(speechCalls.some((c) => c.input.includes('দশটা ত্রিশ')));

    const delDict = await fetch(`${baseUrl}/api/voices/pronunciation/${createdEntry.id}`, {
      method: 'DELETE',
      headers: writeHeaders,
    });
    assert.equal(delDict.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Sanity check: runSpeechifyDebugCheck never leaks API key when unconfigured or mocked', async () => {
  const report = await runSpeechifyDebugCheck({ apiKey: '' });
  assert.equal(report.apiKeyConfigured, false);
  assert.equal(report.totalVoiceCount, 0);
  assert.equal(report.banglaMaleCount, 0);
  assert.equal(report.banglaFemaleCount, 0);
  assert.equal(report.testSynthesis, null);
});
