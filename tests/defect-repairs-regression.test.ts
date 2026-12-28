import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Pool, PoolClient } from 'pg';
import {
  ALLOWED_FREE_OPENROUTER_MODEL_IDS,
  DEFAULT_OPENROUTER_FALLBACK_MODELS,
  REMOVED_INVALID_OPENROUTER_MODELS,
  VERIFIED_FREE_OPENROUTER_MODELS,
  callOpenRouterChatJson,
  isAllowlistedFreeOpenRouterModel,
  parseAndValidateJsonObject,
  redactOpenRouterSecrets,
  resolveOpenRouterModelChain,
  stripMarkdownCodeFences,
  stripReasoningTags,
} from '../server/engines/fallback/openRouterClient.ts';
import { describeActiveFreeTierChains } from '../server/engines/fallback/freeTierChain.ts';
import { planCartoonEpisodeWithAi } from '../server/engines/cartoon2d/storyPlanner.ts';
import { planThumbnailConcept } from '../server/engines/thumbnail/director.ts';
import { planCinematicProject } from '../server/engines/cinematic/orchestrator.ts';
import { FREE_TIER_LIMITS } from '../server/config/freeTierLimits.ts';
import { ImageQuotaLedger, UnifiedQuotaGovernance } from '../server/engines/images/quotaLedger.ts';
import { ChannelMediaSettingsStore } from '../server/settings/mediaSettings.ts';
import { buildManifestWithSignedAssets } from '../server/orchestration/remoteRender.ts';
import { applyFinalSubtitlesAndLogo } from '../server/engines/media/finalPostProcessor.ts';
import type { EpisodeManifest } from '../server/engines/cartoon2d/types.ts';
import {
  buildRmsEnvelopesForDialogueLines,
  extractWavRmsEnvelope,
  extractWavRmsEnvelopeFromFile,
  generateLipSyncCues,
} from '../server/engines/cartoon2d/lipSync.ts';
import { OrchestrationQueue } from '../server/orchestration/queue.ts';
import {
  acquireRecoveryLock,
  checkDurablePersistenceStatus,
  reconcileOrphanedJobs,
} from '../server/orchestration/recovery.ts';
import type { ProductionRun, PipelineStageState } from '../server/orchestration/types.ts';
import type { ProductionRunStore } from '../server/orchestration/productionStore.ts';
import type { StateRepository } from '../server/db/repository.ts';
import type { RenderJob } from '../server/types.ts';

const execFileAsync = promisify(execFile);

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

function makePcmWav(
  durationSeconds: number,
  sampleFn: (sampleIndex: number, sampleRate: number) => number,
  sampleRate = 24000,
): Buffer {
  const totalSamples = Math.max(1, Math.round(durationSeconds * sampleRate));
  const dataBytes = totalSamples * 2;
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
  for (let i = 0; i < totalSamples; i += 1) {
    const val = Math.max(-1, Math.min(1, sampleFn(i, sampleRate)));
    buf.writeInt16LE(Math.round(val * 32767), 44 + i * 2);
  }
  return buf;
}

function makeMinimalManifest(circularCrop?: boolean): EpisodeManifest {
  return {
    schemaVersion: 1,
    id: 'ep_circular_logo_test',
    title: 'Logo Test',
    synopsis: 'Testing circular crop propagation.',
    genre: 'family-adventure',
    audience: 'general',
    language: 'bn-BD',
    fps: 24,
    width: 640,
    height: 360,
    targetDurationSeconds: 10,
    totalPlannedDurationSeconds: 10,
    characters: [
      {
        id: 'mira',
        name: 'Mira',
        role: 'lead',
        description: 'Inventor',
        personality: 'Bright',
        voiceId: 'Kore',
        voiceStyle: 'Bright',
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
        id: 'scene_1',
        index: 0,
        title: 'Intro',
        durationSeconds: 3,
        backgroundPreset: 'sunny_park',
        backgroundDescription: 'Bright park',
        timeOfDay: 'morning',
        cameraMove: 'static',
        transitionOut: 'cut',
        transitionDurationSeconds: 0.5,
        actionSummary: 'Mira waves',
        characters: [
          { characterId: 'mira', positionX: 0, facing: 'right', expression: 'happy', action: 'wave' },
        ],
        dialogue: [],
        lipSyncCues: [],
        musicCues: [],
      },
    ],
    storyArc: { hook: 'h', setup: 's', conflict: 'c', climax: 'cl', resolution: 'r' },
    engine: 'synfig',
    secondaryEngineEvaluated: { name: 'OpenToonz', adopted: false, rationale: 'n/a' },
    createdAt: new Date().toISOString(),
    ...(circularCrop === undefined
      ? {}
      : {
          mediaSettings: {
            subtitles: { enabled: false, style: 'full_line', textSize: 'medium' },
            logo: {
              enabled: true,
              position: 'top_right',
              size: 'large',
              opacity: 1.0,
              circularCrop,
              filename: 'logo.png',
              mimeType: 'image/png',
              logoUrl: null,
            },
          },
        }),
  };
}

function makeBaseStage(id: PipelineStageState['id'], status: PipelineStageState['status']): PipelineStageState {
  return {
    id,
    order: 1,
    name: id,
    category: 'assets',
    dependsOn: [],
    status,
    startedAt: status === 'completed' || status === 'running' ? new Date().toISOString() : null,
    completedAt: status === 'completed' ? new Date().toISOString() : null,
    durationMs: status === 'completed' ? 100 : null,
    progressPercent: status === 'completed' ? 100 : null,
    progressDetail: null,
    activityMessage: status,
    errorDetails: null,
    retryCount: 0,
    maxRetries: 1,
    outputPreview: null,
  };
}

