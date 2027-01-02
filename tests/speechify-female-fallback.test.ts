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
  clearWorkingFemaleBanglaVoiceCache,
  runSpeechifyDebugCheck,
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

const CATALOG_WITH_ONLY_ABHIJIT_BN = [
  { id: 'abhijit', display_name: 'Abhijit', gender: 'male', locale: 'bn-IN' },
  { id: 'hi_fem_ananya', display_name: 'Ananya', gender: 'female', locale: 'hi-IN' },
  { id: 'en_in_fem_meera', display_name: 'Meera', gender: 'female', locale: 'en-IN' },
  { id: 'en_us_fem_sarah', display_name: 'Sarah', gender: 'female', locale: 'en-US' },
  { id: 'en_us_fem_emma', display_name: 'Emma', gender: 'female', locale: 'en-US' },
  { id: 'en_gb_fem_olivia', display_name: 'Olivia', gender: 'female', locale: 'en-GB' },
  { id: 'en_au_fem_chloe', display_name: 'Chloe', gender: 'female', locale: 'en-AU' },
];

test('Debug endpoint returns ALL voices, locale counts, and tests 5 female voices speaking Bangla', async () => {
  clearWorkingFemaleBanglaVoiceCache();
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.split('?')[0].endsWith('/voices')) {
      return new Response(JSON.stringify(CATALOG_WITH_ONLY_ABHIJIT_BN), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { voice_id?: string };
    if (body.voice_id === 'hi_fem_ananya') {
      return new Response(JSON.stringify({ error: 'Not supported for bn-BD' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    const wavB64 = makeTinyWavBuffer(0.2).toString('base64');
    return new Response(JSON.stringify({ audio_data: wavB64 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const report = await runSpeechifyDebugCheck({
    apiKey: 'sp_test_key_for_catalog_123456',
    fetchFn: fakeFetch,
  });

  assert.equal(report.totalVoiceCount, 7);
  assert.equal(report.countsByLocale['bn-IN'], 1);
  assert.equal(report.countsByLocale['hi-IN'], 1);
  assert.equal(report.countsByLocale['en-US'], 2);
  assert.equal(report.allVoices.length, 7);
  assert.equal(report.bnVoiceCount, 1);
  assert.equal(report.femaleBanglaProbe.length, 5);
  assert.equal(report.femaleBanglaProbe[0].voiceId, 'hi_fem_ananya');
  assert.equal(report.femaleBanglaProbe[0].ok, false);
  assert.ok(report.workingFemaleBanglaVoices.includes('en_in_fem_meera'));
});

test('Production boy + girl Bangla dialogue succeeds using working cross-locale female voice and JSON audio_data', async () => {
  clearWorkingFemaleBanglaVoiceCache();
  const tmpDir = makeTempDir('ff_girl_cross_locale_');
  const voiceStore = new VoiceAutomationStore({ filePath: path.join(tmpDir, 'voice.json'), usePostgres: false });
  const charStore = new CharacterReferenceStore({ filePath: path.join(tmpDir, 'chars.json'), usePostgres: false });

  await voiceStore.updateSettings(
    { speechifyModel: 'simba-multilingual', speechifyLanguage: 'bn' },
    'admin',
  );

  const boy = await charStore.createProfile({
    ownerUserId: 'u1',
    name: 'Rafi',
    styleMode: '2d_cartoon',
    gender: 'boy',
    voiceId: 'Puck',
    speechifySpeed: 0.95,
    speechifyPitch: 0,
    immutableTraits: { canonicalAppearance: 'young Bangladeshi boy' },
  });
  const girl = await charStore.createProfile({
    ownerUserId: 'u1',
    name: 'Mina',
    styleMode: '2d_cartoon',
    gender: 'girl',
    voiceId: 'Kore',
    speechifySpeed: 0.95,
    speechifyPitch: 0,
    immutableTraits: { canonicalAppearance: 'young Bangladeshi girl' },
  });

  const synthRequests: Array<{ voice_id: string; model: string; language: string }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.split('?')[0].endsWith('/voices')) {
      return new Response(JSON.stringify(CATALOG_WITH_ONLY_ABHIJIT_BN), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      voice_id: string;
      model: string;
      language: string;
    };
    synthRequests.push({ voice_id: body.voice_id, model: body.model, language: body.language });
    if (body.voice_id === 'hi_fem_ananya') {
      return new Response(JSON.stringify({ error: 'nope' }), { status: 400 });
    }
    // Return data-URI prefixed JSON base64 audio_data to verify robust production parsing
    const wavB64 = `data:audio/wav;base64,${makeTinyWavBuffer(0.25).toString('base64')}`;
    return new Response(JSON.stringify({ audio_data: wavB64 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const manager = new VoiceAutomationManager({
    store: voiceStore,
    characterStore: charStore,
    mithiHealthTimeoutMs: 100,
    retryBaseMs: 10,
    speechifyOptions: {
      apiKey: 'sp_test_prod_girl_123456',
      fetchFn: fakeFetch,
      cacheDir: path.join(tmpDir, 'sp-cache'),
      usageFilePath: path.join(tmpDir, 'sp-usage.json'),
      usePostgresOverride: false,
    },
  });

  try {
    const job = await manager.synthesizeEpisodeScript({
      episodeId: 'ep_boy_girl_abhijit_only',
      mode: '2d_cartoon',
      language: 'bn-BD',
      ownerUserId: 'u1',
      cacheDir: path.join(tmpDir, 'job-cache'),
      lines: [
        { lineId: 'l_boy', sceneId: 's1', speakerId: boy.id, characterProfileId: boy.id, characterName: 'Rafi', text: 'আসসালামু আলাইকুম। তুমি কেমন আছো?' },
        { lineId: 'l_girl', sceneId: 's1', speakerId: girl.id, characterProfileId: girl.id, characterName: 'Mina', text: 'আমি ভালো আছি। তুমি এখন বাসায় আছো?' },
      ],
    });

    assert.equal(job.status, 'completed');
    assert.equal(job.errorMessage, null);
    assert.equal(job.segments.length, 2);
    assert.equal(job.segments[0].voiceId, 'abhijit');
    assert.equal(job.segments[1].voiceId, 'en_in_fem_meera');
    assert.equal(job.segments[0].modelUsed, 'speechify-simba-multilingual');
    assert.equal(job.segments[1].modelUsed, 'speechify-simba-multilingual');
    assert.ok(synthRequests.every((r) => r.model === 'simba-multilingual' && r.language === 'bn'));

    const updatedGirl = await charStore.getProfileById(girl.id);
    assert.equal(updatedGirl?.speechifyVoiceId, 'en_in_fem_meera');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Production falls back to abhijit with raised pitch when NO female voice works at all', async () => {
  clearWorkingFemaleBanglaVoiceCache();
  const tmpDir = makeTempDir('ff_girl_pitch_fallback_');
  const voiceStore = new VoiceAutomationStore({ filePath: path.join(tmpDir, 'voice.json'), usePostgres: false });
  const charStore = new CharacterReferenceStore({ filePath: path.join(tmpDir, 'chars.json'), usePostgres: false });

  const girl = await charStore.createProfile({
    ownerUserId: 'u1',
    name: 'Tania',
    styleMode: '2d_cartoon',
    gender: 'girl',
    voiceId: 'Kore',
    speechifySpeed: 0.95,
    speechifyPitch: 0,
    immutableTraits: { canonicalAppearance: 'young Bangladeshi girl' },
  });

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.split('?')[0].endsWith('/voices')) {
      return new Response(JSON.stringify(CATALOG_WITH_ONLY_ABHIJIT_BN), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { voice_id: string };
    if (body.voice_id !== 'abhijit') {
      return new Response(JSON.stringify({ error: 'Voice cannot speak Bangla' }), { status: 400 });
    }
    return new Response(JSON.stringify({ audio_data: makeTinyWavBuffer(0.2).toString('base64') }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const manager = new VoiceAutomationManager({
    store: voiceStore,
    characterStore: charStore,
    mithiHealthTimeoutMs: 100,
    retryBaseMs: 10,
    speechifyOptions: {
      apiKey: 'sp_test_pitch_fallback_123456',
      fetchFn: fakeFetch,
      cacheDir: path.join(tmpDir, 'sp-cache'),
      usageFilePath: path.join(tmpDir, 'sp-usage.json'),
      usePostgresOverride: false,
    },
  });

  try {
    const job = await manager.synthesizeEpisodeScript({
      episodeId: 'ep_pitch_fallback',
      mode: '2d_cartoon',
      language: 'bn-BD',
      ownerUserId: 'u1',
      cacheDir: path.join(tmpDir, 'job-cache'),
      lines: [
        { lineId: 'l_girl', sceneId: 's1', speakerId: girl.id, characterProfileId: girl.id, characterName: 'Tania', text: 'আসসালামু আলাইকুম।' },
      ],
    });
    assert.equal(job.status, 'completed');
    assert.equal(job.errorMessage, null);
    assert.equal(job.segments[0].voiceId, 'abhijit');

    const updatedGirl = await charStore.getProfileById(girl.id);
    assert.equal(updatedGirl?.speechifyVoiceId, 'abhijit');
    assert.ok((updatedGirl?.speechifyPitch ?? 0) >= 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('POST /api/tts/test returns audio with metadata headers on success and full error body on failure', async () => {
  const tmpDir = makeTempDir('ff_tts_test_route_');
  const repo = new FileRepository();
  const secretKey = 'sp_tts_test_secret_KEY_456789';

  const admin = await createStoreUser(
    { email: `ttstest_${Date.now()}@test.local`, password: 'StrongTestPassword!123', role: 'admin' },
    repo,
  );
  const sess = await createSessionForUser(
    { id: admin.id, email: admin.email, role: admin.role, source: 'store' },
    repo,
  );

  let mode: 'ok' | 'fail' = 'ok';
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.split('?')[0].endsWith('/voices')) {
      return new Response(JSON.stringify(CATALOG_WITH_ONLY_ABHIJIT_BN), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (mode === 'ok') {
      return new Response(JSON.stringify({ audio_data: Buffer.from('MP3TESTDATA').toString('base64') }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ detail: `Bad model simba-3.5 (${secretKey})` }), {
      status: 422,
      headers: { 'content-type': 'application/json' },
    });
  };

  const app = createApp({
    repoOverride: repo,
    speechifyOptionsOverride: {
      apiKey: secretKey,
      fetchFn: fakeFetch,
      cacheDir: path.join(tmpDir, 'cache'),
      usageFilePath: path.join(tmpDir, 'usage.json'),
      usePostgresOverride: false,
    },
  });

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. All voices endpoint returns full catalog
    const voicesRes = await fetch(`${baseUrl}/api/voices/all`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sess.rawToken}` },
    });
    assert.equal(voicesRes.status, 200);
    const voicesBody = (await voicesRes.json()) as { totalVoiceCount: number };
    assert.equal(voicesBody.totalVoiceCount, 7);

    // 2. Successful Speechify direct test
    const okRes = await fetch(`${baseUrl}/api/tts/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FrameForge',
        'X-CSRF-Token': sess.csrfToken,
        Origin: baseUrl,
        Cookie: `${SESSION_COOKIE_NAME}=${sess.rawToken}`,
      },
      body: JSON.stringify({
        provider: 'speechify',
        model: 'simba-3.5',
        language: 'bn-BD',
        voiceId: 'en_in_fem_meera',
        text: 'আসসালামু আলাইকুম।',
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('x-tts-provider'), 'speechify');
    assert.equal(okRes.headers.get('x-tts-model'), 'simba-3.5');
    assert.equal(okRes.headers.get('x-tts-voice-id'), 'en_in_fem_meera');
    assert.equal(okRes.headers.get('x-tts-language'), 'bn-BD');
    assert.equal(okRes.headers.get('x-tts-status'), '200');
    assert.ok(Number(okRes.headers.get('x-tts-response-time-ms')) >= 1);

    // 3. Failed Speechify test returns status code + redacted error body
    mode = 'fail';
    const failRes = await fetch(`${baseUrl}/api/tts/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FrameForge',
        'X-CSRF-Token': sess.csrfToken,
        Origin: baseUrl,
        Cookie: `${SESSION_COOKIE_NAME}=${sess.rawToken}`,
      },
      body: JSON.stringify({
        provider: 'speechify',
        model: 'simba-3.5',
        language: 'bn-BD',
        voiceId: 'en_in_fem_meera',
        text: 'আসসালামু আলাইকুম।',
      }),
    });
    assert.equal(failRes.status, 422);
    const failJson = (await failRes.json()) as { ok: boolean; statusCode: number; error: string };
    assert.equal(failJson.ok, false);
    assert.equal(failJson.statusCode, 422);
    assert.ok(failJson.error.includes('Bad model simba-3.5'));
    assert.ok(failJson.error.includes('[REDACTED]'));
    assert.ok(!failJson.error.includes(secretKey));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
