import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  buildManualArtworkSpecTemplate,
  hasVerifiedLocalManualCharacterPack,
  hasVerifiedManualPropAsset,
  importManualCharacterPackToCache,
  inspectManualCharacterPackStatus,
  resolveVerifiedManualCharacterAssetPath,
  saveSingleManualCharacterAsset,
  validateAndImportManualPropAsset,
  validateManualCharacterPack,
} from '../server/engines/cartoon2d/artwork/manualCharacterPackImporter.ts';
import { getPropAssetPath } from '../server/engines/cartoon2d/environments/propLibrary.ts';
import {
  ALL_CHARACTER_EXPRESSIONS,
  ALL_MOUTH_VISEMES,
  CHARACTER_BODY_PARTS,
} from '../server/engines/cartoon2d/rigs/rig-v2/characterRigSchema.ts';
import { CartoonAssetPipeline } from '../server/engines/cartoon2d/assetPipeline.ts';
import { CloudflareLeonardoArtworkProvider } from '../server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts';
import { WorkersAiNeuronBudget } from '../server/engines/images/workersAiNeuronBudget.ts';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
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

function makeTestPng(width: number, height: number, transparentCorner = true): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4);
    for (let x = 0; x < width; x++) {
      row[1 + x * 4] = 90;
      row[2 + x * 4] = 150;
      row[3 + x * 4] = 210;
      row[4 + x * 4] = transparentCorner && x === 0 && y === 0 ? 0 : 255;
    }
    rows.push(row);
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), pngChunk('IEND', Buffer.alloc(0))]);
}

const TRANSPARENT_PNG = makeTestPng(32, 32, true);
const OPAQUE_PNG = makeTestPng(32, 32, false);

const SAMPLE_CHARACTER: any = {
  id: 'mina',
  name: 'Mina',
  role: 'protagonist',
  description: 'Energetic Bangladeshi village girl in blue salwar kameez',
  personality: 'Curious and kind',
  voiceId: 'Kore',
  voiceStyle: 'Warm young female voice',
  heightScale: 1,
  buildScale: 1,
  rigVersion: 'synfig-rig-v2',
  palette: {
    skinHex: '#D8A27A',
    hairHex: '#1E1A18',
    shirtHex: '#2563EB',
    pantsHex: '#1E3A8A',
    accentHex: '#F59E0B',
  },
};

