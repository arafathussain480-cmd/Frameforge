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
  MITHI_HEALTH_CHECK_TIMEOUT_MS,
  USER_SAFE_VOICE_ERROR,
  clearVoiceFallbackDiagnostics,
  getVoiceFallbackDiagnostics,
} from '../server/engines/voice/voiceFallbackDiagnostics.ts';
import { VoiceAutomationManager } from '../server/engines/voice/voiceManager.ts';
import { VoiceAutomationStore } from '../server/engines/voice/voiceStore.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSineWav(durationSec = 0.25, sampleRate = 24000, freq = 440): Buffer {
  const numSamples = Math.max(1, Math.floor(durationSec * sampleRate));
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
    const sample = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 12000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

const MOCK_BANGLA_VOICES = [
  { id: 'bn_bd_male_rafiq', display_name: 'Rafiq (BD)', gender: 'male', locale: 'bn-BD' },
  { id: 'bn_bd_female_tania', display_name: 'Tania (BD)', gender: 'female', locale: 'bn-BD' },
];

function createMockSpeechifyFetch(opts: { failSpeech?: boolean } = {}): typeof fetch {
  return async (url) => {
    const urlStr = String(url);
    if (urlStr.split('?')[0].endsWith('/v1/voices')) {
      return new Response(JSON.stringify(MOCK_BANGLA_VOICES), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (urlStr.endsWith('/v1/audio/speech')) {
      if (opts.failSpeech) {
        return new Response(JSON.stringify({ error: 'Upstream 503' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const wav = makeSineWav(0.3);
      return new Response(
        JSON.stringify({ audio_data: wav.toString('base64'), audio_format: 'mp3' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('Not found', { status: 404 });
  };
}

test('Mithi health check timeout constant is 5 seconds', () => {
  assert.equal(MITHI_HEALTH_CHECK_TIMEOUT_MS, 5_000);
});

test('Mithi down: boy and girl bn-BD dialogues silently fall back to Speechify, save voices, complete job, and log admin-only diagnostics', async () => {
  clearVoiceFallbackDiagnostics();
  const tmpDir = makeTempDir('ff-silent-fb-');
  try {
    const charStore = new CharacterReferenceStore({
      filePath: path.join(tmpDir, 'chars.json'),
      usePostgres: false,
    });
    const voiceStore = new VoiceAutomationStore({
      filePath: path.join(tmpDir, 'voice-store.json'),
      usePostgres: false,
    });

    const boy = await charStore.createProfile({
      ownerUserId: 'u_owner',
      name: 'Rafi',
      styleMode: '2d_cartoon',
      gender: 'boy',
      immutableTraits: { canonicalAppearance: 'A boy wearing a blue shirt' },
    });
    const girl = await charStore.createProfile({
      ownerUserId: 'u_owner',
      name: 'Mitu',
      styleMode: '2d_cartoon',
      gender: 'girl',
      immutableTraits: { canonicalAppearance: 'A girl wearing a yellow dress' },
    });

    // Simulate Mithi completely down / hanging beyond timeout
    const hangingMithiProbe = async () => {
      await new Promise((r) => setTimeout(r, 2_000));
      return {
        available: false,
        healthy: false,
        device: 'cpu' as const,
        gpuName: null,
        vramMb: null,
        supportedProviders: [],
        missingPrerequisites: ['mithi_weights_missing'],
        error: 'Mithi worker unreachable',
      };
    };

    const manager = new VoiceAutomationManager({
      store: voiceStore,
      characterStore: charStore,
      localProbe: hangingMithiProbe,
      mithiHealthTimeoutMs: 300, // Fast timeout guard test (default is 5000ms)
      speechifyOptions: {
        apiKey: 'test-speechify-key',
        fetchFn: createMockSpeechifyFetch(),
        cacheDir: path.join(tmpDir, 'sp-cache'),
        usageFilePath: path.join(tmpDir, 'sp-usage.json'),
        usePostgresOverride: false,
      },
    });

    const started = Date.now();
    const job = await manager.synthesizeEpisodeScript({
      episodeId: 'ep_silent_bn_1',
      mode: '2d_cartoon',
      language: 'bn-BD',
      cacheDir: path.join(tmpDir, 'voice-cache'),
      lines: [
        {
          lineId: 'line_boy_1',
          sceneId: 'scene_1',
          speakerId: boy.id,
          characterProfileId: boy.id,
          characterName: boy.name,
          text: 'আমি আজ স্কুলে যাবো।',
        },
        {
          lineId: 'line_girl_1',
          sceneId: 'scene_1',
          speakerId: girl.id,
          characterProfileId: girl.id,
          characterName: girl.name,
          text: 'আমিও তোমার সাথে যাবো।',
        },
      ],
    });
    const elapsed = Date.now() - started;

    // Must not hang waiting for Mithi 2s probe
    assert.ok(elapsed < 1_800, `Expected fast timeout fallback, took ${elapsed}ms`);

    // Job must complete — NOT paused, NO blocked error, NO Mithi error exposed to user
    assert.equal(job.status, 'completed');
    assert.equal(job.pauseReason, null);
    assert.equal(job.errorMessage, null);
    assert.equal(job.completedSegments, 2);

    const boySeg = job.segments.find((s) => s.lineId === 'line_boy_1');
    const girlSeg = job.segments.find((s) => s.lineId === 'line_girl_1');
    assert.equal(boySeg?.providerUsed, 'speechify');
    assert.equal(boySeg?.voiceId, 'bn_bd_male_rafiq');
    assert.equal(girlSeg?.providerUsed, 'speechify');
    assert.equal(girlSeg?.voiceId, 'bn_bd_female_tania');
    assert.ok(boySeg?.wavPath && fs.existsSync(boySeg.wavPath));
    assert.ok(girlSeg?.wavPath && fs.existsSync(girlSeg.wavPath));

    // Character voices saved persistently for scene consistency
    const savedBoy = await charStore.getProfileById(boy.id);
    const savedGirl = await charStore.getProfileById(girl.id);
    assert.equal(savedBoy?.speechifyVoiceId, 'bn_bd_male_rafiq');
    assert.equal(savedGirl?.speechifyVoiceId, 'bn_bd_female_tania');

    // Admin diagnostics captured Mithi failure silently
    const diags = getVoiceFallbackDiagnostics(10);
    assert.ok(diags.length >= 2);
    assert.equal(diags[0].primaryProvider, 'mithi-v2-flash');
    assert.equal(diags[0].fallbackProvider, 'speechify');
    assert.equal(diags[0].mithiHealthy, false);
    assert.equal(diags[0].speechifySucceeded, true);
    assert.match(diags[0].reason, /timed out/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Both Mithi and Speechify fail -> user sees only safe error message, never Mithi error or paused status', async () => {
  clearVoiceFallbackDiagnostics();
  const tmpDir = makeTempDir('ff-both-fail-');
  try {
    const charStore = new CharacterReferenceStore({
      filePath: path.join(tmpDir, 'chars.json'),
      usePostgres: false,
    });
    const voiceStore = new VoiceAutomationStore({
      filePath: path.join(tmpDir, 'voice-store.json'),
      usePostgres: false,
    });

    const manager = new VoiceAutomationManager({
      store: voiceStore,
      characterStore: charStore,
      localProbe: async () => ({
        available: false,
        healthy: false,
        device: 'cpu',
        gpuName: null,
        vramMb: null,
        supportedProviders: [],
        missingPrerequisites: ['missing_weights'],
        error: 'SECRET_MITHI_INTERNAL_FAILURE',
      }),
      speechifyOptions: {
        apiKey: 'test-speechify-key',
        fetchFn: createMockSpeechifyFetch({ failSpeech: true }),
        cacheDir: path.join(tmpDir, 'sp-cache'),
        usageFilePath: path.join(tmpDir, 'sp-usage.json'),
        usePostgresOverride: false,
      },
    });

    const job = await manager.synthesizeEpisodeScript({
      episodeId: 'ep_both_fail',
      mode: '2d_cartoon',
      language: 'bn-BD',
      cacheDir: path.join(tmpDir, 'voice-cache'),
      lines: [
        {
          lineId: 'l1',
          sceneId: 's1',
          speakerId: 'boy',
          characterName: 'Rafi',
          text: 'হ্যালো।',
        },
      ],
    });

    assert.equal(job.status, 'failed');
    assert.equal(job.pauseReason, null);
    assert.equal(job.errorMessage, USER_SAFE_VOICE_ERROR);
    assert.equal(job.segments[0].error, USER_SAFE_VOICE_ERROR);
    assert.ok(!JSON.stringify(job.errorMessage).includes('MITHI'));

    const diags = getVoiceFallbackDiagnostics(5);
    assert.ok(diags.length >= 1);
    assert.equal(diags[0].speechifySucceeded, false);
    assert.match(diags[0].reason, /SECRET_MITHI_INTERNAL_FAILURE/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Auto-resume picks up paused bn-BD job via Speechify fallback, readiness gate passes with Mithi down, and diagnostics route is admin-only', async () => {
  clearVoiceFallbackDiagnostics();
  const tmpDir = makeTempDir('ff-autoresume-');
  const charStore = new CharacterReferenceStore({
    filePath: path.join(tmpDir, 'chars.json'),
    usePostgres: false,
  });
  const voiceStore = new VoiceAutomationStore({
    filePath: path.join(tmpDir, 'voice-store.json'),
    usePostgres: false,
  });
  const repo = new FileRepository();

  const speechifyOpts = {
    apiKey: 'test-speechify-key',
    fetchFn: createMockSpeechifyFetch(),
    cacheDir: path.join(tmpDir, 'sp-cache'),
    usageFilePath: path.join(tmpDir, 'sp-usage.json'),
    usePostgresOverride: false,
  };

  const manager = new VoiceAutomationManager({
    store: voiceStore,
    characterStore: charStore,
    localProbe: async () => ({
      available: false,
      healthy: false,
      device: 'cpu',
      gpuName: null,
      vramMb: null,
      supportedProviders: [],
      missingPrerequisites: ['mithi_offline'],
      error: 'Mithi offline',
    }),
    speechifyOptions: speechifyOpts,
  });

  // Seed a paused bn-BD voice job (one boy using Mithi male voice satvik, one girl using charvi)
  const now = new Date().toISOString();
  await voiceStore.saveJob({
    voiceJobId: 'vjob_paused_bn_1',
    idempotencyKey: 'voice:ep_paused_1:bn-BD:v1',
    episodeId: 'ep_paused_1',
    mode: '2d_cartoon',
    language: 'bn-BD',
    preferredProvider: 'auto',
    status: 'paused',
    stage: 'paused',
    progressPercent: 0,
    completedSegments: 0,
    totalSegments: 2,
    retryCount: 1,
    pauseReason: 'No eligible Mithi voice model healthy',
    errorMessage: 'No eligible Mithi voice model healthy',
    actualAudioDurationSeconds: 0,
    totalGenerationMs: 0,
    mixedEpisodeWavPath: null,
    segments: [
      {
        segmentId: 'l_boy__seg1',
        lineId: 'l_boy',
        sceneId: 's1',
        segmentIndex: 0,
        totalSegmentsForLine: 1,
        speakerId: 'boy_char',
        characterName: 'Rafi',
        voiceId: 'satvik',
        language: 'bn-BD',
        emotion: 'normal',
        text: 'কেমন আছো?',
        cacheKey: 'k_boy',
        status: 'paused',
        providerUsed: null,
        workerId: null,
        executionDevice: null,
        modelUsed: null,
        wavPath: null,
        durationSeconds: null,
        elapsedGenerationMs: null,
        pauseAfterMs: 300,
        startOffsetSeconds: 0,
        cached: false,
        retryCount: 0,
        error: null,
        updatedAt: now,
      },
      {
        segmentId: 'l_girl__seg1',
        lineId: 'l_girl',
        sceneId: 's1',
        segmentIndex: 0,
        totalSegmentsForLine: 1,
        speakerId: 'girl_char',
        characterName: 'Mitu',
        voiceId: 'charvi',
        language: 'bn-BD',
        emotion: 'normal',
        text: 'ভালো আছি।',
        cacheKey: 'k_girl',
        status: 'paused',
        providerUsed: null,
        workerId: null,
        executionDevice: null,
        modelUsed: null,
        wavPath: null,
        durationSeconds: null,
        elapsedGenerationMs: null,
        pauseAfterMs: 300,
        startOffsetSeconds: 1,
        cached: false,
        retryCount: 0,
        error: null,
        updatedAt: now,
      },
    ],
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  });

  // 1. Auto-resume completes the paused job via Speechify with male/female mapping
  const resumeSummary = await manager.resumePausedBnJobs({
    cacheDirResolver: (epId) => path.join(tmpDir, 'voice-cache', epId),
  });
  assert.equal(resumeSummary.resumed, 1);
  assert.equal(resumeSummary.completed, 1);
  assert.equal(resumeSummary.failed, 0);

  const resumedJob = await voiceStore.getJobById('vjob_paused_bn_1');
  assert.equal(resumedJob?.status, 'completed');
  assert.equal(resumedJob?.pauseReason, null);
  assert.equal(resumedJob?.errorMessage, null);
  assert.equal(resumedJob?.segments[0].voiceId, 'bn_bd_male_rafiq');
  assert.equal(resumedJob?.segments[1].voiceId, 'bn_bd_female_tania');

  // 2. Readiness gate passes with ONLY Speechify healthy (Mithi down)
  const readiness = await manager.checkReadiness();
  assert.equal(readiness.mithiHealthy, false);
  assert.equal(readiness.speechifyHealthy, true);
  assert.equal(readiness.ready, true);

  // 3. HTTP checks: readiness endpoint + admin-only diagnostics RBAC
  const admin = await createStoreUser(
    { email: `adm_${Date.now()}@test.local`, password: 'StrongTestPassword!123', role: 'admin' },
    repo,
  );
  const viewer = await createStoreUser(
    { email: `vwr_${Date.now()}@test.local`, password: 'StrongTestPassword!123', role: 'viewer' },
    repo,
  );
  const adminSess = await createSessionForUser(
    { id: admin.id, email: admin.email, role: admin.role, source: 'store' },
    repo,
  );
  const viewerSess = await createSessionForUser(
    { id: viewer.id, email: viewer.email, role: viewer.role, source: 'store' },
    repo,
  );

  const app = createApp({
    repoOverride: repo,
    characterStoreOverride: charStore,
    voiceManagerOverride: manager,
    speechifyOptionsOverride: speechifyOpts,
  });

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const rRes = await fetch(`${baseUrl}/api/cartoon2d/readiness`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${viewerSess.rawToken}` },
    });
    assert.equal(rRes.status, 200);
    const rJson = (await rRes.json()) as {
      voiceReadiness: { ready: boolean; mithiHealthy: boolean; speechifyHealthy: boolean };
    };
    assert.equal(rJson.voiceReadiness.ready, true);
    assert.equal(rJson.voiceReadiness.mithiHealthy, false);
    assert.equal(rJson.voiceReadiness.speechifyHealthy, true);

    // Non-admin viewer cannot access admin voice diagnostics
    const diagForbidden = await fetch(`${baseUrl}/api/admin/voice-diagnostics`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${viewerSess.rawToken}` },
    });
    assert.equal(diagForbidden.status, 403);

    // Viewer /api/voice/status omits fallbackDiagnostics
    const statusViewerRes = await fetch(`${baseUrl}/api/voice/status`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${viewerSess.rawToken}` },
    });
    const statusViewerJson = (await statusViewerRes.json()) as { fallbackDiagnostics?: unknown };
    assert.equal(statusViewerJson.fallbackDiagnostics, undefined);

    // Admin sees full fallback diagnostics
    const diagAdmin = await fetch(`${baseUrl}/api/admin/voice-diagnostics`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminSess.rawToken}` },
    });
    assert.equal(diagAdmin.status, 200);
    const diagJson = (await diagAdmin.json()) as { diagnostics: Array<{ fallbackProvider: string }> };
    assert.ok(diagJson.diagnostics.length >= 1);
    assert.equal(diagJson.diagnostics[0].fallbackProvider, 'speechify');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
