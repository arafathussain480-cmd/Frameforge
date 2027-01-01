import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import { getPool, sanitizeDbError } from '../../db/client.ts';
import {
  FLUX_MODEL_ID,
  FLUX_PROVIDER_ID,
  type ImageGenerationPurpose,
  type ImageQuotaSettings,
  type ImageUsageRecord,
  type ImageUsageStatus,
  type ImageUsageSummary,
} from './types.ts';
import {
  FREE_TIER_CRITICAL_PERCENT,
  FREE_TIER_LIMITS,
  FREE_TIER_WARN_PERCENT,
  getNextDailyResetIsoForCategory,
  getNextDailyResetUtcIso,
  getNextMonthlyResetUtcIso,
} from '../../config/freeTierLimits.ts';

function isPostgresEnabled(): boolean {
  return (
    (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres' &&
    Boolean((process.env.DATABASE_URL ?? '').trim())
  );
}

function getLedgerFilePath(): string {
  return path.resolve(process.cwd(), 'data', 'image-usage-ledger.json');
}

interface LedgerFileState {
  version: 1;
  settings: ImageQuotaSettings;
  records: ImageUsageRecord[];
}

export function getDefaultImageQuotaSettings(): ImageQuotaSettings {
  // Intentionally fail closed: budgetVerified=false and limits=0 until an admin verifies
  // the actual Cloudflare account allowance and configures explicit budgets.
  const envDaily = Number(process.env.FLUX_DAILY_BUDGET_UNITS ?? '0');
  const envMonthly = Number(process.env.FLUX_MONTHLY_BUDGET_UNITS ?? '0');
  const envConc = Number(process.env.FLUX_MAX_CONCURRENT_REQUESTS ?? '1');
  const envVerified = (process.env.FLUX_BUDGET_VERIFIED ?? '').trim().toLowerCase() === 'true';

  const daily = Number.isFinite(envDaily) && envDaily > 0 ? Math.floor(envDaily) : 0;
  const monthly = Number.isFinite(envMonthly) && envMonthly > 0 ? Math.floor(envMonthly) : 0;
  const conc = Number.isFinite(envConc) ? Math.min(8, Math.max(1, Math.floor(envConc))) : 1;

  return {
    budgetVerified: envVerified && daily > 0 && monthly > 0,
    dailyRequestLimit: daily,
    monthlyRequestLimit: monthly,
    maxConcurrentRequests: conc,
    maxRetries: 2,
    verifiedNote: envVerified
      ? 'Initialized from server environment variables.'
      : 'Free-tier allowance not yet verified and configured. Image generation fails closed until an administrator confirms daily and monthly limits.',
    verifiedBy: null,
    verifiedAt: envVerified ? new Date().toISOString() : null,
    updatedAt: new Date().toISOString(),
  };
}

function readFileLedger(): LedgerFileState {
  const filePath = getLedgerFilePath();
  if (!fs.existsSync(filePath)) {
    return {
      version: 1,
      settings: getDefaultImageQuotaSettings(),
      records: [],
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<LedgerFileState>;
    return {
      version: 1,
      settings: {
        ...getDefaultImageQuotaSettings(),
        ...(parsed.settings ?? {}),
      },
      records: Array.isArray(parsed.records) ? parsed.records : [],
    };
  } catch {
    return {
      version: 1,
      settings: getDefaultImageQuotaSettings(),
      records: [],
    };
  }
}

function writeFileLedger(state: LedgerFileState): void {
  const filePath = getLedgerFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function utcDayKey(iso: string): string {
  return iso.slice(0, 10);
}

function utcMonthKey(iso: string): string {
  return iso.slice(0, 7);
}

export interface ReserveImageQuotaInput {
  requestId: string;
  idempotencyKey?: string | null;
  actorUserId?: string | null;
  productionRunId?: string | null;
  episodeId?: string | null;
  shotId?: string | null;
  characterId?: string | null;
  provider?: string;
  modelId?: string;
  purpose: ImageGenerationPurpose;
  referenceCount: number;
}

export interface ReserveImageQuotaResult {
  allowed: boolean;
  reason: 'ok' | 'budget_unverified' | 'daily_limit_reached' | 'monthly_limit_reached' | 'concurrency_limit_reached' | 'duplicate_in_progress' | 'duplicate_succeeded';
  message: string;
  record: ImageUsageRecord;
  settings: ImageQuotaSettings;
}

function countsTowardQuota(status: ImageUsageStatus): boolean {
  // Reserved (in-flight), succeeded, and failed upstream calls count toward request budgets
  // to prevent burning provider allowance silently during error loops.
  return status === 'reserved' || status === 'succeeded' || status === 'failed';
}

export class ImageQuotaLedger {
  private readonly filePathOverride?: string;
  private readonly usePostgresOverride?: boolean;
  private readonly inFlightRequestIds = new Set<string>();
  private readonly inFlightIdempotencyKeys = new Set<string>();
  private mutexChain: Promise<unknown> = Promise.resolve();

  constructor(options: { filePath?: string; usePostgres?: boolean } = {}) {
    this.filePathOverride = options.filePath;
    this.usePostgresOverride = options.usePostgres;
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

  private loadState(): LedgerFileState {
    if (this.filePathOverride) {
      if (!fs.existsSync(this.filePathOverride)) {
        return { version: 1, settings: getDefaultImageQuotaSettings(), records: [] };
      }
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePathOverride, 'utf-8')) as Partial<LedgerFileState>;
        return {
          version: 1,
          settings: { ...getDefaultImageQuotaSettings(), ...(parsed.settings ?? {}) },
          records: Array.isArray(parsed.records) ? parsed.records : [],
        };
      } catch {
        return { version: 1, settings: getDefaultImageQuotaSettings(), records: [] };
      }
    }
    return readFileLedger();
  }

  private saveState(state: LedgerFileState): void {
    if (this.filePathOverride) {
      fs.mkdirSync(path.dirname(this.filePathOverride), { recursive: true });
      const tmp = `${this.filePathOverride}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
      fs.renameSync(tmp, this.filePathOverride);
      return;
    }
    writeFileLedger(state);
  }

  public async getSettings(): Promise<ImageQuotaSettings> {
    if (this.isPg()) {
      const pool = getPool();
      const res = await pool.query<{
        budget_verified: boolean;
        daily_request_limit: number;
        monthly_request_limit: number;
        max_concurrent_requests: number;
        max_retries: number;
        verified_note: string;
        verified_by: string | null;
        verified_at: string | Date | null;
        updated_at: string | Date;
      }>('SELECT * FROM image_quota_settings WHERE id = 1');
      const row = res.rows[0];
      if (!row) return getDefaultImageQuotaSettings();
      return {
        budgetVerified: Boolean(row.budget_verified),
        dailyRequestLimit: Number(row.daily_request_limit),
        monthlyRequestLimit: Number(row.monthly_request_limit),
        maxConcurrentRequests: Number(row.max_concurrent_requests),
        maxRetries: Number(row.max_retries),
        verifiedNote: String(row.verified_note ?? ''),
        verifiedBy: row.verified_by,
        verifiedAt: row.verified_at ? new Date(row.verified_at).toISOString() : null,
        updatedAt: new Date(row.updated_at).toISOString(),
      };
    }
    return this.loadState().settings;
  }

  public async updateSettings(input: {
    budgetVerified: boolean;
    dailyRequestLimit: number;
    monthlyRequestLimit: number;
    maxConcurrentRequests: number;
    maxRetries?: number;
    verifiedNote?: string;
    actorUserId: string;
  }): Promise<ImageQuotaSettings> {
    return this.withMutex(async () => {
      const now = new Date().toISOString();
      const daily = Math.max(0, Math.min(100_000, Math.floor(input.dailyRequestLimit)));
      const monthly = Math.max(0, Math.min(1_000_000, Math.floor(input.monthlyRequestLimit)));
      const conc = Math.max(1, Math.min(8, Math.floor(input.maxConcurrentRequests)));
      const retries = Math.max(0, Math.min(4, Math.floor(input.maxRetries ?? 2)));
      const verified = Boolean(input.budgetVerified) && daily > 0 && monthly > 0;
      const note = (input.verifiedNote ?? '').trim().slice(0, 400);

      const next: ImageQuotaSettings = {
        budgetVerified: verified,
        dailyRequestLimit: daily,
        monthlyRequestLimit: monthly,
        maxConcurrentRequests: conc,
        maxRetries: retries,
        verifiedNote: note || (verified ? 'Verified and configured by administrator.' : 'Budget unverified — generation paused.'),
        verifiedBy: verified ? input.actorUserId : null,
        verifiedAt: verified ? now : null,
        updatedAt: now,
      };

      if (this.isPg()) {
        const pool = getPool();
        await pool.query(
          `INSERT INTO image_quota_settings (
             id, budget_verified, daily_request_limit, monthly_request_limit,
             max_concurrent_requests, max_retries, verified_note, verified_by, verified_at, updated_at
           ) VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO UPDATE SET
             budget_verified = EXCLUDED.budget_verified,
             daily_request_limit = EXCLUDED.daily_request_limit,
             monthly_request_limit = EXCLUDED.monthly_request_limit,
             max_concurrent_requests = EXCLUDED.max_concurrent_requests,
             max_retries = EXCLUDED.max_retries,
             verified_note = EXCLUDED.verified_note,
             verified_by = EXCLUDED.verified_by,
             verified_at = EXCLUDED.verified_at,
             updated_at = EXCLUDED.updated_at`,
          [
            next.budgetVerified,
            next.dailyRequestLimit,
            next.monthlyRequestLimit,
            next.maxConcurrentRequests,
            next.maxRetries,
            next.verifiedNote,
            next.verifiedBy,
            next.verifiedAt,
            next.updatedAt,
          ],
        );
        return next;
      }

      const state = this.loadState();
      state.settings = next;
      this.saveState(state);
      return next;
    });
  }

  public async reserveRequest(input: ReserveImageQuotaInput): Promise<ReserveImageQuotaResult> {
    return this.withMutex(async () => {
      const now = new Date().toISOString();
      const day = utcDayKey(now);
      const month = utcMonthKey(now);
      const provider = input.provider ?? FLUX_PROVIDER_ID;
      const modelId = input.modelId ?? FLUX_MODEL_ID;
      const idemKey = input.idempotencyKey?.trim() || null;

      const makeRecord = (status: ImageUsageStatus, errorMessage: string | null): ImageUsageRecord => ({
        id: `imgu_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
        requestId: input.requestId,
        idempotencyKey: idemKey,
        actorUserId: input.actorUserId ?? null,
        productionRunId: input.productionRunId ?? null,
        episodeId: input.episodeId ?? input.productionRunId ?? null,
        shotId: input.shotId ?? null,
        characterId: input.characterId ?? null,
        provider,
        modelId,
        purpose: input.purpose,
        status,
        retryCount: 0,
        referenceCount: input.referenceCount,
        usageSource: 'estimated_unreported',
        neuronsUsed: null,
        estimatedUnits: 1,
        isFreeTier: true,
        errorMessage,
        createdAt: now,
        updatedAt: now,
      });

      const settings = await this.getSettings();
      const records = await this.listRecordsForMonth(month);

      // Duplicate request prevention (in-flight or already succeeded for same idempotencyKey)
      if (idemKey) {
        if (this.inFlightIdempotencyKeys.has(idemKey)) {
          const rec = makeRecord('deduplicated', 'Duplicate image generation request already in progress.');
          return {
            allowed: false,
            reason: 'duplicate_in_progress',
            message: 'An identical image generation request is already running.',
            record: rec,
            settings,
          };
        }
        const priorSucceeded = records.find(
          (r) => r.idempotencyKey === idemKey && r.status === 'succeeded',
        );
        if (priorSucceeded) {
          const rec = makeRecord('deduplicated', 'Duplicate request skipped; existing asset already generated.');
          return {
            allowed: false,
            reason: 'duplicate_succeeded',
            message: 'A completed generation with this idempotency key already exists.',
            record: priorSucceeded,
            settings,
          };
        }
      }

      // Fail closed when free-tier budget has not been verified & configured by an admin.
      if (!settings.budgetVerified || settings.dailyRequestLimit <= 0 || settings.monthlyRequestLimit <= 0) {
        const msg =
          'FLUX image generation is paused (fail-closed): free-tier daily and monthly budgets have not been verified and configured by an administrator in Settings.';
        const rec = makeRecord('quota_blocked', msg);
        await this.persistRecord(rec);
        return {
          allowed: false,
          reason: 'budget_unverified',
          message: msg,
          record: rec,
          settings,
        };
      }

      // Concurrency enforcement
      if (this.inFlightRequestIds.size >= settings.maxConcurrentRequests) {
        const msg = `Concurrent FLUX request limit reached (${this.inFlightRequestIds.size}/${settings.maxConcurrentRequests}). Wait for active requests to finish.`;
        const rec = makeRecord('quota_blocked', msg);
        await this.persistRecord(rec);
        return {
          allowed: false,
          reason: 'concurrency_limit_reached',
          message: msg,
          record: rec,
          settings,
        };
      }

      // Daily & monthly allowance enforcement
      const dailyUsed = records.filter(
        (r) => utcDayKey(r.createdAt) === day && countsTowardQuota(r.status),
      ).length;
      const monthlyUsed = records.filter((r) => countsTowardQuota(r.status)).length;

      if (dailyUsed >= settings.dailyRequestLimit) {
        const msg = `Daily FLUX image budget exhausted (${dailyUsed}/${settings.dailyRequestLimit} requests used on ${day} UTC). Paid fallbacks remain disabled.`;
        const rec = makeRecord('quota_blocked', msg);
        await this.persistRecord(rec);
        return {
          allowed: false,
          reason: 'daily_limit_reached',
          message: msg,
          record: rec,
          settings,
        };
      }

      if (monthlyUsed >= settings.monthlyRequestLimit) {
        const msg = `Monthly FLUX image budget exhausted (${monthlyUsed}/${settings.monthlyRequestLimit} requests used in ${month} UTC). Paid fallbacks remain disabled.`;
        const rec = makeRecord('quota_blocked', msg);
        await this.persistRecord(rec);
        return {
          allowed: false,
          reason: 'monthly_limit_reached',
          message: msg,
          record: rec,
          settings,
        };
      }

      const reserved = makeRecord('reserved', null);
      this.inFlightRequestIds.add(input.requestId);
      if (idemKey) this.inFlightIdempotencyKeys.add(idemKey);
      await this.persistRecord(reserved);
      return {
        allowed: true,
        reason: 'ok',
        message: 'Quota slot reserved.',
        record: reserved,
        settings,
      };
    });
  }

  public async finalizeRequest(input: {
    recordId: string;
    requestId: string;
    idempotencyKey?: string | null;
    status: 'succeeded' | 'failed' | 'quota_blocked';
    retryCount: number;
    usageSource: 'provider_reported' | 'estimated_unreported';
    neuronsUsed: number | null;
    errorMessage?: string | null;
  }): Promise<void> {
    await this.withMutex(async () => {
      this.inFlightRequestIds.delete(input.requestId);
      if (input.idempotencyKey) {
        this.inFlightIdempotencyKeys.delete(input.idempotencyKey);
      }
      const now = new Date().toISOString();

      if (this.isPg()) {
        const pool = getPool();
        await pool.query(
          `UPDATE usage_ledger
           SET metadata_json = metadata_json
             || jsonb_build_object(
               'status', $2::text,
               'retryCount', $3::int,
               'usageSource', $4::text,
               'neuronsUsed', $5::numeric,
               'errorMessage', $6::text,
               'updatedAt', $7::text
             )
           WHERE metadata_json->>'recordId' = $1`,
          [
            input.recordId,
            input.status,
            input.retryCount,
            input.usageSource,
            input.neuronsUsed,
            input.errorMessage ?? null,
            now,
          ],
        );
        return;
      }

      const state = this.loadState();
      const idx = state.records.findIndex((r) => r.id === input.recordId);
      if (idx >= 0) {
        state.records[idx] = {
          ...state.records[idx],
          status: input.status,
          retryCount: input.retryCount,
          usageSource: input.usageSource,
          neuronsUsed: input.neuronsUsed,
          errorMessage: input.errorMessage ?? null,
          updatedAt: now,
        };
        this.saveState(state);
      }
    });
  }

  public async getSummary(recentLimit = 30): Promise<ImageUsageSummary> {
    const now = new Date().toISOString();
    const dayUtc = utcDayKey(now);
    const monthUtc = utcMonthKey(now);
    const settings = await this.getSettings();
    const records = await this.listRecordsForMonth(monthUtc);

    const byPurposeDaily: Record<ImageGenerationPurpose, number> = {
      scene: 0,
      character_reference: 0,
      thumbnail: 0,
    };
    const byPurposeMonthly: Record<ImageGenerationPurpose, number> = {
      scene: 0,
      character_reference: 0,
      thumbnail: 0,
    };
    const byStatusTotal: Record<string, number> = {};

    let dailyUsed = 0;
    let monthlyUsed = 0;
    let providerReportedNeuronsMonthly = 0;
    let unreportedRequestCountMonthly = 0;
    let quotaBlockedTotal = 0;
    let failedTotal = 0;

    for (const r of records) {
      byStatusTotal[r.status] = (byStatusTotal[r.status] ?? 0) + 1;
      if (r.status === 'quota_blocked') quotaBlockedTotal += 1;
      if (r.status === 'failed') failedTotal += 1;

      if (countsTowardQuota(r.status)) {
        monthlyUsed += 1;
        byPurposeMonthly[r.purpose] = (byPurposeMonthly[r.purpose] ?? 0) + 1;
        if (utcDayKey(r.createdAt) === dayUtc) {
          dailyUsed += 1;
          byPurposeDaily[r.purpose] = (byPurposeDaily[r.purpose] ?? 0) + 1;
        }
        if (r.usageSource === 'provider_reported' && typeof r.neuronsUsed === 'number') {
          providerReportedNeuronsMonthly += r.neuronsUsed;
        } else {
          unreportedRequestCountMonthly += 1;
        }
      }
    }

    const recentRecords = [...records]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.max(1, Math.min(100, recentLimit)));

    return {
      settings,
      dayUtc,
      monthUtc,
      dailyUsed,
      dailyRemaining: settings.budgetVerified
        ? Math.max(0, settings.dailyRequestLimit - dailyUsed)
        : null,
      monthlyUsed,
      monthlyRemaining: settings.budgetVerified
        ? Math.max(0, settings.monthlyRequestLimit - monthlyUsed)
        : null,
      inFlightRequests: this.inFlightRequestIds.size,
      byPurposeDaily,
      byPurposeMonthly,
      byStatusTotal,
      providerReportedNeuronsMonthly,
      unreportedRequestCountMonthly,
      quotaBlockedTotal,
      failedTotal,
      recentRecords,
    };
  }

  public async listRecordsForDayUtc(dayUtc: string): Promise<ImageUsageRecord[]> {
    const monthUtc = dayUtc.slice(0, 7);
    const records = await this.listRecordsForMonth(monthUtc);
    return records.filter((r) => utcDayKey(r.createdAt) === dayUtc);
  }

  private async persistRecord(rec: ImageUsageRecord): Promise<void> {
    if (this.isPg()) {
      const pool = getPool();
      await pool.query(
        `INSERT INTO usage_ledger (
           actor_user_id, pipeline_mode, provider, operation, units, unit_type,
           estimated_cost_usd, is_free_tier, metadata_json, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8::jsonb, $9)`,
        [
          rec.actorUserId,
          'realistic_cinematic',
          rec.provider,
          `flux_image:${rec.purpose}`,
          rec.neuronsUsed ?? rec.estimatedUnits,
          rec.neuronsUsed !== null ? 'neurons' : 'requests',
          rec.isFreeTier,
          JSON.stringify({
            recordId: rec.id,
            requestId: rec.requestId,
            idempotencyKey: rec.idempotencyKey,
            productionRunId: rec.productionRunId,
            episodeId: rec.episodeId,
            shotId: rec.shotId,
            characterId: rec.characterId,
            modelId: rec.modelId,
            purpose: rec.purpose,
            status: rec.status,
            retryCount: rec.retryCount,
            referenceCount: rec.referenceCount,
            usageSource: rec.usageSource,
            neuronsUsed: rec.neuronsUsed,
            errorMessage: rec.errorMessage,
            updatedAt: rec.updatedAt,
          }),
          rec.createdAt,
        ],
      );
      return;
    }

    const state = this.loadState();
    state.records.push(rec);
    // Keep last 5,000 entries in local file store to avoid unbounded growth.
    if (state.records.length > 5000) {
      state.records = state.records.slice(-5000);
    }
    this.saveState(state);
  }

  private async listRecordsForMonth(monthUtc: string): Promise<ImageUsageRecord[]> {
    if (this.isPg()) {
      const pool = getPool();
      const startIso = `${monthUtc}-01T00:00:00.000Z`;
      const res = await pool.query<{
        actor_user_id: string | null;
        provider: string;
        metadata_json: Record<string, unknown>;
        created_at: string | Date;
      }>(
        `SELECT actor_user_id, provider, metadata_json, created_at
         FROM usage_ledger
         WHERE operation LIKE 'flux_image:%'
           AND created_at >= $1::timestamptz
         ORDER BY created_at DESC`,
        [startIso],
      );
      return res.rows.map((row) => {
        const m = row.metadata_json ?? {};
        const createdAt = new Date(row.created_at).toISOString();
        return {
          id: String(m.recordId ?? ''),
          requestId: String(m.requestId ?? ''),
          idempotencyKey: typeof m.idempotencyKey === 'string' ? m.idempotencyKey : null,
          actorUserId: row.actor_user_id,
          productionRunId: typeof m.productionRunId === 'string' ? m.productionRunId : null,
          episodeId: typeof m.episodeId === 'string' ? m.episodeId : null,
          shotId: typeof m.shotId === 'string' ? m.shotId : null,
          characterId: typeof m.characterId === 'string' ? m.characterId : null,
          provider: row.provider,
          modelId: String(m.modelId ?? FLUX_MODEL_ID),
          purpose: (String(m.purpose ?? 'scene') as ImageGenerationPurpose),
          status: (String(m.status ?? 'failed') as ImageUsageStatus),
          retryCount: Number(m.retryCount ?? 0),
          referenceCount: Number(m.referenceCount ?? 0),
          usageSource: m.usageSource === 'provider_reported' ? 'provider_reported' : 'estimated_unreported',
          neuronsUsed: typeof m.neuronsUsed === 'number' ? m.neuronsUsed : null,
          estimatedUnits: 1,
          isFreeTier: true,
          errorMessage: typeof m.errorMessage === 'string' ? m.errorMessage : null,
          createdAt,
          updatedAt: String(m.updatedAt ?? createdAt),
        };
      });
    }

    const state = this.loadState();
    return state.records.filter((r) => utcMonthKey(r.createdAt) === monthUtc);
  }
}

