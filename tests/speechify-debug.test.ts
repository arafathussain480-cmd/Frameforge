import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../server.ts';
import { createSessionForUser, createStoreUser, SESSION_COOKIE_NAME } from '../server/auth.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { runSpeechifyDebugCheck } from '../server/engines/voice/speechifyTts.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('runSpeechifyDebugCheck checks key, inspects /voices, retries bn-BD -> bn -> no model, and redacts API key', async () => {
  const secretKey = 'sp_test_SUPER_SECRET_KEY_123456789';
  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  const logs: string[] = [];
  const origInfo = console.info;
  const origErr = console.error;
  console.info = (...args: unknown[]) => {
    logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };
  console.error = (...args: unknown[]) => {
    logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };

  try {
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const parsedBody =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      calls.push({ url, method, body: parsedBody });

      if (url.split('?')[0].endsWith('/voices')) {
        return new Response(
          JSON.stringify([
            { id: 'en_us_1', gender: 'male', locale: 'en-US' },
            { id: 'bn_bd_1', gender: 'female', locale: 'bn-BD' },
            { id: 'bn_bd_2', gender: 'male', locale: 'bn-BD' },
            { id: 'bn_in_3', gender: 'female', locale: 'bn-IN' },
            { id: 'bn_in_4', gender: 'male', locale: 'bn-IN' },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (parsedBody?.language === 'bn-BD') {
        return new Response(
          JSON.stringify({ error: `Unsupported locale bn-BD echoed ${secretKey}` }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      if (parsedBody?.language === 'bn' && 'model' in (parsedBody ?? {})) {
        return new Response(
          JSON.stringify({ error: 'Model simba-3.5 rejected for bn' }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        );
      }
      // Attempt 3: language 'bn' without model field -> succeeds
      const audioBytes = Buffer.from('FAKE_MP3_BYTES_FOR_TEST');
      return new Response(
        JSON.stringify({ audio_data: audioBytes.toString('base64') }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const report = await runSpeechifyDebugCheck({
      apiKey: secretKey,
      fetchFn: fakeFetch,
    });

    assert.equal(report.apiKeyConfigured, true);
    assert.equal(report.apiKeyLength, secretKey.length);
    assert.equal(report.voicesStatusCode, 200);
    assert.equal(report.bnVoiceCount, 4);
    assert.deepEqual(report.sampleBnVoices, [
      { id: 'bn_bd_1', gender: 'female', locale: 'bn-BD' },
      { id: 'bn_bd_2', gender: 'male', locale: 'bn-BD' },
      { id: 'bn_in_3', gender: 'female', locale: 'bn-IN' },
    ]);
    assert.equal(report.testPhrase, 'আসসালামু আলাইকুম');
    assert.equal(report.synthesisAttempts.length, 3);

    // Attempt 1: bn-BD + simba-3.5
    assert.equal(report.synthesisAttempts[0].language, 'bn-BD');
    assert.equal(report.synthesisAttempts[0].model, 'simba-3.5');
    assert.equal(report.synthesisAttempts[0].statusCode, 400);
    assert.equal(report.synthesisAttempts[0].ok, false);
    assert.ok(report.synthesisAttempts[0].errorBody?.includes('[REDACTED]'));
    assert.ok(!report.synthesisAttempts[0].errorBody?.includes(secretKey));

    // Attempt 2: bn + simba-3.5
    assert.equal(report.synthesisAttempts[1].language, 'bn');
    assert.equal(report.synthesisAttempts[1].model, 'simba-3.5');
    assert.equal(report.synthesisAttempts[1].statusCode, 422);
    assert.equal(report.synthesisAttempts[1].ok, false);

    // Attempt 3: bn WITHOUT model field
    assert.equal(report.synthesisAttempts[2].language, 'bn');
    assert.equal(report.synthesisAttempts[2].model, null);
    assert.equal(report.synthesisAttempts[2].statusCode, 200);
    assert.equal(report.synthesisAttempts[2].ok, true);
    assert.ok(report.synthesisAttempts[2].audioBytes > 0);
    const lastCall = calls[calls.length - 1];
    assert.equal('model' in (lastCall.body ?? {}), false);
    assert.equal(report.totalVoiceCount, 5);
    assert.equal(report.femaleBanglaProbe.length, 2);

    // Verify API key NEVER appears in logs or serialized report
    const serialized = JSON.stringify(report);
    assert.ok(!serialized.includes(secretKey));
    for (const line of logs) {
      assert.ok(!line.includes(secretKey), `API key leaked in log: ${line}`);
    }
    assert.ok(logs.some((l) => l.includes('[speechify-call]') && l.includes('/audio/speech')));
    assert.ok(logs.some((l) => l.includes('[speechify-call]') && l.includes('/voices')));
  } finally {
    console.info = origInfo;
    console.error = origErr;
  }
});

test('GET /api/debug/speechify requires admin role and returns debug report', async () => {
  const tmpDir = makeTempDir('ff_sp_dbg_http_');
  const repo = new FileRepository();
  const secretKey = 'sp_http_debug_key_987654321';

  const admin = await createStoreUser(
    { email: `dbg_adm_${Date.now()}@test.local`, password: 'StrongTestPassword!123', role: 'admin' },
    repo,
  );
  const viewer = await createStoreUser(
    { email: `dbg_vwr_${Date.now()}@test.local`, password: 'StrongTestPassword!123', role: 'viewer' },
    repo,
  );
  const adminSess = await createSessionForUser(
    { id: admin.id, email: admin.email, role: admin.role, source: 'store' },
    repo,
  );
  const viewerSess = await createSessionForUser(
    { id: viewer.id, email: viewer.email, role: viewer.role, source: 'store' },
    repo,
  );

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.split('?')[0].endsWith('/voices')) {
      return new Response(
        JSON.stringify([{ id: 'bn_voice_a', gender: 'male', locale: 'bn-BD' }]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ message: 'Forbidden plan' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    });
  };

  const app = createApp({
    repoOverride: repo,
    speechifyOptionsOverride: {
      apiKey: secretKey,
      fetchFn: fakeFetch,
      cacheDir: path.join(tmpDir, 'cache'),
      usageFilePath: path.join(tmpDir, 'usage.json'),
      usePostgresOverride: false,
    },
  });

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const unauthRes = await fetch(`${baseUrl}/api/debug/speechify`);
    assert.equal(unauthRes.status, 401);

    const viewerRes = await fetch(`${baseUrl}/api/debug/speechify`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${viewerSess.rawToken}` },
    });
    assert.equal(viewerRes.status, 403);

    const adminRes = await fetch(`${baseUrl}/api/debug/speechify`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminSess.rawToken}` },
    });
    assert.equal(adminRes.status, 200);
    const body = (await adminRes.json()) as {
      apiKeyConfigured: boolean;
      apiKeyLength: number;
      bnVoiceCount: number;
      synthesisAttempts: Array<{ statusCode: number; errorBody: string }>;
    };
    assert.equal(body.apiKeyConfigured, true);
    assert.equal(body.apiKeyLength, secretKey.length);
    assert.equal(body.bnVoiceCount, 1);
    assert.equal(body.synthesisAttempts.length, 3);
    assert.equal(body.synthesisAttempts[0].statusCode, 403);
    assert.ok(!JSON.stringify(body).includes(secretKey));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
