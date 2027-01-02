import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../server.ts';
import { createStoreUser, createSessionForUser, SESSION_COOKIE_NAME } from '../server/auth.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { CharacterReferenceStore } from '../server/engines/cinematic/characterStore.ts';
import {
  SPEECHIFY_MONTHLY_LIMIT_CHARS,
  SPEECHIFY_MONTHLY_WARN_CHARS,
  SPEECHIFY_TEST_PHRASE,
  concatenateMp3Buffers,
  normalizeBangladeshiBangla,
  splitBanglaTextIntoChunks,
  synthesizeWithSpeechify,
} from '../server/engines/voice/speechifyTts.ts';

function makeFakeMp3(tag: string): Buffer {
  // Minimal ID3v2 header + mock MPEG frame bytes for deterministic concatenation testing
  const body = Buffer.from(`MP3DATA:${tag}`, 'utf-8');
  const id3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x54, 0x45, 0x53, 0x54]);
  return Buffer.concat([id3, body]);
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Bangladeshi Bangla normalizer converts required colloquial words and digits cleanly', () => {
  const input = 'আমি জল খাব। আজ ৩টি আম এবং 25টা লিচু নিয়ে ঢাকা যাব। জলবায়ু ভালো, আমি খাবার খাবো এবং তিনি যাবেন।';
  const out = normalizeBangladeshiBangla(input);
  assert.ok(out.includes('পানি খাবো।'), `Expected "পানি খাবো।" in: ${out}`);
  assert.ok(out.includes('তিনটা আম'), `Expected "তিনটা আম" in: ${out}`);
  assert.ok(out.includes('পঁচিশটা লিচু'), `Expected "পঁচিশটা লিচু" in: ${out}`);
  assert.ok(out.includes('ঢাকা যাবো।'), `Expected "ঢাকা যাবো।" in: ${out}`);
  // Ensure compound / already-normalized words are untouched
  assert.ok(out.includes('জলবায়ু ভালো'), `Expected "জলবায়ু" preserved in: ${out}`);
  assert.ok(out.includes('খাবার খাবো'), `Expected "খাবার খাবো" preserved in: ${out}`);
  assert.ok(out.includes('যাবেন'), `Expected "যাবেন" preserved in: ${out}`);

  const exactList = normalizeBangladeshiBangla('জল তিনটি যাব খাব 123 ৪০');
  assert.equal(exactList, 'পানি তিনটা যাবো খাবো একশো তেইশ চল্লিশ');
});

test('Chunk splitter respects 400-char limit at । ? ! boundaries', () => {
  const s1 = 'আসসালামু আলাইকুম, আমি ঢাকা থেকে বলছি।';
  const s2 = 'আজকের আবহাওয়া অনেক সুন্দর এবং আমরা নদীতে ঘুরতে যাবো?';
  const s3 = 'চলো সবাই মিলে একসাথে আনন্দে সময় কাটাই!';
  const longText = Array.from({ length: 24 }, (_, i) => `${i % 3 === 0 ? s1 : i % 3 === 1 ? s2 : s3}`).join(' ');
  const chunks = splitBanglaTextIntoChunks(longText, 400);
  assert.ok(chunks.length >= 3, `Expected multiple chunks, got ${chunks.length}`);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 400, `Chunk exceeded 400 chars: ${chunk.length}`);
    assert.ok(/[।?!]$/.test(chunk), `Expected chunk to end at sentence boundary: "${chunk.slice(-15)}"`);
  }
});

test('MP3 concatenation strips duplicate ID3v2 headers on subsequent chunks', () => {
  const a = makeFakeMp3('chunk1');
  const b = makeFakeMp3('chunk2');
  const joined = concatenateMp3Buffers([a, b]);
  assert.ok(joined.includes(Buffer.from('MP3DATA:chunk1')));
  assert.ok(joined.includes(Buffer.from('MP3DATA:chunk2')));
  assert.equal(joined.length, a.length + Buffer.from('MP3DATA:chunk2').length);
});

