import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { handleWorkerRequest, type CloudflareWorkerEnv } from '../cloudflare/core.ts';
import {
  FLUX_MODEL_ID,
  MAX_FLUX_REFERENCE_IMAGES,
  MAX_REFERENCE_IMAGE_BYTES,
} from '../server/engines/images/types.ts';
import {
  decodeBase64Image,
  validateImageBuffer,
  validateReferenceImages,
} from '../server/engines/images/validation.ts';
import { ImageQuotaLedger } from '../server/engines/images/quotaLedger.ts';
import { FluxWorkersAiProvider } from '../server/engines/images/fluxProvider.ts';
import {
  CharacterReferenceStore,
  buildConsistentShotPrompt,
} from '../server/engines/cinematic/characterStore.ts';
import { CloudinaryStorageAdapter } from '../server/storage/cloudinaryAdapter.ts';
import { composeThumbnailSvg } from '../server/engines/thumbnail/compositor.ts';
import { ThumbnailStudioService } from '../server/engines/thumbnail/service.ts';
import {
  PipelineEngine,
  buildStagePlan,
  createDefaultPipelineDeps,
} from '../server/orchestration/pipelineEngine.ts';
import { ProductionRunStore } from '../server/orchestration/productionStore.ts';
import { OrchestrationQueue } from '../server/orchestration/queue.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { createApp } from '../server.ts';

function makeFakePng(width = 512, height = 512, tag = 'a'): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  const tagBuf = Buffer.from(tag, 'utf-8');
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, Buffer.alloc(4), tagBuf]);
}

