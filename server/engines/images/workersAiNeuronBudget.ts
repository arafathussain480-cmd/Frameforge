import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defaultImageQuotaLedger, type ImageQuotaLedger } from './quotaLedger.ts';

/**
 * Immutable Cloudflare Workers AI Free-tier daily Neuron ceiling.
 * Shared across ALL Workers AI models on the account (resets 00:00 UTC).
 *
 * Source: Cloudflare Workers AI pricing docs
 *   - Free allocation: 10,000 Neurons/day
 *   - Workers Free plan hard-stops at 10,000 Neurons/day
 *   - Workers Paid plan bills overages ($0.011 / 1,000 Neurons) — NEVER enabled here
 */
export const CLOUDFLARE_WORKERS_AI_FREE_DAILY_NEURONS = 10_000;

/**
 * Conservative fallback estimate per FLUX.2 Klein 4B image request when
 * external ImageQuotaLedger records do not contain provider-reported Neurons.
 * Based on official docs (~104.20 Neurons/MP output + input image MP margin).
 */
export const FLUX_FALLBACK_ESTIMATED_NEURONS_PER_REQUEST = 250;

export type WorkersAiUsageSource = 'provider_reported' | 'estimated_unreported';
export type WorkersAiReservationStatus = 'reserved' | 'succeeded' | 'failed' | 'quota_blocked';

