import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateCartoonProductionReadiness } from '../server/engines/cartoon2d/artwork/productionReadiness.ts';
import { CloudflareLeonardoArtworkProvider } from '../server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts';
import { CartoonAssetPipeline } from '../server/engines/cartoon2d/assetPipeline.ts';
import { WorkersAiNeuronBudget } from '../server/engines/images/workersAiNeuronBudget.ts';

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-readiness-'));
  const prevStrict = process.env.REQUIRE_SDXL_ARTWORK;
  process.env.REQUIRE_SDXL_ARTWORK = 'true';

  try {
    const budget = new WorkersAiNeuronBudget({
      filePath: path.join(tmpDir, 'neurons.json'),
      env: {},
      includeExternalFluxLedger: false,
    });
    const budgetStatus = await budget.getDailyStatus();

    const cfEnv = {
      CLOUDFLARE_ACCOUNT_ID: 'acct-readiness-test',
      CLOUDFLARE_AI_API_TOKEN: 'cf-token-readiness-test',
      CLOUDFLARE_AI_ENABLE: 'true',
      CLOUDFLARE_AI_ZERO_COST_CONFIRMED: 'true',
    } as NodeJS.ProcessEnv;

    let fetchCalls = 0;
    const cfProvider = new CloudflareLeonardoArtworkProvider({
      env: cfEnv,
      neuronBudget: budget,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error('fetch must NEVER be called when pre-flight fails closed');
      },
    });

    const fullBlockedEpisode: any = {
      id: 'ep-blocked-test',
      title: 'Blocked Village Story',
      width: 1280,
      height: 720,
      fps: 24,
      characters: [{ id: 'char-mina', name: 'Mina' }],
      animals: [{ id: 'dog-1', species: 'dog' }],
      scenes: [
        {
          id: 'scene-1',
          title: 'Village Courtyard',
          backgroundDescription: 'Bangladeshi village home',
          actionSummary: 'Mina talks',
          characters: [],
          environmentSpec: {
            environmentType: 'village_courtyard',
            timeOfDay: 'morning',
            weather: 'none',
            props: [{ id: 'prop-chair', kind: 'chair' }],
          },
        },
      ],
    };

    // 1. Readiness report exposes every blocker clearly without live API calls
    const report = evaluateCartoonProductionReadiness(fullBlockedEpisode, {
      strictModeEnabled: true,
      cloudflareLeonardoConfig: cfProvider.getConfiguration(),
      sdxlWorkerConfigured: false,
      neuronBudgetStatus: budgetStatus,
    });
    assert.equal(report.readyForStrictRasterRender, false);
    assert.equal(report.defaultRigVersion, 'synfig-rig-v1');
    assert.equal(report.requiredCounts.bodyPartsPerCharacter, 26);
    assert.equal(report.requiredCounts.expressionsPerCharacter, 9);
    assert.equal(report.requiredCounts.visemesPerCharacter, 8);
    assert.equal(report.providers.cloudflareLeonardo.eligibleForOpaqueEnvironments, true);
    assert.equal(report.providers.cloudflareLeonardo.supportsTransparency, false);
    assert.equal(report.providers.cloudflareLeonardo.supportsReferenceConditioning, false);
    assert.equal(report.providers.geminiImage.eligible, false);
    assert.equal(report.providers.fluxCartoon.enabled, false);
    assert.ok(report.blockers.some((b) => b.category === 'characters'));
    assert.ok(report.blockers.some((b) => b.category === 'expressions_visemes'));
    assert.ok(report.blockers.some((b) => b.category === 'props'));
    assert.ok(report.blockers.some((b) => b.category === 'animals'));
    assert.equal(fetchCalls, 0);

    // 2. prepareEpisodeAssets fails closed on uncached props BEFORE spending env Neurons
    const propBlockedEpisode: any = {
      id: 'ep-prop-preflight',
      title: 'Prop Preflight',
      width: 1280,
      height: 720,
      fps: 24,
      characters: [],
      animals: [],
      scenes: fullBlockedEpisode.scenes,
    };
    const pipeline = new CartoonAssetPipeline({
      cacheRootDir: tmpDir,
      syncCloudinary: false,
      enableOptionalFlux: false,
      cloudflareLeonardoProvider: cfProvider,
    });
    assert.equal(pipeline.evaluateReadiness(propBlockedEpisode).readyForStrictRasterRender, false);
    await assert.rejects(
      () => pipeline.prepareEpisodeAssets(propBlockedEpisode),
      /stopped before spending Neurons on environment backgrounds/i,
    );
    assert.equal(fetchCalls, 0, 'zero Cloudflare HTTP calls when uncached props block strict render');

    // 3. prepareEpisodeAssets fails closed on procedural SVG animals BEFORE spending env Neurons
    const animalBlockedEpisode: any = {
      id: 'ep-animal-preflight',
      title: 'Animal Preflight',
      width: 1280,
      height: 720,
      fps: 24,
      characters: [],
      animals: [{ id: 'cat-1', species: 'cat' }],
      scenes: [
        {
          id: 'scene-2',
          title: 'River Path',
          backgroundDescription: 'Green riverbank',
          actionSummary: 'Walks',
          characters: [],
          environmentSpec: { environmentType: 'village_river', timeOfDay: 'day', weather: 'none', props: [] },
        },
      ],
    };
    await assert.rejects(
      () => pipeline.prepareEpisodeAssets(animalBlockedEpisode),
      /refuses procedural SVG animal packs/i,
    );
    assert.equal(fetchCalls, 0, 'zero Cloudflare HTTP calls when animals block strict render');
    assert.equal((await budget.getDailyStatus()).totalAccountedNeurons, 0);

    // 4. REQUIRE_AI_RASTER_ARTWORK=true alone (without REQUIRE_SDXL_ARTWORK) must also fail closed
    delete process.env.REQUIRE_SDXL_ARTWORK;
    const prevAiStrict = process.env.REQUIRE_AI_RASTER_ARTWORK;
    process.env.REQUIRE_AI_RASTER_ARTWORK = 'true';
    try {
      await assert.rejects(
        () => pipeline.prepareEpisodeAssets(propBlockedEpisode),
        /stopped before spending Neurons on environment backgrounds/i,
      );
      assert.equal(fetchCalls, 0, 'REQUIRE_AI_RASTER_ARTWORK=true alone must stop before fetch');
    } finally {
      if (prevAiStrict === undefined) delete process.env.REQUIRE_AI_RASTER_ARTWORK;
      else process.env.REQUIRE_AI_RASTER_ARTWORK = prevAiStrict;
    }

    console.log('PASS: Production readiness evaluator, synfig-rig-v1 default, 9 expressions, 26 rig parts, 8 visemes, and unified strict pre-flight guards pass with 0 Neurons spent.');
  } finally {
    if (prevStrict === undefined) delete process.env.REQUIRE_SDXL_ARTWORK;
    else process.env.REQUIRE_SDXL_ARTWORK = prevStrict;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
