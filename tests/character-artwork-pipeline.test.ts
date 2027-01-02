import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { MediaStorageAdapter, StorageUploadInput, StorageUploadResult } from '../server/storage/types.ts';
import {
  ALL_CHARACTER_EXPRESSIONS,
  ALL_CHARACTER_VIEWS,
  ALL_MOUTH_VISEMES,
  CHARACTER_BODY_PARTS,
} from '../server/engines/cartoon2d/rigs/rig-v2/characterRigSchema.ts';
import {
  CartoonAssetPipeline,
  validateCartoonAssetBuffer,
} from '../server/engines/cartoon2d/assetPipeline.ts';
import { compileSceneToSynfigXml } from '../server/engines/cartoon2d/rigCompiler.ts';
import { auditCharacterArtworkProviders } from '../server/engines/cartoon2d/artwork/providerCapabilities.ts';
import {
  CharacterArtworkGenerationPipeline,
  CharacterArtworkPipelineError,
  CloudflareLeonardoCharacterAdapter,
  SenseNovaCharacterAdapter,
  buildKittenChotoDesign,
  hasVerifiedCharacterArtworkPack,
  hasVerifiedProviderCharacterPack,
  type CharacterArtworkProviderAdapter,
  type CharacterGenerationCapabilities,
} from '../server/engines/cartoon2d/artwork/characterArtworkPipeline.ts';
import { CloudflareLeonardoArtworkProvider } from '../server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts';
import { SenseNovaArtworkProvider } from '../server/engines/cartoon2d/artwork/sensenovaArtworkProvider.ts';
import { WorkersAiNeuronBudget } from '../server/engines/images/workersAiNeuronBudget.ts';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeTestPng(
  width: number,
  height: number,
  transparentCorner: boolean,
  seedTag = 'base',
): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const tagDigest = crypto.createHash('sha256').update(seedTag).digest();
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 4);
    for (let x = 0; x < width; x += 1) {
      row[1 + x * 4] = tagDigest[(x + y) % 16];
      row[2 + x * 4] = tagDigest[16 + ((x + y) % 8)];
      row[3 + x * 4] = tagDigest[24 + ((x + y) % 8)];
      row[4 + x * 4] = transparentCorner && x === 0 && y === 0 ? 0 : 255;
    }
    rows.push(row);
  }
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

class InMemoryCloudinaryStorage implements MediaStorageAdapter {
  public readonly providerId = 'cloudinary' as const;
  public readonly durable = true;
  public readonly objectsByKey = new Map<string, Buffer>();
  public readonly urlsByKey = new Map<string, string>();
  public uploadCount = 0;

  public getConfiguration() {
    return {
      provider: 'cloudinary' as const,
      configured: true,
      durable: true,
      freeTierSummary: 'test',
      missingEnvVars: [],
      notes: 'test in-memory cloudinary',
    };
  }

  public async checkExists(key: string) {
    const fullKey = key.endsWith('.png') ? key : `${key}.png`;
    if (this.objectsByKey.has(fullKey)) {
      return { exists: true, url: this.urlsByKey.get(fullKey) ?? null };
    }
    return { exists: false, url: null };
  }

  public async upload(input: StorageUploadInput): Promise<StorageUploadResult> {
    this.uploadCount += 1;
    const url = `https://res.cloudinary.com/frameforge-test/image/upload/${input.key}`;
    this.objectsByKey.set(input.key, Buffer.from(input.data));
    this.urlsByKey.set(input.key, url);
    return {
      ok: true,
      provider: 'cloudinary',
      key: input.key.replace(/\.png$/i, ''),
      assetId: `asset_${this.uploadCount}`,
      sizeBytes: input.data.length,
      checksumSha256: crypto.createHash('sha256').update(input.data).digest('hex'),
      etag: null,
      publicUrl: url,
      verified: true,
      attempts: 1,
      message: 'uploaded',
    };
  }

