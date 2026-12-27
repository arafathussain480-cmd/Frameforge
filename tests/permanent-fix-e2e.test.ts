import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { prepareEpisodeAudioAssets } from '../server/engines/cartoon2d/audioEngine.ts';
import { computeManifestHash, computeSceneContentHash } from '../server/engines/cartoon2d/episodeProgress.ts';
import type { EpisodeManifest } from '../server/engines/cartoon2d/types.ts';
import { describeActiveFreeTierChains, runFreeTierChain } from '../server/engines/fallback/freeTierChain.ts';
import { ImageQuotaLedger, UnifiedQuotaGovernance } from '../server/engines/images/quotaLedger.ts';
import { applyFinalSubtitlesAndLogo } from '../server/engines/media/finalPostProcessor.ts';
import { buildSubtitleBundle, writeSubtitleSidecars } from '../server/engines/media/subtitleEngine.ts';
import { VoiceAutomationManager } from '../server/engines/voice/voiceManager.ts';
import { VoiceAutomationStore } from '../server/engines/voice/voiceStore.ts';
import { SmartCpuGpuManager } from '../server/engines/voice/gpuManager.ts';
import { runVoiceQualityTest } from '../scripts/voice/voice-quality-test.ts';

const execFileAsync = promisify(execFile);

function createValidWavBuffer(durationSeconds = 0.6, sampleRate = 24000): Buffer {
  const numSamples = Math.max(1, Math.floor(durationSeconds * sampleRate));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const s = Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 0.25;
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  return buf;
}

