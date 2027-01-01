import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { deflateSync } from 'node:zlib';
import { createApp } from '../server.ts';
import { hashPassword } from '../server/auth.ts';
import { getRepository } from '../server/db/index.ts';
import { ArtworkProviderRegistry } from '../server/engines/cartoon2d/artwork/providerRegistry.ts';
import {
  SogniKreaArtworkProvider,
  SOGNI_KREA_TURBO_MODEL_ID,
  type SogniSdkTransport,
} from '../server/engines/cartoon2d/artwork/sogniKreaProvider.ts';
import { SogniSparkBudget } from '../server/engines/cartoon2d/artwork/sogniSparkBudget.ts';
import { CloudflareLeonardoArtworkProvider } from '../server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts';
import { SenseNovaArtworkProvider } from '../server/engines/cartoon2d/artwork/sensenovaArtworkProvider.ts';
import { WorkersAiNeuronBudget } from '../server/engines/images/workersAiNeuronBudget.ts';
import { CartoonAssetPipeline } from '../server/engines/cartoon2d/assetPipeline.ts';
import type { MediaStorageAdapter, StorageUploadInput, StorageUploadResult } from '../server/storage/types.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

function makeTestPng(width = 64, height = 64, alpha = 255): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      raw[px] = 90;
      raw[px + 1] = 160;
      raw[px + 2] = 220;
      raw[px + 3] = alpha;
    }
  }
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

class MemoryStorage implements MediaStorageAdapter {
  readonly providerId = 'cloudinary' as const;
  readonly durable = true;
  uploadedKeys: string[] = [];

  getConfiguration() {
    return { provider: 'cloudinary' as const, configured: true, durable: true, freeTierSummary: 'mock', missingEnvVars: [], notes: '' };
  }
  async upload(input: StorageUploadInput): Promise<StorageUploadResult> {
    this.uploadedKeys.push(input.key);
    return {
      ok: true,
      provider: 'cloudinary',
      key: input.key,
      assetId: 'asset-reg-1',
      sizeBytes: input.data.length,
      checksumSha256: input.expectedSha256 ?? 'c'.repeat(64),
      etag: null,
      publicUrl: `https://res.cloudinary.com/demo/image/upload/${input.key}`,
      verified: true,
      attempts: 1,
      message: 'ok',
    };
  }
  async download() {
    return { ok: false, provider: 'cloudinary' as const, key: '', data: null, sizeBytes: 0, checksumSha256: null, checksumMatched: null, contentType: null, message: 'unused' };
  }
  async verifyObject() {
    return { ok: false, exists: false, sizeBytes: null, checksumMatched: null, message: 'unused' };
  }
  async checkExists() {
    return { exists: false, url: null };
  }
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-multi-prov-'));
  const realStatePath = path.resolve(process.cwd(), 'data', 'state.json');
  const hadRealState = fs.existsSync(realStatePath);
  const realStateBackup = hadRealState ? fs.readFileSync(realStatePath) : null;
  const savedBackend = process.env.PERSISTENCE_BACKEND;
  const savedStateFile = process.env.STATE_FILE;
  process.env.PERSISTENCE_BACKEND = 'file';
  process.env.STATE_FILE = path.join(tmpDir, 'state.json');

