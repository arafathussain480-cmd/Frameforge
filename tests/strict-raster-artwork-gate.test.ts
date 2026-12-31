import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CartoonAssetPipeline } from '../server/engines/cartoon2d/assetPipeline.ts';

async function main() {
  const previous = process.env.REQUIRE_HOSTED_RASTER_ARTWORK;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'frameforge-strict-raster-gate-'));
  process.env.REQUIRE_HOSTED_RASTER_ARTWORK = 'true';
  try {
    const pipeline = new CartoonAssetPipeline({
      cacheRootDir: path.join(tmp, 'cache'),
      syncCloudinary: false,
      enableOptionalFlux: false,
      requireRasterized: true,
    });

    const episode = {
      schemaVersion: 1,
      id: 'strict-raster-gate',
      title: 'Strict raster gate',
      synopsis: 'Verify that missing AI artwork pauses production.',
      genre: 'family',
      audience: 'general',
      language: 'bn-BD',
      fps: 24,
      width: 1280,
      height: 720,
      targetDurationSeconds: 3,
      totalPlannedDurationSeconds: 3,
      characters: [],
      scenes: [{
        id: 'strict-environment-scene',
        index: 1,
        title: 'Village morning',
        durationSeconds: 3,
        backgroundPreset: 'sunny_park',
        backgroundDescription: 'A detailed Bangladeshi village environment',
        timeOfDay: 'morning',
        cameraMove: 'static',
        transitionOut: 'cut',
        transitionDurationSeconds: 0,
        characters: [],
        dialogue: [],
        musicCues: [],
        actionSummary: 'Establish the village setting',
        environmentSpec: { kind: 'outdoor', environmentType: 'village', weather: 'none', props: [] },
      }],
      storyArc: { hook: 'h', setup: 's', conflict: 'c', climax: 'c', resolution: 'r' },
      engine: 'synfig',
      createdAt: new Date().toISOString(),
    } as any;

    await assert.rejects(
      () => pipeline.prepareEpisodeAssets(episode),
      /Hosted raster environment artwork is unavailable/,
      'Strict mode must stop when hosted raster environment artwork is unavailable',
    );

    assert.equal(
      fs.existsSync(path.join(tmp, 'cache', 'environments', 'village')),
      false,
      'Strict mode must not materialize procedural SVG environment planes as a fallback',
    );
    console.log('PASS: strict raster mode fails closed when hosted raster environment artwork is unavailable; no procedural environment fallback is materialized.');
  } finally {
    if (previous === undefined) delete process.env.REQUIRE_HOSTED_RASTER_ARTWORK;
    else process.env.REQUIRE_HOSTED_RASTER_ARTWORK = previous;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('Strict raster artwork gate test FAILED:', error);
  process.exit(1);
});