function make17SceneBanglaManifest(wavPaths: string[]): EpisodeManifest {
  return {
    schemaVersion: 1,
    id: 'ep_test_17_mithi',
    title: '১৭ দৃশ্যের কার্টুন',
    synopsis: 'মীথি ভয়েস পুনর্ব্যবহার পরীক্ষা।',
    genre: 'family',
    audience: 'general',
    language: 'bn-BD',
    fps: 24,
    width: 320,
    height: 180,
    targetDurationSeconds: 51,
    totalPlannedDurationSeconds: 51,
    storyArc: { hook: 'h', setup: 'a', conflict: 'b', climax: 'c', resolution: 'd' },
    engine: 'synfig',
    secondaryEngineEvaluated: {
      name: 'OpenToonz',
      adopted: false,
      rationale: 'Test fixture',
    },
    createdAt: new Date().toISOString(),
    characters: [
      {
        id: 'char_mina',
        name: 'মিনা',
        role: 'protagonist',
        description: 'Friendly character',
        personality: 'kind',
        voiceId: 'Kore',
        voiceStyle: 'warm',
        heightScale: 1.0,
        buildScale: 1.0,
        palette: {
          skinHex: '#f1c27d',
          hairHex: '#1e293b',
          shirtHex: '#e11d48',
          pantsHex: '#fbbf24',
          accentHex: '#38bdf8',
        },
        rigVersion: '1',
      },
    ],
    scenes: Array.from({ length: 17 }, (_, idx) => {
      const i = idx + 1;
      return {
        id: `scene_${String(i).padStart(2, '0')}`,
        index: i,
        title: `দৃশ্য ${i}`,
        durationSeconds: 3,
        backgroundPreset: 'sunny_park' as const,
        backgroundDescription: 'Morning village',
        timeOfDay: 'morning' as const,
        cameraMove: 'static' as const,
        transitionOut: 'fade' as const,
        transitionDurationSeconds: 0.2,
        characters: [
          {
            characterId: 'char_mina',
            positionX: 0,
            facing: 'right' as const,
            expression: 'neutral' as const,
            action: 'talk' as const,
          },
        ],
        musicCues: [],
        actionSummary: 'Mina speaks',
        dialogue: [
          {
            id: `line_${String(i).padStart(2, '0')}`,
            speakerId: 'char_mina',
            text: `আমি দৃশ্য ${i} এ কথা বলছি।`,
            emotion: 'neutral' as const,
            startOffsetSeconds: 0.2,
            estimatedDurationSeconds: 1.2,
            actualDurationSeconds: 0.6,
            audioFilePath: wavPaths[idx],
          },
        ],
      };
    }),
  };
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-perm-fix-'));
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origAllowFallback = process.env.ALLOW_GEMINI_TTS_FALLBACK;
  const origGeminiFallbackModel = process.env.GEMINI_FALLBACK_MODEL;
  const origCfFallbackModel = process.env.CLOUDFLARE_IMAGE_FALLBACK_MODEL;

  try {
    // ------------------------------------------------------------------
    // Test 1: 17-scene Bangla episode uses pre-supplied Mithi WAVs with ZERO Gemini calls
    // ------------------------------------------------------------------
    process.env.GEMINI_API_KEY = 'fake-test-key-must-not-be-called';
    process.env.ALLOW_GEMINI_TTS_FALLBACK = 'false';

    const wavDir = path.join(tmpRoot, 'mithi_wavs');
    fs.mkdirSync(wavDir, { recursive: true });
    const wavPaths = Array.from({ length: 17 }, (_, i) => {
      const p = path.join(wavDir, `seg_${i + 1}.wav`);
      fs.writeFileSync(p, createValidWavBuffer(0.6));
      return p;
    });
    const manifest = make17SceneBanglaManifest(wavPaths);

    const origFetch = globalThis.fetch;
    let upstreamFetchCalls = 0;
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      upstreamFetchCalls++;
      throw new Error(`Unexpected upstream fetch during pre-rendered Mithi test: ${String(args[0])}`);
    }) as typeof fetch;

    try {
      const audioPlan = await prepareEpisodeAudioAssets(manifest, {
        cacheDir: path.join(tmpRoot, 'audio-cache-1'),
        requireTts: true,
        // allowGeminiFallback omitted -> defaults to false
      });
      assert.equal(audioPlan.ttsStatus, 'ready');
      assert.equal(audioPlan.ttsModel, 'pre-rendered-mithi');
      assert.equal(audioPlan.synthesizedCount, 0);
      assert.equal(audioPlan.cacheHitCount, 17);
      assert.equal(audioPlan.failedLineCount, 0);
      assert.equal(upstreamFetchCalls, 0, 'Zero upstream/Gemini HTTP calls allowed');

      // Also verify missing WAV with allowGeminiFallback=false blocks cleanly without calling Gemini
      const missingManifest = structuredClone(manifest);
      missingManifest.scenes = [missingManifest.scenes[0]];
      delete missingManifest.scenes[0].dialogue[0].audioFilePath;
      const blockedPlan = await prepareEpisodeAudioAssets(missingManifest, {
        cacheDir: path.join(tmpRoot, 'audio-cache-blocked'),
        requireTts: true,
      });
      assert.equal(blockedPlan.ttsStatus, 'blocked_missing_credentials');
      assert.equal(blockedPlan.synthesizedCount, 0);
      assert.equal(upstreamFetchCalls, 0, 'Missing WAV must block instead of calling Gemini');
    } finally {
      globalThis.fetch = origFetch;
    }
    console.log('PASS [1/7]: 17-scene pre-rendered Mithi WAVs reused with ZERO Gemini calls (missing line blocked cleanly).');

    // ------------------------------------------------------------------
    // Test 2: Partial failure retry + cross-episode shared cache + stable scene hash
    // ------------------------------------------------------------------
    const voiceStore = new VoiceAutomationStore({
      filePath: path.join(tmpRoot, 'voice-store.json'),
      usePostgres: false,
    });
    const sharedVoiceCache = path.join(tmpRoot, 'voice_cache', 'shared');
    let synthCalls = 0;
    let shouldFailLine3 = true;

    const voiceManager = new VoiceAutomationManager({
      store: voiceStore,
      retryBaseMs: 5,
      testSynthesizer: async (input) => {
        synthCalls++;
        if (shouldFailLine3 && input.text.includes('তৃতীয়')) {
          throw new Error('Transient Mithi worker hiccup on line 3');
        }
        const wav = createValidWavBuffer(0.5);
        return {
          lineId: input.id,
          wavBuffer: wav,
          durationSeconds: 0.5,
          rmsEnvelope: [0.2, 0.3],
          modelUsed: 'pre-rendered-mithi',
        };
      },
    });

    const lines = [
      { lineId: 'l1', sceneId: 's1', speakerId: 'mina', characterName: 'মিনা', text: 'প্রথম সংলাপ।' },
      { lineId: 'l2', sceneId: 's2', speakerId: 'mina', characterName: 'মিনা', text: 'দ্বিতীয় সংলাপ।' },
      { lineId: 'l3', sceneId: 's3', speakerId: 'mina', characterName: 'মিনা', text: 'তৃতীয় সংলাপ।' },
    ];

    const firstAttempt = await voiceManager.synthesizeEpisodeScript({
      episodeId: 'ep_one',
      idempotencyKey: 'voice:ep_one:bn-BD:test',
      mode: '2d_cartoon',
      language: 'bn-BD',
      lines,
      cacheDir: sharedVoiceCache,
      assembleEpisodeAudio: false,
    });
    assert.notEqual(firstAttempt.status, 'completed');
    assert.equal(firstAttempt.segments.filter((s) => s.status === 'completed').length, 2);

    const callsAfterFirst = synthCalls;
    shouldFailLine3 = false;

    const retryAttempt = await voiceManager.synthesizeEpisodeScript({
      episodeId: 'ep_one',
      idempotencyKey: 'voice:ep_one:bn-BD:test',
      mode: '2d_cartoon',
      language: 'bn-BD',
      lines,
      cacheDir: sharedVoiceCache,
      assembleEpisodeAudio: false,
    });
    assert.equal(retryAttempt.status, 'completed');
    assert.equal(synthCalls - callsAfterFirst, 1, 'Retry must synthesize ONLY the missing line');

    // Cross-episode reuse: different episodeId/idempotencyKey using same shared cache dir hits cache (0 new synth calls)
    const callsBeforeEp2 = synthCalls;
    const ep2Attempt = await voiceManager.synthesizeEpisodeScript({
      episodeId: 'ep_two',
      idempotencyKey: 'voice:ep_two:bn-BD:test',
      mode: '2d_cartoon',
      language: 'bn-BD',
      lines: [lines[0], lines[1]],
      cacheDir: sharedVoiceCache,
      assembleEpisodeAudio: false,
    });
    assert.equal(ep2Attempt.status, 'completed');
    assert.equal(synthCalls - callsBeforeEp2, 0, 'Second episode must reuse shared voice cache');

    // Scene hash stability: rotating signed audioUrl tokens must NOT invalidate cached scenes
    const manifestA = structuredClone(manifest);
    const manifestB = structuredClone(manifest);
    manifestA.scenes[0].dialogue[0].audioUrl = 'https://app.example/api/pipeline/runs/r1/voice/seg1?token=TOKEN_A';
    manifestB.scenes[0].dialogue[0].audioUrl = 'https://app.example/api/pipeline/runs/r1/voice/seg1?token=TOKEN_B';
    manifestA.scenes[0].dialogue[0].voiceSegmentId = 'seg_a';
    manifestB.scenes[0].dialogue[0].voiceSegmentId = 'seg_b';
    assert.equal(computeSceneContentHash(manifestA, manifestA.scenes[0]), computeSceneContentHash(manifestB, manifestB.scenes[0]));
    assert.equal(computeManifestHash(manifestA), computeManifestHash(manifestB));
    console.log('PASS [2/7]: Partial Mithi retry synthesized only missing line, shared cache reused across episodes, and scene hashes stayed stable across rotating signed URLs.');

    // ------------------------------------------------------------------
    // Test 3: Free-tier fallback chain switches cleanly on 429 and logs reason
    // ------------------------------------------------------------------
    const switchLogs: string[] = [];
    const chainOk = await runFreeTierChain<string>({
      job: 'story_script',
      enforceQuota: false,
      logger: (m) => switchLogs.push(m),
      candidates: [
        {
          id: 'primary',
          label: 'Primary Free',
          provider: 'google-gemini-api',
          model: 'gemini-helium',
          requiresPaidCredits: false,
          available: true,
          execute: async () => {
            throw new Error('HTTP 429 RESOURCE_EXHAUSTED: daily quota exceeded');
          },
        },
        {
          id: 'secondary',
          label: 'Secondary Free',
          provider: 'google-gemini-api',
          model: 'gemini-free-backup',
          requiresPaidCredits: false,
          available: true,
          execute: async () => 'ok-from-secondary',
        },
      ],
    });
    assert.equal(chainOk.ok, true);
    assert.equal(chainOk.fallbackUsed, true);
    assert.equal(chainOk.selectedModel, 'gemini-free-backup');
    assert.ok(switchLogs.some((l) => l.includes('gemini-helium') && l.includes('gemini-free-backup')));
    console.log('PASS [3/7]: Free-tier fallback chain switched on 429 with clear transition log.');

    // ------------------------------------------------------------------
    // Test 4: Paid model NEVER executed when all free models are exhausted
    // ------------------------------------------------------------------
    let paidExecuted = false;
    const chainPaused = await runFreeTierChain<string>({
      job: 'realistic_video',
      enforceQuota: false,
      logger: () => {},
      candidates: [
        {
          id: 'free_1',
          label: 'Free Option',
          provider: 'cloudflare-workers-ai',
          model: 'flux-2-klein-4b',
          requiresPaidCredits: false,
          available: true,
          execute: async () => {
            throw new Error('HTTP 429 quota exhausted');
          },
        },
        {
          id: 'paid_runway',
          label: 'Paid Runway',
          provider: 'runway',
          model: 'gen-3-paid',
          requiresPaidCredits: true,
          available: true,
          execute: async () => {
            paidExecuted = true;
            return 'should-never-run';
          },
        },
      ],
    });
    assert.equal(paidExecuted, false, 'Paid model must NEVER execute automatically');
    assert.equal(chainPaused.ok, false);
    assert.equal(chainPaused.pausedCleanly, true);
    console.log('PASS [4/7]: Paid model blocked strictly; exhausted chain paused cleanly.');

    // ------------------------------------------------------------------
    // Test 5: Subtitles (Bangla full_line/large) + PNG logo burned exactly once
    // ------------------------------------------------------------------
    const ppDir = path.join(tmpRoot, 'postproc');
    fs.mkdirSync(ppDir, { recursive: true });
    const mp4Path = path.join(ppDir, 'episode.mp4');
    const logoPngPath = path.join(ppDir, 'logo.png');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=320x180:d=1.2:r=24',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=1.2',
      '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      mp4Path,
    ]);
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=48x48:d=1',
      '-frames:v', '1',
      logoPngPath,
    ]);

    const subSettings = { enabled: true, style: 'full_line' as const, textSize: 'large' as const };
    const logoSettings = {
      enabled: true,
      position: 'bottom_left' as const,
      size: 'medium' as const,
      opacity: 0.85,
      logo: null,
    };
    const bundle = buildSubtitleBundle({
      rawCues: [{ startSeconds: 0.1, endSeconds: 1.0, text: 'মিনা স্কুলে যাচ্ছে।', timingSource: 'tts_timestamps' }],
      language: 'bn-BD',
      width: 320,
      height: 180,
      settings: subSettings,
    });
    const srtPath = path.join(ppDir, 'episode.srt');
    const assPath = path.join(ppDir, 'episode.ass');
    writeSubtitleSidecars({ srtPath, assPath, bundle });

    const pp1 = await applyFinalSubtitlesAndLogo({
      inputMp4Path: mp4Path,
      outputMp4Path: mp4Path,
      width: 320,
      height: 180,
      assPath,
      subtitleSettings: subSettings,
      logoPath: logoPngPath,
      logoSettings,
    });
    assert.equal(pp1.ok, true);
    assert.equal(pp1.subtitlesBurned, true);
    assert.equal(pp1.logoApplied, true);
    assert.equal(pp1.skippedDuplicate, false);

    const pp2 = await applyFinalSubtitlesAndLogo({
      inputMp4Path: mp4Path,
      outputMp4Path: mp4Path,
      width: 320,
      height: 180,
      assPath,
      subtitleSettings: subSettings,
      logoPath: logoPngPath,
      logoSettings,
    });
    assert.equal(pp2.skippedDuplicate, true, 'Second post-process pass must skip duplicate burn');
    console.log('PASS [5/7]: Bangla full_line/large subtitles + bottom_left logo applied once and skipped on retry.');

    // ------------------------------------------------------------------
    // Test 6: Real YAML validation of .github/workflows/render-2d-episode.yml
    // ------------------------------------------------------------------
    const wfText = fs.readFileSync(path.resolve('.github/workflows/render-2d-episode.yml'), 'utf-8');
    const wf = parseYaml(wfText) as {
      on?: { workflow_dispatch?: { inputs?: Record<string, { default?: string }> } };
      jobs?: Record<string, { steps?: Array<{ name?: string; with?: Record<string, string>; env?: Record<string, string> }> }>;
    };
    const inputs = wf.on?.workflow_dispatch?.inputs ?? {};
    assert.equal(inputs.allow_gemini_tts_fallback?.default, 'false', 'Gemini TTS fallback must default to false');
    const firstJob = Object.values(wf.jobs ?? {})[0];
    const steps = firstJob?.steps ?? [];
    const renderStep = steps.find((s) => (s.env ?? {}).ALLOW_GEMINI_TTS_FALLBACK !== undefined);
    assert.ok(renderStep, 'Render step must pass ALLOW_GEMINI_TTS_FALLBACK');
    assert.ok(
      String(renderStep.env?.GEMINI_API_KEY ?? '').includes("allow_gemini_tts_fallback == 'true'"),
      'GEMINI_API_KEY must be conditionally gated behind allow_gemini_tts_fallback',
    );
    const audioCacheStep = steps.find((s) => String(s.with?.key ?? '').startsWith('frameforge-audio-'));
    assert.ok(audioCacheStep, 'Audio cache step must exist');
    assert.ok(
      String(audioCacheStep.with?.key ?? '').includes('steps.manifest.outputs.episode_id') &&
        String(audioCacheStep.with?.key ?? '').includes('steps.manifest.outputs.manifest_hash'),
      'Audio cache key must be scoped to episode_id + manifest_hash',
    );
    assert.ok(!String(audioCacheStep.with?.key ?? '').includes("hashFiles('manifests/**')"));
    console.log('PASS [6/7]: Workflow YAML parsed cleanly; Gemini TTS gated & audio cache scoped per episode.');

    // ------------------------------------------------------------------
    // Test 7: Quota governance 70% warning, 90% critical, 100% hard stop + reset time
    // ------------------------------------------------------------------
    const ledgerPath = path.join(tmpRoot, 'img-ledger.json');
    const gov = new UnifiedQuotaGovernance({
      imageLedger: new ImageQuotaLedger({ filePath: ledgerPath, usePostgres: false }),
      filePath: path.join(tmpRoot, 'gov.json'),
      usePostgres: false,
    });
    await gov.updateCategoryConfig(
      'gemini_planning',
      { dailyLimit: 10, monthlyLimit: 100, verified: true, paused: false },
      'test_admin',
    );
    for (let i = 0; i < 7; i++) {
      const r = await gov.checkAndRecordUsage({
        category: 'gemini_planning',
        provider: 'google-gemini-api',
        units: 1,
        usageSource: 'estimated_unreported',
      });
      assert.equal(r.allowed, true);
    }
    let summary = await gov.getSummary(5);
    let planCat = summary.categories.find((c) => c.config.category === 'gemini_planning')!;
    assert.equal(planCat.status, 'warning', '7/10 must trigger 70% warning');

    for (let i = 0; i < 2; i++) {
      await gov.checkAndRecordUsage({
        category: 'gemini_planning',
        provider: 'google-gemini-api',
        units: 1,
        usageSource: 'estimated_unreported',
      });
    }
    summary = await gov.getSummary(5);
    planCat = summary.categories.find((c) => c.config.category === 'gemini_planning')!;
    assert.equal(planCat.status, 'critical', '9/10 must trigger 90% critical warning');

    await gov.checkAndRecordUsage({
      category: 'gemini_planning',
      provider: 'google-gemini-api',
      units: 1,
      usageSource: 'estimated_unreported',
    });
    const blocked = await gov.checkAndRecordUsage({
      category: 'gemini_planning',
      provider: 'google-gemini-api',
      units: 1,
      usageSource: 'estimated_unreported',
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, 'daily_limit_reached');
    assert.ok(blocked.resetsAt && blocked.message.includes(blocked.resetsAt));

    delete process.env.GEMINI_FALLBACK_MODEL;
    delete process.env.CLOUDFLARE_IMAGE_FALLBACK_MODEL;
    const chains = describeActiveFreeTierChains();
    const storyChain = chains.find((c) => c.job === 'story_script');
    assert.equal(storyChain?.hasMultipleFreeModels, true);
    assert.ok(storyChain?.steps.some((s) => s.model === 'gemini-3.5-flash-lite'));
    const imgChain = chains.find((c) => c.job === 'images');
    assert.ok(imgChain?.steps.some((s) => s.model === '@cf/black-forest-labs/flux-1-schnell'));
    assert.ok(chains.every((c) => c.paidModelsBlocked === true));
    console.log('PASS [7/8]: Quota 70%/90%/100% hard stop with reset time verified; verified default fallback models active.');

    // ------------------------------------------------------------------
    // Test 8: 6-line bilingual voice quality test (3 bn + 3 en x 2 models = 12 WAVs + HTML page)
    // ------------------------------------------------------------------
    const origCpuUrl = process.env.VOICE_CPU_WORKER_URL;
    const origCpuToken = process.env.VOICE_CPU_WORKER_TOKEN;
    try {
      delete process.env.VOICE_CPU_WORKER_URL;
      delete process.env.VOICE_CPU_WORKER_TOKEN;
      const offlineOut = path.join(tmpRoot, 'vq_offline');
      const offlineReport = await runVoiceQualityTest({ outDir: offlineOut });
      assert.equal(offlineReport.workerReachable, false);
      assert.equal(offlineReport.totalExpected, 12);
      assert.equal(offlineReport.succeededCount, 0);
      assert.ok(fs.existsSync(path.join(offlineOut, 'index.html')));

      process.env.VOICE_CPU_WORKER_URL = 'https://mock-mithi.example.com';
      process.env.VOICE_CPU_WORKER_TOKEN = 'test-bearer-token';
      const sampleWavB64 = createValidWavBuffer(0.6).toString('base64');
      const mockFetch = (async (input: string | URL | Request) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (urlStr.endsWith('/health')) {
          return new Response(
            JSON.stringify({
              ok: true,
              modelLoaded: true,
              supportedProviders: ['mithi-v2-flash', 'mithi-tiny'],
              deviceUsed: 'cpu',
              models: {
                'mithi-v2-flash': { ok: true, modelLoaded: true, modelRepo: 'Oomni/mithi-v2-flash', supportedLanguages: ['bn', 'en'], missingModelFiles: [] },
                'mithi-tiny': { ok: true, modelLoaded: true, modelRepo: 'Oomni/mithi-tiny', supportedLanguages: ['bn', 'en'], missingModelFiles: [] },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            audioBase64: sampleWavB64,
            elapsedMs: 120,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;
      const onlineOut = path.join(tmpRoot, 'vq_online');
      const onlineReport = await runVoiceQualityTest({
        outDir: onlineOut,
        gpuManager: new SmartCpuGpuManager({ fetchImpl: mockFetch }),
        fetchImpl: mockFetch,
      });
      assert.equal(onlineReport.workerReachable, true);
      assert.equal(onlineReport.succeededCount, 12);
      assert.ok(fs.existsSync(path.join(onlineOut, '01_bn_normal_mithi-v2-flash.wav')));
      assert.ok(fs.existsSync(path.join(onlineOut, '06_en_sad_mithi-tiny.wav')));
      assert.ok(fs.existsSync(path.join(onlineOut, 'index.html')));
      console.log('PASS [8/8]: Voice quality test generated 12 playable WAVs + HTML page with mock worker & reported honestly when offline.');
    } finally {
      if (origCpuUrl === undefined) delete process.env.VOICE_CPU_WORKER_URL;
      else process.env.VOICE_CPU_WORKER_URL = origCpuUrl;
      if (origCpuToken === undefined) delete process.env.VOICE_CPU_WORKER_TOKEN;
      else process.env.VOICE_CPU_WORKER_TOKEN = origCpuToken;
    }

    console.log('\nALL 8 PERMANENT-FIX E2E TESTS PASSED.');
  } finally {
    if (origGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGeminiKey;
    if (origAllowFallback === undefined) delete process.env.ALLOW_GEMINI_TTS_FALLBACK;
    else process.env.ALLOW_GEMINI_TTS_FALLBACK = origAllowFallback;
    if (origGeminiFallbackModel === undefined) delete process.env.GEMINI_FALLBACK_MODEL;
    else process.env.GEMINI_FALLBACK_MODEL = origGeminiFallbackModel;
    if (origCfFallbackModel === undefined) delete process.env.CLOUDFLARE_IMAGE_FALLBACK_MODEL;
    else process.env.CLOUDFLARE_IMAGE_FALLBACK_MODEL = origCfFallbackModel;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FAIL:', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