function makeTestRun(overrides: Partial<ProductionRun> & { id: string }): ProductionRun {
  const now = new Date().toISOString();
  return {
    id: overrides.id,
    idempotencyKey: `idem_${overrides.id}`,
    ownerUserId: 'admin',
    title: 'Recovery Test Run',
    prompt: 'Test prompt',
    mode: '2d_cartoon',
    cinematicProviderId: null,
    durationSeconds: 30,
    aspectRatio: '16:9',
    resolution: '1280x720',
    fps: 24,
    status: overrides.status ?? 'running',
    currentStageId: overrides.currentStageId ?? 'lip_sync_processing',
    linkedJobId: overrides.linkedJobId ?? null,
    publishJobId: overrides.publishJobId ?? null,
    destinations: [],
    publishConfig: {
      title: 'Test',
      description: 'Test',
      caption: '',
      hashtags: [],
      thumbnailUrl: null,
      privacyStatus: 'private',
      scheduledPublishTime: null,
      facebookPageId: null,
      youtubeTags: [],
      youtubeCategoryId: '1',
      youtubePlaylistId: null,
      ownerAuthorized: false,
      autoPublishSelected: false,
    },
    storyboard: null,
    stages: overrides.stages ?? [
      makeBaseStage('story_generation', 'completed'),
      makeBaseStage('voice_generation', 'completed'),
      makeBaseStage('lip_sync_processing', 'running'),
      makeBaseStage('animation_rendering', 'waiting'),
    ],
    assets: overrides.assets ?? ({} as ProductionRun['assets']),
    logs: [],
    finalReport: null,
    blockerReason: null,
    errorMessage: null,
    estimatedCostUsd: 0,
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    completedAt: null,
  };
}

function makeMockStore(initialRuns: ProductionRun[]): { store: ProductionRunStore; runs: Map<string, ProductionRun> } {
  const runs = new Map(initialRuns.map((r) => [r.id, structuredClone(r)]));
  const store = {
    list: async () => [...runs.values()].map((r) => structuredClone(r)),
    getById: async (id: string) => {
      const found = runs.get(id);
      return found ? structuredClone(found) : null;
    },
    save: async (run: ProductionRun) => {
      runs.set(run.id, structuredClone(run));
      return structuredClone(run);
    },
  } as unknown as ProductionRunStore;
  return { store, runs };
}

function makeMockRepo(initialJobs: RenderJob[] = []): { repo: StateRepository; jobs: Map<string, RenderJob> } {
  const jobs = new Map(initialJobs.map((j) => [j.id, structuredClone(j)]));
  const repo = {
    listJobs: async () => [...jobs.values()].map((j) => structuredClone(j)),
    updateJob: async (
      jobId: string,
      mutator: (target: RenderJob) => { appendedLogs?: RenderJob['logs'] } | void,
    ) => {
      const existing = jobs.get(jobId);
      if (!existing) return null;
      const res = mutator(existing);
      if (res?.appendedLogs?.length) {
        existing.logs.push(...res.appendedLogs);
      }
      jobs.set(jobId, structuredClone(existing));
      return structuredClone(existing);
    },
  } as unknown as StateRepository;
  return { repo, jobs };
}