  try {
    await test('Registry loads all 5 providers, enforces $0 maxSpend, bans FLUX on cartoon tasks, and handles quota fallback + UTC auto-resume', async () => {
      let currentTime = new Date('2026-04-15T12:00:00.000Z');
      const env: NodeJS.ProcessEnv = {
        SOGNI_API_KEY: 'sogni_key_reg_test',
        SOGNI_ENABLE: 'true',
        SOGNI_ZERO_COST_CONFIRMED: 'true',
        SOGNI_PAYMENT_METHOD_EXEMPT: 'true',
        CLOUDFLARE_ACCOUNT_ID: 'acct-reg',
        CLOUDFLARE_AI_API_TOKEN: 'cf-tok-reg',
        CLOUDFLARE_AI_ENABLE: 'true',
        CLOUDFLARE_AI_ZERO_COST_CONFIRMED: 'true',
        FLUX_BUDGET_VERIFIED: 'true',
      };

      const sogniSparkBudget = new SogniSparkBudget({
        filePath: path.join(tmpDir, 'reg-spark.json'),
        env,
        usePostgresOverride: false,
        nowFn: () => currentTime,
      });
      const neuronBudget = new WorkersAiNeuronBudget({
        filePath: path.join(tmpDir, 'reg-neurons.json'),
        env,
        includeExternalFluxLedger: false,
      });
      const sogniProvider = new SogniKreaArtworkProvider({ env, sparkBudget: sogniSparkBudget });
      const cfProvider = new CloudflareLeonardoArtworkProvider({ env, neuronBudget });
      const snProvider = new SenseNovaArtworkProvider({ env: {} });

      const registry = new ArtworkProviderRegistry({
        filePath: path.join(tmpDir, 'registry.json'),
        env,
        usePostgresOverride: false,
        sogniProvider,
        sogniSparkBudget,
        cloudflareLeonardoProvider: cfProvider,
        senseNovaProvider: snProvider,
        neuronBudget,
        nowFn: () => currentTime,
      });

      const initial = await registry.getSanitizedSnapshot();
      assert.equal(initial.providers.length, 5);
      assert.equal(initial.maxSpendUsd, 0);
      assert.equal(initial.paidFallbackEnabled, false);

      // Cannot raise max spend above $0
      await assert.rejects(
        () => registry.updateProviderConfig('sogni-krea-2-turbo', { maxDailySpendUsd: 5 }),
        /\$0/i,
      );

      // FLUX forbidden on all 4 cartoon tasks, allowed on thumbnails
      for (const cartoonTask of [
        'character_generation',
        'character_editing',
        'environment_artwork',
        'props_generation',
      ] as const) {
        await assert.rejects(
          () => registry.updateTaskRouting(cartoonTask, ['flux-2-klein-4b']),
          /strictly forbidden for 2D cartoon task/i,
        );
      }
      await registry.updateTaskRouting('thumbnails', ['flux-2-klein-4b', 'sogni-krea-2-turbo']);

      // Routing environment_artwork prefers Sogni first when reordered
      await registry.updateTaskRouting('environment_artwork', [
        'sogni-krea-2-turbo',
        'cloudflare-leonardo-phoenix',
        'cloudflare-leonardo-lucid',
      ]);
      await registry.updateProviderConfig('sogni-krea-2-turbo', { priority: 1 });
      await registry.updateProviderConfig('cloudflare-leonardo-phoenix', { priority: 2 });

      const firstPick = await registry.selectProviderForTask({ task: 'environment_artwork' });
      assert.equal(firstPick.selectedProviderId, 'sogni-krea-2-turbo');

      // Exhaust Sogni quota & pause -> falls back cleanly to free cloudflare-leonardo-phoenix
      const exhaustRes = await sogniSparkBudget.reserve({
        requestId: 'exhaust-all',
        modelId: SOGNI_KREA_TURBO_MODEL_ID,
        estimatedSpark: 400,
      });
      assert.equal(exhaustRes.allowed, true);
      assert.ok(exhaustRes.record);
      await sogniSparkBudget.finalize({
        recordId: exhaustRes.record.id,
        status: 'succeeded',
        actualSpark: 400,
        usageSource: 'provider_settled',
      });
      await registry.pauseOnQuotaExhausted('sogni-krea-2-turbo', 'Monthly free Spark cap exhausted.');

      const fallbackPick = await registry.selectProviderForTask({ task: 'environment_artwork' });
      assert.equal(fallbackPick.selectedProviderId, 'cloudflare-leonardo-phoenix');

      // UTC month rollover auto-unpauses Sogni Krea 2 Turbo
      currentTime = new Date('2026-05-01T00:10:00.000Z');
      const resumedPick = await registry.selectProviderForTask({ task: 'environment_artwork' });
      assert.equal(resumedPick.selectedProviderId, 'sogni-krea-2-turbo');
      const postResetSnap = await registry.getSanitizedSnapshot();
      const sogniView = postResetSnap.providers.find((p) => p.providerId === 'sogni-krea-2-turbo');
      assert.equal(sogniView?.paused, false);
      assert.equal(sogniView?.pauseReason, null);
    });

    await test('CartoonAssetPipeline routes opaque environment artwork via Sogni Krea 2 Turbo and keeps strict character gates intact', async () => {
      const pngBytes = makeTestPng(64, 64, 255);
      const env: NodeJS.ProcessEnv = {
        REQUIRE_AI_RASTER_ARTWORK: 'true',
        SOGNI_API_KEY: 'sogni_key_asset_pipe',
        SOGNI_ENABLE: 'true',
        SOGNI_ZERO_COST_CONFIRMED: 'true',
        SOGNI_PAYMENT_METHOD_EXEMPT: 'true',
      };
      const sparkBudget = new SogniSparkBudget({
        filePath: path.join(tmpDir, 'pipe-spark.json'),
        env,
        usePostgresOverride: false,
      });
      const sdkTransport: SogniSdkTransport = {
        async estimateCost() {
          return { estimatedSpark: 1.25 };
        },
        async generateImage() {
          return {
            projectId: 'proj_env',
            jobId: 'job_env',
            resultUrl: 'https://cdn.sogni.ai/mock/env-village.png',
            seed: 77,
            actualSpark: 1.25,
          };
        },
      };
      const fetchMock: typeof fetch = async (url) => {
        const s = String(url);
        if (s.endsWith('/v2/account/me')) {
          return new Response(
            JSON.stringify({ data: { username: 'sogni_pipe_user', emailVerified: true } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (s.endsWith('/v4/account/balance')) {
          return new Response(
            JSON.stringify({ data: { spark: { net: 400, settled: 400, credit: 400, premiumCredit: 0 } } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(new Uint8Array(pngBytes), { status: 200, headers: { 'Content-Type': 'image/png' } });
      };

      const sogniProvider = new SogniKreaArtworkProvider({
        env,
        sparkBudget,
        sdkTransport,
        fetchImpl: fetchMock,
      });
      const cfProvider = new CloudflareLeonardoArtworkProvider({
        env: {},
        neuronBudget: new WorkersAiNeuronBudget({
          filePath: path.join(tmpDir, 'pipe-neurons.json'),
          includeExternalFluxLedger: false,
        }),
      });
      const snProvider = new SenseNovaArtworkProvider({ env: {} });
      const registry = new ArtworkProviderRegistry({
        filePath: path.join(tmpDir, 'pipe-reg.json'),
        env,
        usePostgresOverride: false,
        sogniProvider,
        sogniSparkBudget: sparkBudget,
        cloudflareLeonardoProvider: cfProvider,
        senseNovaProvider: snProvider,
      });
      await registry.updateTaskRouting('environment_artwork', ['sogni-krea-2-turbo', 'cloudflare-leonardo-phoenix']);

      const storage = new MemoryStorage();
      const cacheDir = path.join(tmpDir, 'env-cache');
      const assetPipeline = new CartoonAssetPipeline({
        cacheRootDir: cacheDir,
        cloudinary: storage,
        cloudflareLeonardoProvider: cfProvider,
        sogniKreaProvider: sogniProvider,
        providerRegistry: registry,
        requireRasterized: false,
      });

      const svcStatus = assetPipeline.getServiceStatus();
      assert.equal(svcStatus.sogniKreaConfigured, true);
      assert.equal(svcStatus.sogniKreaEligible, true);

      const prevStrictEnv = process.env.REQUIRE_AI_RASTER_ARTWORK;
      process.env.REQUIRE_AI_RASTER_ARTWORK = 'true';
      let readiness: ReturnType<CartoonAssetPipeline['evaluateReadiness']>;
      try {
        readiness = assetPipeline.evaluateReadiness({
          id: 'ep-sogni-readiness',
          title: 'Village Story',
          width: 1280,
          height: 720,
          fps: 24,
          characters: [{ id: 'mina', name: 'Mina', rigVersion: 'synfig-rig-v1' }],
          animals: [],
          scenes: [
            {
              id: 'scene-1',
              title: 'Riverbank',
              backgroundDescription: 'Bangladeshi village river at dusk',
              actionSummary: 'Wind blows across the river',
              characters: [],
              environmentSpec: {
                environmentType: 'riverbank',
                timeOfDay: 'evening',
                weather: 'clear',
                props: [],
              },
            },
          ],
        } as never);
      } finally {
        if (prevStrictEnv === undefined) delete process.env.REQUIRE_AI_RASTER_ARTWORK;
        else process.env.REQUIRE_AI_RASTER_ARTWORK = prevStrictEnv;
      }
      assert.equal(readiness.defaultRigVersion, 'synfig-rig-v1');
      assert.equal(readiness.providers.sogniKreaTurbo?.eligibleForOpaqueEnvironments, true);
      assert.equal(readiness.providers.sogniKreaTurbo?.supportsTransparency, false);
      // Strict character pack blocker stays enforced because Krea lacks native transparent character cutouts
      assert.equal(readiness.readyForStrictRasterRender, false);

      const envEpisode: any = {
        id: 'ep-sogni-env-1',
        title: 'Village Sunset',
        width: 1280,
        height: 720,
        fps: 24,
        characters: [],
        animals: [],
        scenes: [
          {
            id: 'scene-1',
            title: 'Village Dusk',
            backgroundDescription: 'Quiet Bangladeshi village river bank',
            actionSummary: 'Establishing shot of quiet village riverbank',
            characters: [],
            environmentSpec: {
              environmentType: 'village_riverbank',
              timeOfDay: 'evening',
              weather: 'clear',
              props: [],
            },
          },
        ],
      };

      const prevStrict = process.env.REQUIRE_AI_RASTER_ARTWORK;
      process.env.REQUIRE_AI_RASTER_ARTWORK = 'false';
      try {
        const prepared = await assetPipeline.prepareEpisodeAssets(envEpisode);
        assert.ok(prepared.environmentLayersByScene['scene-1']?.sky || Object.keys(prepared.environmentLayersByScene['scene-1'] ?? {}).length > 0);
        assert.equal(storage.uploadedKeys.length >= 1, true);
      } finally {
        if (prevStrict === undefined) delete process.env.REQUIRE_AI_RASTER_ARTWORK;
        else process.env.REQUIRE_AI_RASTER_ARTWORK = prevStrict;
      }

      const regAfter = await registry.getSanitizedSnapshot();
      assert.equal(regAfter.recentHistory.some((h) => h.providerId === 'sogni-krea-2-turbo' && h.status === 'succeeded'), true);
    });

    await test('Express /api/artwork/* routes enforce RBAC, $0 caps, FLUX ban, and return sanitized snapshots', async () => {
      const repo = await getRepository();
      const passHash = hashPassword('StrongPass!98765');
      const nowIso = new Date().toISOString();
      const adminEmail = `art_admin_${Date.now()}@frameforge.local`;
      const operatorEmail = `art_op_${Date.now()}@frameforge.local`;
      const viewerEmail = `art_view_${Date.now()}@frameforge.local`;

      await repo.createUser({ id: `u_a_${Date.now()}`, email: adminEmail, role: 'admin', passwordHash: passHash, createdAt: nowIso, updatedAt: nowIso });
      await repo.createUser({ id: `u_o_${Date.now()}`, email: operatorEmail, role: 'operator', passwordHash: passHash, createdAt: nowIso, updatedAt: nowIso });
      await repo.createUser({ id: `u_v_${Date.now()}`, email: viewerEmail, role: 'viewer', passwordHash: passHash, createdAt: nowIso, updatedAt: nowIso });

      const secretKey = 'sogni_key_never_leak_http_xyz';
      const env: NodeJS.ProcessEnv = {
        SOGNI_API_KEY: secretKey,
        SOGNI_ENABLE: 'true',
        SOGNI_ZERO_COST_CONFIRMED: 'true',
        SOGNI_PAYMENT_METHOD_EXEMPT: 'true',
      };
      const sparkBudget = new SogniSparkBudget({
        filePath: path.join(tmpDir, 'http-spark.json'),
        env,
        usePostgresOverride: false,
      });
      const sogniProvider = new SogniKreaArtworkProvider({
        env,
        sparkBudget,
        fetchImpl: async (url) => {
          if (String(url).endsWith('/v2/account/me')) {
            return new Response(JSON.stringify({ data: { username: 'sogni_http_user', emailVerified: true } }), { status: 200 });
          }
          return new Response(JSON.stringify({ data: { spark: { net: 350, credit: 350, premiumCredit: 0 } } }), { status: 200 });
        },
      });
      const registry = new ArtworkProviderRegistry({
        filePath: path.join(tmpDir, 'http-reg.json'),
        env,
        usePostgresOverride: false,
        sogniProvider,
        sogniSparkBudget: sparkBudget,
      });

      const app = createApp({
        sogniKreaProviderOverride: sogniProvider,
        artworkProviderRegistryOverride: registry,
      });
      const server = app.listen(0);
      const port = (server.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;

      try {
        const login = async (email: string) => {
          const r = await fetch(`${base}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password: 'StrongPass!98765' }),
          });
          assert.equal(r.status, 200);
          const body = (await r.json()) as { csrfToken?: string };
          const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
          const cookie = cookies.map((c) => c.split(';')[0]).join('; ');
          return { cookie, csrfToken: body.csrfToken ?? '' };
        };
        const headersFor = (auth: { cookie: string; csrfToken: string }) => ({
          'Content-Type': 'application/json',
          Cookie: auth.cookie,
          ...(auth.csrfToken ? { 'X-CSRF-Token': auth.csrfToken } : {}),
        });

        const adminAuth = await login(adminEmail);
        const opAuth = await login(operatorEmail);
        const viewerAuth = await login(viewerEmail);

        // Unauth -> 401
        const unauthRes = await fetch(`${base}/api/artwork/providers`);
        assert.equal(unauthRes.status, 401);

        // Viewer GET -> 200, PATCH/check -> 403
        const viewerGet = await fetch(`${base}/api/artwork/providers`, { headers: { Cookie: viewerAuth.cookie } });
        assert.equal(viewerGet.status, 200);
        const viewerBody = await viewerGet.text();
        assert.equal(viewerBody.includes(secretKey), false, 'HTTP response must never leak SOGNI_API_KEY');

        const viewerPatch = await fetch(`${base}/api/artwork/providers/sogni-krea-2-turbo`, {
          method: 'PATCH',
          headers: headersFor(viewerAuth),
          body: JSON.stringify({ dailyGenerationLimit: 10 }),
        });
        assert.equal(viewerPatch.status, 403);

        const viewerCheck = await fetch(`${base}/api/artwork/providers/sogni-krea-2-turbo/check-account`, {
          method: 'POST',
          headers: headersFor(viewerAuth),
        });
        assert.equal(viewerCheck.status, 403);

        // Operator can run check-account (200), forbidden on admin PATCH (403)
        const opCheck = await fetch(`${base}/api/artwork/providers/sogni-krea-2-turbo/check-account`, {
          method: 'POST',
          headers: headersFor(opAuth),
        });
        assert.equal(opCheck.status, 200);
        const opPatch = await fetch(`${base}/api/artwork/routing`, {
          method: 'PATCH',
          headers: headersFor(opAuth),
          body: JSON.stringify({ task: 'environment_artwork', providerOrder: ['sogni-krea-2-turbo'] }),
        });
        assert.equal(opPatch.status, 403);

        // Admin cannot raise spend cap > $0 (400)
        const badSpend = await fetch(`${base}/api/artwork/providers/sogni-krea-2-turbo`, {
          method: 'PATCH',
          headers: headersFor(adminAuth),
          body: JSON.stringify({ maxDailySpendUsd: 1 }),
        });
        assert.equal(badSpend.status, 400);

        // Admin cannot route FLUX to cartoon artwork (400)
        const badFluxRoute = await fetch(`${base}/api/artwork/routing`, {
          method: 'PATCH',
          headers: headersFor(adminAuth),
          body: JSON.stringify({ task: 'character_generation', providerOrder: ['flux-2-klein-4b'] }),
        });
        assert.equal(badFluxRoute.status, 400);

        // Admin updates provider config, pause/resume, and routing
        const patchOk = await fetch(`${base}/api/artwork/providers/sogni-krea-2-turbo`, {
          method: 'PATCH',
          headers: headersFor(adminAuth),
          body: JSON.stringify({ dailyGenerationLimit: 25, defaultSteps: 8, maxDailySpendUsd: 0 }),
        });
        assert.equal(patchOk.status, 200);

        const pauseRes = await fetch(`${base}/api/artwork/providers/sogni-krea-2-turbo/pause`, {
          method: 'POST',
          headers: headersFor(adminAuth),
          body: JSON.stringify({ paused: true, reason: 'Maintenance check' }),
        });
        assert.equal(pauseRes.status, 200);
        const pauseJson = (await pauseRes.json()) as { provider: { paused: boolean } };
        assert.equal(pauseJson.provider.paused, true);

        const histRes = await fetch(`${base}/api/artwork/providers/history`, { headers: { Cookie: adminAuth.cookie } });
        assert.equal(histRes.status, 200);

        const readyRes = await fetch(`${base}/api/cartoon2d/readiness`, { headers: { Cookie: adminAuth.cookie } });
        assert.equal(readyRes.status, 200);
      } finally {
        server.close();
      }
    });

    console.log(`\nMulti-provider artwork registry suite: ${passed} tests passed.`);
  } finally {
    if (savedBackend === undefined) delete process.env.PERSISTENCE_BACKEND;
    else process.env.PERSISTENCE_BACKEND = savedBackend;
    if (savedStateFile === undefined) delete process.env.STATE_FILE;
    else process.env.STATE_FILE = savedStateFile;
    if (hadRealState && realStateBackup) fs.writeFileSync(realStatePath, realStateBackup);
    else if (!hadRealState && fs.existsSync(realStatePath)) fs.rmSync(realStatePath, { force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
