import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { createApp } from '../server.ts';
import { hashPassword } from '../server/auth.ts';
import { getRepository } from '../server/db/index.ts';
import {
  ImageQuotaLedger,
  QuotaPersistenceError,
  UnifiedQuotaGovernance,
  defaultQuotaGovernance,
  getDefaultGovernanceConfigs,
} from '../server/engines/images/quotaLedger.ts';
import { FREE_TIER_LIMITS } from '../server/config/freeTierLimits.ts';
import { runFreeTierChain } from '../server/engines/fallback/freeTierChain.ts';
import {
  REMOVED_INVALID_OPENROUTER_MODELS,
  VERIFIED_FREE_OPENROUTER_MODELS,
  isAllowlistedFreeOpenRouterModel,
} from '../server/engines/fallback/openRouterClient.ts';
import { planCartoonEpisodeWithAi } from '../server/engines/cartoon2d/storyPlanner.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

function makeInMemoryPgPool() {
  let nextId = 1;
  const ledgerRows: Array<{
    id: number;
    operation: string;
    metadata_json: unknown;
    created_at: string;
  }> = [];

  const pool = {
    query: async (sql: string, values?: unknown[]) => {
      if (/INSERT INTO usage_ledger/i.test(sql)) {
        const params = values ?? [];
        const operation = String(params[3] ?? '');
        const rawJson = String(params[6] ?? params[4] ?? '{}');
        // Handle both 6-param (persistConfigToPostgres) and 8-param (usage event) inserts.
        const isConfig = operation.startsWith('governance_config:');
        const jsonText = isConfig ? String(params[4] ?? '{}') : String(params[6] ?? '{}');
        const createdAt = isConfig ? String(params[5] ?? new Date().toISOString()) : String(params[7] ?? new Date().toISOString());
        ledgerRows.push({
          id: nextId++,
          operation,
          metadata_json: JSON.parse(jsonText),
          created_at: createdAt,
        });
        return { rows: [] };
      }
      if (/WHERE operation LIKE 'governance_config:%'/i.test(sql)) {
        const rows = ledgerRows
          .filter((r) => r.operation.startsWith('governance_config:'))
          .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
        return { rows };
      }
      if (/WHERE operation LIKE 'governance:%'/i.test(sql)) {
        const monthStart = String((values ?? [])[0] ?? '1970-01-01T00:00:00.000Z');
        const rows = ledgerRows
          .filter((r) => r.operation.startsWith('governance:') && r.created_at >= monthStart)
          .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
        return { rows: rows.map((r) => ({ metadata_json: r.metadata_json })) };
      }
      return { rows: [] };
    },
  } as unknown as Pool;

  return { pool, ledgerRows };
}

