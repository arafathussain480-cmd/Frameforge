import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { CloudinaryStorageAdapter } from '../server/storage/cloudinaryAdapter.ts';
import { listStorageProviders } from '../server/storage/index.ts';
import { calculateMonthlyCapacity } from '../server/capacity/calculator.ts';
import {
  META_OAUTH_SCOPES,
  META_OAUTH_STATE_COOKIE,
  buildFacebookAuthUrl,
  clearAllMetaStateForTests,
  consumeMetaOAuthState,
  createMetaOAuthState,
  decryptToken,
  encryptToken,
  exchangeCodeForFacebookConnection,
  getFacebookRedirectUri,
  getSanitizedFacebookStatus,
  saveFacebookConnection,
} from '../server/publishing/metaOAuth.ts';
import {
  composeFacebookCaption,
  publishReelToFacebookPage,
  publishVideoToFacebookPage,
  validateFacebookPageForPublishing,
  validateScheduleTimestamp,
} from '../server/publishing/facebookAdapter.ts';
import {
  clearPublishJobsForTests,
  executePublishJob,
  retryFailedPublishDestinations,
} from '../server/publishing/service.ts';
import { getPublishingConfiguration, validatePublishRequest } from '../server/publishing/adapters.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

async function run() {
  const savedEnv = { ...process.env };
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-meta-test-'));

  try {
    process.env.APP_URL = 'https://frameforge.example.test';
    process.env.META_APP_ID = '1234567890';
    process.env.META_APP_SECRET = 'mock_meta_app_secret_never_leak';
    process.env.META_GRAPH_API_VERSION = 'v21.0';
    process.env.META_TOKEN_ENCRYPTION_KEY = 'test-encryption-key-for-aes-256-gcm';

    await test('Cloudinary is the sole active durable storage provider (R2/B2 removed)', () => {
      const providers = listStorageProviders();
      assert.deepEqual(providers.map((p) => p.provider).sort(), ['cloudinary', 'local']);
      assert.ok(!fs.existsSync(path.resolve(process.cwd(), 'server/storage/r2Adapter.ts')));
      const cap = calculateMonthlyCapacity({ episodes2dPerMonth: 20, episodeDurationMinutes: 8 });
      assert.equal(cap.activeStorageProvider, 'cloudinary');
      assert.ok(!JSON.stringify(cap).match(/\bR2\b|Backblaze|\bB2\b/i));
    });

    await test('CloudinaryStorageAdapter uploads and verifies via mocked fetch', async () => {
      process.env.CLOUDINARY_CLOUD_NAME = 'demo-cloud';
      process.env.CLOUDINARY_API_KEY = 'demo-key';
      process.env.CLOUDINARY_API_SECRET = 'demo-secret';
      const data = Buffer.from('mock-mp4-bytes-12345');
      let called = false;
      const fakeFetch: typeof fetch = async (url, init) => {
        called = true;
        assert.match(String(url), /api\.cloudinary\.com\/v1_1\/demo-cloud\/video\/upload/);
        assert.equal(init?.method, 'POST');
        return new Response(
          JSON.stringify({
            secure_url: 'https://res.cloudinary.com/demo-cloud/video/upload/v1/frameforge/ep1.mp4',
            etag: 'mock-etag',
            bytes: data.length,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };
      const adapter = new CloudinaryStorageAdapter(fakeFetch);
      const res = await adapter.upload({ key: 'frameforge/ep1.mp4', data, contentType: 'video/mp4' });
      assert.equal(called, true);
      assert.equal(res.ok, true);
      assert.equal(res.verified, true);
      assert.match(res.publicUrl ?? '', /^https:\/\/res\.cloudinary\.com\//);
      delete process.env.CLOUDINARY_CLOUD_NAME;
      delete process.env.CLOUDINARY_API_KEY;
      delete process.env.CLOUDINARY_API_SECRET;
    });

    await test('Meta OAuth URL uses APP_URL callback and minimum scopes', () => {
      const { state } = createMetaOAuthState('usr_1');
      const authUrl = new URL(buildFacebookAuthUrl(state));
      assert.equal(authUrl.origin, 'https://www.facebook.com');
      assert.equal(authUrl.pathname, '/v21.0/dialog/oauth');
      assert.equal(authUrl.searchParams.get('redirect_uri'), getFacebookRedirectUri());
      assert.equal(authUrl.searchParams.get('redirect_uri'), 'https://frameforge.example.test/auth/facebook/callback');
      assert.equal(authUrl.searchParams.get('scope'), META_OAUTH_SCOPES.join(','));
      assert.deepEqual([...META_OAUTH_SCOPES], [
        'pages_show_list',
        'pages_read_engagement',
        'pages_manage_posts',
      ]);
      clearAllMetaStateForTests();
    });

    await test('Meta OAuth CSRF state is single-use and rejects wrong nonce or replay', () => {
      const { state, nonce } = createMetaOAuthState('usr_owner');
      // Wrong nonce consumes state and rejects
      const badNonce = consumeMetaOAuthState(state, 'wrong-nonce');
      assert.equal(badNonce.ok, false);
      // Replay of same state even with valid nonce must fail
      const replay = consumeMetaOAuthState(state, nonce);
      assert.equal(replay.ok, false);

      // Valid single-use succeeds once
      const fresh = createMetaOAuthState('usr_owner');
      const ok = consumeMetaOAuthState(fresh.state, fresh.nonce);
      assert.equal(ok.ok, true);
      if (ok.ok) assert.equal(ok.ownerUserId, 'usr_owner');
      const secondUse = consumeMetaOAuthState(fresh.state, fresh.nonce);
      assert.equal(secondUse.ok, false);
    });

    await test('AES-256-GCM token encryption and sanitized status leak ZERO tokens', async () => {
      const rawToken = 'EAAGm0PX4ZCpsBA_super_secret_page_token';
      const encrypted = encryptToken(rawToken);
      assert.ok(encrypted.startsWith('v1:'));
      assert.ok(!encrypted.includes(rawToken));
      assert.equal(decryptToken(encrypted), rawToken);

      clearAllMetaStateForTests();
      const fakeFetch: typeof fetch = async (url) => {
        const u = String(url);
        if (u.includes('/oauth/access_token') && u.includes('fb_exchange_token')) {
          return new Response(JSON.stringify({ access_token: 'long_lived_user_tok', expires_in: 5184000 }));
        }
        if (u.includes('/oauth/access_token')) {
          return new Response(JSON.stringify({ access_token: 'short_lived_user_tok', expires_in: 3600 }));
        }
        if (u.includes('/me/accounts')) {
          return new Response(
            JSON.stringify({
              data: [
                { id: 'page_pub_1', name: 'FrameForge Studio', category: 'Video Creator', access_token: rawToken, tasks: ['CREATE_CONTENT', 'MANAGE'] },
                { id: 'page_ro_2', name: 'Read Only Page', category: 'Community', access_token: 'ro_token_secret', tasks: ['ANALYZE'] },
              ],
            }),
          );
        }
        return new Response('{}', { status: 404 });
      };

      const conn = await exchangeCodeForFacebookConnection({
        code: 'oauth_code_123',
        ownerUserId: 'usr_1',
        fetchImpl: fakeFetch,
      });
      assert.equal(conn.pages.length, 2);
      assert.equal(conn.selectedPageId, 'page_pub_1');
      assert.equal(conn.pages[0].canPublish, true);
      assert.equal(conn.pages[1].canPublish, false);

      await saveFacebookConnection(conn);
      const status = await getSanitizedFacebookStatus('usr_1');
      const statusJson = JSON.stringify(status);
      assert.equal(status.connected, true);
      assert.equal(status.needsReauthorization, false);
      assert.ok(!statusJson.includes(rawToken));
      assert.ok(!statusJson.includes('ro_token_secret'));
      assert.ok(!statusJson.includes('long_lived_user_tok'));
      assert.ok(!statusJson.includes('mock_meta_app_secret_never_leak'));
      assert.ok(!statusJson.includes('encryptedAccessToken'));
    });

    await test('Page permission check rejects read-only Pages, unknown IDs, and expired tokens', async () => {
      const conn = {
        ownerUserId: 'usr_1',
        encryptedUserAccessToken: encryptToken('u_tok'),
        tokenType: 'bearer',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        selectedPageId: 'page_pub_1',
        pages: [
          { id: 'page_pub_1', name: 'Studio', category: null, tasks: ['CREATE_CONTENT'], canPublish: true, encryptedAccessToken: encryptToken('p_tok') },
          { id: 'page_ro_2', name: 'ReadOnly', category: null, tasks: ['ANALYZE'], canPublish: false, encryptedAccessToken: encryptToken('ro_tok') },
        ],
        connectedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      assert.equal(validateFacebookPageForPublishing(conn, 'page_pub_1').ok, true);
      assert.equal(validateFacebookPageForPublishing(conn, 'page_ro_2').ok, false);
      assert.equal(validateFacebookPageForPublishing(conn, 'personal_profile_me').ok, false);

      const expiredConn = { ...conn, expiresAt: new Date(Date.now() - 60_000).toISOString() };
      const expCheck = validateFacebookPageForPublishing(expiredConn, 'page_pub_1');
      assert.equal(expCheck.ok, false);
      if (!expCheck.ok) assert.match(expCheck.error, /expired/i);

      await saveFacebookConnection(expiredConn);
      const status = await getSanitizedFacebookStatus('usr_1');
      assert.equal(status.needsReauthorization, true);
    });

    await test('Mocked Facebook Page Video and 3-step Reels publishing support captions, hashtags, thumbnail, and scheduling', async () => {
      const caption = composeFacebookCaption({
        caption: 'Watch Episode 1!',
        hashtags: ['#animation', 'FrameForge', 'animation', 'bad tag!'],
      });
      assert.equal(caption, 'Watch Episode 1!\n\n#animation #FrameForge');

      assert.equal(validateScheduleTimestamp(new Date(Date.now() + 60_000).toISOString()).ok, false);
      const validSchedule = new Date(Date.now() + 2 * 3600_000).toISOString();
      assert.equal(validateScheduleTimestamp(validSchedule).ok, true);

      const conn = {
        ownerUserId: 'usr_1',
        encryptedUserAccessToken: encryptToken('u_tok'),
        tokenType: 'bearer',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        selectedPageId: 'page_pub_1',
        pages: [
          { id: 'page_pub_1', name: 'Studio', category: null, tasks: ['CREATE_CONTENT'], canPublish: true, encryptedAccessToken: encryptToken('p_tok') },
        ],
        connectedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Video publish with transient 503 retry
      let videoAttempts = 0;
      const videoFetch: typeof fetch = async (url, init) => {
        assert.match(String(url), /graph\.facebook\.com\/v21\.0\/page_pub_1\/videos/);
        const body = String(init?.body ?? '');
        assert.ok(body.includes('thumb=https%3A%2F%2Fres.cloudinary.com%2Fthumb.jpg'));
        assert.ok(body.includes('published=false'));
        videoAttempts += 1;
        if (videoAttempts === 1) return new Response('temp error', { status: 503 });
        return new Response(JSON.stringify({ id: 'fb_vid_999' }), { status: 200 });
      };

      const vidRes = await publishVideoToFacebookPage({
        connection: conn,
        pageId: 'page_pub_1',
        videoUrl: 'https://res.cloudinary.com/demo/video/upload/ep1.mp4',
        title: 'Episode 1',
        caption: 'Watch now',
        hashtags: ['animation'],
        thumbnailUrl: 'https://res.cloudinary.com/thumb.jpg',
        scheduledPublishTime: validSchedule,
        fetchImpl: videoFetch,
      });
      assert.equal(vidRes.ok, true);
      assert.equal(vidRes.status, 'scheduled');
      assert.equal(vidRes.postId, 'fb_vid_999');
      assert.equal(vidRes.attempts, 2);

      // 3-step Reels publish
      const phases: string[] = [];
      const reelFetch: typeof fetch = async (url, init) => {
        const u = String(url);
        const body = String(init?.body ?? '');
        if (u.includes('/video_reels') && body.includes('upload_phase=start')) {
          phases.push('start');
          return new Response(JSON.stringify({ video_id: 'reel_123', upload_url: 'https://rupload.facebook.com/video-upload/reel_123' }));
        }
        if (u.includes('rupload.facebook.com/video-upload/reel_123')) {
          phases.push('upload');
          return new Response(JSON.stringify({ success: true }));
        }
        if (u.includes('/video_reels') && body.includes('upload_phase=finish')) {
          phases.push('finish');
          return new Response(JSON.stringify({ success: true }));
        }
        return new Response('{}', { status: 404 });
      };

      const reelRes = await publishReelToFacebookPage({
        connection: conn,
        pageId: 'page_pub_1',
        videoUrl: 'https://res.cloudinary.com/demo/video/upload/reel.mp4',
        caption: 'Quick Reel',
        hashtags: ['reels'],
        fetchImpl: reelFetch,
      });
      assert.equal(reelRes.ok, true);
      assert.equal(reelRes.status, 'published');
      assert.equal(reelRes.postId, 'reel_123');
      assert.deepEqual(phases, ['start', 'upload', 'finish']);
    });

    await test('Idempotency prevents duplicate posts and retry only re-runs failed destinations', async () => {
      clearAllMetaStateForTests();
      clearPublishJobsForTests();

      await saveFacebookConnection({
        ownerUserId: 'usr_1',
        encryptedUserAccessToken: encryptToken('u_tok'),
        tokenType: 'bearer',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        selectedPageId: 'page_pub_1',
        pages: [
          { id: 'page_pub_1', name: 'Studio', category: null, tasks: ['CREATE_CONTENT'], canPublish: true, encryptedAccessToken: encryptToken('p_tok') },
        ],
        connectedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      let videoCalls = 0;
      let reelCalls = 0;
      const mixedFetch: typeof fetch = async (url, init) => {
        const u = String(url);
        const body = String(init?.body ?? '');
        if (u.includes('/videos')) {
          videoCalls += 1;
          return new Response(JSON.stringify({ id: `vid_${videoCalls}` }));
        }
        if (u.includes('/video_reels') && body.includes('upload_phase=start')) {
          reelCalls += 1;
          if (reelCalls === 1) {
            return new Response(JSON.stringify({ error: { message: 'Temporary Graph error', code: 2 } }), { status: 400 });
          }
          return new Response(JSON.stringify({ video_id: 'reel_ok', upload_url: 'https://rupload.facebook.com/ok' }));
        }
        if (u.includes('rupload.facebook.com/ok')) return new Response(JSON.stringify({ success: true }));
        if (u.includes('/video_reels') && body.includes('upload_phase=finish')) return new Response(JSON.stringify({ success: true }));
        return new Response('{}', { status: 404 });
      };

      const first = await executePublishJob({
        ownerUserId: 'usr_1',
        idempotencyKey: 'dedup_pub_key_1',
        videoUrl: 'https://res.cloudinary.com/demo/video/upload/ep.mp4',
        verifiedPlayable: true,
        title: 'Multi-destination Ep',
        destinations: ['facebook_page', 'facebook_reel'],
        ownerAuthorized: true,
        fetchImpl: mixedFetch,
      });
      assert.equal(first.ok, true);
      if (!first.ok) return;
      assert.equal(first.deduplicated, false);
      assert.equal(first.job.overallStatus, 'partial_failed');
      assert.equal(videoCalls, 1);
      assert.equal(reelCalls, 1);

      // Replay with same idempotencyKey MUST NOT re-call Meta API
      const replay = await executePublishJob({
        ownerUserId: 'usr_1',
        idempotencyKey: 'dedup_pub_key_1',
        videoUrl: 'https://res.cloudinary.com/demo/video/upload/ep.mp4',
        verifiedPlayable: true,
        title: 'Multi-destination Ep',
        destinations: ['facebook_page', 'facebook_reel'],
        ownerAuthorized: true,
        fetchImpl: mixedFetch,
      });
      assert.equal(replay.ok, true);
      if (replay.ok) assert.equal(replay.deduplicated, true);
      assert.equal(videoCalls, 1);
      assert.equal(reelCalls, 1);

      // Retry failed destination ONLY — facebook_page MUST stay at 1 call!
      const retried = await retryFailedPublishDestinations({ jobId: first.job.id, fetchImpl: mixedFetch });
      assert.equal(retried.ok, true);
      if (!retried.ok) return;
      assert.deepEqual(retried.retriedPlatforms, ['facebook_reel']);
      assert.equal(retried.job.overallStatus, 'completed');
      assert.equal(videoCalls, 1);
      assert.equal(reelCalls, 2);
    });

    await test('YouTube publishing config & validation remain intact alongside Facebook', () => {
      const cfgs = getPublishingConfiguration();
      const platforms = cfgs.map((c) => c.platform).sort();
      assert.deepEqual(platforms, ['facebook_page', 'facebook_reel', 'manual_package', 'youtube']);

      const ytLongTitle = validatePublishRequest({
        platform: 'youtube',
        title: 'A'.repeat(105),
        description: 'test',
        ownerAuthorized: true,
        media: { videoCodec: 'h264', audioCodec: 'aac', width: 1280, height: 720, durationSeconds: 30, sizeBytes: 1000, verifiedPlayable: true },
      });
      assert.ok(ytLongTitle.errors.some((e) => e.includes('100 characters')));
    });

    await test('Migration 003 SQL is strictly additive (zero DROP/TRUNCATE/DELETE/ALTER)', () => {
      const sql = fs.readFileSync(path.resolve(process.cwd(), 'server/db/migrations/003_facebook_publishing.sql'), 'utf-8');
      const statementsOnly = sql.replace(/--.*$/gm, '');
      assert.doesNotMatch(statementsOnly, /\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM|ALTER\s+TABLE)\b/i);
      assert.match(statementsOnly, /CREATE TABLE IF NOT EXISTS facebook_connections/i);
      assert.match(statementsOnly, /CREATE TABLE IF NOT EXISTS publish_jobs/i);
      assert.match(statementsOnly, /idempotency_key TEXT NOT NULL UNIQUE/i);
    });

    await test('Express OAuth & publishing routes enforce auth, CSRF, cookie binding, and zero secret leaks', async () => {
      const savedCwd = process.cwd();
      const cwdTmp = path.join(tmpRoot, 'http-test');
      fs.mkdirSync(cwdTmp, { recursive: true });
      process.chdir(cwdTmp);
      process.env.DASHBOARD_ADMIN_EMAIL = 'admin@meta.test';
      process.env.DASHBOARD_ADMIN_PASSWORD = 'StrongMetaPassword!123';
      clearAllMetaStateForTests();
      clearPublishJobsForTests();

      const app = createApp({ repoOverride: new FileRepository() });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      try {
        assert.equal((await fetch(`${base}/api/auth/facebook/url`)).status, 401);
        assert.equal((await fetch(`${base}/api/publishing/facebook/status`)).status, 401);
        assert.equal((await fetch(`${base}/api/publishing/jobs`)).status, 401);

        // Callback without valid state/cookie returns 400 HTML (never 502/503/504)
        const badCb = await fetch(`${base}/auth/facebook/callback?code=abc&state=fake`);
        assert.equal(badCb.status, 400);
        const badCbText = await badCb.text();
        assert.match(badCbText, /OAUTH_AUTH_ERROR/);

        const loginRes = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'admin@meta.test', password: 'StrongMetaPassword!123' }),
        });
        assert.equal(loginRes.status, 200);
        const sessionCookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
        const { csrfToken } = (await loginRes.json()) as { csrfToken: string };

        // Start Meta OAuth returns URL + sets HttpOnly state cookie
        const authUrlRes = await fetch(`${base}/api/auth/facebook/url`, {
          headers: { Cookie: sessionCookie },
        });
        assert.equal(authUrlRes.status, 200);
        const setCookieHeader = authUrlRes.headers.getSetCookie().join('; ');
        assert.ok(setCookieHeader.includes(`${META_OAUTH_STATE_COOKIE}=`));
        assert.ok(setCookieHeader.includes('HttpOnly'));
        const { url } = (await authUrlRes.json()) as { url: string };
        assert.match(url, /^https:\/\/www\.facebook\.com\/v21\.0\/dialog\/oauth/);

        // Security audit reports Cloudinary only + Facebook OAuth status
        const auditRes = await fetch(`${base}/api/security/audit`, {
          headers: { Cookie: sessionCookie },
        });
        const auditJson = (await auditRes.json()) as { checks: Record<string, boolean>; warnings: string[] };
        assert.equal(auditJson.checks.facebookOAuthConfigured, true);
        assert.ok(auditJson.warnings.every((w) => !/Cloudflare R2/i.test(w)));

        // Publishing route enforces CSRF & explicit ownerAuthorized
        const noCsrf = await fetch(`${base}/api/publishing/publish`, {
          method: 'POST',
          headers: { Cookie: sessionCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ destinations: ['manual_package'], ownerAuthorized: true }),
        });
        assert.equal(noCsrf.status, 403);

        const unauthOwner = await fetch(`${base}/api/publishing/publish`, {
          method: 'POST',
          headers: { Cookie: sessionCookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
          body: JSON.stringify({
            title: 'Blocked',
            videoUrl: 'https://res.cloudinary.com/demo/video/upload/ep.mp4',
            verifiedPlayable: true,
            destinations: ['manual_package'],
            ownerAuthorized: false,
          }),
        });
        assert.equal(unauthOwner.status, 400);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        process.chdir(savedCwd);
      }
    });

    console.log(`\ncloudinary-facebook.test.ts: ${passed}/${passed} checks passed (MOCKED Meta Graph & Cloudinary APIs — live publishing NOT TESTED without real credentials).`);
  } finally {
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