export interface WorkersAiNeuronRecord {
  id: string;
  requestId: string;
  idempotencyKey: string | null;
  provider: string;
  modelId: string;
  dayUtc: string;
  status: WorkersAiReservationStatus;
  estimatedNeurons: number;
  reportedNeurons: number | null;
  usageSource: WorkersAiUsageSource;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkersAiGraphqlSyncState {
  dayUtc: string;
  totalActualNeurons: number;
  syncedAt: string;
  source: 'cloudflare_graphql_ai_inference_adaptive_groups';
}

interface BudgetFileState {
  version: 1;
  records: WorkersAiNeuronRecord[];
  graphqlSyncByDay: Record<string, WorkersAiGraphqlSyncState>;
}

export interface WorkersAiDailyNeuronStatus {
  dayUtc: string;
  hardFreeLimitNeurons: typeof CLOUDFLARE_WORKERS_AI_FREE_DAILY_NEURONS;
  effectiveDailyLimitNeurons: number;
  paidPlanBlocked: boolean;
  /** Sum of Neurons explicitly reported by Cloudflare inline/response headers (NOT estimates). */
  reportedNeuronsUsed: number;
  /** Sum of conservative estimates for in-flight, unreported-success, and failed calls. */
  estimatedUnreportedNeurons: number;
  /** External FLUX requests from ImageQuotaLedger (reported + conservative fallback estimate). */
  externalFluxReportedNeurons: number;
  externalFluxEstimatedUnreportedNeurons: number;
  /** Optional actual daily total synced from Cloudflare GraphQL Analytics API (if queried). */
  graphqlReportedDailyNeurons: number | null;
  graphqlSyncedAt: string | null;
  /**
   * Conservative accounted total used for hard-stop gating:
   * max(graphqlReportedDailyNeurons ?? 0, allReported + allEstimatedUnreported).
   */
  totalAccountedNeurons: number;
  remainingNeurons: number;
  recordCountToday: number;
  quotaBlockedCountToday: number;
  inFlightCount: number;
  usageIsFullyConfirmed: boolean;
}

export interface ReserveNeuronsInput {
  requestId: string;
  idempotencyKey?: string | null;
  provider: string;
  modelId: string;
  estimatedNeurons: number;
}

export interface ReserveNeuronsResult {
  allowed: boolean;
  reason:
    | 'ok'
    | 'paid_plan_forbidden'
    | 'invalid_estimate'
    | 'daily_neuron_limit_reached'
    | 'duplicate_in_progress';
  message: string;
  record: WorkersAiNeuronRecord | null;
  status: WorkersAiDailyNeuronStatus;
}

function utcDayKey(iso = new Date().toISOString()): string {
  return iso.slice(0, 10);
}

function defaultBudgetFilePath(): string {
  return path.resolve(process.cwd(), 'data', 'cloudflare-workers-ai-neurons.json');
}

function clampNeuronLimit(rawEnv: NodeJS.ProcessEnv): number {
  const parsed = Number(rawEnv.CLOUDFLARE_AI_DAILY_NEURON_LIMIT ?? '');
  if (Number.isFinite(parsed) && parsed > 0) {
    // NEVER allow env configuration to exceed the Free-tier 10,000 Neurons/day cap.
    return Math.min(CLOUDFLARE_WORKERS_AI_FREE_DAILY_NEURONS, Math.floor(parsed));
  }
  return CLOUDFLARE_WORKERS_AI_FREE_DAILY_NEURONS;
}

function isPaidPlanFlagged(env: NodeJS.ProcessEnv): boolean {
  const paid = (env.CLOUDFLARE_AI_PAID_PLAN ?? '').trim().toLowerCase() === 'true';
  const overage = (env.CLOUDFLARE_AI_ALLOW_OVERAGE ?? '').trim().toLowerCase() === 'true';
  return paid || overage;
}

export function extractReportedNeuronsFromResponse(
  headers?: Headers | null,
  jsonBody?: unknown,
): { reportedNeurons: number | null; usageSource: WorkersAiUsageSource } {
  if (headers) {
    for (const name of ['cf-ai-neurons', 'x-neurons-used', 'cf-neurons-used']) {
      const raw = headers.get(name);
      if (!raw) continue;
      const num = Number(raw.trim());
      if (Number.isFinite(num) && num >= 0) {
        return { reportedNeurons: num, usageSource: 'provider_reported' };
      }
    }
  }

  if (jsonBody && typeof jsonBody === 'object') {
    const obj = jsonBody as Record<string, unknown>;
    const nestedUsage =
      obj.usage && typeof obj.usage === 'object' ? (obj.usage as Record<string, unknown>) : null;
    const nestedResult =
      obj.result && typeof obj.result === 'object' ? (obj.result as Record<string, unknown>) : null;
    const nestedResultUsage =
      nestedResult?.usage && typeof nestedResult.usage === 'object'
        ? (nestedResult.usage as Record<string, unknown>)
        : null;

    const candidates = [
      nestedUsage?.neurons,
      nestedUsage?.total_neurons,
      nestedResultUsage?.neurons,
      nestedResultUsage?.total_neurons,
      nestedResult?.neurons,
      obj.neurons,
      obj.total_neurons,
      obj.usage_neurons,
      obj.cost_neurons,
    ];
    for (const c of candidates) {
      if (typeof c === 'number' && Number.isFinite(c) && c >= 0) {
        return { reportedNeurons: c, usageSource: 'provider_reported' };
      }
    }
  }

  return { reportedNeurons: null, usageSource: 'estimated_unreported' };
}

function countsTowardAccountedBudget(status: WorkersAiReservationStatus): boolean {
  // Reserved (in-flight), succeeded, and failed upstream calls count conservatively
  // so error loops cannot silently exhaust the 10,000 Neurons/day allowance.
  return status === 'reserved' || status === 'succeeded' || status === 'failed';
}

export interface WorkersAiNeuronBudgetOptions {
  filePath?: string;
  env?: NodeJS.ProcessEnv;
  imageQuotaLedger?: ImageQuotaLedger | null;
  includeExternalFluxLedger?: boolean;
  nowFn?: () => Date;
}

export class WorkersAiNeuronBudget {
  private readonly filePath: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly imageQuotaLedger: ImageQuotaLedger | null;
  private readonly includeExternalFluxLedger: boolean;
  private readonly nowFn: () => Date;
  private readonly inFlightIds = new Set<string>();
  private readonly inFlightIdempotencyKeys = new Set<string>();
  private mutexChain: Promise<unknown> = Promise.resolve();

  constructor(options: WorkersAiNeuronBudgetOptions = {}) {
    this.filePath = options.filePath ?? defaultBudgetFilePath();
    this.env = options.env ?? process.env;
    this.includeExternalFluxLedger = options.includeExternalFluxLedger ?? true;
    this.imageQuotaLedger =
      options.imageQuotaLedger !== undefined
        ? options.imageQuotaLedger
        : this.includeExternalFluxLedger
          ? defaultImageQuotaLedger
          : null;
    this.nowFn = options.nowFn ?? (() => new Date());
  }

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutexChain.then(fn, fn);
    this.mutexChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private loadState(): BudgetFileState {
    if (!fs.existsSync(this.filePath)) {
      return { version: 1, records: [], graphqlSyncByDay: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<BudgetFileState>;
      return {
        version: 1,
        records: Array.isArray(parsed.records) ? parsed.records : [],
        graphqlSyncByDay:
          parsed.graphqlSyncByDay && typeof parsed.graphqlSyncByDay === 'object'
            ? parsed.graphqlSyncByDay
            : {},
      };
    } catch {
      return { version: 1, records: [], graphqlSyncByDay: {} };
    }
  }

  private saveState(state: BudgetFileState): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }

