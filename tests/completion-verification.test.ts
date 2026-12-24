/**
 * FrameForge Phase 2.1 — Strict Completion Verification & MP4 Validation Tests
 *
 * Tests the exact production helpers used by server.ts:
 * - server/worker/completionGuard.ts (applyRemotePollStatus, isMp4VerificationComplete)
 * - server/worker/artifactProcessor.ts (parseAndValidateMp4Duration, validateMp4WithFfprobe, processArtifactZip)
 *
 * Uses real local ffmpeg/ffprobe and python3 zipfile for temporary fixture files,
 * cleaning up all temporary artifacts afterward.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ARTIFACTS_DIR } from '../server/store.js';
import type { RenderJob } from '../server/types.js';
import {
  parseAndValidateMp4Duration,
  processArtifactZip,
  validateMp4WithFfprobe,
} from '../server/worker/artifactProcessor.js';
import {
  applyRemotePollStatus,
  AWAITING_VERIFICATION_LOG,
  isMp4VerificationComplete,
} from '../server/worker/completionGuard.js';

const execFileAsync = promisify(execFile);

function makeJob(overrides: Partial<RenderJob> = {}): RenderJob {
  const now = new Date().toISOString();
  return {
    id: 'job_verify_01',
    title: 'Phase 2.1 Verification Test',
    mode: '2d_cartoon',
    action: 'synfig-ffmpeg-smoke-test',
    engine: 'Synfig CLI + FFmpeg (via Cloudflare → GitHub Actions)',
    status: 'running',
    retryCount: 0,
    maxRetries: 2,
    resumable: true,
    externalRunId: '12345',
    externalRunUrl: 'https://github.com/arafathussain480-cmd/Frameforge/actions/runs/12345',
    workerProvider: 'cloudflare',
    quotaNote: 'Free-tier only',
    errorMessage: null,
    checkpoints: [],
    logs: [],
    resourceLimits: {
      maxRuntimeMinutes: 15,
      maxMemoryMb: 4096,
      maxRetries: 2,
      estimatedCostUsd: 0,
    },
    artifactId: null,
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    completedAt: null,
    ...overrides,
  };
}

async function createZipFromFiles(zipPath: string, files: Record<string, string | Buffer>) {
  const tmpFilesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-zip-src-'));
  try {
    const names: string[] = [];
    for (const [name, content] of Object.entries(files)) {
      const target = path.join(tmpFilesDir, name);
      if (typeof content === 'string') {
        fs.copyFileSync(content, target);
      } else {
        fs.writeFileSync(target, content);
      }
      names.push(name);
    }
    const py = `
import os, sys, zipfile
zip_path, src_dir, names = sys.argv[1], sys.argv[2], sys.argv[3:]
with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
    for n in names:
        zf.write(os.path.join(src_dir, n), arcname=n)
`;
    await execFileAsync('python3', ['-c', py, zipPath, tmpFilesDir, ...names]);
  } finally {
    fs.rmSync(tmpFilesDir, { recursive: true, force: true });
  }
}

type TestCase = { name: string; fn: () => Promise<void> | void };
const tests: TestCase[] = [];
function test(name: string, fn: () => Promise<void> | void) {
  tests.push({ name, fn });
}

test('GitHub completed + success without artifact keeps job running with awaiting-verification log', () => {
  const job = makeJob({ status: 'running', completedAt: null });
  const now = new Date().toISOString();
  const transition = applyRemotePollStatus(
    job,
    {
      found: true,
      externalRunId: '12345',
      externalRunUrl: job.externalRunUrl,
      status: 'completed',
      message: 'GitHub Actions render completed successfully.',
    },
    now,
  );
  assert.equal(job.status, 'running');
  assert.equal(job.completedAt, null);
  assert.equal(transition.awaitingVerification, true);
  assert.equal(transition.logMessage, AWAITING_VERIFICATION_LOG);
  assert.equal(
    transition.logMessage,
    'GitHub run succeeded; awaiting artifact download and ffprobe verification',
  );
});

test('Failed and cancelled remote statuses still transition cleanly', () => {
  const now = new Date().toISOString();
  const failedJob = makeJob({ status: 'running' });
  const failTx = applyRemotePollStatus(
    failedJob,
    {
      found: true,
      externalRunId: '12346',
      externalRunUrl: null,
      status: 'failed',
      message: 'Synfig failed.',
    },
    now,
  );
  assert.equal(failedJob.status, 'failed');
  assert.equal(failedJob.completedAt, now);
  assert.equal(failedJob.errorMessage, 'Synfig failed.');
  assert.equal(failTx.logLevel, 'error');

  const cancelledJob = makeJob({ status: 'running' });
  applyRemotePollStatus(
    cancelledJob,
    {
      found: true,
      externalRunId: '12347',
      externalRunUrl: null,
      status: 'cancelled',
      message: 'Run cancelled.',
    },
    now,
  );
  assert.equal(cancelledJob.status, 'cancelled');
  assert.equal(cancelledJob.completedAt, now);
});

test('Artifact download failure or missing MP4 never passes completion gate', async () => {
  assert.equal(
    isMp4VerificationComplete({
      ok: false,
      mp4StoredFilename: null,
      mp4Probe: null,
    }),
    false,
  );

  assert.equal(
    isMp4VerificationComplete({
      ok: true,
      mp4StoredFilename: 'fake.mp4',
      mp4Probe: { valid: false, codec: 'h264', width: 640, height: 360, durationSeconds: null, error: 'missing duration' },
    }),
    false,
  );

  // Archive containing report/log only (no MP4)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-no-mp4-'));
  try {
    const zipPath = path.join(tmpDir, 'report-only.zip');
    await createZipFromFiles(zipPath, {
      'test-report.json': Buffer.from(JSON.stringify({ status: 'completed', checks: { outputVerified: true } })),
      'worker.log': Buffer.from('log line'),
    });
    const processed = await processArtifactZip(fs.readFileSync(zipPath), 'art_test_no_mp4');
    assert.equal(processed.mp4StoredFilename, null);
    assert.equal(processed.mp4Probe, null);
    assert.equal(isMp4VerificationComplete(processed), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseAndValidateMp4Duration rejects missing, null, empty, invalid, non-finite, zero, and <= 0.5s durations', () => {
  for (const bad of [
    undefined,
    null,
    '',
    '   ',
    'N/A',
    'NaN',
    'Infinity',
    '-Infinity',
    NaN,
    Infinity,
    -Infinity,
    -1,
    0,
    '0',
    '0.0',
    0.25,
    '0.5',
    0.5,
  ]) {
    const res = parseAndValidateMp4Duration(bad);
    assert.equal(res.valid, false, `Duration ${String(bad)} must be rejected`);
  }

  const good1 = parseAndValidateMp4Duration('0.51');
  assert.equal(good1.valid, true);
  if (good1.valid) assert.equal(good1.durationSeconds, 0.51);

  const good2 = parseAndValidateMp4Duration('3.000000');
  assert.equal(good2.valid, true);
  if (good2.valid) assert.equal(good2.durationSeconds, 3);
});

test('validateMp4WithFfprobe rejects corrupt/invalid MP4 and <= 0.5s real MP4, accepts valid 2.0s MP4', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-mp4-test-'));
  try {
    // 1. Corrupt MP4 (> 1024 bytes so it hits ffprobe)
    const corruptPath = path.join(tmpDir, 'corrupt.mp4');
    fs.writeFileSync(corruptPath, Buffer.alloc(4096, 0x42));
    const corruptProbe = await validateMp4WithFfprobe(corruptPath);
    assert.equal(corruptProbe.valid, false);

    // 2. Real short MP4 (0.4s <= 0.5s) -> rejected
    const shortPath = path.join(tmpDir, 'short.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi',
      '-i', 'testsrc=size=320x180:rate=24:duration=0.4',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      shortPath,
    ]);
    const shortProbe = await validateMp4WithFfprobe(shortPath);
    assert.equal(shortProbe.valid, false);
    assert.ok(shortProbe.error?.includes('0.5'));

    // 3. Real valid MP4 (2.0s > 0.5s) -> accepted
    const validPath = path.join(tmpDir, 'valid.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi',
      '-i', 'testsrc=size=320x180:rate=24:duration=2.0',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      validPath,
    ]);
    const validProbe = await validateMp4WithFfprobe(validPath);
    assert.equal(validProbe.valid, true);
    assert.equal(validProbe.codec, 'h264');
    assert.equal(validProbe.width, 320);
    assert.equal(validProbe.height, 180);
    assert.ok(validProbe.durationSeconds !== null && validProbe.durationSeconds > 1.5);

    // 4. Full ZIP -> processArtifactZip -> completion gate passes ONLY for valid MP4
    const testArtId = 'art_test_valid_phase21';
    const validZipPath = path.join(tmpDir, 'valid.zip');
    await createZipFromFiles(validZipPath, {
      'test-animation.mp4': validPath,
      'test-report.json': Buffer.from(JSON.stringify({ status: 'completed' })),
      'worker.log': Buffer.from('ok'),
    });
    const processed = await processArtifactZip(fs.readFileSync(validZipPath), testArtId);
    assert.equal(processed.ok, true);
    assert.equal(processed.mp4Probe?.valid, true);
    assert.equal(isMp4VerificationComplete(processed), true);

    // Simulate job completing ONLY after verification passes
    const job = makeJob({ status: 'running', completedAt: null });
    applyRemotePollStatus(
      job,
      { found: true, externalRunId: '12345', externalRunUrl: null, status: 'completed', message: 'ok' },
      new Date().toISOString(),
    );
    assert.equal(job.status, 'running');
    if (isMp4VerificationComplete(processed)) {
      job.status = 'completed';
      job.completedAt = new Date().toISOString();
    }
    assert.equal(job.status, 'completed');
    assert.ok(job.completedAt);

    // Clean up stored test artifact file
    const storedPath = path.join(ARTIFACTS_DIR, `${testArtId}.mp4`);
    if (fs.existsSync(storedPath)) fs.unlinkSync(storedPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

async function main() {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS  ${t.name}`);
      passed += 1;
    } catch (err) {
      failed += 1;
      console.error(`FAIL  ${t.name}`);
      console.error(err);
    }
  }
  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

void main();