test('Speechify routes: voice filtering, boy/girl auto-assignment with distinct voices, bn-BD->bn retry, cache hit, and 300k/330k guard', async () => {
  const tmpDir = makeTempDir('ff-speechify-test-');
  const cacheDir = path.join(tmpDir, 'tts-cache');
  const usageFilePath = path.join(tmpDir, 'speechify-usage.json');
  const charStore = new CharacterReferenceStore({
    filePath: path.join(tmpDir, 'characters.json'),
    usePostgres: false,
  });
  const repo = new FileRepository();

  const user = await createStoreUser(
    {
      email: `admin_${Date.now()}@test.local`,
      password: 'StrongTestPassword!123',
      role: 'admin',
    },
    repo,
  );
  const session = await createSessionForUser(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      source: 'store',
    },
    repo,
  );
  const authCookie = `${SESSION_COOKIE_NAME}=${session.rawToken}`;

  const speechCalls: Array<{
    input: string;
    voice_id: string;
    audio_format: string;
    language: string;
    model: string;
  }> = [];

  const mockVoicesPayload = [
    { id: 'en_male_1', display_name: 'English Bob', gender: 'male', locale: 'en-US' },
    { id: 'bn_bd_male_rafiq', display_name: 'Rafiq (BD)', gender: 'male', locale: 'bn-BD' },
    { id: 'bn_bd_female_tania', display_name: 'Tania (BD)', gender: 'female', locale: 'bn-BD' },
    { id: 'bn_in_female_priya', display_name: 'Priya (IN)', gender: 'female', locale: 'bn-IN' },
  ];

  const mockFetch: typeof fetch = async (url, init) => {
    const urlStr = String(url);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), 'Bearer test-speechify-secret-key');

    if (urlStr.split('?')[0].endsWith('/v1/voices')) {
      return new Response(JSON.stringify(mockVoicesPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.endsWith('/v1/audio/speech')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        input: string;
        voice_id: string;
        audio_format: string;
        language: string;
        model: string;
      };
      speechCalls.push(body);
      assert.equal(body.audio_format, 'mp3');
      assert.equal(body.model, 'simba-3.5');

      // Simulate bn-BD error for girl voice to test single retry with "bn"
      if (body.voice_id === 'bn_bd_female_tania' && body.language === 'bn-BD') {
        return new Response(JSON.stringify({ error: 'bn-BD unsupported temporarily' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const fakeAudio = makeFakeMp3(`${body.voice_id}:${body.language}:${body.input.slice(0, 12)}`);
      return new Response(
        JSON.stringify({
          audio_data: fakeAudio.toString('base64'),
          audio_format: 'mp3',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response('Not found', { status: 404 });
  };

  const app = createApp({
    repoOverride: repo,
    characterStoreOverride: charStore,
    speechifyOptionsOverride: {
      apiKey: 'test-speechify-secret-key',
      fetchFn: mockFetch,
      cacheDir,
      usageFilePath,
      usePostgresOverride: false,
    },
  });

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. GET /api/voices/bangla filters only locale starting with "bn"
    const voicesRes = await fetch(`${baseUrl}/api/voices/bangla`, {
      headers: { Cookie: authCookie },
    });
    assert.equal(voicesRes.status, 200);
    const voicesJson = (await voicesRes.json()) as {
      voices: Array<{ id: string; display_name: string; gender: string; locale: string }>;
    };
    assert.equal(voicesJson.voices.length, 3);
    assert.ok(voicesJson.voices.every((v) => v.locale.toLowerCase().startsWith('bn')));
    assert.ok(!voicesJson.voices.some((v) => v.id === 'en_male_1'));
    assert.deepEqual(Object.keys(voicesJson.voices[0]).sort(), ['display_name', 'gender', 'id', 'locale']);

    // 2. Create two characters: one boy, one girl (without preset speechifyVoiceId)
    const boy = await charStore.createProfile({
      ownerUserId: user.id,
      name: 'Rafi',
      styleMode: '2d_cartoon',
      gender: 'boy',
      immutableTraits: { canonicalAppearance: 'A cheerful young boy wearing a blue shirt' },
    });
    const girl = await charStore.createProfile({
      ownerUserId: user.id,
      name: 'Mitu',
      styleMode: '2d_cartoon',
      gender: 'girl',
      immutableTraits: { canonicalAppearance: 'A curious young girl wearing a yellow dress' },
    });

    // 3. Generate boy line -> auto-assigns native Bangla male voice and saves it
    const boyRes = await fetch(`${baseUrl}/api/tts/character-line`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: authCookie,
        Origin: baseUrl,
        'X-CSRF-Token': session.csrfToken,
      },
      body: JSON.stringify({
        text: 'আমি জল খাব। আমি স্কুলে যাব।',
        characterId: boy.id,
      }),
    });
    assert.equal(boyRes.status, 200);
    assert.equal(boyRes.headers.get('content-type'), 'audio/mpeg');
    assert.equal(boyRes.headers.get('x-tts-voice-id'), 'bn_bd_male_rafiq');
    assert.equal(boyRes.headers.get('x-tts-auto-assigned'), 'true');
    assert.equal(boyRes.headers.get('x-tts-cache-hit'), 'false');
    assert.equal(boyRes.headers.get('x-tts-language'), 'bn-BD');
    const boyBuf = Buffer.from(await boyRes.arrayBuffer());
    assert.ok(boyBuf.length > 10);

    // Confirm normalizer ran before sending to Speechify
    assert.equal(speechCalls[0].input, 'আমি পানি খাবো। আমি স্কুলে যাবো।');

    // Confirm saved permanently on boy character
    const savedBoy = await charStore.getProfileById(boy.id);
    assert.equal(savedBoy?.speechifyVoiceId, 'bn_bd_male_rafiq');

    // 4. Generate girl line -> auto-assigns DIFFERENT native Bangla female voice, retries bn-BD -> bn once
    const girlRes = await fetch(`${baseUrl}/api/tts/character-line`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: authCookie,
        Origin: baseUrl,
        'X-CSRF-Token': session.csrfToken,
      },
      body: JSON.stringify({
        text: SPEECHIFY_TEST_PHRASE,
        characterId: girl.id,
      }),
    });
    assert.equal(girlRes.status, 200);
    assert.equal(girlRes.headers.get('content-type'), 'audio/mpeg');
    assert.equal(girlRes.headers.get('x-tts-voice-id'), 'bn_bd_female_tania');
    assert.equal(girlRes.headers.get('x-tts-auto-assigned'), 'true');
    assert.equal(girlRes.headers.get('x-tts-language'), 'bn');
    assert.notEqual(
      boyRes.headers.get('x-tts-voice-id'),
      girlRes.headers.get('x-tts-voice-id'),
      'Boy and girl characters must use different native Bangla voices',
    );
    const savedGirl = await charStore.getProfileById(girl.id);
    assert.equal(savedGirl?.speechifyVoiceId, 'bn_bd_female_tania');

    // 5. Repeat boy line -> MUST hit cache without calling Speechify again
    const callsBeforeCache = speechCalls.length;
    const boyCachedRes = await fetch(`${baseUrl}/api/tts/character-line`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: authCookie,
        Origin: baseUrl,
        'X-CSRF-Token': session.csrfToken,
      },
      body: JSON.stringify({
        text: 'আমি জল খাব। আমি স্কুলে যাব।',
        characterId: boy.id,
      }),
    });
    assert.equal(boyCachedRes.status, 200);
    assert.equal(boyCachedRes.headers.get('x-tts-cache-hit'), 'true');
    assert.equal(boyCachedRes.headers.get('x-tts-auto-assigned'), 'false');
    assert.equal(boyCachedRes.headers.get('x-tts-voice-id'), 'bn_bd_male_rafiq');
    assert.equal(speechCalls.length, callsBeforeCache, 'Cache hit must not call Speechify API');

    // 6. Verify frontend code never references SPEECHIFY_API_KEY or browser speechSynthesis
    const srcFiles = [
      'src/components/CharacterVoiceSection.tsx',
      'src/components/CharacterLibraryPanel.tsx',
      'src/components/SceneSpeechifyPanel.tsx',
      'src/lib/api.ts',
    ];
    for (const rel of srcFiles) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf-8');
      assert.ok(!content.includes('SPEECHIFY_API_KEY'), `${rel} must never reference SPEECHIFY_API_KEY`);
      assert.ok(!content.includes('speechSynthesis'), `${rel} must never silently fall back to browser voice`);
    }

    // 7. Usage guard: warn at 300,000 and block at 330,000
    const guardMonth = new Date().toISOString().slice(0, 7);
    const guardUsagePath = path.join(tmpDir, 'guard-usage.json');
    fs.writeFileSync(
      guardUsagePath,
      JSON.stringify({
        version: 1,
        months: {
          [guardMonth]: {
            charactersUsed: SPEECHIFY_MONTHLY_WARN_CHARS,
            requestCount: 100,
            cacheHitCount: 0,
            updatedAt: new Date().toISOString(),
          },
        },
      }),
    );

    const warnRes = await synthesizeWithSpeechify(
      { text: 'হ্যালো বন্ধু।', voiceId: 'bn_bd_male_rafiq', speed: 0.95 },
      {
        apiKey: 'test-speechify-secret-key',
        fetchFn: mockFetch,
        cacheDir: path.join(tmpDir, 'guard-cache'),
        usageFilePath: guardUsagePath,
        usePostgresOverride: false,
      },
    );
    assert.equal(warnRes.usage.warning, true);
    assert.equal(warnRes.usage.blocked, false);

    // Push usage to 330,000 -> must block
    fs.writeFileSync(
      guardUsagePath,
      JSON.stringify({
        version: 1,
        months: {
          [guardMonth]: {
            charactersUsed: SPEECHIFY_MONTHLY_LIMIT_CHARS,
            requestCount: 120,
            cacheHitCount: 0,
            updatedAt: new Date().toISOString(),
          },
        },
      }),
    );
    await assert.rejects(
      () =>
        synthesizeWithSpeechify(
          { text: 'নতুন লাইন।', voiceId: 'bn_bd_male_rafiq', speed: 0.95 },
          {
            apiKey: 'test-speechify-secret-key',
            fetchFn: mockFetch,
            cacheDir: path.join(tmpDir, 'guard-cache'),
            usageFilePath: guardUsagePath,
            usePostgresOverride: false,
          },
        ),
      (err: unknown) => {
        const e = err as { statusCode?: number; code?: string };
        return e.statusCode === 429 && e.code === 'speechify_monthly_limit_exceeded';
      },
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