export const QUOTA_CATEGORIES = [
  'flux_scene',
  'flux_character_ref',
  'flux_thumbnail',
  'gemini_planning',
  'openrouter_planning',
  'gemini_tts',
  'github_actions_minutes',
  'github_actions_artifacts',
  'cloudinary_storage_bytes',
  'cloudinary_bandwidth_bytes',
  'cloudinary_transformations',
] as const;

export type QuotaCategory = (typeof QUOTA_CATEGORIES)[number];

export interface QuotaCategoryConfig {
  category: QuotaCategory;
  label: string;
  provider: string;
  unit: 'requests' | 'minutes' | 'bytes' | 'transformations';
  dailyLimit: number;
  monthlyLimit: number;
  warningThresholdPercent: number;
  paused: boolean;
  verified: boolean;
  verifiedAt?: string | null;
  verifiedBy?: string | null;
  note: string;
  updatedAt: string;
  updatedBy: string | null;
}

export interface GovernanceUsageRecord {
  id: string;
  category: QuotaCategory;
  provider: string;
  idempotencyKey: string | null;
  productionRunId: string | null;
  actorUserId: string | null;
  units: number;
  tokens?: number;
  unit: QuotaCategoryConfig['unit'];
  usageSource: 'provider_reported' | 'estimated_unreported';
  status: 'reserved' | 'succeeded' | 'failed' | 'failed_refunded' | 'quota_blocked' | 'deduplicated';
  errorMessage: string | null;
  createdAt: string;
}