  private async readExternalFluxUsageForDay(dayUtc: string): Promise<{
    reportedNeurons: number;
    estimatedUnreportedNeurons: number;
    unreportedCount: number;
  }> {
    if (!this.includeExternalFluxLedger || !this.imageQuotaLedger) {
      return { reportedNeurons: 0, estimatedUnreportedNeurons: 0, unreportedCount: 0 };
    }
    try {
      const todayRecords = await this.imageQuotaLedger.listRecordsForDayUtc(dayUtc);
      let reportedNeurons = 0;
      let estimatedUnreportedNeurons = 0;
      let unreportedCount = 0;
      for (const rec of todayRecords) {
        if (rec.status !== 'reserved' && rec.status !== 'succeeded' && rec.status !== 'failed') continue;
        if (rec.usageSource === 'provider_reported' && typeof rec.neuronsUsed === 'number') {
          reportedNeurons += rec.neuronsUsed;
        } else {
          estimatedUnreportedNeurons += FLUX_FALLBACK_ESTIMATED_NEURONS_PER_REQUEST;
          unreportedCount += 1;
        }
      }
      return { reportedNeurons, estimatedUnreportedNeurons, unreportedCount };
    } catch {
      // Never block on optional external summary read error; local ledger still enforces cap.
      return { reportedNeurons: 0, estimatedUnreportedNeurons: 0, unreportedCount: 0 };
    }
  }

  private async computeStatus(state: BudgetFileState, dayUtc: string): Promise<WorkersAiDailyNeuronStatus> {
    const effectiveDailyLimitNeurons = clampNeuronLimit(this.env);
    const paidPlanBlocked = isPaidPlanFlagged(this.env);
    const todayRecords = state.records.filter((r) => r.dayUtc === dayUtc);

    let reportedNeuronsUsed = 0;
    let estimatedUnreportedNeurons = 0;
    let quotaBlockedCountToday = 0;
    let unreportedCount = 0;

    for (const rec of todayRecords) {
      if (rec.status === 'quota_blocked') {
        quotaBlockedCountToday += 1;
        continue;
      }
      if (!countsTowardAccountedBudget(rec.status)) continue;
      if (rec.usageSource === 'provider_reported' && typeof rec.reportedNeurons === 'number') {
        reportedNeuronsUsed += rec.reportedNeurons;
      } else {
        estimatedUnreportedNeurons += Math.max(0, rec.estimatedNeurons);
        unreportedCount += 1;
      }
    }

    const external = await this.readExternalFluxUsageForDay(dayUtc);
    const localAccounted =
      reportedNeuronsUsed +
      estimatedUnreportedNeurons +
      external.reportedNeurons +
      external.estimatedUnreportedNeurons;

    const sync = state.graphqlSyncByDay[dayUtc] ?? null;
    const graphqlReportedDailyNeurons = sync ? sync.totalActualNeurons : null;
    const totalAccountedNeurons = Math.max(graphqlReportedDailyNeurons ?? 0, localAccounted);
    const remainingNeurons = paidPlanBlocked
      ? 0
      : Math.max(0, effectiveDailyLimitNeurons - totalAccountedNeurons);

    return {
      dayUtc,
      hardFreeLimitNeurons: CLOUDFLARE_WORKERS_AI_FREE_DAILY_NEURONS,
      effectiveDailyLimitNeurons,
      paidPlanBlocked,
      reportedNeuronsUsed: Math.round(reportedNeuronsUsed * 100) / 100,
      estimatedUnreportedNeurons: Math.round(estimatedUnreportedNeurons * 100) / 100,
      externalFluxReportedNeurons: Math.round(external.reportedNeurons * 100) / 100,
      externalFluxEstimatedUnreportedNeurons: Math.round(external.estimatedUnreportedNeurons * 100) / 100,
      graphqlReportedDailyNeurons,
      graphqlSyncedAt: sync?.syncedAt ?? null,
      totalAccountedNeurons: Math.round(totalAccountedNeurons * 100) / 100,
      remainingNeurons: Math.round(remainingNeurons * 100) / 100,
      recordCountToday: todayRecords.length,
      quotaBlockedCountToday,
      inFlightCount: this.inFlightIds.size,
      usageIsFullyConfirmed: unreportedCount === 0 && external.unreportedCount === 0,
    };
  }