  public async download(keyOrUrl: string, expectedSha256?: string) {
    const key = keyOrUrl.replace(/^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//, '');
    const buf = this.objectsByKey.get(key) ?? null;
    if (!buf) {
      return {
        ok: false,
        provider: 'cloudinary' as const,
        key,
        data: null,
        sizeBytes: 0,
        checksumSha256: null,
        checksumMatched: false,
        contentType: null,
        message: 'not found',
      };
    }
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    return {
      ok: !expectedSha256 || sha === expectedSha256.toLowerCase(),
      provider: 'cloudinary' as const,
      key,
      data: Buffer.from(buf),
      sizeBytes: buf.length,
      checksumSha256: sha,
      checksumMatched: !expectedSha256 || sha === expectedSha256.toLowerCase(),
      contentType: 'image/png',
      message: 'ok',
    };
  }

  public async verifyObject() {
    return { ok: true, exists: true, sizeBytes: 1, checksumMatched: true, message: 'ok' };
  }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-char-art-pipeline-'));
  const prevStrict = process.env.REQUIRE_AI_RASTER_ARTWORK;
  const prevBackend = process.env.PERSISTENCE_BACKEND;
  process.env.REQUIRE_AI_RASTER_ARTWORK = 'true';

  try {
    // 1. Audit provider capabilities matrix truthfully across all 6+ providers
    const audit = auditCharacterArtworkProviders({ env: {} });
    const byId = Object.fromEntries(audit.providers.map((p) => [p.providerId, p]));
    assert.equal(byId['cloudflare-leonardo-phoenix'].capabilities.referenceConditioning, false);
    assert.equal(byId['cloudflare-leonardo-phoenix'].capabilities.transparentPngAlpha, false);
    assert.equal(byId['cloudflare-leonardo-phoenix'].implementedInRepo, true);
    assert.equal(byId['cloudflare-leonardo-lucid'].capabilities.referenceConditioning, false);
    assert.equal(byId['cloudflare-leonardo-lucid'].capabilities.transparentPngAlpha, false);
    assert.equal(byId['sensenova-u1.6-lite'].capabilities.referenceConditioning, 'unwired');
    assert.equal(byId['sensenova-u1.6-lite'].capabilities.transparentPngAlpha, false);
    assert.equal(byId['ai-horde'].implementedInRepo, false);
    assert.equal(byId['ai-horde'].capabilities.transparentPngAlpha, false);
    assert.equal(byId['pollinations'].implementedInRepo, false);
    assert.equal(byId['pollinations'].capabilities.transparentPngAlpha, false);
    assert.equal(byId['qwen-image'].implementedInRepo, false);
    assert.equal(byId['qwen-image'].zeroCostPolicy.blockedByZeroCostPolicy, true);
    assert.equal(byId['flux-2-klein-4b'].zeroCostPolicy.forbiddenForCartoonArtwork, true);
    assert.equal(byId['gemini-3.1-flash-lite-image'].zeroCostPolicy.blockedByZeroCostPolicy, true);
    assert.equal(audit.eligibleCharacterPackProviderId, null);
    assert.equal(
      byId['sensenova-u1.6-lite'].runtime.blockingReasons.filter((r) => /SENSENOVA_ENABLE/i.test(r)).length,
      1,
      'blockingReasons must not duplicate SENSENOVA_ENABLE warnings',
    );

    // 2. Real default adapters fail closed cleanly with 0 network calls on kitten_choto
    let unexpectedFetchCalls = 0;
    const cfBudget = new WorkersAiNeuronBudget({
      filePath: path.join(tmpDir, 'neurons.json'),
      env: {},
      includeExternalFluxLedger: false,
    });
    const cfAdapter = new CloudflareLeonardoCharacterAdapter(
      new CloudflareLeonardoArtworkProvider({
        env: {
          CLOUDFLARE_ACCOUNT_ID: 'acct-test',
          CLOUDFLARE_AI_API_TOKEN: 'tok-test',
          CLOUDFLARE_AI_ENABLE: 'true',
          CLOUDFLARE_AI_ZERO_COST_CONFIRMED: 'true',
        },
        neuronBudget: cfBudget,
        fetchImpl: async () => {
          unexpectedFetchCalls += 1;
          throw new Error('fetch must not be called when provider lacks transparency/reference capability');
        },
      }),
    );
    const snAdapter = new SenseNovaCharacterAdapter(
      new SenseNovaArtworkProvider({
        env: {
          SENSENOVA_ENABLE: 'true',
          SENSENOVA_ZERO_COST_CONFIRMED: 'true',
          SENSENOVA_API_KEY: 'sn-test-key',
        },
        fetchImpl: async () => {
          unexpectedFetchCalls += 1;
          throw new Error('fetch must not be called when SenseNova lacks verified reference/transparency capability');
        },
      }),
    );

    const kitten = buildKittenChotoDesign();
    const blockedPipeline = new CharacterArtworkGenerationPipeline({
      adapters: [snAdapter, cfAdapter],
    });
    const blockedResult = await blockedPipeline.runCharacterWorkflow(kitten, {
      cacheRootDir: path.join(tmpDir, 'blocked-cache'),
      syncCloudinary: false,
    });
    assert.equal(blockedResult.ok, false);
    assert.equal(blockedResult.blocked, true);
    assert.equal(blockedResult.providerRequestsSent, 0);
    assert.equal(unexpectedFetchCalls, 0);
    assert.ok(blockedResult.missingCapabilityReport);
    assert.equal(blockedResult.missingCapabilityReport.rejectedAdapters.length, 2);
    assert.equal(fs.existsSync(blockedResult.checkpointPath), true);
    assert.equal(blockedResult.checkpoint.status, 'blocked_missing_capability');

    // 3. Reject forbidden / unconfirmed / non-transparent / unconditioned adapters
    const makeMockAdapter = (
      capOverrides: Partial<CharacterGenerationCapabilities>,
      opts: {
        failAfterCalls?: number;
        returnOpaqueOnSlot?: string;
        returnSvgOnSlot?: string;
        reportUnconditionedOnSlot?: string;
      } = {},
    ): { adapter: CharacterArtworkProviderAdapter; calls: string[] } => {
      const calls: string[] = [];
      let callCount = 0;
      const caps: CharacterGenerationCapabilities = {
        providerId: 'verified-free-test-provider',
        modelId: 'cartoon-rig-v1',
        supportsTextToImage: true,
        supportsReferenceConditioning: true,
        supportsImageToImage: true,
        supportsTransparency: true,
        supportsMultiViewConsistency: true,
        supportsExpressionConsistency: true,
        supportsIdentityConsistency: true,
        commercialUseAllowed: true,
        zeroCostConfirmed: true,
        ...capOverrides,
      };
      const adapter: CharacterArtworkProviderAdapter = {
        providerId: caps.providerId,
        modelId: caps.modelId,
        getCapabilities: () => caps,
        checkAvailability: async () => ({ ok: true, remainingQuotaUnits: 500 }),
        generateFullBodyReference: async ({ requestId }) => {
          callCount += 1;
          calls.push(`fullBody:${requestId}`);
          if (opts.failAfterCalls && callCount >= opts.failAfterCalls) {
            throw new CharacterArtworkPipelineError('quota_exhausted', 'Simulated HTTP 429 quota hit', caps.providerId, 429);
          }
          return {
            imageBuffer: makeTestPng(128, 128, opts.returnOpaqueOnSlot !== 'fullBodyReference', 'fullBody'),
            remoteUrl: null,
          };
        },
        generateConditionedAsset: async ({ slot, referenceImageBuffer }) => {
          assert.ok(referenceImageBuffer.length > 0, 'master reference buffer must be passed to conditioned slots');
          callCount += 1;
          calls.push(slot);
          if (opts.failAfterCalls && callCount > opts.failAfterCalls) {
            throw new CharacterArtworkPipelineError('quota_exhausted', `Simulated quota hit at ${slot}`, caps.providerId, 429);
          }
          if (opts.returnSvgOnSlot === slot) {
            return {
              imageBuffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
              usedReferenceConditioning: true,
            };
          }
          if (opts.reportUnconditionedOnSlot === slot) {
            return {
              imageBuffer: makeTestPng(64, 64, true, slot),
              usedReferenceConditioning: false,
            };
          }
          const isOpaque = opts.returnOpaqueOnSlot === slot;
          return {
            imageBuffer: makeTestPng(64, 64, !isOpaque, slot),
            usedReferenceConditioning: true,
          };
        },
      };
      return { adapter, calls };
    };

    for (const forbiddenOverrides of [
      { providerId: 'flux-custom', modelId: 'flux-2-klein-4b' },
      { providerId: 'gemini-custom', modelId: 'gemini-image', paidBlocked: true },
      { zeroCostConfirmed: false },
      { commercialUseAllowed: false },
      { supportsMultiViewConsistency: false },
      { supportsExpressionConsistency: false },
    ] as Partial<CharacterGenerationCapabilities>[]) {
      const { adapter, calls } = makeMockAdapter(forbiddenOverrides);
      const res = await new CharacterArtworkGenerationPipeline({ adapters: [adapter] }).runCharacterWorkflow(kitten, {
        cacheRootDir: path.join(tmpDir, 'policy-reject'),
        syncCloudinary: false,
      });
      assert.equal(res.ok, false);
      assert.equal(res.blocked, true);
      assert.equal(calls.length, 0);
    }

    // Reject opaque full-body output, SVG disguised as PNG, and unconditioned claims
    {
      const { adapter } = makeMockAdapter({}, { returnOpaqueOnSlot: 'fullBodyReference' });
      const res = await new CharacterArtworkGenerationPipeline({ adapters: [adapter] }).runCharacterWorkflow(kitten, {
        cacheRootDir: path.join(tmpDir, 'opaque-fullbody'),
        syncCloudinary: false,
      });
      assert.equal(res.ok, false);
      assert.match(res.errorMessage ?? '', /opaque/i);
    }
    {
      const { adapter } = makeMockAdapter({}, { returnSvgOnSlot: 'parts.head' });
      const res = await new CharacterArtworkGenerationPipeline({ adapters: [adapter] }).runCharacterWorkflow(kitten, {
        cacheRootDir: path.join(tmpDir, 'svg-part'),
        syncCloudinary: false,
      });
      assert.equal(res.ok, false);
      assert.match(res.errorMessage ?? '', /SVG/i);
    }
    {
      const { adapter } = makeMockAdapter({}, { reportUnconditionedOnSlot: 'parts.head' });
      const res = await new CharacterArtworkGenerationPipeline({ adapters: [adapter] }).runCharacterWorkflow(kitten, {
        cacheRootDir: path.join(tmpDir, 'uncond-part'),
        syncCloudinary: false,
      });
      assert.equal(res.ok, false);
      assert.match(res.errorMessage ?? '', /usedReferenceConditioning=false/i);
    }

    // 4. Mid-run quota exhaustion pauses atomically & resumes without re-generating completed slots
    const checkpointCache = path.join(tmpDir, 'resume-cache');
    const firstPass = makeMockAdapter({}, { failAfterCalls: 12 });
    const pausedRes = await new CharacterArtworkGenerationPipeline({ adapters: [firstPass.adapter] }).runCharacterWorkflow(kitten, {
      cacheRootDir: checkpointCache,
      syncCloudinary: false,
    });
    assert.equal(pausedRes.ok, false);
    assert.equal(pausedRes.quotaExhausted, true);
    assert.equal(pausedRes.checkpoint.status, 'paused_quota_exhausted');
    assert.equal(Object.keys(pausedRes.checkpoint.completedSlots).length, 12);
    assert.ok(pausedRes.checkpoint.pendingSlots.length > 0);

    const secondPass = makeMockAdapter({});
    const resumedRes = await new CharacterArtworkGenerationPipeline({ adapters: [secondPass.adapter] }).runCharacterWorkflow(kitten, {
      cacheRootDir: checkpointCache,
      syncCloudinary: false,
    });
    assert.equal(resumedRes.ok, true);
    assert.equal(resumedRes.reusedFromCacheCount, 12, 'must reuse all 12 already-completed PNG slots from checkpoint');
    assert.equal(
      resumedRes.providerRequestsSent,
      Object.keys(resumedRes.checkpoint.completedSlots).length - 12,
      'must request ONLY remaining missing slots on resume',
    );
    assert.equal(resumedRes.checkpoint.status, 'completed');

    // 5. Full 10-step workflow for kitten_choto + prop + Cloudinary + Neon SQL persistence + CartoonAssetPipeline + Synfig Rig V2 XML
    process.env.PERSISTENCE_BACKEND = 'postgres';
    const sqlRows = new Map<
      string,
      {
        asset_kind: string;
        provider_id: string;
        model_id: string;
        secure_url: string;
        checksum_sha256: string;
        width: number;
        height: number;
        prompt: string;
        character_identity_key: string | null;
        environment_type: string | null;
        time_of_day: string | null;
        weather: string | null;
        approval_status: 'pending' | 'approved' | 'rejected';
        created_at: number;
      }
    >();
    let seq = 0;
    const mockDbQuery = async (sql: string, params: unknown[] = []) => {
      if (/INSERT INTO cartoon_artwork_assets/i.test(sql)) {
        seq += 1;
        const assetHash = String(params[1]);
        sqlRows.set(assetHash, {
          asset_kind: String(params[2]),
          provider_id: String(params[3]),
          model_id: String(params[4]),
          secure_url: String(params[6]),
          checksum_sha256: String(params[7]),
          width: Number(params[8]),
          height: Number(params[9]),
          prompt: String(params[11]),
          character_identity_key: (params[12] as string | null) ?? null,
          environment_type: (params[13] as string | null) ?? null,
          time_of_day: (params[14] as string | null) ?? null,
          weather: (params[15] as string | null) ?? null,
          approval_status: 'pending',
          created_at: seq,
        });
        return { rows: [], rowCount: 1 } as any;
      }
      if (/SELECT secure_url,\s*checksum_sha256,\s*width,\s*height[\s\S]*FROM cartoon_artwork_assets/i.test(sql)) {
        if (/asset_kind = 'character_reference'/i.test(sql)) {
          const identityKey = String(params[0] ?? '');
          const matches = Array.from(sqlRows.values())
            .filter(
              (r) =>
                r.asset_kind === 'character_reference' &&
                r.character_identity_key === identityKey &&
                r.approval_status !== 'rejected',
            )
            .sort((a, b) => b.created_at - a.created_at);
          return { rows: matches.slice(0, 1), rowCount: matches.length ? 1 : 0 } as any;
        }
        const kind = String(params[0] ?? '');
        const prompt = String(params[1] ?? '');
        const envType = params[2] == null ? '' : String(params[2]);
        const timeOfDay = params[3] == null ? '' : String(params[3]);
        const weather = params[4] == null ? '' : String(params[4]);
        const charIdentity = params[5] == null ? null : String(params[5]);
        const matches = Array.from(sqlRows.values())
          .filter(
            (r) =>
              r.asset_kind === kind &&
              r.prompt === prompt &&
              (r.environment_type ?? '') === envType &&
              (r.time_of_day ?? '') === timeOfDay &&
              (r.weather ?? '') === weather &&
              (charIdentity === null || r.character_identity_key === charIdentity) &&
              r.approval_status !== 'rejected',
          )
          .sort((a, b) => b.created_at - a.created_at);
        return { rows: matches.slice(0, 1), rowCount: matches.length ? 1 : 0 } as any;
      }
      return { rows: [], rowCount: 0 } as any;
    };

    const cloudStorage = new InMemoryCloudinaryStorage();
    const fullCacheDir = path.join(tmpDir, 'full-kitten-cache');
    const storyBagProp: any = {
      id: 'prop-fish-basket',
      kind: 'bag',
      positionX: 1.2,
      positionY: -1.4,
      scale: 0.7,
      plane: 'actors',
      state: 'default',
    };

    const fullMock = makeMockAdapter({});
    const fullResult = await new CharacterArtworkGenerationPipeline({ adapters: [fullMock.adapter] }).runCharacterWorkflow(kitten, {
      cacheRootDir: fullCacheDir,
      storage: cloudStorage,
      syncCloudinary: true,
      requiredViews: ALL_CHARACTER_VIEWS,
      requiredExpressions: ALL_CHARACTER_EXPRESSIONS,
      includePerViewParts: true,
      generateViewReferences: true,
      storyProps: [{ prop: storyBagProp }],
      dbQuery: mockDbQuery,
    });

    assert.equal(fullResult.ok, true);
    assert.ok(fullResult.rigAssetPack);
    assert.ok(fullResult.provenancePath && fs.existsSync(fullResult.provenancePath));
    assert.equal(hasVerifiedProviderCharacterPack(fullResult.characterDir, kitten), true);
    assert.equal(hasVerifiedCharacterArtworkPack(fullResult.characterDir, kitten), true);

    // Expected slot counts: 1 fullBody + 4 viewRefs + 26 parts + (3 non-3qtr views * 26 = 78) + (9 expr * 3 = 27) + 8 visemes + 1 prop = 145
    assert.equal(Object.keys(fullResult.checkpoint.completedSlots).length, 145);
    assert.equal(fullResult.cloudinaryUploadedCount, 145);
    assert.equal(sqlRows.size, 145, 'every uploaded PNG asset must persist metadata into Neon cartoon_artwork_assets');
    assert.ok(Array.from(sqlRows.values()).every((r) => r.provider_id === 'verified-free-test-provider' && r.model_id === 'cartoon-rig-v1'));
    assert.equal(Object.keys(fullResult.rigAssetPack.partUrls ?? {}).length, CHARACTER_BODY_PARTS.length);
    assert.equal(Object.keys(fullResult.rigAssetPack.expressions ?? {}).length, ALL_CHARACTER_EXPRESSIONS.length);
    assert.equal(Object.keys(fullResult.rigAssetPack.visemes ?? {}).length, ALL_MOUTH_VISEMES.length);
    for (const v of ALL_CHARACTER_VIEWS) {
      assert.equal(Object.keys(fullResult.rigAssetPack.views?.[v] ?? {}).length, CHARACTER_BODY_PARTS.length);
    }

    // Re-running with Cloudinary deduplication performs 0 provider calls and 0 new uploads
    const dedupPass = makeMockAdapter({});
    const dedupResult = await new CharacterArtworkGenerationPipeline({ adapters: [dedupPass.adapter] }).runCharacterWorkflow(kitten, {
      cacheRootDir: fullCacheDir,
      storage: cloudStorage,
      syncCloudinary: true,
      requiredViews: ALL_CHARACTER_VIEWS,
      requiredExpressions: ALL_CHARACTER_EXPRESSIONS,
      includePerViewParts: true,
      generateViewReferences: true,
      storyProps: [{ prop: storyBagProp }],
      dbQuery: mockDbQuery,
    });
    assert.equal(dedupResult.ok, true);
    assert.equal(dedupResult.providerRequestsSent, 0);
    assert.equal(dedupResult.reusedFromCacheCount, 145);

    // 5b. Full local cache wipe + Neon SQL + Cloudinary restoration via CharacterArtworkGenerationPipeline (0 provider calls)
    const cleanRestoreDir = path.join(tmpDir, 'clean-restore-cache');
    const neverCalledAdapter: CharacterArtworkProviderAdapter = {
      ...makeMockAdapter({}).adapter,
      generateFullBodyReference: async () => {
        throw new Error('generateFullBodyReference must not run when Cloudinary + Neon have the full pack');
      },
      generateConditionedAsset: async ({ slot }) => {
        throw new Error(`generateConditionedAsset(${slot}) must not run when Cloudinary + Neon have the slot`);
      },
    };
    const restoredWorkflow = await new CharacterArtworkGenerationPipeline({
      adapters: [neverCalledAdapter],
    }).runCharacterWorkflow(kitten, {
      cacheRootDir: cleanRestoreDir,
      storage: cloudStorage,
      syncCloudinary: true,
      requiredViews: ALL_CHARACTER_VIEWS,
      requiredExpressions: ALL_CHARACTER_EXPRESSIONS,
      includePerViewParts: true,
      generateViewReferences: true,
      storyProps: [{ prop: storyBagProp }],
      dbQuery: mockDbQuery,
    });
    assert.equal(restoredWorkflow.ok, true);
    assert.equal(restoredWorkflow.providerRequestsSent, 0);
    assert.equal(restoredWorkflow.cloudinaryReusedCount, 145);
    assert.equal(restoredWorkflow.reusedFromCacheCount, 145);
    assert.ok(restoredWorkflow.checkpoint.completedSlots['parts.head']?.cloudinaryUrl?.startsWith('https://res.cloudinary.com/'));

    // 6. CartoonAssetPipeline + Synfig Rig V2 strict end-to-end scene compilation with kitten_choto
    process.env.PERSISTENCE_BACKEND = 'file';
    const kittenDesign = buildKittenChotoDesign();
    const epBudget = new WorkersAiNeuronBudget({
      filePath: path.join(tmpDir, 'ep-neurons.json'),
      env: {},
      includeExternalFluxLedger: false,
    });
    const episode: any = {
      schemaVersion: 1,
      id: 'ep-kitten-choto-test',
      title: 'Kitten Choto Strict Test',
      synopsis: 'Kitten Choto explores the courtyard',
      genre: 'family',
      audience: 'kids',
      language: 'bn-BD',
      fps: 24,
      width: 1280,
      height: 720,
      targetDurationSeconds: 4,
      totalPlannedDurationSeconds: 4,
      characters: [kittenDesign],
      animals: [],
      scenes: [
        {
          id: 'scene-choto-1',
          index: 1,
          title: 'Morning Courtyard',
          durationSeconds: 4,
          backgroundPreset: 'sunny_park',
          backgroundDescription: 'Sunny Bangladeshi village courtyard',
          timeOfDay: 'morning',
          cameraMove: 'static',
          transitionOut: 'cut',
          transitionDurationSeconds: 0,
          rigCompilerVersion: 'synfig-rig-v2',
          characters: [
            {
              characterId: 'kitten_choto',
              positionX: -0.4,
              facing: 'right',
              expression: 'happy',
              action: 'talk',
              view: 'three_quarter',
              rigVersion: 'synfig-rig-v2',
            },
          ],
          dialogue: [
            {
              id: 'dl-1',
              speakerId: 'kitten_choto',
              text: 'মিঁউ! আজ আমরা গল্প বলব।',
              emotion: 'happy',
              startOffsetSeconds: 0.3,
              estimatedDurationSeconds: 2.0,
            },
          ],
          lipSyncCues: [
            { speakerId: 'kitten_choto', startFrame: 8, endFrame: 18, viseme: 'ah', openness: 0.8 },
          ],
          musicCues: [],
          actionSummary: 'Kitten Choto talks happily beside the bag.',
          environmentSpec: {
            kind: 'outdoor',
            environmentType: 'village',
            weather: 'none',
            props: [storyBagProp],
          },
        },
      ],
      storyArc: { hook: 'h', setup: 's', conflict: 'c', climax: 'c', resolution: 'r' },
      engine: 'synfig',
      createdAt: new Date().toISOString(),
    };

    const strictEpisodePipeline = new CartoonAssetPipeline({
      cacheRootDir: fullCacheDir,
      syncCloudinary: false,
      enableOptionalFlux: false,
      cloudflareLeonardoProvider: new CloudflareLeonardoArtworkProvider({
        env: {
          CLOUDFLARE_ACCOUNT_ID: 'acct-ep',
          CLOUDFLARE_AI_API_TOKEN: 'tok-ep',
          CLOUDFLARE_AI_ENABLE: 'true',
          CLOUDFLARE_AI_ZERO_COST_CONFIRMED: 'true',
        },
        neuronBudget: epBudget,
        fetchImpl: async () =>
          new Response(new Uint8Array(makeTestPng(128, 72, false, 'courtyard-bg')), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          }),
      }),
    });

    const epAssets = await strictEpisodePipeline.prepareEpisodeAssets(episode);
    assert.equal(epAssets.ok, true);
    assert.ok(episode.characters[0].rigAssetPack?.partUrls?.head?.endsWith('.png'));
    assert.ok(episode.characters[0].rigAssetPack?.visemes?.ah?.endsWith('viseme-ah.png'));
    assert.ok(episode.characters[0].rigAssetPack?.expressions?.happy?.mouth?.endsWith('expression-happy-mouth.png'));

    const compiledXml = compileSceneToSynfigXml(episode.scenes[0], episode.characters, {
      width: 1280,
      height: 720,
      fps: 24,
      rigCompilerVersion: 'synfig-rig-v2',
    });
    assert.match(compiledXml, /expression-happy-mouth\.png/);
    assert.match(compiledXml, /viseme-ah\.png/);
    assert.match(compiledXml, /parts[\\/]face\.png/);
    assert.match(compiledXml, /parts[\\/]torso\.png/);

    // 7. Fail-closed verification: deleting even 1 viseme or body part blocks strict compilation
    const missingVisemePath = episode.characters[0].rigAssetPack.visemes.ee;
    fs.unlinkSync(missingVisemePath);
    await assert.rejects(
      () => strictEpisodePipeline.prepareEpisodeAssets(episode),
      /missing visemes: ee/i,
    );
    assert.throws(
      () =>
        compileSceneToSynfigXml(episode.scenes[0], episode.characters, {
          width: 1280,
          height: 720,
          fps: 24,
          rigCompilerVersion: 'synfig-rig-v2',
        }),
      /Strict raster lip artwork is incomplete/i,
    );

    const validatedBg = validateCartoonAssetBuffer(makeTestPng(32, 32, true, 'check'), 'png');
    assert.equal(validatedBg.ok, true);
    assert.equal(validatedBg.hasTransparency, true);

    // 8. CartoonAssetPipeline direct cold-cache restore from Cloudinary + Neon (without characterArtworkAdapters)
    process.env.PERSISTENCE_BACKEND = 'postgres';
    const coldEpisodeCache = path.join(tmpDir, 'cold-episode-cache');
    const coldEpisode = structuredClone(episode);
    delete coldEpisode.characters[0].rigAssetPack;
    coldEpisode.scenes[0].environmentSpec.props = [{ ...storyBagProp, assetUrl: undefined }];
    const coldEpisodePipeline = new CartoonAssetPipeline({
      cacheRootDir: coldEpisodeCache,
      cloudinary: cloudStorage,
      syncCloudinary: true,
      enableOptionalFlux: false,
      dbQuery: mockDbQuery,
      cloudflareLeonardoProvider: new CloudflareLeonardoArtworkProvider({
        env: {
          CLOUDFLARE_ACCOUNT_ID: 'acct-ep',
          CLOUDFLARE_AI_API_TOKEN: 'tok-ep',
          CLOUDFLARE_AI_ENABLE: 'true',
          CLOUDFLARE_AI_ZERO_COST_CONFIRMED: 'true',
        },
        neuronBudget: epBudget,
        fetchImpl: async () =>
          new Response(new Uint8Array(makeTestPng(128, 72, false, 'courtyard-bg-cold')), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          }),
      }),
    });
    const coldEpResult = await coldEpisodePipeline.prepareEpisodeAssets(coldEpisode);
    assert.equal(coldEpResult.ok, true);
    assert.ok(coldEpResult.cloudinary.reusedCount >= 39, 'expected full-body, 26 parts, 3 expr layers, 8 visemes, and prop restored via Cloudinary/Neon');
    assert.ok(coldEpisode.characters[0].rigAssetPack?.fullBodyImageUrl?.startsWith('https://res.cloudinary.com/'));