function writeAllAssets(packDir: string, spec: ReturnType<typeof buildManualArtworkSpecTemplate>, pngBytes: Buffer) {
  const write = (rel: string) => {
    const full = path.join(packDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, pngBytes);
  };
  write(spec.files.fullBodyReference);
  for (const part of CHARACTER_BODY_PARTS) write(spec.files.parts[part]!);
  for (const [view, viewMap] of Object.entries(spec.files.views)) {
    for (const part of CHARACTER_BODY_PARTS) write(viewMap![part]!);
    void view;
  }
  for (const expr of ALL_CHARACTER_EXPRESSIONS) {
    for (const layer of ['eyebrows', 'eyelids', 'mouth'] as const) {
      write(spec.files.expressions[expr]![layer]!);
    }
  }
  for (const viseme of ALL_MOUTH_VISEMES) write(spec.files.visemes[viseme]!);
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-manual-pack-'));
  const packDir = path.join(tmpDir, 'pack');
  const cacheDir = path.join(tmpDir, 'cache');
  const prevStrict = process.env.REQUIRE_AI_RASTER_ARTWORK;
  process.env.REQUIRE_AI_RASTER_ARTWORK = 'true';

  try {
    // 1. Spec template covers 26 parts, 9 expressions x 3 layers, 8 visemes, 4 views
    const spec = buildManualArtworkSpecTemplate(SAMPLE_CHARACTER, {
      originType: 'manual_artist_png',
      originTool: 'krita-artist-export',
      requiredViews: ['front', 'three_quarter'],
    });
    assert.equal(Object.keys(spec.files.parts).length, 26);
    assert.equal(Object.keys(spec.files.expressions).length, 9);
    assert.equal(Object.keys(spec.files.visemes).length, 8);
    assert.equal(spec.costUsd, 0);
    assert.equal(spec.licenseConfirmed, false);

    // 2. Rejects unconfirmed license, opaque PNGs, and SVG disguised as PNG
    writeAllAssets(packDir, spec, TRANSPARENT_PNG);
    fs.writeFileSync(path.join(packDir, 'full-body-reference.png'), OPAQUE_PNG);
    fs.writeFileSync(path.join(packDir, 'parts/head.png'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    fs.writeFileSync(path.join(packDir, 'character-pack.json'), JSON.stringify(spec, null, 2));

    const badVal = validateManualCharacterPack(packDir, SAMPLE_CHARACTER, {
      requiredViews: ['front', 'three_quarter'],
    });
    assert.equal(badVal.ok, false);
    assert.ok(badVal.errors.some((e) => /licenseConfirmed/i.test(e)));
    assert.ok(badVal.errors.some((e) => /Opaque background rejected/i.test(e)));
    assert.ok(badVal.errors.some((e) => /SVG markup disguised as PNG/i.test(e)));

    // 3. Rejects mismatched characterIdentityKey
    fs.writeFileSync(path.join(packDir, 'full-body-reference.png'), TRANSPARENT_PNG);
    fs.writeFileSync(path.join(packDir, 'parts/head.png'), TRANSPARENT_PNG);
    const wrongIdSpec = { ...spec, licenseConfirmed: true, characterIdentityKey: 'deadbeef' };
    fs.writeFileSync(path.join(packDir, 'character-pack.json'), JSON.stringify(wrongIdSpec, null, 2));
    assert.equal(validateManualCharacterPack(packDir, SAMPLE_CHARACTER).ok, false);

    // 4. Rejects partial pack by default (missing visemes)
    fs.unlinkSync(path.join(packDir, 'face/viseme-oo.png'));
    const validMetaSpec = { ...spec, licenseConfirmed: true, licenseNote: 'Original artist artwork' };
    fs.writeFileSync(path.join(packDir, 'character-pack.json'), JSON.stringify(validMetaSpec, null, 2));
    assert.throws(
      () =>
        importManualCharacterPackToCache({
          packDir,
          cacheRootDir: cacheDir,
          character: SAMPLE_CHARACTER,
          requiredViews: ['front', 'three_quarter'],
        }),
      /missingVisemes=1/,
    );

    // 5. Complete valid pack imports cleanly and passes CartoonAssetPipeline strict mode with NO HTTPS URL required
    fs.writeFileSync(path.join(packDir, 'face/viseme-oo.png'), TRANSPARENT_PNG);
    const imported = importManualCharacterPackToCache({
      packDir,
      cacheRootDir: cacheDir,
      character: SAMPLE_CHARACTER,
      requiredViews: ['front', 'three_quarter'],
    });
    assert.equal(imported.validation.ok, true);
    assert.ok(imported.importedCount > 60);
    assert.ok(hasVerifiedLocalManualCharacterPack(imported.characterDir, SAMPLE_CHARACTER));

    // Provenance must bind every imported transparent PNG, not just the master
    // reference. Replacing any part after import invalidates the pack.
    const importedFullBodyPath = path.join(imported.characterDir, 'full-body-reference.png');
    const originalFullBodyBytes = fs.readFileSync(importedFullBodyPath);
    fs.writeFileSync(importedFullBodyPath, OPAQUE_PNG);
    assert.equal(
      hasVerifiedLocalManualCharacterPack(imported.characterDir, SAMPLE_CHARACTER),
      false,
      'modified full-body reference must invalidate provenance',
    );
    fs.writeFileSync(importedFullBodyPath, originalFullBodyBytes);

    const importedHeadPath = path.join(imported.characterDir, 'parts/head.png');
    const originalHeadBytes = fs.readFileSync(importedHeadPath);
    fs.writeFileSync(importedHeadPath, OPAQUE_PNG);
    assert.equal(
      hasVerifiedLocalManualCharacterPack(imported.characterDir, SAMPLE_CHARACTER),
      false,
      'modified body part must invalidate provenance even when the master reference is unchanged',
    );
    fs.writeFileSync(importedHeadPath, originalHeadBytes);
    assert.equal(hasVerifiedLocalManualCharacterPack(imported.characterDir, SAMPLE_CHARACTER), true);

    let cfCalls = 0;
    const budget = new WorkersAiNeuronBudget({
      filePath: path.join(tmpDir, 'neurons.json'),
      env: {},
      includeExternalFluxLedger: false,
    });
    const pipeline = new CartoonAssetPipeline({
      cacheRootDir: cacheDir,
      syncCloudinary: false,
      enableOptionalFlux: false,
      cloudflareLeonardoProvider: new CloudflareLeonardoArtworkProvider({
        env: {
          CLOUDFLARE_ACCOUNT_ID: 'acct-manual-test',
          CLOUDFLARE_AI_API_TOKEN: 'cf-manual-token-test',
          CLOUDFLARE_AI_ENABLE: 'true',
          CLOUDFLARE_AI_ZERO_COST_CONFIRMED: 'true',
        },
        neuronBudget: budget,
        fetchImpl: async () => {
          cfCalls += 1;
          return new Response(new Uint8Array(OPAQUE_PNG), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          });
        },
      }),
    });

    const manifest: any = {
      id: 'ep-manual-intake-test',
      title: 'Manual Pack Strict Test',
      width: 1280,
      height: 720,
      fps: 24,
      characters: [SAMPLE_CHARACTER],
      animals: [],
      scenes: [
        {
          id: 'scene-1',
          title: 'Village Path',
          backgroundDescription: 'Green village path morning',
          actionSummary: 'Mina smiles',
          characters: [{ characterId: 'mina', view: 'front', expression: 'happy', positionX: 0, facing: 'right', action: 'talk' }],
          environmentSpec: { environmentType: 'village_river', timeOfDay: 'morning', weather: 'none', props: [] },
        },
      ],
    };

    const result = await pipeline.prepareEpisodeAssets(manifest);
    assert.equal(result.ok, true);
    assert.equal(cfCalls, 1, 'Cloudflare used ONLY for opaque environment background; 0 calls for character');
    assert.ok(manifest.characters[0].rigAssetPack?.visemes?.oo?.endsWith('viseme-oo.png'));
    assert.ok(manifest.characters[0].rigAssetPack?.expressions?.happy?.mouth?.endsWith('expression-happy-mouth.png'));

    // 6. Inspect pack status & single-slot mobile upload + preview confinement
    const statusAfterImport = inspectManualCharacterPackStatus(cacheDir, SAMPLE_CHARACTER, {
      requiredViews: ['front'],
    });
    assert.equal(statusAfterImport.readyForStrictRasterRender, true);
    assert.equal(statusAfterImport.summary.partsReady, 26);
    assert.equal(statusAfterImport.summary.visemesReady, 8);
    assert.equal(statusAfterImport.summary.expressionsReady, 9 * 3);

    const previewPath = resolveVerifiedManualCharacterAssetPath(cacheDir, SAMPLE_CHARACTER, 'visemes.oo');
    assert.ok(previewPath && fs.existsSync(previewPath));
    assert.equal(resolveVerifiedManualCharacterAssetPath(cacheDir, SAMPLE_CHARACTER, 'parts/../../etc/passwd'), null);

    // Reject single-slot upload with opaque PNG, unconfirmed license, or non-zero cost
    assert.throws(() =>
      saveSingleManualCharacterAsset({
        cacheRootDir: cacheDir,
        character: SAMPLE_CHARACTER,
        slot: 'parts.head',
        pngBuffer: OPAQUE_PNG,
        originType: 'manual_artist_png',
        originTool: 'Krita',
        licenseNote: 'Artist owned',
        licenseConfirmed: true,
        costUsd: 0,
      }), /Opaque PNG/);
    assert.throws(() =>
      saveSingleManualCharacterAsset({
        cacheRootDir: cacheDir,
        character: SAMPLE_CHARACTER,
        slot: 'parts.head',
        pngBuffer: TRANSPARENT_PNG,
        originType: 'manual_artist_png',
        originTool: 'Krita',
        licenseNote: 'Artist owned',
        licenseConfirmed: false,
        costUsd: 0,
      }), /licenseConfirmed/);

    const uploadedSingle = saveSingleManualCharacterAsset({
      cacheRootDir: cacheDir,
      character: SAMPLE_CHARACTER,
      slot: 'parts.head',
      pngBuffer: TRANSPARENT_PNG,
      originType: 'manual_artist_png',
      originTool: 'Krita',
      licenseNote: 'Original artist artwork',
      licenseConfirmed: true,
      costUsd: 0,
    });
    assert.equal(uploadedSingle.destRelativePath, 'parts/head.png');
    assert.ok(uploadedSingle.sha256.length === 64);

    // 7. Verified manual transparent prop import + strict-mode CartoonAssetPipeline reuse
    const propTarget = getPropAssetPath({
      prop: { id: 'p-chair', kind: 'chair', positionX: 0, positionY: 0, scale: 1, zOrder: 1, interactionType: 'background' } as any,
      cacheRootDir: cacheDir,
    });
    assert.throws(() =>
      validateAndImportManualPropAsset({
        targetSvgOrPngPath: propTarget,
        propKind: 'chair',
        pngBuffer: OPAQUE_PNG,
        originType: 'manual_artist_png',
        originTool: 'Krita',
        licenseNote: 'Artist owned',
        licenseConfirmed: true,
        costUsd: 0,
        cacheRootDir: cacheDir,
      }), /Opaque prop PNG/);

    const propProv = validateAndImportManualPropAsset({
      targetSvgOrPngPath: propTarget,
      propKind: 'chair',
      pngBuffer: TRANSPARENT_PNG,
      originType: 'manual_artist_png',
      originTool: 'Krita',
      licenseNote: 'Original artist artwork',
      licenseConfirmed: true,
      costUsd: 0,
      cacheRootDir: cacheDir,
    });
    assert.equal(propProv.costUsd, 0);
    assert.equal(hasVerifiedManualPropAsset(propTarget), true);

    const manifestWithProp: any = {
      id: 'ep-manual-prop-test',
      title: 'Manual Prop Strict Test',
      width: 1280,
      height: 720,
      fps: 24,
      characters: [SAMPLE_CHARACTER],
      animals: [],
      scenes: [
        {
          id: 'scene-1',
          title: 'Village Path',
          backgroundDescription: 'Green village path morning',
          actionSummary: 'Mina smiles',
          characters: [{ characterId: 'mina', view: 'front', expression: 'happy', positionX: 0, facing: 'right', action: 'talk' }],
          environmentSpec: {
            environmentType: 'village_river',
            timeOfDay: 'morning',
            weather: 'none',
            props: [{ id: 'p-chair', kind: 'chair', positionX: 0, positionY: 0, scale: 1, zOrder: 1, interactionType: 'background' }],
          },
        },
      ],
    };
    const propResult = await pipeline.prepareEpisodeAssets(manifestWithProp);
    assert.equal(propResult.ok, true);
    assert.equal(propResult.propsCacheHits, 1);
    assert.equal(propResult.propsGeneratedCount, 0);
    assert.equal(cfCalls, 1, 'Environment background reused from cache; prop reused from verified manual PNG');

    console.log('PASS: Manual transparent-PNG character & prop importers validate strictly, support single-slot mobile upload & preview confinement, reject fake/opaque/mismatched assets, and run end-to-end in CartoonAssetPipeline strict mode with zero external conditioning URL required.');
  } finally {
    if (prevStrict === undefined) delete process.env.REQUIRE_AI_RASTER_ARTWORK;
    else process.env.REQUIRE_AI_RASTER_ARTWORK = prevStrict;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
