import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CLOUDFLARE_WORKERS_AI_FREE_DAILY_NEURONS,
  FLUX_FALLBACK_ESTIMATED_NEURONS_PER_REQUEST,
  WorkersAiNeuronBudget,
  extractReportedNeuronsFromResponse,
} from '../server/engines/images/workersAiNeuronBudget.ts';
import { ImageQuotaLedger } from '../server/engines/images/quotaLedger.ts';

async function withTempDir(fn: (dir: string) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-neuron-budget-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  await withTempDir(async (dir) => {
    const budgetFile = path.join(dir, 'neurons.json');

    // 1. Immutable 10,000 cap cannot be raised by env var
    const clampedHigh = new WorkersAiNeuronBudget({
      filePath: budgetFile,
      env: { CLOUDFLARE_AI_DAILY_NEURON_LIMIT: '99999' },
      includeExternalFluxLedger: false,
    });
    const highStatus = await clampedHigh.getDailyStatus();
    assert.equal(highStatus.hardFreeLimitNeurons, CLOUDFLARE_WORKERS_AI_FREE_DAILY_NEURONS);
    assert.equal(highStatus.effectiveDailyLimitNeurons, 10_000);

    // 2. Paid/overage flags block immediately
    const paidBudget = new WorkersAiNeuronBudget({
      filePath: budgetFile,
      env: { CLOUDFLARE_AI_PAID_PLAN: 'true' },
      includeExternalFluxLedger: false,
    });
    const paidRes = await paidBudget.reserve({
      requestId: 'paid-block-1',
      provider: 'cloudflare-workers-ai',
      modelId: '@cf/leonardo/phoenix-1.0',
      estimatedNeurons: 500,
    });
    assert.equal(paidRes.allowed, false);
    assert.equal(paidRes.reason, 'paid_plan_forbidden');
    assert.equal(paidRes.status.remainingNeurons, 0);

    // 3. Separate tracking of provider-reported vs estimated unreported usage + hard stop at 10,000
    let clock = new Date('2026-12-31T10:00:00Z');
    const budget = new WorkersAiNeuronBudget({
      filePath: budgetFile,
      env: {},
      includeExternalFluxLedger: false,
      nowFn: () => clock,
    });

    const r1 = await budget.reserve({
      requestId: 'rep-1',
      provider: 'cloudflare-workers-ai',
      modelId: '@cf/leonardo/lucid-origin',
      estimatedNeurons: 3_000,
    });
    assert.equal(r1.allowed, true);
    assert.ok(r1.record);
    // Provider reports exact 2,400 Neurons
    const s1 = await budget.finalize({
      recordId: r1.record.id,
      status: 'succeeded',
      reportedNeurons: 2_400,
    });
    assert.equal(s1.reportedNeuronsUsed, 2_400);
    assert.equal(s1.estimatedUnreportedNeurons, 0);
    assert.equal(s1.totalAccountedNeurons, 2_400);
    assert.equal(s1.usageIsFullyConfirmed, true);

    const r2 = await budget.reserve({
      requestId: 'unrep-2',
      provider: 'cloudflare-workers-ai',
      modelId: '@cf/leonardo/phoenix-1.0',
      estimatedNeurons: 4_500,
    });
    assert.equal(r2.allowed, true);
    assert.ok(r2.record);
    // Provider omits actual Neurons (binary PNG) -> MUST remain estimated_unreported!
    const s2 = await budget.finalize({
      recordId: r2.record.id,
      status: 'succeeded',
      reportedNeurons: null,
    });
    assert.equal(s2.reportedNeuronsUsed, 2_400);
    assert.equal(s2.estimatedUnreportedNeurons, 4_500);
    assert.equal(s2.totalAccountedNeurons, 6_900);
    assert.equal(s2.remainingNeurons, 3_100);
    assert.equal(s2.usageIsFullyConfirmed, false);

    // 4. Failed call keeps conservative reservation so error loops cannot burn allowance
    const rFail = await budget.reserve({
      requestId: 'fail-3',
      provider: 'cloudflare-workers-ai',
      modelId: '@cf/leonardo/phoenix-1.0',
      estimatedNeurons: 1_000,
    });
    assert.equal(rFail.allowed, true);
    assert.ok(rFail.record);
    const sFail = await budget.finalize({
      recordId: rFail.record.id,
      status: 'failed',
      reportedNeurons: null,
      errorMessage: 'HTTP 500',
    });
    assert.equal(sFail.totalAccountedNeurons, 7_900);
    assert.equal(sFail.remainingNeurons, 2_100);

    // 5. Next request exceeding 10,000 Neurons/day is blocked BEFORE any upstream call
    const blocked = await budget.reserve({
      requestId: 'over-cap-4',
      provider: 'cloudflare-workers-ai',
      modelId: '@cf/leonardo/phoenix-1.0',
      estimatedNeurons: 2_500,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, 'daily_neuron_limit_reached');
    assert.equal(blocked.status.quotaBlockedCountToday, 1);

    // 6. GraphQL Analytics actual-usage sync raises accounted floor when higher than local ledger
    const syncRes = await budget.syncActualUsageFromCloudflareGraphql({
      accountId: 'acct-123',
      apiToken: 'analytics-token',
      dayUtc: '2026-12-31',
      fetchImpl: async (url, init) => {
        assert.equal(String(url), 'https://api.cloudflare.com/client/v4/graphql');
        const body = JSON.parse(String(init?.body ?? '{}'));
        assert.ok(String(body.query).includes('aiInferenceAdaptiveGroups'));
        return new Response(
          JSON.stringify({
            data: {
              viewer: {
                accounts: [
                  {
                    aiInferenceAdaptiveGroups: [
                      { sum: { totalNeurons: 6_200 } },
                      { sum: { totalNeurons: 3_100 } },
                    ],
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });
    assert.equal(syncRes.ok, true);
    if (syncRes.ok) assert.equal(syncRes.totalActualNeurons, 9_300);

    const afterSync = await budget.getDailyStatus('2026-12-31');
    assert.equal(afterSync.graphqlReportedDailyNeurons, 9_300);
    assert.equal(afterSync.totalAccountedNeurons, 9_300);
    assert.equal(afterSync.remainingNeurons, 700);

    // 7. UTC day rollover resets daily allowance cleanly
    clock = new Date('2027-01-01T00:00:05Z');
    const nextDay = await budget.getDailyStatus();
    assert.equal(nextDay.dayUtc, '2027-01-01');
    assert.equal(nextDay.totalAccountedNeurons, 0);
    assert.equal(nextDay.remainingNeurons, 10_000);

    // 8. External ImageQuotaLedger FLUX records are automatically included in shared 10k budget
    const fluxLedgerFile = path.join(dir, 'flux-ledger.json');
    const fluxLedger = new ImageQuotaLedger({ filePath: fluxLedgerFile, usePostgres: false });
    await fluxLedger.updateSettings({
      budgetVerified: true,
      dailyRequestLimit: 20,
      monthlyRequestLimit: 100,
      maxConcurrentRequests: 1,
      actorUserId: 'test-admin',
    });
    const fluxRes = await fluxLedger.reserveRequest({
      requestId: 'flux-1',
      purpose: 'scene',
      referenceCount: 0,
    });
    assert.equal(fluxRes.allowed, true);
    await fluxLedger.finalizeRequest({
      recordId: fluxRes.record.id,
      requestId: 'flux-1',
      status: 'succeeded',
      retryCount: 0,
      usageSource: 'estimated_unreported',
      neuronsUsed: null,
    });

    const sharedBudget = new WorkersAiNeuronBudget({
      filePath: path.join(dir, 'shared-neurons.json'),
      env: {},
      imageQuotaLedger: fluxLedger,
      includeExternalFluxLedger: true,
    });
    const sharedStatus = await sharedBudget.getDailyStatus();
    assert.equal(sharedStatus.externalFluxEstimatedUnreportedNeurons, FLUX_FALLBACK_ESTIMATED_NEURONS_PER_REQUEST);
    assert.equal(sharedStatus.usageIsFullyConfirmed, false);
    assert.equal(sharedStatus.totalAccountedNeurons, FLUX_FALLBACK_ESTIMATED_NEURONS_PER_REQUEST);
  });

  // 9. Response neuron extraction helper (headers & JSON)
  const fromHeader = extractReportedNeuronsFromResponse(new Headers({ 'cf-ai-neurons': '321.5' }), null);
  assert.deepEqual(fromHeader, { reportedNeurons: 321.5, usageSource: 'provider_reported' });
  const fromJson = extractReportedNeuronsFromResponse(new Headers(), { usage: { neurons: 412 } });
  assert.deepEqual(fromJson, { reportedNeurons: 412, usageSource: 'provider_reported' });
  const missing = extractReportedNeuronsFromResponse(new Headers(), { result: { image: 'abc' } });
  assert.deepEqual(missing, { reportedNeurons: null, usageSource: 'estimated_unreported' });

  console.log('PASS: WorkersAiNeuronBudget enforces immutable 10,000 Neurons/day cap, separates reported vs estimated usage, syncs GraphQL Analytics, and includes external FLUX ledger usage.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
