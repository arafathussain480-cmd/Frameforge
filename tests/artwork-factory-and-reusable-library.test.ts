import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  SogniSparkBudget,
  DEFAULT_SOGNI_RESERVE_RATIO,
  daysLeftInUtcMonth,
  SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT,
} from '../server/engines/cartoon2d/artwork/sogniSparkBudget.ts';
import {
  SogniKreaArtworkProvider,
  SOGNI_KREA_TURBO_MODEL_ID,
} from '../server/engines/cartoon2d/artwork/sogniKreaProvider.ts';
import {
  ARTWORK_LIBRARY_CATEGORIES,
  type ArtworkLibraryCategory,
  type CharacterPackRecord,
} from '../server/engines/cartoon2d/artwork/artworkFactoryTypes.ts';
import {
  saveCartoonArtworkToLibrary,
  findReusableArtworkAsset,
  normalizeCategory,
  reviewLibraryAsset,
  listLibraryAssets,
} from '../server/engines/cartoon2d/artwork/cartoonArtworkLibrary.ts';
import {
  CharacterPackFactory,
  computePackCompleteness,
} from '../server/engines/cartoon2d/artwork/characterPackFactory.ts';
import {
  buildKittenChotoDesign,
} from '../server/engines/cartoon2d/artwork/characterArtworkPipeline.ts';
import {
  auditEpisodeAssets,
} from '../server/engines/cartoon2d/artwork/assetFirstEpisodePipeline.ts';
import {
  CHARACTER_BODY_PARTS,
  ALL_CHARACTER_EXPRESSIONS,
  ALL_MOUTH_VISEMES,
  ALL_CHARACTER_VIEWS,
} from '../server/engines/cartoon2d/rigs/rig-v2/characterRigSchema.ts';
import {
  MonthlyProductionManager,
} from '../server/engines/cartoon2d/production/monthlyProductionManager.ts';
import type { MediaStorageAdapter, StorageUploadInput, StorageUploadResult } from '../server/storage/types.ts';
import type { EpisodeManifest } from '../server/engines/cartoon2d/types.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

class MemoryStorageAdapter implements MediaStorageAdapter {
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