export interface QuotaCategorySummary {
  config: QuotaCategoryConfig;
  dailyUsed: number;
  dailyRemaining: number | null;
  monthlyUsed: number;
  monthlyRemaining: number | null;
  dailyTokensUsed: number;
  monthlyTokensUsed: number;
  providerReportedMonthly: number;
  estimatedUnreportedMonthly: number;
  blockedCountMonthly: number;
  failedCountMonthly: number;
  percentOfDaily: number | null;
  percentOfMonthly: number | null;
  resetsAtDaily: string;
  resetsAtMonthly: string;
  resetTimezone: 'America/Los_Angeles' | 'UTC';
  hasFreeTier: boolean;
  status: 'ok' | 'warning' | 'critical' | 'blocked' | 'unverified' | 'paused';
}

export interface QuotaGovernanceSummary {
  dayUtc: string;
  monthUtc: string;
  globalPaused: boolean;
  paidFallbackEnabled: false;
  warnPercent: number;
  criticalPercent: number;
  categories: QuotaCategorySummary[];
  warnings: string[];
  recentEvents: GovernanceUsageRecord[];
}

export class QuotaPersistenceError extends Error {
  public readonly statusCode = 503;
  public readonly code = 'QUOTA_PERSISTENCE_FAILED';

  constructor(message: string) {
    super(message);
    this.name = 'QuotaPersistenceError';
  }
}