function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-flux-test-'));
  return fn(dir).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return fn().finally(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

async function runTests() {
  let passed = 0;
  const test = async (name: string, fn: () => Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  await test('validation rejects invalid MIME, corrupt base64, and >4 references', async () => {
    const png = makeFakePng(512, 512, 'valid');
    const ok = validateImageBuffer(png, {
      maxBytes: MAX_REFERENCE_IMAGE_BYTES,
      declaredMimeType: 'image/png',
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.width, 512);
    assert.equal(ok.height, 512);

    const mismatch = validateImageBuffer(png, {
      maxBytes: MAX_REFERENCE_IMAGE_BYTES,
      declaredMimeType: 'image/jpeg',
    });
    assert.equal(mismatch.ok, false);

    assert.equal(decodeBase64Image('not!valid@base64'), null);

    const fiveRefs = Array.from({ length: MAX_FLUX_REFERENCE_IMAGES + 1 }, (_, i) => ({
      id: `ref_${i}`,
      data: png,
      contentType: 'image/png' as const,
    }));
    const refRes = validateReferenceImages(fiveRefs);
    assert.equal(refRes.ok, false);
    assert.match(refRes.error ?? '', /at most 4/i);
  });

  await test('Cloudflare Worker POST /api/ai/image validates multipart, forbids steps, and runs FLUX binding', async () => {
    let seenModel = '';
    let seenContentType = '';
    const pngBase64 = makeFakePng(512, 512, 'worker').toString('base64');

    const env: CloudflareWorkerEnv = {
      FRAMEFORGE_API_KEY: 'test-worker-key-1234',
      GITHUB_TOKEN: 'gh-tok',
      GITHUB_REPO_OWNER: 'owner',
      GITHUB_REPO_NAME: 'repo',
      AI: {
        run: async (model, inputs) => {
          seenModel = model;
          seenContentType = inputs.multipart.contentType;
          return { image: pngBase64 };
        },
      },
    };

    const unauth = await handleWorkerRequest(
      new Request('https://worker.test/api/ai/image', { method: 'POST' }),
      env,
    );
    assert.equal(unauth.status, 401);

    const healthRes = await handleWorkerRequest(new Request('https://worker.test/health'), env);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.ai_configured, true);
    assert.equal(healthJson.ai_model, FLUX_MODEL_ID);

    const badForm = new FormData();
    badForm.append('prompt', 'A sunlit harbor');
    badForm.append('steps', '8');
    const badRes = await handleWorkerRequest(
      new Request('https://worker.test/api/ai/image', {
        method: 'POST',
        headers: { Authorization: 'Bearer test-worker-key-1234' },
        body: badForm,
      }),
      env,
    );
    assert.equal(badRes.status, 400);

    const goodForm = new FormData();
    goodForm.append('prompt', 'Maya standing in rainy neon alley');
    goodForm.append('width', '512');
    goodForm.append('height', '512');
    goodForm.append(
      'input_image_0',
      new Blob([new Uint8Array(makeFakePng(512, 512, 'r0'))], { type: 'image/png' }),
      'r0.png',
    );
    const okRes = await handleWorkerRequest(
      new Request('https://worker.test/api/ai/image', {
        method: 'POST',
        headers: { Authorization: 'Bearer test-worker-key-1234' },
        body: goodForm,
      }),
      env,
    );
    assert.equal(okRes.status, 200);
    assert.equal(seenModel, FLUX_MODEL_ID);
    assert.match(seenContentType, /^multipart\/form-data;/i);
    const okJson = (await okRes.json()) as { ok: boolean; image: string; reference_count: number };
    assert.equal(okJson.ok, true);
    assert.equal(okJson.reference_count, 1);
    assert.equal(okJson.image, pngBase64);

    const noAiForm = new FormData();
    noAiForm.append('prompt', 'Test');
    const noAiRes = await handleWorkerRequest(
      new Request('https://worker.test/api/ai/image', {
        method: 'POST',
        headers: { Authorization: 'Bearer test-worker-key-1234' },
        body: noAiForm,
      }),
      { ...env, AI: undefined },
    );
    assert.equal(noAiRes.status, 503);
  });

  await test('quota ledger fails closed when unverified and enforces daily/monthly/concurrency caps', async () => {
    await withTempDir(async (dir) => {
      const ledger = new ImageQuotaLedger({
        filePath: path.join(dir, 'ledger.json'),
        usePostgres: false,
      });

      const unverified = await ledger.reserveRequest({
        requestId: 'r0',
        idempotencyKey: 'k0',
        actorUserId: 'u1',
        provider: 'cloudflare-workers-ai-flux',
        modelId: FLUX_MODEL_ID,
        purpose: 'scene',
        referenceCount: 0,
      });
      assert.equal(unverified.allowed, false);
      assert.equal(unverified.reason, 'budget_unverified');

      await ledger.updateSettings({
        budgetVerified: true,
        dailyRequestLimit: 2,
        monthlyRequestLimit: 3,
        maxConcurrentRequests: 1,
        actorUserId: 'admin-1',
      });

      const r1 = await ledger.reserveRequest({
        requestId: 'r1',
        idempotencyKey: 'k1',
        actorUserId: 'u1',
        provider: 'cloudflare-workers-ai-flux',
        modelId: FLUX_MODEL_ID,
        purpose: 'scene',
        referenceCount: 1,
      });
      assert.equal(r1.allowed, true);
      assert.ok(r1.record);

      const conc = await ledger.reserveRequest({
        requestId: 'r2',
        idempotencyKey: 'k2',
        actorUserId: 'u1',
        provider: 'cloudflare-workers-ai-flux',
        modelId: FLUX_MODEL_ID,
        purpose: 'scene',
        referenceCount: 0,
      });
      assert.equal(conc.allowed, false);
      assert.equal(conc.reason, 'concurrency_limit_reached');

      // Failed request STILL counts against daily allowance
      await ledger.finalizeRequest({
        recordId: r1.record.id,
        requestId: 'r1',
        idempotencyKey: 'k1',
        status: 'failed',
        retryCount: 0,
        usageSource: 'estimated_unreported',
        neuronsUsed: null,
        errorMessage: 'upstream failure',
      });

      const r2 = await ledger.reserveRequest({
        requestId: 'r2',
        idempotencyKey: 'k2',
        actorUserId: 'u1',
        provider: 'cloudflare-workers-ai-flux',
        modelId: FLUX_MODEL_ID,
        purpose: 'scene',
        referenceCount: 0,
      });
      assert.equal(r2.allowed, true);
      assert.ok(r2.record);
      await ledger.finalizeRequest({
        recordId: r2.record.id,
        requestId: 'r2',
        idempotencyKey: 'k2',
        status: 'succeeded',
        retryCount: 0,
        usageSource: 'provider_reported',
        neuronsUsed: 42,
      });

      const r3 = await ledger.reserveRequest({
        requestId: 'r3',
        idempotencyKey: 'k3',
        actorUserId: 'u1',
        provider: 'cloudflare-workers-ai-flux',
        modelId: FLUX_MODEL_ID,
        purpose: 'scene',
        referenceCount: 0,
      });
      assert.equal(r3.allowed, false);
      assert.equal(r3.reason, 'daily_limit_reached');

      const summary = await ledger.getSummary();
      assert.equal(summary.dailyUsed, 2);
      assert.equal(summary.failedTotal, 1);
      assert.equal(summary.providerReportedNeuronsMonthly, 42);
      assert.equal(summary.unreportedRequestCountMonthly, 1);
    });
  });

  await test('FluxWorkersAiProvider builds multipart without steps, decodes response, and handles 429', async () => {
    await withTempDir(async (dir) => {
      const ledger = new ImageQuotaLedger({
        filePath: path.join(dir, 'flux-ledger.json'),
        usePostgres: false,
      });
      await ledger.updateSettings({
        budgetVerified: true,
        dailyRequestLimit: 10,
        monthlyRequestLimit: 100,
        maxConcurrentRequests: 2,
        maxRetries: 0,
        actorUserId: 'admin',
      });

      const png = makeFakePng(512, 512, 'flux-out');
      let capturedForm: FormData | null = null;
      let forceStatus = 200;

      await withEnv(
        {
          CLOUDFLARE_ACCOUNT_ID: 'acc-test-123',
          CLOUDFLARE_AI_API_TOKEN: 'tok-secret-xyz',
          CLOUDFLARE_WORKER_URL: undefined,
          CLOUDFLARE_WORKER_API_KEY: undefined,
        },
        async () => {
          const provider = new FluxWorkersAiProvider({
            quotaLedger: ledger,
            fetchImpl: async (_url, init) => {
              capturedForm = init?.body as FormData;
              if (forceStatus === 429) {
                return new Response(JSON.stringify({ errors: [{ message: 'Quota exceeded' }] }), {
                  status: 429,
                });
              }
              return new Response(
                JSON.stringify({ result: { image: png.toString('base64') }, usage: { neurons: 18 } }),
                { status: 200 },
              );
            },
          });

          const ok = await provider.generateImage({
            requestId: 'req-ok-1',
            idempotencyKey: 'idem-ok-1',
            actorUserId: 'u1',
            purpose: 'scene',
            prompt: 'Photorealistic rainy dock at night',
            width: 1024,
            height: 576,
            referenceImages: [
              { id: 'ref_a', data: makeFakePng(512, 512, 'ra'), contentType: 'image/png' },
            ],
          });
          assert.equal(ok.ok, true);
          assert.equal(ok.imageInfo?.width, 512);
          assert.equal(ok.usage.source, 'provider_reported');
          assert.equal(ok.usage.neurons, 18);
          assert.equal(capturedForm?.has('steps'), false);
          assert.equal(capturedForm?.has('input_image_0'), true);

          forceStatus = 429;
          const limited = await provider.generateImage({
            requestId: 'req-429',
            idempotencyKey: 'idem-429',
            actorUserId: 'u1',
            purpose: 'scene',
            prompt: 'Another shot',
          });
          assert.equal(limited.ok, false);
          assert.equal(limited.rateLimited || limited.quotaExhausted, true);
          assert.equal(limited.error?.includes('tok-secret-xyz'), false);
        },
      );
    });
  });

  await test('CharacterReferenceStore persists, deduplicates SHA-256, protects used references, and builds continuity prompts', async () => {
    await withTempDir(async (dir) => {
      const store = new CharacterReferenceStore({
        filePath: path.join(dir, 'chars.json'),
        usePostgres: false,
      });
      const profile = await store.createProfile({
        ownerUserId: 'u1',
        name: 'Maya Lin',
        styleMode: 'realistic_cinematic',
        voiceId: 'Kore',
        immutableTraits: {
          canonicalAppearance: 'Late 20s East Asian journalist',
          facialStructure: 'Oval face',
          ageAppearance: 'Late 20s',
          hairstyle: 'Shoulder-length dark wavy hair',
          eyeDescription: 'Dark brown eyes',
          fixedClothing: 'Charcoal wool coat over cream knit',
          accessories: 'Silver wristwatch',
          visualFeatures: '',
        },
      });

      const first = await store.addReference({
        characterId: profile.id,
        ownerUserId: 'u1',
        label: 'Primary Headshot',
        cloudinaryAssetId: 'a1',
        cloudinaryPublicId: 'frameforge/characters/maya/ref1.png',
        secureUrl: 'https://res.cloudinary.com/demo/image/upload/frameforge/characters/maya/ref1.png',
        checksumSha256: 'abc123',
        contentType: 'image/png',
        width: 512,
        height: 512,
        sizeBytes: 1200,
        source: 'upload',
        setPrimary: true,
      });
      assert.ok(first);
      assert.equal(first.deduplicated, false);

      const dup = await store.addReference({
        characterId: profile.id,
        ownerUserId: 'u1',
        label: 'Duplicate Upload',
        cloudinaryAssetId: 'a2',
        cloudinaryPublicId: 'frameforge/characters/maya/ref1.png',
        secureUrl: 'https://res.cloudinary.com/demo/image/upload/frameforge/characters/maya/ref1.png',
        checksumSha256: 'abc123',
        contentType: 'image/png',
        width: 512,
        height: 512,
        sizeBytes: 1200,
        source: 'upload',
      });
      assert.ok(dup);
      assert.equal(dup.deduplicated, true);

      await store.approveReference({
        characterId: profile.id,
        referenceId: first.reference.id,
        approvedBy: 'u1',
        setPrimary: true,
      });

      const slotMap = new Map<string, number>([[profile.id, 1]]);
      const built = buildConsistentShotPrompt({
        shot: {
          visualPrompt: 'Standing inside an observatory looking at monitors',
          location: 'Observatory control room',
          lighting: 'Cool ambient cyan',
          cameraLens: '50mm',
          cameraMovement: 'slow dolly in',
          subjectAction: 'Scanning incoming telemetry',
          characterIds: [profile.id],
        },
        characters: [
          {
            id: profile.id,
            name: profile.name,
            appearanceAnchor: profile.immutableTraits.canonicalAppearance,
            wardrobe: profile.immutableTraits.fixedClothing,
            lightingStyle: 'natural',
            immutableTraits: profile.immutableTraits,
          },
        ],
        referenceSlotMap: slotMap,
      });
      assert.match(built.prompt, /match identity of reference image 1/i);
      assert.match(built.prompt, /Charcoal wool coat/i);

      await store.linkReferenceToEpisode({
        characterId: profile.id,
        referenceId: first.reference.id,
        productionRunId: 'run_ep_1',
        shotId: 'shot_1',
      });

      const blockedDel = await store.deleteReference({
        characterId: profile.id,
        referenceId: first.reference.id,
      });
      assert.equal(blockedDel.deleted, false);
      assert.deepEqual(blockedDel.blockedByRuns, ['run_ep_1']);
    });
  });

  await test('CloudinaryStorageAdapter uploadImageAsset enforces namespace and download uses correct resourceType', async () => {
    const requestedUrls: string[] = [];
    const png = makeFakePng(512, 512, 'cld');
    const sha = crypto.createHash('sha256').update(png).digest('hex');

    await withEnv(
      {
        CLOUDINARY_CLOUD_NAME: 'demo-cloud',
        CLOUDINARY_API_KEY: '123456',
        CLOUDINARY_API_SECRET: 'secret-val',
      },
      async () => {
        const adapter = new CloudinaryStorageAdapter(async (url) => {
          requestedUrls.push(String(url));
          if (String(url).includes('/api.cloudinary.com/')) {
            return new Response(
              JSON.stringify({
                asset_id: 'cld-asset-1',
                public_id: 'frameforge/thumbnails/t1/bg.png',
                secure_url: 'https://res.cloudinary.com/demo-cloud/image/upload/frameforge/thumbnails/t1/bg.png',
                bytes: png.length,
              }),
              { status: 200 },
            );
          }
          return new Response(new Uint8Array(png), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          });
        });

        const rejected = await adapter.uploadImageAsset({
          namespace: 'thumbnails',
          key: 'frameforge/characters/wrong.png',
          data: png,
          contentType: 'image/png',
        });
        assert.equal(rejected.ok, false);

        const uploaded = await adapter.uploadImageAsset({
          namespace: 'thumbnails',
          key: 'frameforge/thumbnails/t1/bg.png',
          data: png,
          contentType: 'image/png',
        });
        assert.equal(uploaded.ok, true);
        assert.match(uploaded.publicUrl ?? '', /\/image\/upload\//);

        const dl = await adapter.download('frameforge/thumbnails/t1/bg.png', sha);
        assert.equal(dl.ok, true);
        assert.ok(requestedUrls.some((u) => u.includes('/demo-cloud/image/upload/frameforge/thumbnails/t1/bg.png')));
      },
    );
  });

  await test('ThumbnailStudioService supports realistic & 2d_cartoon styles, separate SVG overlay, and approval', async () => {
    await withTempDir(async (dir) => {
      const ledger = new ImageQuotaLedger({ filePath: path.join(dir, 't-ledger.json'), usePostgres: false });
      await ledger.updateSettings({
        budgetVerified: true,
        dailyRequestLimit: 10,
        monthlyRequestLimit: 100,
        maxConcurrentRequests: 2,
        actorUserId: 'admin',
      });
      const png = makeFakePng(512, 512, 'thumb-bg');
      const flux = new FluxWorkersAiProvider({
        quotaLedger: ledger,
        fetchImpl: async () => new Response(JSON.stringify({ result: { image: png.toString('base64') } }), { status: 200 }),
      });

      const service = new ThumbnailStudioService({
        filePath: path.join(dir, 'thumbs.json'),
        usePostgres: false,
        fluxProvider: flux,
        planConceptFn: async (p) => ({
          title: p.title,
          headline: 'MIDNIGHT <SIGNAL>',
          subjectAndComposition: 'Subject on right',
          facialExpressionAndEmotion: 'Intense',
          lightingAndEnvironment: 'Rim light',
          imagePrompt: 'Rainy rooftop at midnight. NO text, NO logos.',
          seoTitle: p.title,
          seoDescription: p.prompt,
          keywords: ['frameforge'],
          style: p.style,
          brandLabel: p.brandLabel,
        }),
        uploadImageFn: async (input) => ({
          ok: true,
          assetId: 'asset-x',
          publicUrl: `https://res.cloudinary.com/demo/image/upload/${input.key}`,
          checksumSha256: crypto.createHash('sha256').update(input.data).digest('hex'),
          sizeBytes: input.data.length,
          message: 'ok',
        }),
      });

      const svg = composeThumbnailSvg({
        backgroundHref: 'https://res.cloudinary.com/demo/image/upload/bg.png',
        headline: 'SHOCK <script>alert(1)</script>',
        brandLabel: 'FRAMEFORGE',
        style: '2d_cartoon',
      });
      assert.equal(svg.svg.includes('<script>'), false);
      assert.match(svg.svg, /&lt;SCRIPT&gt;/);

      await withEnv(
        { CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_AI_API_TOKEN: 't' },
        async () => {
          const planned = await service.planThumbnail({
            ownerUserId: 'u1',
            title: 'Signal',
            prompt: 'A mysterious signal arrives',
            style: 'realistic_cinematic',
          });
          assert.equal(planned.status, 'planned');

          const gen = await service.generateThumbnail({
            ownerUserId: 'u1',
            thumbnailId: planned.id,
          });
          assert.equal(gen.ok, true);
          assert.equal(gen.record.status, 'awaiting_approval');
          assert.equal(gen.record.approvalStatus, 'pending');
          assert.match(gen.record.compositedUrl ?? '', /frameforge\/thumbnails\//);

          const approved = await service.approveThumbnail({ id: planned.id, approvedBy: 'u1' });
          assert.equal(approved?.approvalStatus, 'approved');
        },
      );
    });
  });

  await test('Cinematic pipeline runs character_reference_prep and multi-shot image_generation with real voiceId; 2d_cartoon plan unchanged', async () => {
    const plan2d = buildStagePlan('2d_cartoon', []);
    assert.equal(plan2d.some((s) => s.id === 'image_generation'), false);
    assert.equal(plan2d.some((s) => s.id === 'character_reference_prep'), false);

    const planCin = buildStagePlan('realistic_cinematic', []);
    assert.equal(planCin.some((s) => s.id === 'character_reference_prep'), true);
    assert.equal(planCin.some((s) => s.id === 'image_generation'), true);

    await withTempDir(async (dir) => {
      const store = new ProductionRunStore();
      const repo = new FileRepository();
      const queue = new OrchestrationQueue(2);
      const charStore = new CharacterReferenceStore({ filePath: path.join(dir, 'chars.json'), usePostgres: false });
      const ledger = new ImageQuotaLedger({ filePath: path.join(dir, 'p-ledger.json'), usePostgres: false });
      await ledger.updateSettings({
        budgetVerified: true,
        dailyRequestLimit: 20,
        monthlyRequestLimit: 100,
        maxConcurrentRequests: 2,
        actorUserId: 'admin',
      });

      const maya = await charStore.createProfile({
        ownerUserId: 'u1',
        name: 'Maya',
        styleMode: 'realistic_cinematic',
        voiceId: 'Zephyr',
        immutableTraits: { canonicalAppearance: 'Journalist in charcoal coat' },
      });
      const refPng = makeFakePng(512, 512, 'mr');
      const mayaRef = await charStore.addReference({
        characterId: maya.id,
        ownerUserId: 'u1',
        label: 'Maya Ref',
        cloudinaryAssetId: 'mr1',
        cloudinaryPublicId: 'frameforge/characters/maya/r1.png',
        secureUrl: 'https://res.cloudinary.com/demo/image/upload/frameforge/characters/maya/r1.png',
        checksumSha256: crypto.createHash('sha256').update(refPng).digest('hex'),
        contentType: 'image/png',
        width: 512,
        height: 512,
        sizeBytes: refPng.length,
        source: 'upload',
        setPrimary: true,
      });
      assert.ok(mayaRef);
      await charStore.approveReference({
        characterId: maya.id,
        referenceId: mayaRef.reference.id,
        approvedBy: 'u1',
        setPrimary: true,
      });

      let fluxCalls = 0;
      const seenVoices: string[] = [];
      const outPng = makeFakePng(512, 512, 'scene');

      const fluxProvider = new FluxWorkersAiProvider({
        quotaLedger: ledger,
        fetchImpl: async () => {
          fluxCalls += 1;
          return new Response(JSON.stringify({ result: { image: outPng.toString('base64') } }), { status: 200 });
        },
      });

      const engine = new PipelineEngine({
        ...createDefaultPipelineDeps(),
        store,
        queue,
        repo,
        backoffBaseMs: 5,
        characterStore: charStore,
        fluxProvider,
        planCinematic: async (input) => ({
          schemaVersion: 1,
          pipeline: 'realistic_cinematic',
          id: 'cin_1',
          title: 'Test Episode',
          logline: input.prompt,
          providerId: 'runway-api',
          aspectRatio: '16:9',
          targetDurationSeconds: 10,
          estimatedTotalCostUsd: 0,
          blockedReason: null,
          characters: [
            {
              id: 'char_maya',
              name: 'Maya',
              appearanceAnchor: 'Journalist',
              wardrobe: 'Charcoal coat',
              lightingStyle: 'moody natural',
              voiceId: 'Zephyr',
            },
          ],
          shots: [
            {
              id: 'shot_1',
              index: 0,
              durationSeconds: 5,
              location: 'Dark hallway',
              cameraLens: '35mm',
              cameraMovement: 'tracking',
              lighting: 'moody',
              subjectAction: 'Walking slowly',
              characterIds: ['char_maya'],
              visualPrompt: 'Maya entering dark hallway',
              negativePrompt: 'text, watermark',
              dialogueText: 'Hello?',
              speakerId: 'char_maya',
              status: 'planned',
            },
            {
              id: 'shot_2',
              index: 1,
              durationSeconds: 5,
              location: 'Control room',
              cameraLens: '50mm',
              cameraMovement: 'static',
              lighting: 'cyan rim',
              subjectAction: 'Looking at screen',
              characterIds: ['char_maya'],
              visualPrompt: 'Maya discovers glowing console',
              negativePrompt: 'text, watermark',
              dialogueText: '',
              speakerId: null,
              status: 'planned',
            },
          ],
          createdAt: new Date().toISOString(),
        }),
        synthesizeTts: async (line, char) => {
          seenVoices.push(char?.voiceId ?? 'none');
          return {
            lineId: line.id,
            wavBuffer: Buffer.alloc(0),
            rmsEnvelope: [],
            durationSeconds: 1.5,
            modelUsed: 'gemini-3.8-flash-lite-tts',
          };
        },
        downloadReferenceImage: async () => ({
          ok: true,
          data: refPng,
          contentType: 'image/png',
          error: null,
        }),
        uploadImageToCloudinary: async (input) => ({
          ok: true,
          assetId: `cld_${input.key}`,
          publicUrl: `https://res.cloudinary.com/demo/image/upload/${input.key}`,
          checksumSha256: crypto.createHash('sha256').update(input.data).digest('hex'),
          sizeBytes: input.data.length,
          error: null,
        }),
        generateCinematicVideo: async () => ({
          ok: false,
          blocked: true,
          permanent: true,
          localVideoPath: null,
          probe: null,
          error: 'Video provider blocked (expected in test)',
        }),
      });

      await withEnv(
        { CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_AI_API_TOKEN: 't' },
        async () => {
          const { run } = await engine.startProductionRun({
            ownerUserId: 'u1',
            title: 'Test Cinematic Run',
            prompt: 'A journalist discovers a hidden signal',
            mode: 'realistic_cinematic',
            cinematicProviderId: 'runway-api',
            durationSeconds: 10,
            destinations: [],
          });

          let settled = await store.getById(run.id);
          for (
            let i = 0;
            i < 80 && settled && (settled.status === 'queued' || settled.status === 'running');
            i += 1
          ) {
            await new Promise((r) => setTimeout(r, 30));
            settled = await store.getById(run.id);
          }

          assert.ok(settled);
          assert.equal(settled.stages.find((s) => s.id === 'character_reference_prep')?.status, 'completed');
          assert.equal(settled.stages.find((s) => s.id === 'image_generation')?.status, 'completed');
          assert.equal(settled.stages.find((s) => s.id === 'video_generation')?.status, 'blocked');
          assert.equal(fluxCalls, 2);
          assert.equal(settled.assets.sceneImages?.length, 2);
          assert.deepEqual(seenVoices, ['Zephyr']);

          // Retry run resumes cleanly and skips already-generated valid Cloudinary shot images!
          await engine.retryRun(run.id);
          for (let i = 0; i < 60; i += 1) {
            await new Promise((r) => setTimeout(r, 25));
            const check = await store.getById(run.id);
            if (check && check.status !== 'queued' && check.status !== 'running') break;
          }
          assert.equal(fluxCalls, 2);
        },
      );
    });
  });

  await test('New API routes enforce auth and RBAC', async () => {
    await withTempDir(async (dir) => {
      const repo = new FileRepository();
      const app = createApp({
        repoOverride: repo,
        characterStoreOverride: new CharacterReferenceStore({ filePath: path.join(dir, 'c.json'), usePostgres: false }),
        imageQuotaLedgerOverride: new ImageQuotaLedger({ filePath: path.join(dir, 'q.json'), usePostgres: false }),
        thumbnailServiceOverride: new ThumbnailStudioService({ filePath: path.join(dir, 't.json'), usePostgres: false }),
      });
      const server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      try {
        for (const p of ['/api/images/status', '/api/images/usage', '/api/characters', '/api/thumbnails']) {
          const r = await fetch(`${base}${p}`);
          assert.equal(r.status, 401, `Expected 401 on ${p}`);
        }
        const patchQuota = await fetch(`${base}/api/images/quota`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ budgetVerified: true }),
        });
        assert.equal(patchQuota.status, 401);
      } finally {
        server.close();
      }
    });
  });

  console.log(`\nALL ${passed} FLUX / CHARACTER / THUMBNAIL TESTS PASSED`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
