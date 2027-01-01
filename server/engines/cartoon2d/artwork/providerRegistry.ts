import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getPool } from '../../../db/client.ts';

function isPostgresEnabled(): boolean {
  return (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres';
}
import {
  WorkersAiNeuronBudget,
  defaultWorkersAiNeuronBudget,
  type WorkersAiDailyNeuronStatus,
} from '../../images/workersAiNeuronBudget.ts';
import {
  CloudflareLeonardoArtworkProvider,
  type CloudflareLeonardoConfigStatus,
} from './leonardoArtworkProvider.ts';
import {
  SenseNovaArtworkProvider,
  type SenseNovaConfiguration,
} from './sensenovaArtworkProvider.ts';
import {
  SOGNI_DEFAULT_HEIGHT,
  SOGNI_DEFAULT_STEPS,
  SOGNI_DEFAULT_WIDTH,
  SOGNI_KREA_COMMERCIAL_LICENSE_NOTICE,
  SOGNI_KREA_TURBO_MODEL_ID,
  SogniKreaArtworkProvider,
  redactSogniSecrets,
  type SogniKreaConfigStatus,
} from './sogniKreaProvider.ts';
import {
  SogniSparkBudget,
  defaultSogniSparkBudget,
  type SogniSparkMonthlyStatus,
} from './sogniSparkBudget.ts';

export type RegisteredArtworkProviderId =
  | 'sogni-krea-2-turbo'
  | 'cloudflare-leonardo-phoenix'
  | 'cloudflare-leonardo-lucid'
  | 'sensenova-u1.6-lite'
  | 'flux-2-klein-4b';

export type ArtworkTaskType =
  | 'character_generation'
  | 'character_editing'
  | 'environment_artwork'
  | 'props_generation'
  | 'thumbnails';

export const ARTWORK_TASKS: readonly ArtworkTaskType[] = [
  'character_generation',
  'character_editing',
  'environment_artwork',
  'props_generation',
  'thumbnails',
] as const;

export const CARTOON_ARTWORK_TASKS: ReadonlySet<ArtworkTaskType> = new Set<ArtworkTaskType>([
  'character_generation',
  'character_editing',
  'environment_artwork',
  'props_generation',
]);

export interface RegisteredProviderConfig {
  providerId: RegisteredArtworkProviderId;
  displayName: string;
  modelId: string;
  enabled: boolean;
  priority: number;
  dailyGenerationLimit: number;
  monthlyGenerationLimit: number;
  maxDailySpendUsd: 0;
  maxMonthlySpendUsd: 0;
  defaultWidth: number;
  defaultHeight: number;
  defaultSteps: number;
  paused: boolean;
  pauseReason: string | null;
  supportedTasks: readonly ArtworkTaskType[];
  capabilities: {
    supportsTextToImage: boolean;
    supportsImageToImage: boolean;
    supportsReferenceConditioning: boolean;
    supportsTransparency: boolean;
    forbiddenForCartoonArtwork: boolean;
  };
  freeTierSummary: string;
  commercialLicenseNote: string;
  updatedAt: string;
}

export interface ArtworkErrorLogEntry {
  id: string;
  providerId: RegisteredArtworkProviderId;
  task: ArtworkTaskType | string;
  message: string;
  occurredAt: string;
}

export interface ArtworkGenerationHistoryEntry {
  id: string;
  providerId: RegisteredArtworkProviderId;
  modelId: string;
  task: ArtworkTaskType | string;
  requestId: string;
  status: 'succeeded' | 'failed' | 'quota_blocked' | 'policy_blocked';
  dayUtc: string;
  monthUtc: string;
  sparkUsed: number | null;
  neuronsUsed: number | null;
  costUsd: 0;
  cloudinaryUrl: string | null;
  errorMessage: string | null;
  createdAt: string;
}

interface RegistryFileState {
  version: 1;
  providers: Record<RegisteredArtworkProviderId, RegisteredProviderConfig>;
  routing: Record<ArtworkTaskType, RegisteredArtworkProviderId[]>;
  errors: ArtworkErrorLogEntry[];
  history: ArtworkGenerationHistoryEntry[];
}

export interface ProviderSelectionCriteria {
  task: ArtworkTaskType;
  requireTransparency?: boolean;
  requireReferenceConditioning?: boolean;
  requireImageToImage?: boolean;
  preferredProviderId?: RegisteredArtworkProviderId | null;
  env?: NodeJS.ProcessEnv;
}

export interface ProviderSelectionDecision {
  selectedProviderId: RegisteredArtworkProviderId | null;
  selectedConfig: RegisteredProviderConfig | null;
  candidatesEvaluated: Array<{
    providerId: RegisteredArtworkProviderId;
    eligible: boolean;
    reasons: string[];
  }>;
  blockingReason: string | null;
}

export interface ProviderRegistrySnapshot {
  checkedAt: string;
  dayUtc: string;
  monthUtc: string;
  maxSpendUsd: 0;
  paidFallbackEnabled: false;
  providers: Array<
    RegisteredProviderConfig & {
      configuredInEnv: boolean;
      eligibleForRuntime: boolean;
      runtimeBlockReasons: string[];
      dailyUsedCount: number;
      monthlyUsedCount: number;
    }
  >;
  routing: Record<ArtworkTaskType, RegisteredArtworkProviderId[]>;
  budgets: {
    sogniSpark: SogniSparkMonthlyStatus;
    cloudflareNeurons: WorkersAiDailyNeuronStatus;
  };
  recentErrors: ArtworkErrorLogEntry[];
  recentHistory: ArtworkGenerationHistoryEntry[];
}

function utcDayKey(iso = new Date().toISOString()): string {
  return iso.slice(0, 10);
}

function utcMonthKey(iso = new Date().toISOString()): string {
  return iso.slice(0, 7);
}

function defaultRegistryFilePath(): string {
  return path.resolve(process.cwd(), 'data', 'artwork-provider-registry.json');
}

function sanitizeErrorText(msg: string): string {
  return redactSogniSecrets(String(msg ?? ''))
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .slice(0, 400);
}

function buildDefaultProviders(nowIso = new Date().toISOString()): Record<RegisteredArtworkProviderId, RegisteredProviderConfig> {
  return {
    'sogni-krea-2-turbo': {
      providerId: 'sogni-krea-2-turbo',
      displayName: 'Sogni Supernet — Krea 2 Turbo',
      modelId: SOGNI_KREA_TURBO_MODEL_ID,
      enabled: true,
      priority: 1,
      dailyGenerationLimit: 60,
      monthlyGenerationLimit: 300,
      maxDailySpendUsd: 0,
      maxMonthlySpendUsd: 0,
      defaultWidth: SOGNI_DEFAULT_WIDTH,
      defaultHeight: SOGNI_DEFAULT_HEIGHT,
      defaultSteps: SOGNI_DEFAULT_STEPS,
      paused: false,
      pauseReason: null,
      supportedTasks: [
        'character_generation',
        'character_editing',
        'environment_artwork',
        'props_generation',
        'thumbnails',
      ],
      capabilities: {
        supportsTextToImage: true,
        supportsImageToImage: true,
        supportsReferenceConditioning: true,
        supportsTransparency: false,
        forbiddenForCartoonArtwork: false,
      },
      freeTierSummary: 'Up to 400 free Spark/month via Sogni Monthly Boost ($0 limit).',
      commercialLicenseNote: SOGNI_KREA_COMMERCIAL_LICENSE_NOTICE,
      updatedAt: nowIso,
    },
    'cloudflare-leonardo-phoenix': {
      providerId: 'cloudflare-leonardo-phoenix',
      displayName: 'Cloudflare Workers AI — Leonardo Phoenix 1.0',
      modelId: '@cf/leonardo/phoenix-1.0',
      enabled: true,
      priority: 2,
      dailyGenerationLimit: 18,
      monthlyGenerationLimit: 500,
      maxDailySpendUsd: 0,
      maxMonthlySpendUsd: 0,
      defaultWidth: 1024,
      defaultHeight: 1024,
      defaultSteps: 25,
      paused: false,
      pauseReason: null,
      supportedTasks: [
        'character_generation',
        'environment_artwork',
        'props_generation',
        'thumbnails',
      ],
      capabilities: {
        supportsTextToImage: true,
        supportsImageToImage: false,
        supportsReferenceConditioning: false,
        supportsTransparency: false,
        forbiddenForCartoonArtwork: false,
      },
      freeTierSummary: 'Shares 10,000 free Neurons/day on Cloudflare Workers AI Free plan.',
      commercialLicenseNote: 'Cloudflare Workers AI partner model permitted for commercial scene generation.',
      updatedAt: nowIso,
    },
    'cloudflare-leonardo-lucid': {
      providerId: 'cloudflare-leonardo-lucid',
      displayName: 'Cloudflare Workers AI — Leonardo Lucid Origin',
      modelId: '@cf/leonardo/lucid-origin',
      enabled: true,
      priority: 3,
      dailyGenerationLimit: 15,
      monthlyGenerationLimit: 400,
      maxDailySpendUsd: 0,
      maxMonthlySpendUsd: 0,
      defaultWidth: 1024,
      defaultHeight: 1024,
      defaultSteps: 25,
      paused: false,
      pauseReason: null,
      supportedTasks: [
        'character_generation',
        'environment_artwork',
        'props_generation',
        'thumbnails',
      ],
      capabilities: {
        supportsTextToImage: true,
        supportsImageToImage: false,
        supportsReferenceConditioning: false,
        supportsTransparency: false,
        forbiddenForCartoonArtwork: false,
      },
      freeTierSummary: 'Shares 10,000 free Neurons/day on Cloudflare Workers AI Free plan.',
      commercialLicenseNote: 'Cloudflare Workers AI partner model permitted for commercial scene generation.',
      updatedAt: nowIso,
    },
    'sensenova-u1.6-lite': {
      providerId: 'sensenova-u1.6-lite',
      displayName: 'SenseNova U1.6 Lite',
      modelId: 'sensenova-u1.6-lite',
      enabled: false,
      priority: 4,
      dailyGenerationLimit: 10,
      monthlyGenerationLimit: 100,
      maxDailySpendUsd: 0,
      maxMonthlySpendUsd: 0,
      defaultWidth: 1024,
      defaultHeight: 1024,
      defaultSteps: 20,
      paused: false,
      pauseReason: null,
      supportedTasks: [
        'character_generation',
        'environment_artwork',
        'props_generation',
        'thumbnails',
      ],
      capabilities: {
        supportsTextToImage: true,
        supportsImageToImage: false,
        supportsReferenceConditioning: false,
        supportsTransparency: false,
        forbiddenForCartoonArtwork: false,
      },
      freeTierSummary: 'Hosted preview gated off unless SENSENOVA_ZERO_COST_CONFIRMED=true & GET /models succeeds.',
      commercialLicenseNote: 'Hosted free beta outputs may be watermarked; verify Token Plan license.',
      updatedAt: nowIso,
    },
    'flux-2-klein-4b': {
      providerId: 'flux-2-klein-4b',
      displayName: 'Cloudflare Workers AI — FLUX 2 Klein 4B',
      modelId: '@cf/black-forest-labs/flux-2-klein-4b',
      enabled: true,
      priority: 5,
      dailyGenerationLimit: 10,
      monthlyGenerationLimit: 250,
      maxDailySpendUsd: 0,
      maxMonthlySpendUsd: 0,
      defaultWidth: 1280,
      defaultHeight: 720,
      defaultSteps: 4,
      paused: false,
      pauseReason: null,
      supportedTasks: ['thumbnails'],
      capabilities: {
        supportsTextToImage: true,
        supportsImageToImage: true,
        supportsReferenceConditioning: true,
        supportsTransparency: false,
        forbiddenForCartoonArtwork: true,
      },
      freeTierSummary: 'Shares 10,000 free Neurons/day; strictly prohibited on 2D cartoon artwork.',
      commercialLicenseNote: 'Preserved for non-cartoon thumbnails and realistic_cinematic pipeline only.',
      updatedAt: nowIso,
    },
  };
}

function buildDefaultRouting(): Record<ArtworkTaskType, RegisteredArtworkProviderId[]> {
  return {
    character_generation: [
      'sogni-krea-2-turbo',
      'cloudflare-leonardo-phoenix',
      'cloudflare-leonardo-lucid',
      'sensenova-u1.6-lite',
    ],
    character_editing: ['sogni-krea-2-turbo'],
    environment_artwork: [
      'cloudflare-leonardo-phoenix',
      'cloudflare-leonardo-lucid',
      'sogni-krea-2-turbo',
      'sensenova-u1.6-lite',
    ],
    props_generation: [
      'sogni-krea-2-turbo',
      'cloudflare-leonardo-phoenix',
      'cloudflare-leonardo-lucid',
      'sensenova-u1.6-lite',
    ],
    thumbnails: [
      'flux-2-klein-4b',
      'cloudflare-leonardo-phoenix',
      'sogni-krea-2-turbo',
      'cloudflare-leonardo-lucid',
    ],
  };
}

export function validateProviderTaskSuitability(
  providerId: RegisteredArtworkProviderId,
  task: ArtworkTaskType,
): string | null {
  if (providerId === 'flux-2-klein-4b' && CARTOON_ARTWORK_TASKS.has(task)) {
    return `Provider "flux-2-klein-4b" is strictly forbidden for 2D cartoon task "${task}".`;
  }
  const defaults = buildDefaultProviders()[providerId];
  if (!defaults.supportedTasks.includes(task)) {
    return `Provider "${providerId}" does not support task "${task}".`;
  }
  return null;
}

export interface ArtworkProviderRegistryOptions {
  filePath?: string;
  env?: NodeJS.ProcessEnv;
  usePostgresOverride?: boolean;
  sogniProvider?: SogniKreaArtworkProvider;
  sogniSparkBudget?: SogniSparkBudget;
  cloudflareLeonardoProvider?: CloudflareLeonardoArtworkProvider;
  senseNovaProvider?: SenseNovaArtworkProvider;
  neuronBudget?: WorkersAiNeuronBudget;
  nowFn?: () => Date;
}

export class ArtworkProviderRegistry {
  private readonly filePath: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly usePostgresOverride?: boolean;
  private readonly sogniProvider: SogniKreaArtworkProvider;
  private readonly sogniSparkBudget: SogniSparkBudget;
  private readonly cloudflareLeonardoProvider: CloudflareLeonardoArtworkProvider;
  private readonly senseNovaProvider: SenseNovaArtworkProvider;
  private readonly neuronBudget: WorkersAiNeuronBudget;
  private readonly nowFn: () => Date;
  private mutexChain: Promise<unknown> = Promise.resolve();

  constructor(options: ArtworkProviderRegistryOptions = {}) {
    this.filePath = options.filePath ?? defaultRegistryFilePath();
    this.env = options.env ?? process.env;
    this.usePostgresOverride = options.usePostgresOverride;
    this.sogniSparkBudget = options.sogniSparkBudget ?? defaultSogniSparkBudget;
    this.sogniProvider =
      options.sogniProvider ??
      new SogniKreaArtworkProvider({ env: this.env, sparkBudget: this.sogniSparkBudget });
    this.neuronBudget = options.neuronBudget ?? defaultWorkersAiNeuronBudget;
    this.cloudflareLeonardoProvider =
      options.cloudflareLeonardoProvider ??
      new CloudflareLeonardoArtworkProvider({ env: this.env, neuronBudget: this.neuronBudget });
    this.senseNovaProvider =
      options.senseNovaProvider ?? new SenseNovaArtworkProvider({ env: this.env });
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

  private isPg(): boolean {
    return this.usePostgresOverride ?? isPostgresEnabled();
  }

  private loadState(): RegistryFileState {
    const nowIso = this.nowFn().toISOString();
    const defaults = buildDefaultProviders(nowIso);
    const defaultRouting = buildDefaultRouting();
    if (!fs.existsSync(this.filePath)) {
      return {
        version: 1,
        providers: defaults,
        routing: defaultRouting,
        errors: [],
        history: [],
      };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<RegistryFileState>;
      const mergedProviders = { ...defaults };
      if (parsed.providers && typeof parsed.providers === 'object') {
        for (const id of Object.keys(defaults) as RegisteredArtworkProviderId[]) {
          const saved = parsed.providers[id];
          if (!saved) continue;
          mergedProviders[id] = {
            ...defaults[id],
            enabled: typeof saved.enabled === 'boolean' ? saved.enabled : defaults[id].enabled,
            priority: Number.isInteger(saved.priority) ? saved.priority : defaults[id].priority,
            dailyGenerationLimit:
              Number.isInteger(saved.dailyGenerationLimit) && saved.dailyGenerationLimit >= 0
                ? saved.dailyGenerationLimit
                : defaults[id].dailyGenerationLimit,
            monthlyGenerationLimit:
              Number.isInteger(saved.monthlyGenerationLimit) && saved.monthlyGenerationLimit >= 0
                ? saved.monthlyGenerationLimit
                : defaults[id].monthlyGenerationLimit,
            maxDailySpendUsd: 0,
            maxMonthlySpendUsd: 0,
            defaultWidth:
              Number.isInteger(saved.defaultWidth) && saved.defaultWidth >= 256 && saved.defaultWidth <= 2560
                ? saved.defaultWidth
                : defaults[id].defaultWidth,
            defaultHeight:
              Number.isInteger(saved.defaultHeight) && saved.defaultHeight >= 256 && saved.defaultHeight <= 2560
                ? saved.defaultHeight
                : defaults[id].defaultHeight,
            defaultSteps:
              Number.isInteger(saved.defaultSteps) && saved.defaultSteps >= 1 && saved.defaultSteps <= 60
                ? saved.defaultSteps
                : defaults[id].defaultSteps,
            paused: typeof saved.paused === 'boolean' ? saved.paused : false,
            pauseReason: typeof saved.pauseReason === 'string' ? saved.pauseReason : null,
            updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : nowIso,
          };
        }
      }

      const mergedRouting = { ...defaultRouting };
      if (parsed.routing && typeof parsed.routing === 'object') {
        for (const task of ARTWORK_TASKS) {
          const rawList = parsed.routing[task];
          if (Array.isArray(rawList) && rawList.length > 0) {
            const validList = rawList.filter(
              (pid): pid is RegisteredArtworkProviderId =>
                pid in defaults && validateProviderTaskSuitability(pid, task) === null,
            );
            if (validList.length > 0) {
              mergedRouting[task] = Array.from(new Set(validList));
            }
          }
        }
      }

      return {
        version: 1,
        providers: mergedProviders,
        routing: mergedRouting,
        errors: Array.isArray(parsed.errors) ? parsed.errors.slice(-200) : [],
        history: Array.isArray(parsed.history) ? parsed.history.slice(-500) : [],
      };
    } catch {
      return {
        version: 1,
        providers: defaults,
        routing: defaultRouting,
        errors: [],
        history: [],
      };
    }
  }

  private saveState(state: RegistryFileState): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }

  private async syncProviderToPg(cfg: RegisteredProviderConfig): Promise<void> {
    if (!this.isPg()) return;
    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO artwork_provider_config (
           provider_id, display_name, model_id, enabled, priority,
           daily_generation_limit, monthly_generation_limit,
           max_daily_spend_usd, max_monthly_spend_usd,
           default_width, default_height, default_steps, paused, pause_reason, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (provider_id) DO UPDATE SET
           enabled = EXCLUDED.enabled,
           priority = EXCLUDED.priority,
           daily_generation_limit = EXCLUDED.daily_generation_limit,
           monthly_generation_limit = EXCLUDED.monthly_generation_limit,
           default_width = EXCLUDED.default_width,
           default_height = EXCLUDED.default_height,
           default_steps = EXCLUDED.default_steps,
           paused = EXCLUDED.paused,
           pause_reason = EXCLUDED.pause_reason,
           updated_at = EXCLUDED.updated_at`,
        [
          cfg.providerId,
          cfg.displayName,
          cfg.modelId,
          cfg.enabled,
          cfg.priority,
          cfg.dailyGenerationLimit,
          cfg.monthlyGenerationLimit,
          cfg.defaultWidth,
          cfg.defaultHeight,
          cfg.defaultSteps,
          cfg.paused,
          cfg.pauseReason,
          cfg.updatedAt,
        ],
      );
    } catch {
      // File registry remains authoritative even when PG migration 010 is pending.
    }
  }

  private async syncRoutingToPg(task: ArtworkTaskType, order: RegisteredArtworkProviderId[]): Promise<void> {
    if (!this.isPg()) return;
    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO artwork_task_routing (task, provider_order, require_free_tier_only, updated_at)
         VALUES ($1, $2::text[], true, now())
         ON CONFLICT (task) DO UPDATE SET
           provider_order = EXCLUDED.provider_order,
           updated_at = now()`,
        [task, order],
      );
    } catch {
      // Safe fallback to local registry JSON.
    }
  }

  private async syncHistoryToPg(entry: ArtworkGenerationHistoryEntry): Promise<void> {
    if (!this.isPg()) return;
    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO artwork_generation_history (
           id, provider_id, model_id, task, request_id, status,
           day_utc, month_utc, spark_used, neurons_used, cost_usd,
           cloudinary_url, error_message, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,$11,$12,$13)
         ON CONFLICT (id) DO NOTHING`,
        [
          entry.id,
          entry.providerId,
          entry.modelId,
          entry.task,
          entry.requestId,
          entry.status,
          entry.dayUtc,
          entry.monthUtc,
          entry.sparkUsed,
          entry.neuronsUsed,
          entry.cloudinaryUrl,
          entry.errorMessage,
          entry.createdAt,
        ],
      );
    } catch {
      // Safe fallback to local registry JSON.
    }
  }

  private evaluateEnvEligibility(
    providerId: RegisteredArtworkProviderId,
    sogniCfg: SogniKreaConfigStatus,
    sogniBudget: SogniSparkMonthlyStatus,
    cfCfg: CloudflareLeonardoConfigStatus,
    cfBudget: WorkersAiDailyNeuronStatus,
    snCfg: SenseNovaConfiguration,
  ): { configuredInEnv: boolean; reasons: string[] } {
    const reasons: string[] = [];

    if (providerId === 'sogni-krea-2-turbo') {
      if (sogniCfg.paidSparkBlocked) reasons.push('Paid Sogni flags are forbidden under strict $0 policy.');
      if (!sogniCfg.enabled) reasons.push('SOGNI_ENABLE is not true.');
      if (!sogniCfg.zeroCostConfirmed) reasons.push('SOGNI_ZERO_COST_CONFIRMED is not true.');
      if (!sogniCfg.configured) reasons.push('SOGNI_API_KEY is not configured.');
      if (sogniBudget.accountSnapshot?.requiresPaymentVerification && !sogniCfg.paymentMethodExempt) {
        reasons.push(
          sogniBudget.accountSnapshot.blockingReason ??
            'Sogni web account requires payment verification unless exempt.',
        );
      }
      if (sogniBudget.pausedQuotaExhausted || sogniBudget.remainingMonthlySpark <= 0) {
        reasons.push(
          `Sogni free monthly Spark exhausted (${sogniBudget.monthlyAccountedSpark}/${sogniBudget.effectiveMonthlyLimitSpark} Spark; resets ${sogniBudget.resetsAtMonthlyUtc}).`,
        );
      }
      return { configuredInEnv: sogniCfg.configured, reasons };
    }

    if (providerId === 'cloudflare-leonardo-phoenix' || providerId === 'cloudflare-leonardo-lucid') {
      if (cfCfg.paidPlanBlocked) reasons.push('Cloudflare paid/overage flags are forbidden under $0 policy.');
      if (!cfCfg.enabled) reasons.push('CLOUDFLARE_AI_ENABLE is not true.');
      if (!cfCfg.zeroCostConfirmed) reasons.push('CLOUDFLARE_AI_ZERO_COST_CONFIRMED is not true.');
      if (!cfCfg.configured) reasons.push(`Missing Cloudflare credentials: ${cfCfg.missingEnvVars.join(', ')}.`);
      if (cfBudget.remainingNeurons <= 0) {
        reasons.push(`Cloudflare daily free Neuron cap reached (${cfBudget.totalAccountedNeurons}/${cfBudget.effectiveDailyLimitNeurons}).`);
      }
      return { configuredInEnv: cfCfg.configured, reasons };
    }

    if (providerId === 'sensenova-u1.6-lite') {
      if (!snCfg.enabled) reasons.push('SENSENOVA_ENABLE is not true.');
      if (!snCfg.zeroCostConfirmed) reasons.push('SENSENOVA_ZERO_COST_CONFIRMED is not true.');
      if (!snCfg.configured) reasons.push('SENSENOVA_API_KEY or config is incomplete.');
      if (snCfg.configError) reasons.push(snCfg.configError);
      return { configuredInEnv: snCfg.configured, reasons };
    }

    // flux-2-klein-4b
    const fluxConfigured = Boolean(
      (this.env.CLOUDFLARE_WORKER_URL && this.env.CLOUDFLARE_WORKER_API_KEY) ||
        (this.env.CLOUDFLARE_ACCOUNT_ID && this.env.CLOUDFLARE_AI_API_TOKEN),
    );
    const fluxVerified = (this.env.FLUX_BUDGET_VERIFIED ?? '').trim().toLowerCase() === 'true';
    if (!fluxConfigured) reasons.push('Cloudflare FLUX worker/API credentials not configured.');
    if (!fluxVerified) reasons.push('FLUX_BUDGET_VERIFIED is not true.');
    if (cfBudget.remainingNeurons <= 0) {
      reasons.push(`Cloudflare daily free Neuron cap reached (${cfBudget.totalAccountedNeurons}/${cfBudget.effectiveDailyLimitNeurons}).`);
    }
    return { configuredInEnv: fluxConfigured, reasons };
  }

  public async updateProviderConfig(
    providerId: RegisteredArtworkProviderId,
    patch: {
      enabled?: boolean;
      priority?: number;
      dailyGenerationLimit?: number;
      monthlyGenerationLimit?: number;
      maxDailySpendUsd?: number;
      maxMonthlySpendUsd?: number;
      defaultWidth?: number;
      defaultHeight?: number;
      defaultSteps?: number;
      paused?: boolean;
      pauseReason?: string | null;
    },
  ): Promise<RegisteredProviderConfig> {
    if (
      (typeof patch.maxDailySpendUsd === 'number' && patch.maxDailySpendUsd > 0) ||
      (typeof patch.maxMonthlySpendUsd === 'number' && patch.maxMonthlySpendUsd > 0)
    ) {
      throw new Error('maxDailySpendUsd and maxMonthlySpendUsd must stay $0 under the strict $0 policy.');
    }

    return this.withMutex(async () => {
      const state = this.loadState();
      const existing = state.providers[providerId];
      if (!existing) {
        throw new Error(`Unknown artwork provider: ${providerId}`);
      }

      const next: RegisteredProviderConfig = {
        ...existing,
        enabled: typeof patch.enabled === 'boolean' ? patch.enabled : existing.enabled,
        priority:
          typeof patch.priority === 'number' && Number.isInteger(patch.priority) && patch.priority >= 1 && patch.priority <= 100
            ? patch.priority
            : existing.priority,
        dailyGenerationLimit:
          typeof patch.dailyGenerationLimit === 'number' &&
          Number.isInteger(patch.dailyGenerationLimit) &&
          patch.dailyGenerationLimit >= 0 &&
          patch.dailyGenerationLimit <= 10_000
            ? patch.dailyGenerationLimit
            : existing.dailyGenerationLimit,
        monthlyGenerationLimit:
          typeof patch.monthlyGenerationLimit === 'number' &&
          Number.isInteger(patch.monthlyGenerationLimit) &&
          patch.monthlyGenerationLimit >= 0 &&
          patch.monthlyGenerationLimit <= 100_000
            ? patch.monthlyGenerationLimit
            : existing.monthlyGenerationLimit,
        maxDailySpendUsd: 0,
        maxMonthlySpendUsd: 0,
        defaultWidth:
          typeof patch.defaultWidth === 'number' &&
          Number.isInteger(patch.defaultWidth) &&
          patch.defaultWidth >= 256 &&
          patch.defaultWidth <= 2560 &&
          patch.defaultWidth % 8 === 0
            ? patch.defaultWidth
            : existing.defaultWidth,
        defaultHeight:
          typeof patch.defaultHeight === 'number' &&
          Number.isInteger(patch.defaultHeight) &&
          patch.defaultHeight >= 256 &&
          patch.defaultHeight <= 2560 &&
          patch.defaultHeight % 8 === 0
            ? patch.defaultHeight
            : existing.defaultHeight,
        defaultSteps:
          typeof patch.defaultSteps === 'number' &&
          Number.isInteger(patch.defaultSteps) &&
          patch.defaultSteps >= 1 &&
          patch.defaultSteps <= 50
            ? patch.defaultSteps
            : existing.defaultSteps,
        paused: typeof patch.paused === 'boolean' ? patch.paused : existing.paused,
        pauseReason:
          patch.paused === false
            ? null
            : patch.pauseReason !== undefined
              ? patch.pauseReason
              : existing.pauseReason,
        updatedAt: this.nowFn().toISOString(),
      };

      state.providers[providerId] = next;
      this.saveState(state);
      await this.syncProviderToPg(next);
      return next;
    });
  }

  public async updateTaskRouting(
    task: ArtworkTaskType,
    providerOrder: RegisteredArtworkProviderId[],
  ): Promise<Record<ArtworkTaskType, RegisteredArtworkProviderId[]>> {
    if (!ARTWORK_TASKS.includes(task)) {
      throw new Error(`Unsupported artwork task "${task}".`);
    }
    if (!Array.isArray(providerOrder) || providerOrder.length === 0) {
      throw new Error('providerOrder must contain at least one provider.');
    }
    const deduped: RegisteredArtworkProviderId[] = [];
    for (const pid of providerOrder) {
      const err = validateProviderTaskSuitability(pid, task);
      if (err) throw new Error(err);
      if (!deduped.includes(pid)) deduped.push(pid);
    }

    return this.withMutex(async () => {
      const state = this.loadState();
      state.routing[task] = deduped;
      this.saveState(state);
      await this.syncRoutingToPg(task, deduped);
      return state.routing;
    });
  }

  public async pauseOnQuotaExhausted(
    providerId: RegisteredArtworkProviderId,
    reason: string,
  ): Promise<RegisteredProviderConfig> {
    return this.updateProviderConfig(providerId, {
      paused: true,
      pauseReason: sanitizeErrorText(reason || 'Free quota exhausted; waiting for automatic UTC reset.'),
    });
  }

  public async resumeProvider(
    providerId: RegisteredArtworkProviderId,
  ): Promise<RegisteredProviderConfig> {
    return this.updateProviderConfig(providerId, {
      paused: false,
      pauseReason: null,
    });
  }

  public async recordGenerationEvent(input: {
    providerId: RegisteredArtworkProviderId;
    modelId: string;
    task: ArtworkTaskType | string;
    requestId: string;
    status: 'succeeded' | 'failed' | 'quota_blocked' | 'policy_blocked';
    sparkUsed?: number | null;
    neuronsUsed?: number | null;
    cloudinaryUrl?: string | null;
    errorMessage?: string | null;
  }): Promise<ArtworkGenerationHistoryEntry> {
    const nowIso = this.nowFn().toISOString();
    const safeError = input.errorMessage ? sanitizeErrorText(input.errorMessage) : null;
    const entry: ArtworkGenerationHistoryEntry = {
      id: `ahist_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      providerId: input.providerId,
      modelId: input.modelId,
      task: input.task,
      requestId: input.requestId,
      status: input.status,
      dayUtc: utcDayKey(nowIso),
      monthUtc: utcMonthKey(nowIso),
      sparkUsed: typeof input.sparkUsed === 'number' && Number.isFinite(input.sparkUsed) ? input.sparkUsed : null,
      neuronsUsed:
        typeof input.neuronsUsed === 'number' && Number.isFinite(input.neuronsUsed)
          ? Math.round(input.neuronsUsed)
          : null,
      costUsd: 0,
      cloudinaryUrl: input.cloudinaryUrl ?? null,
      errorMessage: safeError,
      createdAt: nowIso,
    };

    await this.withMutex(async () => {
      const state = this.loadState();
      state.history.push(entry);
      if (state.history.length > 500) state.history = state.history.slice(-500);
      if (safeError && input.status !== 'succeeded') {
        state.errors.push({
          id: `aerr_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
          providerId: input.providerId,
          task: input.task,
          message: safeError,
          occurredAt: nowIso,
        });
        if (state.errors.length > 200) state.errors = state.errors.slice(-200);
      }
      this.saveState(state);
      await this.syncHistoryToPg(entry);
    });

    return entry;
  }

  public async selectProviderForTask(criteria: ProviderSelectionCriteria): Promise<ProviderSelectionDecision> {
    const nowIso = this.nowFn().toISOString();
    const dayUtc = utcDayKey(nowIso);
    const monthUtc = utcMonthKey(nowIso);

    const [sogniBudget, cfBudget] = await Promise.all([
      this.sogniSparkBudget.getMonthlyStatus(monthUtc, dayUtc),
      this.neuronBudget.getDailyStatus(dayUtc),
    ]);
    const sogniCfg = this.sogniProvider.getConfiguration();
    const cfCfg = this.cloudflareLeonardoProvider.getConfiguration();
    const snCfg = this.senseNovaProvider.getConfiguration();

    return this.withMutex(async () => {
      const state = this.loadState();
      const baseOrder = state.routing[criteria.task] ?? buildDefaultRouting()[criteria.task];
      const orderedIds: RegisteredArtworkProviderId[] = criteria.preferredProviderId
        ? [
            criteria.preferredProviderId,
            ...baseOrder.filter((id) => id !== criteria.preferredProviderId),
          ]
        : [...baseOrder];

      // Auto-clear stale quota pause when monthly/daily counters have reset to full availability.
      let stateMutated = false;
      for (const pid of Object.keys(state.providers) as RegisteredArtworkProviderId[]) {
        const p = state.providers[pid];
        if (!p.paused || !p.pauseReason || !/quota|spark|neuron|reset/i.test(p.pauseReason)) continue;
        if (pid === 'sogni-krea-2-turbo' && !sogniBudget.pausedQuotaExhausted && sogniBudget.remainingMonthlySpark > 0) {
          state.providers[pid] = { ...p, paused: false, pauseReason: null, updatedAt: nowIso };
          stateMutated = true;
        } else if (
          (pid === 'cloudflare-leonardo-phoenix' || pid === 'cloudflare-leonardo-lucid' || pid === 'flux-2-klein-4b') &&
          cfBudget.remainingNeurons > 0
        ) {
          state.providers[pid] = { ...p, paused: false, pauseReason: null, updatedAt: nowIso };
          stateMutated = true;
        }
      }
      if (stateMutated) {
        this.saveState(state);
      }

      // Sort non-preferred candidates by their configured priority ascending while keeping routing order as tie-breaker.
      const prioritized = [...orderedIds].sort((a, b) => {
        if (criteria.preferredProviderId === a) return -1;
        if (criteria.preferredProviderId === b) return 1;
        const pa = state.providers[a]?.priority ?? 100;
        const pb = state.providers[b]?.priority ?? 100;
        if (pa !== pb) return pa - pb;
        return orderedIds.indexOf(a) - orderedIds.indexOf(b);
      });

      const candidatesEvaluated: ProviderSelectionDecision['candidatesEvaluated'] = [];
      let selected: RegisteredProviderConfig | null = null;

      for (const pid of prioritized) {
        const cfg = state.providers[pid];
        if (!cfg) continue;
        const reasons: string[] = [];

        const taskErr = validateProviderTaskSuitability(pid, criteria.task);
        if (taskErr) reasons.push(taskErr);

        if (!cfg.enabled) reasons.push('Provider is disabled in registry settings.');
        if (cfg.paused) reasons.push(cfg.pauseReason ?? 'Provider is paused.');

        if (criteria.requireTransparency && !cfg.capabilities.supportsTransparency) {
          reasons.push('Provider does not generate native transparent RGBA PNG cutouts.');
        }
        if (criteria.requireReferenceConditioning && !cfg.capabilities.supportsReferenceConditioning) {
          reasons.push('Provider does not support reference-image conditioning.');
        }
        if (criteria.requireImageToImage && !cfg.capabilities.supportsImageToImage) {
          reasons.push('Provider does not support image-to-image editing.');
        }

        const dailyUsed = state.history.filter(
          (h) => h.providerId === pid && h.dayUtc === dayUtc && h.status === 'succeeded',
        ).length;
        const monthlyUsed = state.history.filter(
          (h) => h.providerId === pid && h.monthUtc === monthUtc && h.status === 'succeeded',
        ).length;

        if (cfg.dailyGenerationLimit >= 0 && dailyUsed >= cfg.dailyGenerationLimit) {
          reasons.push(`Daily generation cap reached (${dailyUsed}/${cfg.dailyGenerationLimit}).`);
        }
        if (cfg.monthlyGenerationLimit >= 0 && monthlyUsed >= cfg.monthlyGenerationLimit) {
          reasons.push(`Monthly generation cap reached (${monthlyUsed}/${cfg.monthlyGenerationLimit}).`);
        }

        const envCheck = this.evaluateEnvEligibility(pid, sogniCfg, sogniBudget, cfCfg, cfBudget, snCfg);
        reasons.push(...envCheck.reasons);

        const eligible = reasons.length === 0;
        candidatesEvaluated.push({ providerId: pid, eligible, reasons });
        if (eligible && !selected) {
          selected = cfg;
        }
      }

      return {
        selectedProviderId: selected?.providerId ?? null,
        selectedConfig: selected,
        candidatesEvaluated,
        blockingReason: selected
          ? null
          : candidatesEvaluated.map((c) => `${c.providerId}: ${c.reasons.join(' ')}`).join(' | ') ||
            `No eligible $0 provider configured for task "${criteria.task}".`,
      };
    });
  }

  public async getSanitizedSnapshot(): Promise<ProviderRegistrySnapshot> {
    const nowIso = this.nowFn().toISOString();
    const dayUtc = utcDayKey(nowIso);
    const monthUtc = utcMonthKey(nowIso);

    const [sogniBudget, cfBudget] = await Promise.all([
      this.sogniSparkBudget.getMonthlyStatus(monthUtc, dayUtc),
      this.neuronBudget.getDailyStatus(dayUtc),
    ]);
    const sogniCfg = this.sogniProvider.getConfiguration();
    const cfCfg = this.cloudflareLeonardoProvider.getConfiguration();
    const snCfg = this.senseNovaProvider.getConfiguration();

    return this.withMutex(async () => {
      const state = this.loadState();
      const providers = (Object.values(state.providers) as RegisteredProviderConfig[])
        .sort((a, b) => a.priority - b.priority)
        .map((cfg) => {
          const envCheck = this.evaluateEnvEligibility(
            cfg.providerId,
            sogniCfg,
            sogniBudget,
            cfCfg,
            cfBudget,
            snCfg,
          );
          const blockReasons = [...envCheck.reasons];
          if (!cfg.enabled) blockReasons.unshift('Disabled in multi-provider settings.');
          if (cfg.paused) blockReasons.unshift(cfg.pauseReason ?? 'Paused.');

          const dailyUsedCount = state.history.filter(
            (h) => h.providerId === cfg.providerId && h.dayUtc === dayUtc && h.status === 'succeeded',
          ).length;
          const monthlyUsedCount = state.history.filter(
            (h) => h.providerId === cfg.providerId && h.monthUtc === monthUtc && h.status === 'succeeded',
          ).length;

          return {
            ...cfg,
            configuredInEnv: envCheck.configuredInEnv,
            eligibleForRuntime: blockReasons.length === 0,
            runtimeBlockReasons: blockReasons,
            dailyUsedCount,
            monthlyUsedCount,
          };
        });

      return {
        checkedAt: nowIso,
        dayUtc,
        monthUtc,
        maxSpendUsd: 0,
        paidFallbackEnabled: false,
        providers,
        routing: state.routing,
        budgets: {
          sogniSpark: sogniBudget,
          cloudflareNeurons: cfBudget,
        },
        recentErrors: [...state.errors].reverse().slice(0, 25),
        recentHistory: [...state.history].reverse().slice(0, 50),
      };
    });
  }
}

export const defaultArtworkProviderRegistry = new ArtworkProviderRegistry();