export type PlanningBlockReason =
  | 'global_paused'
  | 'category_paused'
  | 'unverified_limit'
  | 'daily_limit_reached'
  | 'monthly_limit_reached'
  | 'missing_api_key'
  | null;

export interface QuotaPlanningCategoryDiagnostic {
  category: 'gemini_planning' | 'openrouter_planning';
  label: string;
  provider: string;
  resetTimezone: 'America/Los_Angeles' | 'UTC';
  verified: boolean;
  dailyLimit: number;
  monthlyLimit: number;
  dailyUsed: number;
  monthlyUsed: number;
  paused: boolean;
  verifiedAt: string | null;
  verifiedBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
  note: string;
  apiKeyConfigured: boolean;
  persistedSource: 'postgres' | 'file' | 'default';
  persistedVerified: boolean;
  persistedDailyLimit: number;
  persistedMonthlyLimit: number;
  runtimeMatchesPersisted: boolean;
  exactBlockReason: PlanningBlockReason;
  exactBlockMessage: string | null;
}

export interface QuotaDiagnosticsReport {
  checkedAt: string;
  runtimeEnvironment: 'production' | 'development' | 'test';
  persistenceBackend: 'postgres' | 'file';
  databaseConfigured: boolean;
  databaseConnected: boolean | null;
  lastPgReadAt: string | null;
  lastPgReadError: string | null;
  lastPgWriteAt: string | null;
  lastPgWriteError: string | null;
  pgConfigRowCount: number | null;
  configCacheTtlMs: number;
  localConfigFilePath: string;
  localConfigFileExists: boolean;
  globalPaused: boolean;
  planningCategories: QuotaPlanningCategoryDiagnostic[];
}

export function getDefaultGovernanceConfigs(): Record<QuotaCategory, QuotaCategoryConfig> {
  const now = new Date().toISOString();
  const base = (
    category: QuotaCategory,
    label: string,
    provider: string,
  ): QuotaCategoryConfig => {
    const def = FREE_TIER_LIMITS[category];
    return {
      category,
      label,
      provider,
      unit: def.unit,
      dailyLimit: def.dailyLimit,
      monthlyLimit: def.monthlyLimit,
      warningThresholdPercent: FREE_TIER_WARN_PERCENT,
      paused: false,
      verified: false,
      verifiedAt: null,
      verifiedBy: null,
      note: def.sourceNote,
      updatedAt: now,
      updatedBy: null,
    };
  };

  return {
    flux_scene: base('flux_scene', 'FLUX Scene Images', 'Cloudflare Workers AI'),
    flux_character_ref: base('flux_character_ref', 'FLUX Character References', 'Cloudflare Workers AI'),
    flux_thumbnail: base('flux_thumbnail', 'FLUX Thumbnails', 'Cloudflare Workers AI'),
    gemini_planning: base('gemini_planning', 'Gemini Story / Planning', 'Google Gemini API'),
    openrouter_planning: base('openrouter_planning', 'OpenRouter Free Planning', 'OpenRouter (Free $0/$0 Allowlist)'),
    gemini_tts: base('gemini_tts', 'Gemini Bangla TTS', 'Google Gemini API (v1beta)'),
    github_actions_minutes: base('github_actions_minutes', 'GitHub Actions Render Minutes', 'GitHub Actions'),
    github_actions_artifacts: base('github_actions_artifacts', 'GitHub Actions Artifact Storage', 'GitHub Actions'),
    cloudinary_storage_bytes: base('cloudinary_storage_bytes', 'Cloudinary Storage', 'Cloudinary'),
    cloudinary_bandwidth_bytes: base('cloudinary_bandwidth_bytes', 'Cloudinary Bandwidth', 'Cloudinary'),
    cloudinary_transformations: base('cloudinary_transformations', 'Cloudinary Transformations', 'Cloudinary'),
  };
}

interface GovernanceState {
  globalPaused: boolean;
  categories: Record<QuotaCategory, QuotaCategoryConfig>;
  events: GovernanceUsageRecord[];
}

function getGovernanceFilePath(baseLedgerPath?: string): string {
  if (baseLedgerPath) return `${baseLedgerPath}.governance.json`;
  return path.resolve(process.cwd(), 'data', 'quota-governance.json');
}

const DEFAULT_PG_CONFIG_CACHE_TTL_MS = 5_000;

export class UnifiedQuotaGovernance {
  private readonly imageLedger: ImageQuotaLedger;
  private readonly filePath: string;
  private readonly usePostgresOverride?: boolean;
  private readonly poolOverride?: Pool;
  private readonly configCacheTtlMs: number;
  private mutexChain: Promise<unknown> = Promise.resolve();
  private pgHydratedMonth: string | null = null;
  private pgConfigsHydratedAt: number | null = null;
  private pgEventsHydratedAt: number | null = null;
  private lastPgReadAt: string | null = null;
  private lastPgReadError: string | null = null;
  private lastPgWriteAt: string | null = null;
  private lastPgWriteError: string | null = null;
  private pgConfigRowCount: number | null = null;
  private databaseConnected: boolean | null = null;
  private lastPersistedConfigSnapshot: Partial<
    Record<QuotaCategory, { verified: boolean; dailyLimit: number; monthlyLimit: number; source: 'postgres' | 'file' }>
  > = {};

  constructor(
    options: {
      imageLedger?: ImageQuotaLedger;
      filePath?: string;
      usePostgres?: boolean;
      poolOverride?: Pool;
      configCacheTtlMs?: number;
    } = {},
  ) {
    this.imageLedger = options.imageLedger ?? defaultImageQuotaLedger;
    this.filePath = options.filePath ?? getGovernanceFilePath();
    this.usePostgresOverride = options.usePostgres;
    this.poolOverride = options.poolOverride;
    this.configCacheTtlMs =
      typeof options.configCacheTtlMs === 'number' && Number.isFinite(options.configCacheTtlMs) && options.configCacheTtlMs >= 0
        ? options.configCacheTtlMs
        : DEFAULT_PG_CONFIG_CACHE_TTL_MS;
  }