async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-defect-regressions-'));
  const savedGeminiKey = process.env.GEMINI_API_KEY;
  const savedOrKey = process.env.OPENROUTER_API_KEY;
  const savedOrModels = process.env.OPENROUTER_FALLBACK_MODELS;
  const savedNodeEnv = process.env.NODE_ENV;
  const savedBackend = process.env.PERSISTENCE_BACKEND;

  try {
    console.log('--- 1. GEMINI + OPENROUTER FREE-ONLY FALLBACK ---');

    await test('Removed invalid OpenRouter model IDs are strictly rejected; allowlist contains only verified $0/$0/$0 models', () => {
      for (const removed of REMOVED_INVALID_OPENROUTER_MODELS) {
        assert.equal(isAllowlistedFreeOpenRouterModel(removed), false, `${removed} must NOT be allowed`);
        assert.equal(ALLOWED_FREE_OPENROUTER_MODEL_IDS.has(removed), false);
      }
      assert.ok(VERIFIED_FREE_OPENROUTER_MODELS.length >= 4);
      for (const m of VERIFIED_FREE_OPENROUTER_MODELS) {
        assert.equal(m.promptPricing, '0');
        assert.equal(m.completionPricing, '0');
        assert.equal(m.requestPricing, '0');
        assert.equal(m.supportsResponseFormat, true);
      }
      // Paid & non-zero per-request models must be rejected
      assert.equal(isAllowlistedFreeOpenRouterModel('openai/gpt-4o'), false);
      assert.equal(isAllowlistedFreeOpenRouterModel('google/lyria-4'), false);
      assert.equal(isAllowlistedFreeOpenRouterModel('anthropic/claude-sonnet-4'), false);

      // Env override filtering drops invalid/paid IDs
      assert.deepEqual(
        resolveOpenRouterModelChain('openai/gpt-4o,nvidia/nemotron-3-8b-instruct:free,openrouter/free'),
        ['openrouter/free'],
      );
      assert.deepEqual(
        resolveOpenRouterModelChain('openai/gpt-4o,deepseek/deepseek-r1:free'),
        [...DEFAULT_OPENROUTER_FALLBACK_MODELS],
      );
    });

    await test('Reasoning tags, markdown fences, and JSON schema validation work cleanly', () => {
      const messy = '<think>Let me plan this carefully... {ignored}</think>\n```json\n{"title":"Hello","count":2}\n```';
      assert.equal(stripReasoningTags('<think>abc</think>  {"ok":true}'), '{"ok":true}');
      assert.equal(stripMarkdownCodeFences(messy), '{"title":"Hello","count":2}');
      const parsed = parseAndValidateJsonObject(messy, 'TestModel', (obj) => {
        if (typeof obj.title !== 'string') throw new Error('missing title');
        return { title: obj.title, count: Number(obj.count) };
      });
      assert.deepEqual(parsed, { title: 'Hello', count: 2 });
      assert.throws(
        () => parseAndValidateJsonObject('<think>only thoughts</think>', 'TestModel'),
        /empty response/i,
      );
      assert.throws(
        () => parseAndValidateJsonObject('{bad json', 'TestModel'),
        /malformed JSON/i,
      );
      assert.throws(
        () =>
          parseAndValidateJsonObject('{"nope":1}', 'TestModel', (o) => {
            if (!o.title) throw new Error('missing title');
            return o;
          }),
        /schema validation/i,
      );
    });

    await test('callOpenRouterChatJson blocks paid models, enforces zero-cost routing, retries transient 503, handles timeout, and redacts secrets', async () => {
      const secretKey = 'sk-or-v1-supersecretkey1234567890';
      await assert.rejects(
        () =>
          callOpenRouterChatJson({
            model: 'openai/gpt-4o',
            apiKey: secretKey,
            systemInstruction: 'sys',
            userPrompt: 'usr',
            fetchImpl: async () => {
              throw new Error('fetch must not be called for paid models');
            },
          }),
        /non-allowlisted or paid OpenRouter model/i,
      );

      let calls = 0;
      const bodies: Array<Record<string, unknown>> = [];
      const res = await callOpenRouterChatJson({
        model: 'z-ai/glm-5.3:free',
        apiKey: secretKey,
        systemInstruction: 'Return JSON.',
        userPrompt: 'Make a greeting.',
        maxRetries: 1,
        retryDelayMs: 5,
        fetchImpl: async (_url, init) => {
          calls += 1;
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          if (calls === 1) {
            return new Response(JSON.stringify({ error: { message: 'Temporary overload' } }), { status: 503 });
          }
          return new Response(
            JSON.stringify({
              model: 'z-ai/glm-5.3:free',
              choices: [
                {
                  message: {
                    content: '<think>planning</think>\n```json\n{"greeting":"hi"}\n```',
                  },
                },
              ],
              usage: { total_tokens: 42 },
            }),
            { status: 200 },
          );
        },
      });
      assert.equal(calls, 2);
      assert.deepEqual(res.value, { greeting: 'hi' });
      assert.equal(res.totalTokens, 42);
      const sentProvider = bodies[0].provider as { allow_fallbacks: boolean; max_price: { prompt: number; completion: number } };
      assert.equal(sentProvider.allow_fallbacks, false);
      assert.equal(sentProvider.max_price.prompt, 0);
      assert.equal(sentProvider.max_price.completion, 0);

      // Secret redaction
      await assert.rejects(
        () =>
          callOpenRouterChatJson({
            model: 'z-ai/glm-5.3:free',
            apiKey: secretKey,
            systemInstruction: 's',
            userPrompt: 'u',
            maxRetries: 0,
            fetchImpl: async () => {
              throw new Error(`upstream failed with key ${secretKey}`);
            },
          }),
        (err: Error) => !err.message.includes(secretKey) && err.message.includes('[REDACTED]'),
      );
      assert.equal(redactOpenRouterSecrets(`Authorization: Bearer ${secretKey}`, secretKey).includes(secretKey), false);

      // AbortSignal timeout enforcement
      await assert.rejects(
        () =>
          callOpenRouterChatJson({
            model: 'z-ai/glm-5.3:free',
            apiKey: secretKey,
            systemInstruction: 's',
            userPrompt: 'u',
            timeoutMs: 120,
            maxRetries: 0,
            fetchImpl: async (_url, init) =>
              new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                  const e = new Error('aborted');
                  e.name = 'TimeoutError';
                  reject(e);
                });
              }),
          }),
        (err: Error) => err.name === 'TimeoutError' || /abort|timed out/i.test(err.message),
      );
    });

    await test('planCartoonEpisodeWithAi, planThumbnailConcept, and planCinematicProject run OpenRouter independently with NO GEMINI_API_KEY', async () => {
      delete process.env.GEMINI_API_KEY;
      process.env.OPENROUTER_API_KEY = 'sk-or-test-mock-key-abcdef123456';

      const chains = describeActiveFreeTierChains();
      const storyChain = chains.find((c) => c.job === 'story_script');
      assert.ok(storyChain?.steps.some((s) => s.provider === 'openrouter-free'));
      assert.equal(FREE_TIER_LIMITS.openrouter_planning.hasFreeTier, true);

      // 1) Cartoon episode planner
      const epMockFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            model: 'z-ai/glm-5.3:free',
            choices: [
              {
                message: {
                  content:
                    '<think>Designing episode</think>```json\n' +
                    JSON.stringify({
                      title: 'Solar Boat',
                      synopsis: 'Mira builds a boat.',
                      storyArc: { hook: 'h', setup: 's', conflict: 'c', climax: 'cl', resolution: 'r' },
                      characters: [
                        {
                          id: 'mira',
                          name: 'Mira',
                          role: 'lead',
                          description: 'Young inventor',
                          personality: 'Curious',
                          voiceId: 'Kore',
                          voiceStyle: 'Bright',
                          palette: { skinHex: '#F1C7A3', hairHex: '#1F2937', shirtHex: '#3B82F6', pantsHex: '#1E293B', accentHex: '#F59E0B' },
                        },
                      ],
                      scenes: [
                        {
                          title: 'Workshop',
                          durationSeconds: 15,
                          backgroundPreset: 'cozy_room',
                          backgroundDescription: 'Workbench',
                          timeOfDay: 'day',
                          cameraMove: 'static',
                          transitionOut: 'fade',
                          actionSummary: 'Mira sketches.',
                          characters: [{ characterId: 'mira', positionX: 0, facing: 'right', expression: 'happy', action: 'talk' }],
                          dialogue: [{ speakerId: 'mira', text: 'Let us build it!', emotion: 'happy' }],
                          musicMood: 'upbeat',
                          sfxTag: 'ding',
                        },
                      ],
                    }) +
                    '\n```',
                },
              },
            ],
            usage: { total_tokens: 180 },
          }),
          { status: 200 },
        );
      const ep = await planCartoonEpisodeWithAi(
        { prompt: 'Mira builds a solar boat', targetDurationSeconds: 15, sceneCount: 1, language: 'en-US' },
        { enforceQuota: false, openRouterFetch: epMockFetch },
      );
      assert.equal(ep.title, 'Solar Boat');
      assert.equal(ep.characters.length, 1);
      assert.equal(ep.scenes.length, 1);

      // 2) Thumbnail concept planner
      const thumbMockFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            model: 'google/gemma-4-31b-it:free',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: 'Solar Boat Thumb',
                    headline: 'IT FLOATS!',
                    subjectAndComposition: 'Mira on right',
                    facialExpressionAndEmotion: 'Joy',
                    lightingAndEnvironment: 'Sunny dock',
                    imagePrompt: 'Vibrant cartoon dock scene',
                    seoTitle: 'Solar Boat Adventure',
                    seoDescription: 'Mira builds a solar boat.',
                    keywords: ['cartoon', 'boat'],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      const thumb = await planThumbnailConcept(
        { title: 'Solar Boat', prompt: 'Mira builds a solar boat', style: '2d_cartoon' },
        { enforceQuota: false, openRouterFetch: thumbMockFetch },
      );
      assert.equal(thumb.headline, 'IT FLOATS!');

      // 3) Cinematic project planner
      const cinMockFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            model: 'z-ai/glm-5.3:free',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: 'Harbor Dawn',
                    logline: 'A fisherman greets dawn.',
                    lightingBible: 'Soft golden hour',
                    colorPalette: 'Teal and amber',
                    characters: [
                      {
                        id: 'karim',
                        name: 'Karim',
                        wardrobe: 'Navy jacket',
                        appearanceAnchor: 'Man in his 40s',
                        lightingStyle: 'Rim light',
                        voiceId: 'Charon',
                      },
                    ],
                    shots: [
                      {
                        durationSeconds: 5,
                        location: 'Harbor pier',
                        cameraLens: '35mm anamorphic',
                        cameraMovement: 'slow dolly in',
                        lighting: 'golden hour haze',
                        subjectAction: 'Karim looks at horizon',
                        characterIds: ['karim'],
                        visualPrompt: 'Photorealistic harbor at dawn',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      const cin = await planCinematicProject(
        {
          prompt: 'Harbor dawn story',
          providerId: 'runway-api',
          aspectRatio: '16:9',
          language: 'en-US',
          targetDurationSeconds: 10,
          settings: { paidApiCallsEnabled: false, freeFirstOnly: true },
        },
        { enforceQuota: false, openRouterFetch: cinMockFetch },
      );
      assert.equal(cin.title, 'Harbor Dawn');
      assert.equal(cin.shots.length, 1);
    });

    await test('Gemini primary falls back to OpenRouter on malformed JSON / 429, and quota buckets are strictly separate', async () => {
      process.env.GEMINI_API_KEY = 'fake-gemini-key-for-fallback-test';
      process.env.OPENROUTER_API_KEY = 'sk-or-test-fallback-key-123456';

      let geminiCalls = 0;
      let orCalls = 0;
      const fakeGemini = {
        interactions: {
          create: async () => {
            geminiCalls += 1;
            if (geminiCalls === 1) {
              return { output_text: 'NOT VALID JSON AT ALL {{{' };
            }
            throw new Error('429 RESOURCE_EXHAUSTED quota exceeded');
          },
        },
      };
      const orFetch: typeof fetch = async () => {
        orCalls += 1;
        return new Response(
          JSON.stringify({
            model: 'z-ai/glm-5.3:free',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: 'Fallback Worked',
                    headline: 'SAVED',
                    imagePrompt: 'Dramatic sunlit bridge scene',
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      };

      const concept = await planThumbnailConcept(
        { title: 'Bridge', prompt: 'A bridge story', style: 'realistic_cinematic' },
        { enforceQuota: false, geminiClientOverride: fakeGemini as never, openRouterFetch: orFetch },
      );
      assert.ok(geminiCalls >= 1);
      assert.equal(orCalls, 1);
      assert.equal(concept.title, 'Fallback Worked');

      // Exhausting gemini_planning MUST NOT block openrouter_planning.
      const imgLedger = new ImageQuotaLedger({ filePath: path.join(tmp, 'img-q.json'), usePostgres: false });
      const gov = new UnifiedQuotaGovernance({
        imageLedger: imgLedger,
        filePath: path.join(tmp, 'gov-q.json'),
        usePostgres: false,
      });
      await gov.updateCategoryConfig('gemini_planning', { dailyLimit: 1, monthlyLimit: 1, verified: true }, 'admin');
      await gov.updateCategoryConfig('openrouter_planning', { dailyLimit: 2, monthlyLimit: 2, verified: true }, 'admin');

      const g1 = await gov.checkAndRecordUsage({ category: 'gemini_planning', provider: 'google', units: 1, usageSource: 'provider_reported' });
      const g2 = await gov.checkAndRecordUsage({ category: 'gemini_planning', provider: 'google', units: 1, usageSource: 'provider_reported' });
      assert.equal(g1.allowed, true);
      assert.equal(g2.allowed, false);

      const or1 = await gov.checkAndRecordUsage({ category: 'openrouter_planning', provider: 'openrouter', units: 1, usageSource: 'provider_reported' });
      assert.equal(or1.allowed, true, 'Exhausted Gemini quota must NOT block OpenRouter bucket');
    });

    console.log('--- 2. CIRCULAR LOGO FOR REMOTE 2D RENDERS ---');

    await test('circularCrop=true survives settings store -> signed manifest -> JSON -> worker parse -> real FFmpeg overlay', async () => {
      const store = new ChannelMediaSettingsStore({
        settingsFile: path.join(tmp, 'media-settings.json'),
        brandingDir: path.join(tmp, 'branding'),
      });

      // Create a solid bright red 100x100 PNG logo
      const logoPng = path.join(tmp, 'red-square-logo.png');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=0xff0000:s=100x100:d=1',
        '-frames:v', '1',
        logoPng,
      ]);
      const upload = store.saveLogoBuffer({
        data: fs.readFileSync(logoPng),
        declaredMimeType: 'image/png',
        originalName: 'red-logo.png',
      });
      assert.equal(upload.ok, true);

      store.update({
        logo: { enabled: true, position: 'top_right', size: 'large', opacity: 1.0, circularCrop: true },
        subtitles: { enabled: false, style: 'full_line', textSize: 'medium' },
      });
      const loaded = store.load();
      assert.equal(loaded.logo.circularCrop, true);

      const signedManifest = await buildManifestWithSignedAssets({
        runId: 'run_circ_1',
        manifest: makeMinimalManifest(false),
        appUrl: 'https://frameforge.example.com',
        mediaSettingsOverride: loaded,
        logoFilePathOverride: store.getLogoFilePath(),
      });
      assert.equal(signedManifest.mediaSettings?.logo.circularCrop, true);
      assert.equal(signedManifest.mediaSettings?.logo.position, 'top_right');
      assert.equal(signedManifest.mediaSettings?.logo.size, 'large');
      assert.equal(signedManifest.mediaSettings?.logo.opacity, 1.0);

      // JSON round-trip mimicking HTTP manifest fetch by GitHub Actions worker
      const wireParsed = JSON.parse(JSON.stringify(signedManifest)) as EpisodeManifest;
      // Verify worker/render_episode.sh explicitly preserves circularCrop
      const workerScript = fs.readFileSync(path.resolve(process.cwd(), 'worker/render_episode.sh'), 'utf-8');
      assert.ok(
        workerScript.includes('circularCrop: typeof mSettings.logo.circularCrop === \'boolean\''),
        'worker/render_episode.sh must preserve circularCrop boolean',
      );
      const localLogoDefault = { enabled: false, position: 'top_right' as const, size: 'small' as const, opacity: 0.75, circularCrop: false, logo: null };
      const mLogo = wireParsed.mediaSettings!.logo;
      const workerLogoSettings = {
        enabled: Boolean(mLogo.enabled),
        position: ['top_right', 'top_left', 'bottom_right', 'bottom_left'].includes(mLogo.position) ? mLogo.position : localLogoDefault.position,
        size: ['small', 'medium', 'large'].includes(mLogo.size) ? mLogo.size : localLogoDefault.size,
        opacity: Number.isFinite(Number(mLogo.opacity)) ? Math.max(0.15, Math.min(1.0, Number(mLogo.opacity))) : localLogoDefault.opacity,
        circularCrop: typeof mLogo.circularCrop === 'boolean' ? mLogo.circularCrop : Boolean(localLogoDefault.circularCrop),
        logo: null,
      };
      assert.equal(workerLogoSettings.circularCrop, true);

      // Real FFmpeg test: blue background video, red square logo -> compare circular vs square crop corners
      const rawVideo = path.join(tmp, 'blue-bg.mp4');
      const circleOut = path.join(tmp, 'out-circle.mp4');
      const squareOut = path.join(tmp, 'out-square.mp4');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=0x0000ff:s=640x360:d=1.5:r=24',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=1.5',
        '-shortest',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '64k',
        rawVideo,
      ]);

      const circleRes = await applyFinalSubtitlesAndLogo({
        inputMp4Path: rawVideo,
        outputMp4Path: circleOut,
        width: 640,
        height: 360,
        assPath: null,
        subtitleSettings: { enabled: false, style: 'full_line', textSize: 'medium' },
        logoPath: store.getLogoFilePath(),
        logoSettings: workerLogoSettings,
      });
      assert.equal(circleRes.ok, true);
      assert.equal(circleRes.logoApplied, true);
      assert.equal(circleRes.degraded, false, `Unexpected warnings: ${circleRes.warnings.join('; ')}`);

      const squareRes = await applyFinalSubtitlesAndLogo({
        inputMp4Path: rawVideo,
        outputMp4Path: squareOut,
        width: 640,
        height: 360,
        assPath: null,
        subtitleSettings: { enabled: false, style: 'full_line', textSize: 'medium' },
        logoPath: store.getLogoFilePath(),
        logoSettings: { ...workerLogoSettings, circularCrop: false },
      });
      assert.equal(squareRes.ok, true);
      assert.equal(squareRes.logoApplied, true);

      // Decode one full 640x360 RGB24 frame and find the exact top-right logo bounding box dynamically.
      const decodeFrame = async (vid: string): Promise<Buffer> => {
        const { stdout } = await execFileAsync(
          'ffmpeg',
          ['-ss', '0.5', '-i', vid, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
          { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 },
        );
        return stdout as unknown as Buffer;
      };
      const px = (buf: Buffer, x: number, y: number): [number, number, number] => {
        const idx = (y * 640 + x) * 3;
        return [buf[idx], buf[idx + 1], buf[idx + 2]];
      };

      const squareFrame = await decodeFrame(squareOut);
      const circleFrame = await decodeFrame(circleOut);

      // Find exact bounding box of red pixels in the square watermark output.
      let minX = 640; let maxX = 0; let minY = 360; let maxY = 0;
      for (let y = 0; y < 360; y += 1) {
        for (let x = 0; x < 640; x += 1) {
          const [r, , b] = px(squareFrame, x, y);
          if (r > b + 80) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      assert.ok(maxX > minX + 20 && maxY > minY + 20, `Square logo box not found (x=${minX}..${maxX}, y=${minY}..${maxY})`);
      assert.ok(minX > 450 && maxY < 180, `Logo must be in top_right position (x=${minX}..${maxX}, y=${minY}..${maxY})`);

      const cx = Math.round((minX + maxX) / 2);
      const cy = Math.round((minY + maxY) / 2);
      const [cCornerR, , cCornerB] = px(circleFrame, minX + 2, minY + 2);
      const [cCenterR, , cCenterB] = px(circleFrame, cx, cy);
      const [sCornerR, , sCornerB] = px(squareFrame, minX + 2, minY + 2);

      // Circular crop: corner stays blue (background), center is red (logo).
      assert.ok(cCornerB > cCornerR + 80, `Circular corner must show blue background, got R=${cCornerR} B=${cCornerB}`);
      assert.ok(cCenterR > cCenterB + 80, `Circular center must show red logo, got R=${cCenterR} B=${cCenterB}`);
      // Square crop: corner is red (logo).
      assert.ok(sCornerR > sCornerB + 80, `Square corner must show red logo, got R=${sCornerR} B=${sCornerB}`);
    });

    console.log('--- 3. REAL WAV-BASED CARTOON LIP-SYNC ---');

    await test('Silent WAV produces closed mouth cues; speech WAV modulates openness accurately', () => {
      const silentWav = makePcmWav(1.0, () => 0);
      const silentEnv = extractWavRmsEnvelope(silentWav, 24);
      assert.ok(silentEnv.length > 0);
      assert.ok(silentEnv.every((v) => v === 0), 'Silent WAV must yield strictly 0 RMS');

      const silentCues = generateLipSyncCues(
        [{ id: 'l_silent', speakerId: 'mira', text: 'Hello everyone!', emotion: 'neutral', startOffsetSeconds: 0, estimatedDurationSeconds: 1.0 }],
        24,
        { l_silent: silentEnv },
      );
      assert.ok(silentCues.length > 0);
      assert.ok(silentCues.every((c) => c.viseme === 'closed' && c.openness === 0.08));

      // Alternating loud/quiet speech waveform
      const speechWav = makePcmWav(1.2, (i, sr) => {
        const t = i / sr;
        const amp = t < 0.4 ? 0.85 : t < 0.8 ? 0.0 : 0.7;
        return Math.sin(2 * Math.PI * 240 * t) * amp;
      });
      const speechEnv = extractWavRmsEnvelope(speechWav, 24);
      const speechCues = generateLipSyncCues(
        [{ id: 'l_speech', speakerId: 'mira', text: 'Aha oh mama!', emotion: 'happy', startOffsetSeconds: 0, estimatedDurationSeconds: 1.2 }],
        24,
        { l_speech: speechEnv },
      );
      const midSilentCue = speechCues.find((c) => c.startFrame <= 14 && c.endFrame >= 15);
      assert.ok(midSilentCue && midSilentCue.viseme === 'closed', `Mid-utterance pause in real WAV must close mouth (got: ${JSON.stringify(speechCues)})`);
      assert.ok(speechCues.some((c) => c.openness > 0.6), 'Loud speech region must open mouth');
    });

    await test('Different durations, Bangla dialogue, English dialogue, and missing/invalid WAV neutral fallback', () => {
      const shortWavPath = path.join(tmp, 'short.wav');
      const longWavPath = path.join(tmp, 'long.wav');
      const corruptWavPath = path.join(tmp, 'corrupt.wav');
      fs.writeFileSync(shortWavPath, makePcmWav(0.6, (i, sr) => Math.sin((2 * Math.PI * 300 * i) / sr) * 0.6));
      fs.writeFileSync(longWavPath, makePcmWav(2.4, (i, sr) => Math.sin((2 * Math.PI * 280 * i) / sr) * 0.6));
      fs.writeFileSync(corruptWavPath, Buffer.from('not-a-valid-wav-file-at-all'));

      const shortRes = extractWavRmsEnvelopeFromFile(shortWavPath, 24);
      const longRes = extractWavRmsEnvelopeFromFile(longWavPath, 24);
      assert.equal(shortRes.ok, true);
      assert.equal(longRes.ok, true);
      assert.ok(longRes.envelope.length > shortRes.envelope.length * 3);

      const batch = buildRmsEnvelopesForDialogueLines(
        [
          { id: 'bn_1', speakerId: 'mira', text: 'আমি বাংলায় কথা বলি।', emotion: 'happy', startOffsetSeconds: 0, estimatedDurationSeconds: 2.4, audioFilePath: longWavPath },
          { id: 'en_1', speakerId: 'leo', text: 'Hello bright world!', emotion: 'happy', startOffsetSeconds: 2.5, estimatedDurationSeconds: 0.6, audioFilePath: shortWavPath },
          { id: 'missing_1', speakerId: 'mira', text: 'No file here', emotion: 'neutral', startOffsetSeconds: 3.2, estimatedDurationSeconds: 1.0, audioFilePath: path.join(tmp, 'does-not-exist.wav') },
          { id: 'corrupt_1', speakerId: 'leo', text: 'Bad wav', emotion: 'neutral', startOffsetSeconds: 4.3, estimatedDurationSeconds: 1.0, audioFilePath: corruptWavPath },
        ],
        24,
      );
      assert.equal(batch.extractedCount, 2);
      assert.equal(batch.fallbackCount, 2);
      assert.equal(batch.envelopes.missing_1, undefined, 'Must NOT fabricate RMS for missing WAV');
      assert.equal(batch.envelopes.corrupt_1, undefined, 'Must NOT fabricate RMS for corrupt WAV');
      assert.equal(batch.warnings.length, 2);

      const cues = generateLipSyncCues(
        [
          { id: 'bn_1', speakerId: 'mira', text: 'আমি বাংলায় কথা বলি।', emotion: 'happy', startOffsetSeconds: 0, estimatedDurationSeconds: 2.4 },
          { id: 'en_1', speakerId: 'leo', text: 'Hello bright world!', emotion: 'happy', startOffsetSeconds: 2.5, estimatedDurationSeconds: 0.6 },
        ],
        24,
        batch.envelopes,
      );
      const bnVisemes = new Set(cues.filter((c) => c.speakerId === 'mira').map((c) => c.viseme));
      assert.ok(bnVisemes.size >= 3, `Expected varied Bangla visemes, got ${[...bnVisemes].join(',')}`);
      assert.ok(cues.some((c) => c.speakerId === 'leo' && c.startFrame >= 60));
    });

    console.log('--- 4. AUTOMATIC ORPHANED-JOB RECOVERY ---');

    await test('Reconciles safe running/queued runs, pauses external-in-flight runs, fails missing checkpoints, respects concurrency, and never double-dispatches', async () => {
      process.env.NODE_ENV = 'production';
      process.env.PERSISTENCE_BACKEND = 'file';
      const persistence = checkDurablePersistenceStatus();
      assert.equal(persistence.durable, false);
      assert.ok(persistence.warning?.includes('ephemeral local JSON persistence in production'));

      const safeRunning = makeTestRun({ id: 'run_safe_running', status: 'running', currentStageId: 'lip_sync_processing' });
      const safeQueued = makeTestRun({ id: 'run_safe_queued', status: 'queued', currentStageId: 'story_generation' });
      const externalInFlight = makeTestRun({
        id: 'run_ext_flight',
        status: 'running',
        currentStageId: 'animation_rendering',
        linkedJobId: 'gh_run_998877',
        stages: [
          makeBaseStage('story_generation', 'completed'),
          makeBaseStage('animation_rendering', 'running'),
        ],
      });
      const hybridShotExternal = makeTestRun({
        id: 'run_hybrid_ext',
        status: 'running',
        currentStageId: 'animation_rendering',
        assets: {
          manifestCinematic: {
            shots: [{ id: 's1', externalJobId: 'runway_job_123' }],
          },
        } as unknown as ProductionRun['assets'],
      });
      const noCheckpoints = makeTestRun({
        id: 'run_corrupt',
        status: 'running',
        stages: [],
      });

      const { store, runs } = makeMockStore([safeRunning, safeQueued, externalInFlight, hybridShotExternal, noCheckpoints]);
      const now = new Date().toISOString();
      const { repo, jobs } = makeMockRepo([
        {
          id: 'job_with_ext',
          productionMode: '2d_cartoon',
          engine: 'synfig',
          workerType: 'github_actions',
          status: 'running',
          externalRunId: '555666',
          logs: [],
          createdAt: now,
          updatedAt: now,
        } as unknown as RenderJob,
        {
          id: 'job_pre_dispatch',
          productionMode: '2d_cartoon',
          engine: 'synfig',
          workerType: 'github_actions',
          status: 'queued',
          externalRunId: null,
          logs: [],
          createdAt: now,
          updatedAt: now,
        } as unknown as RenderJob,
      ]);

      const queue = new OrchestrationQueue(1);
      const enqueuedIds: string[] = [];
      const lockFile = path.join(tmp, 'recovery-test.lock');

      const report = await reconcileOrphanedJobs({
        store,
        queue,
        repo,
        lockFilePath: lockFile,
        usePostgresLock: false,
        enqueueRun: (id) => {
          enqueuedIds.push(id);
          queue.enqueue(id, async () => {
            await new Promise((r) => setTimeout(r, 15));
          });
        },
        logger: () => undefined,
      });

      assert.equal(report.runsScanned, 5);
      assert.equal(report.runsResumed, 2);
      assert.equal(report.runsPausedExternal, 2);
      assert.equal(report.runsFailedUnrecoverable, 1);
      assert.deepEqual(enqueuedIds.sort(), ['run_safe_queued', 'run_safe_running']);
      // Safe running run preserved completed stages
      const resumedRun = runs.get('run_safe_running')!;
      assert.equal(resumedRun.stages.filter((s) => s.status === 'completed').length, 2);
      assert.equal(resumedRun.stages.find((s) => s.id === 'lip_sync_processing')?.status, 'waiting');
      // External runs paused & external IDs preserved
      assert.equal(runs.get('run_ext_flight')?.status, 'paused');
      assert.equal(runs.get('run_ext_flight')?.linkedJobId, 'gh_run_998877');
      assert.equal(runs.get('run_hybrid_ext')?.status, 'paused');
      // Missing checkpoint run failed cleanly
      assert.equal(runs.get('run_corrupt')?.status, 'failed');
      // RenderJobs reconciled
      assert.equal(report.jobsPreserved, 1);
      assert.equal(report.jobsFailed, 1);
      assert.equal(jobs.get('job_with_ext')?.externalRunId, '555666');
      assert.equal(jobs.get('job_pre_dispatch')?.status, 'failed');
    });

    await test('Exclusive file lock and PostgreSQL advisory lock prevent duplicate recovery; DB outage degrades safely without leaking secrets', async () => {
      // 1) File lock contention
      const contendedLock = path.join(tmp, 'contended.lock');
      const lockA = await acquireRecoveryLock('frameforge:startup_recovery', {
        usePostgres: false,
        lockFilePath: contendedLock,
      });
      assert.equal(lockA.acquired, true);
      const { store } = makeMockStore([]);
      const { repo } = makeMockRepo([]);
      const skippedReport = await reconcileOrphanedJobs({
        store,
        queue: new OrchestrationQueue(1),
        repo,
        usePostgresLock: false,
        lockFilePath: contendedLock,
        enqueueRun: () => assert.fail('must not enqueue while locked'),
        logger: () => undefined,
      });
      assert.equal(skippedReport.lockMode, 'skipped_locked');
      await lockA.release();

      // 2) Mocked PostgreSQL advisory lock acquire + contention + unlock
      const pgQueries: string[] = [];
      let lockTaken = false;
      const fakePool = {
        connect: async () =>
          ({
            query: async (sql: string) => {
              pgQueries.push(sql);
              if (sql.includes('pg_try_advisory_lock')) {
                if (lockTaken) return { rows: [{ locked: false }] };
                lockTaken = true;
                return { rows: [{ locked: true }] };
              }
              if (sql.includes('pg_advisory_unlock')) {
                lockTaken = false;
                return { rows: [{ unlocked: true }] };
              }
              return { rows: [] };
            },
            release: () => undefined,
          }) as unknown as PoolClient,
      } as unknown as Pool;

      const pgLock1 = await acquireRecoveryLock('frameforge:startup_recovery', {
        usePostgres: true,
        poolOverride: fakePool,
      });
      assert.equal(pgLock1.acquired, true);
      assert.equal(pgLock1.mode, 'postgres_advisory');
      const pgLock2 = await acquireRecoveryLock('frameforge:startup_recovery', {
        usePostgres: true,
        poolOverride: fakePool,
      });
      assert.equal(pgLock2.acquired, false);
      await pgLock1.release();
      assert.ok(pgQueries.some((q) => q.includes('pg_try_advisory_lock')));
      assert.ok(pgQueries.some((q) => q.includes('pg_advisory_unlock')));

      // 3) DB outage during recovery never crashes and redacts connection strings
      const brokenPool = {
        connect: async () => {
          throw new Error('connect failed postgresql://admin:supersecret@db.internal:5432/frameforge');
        },
      } as unknown as Pool;
      const degraded = await reconcileOrphanedJobs({
        store,
        queue: new OrchestrationQueue(1),
        repo,
        usePostgresLock: true,
        poolOverride: brokenPool,
        enqueueRun: () => undefined,
        logger: () => undefined,
      });
      assert.equal(degraded.dbUnavailable, true);
      assert.equal(
        degraded.warnings.some((w) => w.includes('supersecret')),
        false,
        'DB outage warnings must NEVER leak passwords',
      );
    });

    console.log(`\ndefect-repairs-regression.test.ts: ${passed}/${passed} checks passed (REAL FFmpeg/FFprobe + REAL WAV RMS + REAL file locks; mocked OpenRouter/Gemini completions & mocked PG advisory lock).`);
  } finally {
    if (savedGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedGeminiKey;
    if (savedOrKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = savedOrKey;
    if (savedOrModels === undefined) delete process.env.OPENROUTER_FALLBACK_MODELS;
    else process.env.OPENROUTER_FALLBACK_MODELS = savedOrModels;
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;
    if (savedBackend === undefined) delete process.env.PERSISTENCE_BACKEND;
    else process.env.PERSISTENCE_BACKEND = savedBackend;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