  async download(key: string, checksumSha256?: string) {
    const normalizedKey = key.endsWith('.png') ? key.slice(0, -4) : key;
    let found = this.objects.get(normalizedKey);
    if (!found) {
      for (const obj of this.objects.values()) {
        if (obj.url === key || (checksumSha256 && obj.sha256 === checksumSha256)) {
          found = obj;
          break;
        }
      }
    }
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-artwork-factory-'));
  const prevBackend = process.env.PERSISTENCE_BACKEND;
  process.env.PERSISTENCE_BACKEND = 'file';

  try {
    await test('Sogni conservative 70% reserve policy & sustainable daily pacing calculation', async () => {
      // Pin to mid-month: 2026-04-12 UTC (April has 30 days, 30 - 12 + 1 = 19 days remaining)
      const fixedTime = new Date('2026-04-12T12:00:00.000Z');
      const budget = new SogniSparkBudget({
        filePath: path.join(tmpDir, 'spark-reserve.json'),
        env: { SOGNI_ENFORCE_RESERVE_PACING: 'true' },
        usePostgresOverride: false,
        nowFn: () => fixedTime,
      });

      const status = await budget.getMonthlyStatus();
      assert.equal(status.reservePolicy.reserveRatio, DEFAULT_SOGNI_RESERVE_RATIO);
      assert.equal(status.reservePolicy.remainingDaysInCycle, 19);

      // Total free spark = 400. 70% reserved = 280 Spark. Spendable = 120 Spark.
      assert.equal(status.reservePolicy.reservedSpark, 280);
      assert.equal(status.reservePolicy.spendableSpark, 120);

      // Sustainable daily allowance = 120 / 19 = 6.316 Spark/day
      assert.equal(status.reservePolicy.sustainableDailyAllowance, Math.round((120 / 19) * 1000) / 1000);

      // 1. Attempting to spend 150 Spark exceeds the 120 spendable Spark limit (protects 280 Spark reserve)
      const overSpendable = await budget.reserve({
        requestId: 'req-over-spendable',
        modelId: SOGNI_KREA_TURBO_MODEL_ID,
        estimatedSpark: 150,
      });
      assert.equal(overSpendable.allowed, false);
      assert.equal(overSpendable.reason, 'reserve_pacing_limit_reached');
      assert.match(overSpendable.message, /conservative reserve policy active/i);

      // 2. Attempting to spend 10 Spark in one day exceeds the 6.316 sustainable daily allowance
      const overDaily = await budget.reserve({
        requestId: 'req-over-daily',
        modelId: SOGNI_KREA_TURBO_MODEL_ID,
        estimatedSpark: 10,
      });
      assert.equal(overDaily.allowed, false);
      assert.equal(overDaily.reason, 'reserve_pacing_limit_reached');
      assert.match(overDaily.message, /sustainable daily pacing cap reached/i);

      // 3. A request within daily sustainable allowance (e.g. 5 Spark) succeeds
      const valid = await budget.reserve({
        requestId: 'req-valid',
        modelId: SOGNI_KREA_TURBO_MODEL_ID,
        estimatedSpark: 5,
      });
      assert.equal(valid.allowed, true);
      assert.equal(valid.reason, 'ok');
      assert.ok(valid.record);

      await budget.finalize({
        recordId: valid.record.id,
        status: 'succeeded',
        actualSpark: 5,
      });

      // 4. Second request on same day for 2 Spark (5 + 2 = 7 > 6.316) is blocked by daily pacing
      const secondOver = await budget.reserve({
        requestId: 'req-second-over',
        modelId: SOGNI_KREA_TURBO_MODEL_ID,
        estimatedSpark: 2,
      });
      assert.equal(secondOver.allowed, false);
      assert.equal(secondOver.reason, 'reserve_pacing_limit_reached');
    });

    await test('Sogni checkAccountEligibility fails closed if requiresPaymentVerification is true, rejecting bypass', async () => {
      const budget = new SogniSparkBudget({
        filePath: path.join(tmpDir, 'spark-acct-gate.json'),
        env: {},
        usePostgresOverride: false,
      });

      const provider = new SogniKreaArtworkProvider({
        env: {
          SOGNI_API_KEY: 'sogni_api_test_secret_token_123',
          SOGNI_ENABLE: 'true',
          SOGNI_ZERO_COST_CONFIRMED: 'true',
          SOGNI_PAYMENT_METHOD_EXEMPT: 'true', // Exemption flag MUST NOT bypass explicit API requirement
        },
        sparkBudget: budget,
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v2/account/me')) {
            return new Response(
              JSON.stringify({
                data: {
                  username: 'unverified_user',
                  emailVerified: true,
                  requiresPaymentVerification: true, // API demands payment method
                  paymentMethodVerified: false,
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              data: {
                spark: { net: 400, settled: 400, credit: 400, premiumCredit: 0 },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        },
      });

      const snapshot = await provider.checkAccountEligibility();
      assert.equal(snapshot.eligibleForFreeGeneration, false);
      assert.equal(snapshot.requiresPaymentVerification, true);
      assert.equal(snapshot.paymentVerifiedOrExempt, false);
      assert.match(snapshot.blockingReason ?? '', /verified payment method|payment verification/i);
    });

    await test('Reusable Cloudinary & Neon library supports 9 categories, deduplication, and asset-first querying', async () => {
      const storage = new MemoryStorageAdapter();
      const libraryJsonPath = path.join(tmpDir, 'test-library.json');
      const testBuffer = Buffer.from('test 2D cartoon raster artwork payload bytes');
      const sha256 = crypto.createHash('sha256').update(testBuffer).digest('hex');

      // Verify all 9 library categories are recognized
      assert.equal(ARTWORK_LIBRARY_CATEGORIES.length, 9);
      assert.equal(normalizeCategory('character_reference'), 'characters');
      assert.equal(normalizeCategory('character_views'), 'character_views');
      assert.equal(normalizeCategory('expressions'), 'expressions');
      assert.equal(normalizeCategory('visemes'), 'visemes');
      assert.equal(normalizeCategory('rig_parts'), 'rig_parts');
      assert.equal(normalizeCategory('environments'), 'environments');
      assert.equal(normalizeCategory('props'), 'props');
      assert.equal(normalizeCategory('reference_images'), 'reference_images');
      assert.equal(normalizeCategory('approved_production_assets'), 'approved_production_assets');

      // 1. Initial save to library
      const upload1 = await saveCartoonArtworkToLibrary(
        storage,
        {
          kind: 'character_reference',
          data: testBuffer,
          checksumSha256: sha256,
          width: 1024,
          height: 1024,
          prompt: 'Master turnaround reference sheet for Bangladeshi boy character Niloy',
          characterIdentityKey: 'char_niloy_hash_123',
          assetVersion: 1,
          commercialLicenseStatus: 'CC-BY-4.0',
          provenance: {
            source: 'artist_created',
            license: 'CC-BY-4.0',
            commercialUseAllowed: true,
            costUsd: 0,
          },
        },
        { libraryJsonPath },
      );

      assert.equal(upload1.ok, true);
      assert.equal(upload1.uploaded, true);
      assert.equal(upload1.reused, false);
      assert.equal(upload1.category, 'characters');
      assert.equal(storage.uploadCalls, 1);

      // 2. Deduplicated second save reuses existing Cloudinary asset without re-uploading
      const upload2 = await saveCartoonArtworkToLibrary(
        storage,
        {
          kind: 'character_reference',
          data: testBuffer,
          checksumSha256: sha256,
          width: 1024,
          height: 1024,
          prompt: 'Master turnaround reference sheet for Bangladeshi boy character Niloy',
          characterIdentityKey: 'char_niloy_hash_123',
          assetVersion: 1,
        },
        { libraryJsonPath },
      );

      assert.equal(upload2.ok, true);
      assert.equal(upload2.uploaded, false);
      assert.equal(upload2.reused, true);
      assert.equal(upload2.secureUrl, upload1.secureUrl);
      assert.equal(storage.uploadCalls, 1);

      // 3. Asset-first retrieval finds the reusable asset before new generation
      const found = await findReusableArtworkAsset(
        storage,
        {
          category: 'characters',
          characterIdentityKey: 'char_niloy_hash_123',
        },
        { libraryJsonPath },
      );

      assert.ok(found);
      assert.equal(found.characterIdentityKey, 'char_niloy_hash_123');
      assert.equal(found.secureUrl, upload1.secureUrl);
      assert.equal(found.category, 'characters');

      // 4. Review and list assets
      const list = await listLibraryAssets({ category: 'characters' }, { libraryJsonPath });
      assert.equal(list.total, 1);
      assert.equal(list.assets[0].characterIdentityKey, 'char_niloy_hash_123');

      const reviewRes = await reviewLibraryAsset(found.id, 'approved', { libraryJsonPath });
      assert.equal(reviewRes.ok, true);
    });

    await test('Multi-source CharacterPackFactory tracks staged workflow and calculates completeness', async () => {
      const packsJsonPath = path.join(tmpDir, 'test-character-packs.json');
      const factory = new CharacterPackFactory({ packsJsonPath });

      // 1. Create a draft pack
      const draft = await factory.createOrUpdatePack({
        characterId: 'niloy',
        characterName: 'Niloy',
        characterIdentityKey: 'char_niloy_hash_123',
        source: 'artist_created',
        provenance: {
          source: 'artist_created',
          license: 'CC0',
          commercialUseAllowed: true,
          costUsd: 0,
          importedAt: new Date().toISOString(),
        },
      });

      assert.equal(draft.stage, 'draft');
      assert.equal(draft.completeness.overallPercentage, 0);
      assert.equal(draft.completeness.isAnimationReady, false);
      assert.equal(draft.completeness.missingRigParts.length, 26);
      assert.equal(draft.completeness.missingViews.length, 4);

      // 2. Add master reference -> stage advances to master_reference_ready
      const withMaster = await factory.addAssetToPack('niloy', 'master', 'master_reference', 'art_master_niloy');
      assert.ok(withMaster);
      assert.equal(withMaster.stage, 'master_reference_ready');
      assert.equal(withMaster.completeness.hasMasterReference, true);
      assert.equal(withMaster.completeness.overallPercentage, 10); // Master ref = 10%

      // 3. Add 4 turnaround views
      await factory.addAssetToPack('niloy', 'view', 'front', 'art_front');
      await factory.addAssetToPack('niloy', 'view', 'side', 'art_side');
      await factory.addAssetToPack('niloy', 'view', 'back', 'art_back');
      const withViews = await factory.addAssetToPack('niloy', 'view', 'three_quarter', 'art_3q');
      assert.ok(withViews);
      assert.equal(withViews.completeness.viewsCount, 4);
      assert.equal(withViews.completeness.missingViews.length, 0);

      // 4. Test completeness scoring helper with full 26 body parts, 9 expressions, 8 visemes
      const fullParts: Record<string, string> = {};
      const fullExpressions: Record<string, string> = {};
      const fullVisemes: Record<string, string> = {};

      for (const p of CHARACTER_BODY_PARTS) fullParts[p] = `art_${p}`;
      for (const e of ALL_CHARACTER_EXPRESSIONS) fullExpressions[e] = `art_${e}`;
      for (const v of ALL_MOUTH_VISEMES) fullVisemes[v] = `art_${v}`;

      const fullViews: Record<string, string> = {};
      for (const vw of ALL_CHARACTER_VIEWS) fullViews[vw] = `art_${vw}`;

      const completeStats = computePackCompleteness({
        masterReferenceAssetId: 'art_master',
        viewsAssetIds: fullViews,
        partsAssetIds: fullParts,
        expressionsAssetIds: fullExpressions,
        visemesAssetIds: fullVisemes,
        transparentPngVerified: true,
      });

      assert.equal(completeStats.overallPercentage, 100);
      assert.equal(completeStats.isAnimationReady, true);
      assert.equal(completeStats.missingRigParts.length, 0);
      assert.equal(completeStats.missingExpressions.length, 0);
      assert.equal(completeStats.missingVisemes.length, 0);
    });

    await test('Asset-first episode pipeline audits manifest and accurately calculates library reuse %', async () => {
      const storage = new MemoryStorageAdapter();
      const libraryJsonPath = path.join(tmpDir, 'test-audit-lib.json');

      // Pre-seed an approved environment background in the library
      await saveCartoonArtworkToLibrary(
        storage,
        {
          kind: 'environment_background',
          data: Buffer.from('mock environment png'),
          checksumSha256: crypto.createHash('sha256').update('mock environment png').digest('hex'),
          width: 1920,
          height: 1080,
          prompt: 'Riverside village background',
          environmentType: 'riverside',
          timeOfDay: 'day',
        },
        { libraryJsonPath },
      );

      const manifest: EpisodeManifest = {
        schemaVersion: 1,
        id: 'ep_test_01',
        title: 'Choto and Niloy Adventure',
        synopsis: 'A classic 2D Bangla village story',
        genre: 'comedy',
        audience: 'all',
        fps: 24,
        width: 1920,
        height: 1080,
        targetDurationSeconds: 120,
        totalPlannedDurationSeconds: 120,
        characters: [buildKittenChotoDesign()],
        scenes: [
          {
            id: 'sc_01',
            index: 1,
            title: 'By the River',
            durationSeconds: 10,
            backgroundPreset: 'riverside' as any,
            backgroundDescription: 'Riverside village at daytime',
            timeOfDay: 'day' as any,
            cameraMove: 'static' as any,
            transitionOut: 'cut' as any,
            transitionDurationSeconds: 0,
            characters: [
              {
                characterId: 'kitten_choto',
                positionX: 0,
                facing: 'right',
                expression: 'happy' as any,
                action: 'idle' as any,
                view: 'front' as any,
              },
            ],
            dialogue: [],
            musicCues: [],
            actionSummary: 'Choto sits by the river',
          },
        ],
        storyArc: { hook: '', setup: '', conflict: '', climax: '', resolution: '' },
        engine: 'synfig',
        secondaryEngineEvaluated: { name: 'OpenToonz', adopted: false, rationale: 'Synfig chosen' },
        createdAt: new Date().toISOString(),
      };

      const audit = await auditEpisodeAssets(manifest, storage, { libraryJsonPath });
      assert.equal(audit.episodeId, 'ep_test_01');
      assert.ok(audit.totalRequiredAssets >= 2);

      // The pre-seeded riverside environment is found in the reusable library assets
      const reusedEnv = audit.reusableLibraryAssets.find((a) => a.category === 'environments');
      assert.ok(reusedEnv);
      assert.match(reusedEnv.slot, /riverside/);

      // Missing assets are accurately listed with suggested free providers
      const missingMaster = audit.missingAssets.find((a) => a.slot === 'character_master:kitten_choto');
      assert.ok(missingMaster);
      assert.equal(missingMaster.suggestedProvider, 'sogni-krea-2-turbo');

      assert.ok(audit.reusePercentage >= 0 && audit.reusePercentage <= 100);
      assert.equal(audit.canProceedWithoutGeneration, false);
    });

    await test('MonthlyProductionManager tracks 30-day targets, pacing %, and provides honest capacity guidance', async () => {
      const fixedTime = new Date('2026-04-12T12:00:00.000Z');
      const budget = new SogniSparkBudget({
        filePath: path.join(tmpDir, 'spark-tracker.json'),
        env: {},
        usePostgresOverride: false,
        nowFn: () => fixedTime,
      });

      const trackerFilePath = path.join(tmpDir, 'monthly-tracker.json');
      const manager = new MonthlyProductionManager({
        filePath: trackerFilePath,
        sparkBudget: budget,
        nowFn: () => fixedTime,
      });

      const initialStatus = await manager.getProductionStatus();
      assert.equal(initialStatus.targetDailyMinutes, 10);
      assert.equal(initialStatus.targetMonthlyMinutes, 300);
      assert.equal(initialStatus.daysPassedInMonth, 12);
      assert.equal(initialStatus.daysRemainingInMonth, 19);
      assert.equal(initialStatus.currentCompletedMinutes, 0);

      // Record 3 completed episodes (total 360 seconds = 6 minutes, average reuse 80%)
      await manager.recordCompletedEpisode('ep_1', 120, 75);
      await manager.recordCompletedEpisode('ep_2', 120, 85);
      const afterRecord = await manager.recordCompletedEpisode('ep_3', 120, 80);

      assert.equal(afterRecord.currentCompletedMinutes, 6.0);
      assert.equal(afterRecord.currentCompletedSeconds, 360);
      assert.equal(afterRecord.libraryReuseRatePercentage, 80);
      assert.match(afterRecord.realisticCapacityNote, /sustainable video rendering within free provider limits/i);
    });

    console.log(`\nArtwork Factory & Reusable Library suite: ${passed} tests passed.`);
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
