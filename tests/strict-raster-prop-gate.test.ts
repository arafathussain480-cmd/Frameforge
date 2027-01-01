import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const sourcePath = path.join(process.cwd(), 'server/engines/cartoon2d/assetPipeline.ts');
const source = fs.readFileSync(sourcePath, 'utf8');
const start = source.indexOf('const strictRaster = process.env.REQUIRE_AI_RASTER_ARTWORK');
assert.notEqual(start, -1, 'Strict raster prop branch must be explicit');
const end = source.indexOf('if (strictRaster)', start);
assert.notEqual(end, -1, 'Strict raster prop branch must be used');
const setup = source.slice(start, end);
assert.match(setup, /strictRaster\s*\?\s*\{[^}]*getPropAnchor/s,
  'Strict raster mode must use prop anchors without materializing SVG artwork');
assert.match(setup, /:\s*materializePropAsset\(/,
  'Legacy SVG materialization must be confined to non-strict mode');
assert.ok(setup.indexOf('strictRaster ?') < setup.indexOf('materializePropAsset('),
  'Strict branch must be selected before any SVG materialization');

const strictBranchEnd = source.indexOf('} else {\n          finalPropPath = rasterizeSvgAsset(materialized.filePath', end);
assert.notEqual(strictBranchEnd, -1, 'Legacy SVG rasterization must remain in non-strict branch');
const strictBranch = source.slice(end, strictBranchEnd);
assert.match(strictBranch, /Required transparent PNG prop artwork is unavailable/,
  'Missing transparent PNG prop artwork must fail closed');
assert.match(strictBranch, /hasTransparentPngPixels/,
  'Generated and restored props must require transparent PNG validation');
assert.match(strictBranch, /kind:\s*'story_prop'/,
  'Generated prop artwork must use the story_prop library kind');
console.log('PASS: strict AI prop mode never materializes SVG placeholders, requires transparent PNG artwork, and preserves fail-closed behavior.');