  public async getDailyStatus(dayUtc?: string): Promise<WorkersAiDailyNeuronStatus> {
    return this.withMutex(async () => {
      const targetDay = dayUtc ?? utcDayKey(this.nowFn().toISOString());
      const state = this.loadState();
      return this.computeStatus(state, targetDay);
    });
  }

  public async reserve(input: ReserveNeuronsInput): Promise<ReserveNeuronsResult> {
    return this.withMutex(async () => {
      const nowIso = this.nowFn().toISOString();
      const dayUtc = utcDayKey(nowIso);
      const state = this.loadState();
      const currentStatus = await this.computeStatus(state, dayUtc);
      const idemKey = input.idempotencyKey?.trim() || null;

      if (isPaidPlanFlagged(this.env)) {
        const msg =
          'Cloudflare Workers AI paid/overage flags are forbidden under FrameForge $0 policy. Disable CLOUDFLARE_AI_PAID_PLAN and CLOUDFLARE_AI_ALLOW_OVERAGE.';
        return {
          allowed: false,
          reason: 'paid_plan_forbidden',
          message: msg,
          record: null,
          status: currentStatus,
        };
      }

      if (!Number.isFinite(input.estimatedNeurons) || input.estimatedNeurons <= 0) {
        return {
          allowed: false,
          reason: 'invalid_estimate',
          message: 'A positive estimatedNeurons value is required before calling Cloudflare Workers AI.',
          record: null,
          status: currentStatus,
        };
      }

      if (idemKey && this.inFlightIdempotencyKeys.has(idemKey)) {
        return {
          allowed: false,
          reason: 'duplicate_in_progress',
          message: `Duplicate Cloudflare Workers AI request already in flight (${idemKey}).`,
          record: null,
          status: currentStatus,
        };
      }

      const estimatedNeurons = Math.ceil(input.estimatedNeurons);
      const projected = currentStatus.totalAccountedNeurons + estimatedNeurons;

      if (projected > currentStatus.effectiveDailyLimitNeurons) {
        const msg = `Cloudflare Workers AI free daily limit reached (${currentStatus.totalAccountedNeurons} accounted + ${estimatedNeurons} requested > ${currentStatus.effectiveDailyLimitNeurons} Neurons/day cap on ${dayUtc} UTC; hard free ceiling is ${CLOUDFLARE_WORKERS_AI_FREE_DAILY_NEURONS} Neurons/day). Stopped before sending request.`;
        const blockedRec: WorkersAiNeuronRecord = {
          id: `cfn_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
          requestId: input.requestId,
          idempotencyKey: idemKey,
          provider: input.provider,
          modelId: input.modelId,
          dayUtc,
          status: 'quota_blocked',
          estimatedNeurons,
          reportedNeurons: null,
          usageSource: 'estimated_unreported',
          errorMessage: msg,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        state.records.push(blockedRec);
        if (state.records.length > 5000) state.records = state.records.slice(-5000);
        this.saveState(state);
        return {
          allowed: false,
          reason: 'daily_neuron_limit_reached',
          message: msg,
          record: blockedRec,
          status: await this.computeStatus(state, dayUtc),
        };
      }

      const reserved: WorkersAiNeuronRecord = {
        id: `cfn_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
        requestId: input.requestId,
        idempotencyKey: idemKey,
        provider: input.provider,
        modelId: input.modelId,
        dayUtc,
        status: 'reserved',
        estimatedNeurons,
        reportedNeurons: null,
        usageSource: 'estimated_unreported',
        errorMessage: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.inFlightIds.add(reserved.id);
      if (idemKey) this.inFlightIdempotencyKeys.add(idemKey);
      state.records.push(reserved);
      if (state.records.length > 5000) state.records = state.records.slice(-5000);
      this.saveState(state);

      return {
        allowed: true,
        reason: 'ok',
        message: 'Neurons reserved within Cloudflare Workers AI Free daily allowance.',
        record: reserved,
        status: await this.computeStatus(state, dayUtc),
      };
    });
  }

  public async finalize(input: {
    recordId: string;
    idempotencyKey?: string | null;
    status: 'succeeded' | 'failed' | 'quota_blocked';
    reportedNeurons: number | null;
    errorMessage?: string | null;
  }): Promise<WorkersAiDailyNeuronStatus> {
    return this.withMutex(async () => {
      this.inFlightIds.delete(input.recordId);
      if (input.idempotencyKey) this.inFlightIdempotencyKeys.delete(input.idempotencyKey);
      const nowIso = this.nowFn().toISOString();
      const state = this.loadState();
      const idx = state.records.findIndex((r) => r.id === input.recordId);
      if (idx >= 0) {
        const hasReported =
          typeof input.reportedNeurons === 'number' &&
          Number.isFinite(input.reportedNeurons) &&
          input.reportedNeurons >= 0;
        state.records[idx] = {
          ...state.records[idx],
          status: input.status,
          reportedNeurons: hasReported ? input.reportedNeurons : null,
          usageSource: hasReported ? 'provider_reported' : 'estimated_unreported',
          errorMessage: input.errorMessage ?? null,
          updatedAt: nowIso,
        };
        this.saveState(state);
      }
      return this.computeStatus(state, utcDayKey(nowIso));
    });
  }

  /**
   * Optional actual-usage sync against Cloudflare's GraphQL Analytics API
   * (`aiInferenceAdaptiveGroups`). Never called automatically without explicit
   * operator authorization and an Account Analytics Read token.
   */
  public async syncActualUsageFromCloudflareGraphql(options: {
    accountId: string;
    apiToken: string;
    dayUtc?: string;
    fetchImpl?: typeof fetch;
  }): Promise<
    | { ok: true; dayUtc: string; totalActualNeurons: number; syncedAt: string }
    | { ok: false; error: string }
  > {
    const accountId = options.accountId.trim();
    const apiToken = options.apiToken.trim();
    if (!accountId || !apiToken) {
      return { ok: false, error: 'Missing Cloudflare accountId or Analytics Read API token.' };
    }
    const dayUtc = options.dayUtc ?? utcDayKey(this.nowFn().toISOString());
    const fetchFn = options.fetchImpl ?? fetch;

    const query = `query GetWorkersAINeurons($accountTag: String!, $datetimeStart: String!, $datetimeEnd: String!) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          aiInferenceAdaptiveGroups(
            limit: 1000
            filter: { datetime_geq: $datetimeStart, datetime_leq: $datetimeEnd }
          ) {
            sum { totalNeurons }
          }
        }
      }
    }`;

    try {
      const res = await fetchFn('https://api.cloudflare.com/client/v4/graphql', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          query,
          variables: {
            accountTag: accountId,
            datetimeStart: `${dayUtc}T00:00:00Z`,
            datetimeEnd: `${dayUtc}T23:59:59Z`,
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        return { ok: false, error: `Cloudflare GraphQL Analytics returned HTTP ${res.status}.` };
      }
      const payload = (await res.json()) as {
        errors?: Array<{ message?: string }>;
        data?: {
          viewer?: {
            accounts?: Array<{
              aiInferenceAdaptiveGroups?: Array<{ sum?: { totalNeurons?: number } }>;
            }>;
          };
        };
      };
      if (Array.isArray(payload.errors) && payload.errors.length > 0) {
        return { ok: false, error: payload.errors[0]?.message ?? 'GraphQL query error.' };
      }
      const groups = payload.data?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups ?? [];
      let total = 0;
      for (const g of groups) {
        const n = g.sum?.totalNeurons;
        if (typeof n === 'number' && Number.isFinite(n) && n >= 0) total += n;
      }
      const syncedAt = this.nowFn().toISOString();
      await this.withMutex(async () => {
        const state = this.loadState();
        state.graphqlSyncByDay[dayUtc] = {
          dayUtc,
          totalActualNeurons: Math.round(total * 100) / 100,
          syncedAt,
          source: 'cloudflare_graphql_ai_inference_adaptive_groups',
        };
        this.saveState(state);
      });
      return { ok: true, dayUtc, totalActualNeurons: Math.round(total * 100) / 100, syncedAt };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}

export const defaultWorkersAiNeuronBudget = new WorkersAiNeuronBudget();