    // 9. Clean-runner restoration & missing/invalid artwork failure test
    const cleanRunnerDir = path.join(tmpDir, 'clean-runner-test');
    const kittenDesignClean = buildKittenChotoDesign();
    const cleanEpisode: any = {
      schemaVersion: 1,
      id: 'ep-clean-runner-test',
      title: 'Clean Runner Test',
      synopsis: 'Testing clean runner missing artwork handling',
      genre: 'family',
      audience: 'kids',
      language: 'bn-BD',
      fps: 24,
      width: 1280,
      height: 720,
      targetDurationSeconds: 2,
      characters: [kittenDesignClean],
      scenes: [
        {
          id: 'scene-clean-1',
          index: 1,
          title: 'Clean Scene',
          durationSeconds: 2,
          backgroundPreset: 'sunny_park',
          rigCompilerVersion: 'synfig-rig-v2',
          characters: [
            {
              characterId: 'kitten_choto',
              positionX: 0,
              facing: 'front',
              expression: 'neutral',
              action: 'stand',
              view: 'front',
              rigVersion: 'synfig-rig-v2',
            },
          ],
          dialogue: [],
          musicCues: [],
        },
      ],
      engine: 'synfig',
      createdAt: new Date().toISOString(),
    };

    const cleanPipeline = new CartoonAssetPipeline({
      cacheRootDir: cleanRunnerDir,
      syncCloudinary: false,
      enableOptionalFlux: false,
      cloudflareLeonardoProvider: new CloudflareLeonardoArtworkProvider({
        env: {
          CLOUDFLARE_ACCOUNT_ID: 'acct-clean',
          CLOUDFLARE_AI_API_TOKEN: 'tok-clean',
          CLOUDFLARE_AI_ENABLE: 'true',
          CLOUDFLARE_AI_ZERO_COST_CONFIRMED: 'true',
        },
        fetchImpl: async () =>
          new Response(new Uint8Array(makeTestPng(128, 72, false, 'bg-clean')), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          }),
      }),
    });

    await assert.rejects(
      () => cleanPipeline.prepareEpisodeAssets(cleanEpisode),
      /Strict AI raster mode requires a verified transparent full-body PNG/i,
    );

    console.log(
      'PASS: Provider capability audit, $0/no-FLUX/no-GPU policy gates, mid-run quota checkpoint/resume, Cloudinary/Neon persistence + cold restore, CartoonAssetPipeline, Synfig Rig V2 XML compilation, and strict fail-closed checks all passed for kitten_choto.',
    );
  } finally {
    if (prevStrict === undefined) delete process.env.REQUIRE_AI_RASTER_ARTWORK;
    else process.env.REQUIRE_AI_RASTER_ARTWORK = prevStrict;
    if (prevBackend === undefined) delete process.env.PERSISTENCE_BACKEND;
    else process.env.PERSISTENCE_BACKEND = prevBackend;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Character artwork pipeline test FAILED:', err);
  process.exit(1);
});