async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-planning-quota-'));
  const realGovPath = path.resolve(process.cwd(), 'data', 'quota-governance.json');
  const hadRealGov = fs.existsSync(realGovPath);
  const realGovBackup = hadRealGov ? fs.readFileSync(realGovPath) : null;
  const realStatePath = path.resolve(process.cwd(), 'data', 'state.json');
  const hadRealState = fs.existsSync(realStatePath);
  const realStateBackup = hadRealState ? fs.readFileSync(realStatePath) : null;
  const savedGeminiKey = process.env.GEMINI_API_KEY;
  const savedOrKey = process.env.OPENROUTER_API_KEY;
  const savedStateFile = process.env.STATE_FILE;

  try {
    await test('Defaults have positive editable limits, separate categories, and fail-closed verified=false', () => {
      const defaults = getDefaultGovernanceConfigs();
      assert.equal(FREE_TIER_LIMITS.gemini_planning.dailyLimit, 50);
      assert.equal(FREE_TIER_LIMITS.openrouter_planning.dailyLimit, 50);
      assert.equal(defaults.gemini_planning.verified, false);
      assert.equal(defaults.openrouter_planning.verified, false);
      assert.notEqual(defaults.gemini_planning.category, defaults.openrouter_planning.category);
      assert.notEqual(defaults.gemini_planning.provider, defaults.openrouter_planning.provider);
    });

    await test('Unverified gemini_planning and openrouter_planning both fail closed with exact blocker messages', async () => {
      const img = new ImageQuotaLedger({ filePath: path.join(tmp, 'img1.json'), usePostgres: false });
      const gov = new UnifiedQuotaGovernance({ imageLedger: img, filePath: path.join(tmp, 'gov1.json'), usePostgres: false });

      const g = await gov.checkAndRecordUsage({
        category: 'gemini_planning',
        provider: 'google-gemini-api',
        units: 1,
        usageSource: 'estimated_unreported',
      });
      assert.equal(g.allowed, false);
      assert.equal(g.reason, 'unverified_limit');
      assert.equal(g.message, 'Gemini Story / Planning fails closed until free-tier cap is verified in Settings.');

      const o = await gov.checkAndRecordUsage({
        category: 'openrouter_planning',
        provider: 'openrouter-free',
        units: 1,
        usageSource: 'estimated_unreported',
      });
      assert.equal(o.allowed, false);
      assert.equal(o.reason, 'unverified_limit');
      assert.equal(o.message, 'OpenRouter Free Planning fails closed until free-tier cap is verified in Settings.');

      // Cannot verify zero limits
      const zeroAttempt = await gov.updateCategoryConfig(
        'gemini_planning',
        { dailyLimit: 0, monthlyLimit: 0, verified: true },
        'admin-1',
      );
      assert.equal(zeroAttempt.verified, false);
      assert.equal(zeroAttempt.verifiedAt, null);
    });

    await test('Verified limits persist and reload cleanly after simulated server restart (file mode & PostgreSQL mode)', async () => {
      // File mode persistence across fresh instance
      const govFile = path.join(tmp, 'gov-restart.json');
      const imgFile = path.join(tmp, 'img-restart.json');
      const govA = new UnifiedQuotaGovernance({
        imageLedger: new ImageQuotaLedger({ filePath: imgFile, usePostgres: false }),
        filePath: govFile,
        usePostgres: false,
      });
      await govA.updateCategoryConfig(
        'gemini_planning',
        { dailyLimit: 20, monthlyLimit: 400, verified: true, note: 'Checked AI Studio' },
        'admin_u1',
      );
      await govA.updateCategoryConfig(
        'openrouter_planning',
        { dailyLimit: 50, monthlyLimit: 1000, verified: true, note: 'Checked OpenRouter' },
        'admin_u1',
      );
      const govB = new UnifiedQuotaGovernance({
        imageLedger: new ImageQuotaLedger({ filePath: imgFile, usePostgres: false }),
        filePath: govFile,
        usePostgres: false,
      });
      const summaryB = await govB.getSummary();
      const gB = summaryB.categories.find((c) => c.config.category === 'gemini_planning')!;
      const oB = summaryB.categories.find((c) => c.config.category === 'openrouter_planning')!;
      assert.equal(gB.config.verified, true);
      assert.equal(gB.config.dailyLimit, 20);
      assert.equal(gB.config.verifiedBy, 'admin_u1');
      assert.equal(gB.resetTimezone, 'America/Los_Angeles');
      assert.equal(oB.config.verified, true);
      assert.equal(oB.config.dailyLimit, 50);
      assert.equal(oB.resetTimezone, 'UTC');

      // PostgreSQL mode persistence across container wipe (new empty JSON file + same PG pool)
      const { pool, ledgerRows } = makeInMemoryPgPool();
      const pgInstance1 = new UnifiedQuotaGovernance({
        imageLedger: new ImageQuotaLedger({ filePath: path.join(tmp, 'pg-img1.json'), usePostgres: false }),
        filePath: path.join(tmp, 'pg-gov-before-restart.json'),
        usePostgres: true,
        poolOverride: pool,
      });
      await pgInstance1.updateCategoryConfig(
        'gemini_planning',
        { dailyLimit: 25, monthlyLimit: 500, verified: true, note: 'Verified PG Gemini' },
        'admin_pg',
      );
      await pgInstance1.updateCategoryConfig(
        'openrouter_planning',
        { dailyLimit: 40, monthlyLimit: 800, verified: true, note: 'Verified PG OpenRouter' },
        'admin_pg',
      );
      const resEv = await pgInstance1.checkAndRecordUsage({
        category: 'openrouter_planning',
        provider: 'openrouter-free',
        units: 1,
        usageSource: 'estimated_unreported',
        reserveOnly: true,
      });
      assert.equal(resEv.allowed, true);
      await pgInstance1.finalizeUsageEvent(resEv.event.id, 'succeeded');
      assert.ok(ledgerRows.some((r) => r.operation === 'governance_config:gemini_planning'));
      assert.ok(ledgerRows.some((r) => r.operation === 'governance_config:openrouter_planning'));
      assert.ok(ledgerRows.some((r) => r.operation === 'governance:openrouter_planning'));

      // Brand-new instance pointing at an EMPTY local JSON file (simulates Render container wipe!)
      const pgInstanceAfterRestart = new UnifiedQuotaGovernance({
        imageLedger: new ImageQuotaLedger({ filePath: path.join(tmp, 'pg-img2.json'), usePostgres: false }),
        filePath: path.join(tmp, 'pg-gov-after-restart.json'),
        usePostgres: true,
        poolOverride: pool,
      });
      const reloaded = await pgInstanceAfterRestart.getSummary();
      const gPg = reloaded.categories.find((c) => c.config.category === 'gemini_planning')!;
      const oPg = reloaded.categories.find((c) => c.config.category === 'openrouter_planning')!;
      assert.equal(gPg.config.verified, true, 'Gemini verified flag must survive ephemeral container wipe via Postgres');
      assert.equal(gPg.config.dailyLimit, 25);
      assert.equal(gPg.config.verifiedBy, 'admin_pg');
      assert.equal(gPg.config.note, 'Verified PG Gemini');
      assert.ok(gPg.config.verifiedAt, 'verifiedAt must survive restart via Postgres');
      assert.equal(oPg.config.verified, true, 'OpenRouter verified flag must survive ephemeral container wipe via Postgres');
      assert.equal(oPg.config.dailyLimit, 40);
      assert.equal(oPg.config.note, 'Verified PG OpenRouter');
      assert.equal(oPg.dailyUsed, 1, 'Finalized OpenRouter usage must survive ephemeral container wipe via Postgres');

      const diagAfterRestart = await pgInstanceAfterRestart.getDiagnostics({ forceRefresh: true });
      const dGemRestart = diagAfterRestart.planningCategories.find((c) => c.category === 'gemini_planning')!;
      const dOrRestart = diagAfterRestart.planningCategories.find((c) => c.category === 'openrouter_planning')!;
      assert.equal(dGemRestart.persistedSource, 'postgres');
      assert.equal(dGemRestart.verified, true);
      assert.equal(dGemRestart.note, 'Verified PG Gemini');
      assert.ok(dGemRestart.verifiedAt);
      assert.equal(dGemRestart.runtimeMatchesPersisted, true);
      assert.equal(dOrRestart.persistedSource, 'postgres');
      assert.equal(dOrRestart.verified, true);
      assert.equal(dOrRestart.note, 'Verified PG OpenRouter');
      assert.equal(dOrRestart.runtimeMatchesPersisted, true);
    });

    await test('story_script enforces unverified block, verified pass, Gemini->OpenRouter fallback, OpenRouter exhaustion pause, and paid model block', async () => {
      // Reset default gov file cleanly inside try/finally
      if (fs.existsSync(realGovPath)) fs.unlinkSync(realGovPath);

      // 1) Both unverified -> story_script blocks BOTH providers cleanly
      delete process.env.GEMINI_API_KEY;
      process.env.OPENROUTER_API_KEY = 'sk-or-test-mock-key-000111222';
      let fetchCalls = 0;
      const mockEpFetch: typeof fetch = async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({
            model: 'z-ai/glm-5.3:free',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: 'Quota Verified Story',
                    synopsis: 'A story planned under verified free quota.',
                    storyArc: { hook: 'h', setup: 's', conflict: 'c', climax: 'cl', resolution: 'r' },
                    characters: [
                      {
                        id: 'mira',
                        name: 'Mira',
                        role: 'lead',
                        description: 'Inventor',
                        personality: 'Bright',
                        voiceId: 'Kore',
                        voiceStyle: 'Bright',
                        palette: { skinHex: '#F1C7A3', hairHex: '#1F2937', shirtHex: '#3B82F6', pantsHex: '#1E293B', accentHex: '#F59E0B' },
                      },
                    ],
                    scenes: [
                      {
                        title: 'Opening',
                        durationSeconds: 15,
                        backgroundPreset: 'sunny_park',
                        backgroundDescription: 'Park',
                        timeOfDay: 'day',
                        cameraMove: 'static',
                        transitionOut: 'fade',
                        actionSummary: 'Mira waves',
                        characters: [{ characterId: 'mira', positionX: 0, facing: 'right', expression: 'happy', action: 'wave' }],
                        dialogue: [{ speakerId: 'mira', text: 'Hello!', emotion: 'happy' }],
                        musicMood: 'upbeat',
                        sfxTag: 'ding',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      };

      await assert.rejects(
        () =>
          planCartoonEpisodeWithAi(
            { prompt: 'Blocked test', targetDurationSeconds: 15, sceneCount: 1, language: 'en-US' },
            { openRouterFetch: mockEpFetch },
          ),
        /fails closed until free-tier cap is verified/i,
      );
      assert.equal(fetchCalls, 0, 'Unverified quota MUST block before any upstream HTTP call');

      // 2) Verify Gemini (cap 1/day) and OpenRouter (cap 1/day) separately
      await defaultQuotaGovernance.updateCategoryConfig(
        'gemini_planning',
        { dailyLimit: 1, monthlyLimit: 10, verified: true, note: 'Test Gemini cap' },
        'admin-test',
      );
      await defaultQuotaGovernance.updateCategoryConfig(
        'openrouter_planning',
        { dailyLimit: 1, monthlyLimit: 10, verified: true, note: 'Test OpenRouter cap' },
        'admin-test',
      );

      // Consume Gemini's 1 daily request directly
      const gUse = await defaultQuotaGovernance.checkAndRecordUsage({
        category: 'gemini_planning',
        provider: 'google-gemini-api',
        units: 1,
        usageSource: 'provider_reported',
      });
      assert.equal(gUse.allowed, true);

      // Gemini quota is now exhausted, OpenRouter quota is still 0/1 -> MUST fall back to OpenRouter!
      process.env.GEMINI_API_KEY = 'fake-gemini-key-exhausted';
      let geminiCalled = false;
      const ep = await planCartoonEpisodeWithAi(
        { prompt: 'Fallback test', targetDurationSeconds: 15, sceneCount: 1, language: 'en-US' },
        {
          geminiClientOverride: {
            interactions: {
              create: async () => {
                geminiCalled = true;
                throw new Error('Should not be called while Gemini quota is exhausted');
              },
            },
          } as never,
          openRouterFetch: mockEpFetch,
        },
      );
      assert.equal(geminiCalled, false);
      assert.equal(fetchCalls, 1);
      assert.equal(ep.title, 'Quota Verified Story');

      // 3) Now OpenRouter quota is also 1/1 -> MUST pause cleanly without calling upstream
      await assert.rejects(
        () =>
          planCartoonEpisodeWithAi(
            { prompt: 'Both exhausted test', targetDurationSeconds: 15, sceneCount: 1, language: 'en-US' },
            { openRouterFetch: mockEpFetch },
          ),
        /daily free limit reached/i,
      );
      assert.equal(fetchCalls, 1, 'Exhausted OpenRouter quota MUST pause before upstream HTTP call');

      // 4) Global pause blocks even verified categories
      await defaultQuotaGovernance.updateCategoryConfig(
        'openrouter_planning',
        { dailyLimit: 10, monthlyLimit: 100, verified: true },
        'admin-test',
      );
      await defaultQuotaGovernance.setGlobalPaused(true, 'admin-test');
      const pausedRes = await defaultQuotaGovernance.checkAndRecordUsage({
        category: 'openrouter_planning',
        provider: 'openrouter-free',
        units: 1,
        usageSource: 'estimated_unreported',
      });
      assert.equal(pausedRes.allowed, false);
      assert.equal(pausedRes.reason, 'global_paused');
      await defaultQuotaGovernance.setGlobalPaused(false, 'admin-test');

      // 5) Paid model & unlisted model remain blocked even with verified quota
      const paidChain = await runFreeTierChain({
        job: 'story_script',
        candidates: [
          {
            id: 'paid-1',
            label: 'Paid Model',
            provider: 'paid-vendor',
            model: 'openai/gpt-4o',
            requiresPaidCredits: true,
            quotaCategory: 'openrouter_planning',
            available: true,
            execute: async () => 'must-never-run',
          },
        ],
      });
      assert.equal(paidChain.ok, false);
      assert.equal(paidChain.pausedCleanly, true);
      assert.equal(paidChain.attempts[0]?.status, 'blocked_paid');

      // 6) Model eligibility is checked independently from quota eligibility
      for (const bad of REMOVED_INVALID_OPENROUTER_MODELS) {
        assert.equal(isAllowlistedFreeOpenRouterModel(bad), false);
      }
      assert.equal(isAllowlistedFreeOpenRouterModel('openai/gpt-4o'), false);
      assert.equal(isAllowlistedFreeOpenRouterModel('google/lyria-4'), false);
      for (const good of VERIFIED_FREE_OPENROUTER_MODELS) {
        assert.equal(good.promptPricing, '0');
        assert.equal(good.completionPricing, '0');
        assert.equal(good.requestPricing, '0');
        assert.equal(isAllowlistedFreeOpenRouterModel(good.id), true);
      }
    });

    await test('Admin PATCH /api/quota/governance enforces RBAC, rejects verifying zero caps with 400, and returns persisted verified summary', async () => {
      if (fs.existsSync(realGovPath)) fs.unlinkSync(realGovPath);
      const repo = getRepository();
      const adminEmail = `quota-admin-${Date.now()}@example.com`;
      const viewerEmail = `quota-viewer-${Date.now()}@example.com`;
      const passHash = hashPassword('StrongPass!12345');

      const nowIso = new Date().toISOString();
      await repo.createUser({
        id: `usr_qa_${Date.now()}`,
        email: adminEmail,
        role: 'admin',
        passwordHash: passHash,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      await repo.createUser({
        id: `usr_qv_${Date.now()}`,
        email: viewerEmail,
        role: 'viewer',
        passwordHash: passHash,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      const app = createApp();
      const server = app.listen(0);
      const port = (server.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;

      try {
        const login = async (email: string) => {
          const r = await fetch(`${base}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password: 'StrongPass!12345' }),
          });
          assert.equal(r.status, 200);
          const body = (await r.json()) as { csrfToken?: string };
          const setCookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
          const cookie = setCookies.length > 0
            ? setCookies.map((c) => c.split(';')[0]).join('; ')
            : (r.headers.get('set-cookie') ?? '').split(';')[0];
          return { cookie, csrfToken: body.csrfToken ?? '' };
        };

        const adminAuth = await login(adminEmail);
        const viewerAuth = await login(viewerEmail);
        const headersFor = (auth: { cookie: string; csrfToken: string }) => ({
          'Content-Type': 'application/json',
          Cookie: auth.cookie,
          ...(auth.csrfToken ? { 'X-CSRF-Token': auth.csrfToken } : {}),
        });

        // Viewer forbidden
        const forbidden = await fetch(`${base}/api/quota/governance`, {
          method: 'PATCH',
          headers: headersFor(viewerAuth),
          body: JSON.stringify({ category: 'gemini_planning', dailyLimit: 10, monthlyLimit: 100, verified: true }),
        });
        assert.equal(forbidden.status, 403);

        // Zero-cap verification rejected with 400
        const zeroRes = await fetch(`${base}/api/quota/governance`, {
          method: 'PATCH',
          headers: headersFor(adminAuth),
          body: JSON.stringify({ category: 'gemini_planning', dailyLimit: 0, monthlyLimit: 0, verified: true }),
        });
        assert.equal(zeroRes.status, 400);

        // Valid admin verification succeeds and persists on GET
        const okRes = await fetch(`${base}/api/quota/governance`, {
          method: 'PATCH',
          headers: headersFor(adminAuth),
          body: JSON.stringify({
            category: 'openrouter_planning',
            dailyLimit: 50,
            monthlyLimit: 1000,
            verified: true,
            note: 'Verified via admin API test',
          }),
        });
        assert.equal(okRes.status, 200);
        const getRes = await fetch(`${base}/api/quota/governance`, {
          headers: { Cookie: adminAuth.cookie },
        });
        assert.equal(getRes.status, 200);
        const summary = (await getRes.json()) as {
          categories: Array<{ config: { category: string; verified: boolean; dailyLimit: number } }>;
        };
        const orCat = summary.categories.find((c) => c.config.category === 'openrouter_planning');
        const gemCat = summary.categories.find((c) => c.config.category === 'gemini_planning');
        assert.equal(orCat?.config.verified, true);
        assert.equal(orCat?.config.dailyLimit, 50);
        assert.equal(gemCat?.config.verified, false, 'Verifying OpenRouter must NOT verify Gemini');

        // Diagnostics endpoint enforces RBAC (401 unauth, 403 viewer, 200 admin) and leaks zero secrets
        const unauthDiag = await fetch(`${base}/api/quota/diagnostics`);
        assert.equal(unauthDiag.status, 401);
        const viewerDiag = await fetch(`${base}/api/quota/diagnostics`, {
          headers: { Cookie: viewerAuth.cookie },
        });
        assert.equal(viewerDiag.status, 403);

        process.env.OPENROUTER_API_KEY = 'sk-or-super-secret-value-must-never-leak';
        delete process.env.GEMINI_API_KEY;
        const adminDiagRes = await fetch(`${base}/api/quota/diagnostics`, {
          headers: { Cookie: adminAuth.cookie },
        });
        assert.equal(adminDiagRes.status, 200);
        const diagRaw = await adminDiagRes.text();
        assert.equal(diagRaw.includes('sk-or-super-secret-value-must-never-leak'), false, 'Diagnostics MUST NOT leak API keys');
        assert.equal(diagRaw.includes('DATABASE_URL='), false);
        const diag = JSON.parse(diagRaw) as {
          runtimeEnvironment: string;
          persistenceBackend: string;
          planningCategories: Array<{
            category: string;
            verified: boolean;
            persistedSource: string;
            runtimeMatchesPersisted: boolean;
            apiKeyConfigured: boolean;
            note: string;
            exactBlockReason: string | null;
          }>;
        };
        assert.equal(diag.persistenceBackend, 'file');
        const dOr = diag.planningCategories.find((c) => c.category === 'openrouter_planning')!;
        const dGem = diag.planningCategories.find((c) => c.category === 'gemini_planning')!;
        assert.equal(dOr.verified, true);
        assert.equal(dOr.note, 'Verified via admin API test');
        assert.equal(dOr.persistedSource, 'file');
        assert.equal(dOr.runtimeMatchesPersisted, true);
        assert.equal(dOr.apiKeyConfigured, true);
        assert.equal(dOr.exactBlockReason, null);
        assert.equal(dGem.verified, false);
        assert.equal(dGem.apiKeyConfigured, false);
        assert.equal(dGem.exactBlockReason, 'unverified_limit');
      } finally {
        server.close();
      }
    });

    await test('Postgres staleness TTL refresh, fail-loud write errors, and sanitized read error diagnostics', async () => {
      const { pool } = makeInMemoryPgPool();
      const workerAFile = path.join(tmp, 'pg-worker-a.json');
      const workerBFile = path.join(tmp, 'pg-worker-b.json');

      const workerA = new UnifiedQuotaGovernance({
        imageLedger: new ImageQuotaLedger({ filePath: path.join(tmp, 'pg-w-img-a.json'), usePostgres: false }),
        filePath: workerAFile,
        usePostgres: true,
        poolOverride: pool,
        configCacheTtlMs: 25,
      });
      const workerB = new UnifiedQuotaGovernance({
        imageLedger: new ImageQuotaLedger({ filePath: path.join(tmp, 'pg-w-img-b.json'), usePostgres: false }),
        filePath: workerBFile,
        usePostgres: true,
        poolOverride: pool,
        configCacheTtlMs: 25,
      });

      // Worker B initially sees unverified (hydrated & cached)
      const initialCheck = await workerB.checkAndRecordUsage({
        category: 'openrouter_planning',
        provider: 'openrouter-free',
        units: 1,
        usageSource: 'estimated_unreported',
      });
      assert.equal(initialCheck.allowed, false);
      assert.equal(initialCheck.reason, 'unverified_limit');

      // Worker A verifies OpenRouter in shared Postgres (separate local JSON file)
      await workerA.updateCategoryConfig(
        'openrouter_planning',
        { dailyLimit: 30, monthlyLimit: 600, verified: true, note: 'Verified by worker A' },
        'admin-worker-a',
      );

      // After TTL expires, Worker B MUST pick up the new PG config automatically without restarting
      await new Promise((r) => setTimeout(r, 40));
      const afterRefresh = await workerB.checkAndRecordUsage({
        category: 'openrouter_planning',
        provider: 'openrouter-free',
        units: 1,
        usageSource: 'estimated_unreported',
      });
      assert.equal(afterRefresh.allowed, true, 'Worker B must re-hydrate verified config from Postgres after TTL');
      const bDiag = await workerB.getDiagnostics({ forceRefresh: true });
      const bOr = bDiag.planningCategories.find((c) => c.category === 'openrouter_planning')!;
      assert.equal(bOr.persistedSource, 'postgres');
      assert.equal(bOr.runtimeMatchesPersisted, true);
      assert.equal(bOr.persistedVerified, true);
      assert.equal(bOr.persistedDailyLimit, 30);

      // Simulated PG write failure MUST throw QuotaPersistenceError and NOT falsely write verified=true locally
      const failWriteFile = path.join(tmp, 'pg-write-fail.json');
      const failingWritePool = {
        query: async (sql: string) => {
          if (/INSERT INTO usage_ledger/i.test(sql)) {
            const e = Object.assign(
              new Error('password auth failed for postgres://secret:pass@neon.tech/db'),
              { code: '57P01' },
            );
            throw e;
          }
          return { rows: [] };
        },
      } as unknown as Pool;
      const failWriteGov = new UnifiedQuotaGovernance({
        imageLedger: new ImageQuotaLedger({ filePath: path.join(tmp, 'pg-wf-img.json'), usePostgres: false }),
        filePath: failWriteFile,
        usePostgres: true,
        poolOverride: failingWritePool,
      });
      await assert.rejects(
        () =>
          failWriteGov.updateCategoryConfig(
            'gemini_planning',
            { dailyLimit: 20, monthlyLimit: 400, verified: true },
            'admin-fail',
          ),
        (err: unknown) => err instanceof QuotaPersistenceError && err.statusCode === 503,
      );
      const wfDiag = await failWriteGov.getDiagnostics({ forceRefresh: true });
      assert.equal(wfDiag.databaseConnected, false);
      assert.ok(wfDiag.lastPgWriteError, 'Diagnostics must record sanitized PG write error');
      assert.equal(wfDiag.lastPgWriteError?.includes('secret:pass'), false, 'DB credentials must be redacted');
      assert.equal(wfDiag.planningCategories[0].verified, false, 'Failed PG write must NOT leave verified=true in runtime');
      assert.equal(fs.existsSync(failWriteFile), false, 'Failed PG write must NOT persist verified=true to local disk');

      // Simulated PG read failure records sanitized lastPgReadError and keeps fail-closed behavior
      const failingReadPool = {
        query: async () => {
          throw Object.assign(new Error('connection refused postgres://admin:topsecret@db.internal/app'), {
            code: 'ECONNREFUSED',
          });
        },
      } as unknown as Pool;
      const failReadGov = new UnifiedQuotaGovernance({
        imageLedger: new ImageQuotaLedger({ filePath: path.join(tmp, 'pg-rf-img.json'), usePostgres: false }),
        filePath: path.join(tmp, 'pg-read-fail.json'),
        usePostgres: true,
        poolOverride: failingReadPool,
      });
      const rfDiag = await failReadGov.getDiagnostics({ forceRefresh: true });
      assert.equal(rfDiag.databaseConnected, false);
      assert.ok(rfDiag.lastPgReadError);
      assert.equal(rfDiag.lastPgReadError?.includes('topsecret'), false);
      assert.equal(rfDiag.planningCategories.find((c) => c.category === 'gemini_planning')?.exactBlockReason, 'unverified_limit');
    });

    console.log(`\nplanning-quota-verification.test.ts: ${passed}/${passed} checks passed (REAL Express RBAC + REAL file persistence + mocked PG pool & OpenRouter completions).`);
  } finally {
    if (hadRealGov && realGovBackup) fs.writeFileSync(realGovPath, realGovBackup);
    else if (fs.existsSync(realGovPath)) fs.unlinkSync(realGovPath);
    if (hadRealState && realStateBackup) fs.writeFileSync(realStatePath, realStateBackup);
    else if (fs.existsSync(realStatePath)) fs.unlinkSync(realStatePath);
    if (savedGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedGeminiKey;
    if (savedOrKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = savedOrKey;
    if (savedStateFile === undefined) delete process.env.STATE_FILE;
    else process.env.STATE_FILE = savedStateFile;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
