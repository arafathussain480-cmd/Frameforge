import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getPool } from '../../../db/client.ts';

function isPostgresEnabled(): boolean {
  return (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres';
}

/**
 * Official Sogni Monthly Boost free allowance:
 *   - Up to 400 free Spark per month (claimed when balance < 800, resets UTC monthly)
 *   - 1 Spark = $0.005 USD informational valuation; FrameForge enforces $0 max USD spend.
 *   - Paid Spark (premiumCredit), SOGNI tokens, Unlimited subscriptions, and auto top-ups
 *     are strictly DISABLED and BLOCKED in FrameForge.
 */
export const SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT = 400;
export const SOGNI_SPARK_USD_REFERENCE_VALUE = 0.005;
export const SOGNI_KREA_BASE_SPARK_COST = 1.22;
export const DEFAULT_SOGNI_RESERVE_RATIO = 0.70;

export type SogniSparkUsageSource = 'provider_settled' | 'provider_estimated' | 'local_estimated';
export type SogniSparkReservationStatus = 'reserved' | 'succeeded' | 'failed' | 'quota_blocked';

export interface SogniAccountEligibilitySnapshot {
  checkedAt: string;
  username: string | null;
  emailVerified: boolean;
  paymentVerifiedOrExempt: boolean;
  requiresPaymentVerification: boolean;
  freeSparkAvailable: number;
  premiumSparkBalance: number;
  settledSparkBalance: number;
  totalNetSparkBalance: number;
  sogniTokenBalance: number;
  eligibleForFreeGeneration: boolean;
  blockingReason: string | null;
  statusCategory?: 'verified_eligible' | 'blocked_free_eligibility' | 'missing_credentials' | 'policy_blocked';
}

export interface SogniSparkUsageRecord {
  id: string;
  requestId: string;
  idempotencyKey: string | null;
  jobId: string | null;
  modelId: string;
  task: string;
  dayUtc: string;
  monthUtc: string;
  status: SogniSparkReservationStatus;
  tokenType: 'spark';
  billingMode: 'tokens';
  freeCreditOnly: true;
  estimatedSpark: number;
  actualSpark: number | null;
  usageSource: SogniSparkUsageSource;
  costUsd: 0;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

interface SparkBudgetFileState {
  version: 1;
  records: SogniSparkUsageRecord[];
  accountSnapshot: SogniAccountEligibilitySnapshot | null;
}

export interface SogniSparkReservePolicy {
  reserveRatio: number;
  reservedSpark: number;
  spendableSpark: number;
  remainingDaysInCycle: number;
  sustainableDailyAllowance: number;
  dailyPacingEnforced: boolean;
}

export interface SogniSparkMonthlyStatus {
  monthUtc: string;
  dayUtc: string;
  resetsAtMonthlyUtc: string;
  hardFreeMonthlyLimitSpark: typeof SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT;
  effectiveMonthlyLimitSpark: number;
  effectiveDailyLimitSpark: number | null;
  maxSpendUsd: 0;
  freeCreditOnlyMode: true;
  paidSparkBlocked: boolean;
  paidFallbackEnabled: false;
  monthlyAccountedSpark: number;
  monthlyEstimatedOnlySpark: number;
  monthlySettledSpark: number;
  dailyAccountedSpark: number;
  remainingMonthlySpark: number;
  remainingDailySpark: number | null;
  pausedQuotaExhausted: boolean;
  inFlightCount: number;
  quotaBlockedCountMonth: number;
  recordCountMonth: number;
  accountSnapshot: SogniAccountEligibilitySnapshot | null;
  reservePolicy: SogniSparkReservePolicy;
}

export interface ReserveSparkInput {
  requestId: string;
  idempotencyKey?: string | null;
  modelId: string;
  task?: string;
  estimatedSpark: number;
  enforceReservePacing?: boolean;
}

export type ReserveSparkRejectionReason =
  | 'ok'
  | 'paid_spark_forbidden'
  | 'payment_verification_required'
  | 'invalid_estimate'
  | 'monthly_spark_limit_reached'
  | 'daily_spark_limit_reached'
  | 'account_free_spark_exhausted'
  | 'duplicate_in_progress'
  | 'reserve_pacing_limit_reached';

export interface ReserveSparkResult {
  allowed: boolean;
  reason: ReserveSparkRejectionReason;
  message: string;
  record: SogniSparkUsageRecord | null;
  status: SogniSparkMonthlyStatus;
}

export function daysLeftInUtcMonth(isoOrDate: string | Date = new Date()): number {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const totalDays = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const curDay = d.getUTCDate();
  return Math.max(1, totalDays - curDay + 1);
}

export function parseSogniReserveRatio(rawEnv: NodeJS.ProcessEnv): number {
  const raw = (rawEnv.SOGNI_SPARK_RESERVE_RATIO ?? '').trim();
  if (!raw) return DEFAULT_SOGNI_RESERVE_RATIO;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 0.95) {
    return Math.round(parsed * 1000) / 1000;
  }
  return DEFAULT_SOGNI_RESERVE_RATIO;
}

function utcDayKey(iso = new Date().toISOString()): string {
  return iso.slice(0, 10);
}

function utcMonthKey(iso = new Date().toISOString()): string {
  return iso.slice(0, 7);
}

export function nextUtcMonthResetIso(monthUtc: string): string {
  const [yStr, mStr] = monthUtc.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) {
    return new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString();
  }
  return new Date(Date.UTC(y, m, 1, 0, 0, 0, 0)).toISOString();
}

