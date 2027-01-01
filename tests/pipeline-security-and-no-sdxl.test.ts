import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildManifestWithSignedAssets,
  createManifestAccessToken,
  redactSecretsFromText,
} from '../server/orchestration/remoteRender.ts';
import { reportProgressRemoteSafe, type EpisodeProgressRecord } from '../server/engines/cartoon2d/episodeProgress.ts';

async function main() {
  const root = process.cwd();

  // 1. Deleted SDXL infrastructure must not exist.
  const removedPaths = [
    'server/engines/cartoon2d/artwork/sdxlArtworkProvider.ts',
    'worker/sdxl_worker/app.py',
    'worker/sdxl_worker/requirements.txt',
    'scripts/verify-live-sdxl-gpu.ts',
    '.github/workflows/sdxl-worker-live-health.yml',
    '.github/workflows/verify-live-sdxl-gpu.yml',
    '.github/workflows/sdxl-strict-cartoon-gate.yml',
  ];
  for (const rel of removedPaths) {
    assert.equal(fs.existsSync(path.join(root, rel)), false, `Removed SDXL file must not exist: ${rel}`);
  }

  // 2. render-2d-episode.yml & worker/render_episode.sh must not require SDXL or embed query tokens.
  const workflowText = fs.readFileSync(path.join(root, '.github/workflows/render-2d-episode.yml'), 'utf8');
  assert.doesNotMatch(workflowText, /SDXL_WORKER_URL|SDXL_WORKER_TOKEN|REQUIRE_SDXL_ARTWORK|SdxlArtworkProvider/i);
  assert.match(workflowText, /default:\s*"synfig-rig-v1"/);
  assert.match(workflowText, /REQUIRE_AI_RASTER_ARTWORK/);
  assert.match(workflowText, /PIPELINE_ACCESS_TOKEN/);
  assert.match(workflowText, /CLOUDFLARE_AI_ZERO_COST_CONFIRMED/);

  const verifyArtworkText = fs.readFileSync(path.join(root, '.github/workflows/verify-cartoon-artwork.yml'), 'utf8');
  assert.doesNotMatch(verifyArtworkText, /worker\/sdxl_worker|py_compile/i);

  const workerText = fs.readFileSync(path.join(root, 'worker/render_episode.sh'), 'utf8');
  assert.doesNotMatch(workerText, /SdxlArtworkProvider|SDXL_WORKER_URL|SDXL_WORKER_TOKEN|REQUIRE_SDXL_ARTWORK/i);
  assert.match(workerText, /REQUIRE_AI_RASTER_ARTWORK/);
  assert.match(workerText, /defaultCloudflareLeonardoProvider/);
  assert.match(workerText, /headers\.Authorization = 'Bearer ' \+ bearer/);

  // 3. Hardcoded manifest signing key must never be used.
  const prevCallback = process.env.WORKER_CALLBACK_SECRET;
  const prevSession = process.env.DASHBOARD_SESSION_SECRET;
  const prevCloud = process.env.CLOUDINARY_API_SECRET;
  delete process.env.WORKER_CALLBACK_SECRET;
  delete process.env.DASHBOARD_SESSION_SECRET;
  delete process.env.CLOUDINARY_API_SECRET;
  try {
    const exp = Date.now() + 60_000;
    const tok = createManifestAccessToken('run-sec-1', exp);
    const legacySig = crypto
      .createHmac('sha256', 'frameforge-ephemeral-manifest-key')
      .update(`run-sec-1.${exp}`)
      .digest('hex');
    assert.notEqual(tok.split('.')[1], legacySig, 'Signing key must not fall back to hardcoded string');
  } finally {
    if (prevCallback !== undefined) process.env.WORKER_CALLBACK_SECRET = prevCallback;
    if (prevSession !== undefined) process.env.DASHBOARD_SESSION_SECRET = prevSession;
    if (prevCloud !== undefined) process.env.CLOUDINARY_API_SECRET = prevCloud;
  }

  // 4. buildManifestWithSignedAssets must never embed ?token= query parameters.
  const manifestOut = await buildManifestWithSignedAssets({
    runId: 'run-sec-2',
    manifest: {
      schemaVersion: 1,
      id: 'ep-sec',
      title: 'Sec Test',
      width: 640,
      height: 360,
      fps: 24,
      characters: [],
      scenes: [],
    } as any,
    appUrl: 'https://frameforge.example.com',
    signedToken: 'should-never-appear-in-url',
  });
  assert.equal(JSON.stringify(manifestOut).includes('?token='), false);
  assert.equal(JSON.stringify(manifestOut).includes('should-never-appear-in-url'), false);

  // 5. reportProgressRemoteSafe strips query tokens and sends Authorization: Bearer.
  let capturedUrl = '';
  let capturedAuth = '';
  await reportProgressRemoteSafe(
    'https://frameforge.example.com/api/pipeline/runs/run-sec-3/progress?token=leaked-query-secret',
    { episodeId: 'ep-sec' } as EpisodeProgressRecord,
    async (input, init) => {
      capturedUrl = String(input);
      const h = new Headers(init?.headers);
      capturedAuth = h.get('authorization') ?? '';
      return new Response('{}', { status: 200 });
    },
    'header-secret-token',
  );
  assert.equal(capturedUrl.includes('token='), false, 'Progress POST URL must strip query tokens');
  assert.equal(capturedUrl.includes('leaked-query-secret'), false);
  assert.equal(capturedAuth, 'Bearer header-secret-token');

  // 6. Secret redaction helper scrubs query tokens, Bearer tokens, and env secret values.
  const prevSecret = process.env.PIPELINE_ACCESS_TOKEN;
  process.env.PIPELINE_ACCESS_TOKEN = 'super-secret-runner-value-1234';
  try {
    const redacted = redactSecretsFromText(
      'GET https://x.example/m?token=abc123&foo=1 Authorization: Bearer xyz.987 key=super-secret-runner-value-1234',
    );
    assert.equal(redacted.includes('abc123'), false);
    assert.equal(redacted.includes('xyz.987'), false);
    assert.equal(redacted.includes('super-secret-runner-value-1234'), false);
    assert.match(redacted, /foo=1/);
  } finally {
    if (prevSecret === undefined) delete process.env.PIPELINE_ACCESS_TOKEN;
    else process.env.PIPELINE_ACCESS_TOKEN = prevSecret;
  }

  console.log('PASS: SDXL removal, workflow defaults, Bearer header auth, CSPRNG signing key, and secret redaction verified.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