  private getActivePool(): Pool {
    return this.poolOverride ?? getPool();
  }

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutexChain.then(fn, fn);
    this.mutexChain = next.then(() => undefined, () => undefined);
    return next;
  }

  private isPg(): boolean {
    return this.usePostgresOverride ?? isPostgresEnabled();
  }

  private async persistConfigToPostgres(
    operationKey: string,
    payload: Record<string, unknown>,
    actorUserId: string | null,
    createdAt: string,
  ): Promise<void> {
    if (!this.isPg()) return;
    try {
      const pool = this.getActivePool();
      await pool.query(
        `INSERT INTO usage_ledger (
           actor_user_id, pipeline_mode, provider, operation, units, unit_type,
           estimated_cost_usd, is_free_tier, metadata_json, created_at
         ) VALUES ($1, $2, $3, $4, 0, 'requests', 0, true, $5::jsonb, $6)`,
        [
          actorUserId,
          'storage',
          'governance',
          `governance_config:${operationKey}`,
          JSON.stringify(payload),
          createdAt,
        ],
      );
      this.lastPgWriteAt = new Date().toISOString();
      this.lastPgWriteError = null;
      this.databaseConnected = this.lastPgReadError === null;
    } catch (err) {
      const safeMsg = sanitizeDbError(err, 'Failed to persist quota governance configuration to PostgreSQL.');
      this.lastPgWriteError = safeMsg;
      this.databaseConnected = false;
      throw new QuotaPersistenceError(safeMsg);
    }
  }

  private async hydrateFromPostgresIfNeeded(
    state: GovernanceState,
    monthUtc: string,
    options?: { forceRefresh?: boolean },
  ): Promise<GovernanceState> {
    if (!this.isPg()) return state;
    const nowMs = Date.now();
    const force = Boolean(options?.forceRefresh);
    const configStale =
      force || this.pgConfigsHydratedAt === null || nowMs - this.pgConfigsHydratedAt >= this.configCacheTtlMs;
    const eventsStale =
      force ||
      this.pgHydratedMonth !== monthUtc ||
      this.pgEventsHydratedAt === null ||
      nowMs - this.pgEventsHydratedAt >= this.configCacheTtlMs;
    if (!configStale && !eventsStale) return state;

    try {
      const pool = this.getActivePool();
      let changed = false;

      if (configStale) {
        const cfgRes = await pool.query<{ operation: string; metadata_json: unknown }>(
          `SELECT operation, metadata_json FROM usage_ledger
           WHERE operation LIKE 'governance_config:%'
           ORDER BY created_at ASC, id ASC`,
        );
        const defaults = getDefaultGovernanceConfigs();
        const nextSnapshot: Partial<
          Record<QuotaCategory, { verified: boolean; dailyLimit: number; monthlyLimit: number; source: 'postgres' | 'file' }>
        > = {};
        for (const row of cfgRes.rows) {
          const key = String(row.operation ?? '').slice('governance_config:'.length);
          const meta = row.metadata_json as Record<string, unknown> | null;
          if (!meta || typeof meta !== 'object') continue;
          if (key === 'global_paused' && typeof meta.globalPaused === 'boolean') {
            state.globalPaused = meta.globalPaused;
            changed = true;
          } else if ((QUOTA_CATEGORIES as readonly string[]).includes(key)) {
            const cat = key as QuotaCategory;
            const prev = state.categories[cat] ?? defaults[cat];
            const dailyLimit =
              typeof meta.dailyLimit === 'number' && Number.isFinite(meta.dailyLimit)
                ? Math.max(0, Math.floor(meta.dailyLimit))
                : prev.dailyLimit;
            const monthlyLimit =
              typeof meta.monthlyLimit === 'number' && Number.isFinite(meta.monthlyLimit)
                ? Math.max(0, Math.floor(meta.monthlyLimit))
                : prev.monthlyLimit;
            const verifiedRaw = typeof meta.verified === 'boolean' ? meta.verified : prev.verified;
            const verified = verifiedRaw && (dailyLimit > 0 || monthlyLimit > 0);
            state.categories[cat] = {
              ...defaults[cat],
              ...prev,
              ...meta,
              category: cat,
              dailyLimit,
              monthlyLimit,
              verified,
            };
            nextSnapshot[cat] = { verified, dailyLimit, monthlyLimit, source: 'postgres' };
            changed = true;
          }
        }
        this.lastPersistedConfigSnapshot = nextSnapshot;
        this.pgConfigRowCount = cfgRes.rows.length;
        this.pgConfigsHydratedAt = nowMs;
      }

      if (eventsStale) {
        const monthStart = `${monthUtc}-01T00:00:00.000Z`;
        const res = await pool.query<{ metadata_json: unknown }>(
          `SELECT metadata_json FROM usage_ledger
           WHERE operation LIKE 'governance:%' AND created_at >= $1::timestamptz
           ORDER BY created_at ASC LIMIT 5000`,
          [monthStart],
        );
        const seen = new Set(state.events.map((e) => e.id));
        for (const row of res.rows) {
          const meta = row.metadata_json as Partial<GovernanceUsageRecord> | null;
          if (!meta || typeof meta.id !== 'string' || seen.has(meta.id)) continue;
          if (typeof meta.category !== 'string' || typeof meta.createdAt !== 'string') continue;
          seen.add(meta.id);
          state.events.push(meta as GovernanceUsageRecord);
          changed = true;
        }
        this.pgHydratedMonth = monthUtc;
        this.pgEventsHydratedAt = nowMs;
      }

      this.lastPgReadAt = new Date().toISOString();
      this.lastPgReadError = null;
      this.databaseConnected = this.lastPgWriteError === null;

      if (changed) {
        this.saveState(state);
      }
    } catch (err) {
      // Fail safe: keep local state / fail-closed defaults, but NEVER silently swallow the error.
      this.lastPgReadError = sanitizeDbError(err, 'Failed to read quota governance configuration from PostgreSQL.');
      this.databaseConnected = false;
    }
    return state;
  }

  private loadState(): GovernanceState {
    const defaults = getDefaultGovernanceConfigs();
    if (!fs.existsSync(this.filePath)) {
      return { globalPaused: false, categories: defaults, events: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<GovernanceState>;
      const merged = { ...defaults };
      if (parsed.categories) {
        for (const cat of QUOTA_CATEGORIES) {
          if (parsed.categories[cat]) {
            merged[cat] = { ...defaults[cat], ...parsed.categories[cat] };
          }
        }
      }
      return {
        globalPaused: Boolean(parsed.globalPaused),
        categories: merged,
        events: Array.isArray(parsed.events) ? parsed.events : [],
      };
    } catch {
      return { globalPaused: false, categories: defaults, events: [] };
    }
  }

  private readRawFileCategories(): Partial<Record<QuotaCategory, Partial<QuotaCategoryConfig>>> | null {
    if (!fs.existsSync(this.filePath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<GovernanceState>;
      return parsed.categories ?? null;
    } catch {
      return null;
    }
  }

  private saveState(state: GovernanceState): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    if (state.events.length > 5000) {
      state.events = state.events.slice(-5000);
    }
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  public async setGlobalPaused(paused: boolean, actorUserId: string): Promise<boolean> {
    return this.withMutex(async () => {
      const now = new Date().toISOString();
      const state = await this.hydrateFromPostgresIfNeeded(this.loadState(), utcMonthKey(now), { forceRefresh: true });
      const nextPaused = Boolean(paused);
      // Persist durably to Postgres FIRST so a failed DB write never leaves local cache lying.
      await this.persistConfigToPostgres(
        'global_paused',
        { globalPaused: nextPaused, updatedAt: now, updatedBy: actorUserId },
        actorUserId,
        now,
      );
      state.globalPaused = nextPaused;
      state.events.push({
        id: `gov_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        category: 'gemini_planning',
        provider: 'governance',
        idempotencyKey: null,
        productionRunId: null,
        actorUserId,
        units: 0,
        unit: 'requests',
        usageSource: 'provider_reported',
        status: 'succeeded',
        errorMessage: nextPaused ? 'Global generation paused by admin.' : 'Global generation resumed by admin.',
        createdAt: now,
      });
      this.saveState(state);
      this.pgConfigsHydratedAt = Date.now();
      return state.globalPaused;
    });
  }

  public async updateCategoryConfig(
    category: QuotaCategory,
    patch: {
      dailyLimit?: number;
      monthlyLimit?: number;
      warningThresholdPercent?: number;
      paused?: boolean;
      verified?: boolean;
      note?: string;
    },
    actorUserId: string,
  ): Promise<QuotaCategoryConfig> {
    return this.withMutex(async () => {
      const now = new Date().toISOString();
      const state = await this.hydrateFromPostgresIfNeeded(this.loadState(), utcMonthKey(now), { forceRefresh: true });
      const cur = state.categories[category];
      const dailyLimit =
        patch.dailyLimit !== undefined ? Math.max(0, Math.floor(patch.dailyLimit)) : cur.dailyLimit;
      const monthlyLimit =
        patch.monthlyLimit !== undefined ? Math.max(0, Math.floor(patch.monthlyLimit)) : cur.monthlyLimit;
      const verified =
        patch.verified !== undefined
          ? Boolean(patch.verified) && (dailyLimit > 0 || monthlyLimit > 0)
          : cur.verified && (dailyLimit > 0 || monthlyLimit > 0);
      const verifiedChanged = verified !== cur.verified;

      const updated: QuotaCategoryConfig = {
        ...cur,
        dailyLimit,
        monthlyLimit,
        warningThresholdPercent:
          patch.warningThresholdPercent !== undefined
            ? Math.max(20, Math.min(99, Math.round(patch.warningThresholdPercent)))
            : cur.warningThresholdPercent,
        paused: patch.paused !== undefined ? Boolean(patch.paused) : cur.paused,
        verified,
        verifiedAt: verified ? (verifiedChanged || !cur.verifiedAt ? now : cur.verifiedAt) : null,
        verifiedBy: verified ? (verifiedChanged || !cur.verifiedBy ? actorUserId : cur.verifiedBy) : null,
        note: patch.note !== undefined ? patch.note.trim().slice(0, 400) : cur.note,
        updatedAt: now,
        updatedBy: actorUserId,
      };
      // Persist durably to Postgres FIRST so a failed DB write throws 503 instead of returning fake 200 OK.
      await this.persistConfigToPostgres(category, updated as unknown as Record<string, unknown>, actorUserId, now);
      state.categories[category] = updated;
      this.saveState(state);
      if (this.isPg()) {
        this.lastPersistedConfigSnapshot[category] = {
          verified: updated.verified,
          dailyLimit: updated.dailyLimit,
          monthlyLimit: updated.monthlyLimit,
          source: 'postgres',
        };
        this.pgConfigsHydratedAt = Date.now();
      }
      return updated;
    });
  }

  public async finalizeUsageEvent(
    eventId: string,
    status: 'succeeded' | 'failed' | 'failed_refunded',
    errorMessage?: string | null,
  ): Promise<boolean> {
    return this.withMutex(async () => {
      const state = this.loadState();
      const idx = state.events.findIndex((e) => e.id === eventId);
      if (idx < 0) return false;
      const updatedEvent: GovernanceUsageRecord = {
        ...state.events[idx],
        status,
        errorMessage: errorMessage !== undefined ? errorMessage : state.events[idx].errorMessage,
      };
      state.events[idx] = updatedEvent;
      this.saveState(state);

      if (this.isPg() && status === 'succeeded') {
        try {
          const pool = this.getActivePool();
          await pool.query(
            `INSERT INTO usage_ledger (
               actor_user_id, pipeline_mode, provider, operation, units, unit_type,
               estimated_cost_usd, is_free_tier, metadata_json, created_at
             ) VALUES ($1, $2, $3, $4, $5, $6, 0, true, $7::jsonb, $8)`,
            [
              updatedEvent.actorUserId,
              'realistic_cinematic',
              updatedEvent.provider,
              `governance:${updatedEvent.category}`,
              updatedEvent.units,
              updatedEvent.unit,
              JSON.stringify(updatedEvent),
              updatedEvent.createdAt,
            ],
          );
        } catch (err) {
          // Non-fatal mirror failure for usage event; record sanitized diagnostic error.
          this.lastPgWriteError = sanitizeDbError(err, 'Failed to mirror usage event to PostgreSQL.');
          this.databaseConnected = false;
        }
      }
      return true;
    });
  }

  public async checkAndRecordUsage(input: {
    category: QuotaCategory;
    provider: string;
    units: number;
    tokens?: number;
    usageSource: 'provider_reported' | 'estimated_unreported';
    idempotencyKey?: string | null;
    productionRunId?: string | null;
    actorUserId?: string | null;
    enforceLimit?: boolean;
    reserveOnly?: boolean;
  }): Promise<{
    allowed: boolean;
    reason: 'ok' | 'global_paused' | 'category_paused' | 'unverified_limit' | 'daily_limit_reached' | 'monthly_limit_reached' | 'duplicate';
    message: string;
    resetsAt?: string | null;
    event: GovernanceUsageRecord;
  }> {
    return this.withMutex(async () => {
      const nowDate = new Date();
      const now = nowDate.toISOString();
      const day = utcDayKey(now);
      const month = utcMonthKey(now);
      const units = Math.max(0, Number(input.units) || 0);
      const tokens = Math.max(0, Math.round(Number(input.tokens) || 0));
      const state = await this.hydrateFromPostgresIfNeeded(this.loadState(), month);
      const cfg = state.categories[input.category];
      const resetsAtDaily = getNextDailyResetIsoForCategory(input.category, nowDate);
      const resetsAtMonthly = getNextMonthlyResetUtcIso(nowDate);

      const makeEvent = (status: GovernanceUsageRecord['status'], errorMessage: string | null): GovernanceUsageRecord => ({
        id: `gov_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
        category: input.category,
        provider: input.provider,
        idempotencyKey: input.idempotencyKey ?? null,
        productionRunId: input.productionRunId ?? null,
        actorUserId: input.actorUserId ?? null,
        units,
        tokens,
        unit: cfg.unit,
        usageSource: input.usageSource,
        status,
        errorMessage,
        createdAt: now,
      });

      if (input.idempotencyKey) {
        const dup = state.events.find(
          (e) =>
            e.category === input.category &&
            e.idempotencyKey === input.idempotencyKey &&
            (e.status === 'succeeded' || e.status === 'reserved'),
        );
        if (dup) {
          return {
            allowed: false,
            reason: 'duplicate',
            message: 'Duplicate usage event already recorded for this idempotency key.',
            event: dup,
          };
        }
      }

      const enforce = input.enforceLimit !== false;
      if (enforce) {
        if (state.globalPaused) {
          const ev = makeEvent('quota_blocked', 'Global free-tier safety pause is active.');
          state.events.push(ev);
          this.saveState(state);
          return { allowed: false, reason: 'global_paused', message: ev.errorMessage!, event: ev };
        }
        if (cfg.paused) {
          const ev = makeEvent('quota_blocked', `${cfg.label} is paused by administrator.`);
          state.events.push(ev);
          this.saveState(state);
          return { allowed: false, reason: 'category_paused', message: ev.errorMessage!, event: ev };
        }
        if (!cfg.verified || (cfg.dailyLimit <= 0 && cfg.monthlyLimit <= 0)) {
          const ev = makeEvent('quota_blocked', `${cfg.label} fails closed until free-tier cap is verified in Settings.`);
          state.events.push(ev);
          this.saveState(state);
          return { allowed: false, reason: 'unverified_limit', message: ev.errorMessage!, event: ev };
        }

        const monthEvents = state.events.filter(
          (e) =>
            e.category === input.category &&
            utcMonthKey(e.createdAt) === month &&
            (e.status === 'succeeded' || e.status === 'reserved' || e.status === 'failed'),
        );
        const dailyUsed = monthEvents
          .filter((e) => utcDayKey(e.createdAt) === day)
          .reduce((acc, e) => acc + e.units, 0);
        const monthlyUsed = monthEvents.reduce((acc, e) => acc + e.units, 0);

        if (cfg.dailyLimit > 0 && dailyUsed + units > cfg.dailyLimit) {
          const ev = makeEvent(
            'quota_blocked',
            `${cfg.label} daily free limit reached (${dailyUsed}/${cfg.dailyLimit} ${cfg.unit}). Resets at ${resetsAtDaily}. Paid fallbacks remain disabled.`,
          );
          state.events.push(ev);
          this.saveState(state);
          return {
            allowed: false,
            reason: 'daily_limit_reached',
            message: ev.errorMessage!,
            resetsAt: resetsAtDaily,
            event: ev,
          };
        }
        if (cfg.monthlyLimit > 0 && monthlyUsed + units > cfg.monthlyLimit) {
          const ev = makeEvent(
            'quota_blocked',
            `${cfg.label} monthly free limit reached (${monthlyUsed}/${cfg.monthlyLimit} ${cfg.unit}). Resets at ${resetsAtMonthly}. Paid fallbacks remain disabled.`,
          );
          state.events.push(ev);
          this.saveState(state);
          return {
            allowed: false,
            reason: 'monthly_limit_reached',
            message: ev.errorMessage!,
            resetsAt: resetsAtMonthly,
            event: ev,
          };
        }
      }

      const ev = makeEvent(input.reserveOnly ? 'reserved' : 'succeeded', null);
      state.events.push(ev);
      this.saveState(state);

      if (this.isPg() && !input.reserveOnly) {
        try {
          const pool = this.getActivePool();
          await pool.query(
            `INSERT INTO usage_ledger (
               actor_user_id, pipeline_mode, provider, operation, units, unit_type,
               estimated_cost_usd, is_free_tier, metadata_json, created_at
             ) VALUES ($1, $2, $3, $4, $5, $6, 0, true, $7::jsonb, $8)`,
            [
              ev.actorUserId,
              'realistic_cinematic',
              ev.provider,
              `governance:${ev.category}`,
              ev.units,
              ev.unit,
              JSON.stringify(ev),
              ev.createdAt,
            ],
          );
        } catch (err) {
          // Non-fatal mirror failure for usage event; record sanitized diagnostic error.
          this.lastPgWriteError = sanitizeDbError(err, 'Failed to mirror usage event to PostgreSQL.');
          this.databaseConnected = false;
        }
      }

      return {
        allowed: true,
        reason: 'ok',
        message: input.reserveOnly
          ? 'Usage slot reserved pending upstream response.'
          : 'Usage recorded within free-tier cap.',
        event: ev,
      };
    });
  }

  public async getDiagnostics(options?: { forceRefresh?: boolean }): Promise<QuotaDiagnosticsReport> {
    const nowDate = new Date();
    const now = nowDate.toISOString();
    const dayUtc = utcDayKey(now);
    const monthUtc = utcMonthKey(now);
    const forceRefresh = options?.forceRefresh !== false;
    const isPg = this.isPg();

    const localStateBeforeHydrate = this.loadState();
    const rawFileCategories = this.readRawFileCategories();
    const state = await this.hydrateFromPostgresIfNeeded(localStateBeforeHydrate, monthUtc, { forceRefresh });

    const envRaw = (process.env.NODE_ENV ?? 'development').trim().toLowerCase();
    const runtimeEnvironment: QuotaDiagnosticsReport['runtimeEnvironment'] =
      envRaw === 'production' ? 'production' : envRaw === 'test' ? 'test' : 'development';
    const relativeLocalPath = path.relative(process.cwd(), this.filePath) || 'data/quota-governance.json';

    const planningKeys: Array<'gemini_planning' | 'openrouter_planning'> = [
      'gemini_planning',
      'openrouter_planning',
    ];
    const defaults = getDefaultGovernanceConfigs();

    const planningCategories: QuotaPlanningCategoryDiagnostic[] = planningKeys.map((category) => {
      const cfg = state.categories[category];
      const monthEvents = state.events.filter(
        (e) =>
          e.category === category &&
          utcMonthKey(e.createdAt) === monthUtc &&
          (e.status === 'succeeded' || e.status === 'reserved' || e.status === 'failed'),
      );
      const dailyUsed = monthEvents
        .filter((e) => utcDayKey(e.createdAt) === dayUtc)
        .reduce((acc, e) => acc + e.units, 0);
      const monthlyUsed = monthEvents.reduce((acc, e) => acc + e.units, 0);

      const apiKeyConfigured =
        category === 'gemini_planning'
          ? Boolean((process.env.GEMINI_API_KEY ?? '').trim())
          : Boolean((process.env.OPENROUTER_API_KEY ?? '').trim());

      const pgSnap = this.lastPersistedConfigSnapshot[category];
      const fileEntry = rawFileCategories?.[category];
      let persistedSource: 'postgres' | 'file' | 'default' = 'default';
      let persistedVerified = defaults[category].verified;
      let persistedDailyLimit = defaults[category].dailyLimit;
      let persistedMonthlyLimit = defaults[category].monthlyLimit;

      if (isPg && pgSnap && !this.lastPgReadError) {
        persistedSource = 'postgres';
        persistedVerified = pgSnap.verified;
        persistedDailyLimit = pgSnap.dailyLimit;
        persistedMonthlyLimit = pgSnap.monthlyLimit;
      } else if (fileEntry && typeof fileEntry === 'object') {
        persistedSource = 'file';
        persistedDailyLimit =
          typeof fileEntry.dailyLimit === 'number' && Number.isFinite(fileEntry.dailyLimit)
            ? Math.max(0, Math.floor(fileEntry.dailyLimit))
            : defaults[category].dailyLimit;
        persistedMonthlyLimit =
          typeof fileEntry.monthlyLimit === 'number' && Number.isFinite(fileEntry.monthlyLimit)
            ? Math.max(0, Math.floor(fileEntry.monthlyLimit))
            : defaults[category].monthlyLimit;
        persistedVerified =
          Boolean(fileEntry.verified) && (persistedDailyLimit > 0 || persistedMonthlyLimit > 0);
      }

      const runtimeMatchesPersisted =
        cfg.verified === persistedVerified &&
        cfg.dailyLimit === persistedDailyLimit &&
        cfg.monthlyLimit === persistedMonthlyLimit;

      let exactBlockReason: PlanningBlockReason = null;
      let exactBlockMessage: string | null = null;
      if (state.globalPaused) {
        exactBlockReason = 'global_paused';
        exactBlockMessage = 'Global free-tier safety pause is active.';
      } else if (cfg.paused) {
        exactBlockReason = 'category_paused';
        exactBlockMessage = `${cfg.label} is paused by administrator.`;
      } else if (!cfg.verified || (cfg.dailyLimit <= 0 && cfg.monthlyLimit <= 0)) {
        exactBlockReason = 'unverified_limit';
        exactBlockMessage = `${cfg.label} fails closed until free-tier cap is verified in Settings.`;
      } else if (cfg.dailyLimit > 0 && dailyUsed >= cfg.dailyLimit) {
        exactBlockReason = 'daily_limit_reached';
        exactBlockMessage = `${cfg.label} daily free limit reached (${dailyUsed}/${cfg.dailyLimit} ${cfg.unit}).`;
      } else if (cfg.monthlyLimit > 0 && monthlyUsed >= cfg.monthlyLimit) {
        exactBlockReason = 'monthly_limit_reached';
        exactBlockMessage = `${cfg.label} monthly free limit reached (${monthlyUsed}/${cfg.monthlyLimit} ${cfg.unit}).`;
      } else if (!apiKeyConfigured) {
        exactBlockReason = 'missing_api_key';
        exactBlockMessage =
          category === 'gemini_planning'
            ? 'GEMINI_API_KEY is not configured in server environment.'
            : 'OPENROUTER_API_KEY is not configured in server environment.';
      }

      return {
        category,
        label: cfg.label,
        provider: cfg.provider,
        resetTimezone: category === 'gemini_planning' ? 'America/Los_Angeles' : 'UTC',
        verified: cfg.verified,
        dailyLimit: cfg.dailyLimit,
        monthlyLimit: cfg.monthlyLimit,
        dailyUsed,
        monthlyUsed,
        paused: cfg.paused,
        verifiedAt: cfg.verifiedAt ?? null,
        verifiedBy: cfg.verifiedBy ?? null,
        updatedAt: cfg.updatedAt,
        updatedBy: cfg.updatedBy ?? null,
        note: cfg.note,
        apiKeyConfigured,
        persistedSource,
        persistedVerified,
        persistedDailyLimit,
        persistedMonthlyLimit,
        runtimeMatchesPersisted,
        exactBlockReason,
        exactBlockMessage,
      };
    });

    return {
      checkedAt: now,
      runtimeEnvironment,
      persistenceBackend: isPg ? 'postgres' : 'file',
      databaseConfigured: Boolean((process.env.DATABASE_URL ?? '').trim()),
      databaseConnected: isPg ? this.databaseConnected : null,
      lastPgReadAt: this.lastPgReadAt,
      lastPgReadError: this.lastPgReadError,
      lastPgWriteAt: this.lastPgWriteAt,
      lastPgWriteError: this.lastPgWriteError,
      pgConfigRowCount: this.pgConfigRowCount,
      configCacheTtlMs: this.configCacheTtlMs,
      localConfigFilePath: relativeLocalPath,
      localConfigFileExists: fs.existsSync(this.filePath),
      globalPaused: state.globalPaused,
      planningCategories,
    };
  }

  public async getSummary(recentLimit = 40, options?: { forceRefresh?: boolean }): Promise<QuotaGovernanceSummary> {
    const nowDate = new Date();
    const now = nowDate.toISOString();
    const dayUtc = utcDayKey(now);
    const monthUtc = utcMonthKey(now);
    const resetsAtDaily = getNextDailyResetUtcIso(nowDate);
    const resetsAtMonthly = getNextMonthlyResetUtcIso(nowDate);
    const state = await this.hydrateFromPostgresIfNeeded(this.loadState(), monthUtc, options);
    const imgSummary = await this.imageLedger.getSummary(50);

    const warnings: string[] = [];
    if (state.globalPaused) {
      warnings.push('Global free-tier safety pause is active — new metered operations are blocked.');
    }

    const categories: QuotaCategorySummary[] = QUOTA_CATEGORIES.map((category) => {
      const baseCfg = state.categories[category];
      const isFlux =
        category === 'flux_scene' || category === 'flux_character_ref' || category === 'flux_thumbnail';

      let config = baseCfg;
      let dailyUsed = 0;
      let monthlyUsed = 0;
      let dailyTokensUsed = 0;
      let monthlyTokensUsed = 0;
      let providerReportedMonthly = 0;
      let estimatedUnreportedMonthly = 0;
      let blockedCountMonthly = 0;
      let failedCountMonthly = 0;

      if (isFlux) {
        const purpose: ImageGenerationPurpose =
          category === 'flux_scene'
            ? 'scene'
            : category === 'flux_character_ref'
              ? 'character_reference'
              : 'thumbnail';
        dailyUsed = imgSummary.byPurposeDaily[purpose] ?? 0;
        monthlyUsed = imgSummary.byPurposeMonthly[purpose] ?? 0;
        config = {
          ...baseCfg,
          dailyLimit: imgSummary.settings.dailyRequestLimit,
          monthlyLimit: imgSummary.settings.monthlyRequestLimit,
          verified: imgSummary.settings.budgetVerified,
          updatedAt: imgSummary.settings.updatedAt,
          updatedBy: imgSummary.settings.verifiedBy,
        };
        const matchingRecords = imgSummary.recentRecords.filter((r) => r.purpose === purpose);
        blockedCountMonthly = matchingRecords.filter((r) => r.status === 'quota_blocked').length;
        failedCountMonthly = matchingRecords.filter((r) => r.status === 'failed').length;
        providerReportedMonthly = matchingRecords.filter(
          (r) => r.usageSource === 'provider_reported' && countsTowardQuota(r.status),
        ).length;
        estimatedUnreportedMonthly = Math.max(0, monthlyUsed - providerReportedMonthly);
      } else {
        const events = state.events.filter(
          (e) => e.category === category && utcMonthKey(e.createdAt) === monthUtc,
        );
        for (const e of events) {
          if (e.status === 'quota_blocked') blockedCountMonthly += 1;
          else if (e.status === 'failed') failedCountMonthly += 1;
          if (e.status === 'succeeded' || e.status === 'reserved' || e.status === 'failed') {
            monthlyUsed += e.units;
            monthlyTokensUsed += e.tokens ?? 0;
            if (utcDayKey(e.createdAt) === dayUtc) {
              dailyUsed += e.units;
              dailyTokensUsed += e.tokens ?? 0;
            }
            if (e.usageSource === 'provider_reported') providerReportedMonthly += e.units;
            else estimatedUnreportedMonthly += e.units;
          }
        }
      }

      const dailyRemaining =
        config.verified && config.dailyLimit > 0 ? Math.max(0, config.dailyLimit - dailyUsed) : null;
      const monthlyRemaining =
        config.verified && config.monthlyLimit > 0 ? Math.max(0, config.monthlyLimit - monthlyUsed) : null;
      const percentOfDaily =
        config.verified && config.dailyLimit > 0
          ? Number(((dailyUsed / config.dailyLimit) * 100).toFixed(1))
          : null;
      const percentOfMonthly =
        config.verified && config.monthlyLimit > 0
          ? Number(((monthlyUsed / config.monthlyLimit) * 100).toFixed(1))
          : null;
      const peakPct = Math.max(percentOfDaily ?? 0, percentOfMonthly ?? 0);

      let status: QuotaCategorySummary['status'] = 'ok';
      if (state.globalPaused || config.paused) status = 'paused';
      else if (!config.verified) status = 'unverified';
      else if (
        (config.dailyLimit > 0 && dailyUsed >= config.dailyLimit) ||
        (config.monthlyLimit > 0 && monthlyUsed >= config.monthlyLimit)
      ) status = 'blocked';
      else if (config.verified && peakPct >= FREE_TIER_CRITICAL_PERCENT) status = 'critical';
      else if (config.verified && peakPct >= FREE_TIER_WARN_PERCENT) status = 'warning';

      if (status === 'warning' || status === 'critical' || status === 'blocked') {
        const hitDaily = percentOfDaily !== null && percentOfDaily >= peakPct;
        const catDailyReset = getNextDailyResetIsoForCategory(category, nowDate);
        const resetHint = hitDaily ? `resets ${catDailyReset}` : `resets ${resetsAtMonthly}`;
        warnings.push(
          `${config.label}: ${status === 'critical' ? '90%+ CRITICAL' : status === 'warning' ? '70%+ WARNING' : 'BLOCKED'} (${monthlyUsed}/${config.monthlyLimit} ${config.unit} monthly, ${dailyUsed}/${config.dailyLimit} daily — ${resetHint}).`,
        );
      }

      return {
        config,
        dailyUsed,
        dailyRemaining,
        monthlyUsed,
        monthlyRemaining,
        dailyTokensUsed,
        monthlyTokensUsed,
        providerReportedMonthly,
        estimatedUnreportedMonthly,
        blockedCountMonthly,
        failedCountMonthly,
        percentOfDaily,
        percentOfMonthly,
        resetsAtDaily: getNextDailyResetIsoForCategory(category, nowDate),
        resetsAtMonthly,
        resetTimezone:
          category === 'gemini_planning' || category === 'gemini_tts'
            ? 'America/Los_Angeles'
            : 'UTC',
        hasFreeTier: FREE_TIER_LIMITS[category].hasFreeTier,
        status,
      };
    });

    const recentEvents = [...state.events]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.max(1, Math.min(100, recentLimit)));

    return {
      dayUtc,
      monthUtc,
      globalPaused: state.globalPaused,
      paidFallbackEnabled: false,
      warnPercent: FREE_TIER_WARN_PERCENT,
      criticalPercent: FREE_TIER_CRITICAL_PERCENT,
      categories,
      warnings,
      recentEvents,
    };
  }
}

export const defaultImageQuotaLedger = new ImageQuotaLedger();
export const defaultQuotaGovernance = new UnifiedQuotaGovernance({
  imageLedger: defaultImageQuotaLedger,
});