function defaultBudgetFilePath(): string {
  return path.resolve(process.cwd(), 'data', 'sogni-spark-budget.json');
}

function clampMonthlySparkLimit(rawEnv: NodeJS.ProcessEnv): number {
  const parsed = Number(rawEnv.SOGNI_MONTHLY_FREE_SPARK_LIMIT ?? '');
  if (Number.isFinite(parsed) && parsed > 0) {
    // NEVER allow env configuration to exceed the official 400 free Spark/month cap.
    return Math.min(SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT, Math.floor(parsed));
  }
  return SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT;
}

function clampDailySparkLimit(rawEnv: NodeJS.ProcessEnv): number | null {
  const parsed = Number(rawEnv.SOGNI_DAILY_FREE_SPARK_LIMIT ?? '');
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.min(SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT, Math.floor(parsed));
  }
  return null;
}

export function isSogniPaidModeFlagged(env: NodeJS.ProcessEnv): boolean {
  const paidSpark = (env.SOGNI_ALLOW_PAID_SPARK ?? '').trim().toLowerCase() === 'true';
  const useSub = (env.SOGNI_USE_SUBSCRIPTION ?? '').trim().toLowerCase() === 'true';
  const autoTopUp = (env.SOGNI_AUTO_TOP_UP ?? '').trim().toLowerCase() === 'true';
  const spendRaw = Number(env.SOGNI_MAX_SPEND_USD ?? '0');
  const maxSpendPositive = Number.isFinite(spendRaw) && spendRaw > 0;
  return paidSpark || useSub || autoTopUp || maxSpendPositive;
}

function countsTowardSparkBudget(status: SogniSparkReservationStatus): boolean {
  return status === 'reserved' || status === 'succeeded' || status === 'failed';
}

export interface SogniSparkBudgetOptions {
  filePath?: string;
  env?: NodeJS.ProcessEnv;
  nowFn?: () => Date;
  usePostgresOverride?: boolean;
}

export class SogniSparkBudget {
  private readonly filePath: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly nowFn: () => Date;
  private readonly usePostgresOverride?: boolean;
  private readonly inFlightIds = new Set<string>();
  private readonly inFlightIdempotencyKeys = new Set<string>();
  private mutexChain: Promise<unknown> = Promise.resolve();

  constructor(options: SogniSparkBudgetOptions = {}) {
    this.filePath = options.filePath ?? defaultBudgetFilePath();
    this.env = options.env ?? process.env;
    this.nowFn = options.nowFn ?? (() => new Date());
    this.usePostgresOverride = options.usePostgresOverride;
  }

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutexChain.then(fn, fn);
    this.mutexChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private isPg(): boolean {
    return this.usePostgresOverride ?? isPostgresEnabled();
  }

  private loadState(): SparkBudgetFileState {
    if (!fs.existsSync(this.filePath)) {
      return { version: 1, records: [], accountSnapshot: null };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<SparkBudgetFileState>;
      return {
        version: 1,
        records: Array.isArray(parsed.records) ? parsed.records : [],
        accountSnapshot: parsed.accountSnapshot ?? null,
      };
    } catch {
      return { version: 1, records: [], accountSnapshot: null };
    }
  }

