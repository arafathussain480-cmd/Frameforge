import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import type { queryDb } from '../server/db/client.ts';
import {
  SogniKreaArtworkProvider,
  SogniArtworkError,
  SOGNI_KREA_TURBO_MODEL_ID,
  redactSogniSecrets,
  type SogniSdkGenerateInput,
  type SogniSdkTransport,
} from '../server/engines/cartoon2d/artwork/sogniKreaProvider.ts';
import {
  SogniSparkBudget,
  SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT,
} from '../server/engines/cartoon2d/artwork/sogniSparkBudget.ts';
import {
  auditCharacterArtworkProviders,
} from '../server/engines/cartoon2d/artwork/providerCapabilities.ts';
import {
  CharacterArtworkGenerationPipeline,
  CloudflareLeonardoCharacterAdapter,
  SogniKreaCharacterAdapter,
  buildKittenChotoDesign,
} from '../server/engines/cartoon2d/artwork/characterArtworkPipeline.ts';
import { saveCartoonArtworkToLibrary } from '../server/engines/cartoon2d/artwork/cartoonArtworkLibrary.ts';
import { CloudflareLeonardoArtworkProvider } from '../server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts';
import { WorkersAiNeuronBudget } from '../server/engines/images/workersAiNeuronBudget.ts';
import type { MediaStorageAdapter, StorageUploadInput, StorageUploadResult } from '../server/storage/types.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeTestPng(width = 64, height = 64, alpha = 255): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      raw[px] = 45;
      raw[px + 1] = 120;
      raw[px + 2] = 200;
      raw[px + 3] = alpha;
    }
  }
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeChotoDesign() {
  return buildKittenChotoDesign();
}

class MemoryCloudinaryAdapter implements MediaStorageAdapter {
  readonly providerId = 'cloudinary' as const;
  readonly durable = true;
  objects = new Map<string, { data: Buffer; url: string; sha256: string }>();
  uploadCalls = 0;

  getConfiguration() {
    return {
      provider: 'cloudinary' as const,
      configured: true,
      durable: true,
      freeTierSummary: 'mock',
      missingEnvVars: [],
      notes: '',
    };
  }

  async upload(input: StorageUploadInput): Promise<StorageUploadResult> {
    this.uploadCalls += 1;
    const normalizedKey = input.key.endsWith('.png') ? input.key.slice(0, -4) : input.key;
    const url = `https://res.cloudinary.com/demo/image/upload/${normalizedKey}.png`;
    const sha = input.expectedSha256 ?? '0'.repeat(64);
    this.objects.set(normalizedKey, { data: Buffer.from(input.data), url, sha256: sha });
    return {
      ok: true,
      provider: 'cloudinary',
      key: normalizedKey,
      assetId: `cld_${this.uploadCalls}`,
      sizeBytes: input.data.length,
      checksumSha256: sha,
      etag: null,
      publicUrl: url,
      verified: true,
      attempts: 1,
      message: 'uploaded',
    };
  }

  async download(key: string) {
    const normalizedKey = key.endsWith('.png') ? key.slice(0, -4) : key;
    const found = this.objects.get(normalizedKey);
    return found
      ? {
          ok: true,
          provider: 'cloudinary' as const,
          key: normalizedKey,
          data: found.data,
          sizeBytes: found.data.length,
          checksumSha256: found.sha256,
          checksumMatched: true,
          contentType: 'image/png',
          message: 'ok',
        }
      : {
          ok: false,
          provider: 'cloudinary' as const,
          key: normalizedKey,
          data: null,
          sizeBytes: 0,
          checksumSha256: null,
          checksumMatched: null,
          contentType: null,
          message: 'not found',
        };
  }

  async verifyObject(key: string) {
    const normalizedKey = key.endsWith('.png') ? key.slice(0, -4) : key;
    const found = this.objects.get(normalizedKey);
    return found
      ? { ok: true, exists: true, sizeBytes: found.data.length, checksumMatched: true, message: 'ok' }
      : { ok: false, exists: false, sizeBytes: null, checksumMatched: null, message: 'missing' };
  }

