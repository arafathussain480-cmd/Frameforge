import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { QUOTA_CATEGORIES } from '../server/engines/images/quotaLedger.ts';
import { getPublishingConfiguration } from '../server/publishing/adapters.ts';
import { publishToYouTube } from '../server/publishing/youtubeAdapter.ts';
import {
  DEFAULT_YOUTUBE_REDIRECT_URI,
  YOUTUBE_OAUTH_SCOPES,
  YOUTUBE_OAUTH_STATE_COOKIE,
  buildYouTubeAuthUrl,
  clearAllYouTubeStateForTests,
  clearCachedYouTubeAccessToken,
  consumeYouTubeOAuthState,
  createYouTubeOAuthState,
  decryptYouTubeToken,
  encryptYouTubeToken,
  expireYouTubeOAuthStateForTests,
  getActiveYouTubeConnection,
  getSanitizedYouTubeStatus,
  getYouTubeApiQuotaSummary,
  getYouTubeRedirectUri,
  redactYouTubeSecrets,
  refreshYouTubeAccessTokenForConnection,
  saveYouTubeConnection,
} from '../server/publishing/youtubeOAuth.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

async function run() {
  const savedEnv = { ...process.env };
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-yt-oauth-test-'));

  try {
    process.env.YOUTUBE_CLIENT_ID = 'yt-client-id-123456.apps.googleusercontent.com';
    process.env.YOUTUBE_CLIENT_SECRET = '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t';
    process.env.YOUTUBE_TOKEN_ENCRYPTION_KEY = 'yt-test-encryption-key-aes-256-gcm';
    delete process.env.YOUTUBE_REFRESH_TOKEN;
    delete process.env.YOUTUBE_REDIRECT_URI;

    await test('Exact production redirect URI and OAuth URL parameters', () => {
      clearAllYouTubeStateForTests();
      assert.equal(getYouTubeRedirectUri(), DEFAULT_YOUTUBE_REDIRECT_URI);
      assert.equal(getYouTubeRedirectUri(), 'https://frameforge-bd2p.onrender.com/auth/youtube/callback');

      const { state } = createYouTubeOAuthState('admin_1');
      const authUrl = new URL(buildYouTubeAuthUrl(state));
      assert.equal(authUrl.origin, 'https://accounts.google.com');
      assert.equal(authUrl.pathname, '/o/oauth2/v2/auth');
      assert.equal(authUrl.searchParams.get('client_id'), process.env.YOUTUBE_CLIENT_ID);
      assert.equal(
        authUrl.searchParams.get('redirect_uri'),
        'https://frameforge-bd2p.onrender.com/auth/youtube/callback',
      );
      assert.equal(authUrl.searchParams.get('response_type'), 'code');
      assert.equal(authUrl.searchParams.get('access_type'), 'offline');
      assert.equal(authUrl.searchParams.get('prompt'), 'consent');
      assert.equal(authUrl.searchParams.get('state'), state);
      assert.deepEqual(
        (authUrl.searchParams.get('scope') ?? '').split(' '),
        [...YOUTUBE_OAUTH_SCOPES],
      );
      clearAllYouTubeStateForTests();
    });

    await test('OAuth state validation rejects wrong nonce, replay, and expired state', () => {
      clearAllYouTubeStateForTests();

      // Wrong nonce consumes state and rejects
      const s1 = createYouTubeOAuthState('admin_1');
      const wrong = consumeYouTubeOAuthState(s1.state, 'tampered-nonce');
      assert.equal(wrong.ok, false);
      const replayAfterWrong = consumeYouTubeOAuthState(s1.state, s1.nonce);
      assert.equal(replayAfterWrong.ok, false);

      // Expired state rejects
      const s2 = createYouTubeOAuthState('admin_1');
      expireYouTubeOAuthStateForTests(s2.state);
      const expired = consumeYouTubeOAuthState(s2.state, s2.nonce);
      assert.equal(expired.ok, false);
      if (!expired.ok) assert.match(expired.error, /expired/i);

      // Valid single-use succeeds once then rejects replay
      const s3 = createYouTubeOAuthState('admin_1');
      const valid = consumeYouTubeOAuthState(s3.state, s3.nonce);
      assert.equal(valid.ok, true);
      if (valid.ok) assert.equal(valid.ownerUserId, 'admin_1');
      const replay = consumeYouTubeOAuthState(s3.state, s3.nonce);
      assert.equal(replay.ok, false);
    });

    await test('AES-256-GCM encryption, secret redaction, and token refresh rotation', async () => {
      clearAllYouTubeStateForTests();
      const rawRefresh = '1//0g_initial_secret_refresh_token_abc123';
      const rotatedRefresh = '1//0g_rotated_secret_refresh_token_xyz789';
      const encrypted = encryptYouTubeToken(rawRefresh);
      assert.ok(encrypted.startsWith('v1:'));
      assert.ok(!encrypted.includes(rawRefresh));
      assert.equal(decryptYouTubeToken(encrypted), rawRefresh);

      // Secret redaction removes client secret, client ID, refresh token, and ya29/1// patterns
      const leaked = `Failed with client=${process.env.YOUTUBE_CLIENT_SECRET} ya29.a0AfH6SM_secret 1//09_raw_refresh`;
      const redacted = redactYouTubeSecrets(leaked);
      assert.ok(!redacted.includes(process.env.YOUTUBE_CLIENT_SECRET!));
      assert.ok(!redacted.includes('ya29.a0AfH6SM_secret'));
      assert.ok(!redacted.includes('1//09_raw_refresh'));
      assert.ok(redacted.includes('[REDACTED]'));

      await saveYouTubeConnection({
        ownerUserId: 'usr_admin',
        encryptedRefreshToken: encrypted,
        channelId: 'UC_FRAMEFORGE_1',
        channelTitle: 'FrameForge Channel',
        scopes: [...YOUTUBE_OAUTH_SCOPES],
        tokenType: 'Bearer',
        connectedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      let refreshCalls = 0;
      const mockFetch: typeof fetch = async (url, init) => {
        assert.equal(String(url), 'https://oauth2.googleapis.com/token');
        const body = String(init?.body ?? '');
        refreshCalls += 1;
        if (refreshCalls === 1) {
          assert.ok(body.includes(encodeURIComponent(rawRefresh)));
          return new Response(
            JSON.stringify({
              access_token: 'ya29.fresh_access_1',
              refresh_token: rotatedRefresh,
              expires_in: 3600,
              token_type: 'Bearer',
            }),
            { status: 200 },
          );
        }
        assert.ok(body.includes(encodeURIComponent(rotatedRefresh)));
        return new Response(
          JSON.stringify({
            access_token: 'ya29.fresh_access_2',
            expires_in: 3600,
            token_type: 'Bearer',
          }),
          { status: 200 },
        );
      };

      const firstRefresh = await refreshYouTubeAccessTokenForConnection({
        ownerUserId: 'usr_admin',
        fetchImpl: mockFetch,
      });
      assert.equal(firstRefresh.ok, true);
      if (firstRefresh.ok) {
        assert.equal(firstRefresh.accessToken, 'ya29.fresh_access_1');
        assert.equal(firstRefresh.rotatedRefreshToken, true);
        assert.equal(firstRefresh.source, 'oauth_store');
      }

      const storedAfterRotation = await getActiveYouTubeConnection('usr_admin');
      assert.ok(storedAfterRotation);
      assert.equal(decryptYouTubeToken(storedAfterRotation.encryptedRefreshToken), rotatedRefresh);
      assert.equal(storedAfterRotation.channelTitle, 'FrameForge Channel');

      const secondRefresh = await refreshYouTubeAccessTokenForConnection({
        ownerUserId: 'usr_admin',
        fetchImpl: mockFetch,
      });
      assert.equal(secondRefresh.ok, true);
      if (secondRefresh.ok) {
        assert.equal(secondRefresh.accessToken, 'ya29.fresh_access_2');
        assert.equal(secondRefresh.rotatedRefreshToken, false);
      }

      // Sanitized status leaks ZERO tokens or secrets
      const status = await getSanitizedYouTubeStatus('usr_admin');
      const statusJson = JSON.stringify(status);
      assert.equal(status.connected, true);
      assert.equal(status.channelTitle, 'FrameForge Channel');
      assert.ok(!statusJson.includes(rawRefresh));
      assert.ok(!statusJson.includes(rotatedRefresh));
      assert.ok(!statusJson.includes('ya29.fresh_access'));
      assert.ok(!statusJson.includes(process.env.YOUTUBE_CLIENT_SECRET!));
      assert.ok(!statusJson.includes('encryptedRefreshToken'));
    });

    await test('Full Express OAuth flow, callback, denial, replay, disconnect, admin RBAC, and reconnect safety', async () => {
      const savedCwd = process.cwd();
      const cwdTmp = path.join(tmpRoot, 'http-yt-test');
      fs.mkdirSync(cwdTmp, { recursive: true });
      process.chdir(cwdTmp);

      const { createApp } = await import('../server.ts');
      const { createStoreUser } = await import('../server/auth.ts');
      const { FileRepository } = await import('../server/db/fileRepository.ts');

      process.env.DASHBOARD_ADMIN_EMAIL = 'admin@yt.test';
      process.env.DASHBOARD_ADMIN_PASSWORD = 'StrongYouTubeAdmin!123';
      clearAllYouTubeStateForTests();

      const repo = new FileRepository();
      await createStoreUser({
        email: 'operator@yt.test',
        password: 'OperatorPassword!123',
        role: 'operator',
      }, repo);
      await createStoreUser({
        email: 'viewer@yt.test',
        password: 'ViewerPassword!123',
        role: 'viewer',
      }, repo);

      let exchangeShouldFail = false;
      let lastTokenBody = '';
      const mockGoogleFetch: typeof fetch = async (url, init) => {
        const u = String(url);
        if (u === 'https://oauth2.googleapis.com/token') {
          lastTokenBody = String(init?.body ?? '');
          if (exchangeShouldFail) {
            return new Response(
              JSON.stringify({
                error: 'invalid_grant',
                error_description: `Bad code with secret ${process.env.YOUTUBE_CLIENT_SECRET}`,
              }),
              { status: 400 },
            );
          }
          return new Response(
            JSON.stringify({
              access_token: 'ya29.oauth_callback_access_tok',
              refresh_token: '1//0g_oauth_callback_refresh_tok',
              expires_in: 3600,
              scope: YOUTUBE_OAUTH_SCOPES.join(' '),
              token_type: 'Bearer',
            }),
            { status: 200 },
          );
        }
        if (u.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
          return new Response(
            JSON.stringify({
              items: [{ id: 'UC_FF_OFFICIAL', snippet: { title: 'FrameForge Official' } }],
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      };

      const app = createApp({
        repoOverride: repo,
        youtubeFetchOverride: mockGoogleFetch,
      });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      try {
        // 1) Unauthenticated access blocked with 401
        assert.equal((await fetch(`${base}/auth/youtube`, { redirect: 'manual' })).status, 401);
        assert.equal((await fetch(`${base}/api/publishing/youtube/status`)).status, 401);
        assert.equal(
          (await fetch(`${base}/api/publishing/youtube/disconnect`, { method: 'POST' })).status,
          401,
        );

        // Helper to log in a role
        const loginAs = async (email: string, password: string) => {
          const r = await fetch(`${base}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password }),
          });
          assert.equal(r.status, 200);
          const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
          const { csrfToken } = (await r.json()) as { csrfToken: string };
          return { cookie, csrfToken };
        };

        // 2) Non-admin roles (operator & viewer) blocked with 403
        const operator = await loginAs('operator@yt.test', 'OperatorPassword!123');
        const viewer = await loginAs('viewer@yt.test', 'ViewerPassword!123');

        for (const nonAdmin of [operator, viewer]) {
          assert.equal(
            (await fetch(`${base}/auth/youtube`, {
              headers: { Cookie: nonAdmin.cookie },
              redirect: 'manual',
            })).status,
            403,
          );
          assert.equal(
            (await fetch(`${base}/api/publishing/youtube/status`, {
              headers: { Cookie: nonAdmin.cookie },
            })).status,
            403,
          );
          assert.equal(
            (await fetch(`${base}/api/publishing/youtube/disconnect`, {
              method: 'POST',
              headers: { Cookie: nonAdmin.cookie, 'X-CSRF-Token': nonAdmin.csrfToken },
            })).status,
            403,
          );
        }

        // 3) Admin login & initial status check (Not connected)
        const admin = await loginAs('admin@yt.test', 'StrongYouTubeAdmin!123');
        const initialStatusRes = await fetch(`${base}/api/publishing/youtube/status`, {
          headers: { Cookie: admin.cookie },
        });
        assert.equal(initialStatusRes.status, 200);
        const initialStatus = (await initialStatusRes.json()) as {
          configured: boolean;
          connected: boolean;
          redirectUri: string;
        };
        assert.equal(initialStatus.configured, true);
        assert.equal(initialStatus.connected, false);
        assert.equal(initialStatus.redirectUri, 'https://frameforge-bd2p.onrender.com/auth/youtube/callback');

        // 4) Start OAuth flow: 302 redirect + HttpOnly state cookie + exact callback URL
        const startRes = await fetch(`${base}/auth/youtube`, {
          headers: { Cookie: admin.cookie },
          redirect: 'manual',
        });
        assert.equal(startRes.status, 302);
        const location = startRes.headers.get('location') ?? '';
        const authUrl = new URL(location);
        assert.equal(authUrl.origin, 'https://accounts.google.com');
        assert.equal(
          authUrl.searchParams.get('redirect_uri'),
          'https://frameforge-bd2p.onrender.com/auth/youtube/callback',
        );
        const stateParam = authUrl.searchParams.get('state') ?? '';
        assert.ok(stateParam.length >= 20);
        const stateSetCookie = startRes.headers.getSetCookie().find((c) => c.startsWith(`${YOUTUBE_OAUTH_STATE_COOKIE}=`));
        assert.ok(stateSetCookie);
        assert.ok(stateSetCookie.includes('HttpOnly'));
        const stateCookiePair = stateSetCookie.split(';')[0];

        // 5) Callback with wrong state returns 400 HTML (not 502/503/504)
        const badStateCb = await fetch(`${base}/auth/youtube/callback?code=c1&state=wrong-state`, {
          headers: { Cookie: stateCookiePair },
        });
        assert.equal(badStateCb.status, 400);
        assert.match(await badStateCb.text(), /OAUTH_AUTH_ERROR/);

        // 6) Authorization denial returns 400 HTML safely
        const deniedCb = await fetch(`${base}/auth/youtube/callback?error=access_denied&error_description=User+denied`);
        assert.equal(deniedCb.status, 400);
        assert.match(await deniedCb.text(), /OAUTH_AUTH_ERROR/);

        // 7) Valid OAuth start + successful callback exchange
        const startJsonRes = await fetch(`${base}/auth/youtube?format=json`, {
          headers: { Cookie: admin.cookie },
        });
        assert.equal(startJsonRes.status, 200);
        const startJson = (await startJsonRes.json()) as { url: string; redirectUri: string };
        assert.equal(startJson.redirectUri, 'https://frameforge-bd2p.onrender.com/auth/youtube/callback');
        const validState = new URL(startJson.url).searchParams.get('state')!;
        const validCookiePair = startJsonRes.headers
          .getSetCookie()
          .find((c) => c.startsWith(`${YOUTUBE_OAUTH_STATE_COOKIE}=`))!
          .split(';')[0];

        const okCb = await fetch(
          `${base}/auth/youtube/callback?code=google_auth_code_999&state=${encodeURIComponent(validState)}`,
          { headers: { Cookie: validCookiePair } },
        );
        assert.equal(okCb.status, 200);
        const okCbHtml = await okCb.text();
        assert.match(okCbHtml, /OAUTH_AUTH_SUCCESS/);
        assert.match(okCbHtml, /FrameForge Official/);
        assert.ok(
          lastTokenBody.includes(encodeURIComponent('https://frameforge-bd2p.onrender.com/auth/youtube/callback')),
        );

        // 8) Replay of same code + state MUST fail
        const replayCb = await fetch(
          `${base}/auth/youtube/callback?code=google_auth_code_999&state=${encodeURIComponent(validState)}`,
          { headers: { Cookie: validCookiePair } },
        );
        assert.equal(replayCb.status, 400);

        // 9) Connected status shows channel & zero leaked secrets
        const connectedStatusRes = await fetch(`${base}/api/publishing/youtube/status`, {
          headers: { Cookie: admin.cookie },
        });
        assert.equal(connectedStatusRes.status, 200);
        const connectedStatusText = await connectedStatusRes.text();
        const connectedStatus = JSON.parse(connectedStatusText) as {
          connected: boolean;
          channelId: string;
          channelTitle: string;
          apiQuota: { operationsToday: { channelsList: number }; dailyUsedUnits: number };
        };
        assert.equal(connectedStatus.connected, true);
        assert.equal(connectedStatus.channelId, 'UC_FF_OFFICIAL');
        assert.equal(connectedStatus.channelTitle, 'FrameForge Official');
        assert.equal(connectedStatus.apiQuota.operationsToday.channelsList, 1);
        assert.equal(connectedStatus.apiQuota.dailyUsedUnits, 1);
        assert.ok(!connectedStatusText.includes('1//0g_oauth_callback_refresh_tok'));
        assert.ok(!connectedStatusText.includes('ya29.oauth_callback_access_tok'));
        assert.ok(!connectedStatusText.includes(process.env.YOUTUBE_CLIENT_SECRET!));

        // 10) Failed reconnect attempt NEVER overwrites existing valid connection & redacts secrets
        const reconnectStart = await fetch(`${base}/auth/youtube?format=json`, {
          headers: { Cookie: admin.cookie },
        });
        const reconnectUrl = new URL(((await reconnectStart.json()) as { url: string }).url);
        const reconnectCookie = reconnectStart.headers
          .getSetCookie()
          .find((c) => c.startsWith(`${YOUTUBE_OAUTH_STATE_COOKIE}=`))!
          .split(';')[0];

        exchangeShouldFail = true;
        const failedReconnectCb = await fetch(
          `${base}/auth/youtube/callback?code=bad_code&state=${encodeURIComponent(reconnectUrl.searchParams.get('state')!)}`,
          { headers: { Cookie: reconnectCookie } },
        );
        assert.equal(failedReconnectCb.status, 500);
        const failedHtml = await failedReconnectCb.text();
        assert.ok(!failedHtml.includes(process.env.YOUTUBE_CLIENT_SECRET!));
        assert.match(failedHtml, /OAUTH_AUTH_ERROR/);

        // Existing valid connection must STILL be connected!
        const stillConnectedRes = await fetch(`${base}/api/publishing/youtube/status`, {
          headers: { Cookie: admin.cookie },
        });
        const stillConnected = (await stillConnectedRes.json()) as {
          connected: boolean;
          channelTitle: string;
        };
        assert.equal(stillConnected.connected, true);
        assert.equal(stillConnected.channelTitle, 'FrameForge Official');

        // 11) CSRF protection on disconnect + clean disconnect
        const noCsrfDisconnect = await fetch(`${base}/api/publishing/youtube/disconnect`, {
          method: 'POST',
          headers: { Cookie: admin.cookie },
        });
        assert.equal(noCsrfDisconnect.status, 403);

        const disconnectRes = await fetch(`${base}/api/publishing/youtube/disconnect`, {
          method: 'POST',
          headers: { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrfToken },
        });
        assert.equal(disconnectRes.status, 200);
        const afterDisconnect = (await disconnectRes.json()) as {
          connected: boolean;
          channelTitle: string | null;
        };
        assert.equal(afterDisconnect.connected, false);
        assert.equal(afterDisconnect.channelTitle, null);

        // 12) Missing credentials check returns 409 on /auth/youtube
        const savedSecret = process.env.YOUTUBE_CLIENT_SECRET;
        delete process.env.YOUTUBE_CLIENT_SECRET;
        const missingCredsRes = await fetch(`${base}/auth/youtube?format=json`, {
          headers: { Cookie: admin.cookie },
        });
        assert.equal(missingCredsRes.status, 409);
        process.env.YOUTUBE_CLIENT_SECRET = savedSecret;
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        process.chdir(savedCwd);
      }
    });

    await test('Existing youtubeAdapter upload works with stored OAuth connection AND env fallback, tracking quota separately', async () => {
      clearAllYouTubeStateForTests();
      const fakeMp4 = new Uint8Array(2048);

      const uploadMockFetch: typeof fetch = async (url, init) => {
        const u = String(url);
        if (u === 'https://oauth2.googleapis.com/token') {
          return new Response(
            JSON.stringify({ access_token: 'ya29.upload_token_ok', expires_in: 3600 }),
            { status: 200 },
          );
        }
        if (u === 'https://res.cloudinary.com/demo/video/upload/ep.mp4') {
          return new Response(fakeMp4, { status: 200 });
        }
        if (u.startsWith('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable')) {
          return new Response(null, {
            status: 200,
            headers: { Location: 'https://www.googleapis.com/upload/youtube/v3/resumable/session123' },
          });
        }
        if (u === 'https://www.googleapis.com/upload/youtube/v3/resumable/session123') {
          assert.equal(init?.method, 'PUT');
          return new Response(JSON.stringify({ id: 'yt_vid_9988' }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      };

      // Mode A: Stored encrypted OAuth connection (no YOUTUBE_REFRESH_TOKEN env)
      await saveYouTubeConnection({
        ownerUserId: 'usr_owner',
        encryptedRefreshToken: encryptYouTubeToken('1//0g_stored_upload_refresh'),
        channelId: 'UC_UP',
        channelTitle: 'Upload Channel',
        scopes: [...YOUTUBE_OAUTH_SCOPES],
        tokenType: 'Bearer',
        connectedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      clearCachedYouTubeAccessToken('usr_owner');

      const pubCfgWithOAuth = getPublishingConfiguration().find((c) => c.platform === 'youtube');
      assert.equal(pubCfgWithOAuth?.configured, true);

      const oauthUpload = await publishToYouTube({
        ownerUserId: 'usr_owner',
        videoUrl: 'https://res.cloudinary.com/demo/video/upload/ep.mp4',
        title: 'Stored OAuth Upload',
        description: 'Testing stored OAuth upload',
        fetchImpl: uploadMockFetch,
      });
      assert.equal(oauthUpload.ok, true);
      assert.equal(oauthUpload.postId, 'yt_vid_9988');
      assert.equal(oauthUpload.status, 'published');

      // Mode B: Legacy env fallback when OAuth store is cleared
      clearAllYouTubeStateForTests();
      process.env.YOUTUBE_REFRESH_TOKEN = '1//0g_legacy_env_refresh';
      const envUpload = await publishToYouTube({
        videoUrl: 'https://res.cloudinary.com/demo/video/upload/ep.mp4',
        title: 'Legacy Env Upload',
        description: 'Testing env fallback upload',
        fetchImpl: uploadMockFetch,
      });
      assert.equal(envUpload.ok, true);
      assert.equal(envUpload.postId, 'yt_vid_9988');

      // Separate YouTube quota tracking does not affect AI generation quota categories
      const quota = getYouTubeApiQuotaSummary();
      assert.equal(quota.operationsToday.videosInsert, 1);
      assert.equal(quota.dailyUsedUnits, 1600);
      assert.equal(QUOTA_CATEGORIES.length, 10);
      assert.ok(!QUOTA_CATEGORIES.includes('youtube' as never));
      delete process.env.YOUTUBE_REFRESH_TOKEN;
    });

    await test('Migration 005 SQL is strictly additive and stores no access tokens', () => {
      const sql = fs.readFileSync(
        path.resolve(process.cwd(), 'server/db/migrations/005_youtube_oauth.sql'),
        'utf-8',
      );
      const statementsOnly = sql.replace(/--.*$/gm, '');
      assert.doesNotMatch(
        statementsOnly,
        /\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM|ALTER\s+TABLE)\b/i,
      );
      assert.match(statementsOnly, /CREATE TABLE IF NOT EXISTS youtube_connections/i);
      assert.match(statementsOnly, /encrypted_refresh_token TEXT NOT NULL/i);
      assert.doesNotMatch(statementsOnly, /\baccess_token\b/i);
    });

    console.log(`\nyoutube-oauth.test.ts: ${passed}/${passed} checks passed (MOCKED Google OAuth & YouTube Data API v3 — ZERO live credits spent).`);
  } finally {
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
    clearAllYouTubeStateForTests();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