  private saveState(state: SparkBudgetFileState): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }

  private async syncRecordToPg(rec: SogniSparkUsageRecord): Promise<void> {
    if (!this.isPg()) return;
    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO sogni_spark_ledger (
           id, request_id, idempotency_key, job_id, model_id, task, day_utc, month_utc,
           status, estimated_spark, actual_spark, usage_source, cost_usd, error_message,
           created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         ON CONFLICT (id) DO UPDATE SET
           job_id = EXCLUDED.job_id,
           status = EXCLUDED.status,
           actual_spark = EXCLUDED.actual_spark,
           usage_source = EXCLUDED.usage_source,
           error_message = EXCLUDED.error_message,
           updated_at = EXCLUDED.updated_at`,
        [
          rec.id,
          rec.requestId,
          rec.idempotencyKey,
          rec.jobId,
          rec.modelId,
          rec.task,
          rec.dayUtc,
          rec.monthUtc,
          rec.status,
          rec.estimatedSpark,
          rec.actualSpark,
          rec.usageSource,
          0,
          rec.errorMessage,
          rec.createdAt,
          rec.updatedAt,
        ],
      );
    } catch {
      // File ledger stays authoritative even if optional PG table is not migrated yet.
    }
  }

  private computeStatus(
    state: SparkBudgetFileState,
    monthUtc: string,
    dayUtc: string,
  ): SogniSparkMonthlyStatus {
    const effectiveMonthlyLimitSpark = clampMonthlySparkLimit(this.env);
    const effectiveDailyLimitSpark = clampDailySparkLimit(this.env);
    const paidSparkBlocked = isSogniPaidModeFlagged(this.env);

    const monthRecords = state.records.filter((r) => r.monthUtc === monthUtc);
    let monthlySettledSpark = 0;
    let monthlyEstimatedOnlySpark = 0;
    let dailyAccountedSpark = 0;
    let quotaBlockedCountMonth = 0;

    for (const rec of monthRecords) {
      if (rec.status === 'quota_blocked') {
        quotaBlockedCountMonth += 1;
        continue;
      }
      if (!countsTowardSparkBudget(rec.status)) continue;

      const amount =
        rec.usageSource === 'provider_settled' && typeof rec.actualSpark === 'number'
          ? rec.actualSpark
          : Math.max(0, rec.estimatedSpark);

      if (rec.usageSource === 'provider_settled' && typeof rec.actualSpark === 'number') {
        monthlySettledSpark += rec.actualSpark;
      } else {
        monthlyEstimatedOnlySpark += Math.max(0, rec.estimatedSpark);
      }

      if (rec.dayUtc === dayUtc) {
        dailyAccountedSpark += amount;
      }
    }

    const monthlyAccountedSpark = Math.round((monthlySettledSpark + monthlyEstimatedOnlySpark) * 1000) / 1000;
    dailyAccountedSpark = Math.round(dailyAccountedSpark * 1000) / 1000;

    const snap = state.accountSnapshot;
    const capRemainingMonthly = Math.max(0, effectiveMonthlyLimitSpark - monthlyAccountedSpark);
    const snapshotRemaining =
      snap && snap.freeSparkAvailable >= 0 ? Math.min(capRemainingMonthly, snap.freeSparkAvailable) : capRemainingMonthly;

    const remainingMonthlySpark = paidSparkBlocked
      ? 0
      : Math.round(Math.max(0, snapshotRemaining) * 1000) / 1000;

    const remainingDailySpark =
      effectiveDailyLimitSpark === null
        ? null
        : paidSparkBlocked
          ? 0
          : Math.round(Math.max(0, effectiveDailyLimitSpark - dailyAccountedSpark) * 1000) / 1000;

    const pausedQuotaExhausted =
      paidSparkBlocked ||
      remainingMonthlySpark <= 0 ||
      (remainingDailySpark !== null && remainingDailySpark <= 0) ||
      Boolean(snap && !snap.eligibleForFreeGeneration);

    const reserveRatio = parseSogniReserveRatio(this.env);
    const remainingDaysInCycle = daysLeftInUtcMonth(this.nowFn());
    const reservedSpark = Math.round(remainingMonthlySpark * reserveRatio * 1000) / 1000;
    const spendableSpark = Math.max(0, Math.round((remainingMonthlySpark - reservedSpark) * 1000) / 1000);
    const sustainableDailyAllowance = Math.round((spendableSpark / remainingDaysInCycle) * 1000) / 1000;
    const dailyPacingEnforced =
      (this.env.SOGNI_ENFORCE_RESERVE_PACING ?? '').trim().toLowerCase() === 'true';

    const reservePolicy: SogniSparkReservePolicy = {
      reserveRatio,
      reservedSpark,
      spendableSpark,
      remainingDaysInCycle,
      sustainableDailyAllowance,
      dailyPacingEnforced,
    };

    return {
      monthUtc,
      dayUtc,
      resetsAtMonthlyUtc: nextUtcMonthResetIso(monthUtc),
      hardFreeMonthlyLimitSpark: SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT,
      effectiveMonthlyLimitSpark,
      effectiveDailyLimitSpark,
      maxSpendUsd: 0,
      freeCreditOnlyMode: true,
      paidSparkBlocked,
      paidFallbackEnabled: false,
      monthlyAccountedSpark,
      monthlyEstimatedOnlySpark: Math.round(monthlyEstimatedOnlySpark * 1000) / 1000,
      monthlySettledSpark: Math.round(monthlySettledSpark * 1000) / 1000,
      dailyAccountedSpark,
      remainingMonthlySpark,
      remainingDailySpark,
      pausedQuotaExhausted,
      inFlightCount: this.inFlightIds.size,
      quotaBlockedCountMonth,
      recordCountMonth: monthRecords.length,
      accountSnapshot: snap,
      reservePolicy,
    };
  }

  public async getMonthlyStatus(monthUtc?: string, dayUtc?: string): Promise<SogniSparkMonthlyStatus> {
    return this.withMutex(async () => {
      const nowIso = this.nowFn().toISOString();
      const targetMonth = monthUtc ?? utcMonthKey(nowIso);
      const targetDay = dayUtc ?? utcDayKey(nowIso);
      const state = this.loadState();
      return this.computeStatus(state, targetMonth, targetDay);
    });
  }

  public async syncAccountSnapshot(
    snapshot: SogniAccountEligibilitySnapshot,
  ): Promise<SogniSparkMonthlyStatus> {
    return this.withMutex(async () => {
      const nowIso = this.nowFn().toISOString();
      const state = this.loadState();
      state.accountSnapshot = snapshot;
      this.saveState(state);
      return this.computeStatus(state, utcMonthKey(nowIso), utcDayKey(nowIso));
    });
  }

  public async reserve(input: ReserveSparkInput): Promise<ReserveSparkResult> {
    return this.withMutex(async () => {
      const nowIso = this.nowFn().toISOString();
      const dayUtc = utcDayKey(nowIso);
      const monthUtc = utcMonthKey(nowIso);
      const state = this.loadState();
      const currentStatus = this.computeStatus(state, monthUtc, dayUtc);
      const idemKey = input.idempotencyKey?.trim() || null;

      if (isSogniPaidModeFlagged(this.env)) {
        return {
          allowed: false,
          reason: 'paid_spark_forbidden',
          message:
            'Paid Spark, Unlimited subscription, auto top-up, or maxSpendUsd > 0 flags are forbidden under FrameForge strict $0 policy.',
          record: null,
          status: currentStatus,
        };
      }

      if (!Number.isFinite(input.estimatedSpark) || input.estimatedSpark <= 0) {
        return {
          allowed: false,
          reason: 'invalid_estimate',
          message: 'A positive estimatedSpark value is required before calling Sogni.',
          record: null,
          status: currentStatus,
        };
      }

      const estimatedSpark = Math.round(input.estimatedSpark * 1000) / 1000;
      const snap = state.accountSnapshot;

      if (snap && snap.requiresPaymentVerification) {
        return {
          allowed: false,
          reason: 'payment_verification_required',
          message:
            snap.blockingReason ??
            'Sogni account requires verified payment method eligibility before collecting or spending free Monthly Boost Spark.',
          record: null,
          status: currentStatus,
        };
      }

      if (snap && snap.freeSparkAvailable < estimatedSpark) {
        const msg = `Sogni free Spark balance exhausted (${snap.freeSparkAvailable} free Spark remaining < ${estimatedSpark} required; ${snap.premiumSparkBalance} paid Spark locked untouched under $0 policy).`;
        const blockedRec = this.createRecord(input, dayUtc, monthUtc, nowIso, 'quota_blocked', estimatedSpark, msg);
        state.records.push(blockedRec);
        if (state.records.length > 5000) state.records = state.records.slice(-5000);
        this.saveState(state);
        await this.syncRecordToPg(blockedRec);
        return {
          allowed: false,
          reason: 'account_free_spark_exhausted',
          message: msg,
          record: blockedRec,
          status: this.computeStatus(state, monthUtc, dayUtc),
        };
      }

      if (idemKey && this.inFlightIdempotencyKeys.has(idemKey)) {
        return {
          allowed: false,
          reason: 'duplicate_in_progress',
          message: `Duplicate Sogni generation request already in flight (${idemKey}).`,
          record: null,
          status: currentStatus,
        };
      }

      if (currentStatus.monthlyAccountedSpark + estimatedSpark > currentStatus.effectiveMonthlyLimitSpark) {
        const msg = `Sogni free monthly Spark cap reached (${currentStatus.monthlyAccountedSpark} + ${estimatedSpark} > ${currentStatus.effectiveMonthlyLimitSpark} Spark/mo for ${monthUtc} UTC; resets ${currentStatus.resetsAtMonthlyUtc}).`;
        const blockedRec = this.createRecord(input, dayUtc, monthUtc, nowIso, 'quota_blocked', estimatedSpark, msg);
        state.records.push(blockedRec);
        if (state.records.length > 5000) state.records = state.records.slice(-5000);
        this.saveState(state);
        await this.syncRecordToPg(blockedRec);
        return {
          allowed: false,
          reason: 'monthly_spark_limit_reached',
          message: msg,
          record: blockedRec,
          status: this.computeStatus(state, monthUtc, dayUtc),
        };
      }

      if (
        currentStatus.effectiveDailyLimitSpark !== null &&
        currentStatus.dailyAccountedSpark + estimatedSpark > currentStatus.effectiveDailyLimitSpark
      ) {
        const msg = `Sogni free daily Spark cap reached (${currentStatus.dailyAccountedSpark} + ${estimatedSpark} > ${currentStatus.effectiveDailyLimitSpark} Spark/day on ${dayUtc} UTC).`;
        const blockedRec = this.createRecord(input, dayUtc, monthUtc, nowIso, 'quota_blocked', estimatedSpark, msg);
        state.records.push(blockedRec);
        if (state.records.length > 5000) state.records = state.records.slice(-5000);
        this.saveState(state);
        await this.syncRecordToPg(blockedRec);
        return {
          allowed: false,
          reason: 'daily_spark_limit_reached',
          message: msg,
          record: blockedRec,
          status: this.computeStatus(state, monthUtc, dayUtc),
        };
      }

      const enforcePacing =
        input.enforceReservePacing ??
        ((this.env.SOGNI_ENFORCE_RESERVE_PACING ?? '').trim().toLowerCase() === 'true');

      if (enforcePacing) {
        if (estimatedSpark > currentStatus.reservePolicy.spendableSpark) {
          const msg = `Sogni conservative reserve policy active: request needs ${estimatedSpark} Spark but only ${currentStatus.reservePolicy.spendableSpark} spendable Spark available (${currentStatus.reservePolicy.reservedSpark} Spark reserved for critical reference conditioning).`;
          const blockedRec = this.createRecord(input, dayUtc, monthUtc, nowIso, 'quota_blocked', estimatedSpark, msg);
          state.records.push(blockedRec);
          if (state.records.length > 5000) state.records = state.records.slice(-5000);
          this.saveState(state);
          await this.syncRecordToPg(blockedRec);
          return {
            allowed: false,
            reason: 'reserve_pacing_limit_reached',
            message: msg,
            record: blockedRec,
            status: this.computeStatus(state, monthUtc, dayUtc),
          };
        }

        if (currentStatus.dailyAccountedSpark + estimatedSpark > currentStatus.reservePolicy.sustainableDailyAllowance) {
          const msg = `Sogni sustainable daily pacing cap reached (${currentStatus.dailyAccountedSpark} + ${estimatedSpark} > ${currentStatus.reservePolicy.sustainableDailyAllowance} Spark/day pacing limit; ${currentStatus.reservePolicy.remainingDaysInCycle} days remaining in cycle).`;
          const blockedRec = this.createRecord(input, dayUtc, monthUtc, nowIso, 'quota_blocked', estimatedSpark, msg);
          state.records.push(blockedRec);
          if (state.records.length > 5000) state.records = state.records.slice(-5000);
          this.saveState(state);
          await this.syncRecordToPg(blockedRec);
          return {
            allowed: false,
            reason: 'reserve_pacing_limit_reached',
            message: msg,
            record: blockedRec,
            status: this.computeStatus(state, monthUtc, dayUtc),
          };
        }
      }

      const reserved = this.createRecord(input, dayUtc, monthUtc, nowIso, 'reserved', estimatedSpark, null);
      this.inFlightIds.add(reserved.id);
      if (idemKey) this.inFlightIdempotencyKeys.add(idemKey);
      state.records.push(reserved);
      if (state.records.length > 5000) state.records = state.records.slice(-5000);
      this.saveState(state);
      await this.syncRecordToPg(reserved);

      return {
        allowed: true,
        reason: 'ok',
        message: 'Free Spark reserved within monthly $0 allowance.',
        record: reserved,
        status: this.computeStatus(state, monthUtc, dayUtc),
      };
    });
  }

  private createRecord(
    input: ReserveSparkInput,
    dayUtc: string,
    monthUtc: string,
    nowIso: string,
    status: SogniSparkReservationStatus,
    estimatedSpark: number,
    errorMessage: string | null,
  ): SogniSparkUsageRecord {
    return {
      id: `sgsp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      requestId: input.requestId,
      idempotencyKey: input.idempotencyKey?.trim() || null,
      jobId: null,
      modelId: input.modelId,
      task: input.task ?? 'artwork_generation',
      dayUtc,
      monthUtc,
      status,
      tokenType: 'spark',
      billingMode: 'tokens',
      freeCreditOnly: true,
      estimatedSpark,
      actualSpark: null,
      usageSource: 'local_estimated',
      costUsd: 0,
      errorMessage,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  public async finalize(input: {
    recordId: string;
    idempotencyKey?: string | null;
    status: 'succeeded' | 'failed' | 'quota_blocked';
    actualSpark: number | null;
    usageSource?: SogniSparkUsageSource;
    jobId?: string | null;
    errorMessage?: string | null;
  }): Promise<SogniSparkMonthlyStatus> {
    return this.withMutex(async () => {
      this.inFlightIds.delete(input.recordId);
      if (input.idempotencyKey) this.inFlightIdempotencyKeys.delete(input.idempotencyKey);
      const nowIso = this.nowFn().toISOString();
      const state = this.loadState();
      const idx = state.records.findIndex((r) => r.id === input.recordId);
      if (idx >= 0) {
        const prev = state.records[idx];
        const hasActual =
          typeof input.actualSpark === 'number' &&
          Number.isFinite(input.actualSpark) &&
          input.actualSpark >= 0;
        const updated: SogniSparkUsageRecord = {
          ...prev,
          status: input.status,
          jobId: input.jobId ?? prev.jobId,
          actualSpark: hasActual ? Math.round(input.actualSpark! * 1000) / 1000 : null,
          usageSource: hasActual ? (input.usageSource ?? 'provider_settled') : prev.usageSource,
          errorMessage: input.errorMessage ?? null,
          updatedAt: nowIso,
        };
        state.records[idx] = updated;
        if (input.status === 'succeeded' && state.accountSnapshot) {
          const spent = hasActual ? updated.actualSpark! : prev.estimatedSpark;
          state.accountSnapshot = {
            ...state.accountSnapshot,
            freeSparkAvailable: Math.max(
              0,
              Math.round((state.accountSnapshot.freeSparkAvailable - spent) * 1000) / 1000,
            ),
          };
        }
        this.saveState(state);
        await this.syncRecordToPg(updated);
      }
      return this.computeStatus(state, utcMonthKey(nowIso), utcDayKey(nowIso));
    });
  }
}

export const defaultSogniSparkBudget = new SogniSparkBudget();