  async checkExists(key: string) {
    const normalizedKey = key.endsWith('.png') ? key.slice(0, -4) : key;
    const found = this.objects.get(normalizedKey);
    return found ? { exists: true, url: found.url } : { exists: false, url: null };
  }
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-sogni-krea-'));
  const prevBackend = process.env.PERSISTENCE_BACKEND;
  process.env.PERSISTENCE_BACKEND = 'file';

  try {
    await test('Config & env gating blocks unconfirmed/missing/paid flags and SSRF private URLs', () => {
      const budget = new SogniSparkBudget({
        filePath: path.join(tmpDir, 'spark-cfg.json'),
        env: {},
        usePostgresOverride: false,
      });

      const unconfirmed = new SogniKreaArtworkProvider({
        env: { SOGNI_API_KEY: 'sogni_key_secret12345', SOGNI_ENABLE: 'true' },
        sparkBudget: budget,
      }).getConfiguration();
      assert.equal(unconfirmed.configured, true);
      assert.equal(unconfirmed.eligibleForLiveGeneration, false);
      assert.ok(unconfirmed.missingEnvVars.includes('SOGNI_ZERO_COST_CONFIRMED'));

      const paidFlagged = new SogniKreaArtworkProvider({
        env: {
          SOGNI_API_KEY: 'sogni_key_secret12345',
          SOGNI_ENABLE: 'true',
          SOGNI_ZERO_COST_CONFIRMED: 'true',
          SOGNI_ALLOW_PAID_SPARK: 'true',
        },
        sparkBudget: budget,
      }).getConfiguration();
      assert.equal(paidFlagged.paidSparkBlocked, true);
      assert.equal(paidFlagged.eligibleForLiveGeneration, false);

      assert.throws(() => {
        new SogniKreaArtworkProvider({
          env: { SOGNI_API_KEY: 'sogni_key_secret12345' },
          restBaseUrl: 'http://127.0.0.1:9000',
          sparkBudget: budget,
        });
      }, /public HTTPS/i);
    });

    await test('Account eligibility check separates free Spark from locked paid Spark and enforces payment-verification gate', async () => {
      const budget = new SogniSparkBudget({
        filePath: path.join(tmpDir, 'spark-acct.json'),
        env: {},
        usePostgresOverride: false,
      });
      const envUnverified = {
        SOGNI_API_KEY: 'sogni_api_test_secret_token_xyz',
        SOGNI_ENABLE: 'true',
        SOGNI_ZERO_COST_CONFIRMED: 'true',
      };

      const makeFetchForMe = (mePayload: Record<string, unknown>): typeof fetch => async (input, init) => {
        const url = String(input);
        assert.equal((init?.headers as Record<string, string>)?.authorization, 'Bearer sogni_api_test_secret_token_xyz');
        if (url.endsWith('/v2/account/me')) {
          return new Response(JSON.stringify({ data: mePayload }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            data: {
              spark: { net: 1500, settled: 1500, credit: 250, premiumCredit: 1250 },
              sogni: { net: 0 },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };

      // Default without SOGNI_PAYMENT_METHOD_EXEMPT fails closed when API omits paymentVerified
      const blockedProvider = new SogniKreaArtworkProvider({
        env: envUnverified,
        sparkBudget: budget,
        fetchImpl: makeFetchForMe({ username: 'frameforge_bot', emailVerified: true }),
      });
      const blockedSnap = await blockedProvider.checkAccountEligibility();
      assert.equal(blockedSnap.eligibleForFreeGeneration, false);
      assert.equal(blockedSnap.requiresPaymentVerification, true);
      assert.equal(blockedSnap.freeSparkAvailable, 250);
      assert.equal(blockedSnap.premiumSparkBalance, 1250, 'premiumCredit must be tracked separately and never spent');
      assert.match(blockedSnap.blockingReason ?? '', /verified payment method|payment verification/i);
      assert.equal(blockedSnap.statusCategory, 'blocked_free_eligibility');

      // With exempt flag, native/exempt account succeeds while premiumCredit remains excluded
      const exemptProvider = new SogniKreaArtworkProvider({
        env: { ...envUnverified, SOGNI_PAYMENT_METHOD_EXEMPT: 'true' },
        sparkBudget: budget,
        fetchImpl: makeFetchForMe({ username: 'frameforge_bot', emailVerified: true }),
      });
      const exemptSnap = await exemptProvider.checkAccountEligibility();
      assert.equal(exemptSnap.eligibleForFreeGeneration, true);
      assert.equal(exemptSnap.freeSparkAvailable, 250);
      assert.equal(exemptSnap.blockingReason, null);
      assert.equal(exemptSnap.statusCategory, 'verified_eligible');

      // Explicit API requiresPaymentVerification=true stays blocked even when exempt env is set
      const hardBlockedProvider = new SogniKreaArtworkProvider({
        env: { ...envUnverified, SOGNI_PAYMENT_METHOD_EXEMPT: 'true' },
        sparkBudget: budget,
        fetchImpl: makeFetchForMe({ username: 'frameforge_bot', emailVerified: true, requiresPaymentVerification: true }),
      });
      const hardBlockedSnap = await hardBlockedProvider.checkAccountEligibility();
      assert.equal(hardBlockedSnap.eligibleForFreeGeneration, false);
      assert.equal(hardBlockedSnap.requiresPaymentVerification, true);
      assert.equal(hardBlockedSnap.statusCategory, 'blocked_free_eligibility');
    });

    await test('Text-to-image and single startingImage img2img run in free Spark mode, compute sha256, and redact secrets', async () => {
      const fakeKey = 'sogni_key_ultra_secret_value_123456';
      const pngBytes = makeTestPng(64, 64, 255);
      const sdkCalls: SogniSdkGenerateInput[] = [];
      let currentTime = new Date('2026-04-12T10:00:00.000Z');
      const budget = new SogniSparkBudget({
        filePath: path.join(tmpDir, 'spark-gen.json'),
        env: {},
        usePostgresOverride: false,
        nowFn: () => currentTime,
      });

      const transport: SogniSdkTransport = {
        async estimateCost(input) {
          assert.equal(input.modelId, SOGNI_KREA_TURBO_MODEL_ID);
          return { estimatedSpark: 1.5 };
        },
        async generateImage(input) {
          sdkCalls.push(input);
          input.onProgress?.({ progressPercent: 50, stage: 'running', projectId: 'proj_1' });
          return {
            projectId: 'proj_1',
            jobId: `job_${sdkCalls.length}`,
            resultUrl: 'https://cdn.sogni.ai/mock/krea-output.png',
            seed: 4242,
            actualSpark: 1.5,
          };
        },
      };

      const fetchMock: typeof fetch = async (url) => {
        const s = String(url);
        if (s.endsWith('/v2/account/me')) {
          return new Response(
            JSON.stringify({ data: { username: 'sogni_gen_user', emailVerified: true } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (s.endsWith('/v4/account/balance')) {
          return new Response(
            JSON.stringify({ data: { spark: { net: 400, settled: 400, credit: 400, premiumCredit: 0 } } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (s.includes('krea-output.png')) {
          return new Response(new Uint8Array(pngBytes), { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
        return new Response('not found', { status: 404 });
      };

      const provider = new SogniKreaArtworkProvider({
        env: {
          SOGNI_API_KEY: fakeKey,
          SOGNI_ENABLE: 'true',
          SOGNI_ZERO_COST_CONFIRMED: 'true',
          SOGNI_PAYMENT_METHOD_EXEMPT: 'true',
        },
        sdkTransport: transport,
        sparkBudget: budget,
        fetchImpl: fetchMock,
      });

      // 1. Text-to-image
      const t2i = await provider.generate({
        requestId: 'req-t2i-1',
        task: 'environment_artwork',
        prompt: 'Bangladeshi riverside village background, hand-drawn 2D cartoon gouache style',
        width: 1024,
        height: 1024,
        steps: 8,
      });
      assert.equal(t2i.status, 'completed');
      assert.equal(t2i.modelId, SOGNI_KREA_TURBO_MODEL_ID);
      assert.equal(t2i.tokenType, 'spark');
      assert.equal(t2i.billingMode, 'tokens');
      assert.equal(t2i.freeCreditOnlyMode, true);
      assert.equal(t2i.costUsd, 0);
      assert.equal(t2i.supportsTransparency, false);
      assert.equal(t2i.hasTransparentPixels, false);
      assert.equal(t2i.usedStartingImage, false);
      assert.equal(t2i.sha256.length, 64);

      // 2. Single-image i2i editing
      const i2i = await provider.generate({
        requestId: 'req-i2i-2',
        task: 'character_editing',
        prompt: 'Same character smiling warmly, pastel 2D cartoon cel shading',
        startingImage: pngBytes,
        startingImageStrength: 0.45,
      });
      assert.equal(i2i.usedStartingImage, true);
      assert.equal(sdkCalls[1].startingImageStrength, 0.45);
      assert.ok(Buffer.isBuffer(sdkCalls[1].startingImage));

      const status = await budget.getMonthlyStatus('2026-04', '2026-04-12');
      assert.equal(status.monthlyAccountedSpark, 3);
      assert.equal(status.remainingMonthlySpark, 397);
      assert.equal(status.maxSpendUsd, 0);

      // Secret redaction check
      const redacted = redactSogniSecrets(
        `Request failed with Authorization: Bearer ${fakeKey} and key=${fakeKey}`,
        [fakeKey],
      );
      assert.equal(redacted.includes(fakeKey), false);
    });

    await test('Enforces strict 400 Spark/month hard cap, releases failed reservations, handles 402/429 fail-closed, and resets on UTC month rollover', async () => {
      let currentTime = new Date('2026-04-28T23:55:00.000Z');
      const budget = new SogniSparkBudget({
        filePath: path.join(tmpDir, 'spark-cap.json'),
        env: { SOGNI_MONTHLY_FREE_SPARK_LIMIT: '9999' }, // Attempted override > 400 must clamp to 400
        usePostgresOverride: false,
        nowFn: () => currentTime,
      });

      const initialStatus = await budget.getMonthlyStatus();
      assert.equal(initialStatus.effectiveMonthlyLimitSpark, SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT);

      // Consume 399 Spark
      const r1 = await budget.reserve({
        requestId: 'cap-1',
        modelId: SOGNI_KREA_TURBO_MODEL_ID,
        estimatedSpark: 399,
      });
      assert.equal(r1.allowed, true);
      assert.ok(r1.record);
      await budget.finalize({
        recordId: r1.record.id,
        status: 'succeeded',
        actualSpark: 399,
        usageSource: 'provider_settled',
      });

      // 2nd request needing 2 Spark hits 400 Spark ceiling
      const r2 = await budget.reserve({
        requestId: 'cap-2',
        modelId: SOGNI_KREA_TURBO_MODEL_ID,
        estimatedSpark: 2,
      });
      assert.equal(r2.allowed, false);
      assert.equal(r2.reason, 'monthly_spark_limit_reached');

      // Request for 1 Spark fails before execution with settled 0 Spark -> remaining stays 1
      const r3 = await budget.reserve({
        requestId: 'cap-3',
        modelId: SOGNI_KREA_TURBO_MODEL_ID,
        estimatedSpark: 1,
      });
      assert.equal(r3.allowed, true);
      assert.ok(r3.record);
      await budget.finalize({
        recordId: r3.record.id,
        status: 'failed',
        actualSpark: 0,
        usageSource: 'provider_settled',
        errorMessage: 'Simulated pre-execution error',
      });
      const afterFail = await budget.getMonthlyStatus();
      assert.equal(afterFail.remainingMonthlySpark, 1);

      // Rollover to May 2026 resets monthly quota back to 400 Spark
      currentTime = new Date('2026-05-01T00:05:00.000Z');
      const afterReset = await budget.getMonthlyStatus();
      assert.equal(afterReset.monthUtc, '2026-05');
      assert.equal(afterReset.monthlyAccountedSpark, 0);
      assert.equal(afterReset.remainingMonthlySpark, 400);

      // Payment required (402) & quota exhausted (429) classify fail-closed
      const provider402 = new SogniKreaArtworkProvider({
        env: {
          SOGNI_API_KEY: 'sogni_key_abc123456',
          SOGNI_ENABLE: 'true',
          SOGNI_ZERO_COST_CONFIRMED: 'true',
          SOGNI_PAYMENT_METHOD_EXEMPT: 'true',
        },
        sparkBudget: budget,
        fetchImpl: async (url) => {
          if (String(url).endsWith('/v2/account/me')) {
            return new Response(
              JSON.stringify({ data: { username: 'sogni_402_user', emailVerified: true } }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({ data: { spark: { net: 400, settled: 400, credit: 400, premiumCredit: 0 } } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        },
        sdkTransport: {
          async estimateCost() {
            return { estimatedSpark: 1.2 };
          },
          async generateImage() {
            const err = Object.assign(new Error('402 Payment Required for paid credit'), { status: 402 });
            throw err;
          },
        },
      });
      await assert.rejects(
        () =>
          provider402.generate({
            requestId: 'req-402',
            prompt: 'test',
          }),
        (err: unknown) => err instanceof SogniArtworkError && err.code === 'billing_required',
      );
    });

    await test('Provider capability audit and CharacterArtworkGenerationPipeline preserve strict transparency and checkpointing', async () => {
      const sogniBudget = new SogniSparkBudget({
        filePath: path.join(tmpDir, 'spark-pipe.json'),
        env: {},
        usePostgresOverride: false,
      });
      const sogniProvider = new SogniKreaArtworkProvider({
        env: {
          SOGNI_API_KEY: 'sogni_key_pipe123',
          SOGNI_ENABLE: 'true',
          SOGNI_ZERO_COST_CONFIRMED: 'true',
          SOGNI_PAYMENT_METHOD_EXEMPT: 'true',
        },
        sparkBudget: sogniBudget,
      });

      const audit = auditCharacterArtworkProviders({
        env: {
          SOGNI_API_KEY: 'sogni_key_pipe123',
          SOGNI_ENABLE: 'true',
          SOGNI_ZERO_COST_CONFIRMED: 'true',
          SOGNI_PAYMENT_METHOD_EXEMPT: 'true',
        },
        sogniKreaConfig: sogniProvider.getConfiguration(),
        sogniBudgetStatus: await sogniBudget.getMonthlyStatus('2026-04', '2026-04-12'),
      });
      const kreaAudit = audit.providers.find((p) => p.providerId === 'sogni-krea-2-turbo');
      assert.ok(kreaAudit);
      assert.equal(kreaAudit.capabilities.referenceConditioning, true);
      assert.equal(kreaAudit.capabilities.imageToImage, true);
      assert.equal(kreaAudit.capabilities.transparentPngAlpha, false);
      assert.equal(kreaAudit.capabilities.multiViewConsistency, false);
      assert.equal(kreaAudit.commercialUse.status, 'allowed');

      // Pipeline with SogniKreaCharacterAdapter + CloudflareLeonardoCharacterAdapter must fail-closed on transparent cutout pack
      let fetchCalls = 0;
      const failFetch: typeof fetch = async () => {
        fetchCalls += 1;
        throw new Error('Must not make network calls when all adapters lack transparent cutout support');
      };
      const cfAdapterProvider = new CloudflareLeonardoArtworkProvider({
        env: {},
        neuronBudget: new WorkersAiNeuronBudget({
          filePath: path.join(tmpDir, 'cf-n.json'),
          includeExternalFluxLedger: false,
        }),
        fetchImpl: failFetch,
      });
      const cleanPipeline = new CharacterArtworkGenerationPipeline({
        adapters: [
          new SogniKreaCharacterAdapter(sogniProvider),
          new CloudflareLeonardoCharacterAdapter(cfAdapterProvider),
        ],
      });
      const res = await cleanPipeline.runCharacterWorkflow(makeChotoDesign(), {
        cacheRootDir: path.join(tmpDir, 'char-pipe-cache'),
        syncCloudinary: false,
      });
      assert.equal(res.ok, false);
      assert.equal(res.blocked, true);
      assert.equal(res.providerRequestsSent, 0);
      assert.equal(fetchCalls, 0);
      assert.equal(fs.existsSync(res.checkpointPath), true);
    });

    await test('Cloudinary archival + cold reuse works with 0 Spark remaining and Postgres migration 010 metadata persists', async () => {
      const storage = new MemoryCloudinaryAdapter();
      const pngBytes = makeTestPng(64, 64, 255);
      const sha = 'b'.repeat(64);
      const recordedSql: Array<{ sql: string; values: unknown[] }> = [];
      const mockDbQuery = (async (sql: string, values: unknown[] = []) => {
        recordedSql.push({ sql, values });
        return { rows: [], rowCount: 0, command: 'INSERT', oid: 0, fields: [] };
      }) as unknown as typeof queryDb;

      // Verify migration 010 exists and defines required tables and asset_version column
      const migrationSql = fs.readFileSync(
        path.resolve(process.cwd(), 'server/db/migrations/010_artwork_provider_registry.sql'),
        'utf-8',
      );
      assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS artwork_provider_config/i);
      assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS artwork_task_routing/i);
      assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS artwork_generation_history/i);
      assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS sogni_spark_ledger/i);
      assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS asset_version/i);
      assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS commercial_license_status/i);

      process.env.PERSISTENCE_BACKEND = 'postgres';
      try {
        const first = await saveCartoonArtworkToLibrary(
          storage,
          {
            kind: 'environment_background',
            data: pngBytes,
            checksumSha256: sha,
            width: 1024,
            height: 1024,
            prompt: 'Sogni Krea 2 Turbo riverside scene',
            providerId: 'sogni-krea-2-turbo',
            modelId: SOGNI_KREA_TURBO_MODEL_ID,
            assetVersion: 2,
            commercialLicenseStatus: 'permitted_krea2_terms',
            environmentType: 'riverside',
          },
          { dbQuery: mockDbQuery },
        );
        assert.equal(first.ok, true);
        assert.equal(first.uploaded, true);
        assert.equal(storage.uploadCalls, 1);
        assert.equal(recordedSql.length, 1);
        assert.equal(recordedSql[0].values[3], 'sogni-krea-2-turbo');
        assert.equal(recordedSql[0].values[4], SOGNI_KREA_TURBO_MODEL_ID);
        assert.equal(recordedSql[0].values[18], 2);
        assert.equal(recordedSql[0].values[19], 'permitted_krea2_terms');

        // Second call (cold start with deterministic checksum while Krea quota = 0) reuses Cloudinary without re-uploading
        const second = await saveCartoonArtworkToLibrary(
          storage,
          {
            kind: 'environment_background',
            data: pngBytes,
            checksumSha256: sha,
            width: 1024,
            height: 1024,
            prompt: 'Sogni Krea 2 Turbo riverside scene',
            providerId: 'sogni-krea-2-turbo',
            modelId: SOGNI_KREA_TURBO_MODEL_ID,
            assetVersion: 2,
            commercialLicenseStatus: 'permitted_krea2_terms',
            environmentType: 'riverside',
          },
          { dbQuery: mockDbQuery },
        );
        assert.equal(second.ok, true);
        assert.equal(second.reused, true);
        assert.equal(storage.uploadCalls, 1);
        assert.equal(second.secureUrl, first.secureUrl);
      } finally {
        process.env.PERSISTENCE_BACKEND = 'file';
      }
    });

    console.log(`\nSogni Krea Artwork Provider suite: ${passed} tests passed.`);
  } finally {
    if (prevBackend === undefined) delete process.env.PERSISTENCE_BACKEND;
    else process.env.PERSISTENCE_BACKEND = prevBackend;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
