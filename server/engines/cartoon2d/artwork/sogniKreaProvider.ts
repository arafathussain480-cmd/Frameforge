import crypto from 'node:crypto';
import net from 'node:net';
import { validateGeneratedImageBuffer } from '../../images/validation.ts';
import type { ValidatedImageInfo } from '../../images/types.ts';
import { hasTransparentPngPixels } from './pngTransparency.ts';
import {
  SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT,
  SOGNI_KREA_BASE_SPARK_COST,
  SogniSparkBudget,
  defaultSogniSparkBudget,
  isSogniPaidModeFlagged,
  type SogniAccountEligibilitySnapshot,
  type SogniSparkMonthlyStatus,
} from './sogniSparkBudget.ts';

export const SOGNI_KREA_TURBO_MODEL_ID = 'krea2_turbo_fp8_scaled' as const;
export const SOGNI_DEFAULT_REST_BASE_URL = 'https://api.sogni.ai';
export const SOGNI_DEFAULT_STEPS = 8;
export const SOGNI_MAX_STEPS = 20;
export const SOGNI_DEFAULT_GUIDANCE = 1.0;
export const SOGNI_DEFAULT_WIDTH = 1024;
export const SOGNI_DEFAULT_HEIGHT = 1024;
export const SOGNI_MIN_DIMENSION = 256;
export const SOGNI_MAX_DIMENSION = 2560;
export const SOGNI_MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;

export const SOGNI_KREA_COMMERCIAL_LICENSE_NOTICE =
  'Sogni Terms grant user ownership and commercial usage rights for outputs; upstream Krea 2 Community License permits commercial deployment below license scale thresholds and forbids using outputs to train competing AI models.';

export type SogniNetworkType = 'fast' | 'relaxed';

export type SogniErrorCode =
  | 'not_configured'
  | 'disabled_by_policy'
  | 'zero_cost_unconfirmed'
  | 'payment_verification_required'
  | 'billing_required'
  | 'quota_exhausted'
  | 'auth_failed'
  | 'invalid_request'
  | 'timeout'
  | 'invalid_response'
  | 'invalid_image'
  | 'provider_failed';

export class SogniArtworkError extends Error {
  constructor(
    message: string,
    public readonly code: SogniErrorCode,
    public readonly httpStatus?: number,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = 'SogniArtworkError';
  }
}

export interface SogniKreaCapabilitiesSpec {
  providerId: 'sogni-krea-2-turbo';
  displayName: 'Sogni Supernet — Krea 2 Turbo';
  modelId: typeof SOGNI_KREA_TURBO_MODEL_ID;
  supportsTextToImage: true;
  supportsImageToImage: true;
  /** Supports single startingImage + startingImageStrength reference guidance via i2i, NOT multi-image contextImages identity lock. */
  supportsReferenceConditioning: true;
  supportsContextImages: false;
  /** Diffusion RGB output only; PNG container does not auto-produce transparent alpha cutouts. */
  supportsTransparency: false;
  supportsMultiViewConsistency: false;
  supportsExpressionConsistency: false;
  supportsIdentityConsistency: false;
  supportedTasks: readonly ['character_generation', 'character_editing', 'environment_artwork', 'props_generation', 'thumbnails'];
  maxDimension: number;
  defaultSteps: number;
  maxSteps: number;
  defaultGuidance: number;
  commercialLicenseNotice: string;
}

export const SOGNI_KREA_CAPABILITIES: SogniKreaCapabilitiesSpec = {
  providerId: 'sogni-krea-2-turbo',
  displayName: 'Sogni Supernet — Krea 2 Turbo',
  modelId: SOGNI_KREA_TURBO_MODEL_ID,
  supportsTextToImage: true,
  supportsImageToImage: true,
  supportsReferenceConditioning: true,
  supportsContextImages: false,
  supportsTransparency: false,
  supportsMultiViewConsistency: false,
  supportsExpressionConsistency: false,
  supportsIdentityConsistency: false,
  supportedTasks: [
    'character_generation',
    'character_editing',
    'environment_artwork',
    'props_generation',
    'thumbnails',
  ] as const,
  maxDimension: SOGNI_MAX_DIMENSION,
  defaultSteps: SOGNI_DEFAULT_STEPS,
  maxSteps: SOGNI_MAX_STEPS,
  defaultGuidance: SOGNI_DEFAULT_GUIDANCE,
  commercialLicenseNotice: SOGNI_KREA_COMMERCIAL_LICENSE_NOTICE,
};

export interface SogniKreaConfigStatus {
  provider: 'sogni-krea-2-turbo';
  modelId: typeof SOGNI_KREA_TURBO_MODEL_ID;
  transport: 'sogni_sdk_and_rest';
  network: SogniNetworkType;
  configured: boolean;
  enabled: boolean;
  zeroCostConfirmed: boolean;
  paymentMethodExempt: boolean;
  paidSparkBlocked: boolean;
  freeCreditOnlyMode: true;
  maxSpendUsd: 0;
  hardMonthlyFreeSparkLimit: typeof SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT;
  eligibleForLiveGeneration: boolean;
  missingEnvVars: string[];
  capabilities: SogniKreaCapabilitiesSpec;
  paidFallbackEnabled: false;
  commercialLicenseNotice: string;
}

export interface SogniProgressEvent {
  progressPercent: number;
  stage: 'queued' | 'estimating' | 'running' | 'downloading' | 'completed';
  projectId?: string;
  jobId?: string;
}

export interface SogniKreaGenerateRequest {
  requestId: string;
  idempotencyKey?: string;
  task?: string;
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  steps?: number;
  guidance?: number;
  seed?: number;
  network?: SogniNetworkType;
  /** Optional starting image buffer for image-to-image reference editing on krea2_turbo_fp8_scaled. */
  startingImage?: Buffer;
  /** Effect strength of startingImage (0..1, default 0.5). */
  startingImageStrength?: number;
  /** Optional character profile / style note recorded in provenance (not sent if unused by model). */
  characterReferenceNote?: string;
  onProgress?: (evt: SogniProgressEvent) => void;
}

export interface SogniKreaGenerateResult {
  status: 'completed';
  provider: 'sogni-krea-2-turbo';
  modelId: typeof SOGNI_KREA_TURBO_MODEL_ID;
  transport: 'sogni_sdk_and_rest';
  network: SogniNetworkType;
  requestId: string;
  projectId: string;
  jobId: string;
  imageUrl: string | null;
  imageBuffer: Buffer;
  imageInfo: ValidatedImageInfo;
  hasTransparentPixels: boolean;
  supportsTransparency: false;
  usedStartingImage: boolean;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  seed: number | null;
  sha256: string;
  estimatedSpark: number;
  actualSpark: number | null;
  costUsd: 0;
  freeCreditOnlyMode: true;
  tokenType: 'spark';
  billingMode: 'tokens';
  commercialLicenseNotice: string;
  generatedAt: string;
}

export interface SogniSdkEstimateInput {
  apiKey: string;
  network: SogniNetworkType;
  modelId: typeof SOGNI_KREA_TURBO_MODEL_ID;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  startingImageStrength?: number;
}

export interface SogniSdkGenerateInput {
  appId: string;
  apiKey: string;
  network: SogniNetworkType;
  modelId: typeof SOGNI_KREA_TURBO_MODEL_ID;
  positivePrompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  seed?: number;
  startingImage?: Buffer;
  startingImageStrength?: number;
  timeoutMs: number;
  onProgress?: (evt: SogniProgressEvent) => void;
}

export interface SogniSdkGenerateOutput {
  projectId: string;
  jobId: string;
  resultUrl?: string;
  imageBuffer?: Buffer;
  seed: number | null;
  actualSpark: number | null;
}

export interface SogniSdkTransport {
  estimateCost(input: SogniSdkEstimateInput): Promise<{ estimatedSpark: number }>;
  generateImage(input: SogniSdkGenerateInput): Promise<SogniSdkGenerateOutput>;
}

function normalizeEnvSecret(raw?: string): string {
  let cleaned = (raw ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

export function redactSogniSecrets(message: string, secrets: string[] = []): string {
  let out = String(message ?? '');
  for (const s of secrets) {
    if (s && s.length >= 6) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out
    .replace(/\b(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1[REDACTED]')
    .replace(/\bsogni_(?:dev|key|api)_[A-Za-z0-9._-]{4,}/gi, '[REDACTED_SOGNI_KEY]');
}

export function estimateKreaSparkFormula(
  width: number,
  height: number,
  steps: number,
  network: SogniNetworkType,
): number {
  const mp = Math.max(0.25, (width * height) / (1024 * 1024));
  const stepRatio = Math.max(0.5, steps / SOGNI_DEFAULT_STEPS);
  const netMultiplier = network === 'fast' ? 1.25 : 1.0;
  return Math.round(SOGNI_KREA_BASE_SPARK_COST * mp * stepRatio * netMultiplier * 1000) / 1000;
}

function isBlockedPrivateIpOrHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal')) return true;
  if (net.isIP(hostname)) {
    if (hostname === '::1' || hostname.startsWith('fc') || hostname.startsWith('fd') || hostname.startsWith('fe80')) {
      return true;
    }
    const parts = hostname.split('.').map(Number);
    if (parts.length === 4) {
      const [a, b] = parts;
      if (a === 10 || a === 127 || a === 0) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
    }
  }
  return false;
}

function classifySdkError(err: unknown, secrets: string[]): SogniArtworkError {
  if (err instanceof SogniArtworkError) return err;
  const obj = err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const status =
    typeof obj?.status === 'number'
      ? obj.status
      : typeof obj?.statusCode === 'number'
        ? obj.statusCode
        : undefined;
  const rawCode = typeof obj?.code === 'string' || typeof obj?.code === 'number' ? String(obj.code) : '';
  const msg = redactSogniSecrets(
    err instanceof Error ? err.message : typeof obj?.message === 'string' ? obj.message : String(err),
    secrets,
  );
  const lower = msg.toLowerCase();

  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError' || lower.includes('timed out'))) {
    return new SogniArtworkError(`Sogni Krea 2 Turbo timed out: ${msg}`, 'timeout', status, true);
  }
  if (status === 401 || status === 403 || rawCode === '401' || /unauthorized|invalid api key|forbidden/i.test(lower)) {
    return new SogniArtworkError(`Sogni authentication failed: ${msg}`, 'auth_failed', status ?? 401, false);
  }
  if (status === 402 || /payment required|premium spark|paid credit|insufficient.*subscription/i.test(lower)) {
    return new SogniArtworkError(`Sogni billing/paid Spark required: ${msg}`, 'billing_required', status ?? 402, false);
  }
  if (status === 429 || rawCode === '123' || /insufficient balance|quota|rate limit|too many requests/i.test(lower)) {
    return new SogniArtworkError(`Sogni free Spark quota exhausted or rate-limited: ${msg}`, 'quota_exhausted', status ?? 429, false);
  }
  if (/econnreset|etimedout|eai_again|socket hang up|network/i.test(lower) || (status !== undefined && status >= 500)) {
    return new SogniArtworkError(`Sogni transient service error: ${msg}`, 'provider_failed', status, true);
  }
  return new SogniArtworkError(`Sogni Krea 2 Turbo failed: ${msg}`, 'provider_failed', status, false);
}

export class DefaultSogniSdkTransport implements SogniSdkTransport {
  private readonly restEndpoint: string;

  constructor(options: { restEndpoint?: string } = {}) {
    this.restEndpoint = options.restEndpoint ?? SOGNI_DEFAULT_REST_BASE_URL;
  }

  public async estimateCost(input: SogniSdkEstimateInput): Promise<{ estimatedSpark: number }> {
    const mod = await import('@sogni-ai/sogni-client');
    const client = await mod.SogniClient.createInstance({
      appId: `frameforge-est-${crypto.randomUUID()}`,
      appSource: 'frameforge',
      apiKey: input.apiKey,
      authType: 'apiKey',
      network: input.network,
      restEndpoint: this.restEndpoint,
      disableSocket: true,
    });
    try {
      const est = await client.projects.estimateCost({
        network: input.network,
        tokenType: 'spark',
        billingMode: 'tokens',
        model: input.modelId,
        imageCount: 1,
        stepCount: input.steps,
        previewCount: 0,
        width: input.width,
        height: input.height,
        sizePreset: 'custom',
        guidance: input.guidance,
        outputFormat: 'png',
        ...(typeof input.startingImageStrength === 'number'
          ? { startingImageStrength: input.startingImageStrength }
          : {}),
      });
      const parsed = Number(est.spark ?? est.token);
      if (Number.isFinite(parsed) && parsed > 0) {
        return { estimatedSpark: Math.round(parsed * 1000) / 1000 };
      }
      return {
        estimatedSpark: estimateKreaSparkFormula(input.width, input.height, input.steps, input.network),
      };
    } finally {
      client.dispose();
    }
  }

  public async generateImage(input: SogniSdkGenerateInput): Promise<SogniSdkGenerateOutput> {
    const mod = await import('@sogni-ai/sogni-client');
    const client = await mod.SogniClient.createInstance({
      appId: input.appId,
      appSource: 'frameforge',
      apiKey: input.apiKey,
      authType: 'apiKey',
      network: input.network,
      restEndpoint: this.restEndpoint,
    });

    let createdProject: Awaited<ReturnType<typeof client.projects.create>> | null = null;
    try {
      const project = await client.projects.create({
        type: 'image',
        modelId: input.modelId,
        numberOfMedia: 1,
        positivePrompt: input.positivePrompt,
        ...(input.negativePrompt ? { negativePrompt: input.negativePrompt } : {}),
        steps: input.steps,
        guidance: input.guidance,
        network: input.network,
        ...(typeof input.seed === 'number' ? { seed: input.seed } : {}),
        tokenType: 'spark',
        billingMode: 'tokens',
        sizePreset: 'custom',
        width: input.width,
        height: input.height,
        outputFormat: 'png',
        numberOfPreviews: 0,
        savedUploads: false,
        ...(input.startingImage ? { startingImage: input.startingImage } : {}),
        ...(typeof input.startingImageStrength === 'number'
          ? { startingImageStrength: input.startingImageStrength }
          : {}),
      });
      createdProject = project;

      input.onProgress?.({ progressPercent: 5, stage: 'queued', projectId: project.id });

      project.on('progress', (pct) => {
        input.onProgress?.({
          progressPercent: Math.max(5, Math.min(95, Number(pct) || 0)),
          stage: 'running',
          projectId: project.id,
        });
      });

      const urls = await Promise.race<string[]>([
        project.waitForCompletion(),
        new Promise<never>((_, reject) => {
          setTimeout(() => {
            reject(
              new SogniArtworkError(
                `Sogni project ${project.id} timed out after ${input.timeoutMs}ms.`,
                'timeout',
                undefined,
                true,
              ),
            );
          }, input.timeoutMs).unref?.();
        }),
      ]);

      const firstJob = project.jobs[0];
      const resultUrl = urls[0] ?? firstJob?.resultUrl ?? undefined;
      if (!resultUrl) {
        throw new SogniArtworkError(
          `Sogni project ${project.id} completed without a downloadable result URL.`,
          'invalid_response',
        );
      }
      return {
        projectId: project.id,
        jobId: firstJob?.id ?? project.id,
        resultUrl,
        seed: typeof firstJob?.seed === 'number' ? firstJob.seed : input.seed ?? null,
        actualSpark: null,
      };
    } catch (err) {
      if (err instanceof SogniArtworkError && err.code === 'timeout' && createdProject) {
        await createdProject.cancel().catch(() => {});
      }
      throw err;
    } finally {
      client.dispose();
    }
  }
}

export interface SogniKreaProviderOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  sdkTransport?: SogniSdkTransport;
  sparkBudget?: SogniSparkBudget;
  restBaseUrl?: string;
  timeoutMs?: number;
  maxTransientRetries?: number;
  appId?: string;
  allowUnsafeBaseUrlForTest?: boolean;
}

export class SogniKreaArtworkProvider {
  public readonly providerId = 'sogni-krea-2-turbo' as const;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;
  private readonly sdkTransport: SogniSdkTransport;
  private readonly sparkBudget: SogniSparkBudget;
  private readonly restBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxTransientRetries: number;
  private readonly appId: string;

  constructor(options: SogniKreaProviderOptions = {}) {
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.restBaseUrl = (options.restBaseUrl ?? SOGNI_DEFAULT_REST_BASE_URL).replace(/\/+$/, '');
    if (!options.allowUnsafeBaseUrlForTest) {
      const parsed = new URL(this.restBaseUrl);
      if (parsed.protocol !== 'https:' || isBlockedPrivateIpOrHost(parsed.hostname)) {
        throw new Error('Sogni REST base URL must be a public HTTPS endpoint.');
      }
    }
    this.sdkTransport = options.sdkTransport ?? new DefaultSogniSdkTransport({ restEndpoint: this.restBaseUrl });
    this.sparkBudget = options.sparkBudget ?? defaultSogniSparkBudget;
    this.timeoutMs = Math.max(5_000, Math.min(180_000, options.timeoutMs ?? 90_000));
    this.maxTransientRetries = Math.max(0, Math.min(2, options.maxTransientRetries ?? 1));
    this.appId = options.appId ?? `frameforge-sogni-${process.pid}`;
  }

  private readCredentials() {
    const apiKey = normalizeEnvSecret(this.env.SOGNI_API_KEY);
    const enabled = normalizeEnvSecret(this.env.SOGNI_ENABLE).toLowerCase() === 'true';
    const zeroCostConfirmed =
      normalizeEnvSecret(this.env.SOGNI_ZERO_COST_CONFIRMED).toLowerCase() === 'true';
    const paymentMethodExempt =
      normalizeEnvSecret(this.env.SOGNI_PAYMENT_METHOD_EXEMPT).toLowerCase() === 'true';
    const paidSparkBlocked = isSogniPaidModeFlagged(this.env);
    const rawNetwork = normalizeEnvSecret(this.env.SOGNI_NETWORK).toLowerCase();
    const network: SogniNetworkType = rawNetwork === 'fast' ? 'fast' : 'relaxed';
    return { apiKey, enabled, zeroCostConfirmed, paymentMethodExempt, paidSparkBlocked, network };
  }

  public getConfiguration(): SogniKreaConfigStatus {
    const { apiKey, enabled, zeroCostConfirmed, paymentMethodExempt, paidSparkBlocked, network } =
      this.readCredentials();
    const missingEnvVars: string[] = [];
    if (!apiKey) missingEnvVars.push('SOGNI_API_KEY');
    if (!enabled) missingEnvVars.push('SOGNI_ENABLE');
    if (!zeroCostConfirmed) missingEnvVars.push('SOGNI_ZERO_COST_CONFIRMED');
    const configured = Boolean(apiKey);
    const monthlyLimit = Number(this.env.SOGNI_MONTHLY_FREE_SPARK_LIMIT ?? '');
    return {
      provider: 'sogni-krea-2-turbo',
      modelId: SOGNI_KREA_TURBO_MODEL_ID,
      transport: 'sogni_sdk_and_rest',
      network,
      configured,
      enabled,
      zeroCostConfirmed,
      paymentMethodExempt,
      paidSparkBlocked,
      freeCreditOnlyMode: true,
      maxSpendUsd: 0,
      hardMonthlyFreeSparkLimit:
        Number.isFinite(monthlyLimit) && monthlyLimit > 0
          ? (Math.min(SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT, Math.floor(monthlyLimit)) as typeof SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT)
          : SOGNI_HARD_MONTHLY_FREE_SPARK_LIMIT,
      eligibleForLiveGeneration: configured && enabled && zeroCostConfirmed && !paidSparkBlocked,
      missingEnvVars,
      capabilities: SOGNI_KREA_CAPABILITIES,
      paidFallbackEnabled: false,
      commercialLicenseNotice: SOGNI_KREA_COMMERCIAL_LICENSE_NOTICE,
    };
  }

  public async getBudgetStatus(): Promise<SogniSparkMonthlyStatus> {
    return this.sparkBudget.getMonthlyStatus();
  }

  /**
   * Checks free Monthly Boost Spark eligibility and current account Spark balances
   * against Sogni REST endpoints without generating images or spending Spark.
   */
  public async checkAccountEligibility(): Promise<SogniAccountEligibilitySnapshot> {
    const { apiKey, enabled, zeroCostConfirmed, paymentMethodExempt, paidSparkBlocked } =
      this.readCredentials();
    const secrets = [apiKey];
    const now = new Date().toISOString();

    if (paidSparkBlocked) {
      const snap: SogniAccountEligibilitySnapshot = {
        checkedAt: now,
        username: null,
        emailVerified: false,
        paymentVerifiedOrExempt: false,
        requiresPaymentVerification: false,
        freeSparkAvailable: 0,
        premiumSparkBalance: 0,
        settledSparkBalance: 0,
        totalNetSparkBalance: 0,
        sogniTokenBalance: 0,
        eligibleForFreeGeneration: false,
        blockingReason:
          'Blocked: Sogni paid Spark, Unlimited subscription, auto top-up, or maxSpendUsd > 0 flags are forbidden under strict $0 policy.',
        statusCategory: 'policy_blocked',
      };
      await this.sparkBudget.syncAccountSnapshot(snap);
      return snap;
    }

    if (!apiKey) {
      const snap: SogniAccountEligibilitySnapshot = {
        checkedAt: now,
        username: null,
        emailVerified: false,
        paymentVerifiedOrExempt: paymentMethodExempt,
        requiresPaymentVerification: false,
        freeSparkAvailable: 0,
        premiumSparkBalance: 0,
        settledSparkBalance: 0,
        totalNetSparkBalance: 0,
        sogniTokenBalance: 0,
        eligibleForFreeGeneration: false,
        blockingReason: 'Missing SOGNI_API_KEY.',
        statusCategory: 'missing_credentials',
      };
      await this.sparkBudget.syncAccountSnapshot(snap);
      return snap;
    }

    let meRes: Response;
    let balRes: Response;
    try {
      [meRes, balRes] = await Promise.all([
        this.fetchImpl(`${this.restBaseUrl}/v2/account/me`, {
          headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(15_000),
        }),
        this.fetchImpl(`${this.restBaseUrl}/v4/account/balance`, {
          headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(15_000),
        }),
      ]);
    } catch (err) {
      const msg = redactSogniSecrets(err instanceof Error ? err.message : String(err), secrets);
      const snap: SogniAccountEligibilitySnapshot = {
        checkedAt: now,
        username: null,
        emailVerified: false,
        paymentVerifiedOrExempt: paymentMethodExempt,
        requiresPaymentVerification: false,
        freeSparkAvailable: 0,
        premiumSparkBalance: 0,
        settledSparkBalance: 0,
        totalNetSparkBalance: 0,
        sogniTokenBalance: 0,
        eligibleForFreeGeneration: false,
        blockingReason: `Sogni account eligibility probe failed: ${msg}`,
        statusCategory: 'blocked_free_eligibility',
      };
      await this.sparkBudget.syncAccountSnapshot(snap);
      return snap;
    }

    if (meRes.status === 401 || meRes.status === 403 || balRes.status === 401 || balRes.status === 403) {
      const snap: SogniAccountEligibilitySnapshot = {
        checkedAt: now,
        username: null,
        emailVerified: false,
        paymentVerifiedOrExempt: paymentMethodExempt,
        requiresPaymentVerification: false,
        freeSparkAvailable: 0,
        premiumSparkBalance: 0,
        settledSparkBalance: 0,
        totalNetSparkBalance: 0,
        sogniTokenBalance: 0,
        eligibleForFreeGeneration: false,
        blockingReason: `Sogni API key rejected (HTTP ${meRes.status === 401 || meRes.status === 403 ? meRes.status : balRes.status}).`,
        statusCategory: 'blocked_free_eligibility',
      };
      await this.sparkBudget.syncAccountSnapshot(snap);
      return snap;
    }

    if (!meRes.ok || !balRes.ok) {
      const snap: SogniAccountEligibilitySnapshot = {
        checkedAt: now,
        username: null,
        emailVerified: false,
        paymentVerifiedOrExempt: paymentMethodExempt,
        requiresPaymentVerification: false,
        freeSparkAvailable: 0,
        premiumSparkBalance: 0,
        settledSparkBalance: 0,
        totalNetSparkBalance: 0,
        sogniTokenBalance: 0,
        eligibleForFreeGeneration: false,
        blockingReason: `Sogni account endpoint returned HTTP ${!meRes.ok ? meRes.status : balRes.status}.`,
        statusCategory: 'blocked_free_eligibility',
      };
      await this.sparkBudget.syncAccountSnapshot(snap);
      return snap;
    }

    const meJson = (await meRes.json().catch(() => ({}))) as Record<string, unknown>;
    const balJson = (await balRes.json().catch(() => ({}))) as Record<string, unknown>;
    const meData = (meJson.data && typeof meJson.data === 'object' ? meJson.data : meJson) as Record<string, unknown>;
    const balData = (balJson.data && typeof balJson.data === 'object' ? balJson.data : balJson) as Record<string, unknown>;

    const sparkObj = (balData.spark && typeof balData.spark === 'object' ? balData.spark : {}) as Record<string, unknown>;
    const sogniObj = (balData.sogni && typeof balData.sogni === 'object' ? balData.sogni : {}) as Record<string, unknown>;

    const num = (v: unknown) => {
      const n = Number(v ?? 0);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    };

    const settledSpark = num(sparkObj.settled);
    const totalNetSpark = num(sparkObj.net || sparkObj.settled);
    const premiumSpark = num(sparkObj.premiumCredit);
    const freeSpark = Math.max(0, Math.round((totalNetSpark - premiumSpark) * 1000) / 1000);
    const sogniToken = num(sogniObj.net || sogniObj.settled);
    const emailVerified = meData.emailVerified === true;
    const username = typeof meData.username === 'string' ? meData.username : null;

    const apiPaymentVerified =
      meData.paymentMethodVerified === true ||
      meData.freeSparkEligible === true ||
      meData.paymentVerified === true;
    const apiRequiresPayment =
      meData.requiresPaymentVerification === true || meData.paymentMethodVerified === false;

    // Fail closed: SOGNI_PAYMENT_METHOD_EXEMPT can NEVER bypass genuine payment verification requirements from the API.
    const paymentVerifiedOrExempt = Boolean(
      (apiPaymentVerified || paymentMethodExempt) && !apiRequiresPayment,
    );
    const requiresPaymentVerification = apiRequiresPayment || !paymentVerifiedOrExempt;

    let blockingReason: string | null = null;
    if (!enabled) {
      blockingReason = 'Sogni Krea 2 Turbo is disabled (set SOGNI_ENABLE=true after confirming eligibility).';
    } else if (!zeroCostConfirmed) {
      blockingReason = 'Sogni zero-cost usage unconfirmed (set SOGNI_ZERO_COST_CONFIRMED=true).';
    } else if (!emailVerified) {
      blockingReason = 'Sogni account email is not verified; verify email before using free Monthly Boost Spark.';
    } else if (requiresPaymentVerification) {
      blockingReason =
        'BLOCKED: Web-created Sogni accounts require a verified payment method to collect/spend free Monthly Boost Spark unless exempt (native Mac/iOS signup or worker operator). Confirm exemption via SOGNI_PAYMENT_METHOD_EXEMPT=true or keep Krea blocked under $0 policy.';
    } else if (freeSpark <= 0) {
      blockingReason =
        premiumSpark > 0
          ? `Free Spark exhausted (0 free Spark available; ${premiumSpark} paid Spark locked untouched under strict $0 policy).`
          : 'Free Monthly Boost Spark balance is 0; generation paused until monthly UTC reset.';
    }

    const eligibleForFreeGeneration = blockingReason === null;
    const snap: SogniAccountEligibilitySnapshot = {
      checkedAt: now,
      username,
      emailVerified,
      paymentVerifiedOrExempt,
      requiresPaymentVerification,
      freeSparkAvailable: freeSpark,
      premiumSparkBalance: premiumSpark,
      settledSparkBalance: settledSpark,
      totalNetSparkBalance: totalNetSpark,
      sogniTokenBalance: sogniToken,
      eligibleForFreeGeneration,
      blockingReason,
      statusCategory: eligibleForFreeGeneration ? 'verified_eligible' : 'blocked_free_eligibility',
    };
    await this.sparkBudget.syncAccountSnapshot(snap);
    return snap;
  }

  public async estimateSparkCost(input: {
    width?: number;
    height?: number;
    steps?: number;
    guidance?: number;
    network?: SogniNetworkType;
    startingImageStrength?: number;
  } = {}): Promise<{ estimatedSpark: number; source: 'provider_api' | 'formula_fallback' }> {
    const { apiKey, network: defaultNetwork } = this.readCredentials();
    const width = Math.round(input.width ?? SOGNI_DEFAULT_WIDTH);
    const height = Math.round(input.height ?? SOGNI_DEFAULT_HEIGHT);
    const steps = Math.max(1, Math.min(SOGNI_MAX_STEPS, Math.round(input.steps ?? SOGNI_DEFAULT_STEPS)));
    const guidance = Math.max(0.1, Math.min(10, input.guidance ?? SOGNI_DEFAULT_GUIDANCE));
    const network = input.network ?? defaultNetwork;

    if (!apiKey) {
      return {
        estimatedSpark: estimateKreaSparkFormula(width, height, steps, network),
        source: 'formula_fallback',
      };
    }

    try {
      const res = await this.sdkTransport.estimateCost({
        apiKey,
        network,
        modelId: SOGNI_KREA_TURBO_MODEL_ID,
        width,
        height,
        steps,
        guidance,
        startingImageStrength: input.startingImageStrength,
      });
      return { estimatedSpark: res.estimatedSpark, source: 'provider_api' };
    } catch {
      return {
        estimatedSpark: estimateKreaSparkFormula(width, height, steps, network),
        source: 'formula_fallback',
      };
    }
  }

  public async generate(input: SogniKreaGenerateRequest): Promise<SogniKreaGenerateResult> {
    const { apiKey, enabled, zeroCostConfirmed, paymentMethodExempt, paidSparkBlocked, network: defaultNet } =
      this.readCredentials();
    const secrets = [apiKey];

    if (paidSparkBlocked) {
      throw new SogniArtworkError(
        'Paid Spark, subscriptions, auto top-up, or maxSpendUsd > 0 are strictly forbidden under FrameForge $0 policy.',
        'billing_required',
      );
    }
    if (!enabled) {
      throw new SogniArtworkError(
        'Sogni Krea 2 Turbo is disabled. Set SOGNI_ENABLE=true only after confirming free Monthly Boost Spark eligibility.',
        'disabled_by_policy',
      );
    }
    if (!zeroCostConfirmed) {
      throw new SogniArtworkError(
        'Sogni zero-cost usage is not confirmed. Set SOGNI_ZERO_COST_CONFIRMED=true after verifying free-credit-only mode.',
        'zero_cost_unconfirmed',
      );
    }
    if (!apiKey) {
      throw new SogniArtworkError('SOGNI_API_KEY is not configured.', 'not_configured');
    }

    const prompt = (input.prompt ?? '').trim();
    if (!input.requestId?.trim() || !prompt || prompt.length > 8000) {
      throw new SogniArtworkError('A valid requestId and prompt (1-8000 chars) are required.', 'invalid_request');
    }

    const width = Math.round(input.width ?? SOGNI_DEFAULT_WIDTH);
    const height = Math.round(input.height ?? SOGNI_DEFAULT_HEIGHT);
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < SOGNI_MIN_DIMENSION ||
      height < SOGNI_MIN_DIMENSION ||
      width > SOGNI_MAX_DIMENSION ||
      height > SOGNI_MAX_DIMENSION ||
      width % 8 !== 0 ||
      height % 8 !== 0
    ) {
      throw new SogniArtworkError(
        `Krea 2 Turbo dimensions must be multiples of 8 between ${SOGNI_MIN_DIMENSION} and ${SOGNI_MAX_DIMENSION}.`,
        'invalid_request',
      );
    }

    const steps = Math.max(1, Math.min(SOGNI_MAX_STEPS, Math.round(input.steps ?? SOGNI_DEFAULT_STEPS)));
    const guidance = Math.max(0.1, Math.min(10, input.guidance ?? SOGNI_DEFAULT_GUIDANCE));
    const network: SogniNetworkType = input.network ?? defaultNet;

    let startingImageStrength: number | undefined;
    if (input.startingImage) {
      if (!Buffer.isBuffer(input.startingImage) || input.startingImage.length === 0) {
        throw new SogniArtworkError('startingImage must be a non-empty image Buffer.', 'invalid_request');
      }
      startingImageStrength = Math.max(0, Math.min(1, input.startingImageStrength ?? 0.5));
    }

    // Gate on live/latest account snapshot if we haven't checked or if snapshot requires payment verification.
    const currentBudget = await this.sparkBudget.getMonthlyStatus();
    if (!currentBudget.accountSnapshot) {
      const eligibility = await this.checkAccountEligibility();
      if (!eligibility.eligibleForFreeGeneration) {
        throw new SogniArtworkError(
          eligibility.blockingReason ?? 'Sogni account is not eligible for $0 free Spark generation.',
          eligibility.requiresPaymentVerification ? 'payment_verification_required' : 'quota_exhausted',
        );
      }
    } else if (currentBudget.accountSnapshot.requiresPaymentVerification && !paymentMethodExempt) {
      throw new SogniArtworkError(
        currentBudget.accountSnapshot.blockingReason ??
          'Sogni account requires payment verification unless exempt (SOGNI_PAYMENT_METHOD_EXEMPT=true); blocked under $0 policy.',
        'payment_verification_required',
      );
    }

    input.onProgress?.({ progressPercent: 2, stage: 'estimating' });
    const costQuote = await this.estimateSparkCost({
      width,
      height,
      steps,
      guidance,
      network,
      startingImageStrength,
    });

    const reservation = await this.sparkBudget.reserve({
      requestId: input.requestId,
      idempotencyKey: input.idempotencyKey ?? input.requestId,
      modelId: SOGNI_KREA_TURBO_MODEL_ID,
      task: input.task ?? (input.startingImage ? 'character_editing' : 'character_generation'),
      estimatedSpark: costQuote.estimatedSpark,
    });

    if (!reservation.allowed || !reservation.record) {
      const errCode: SogniErrorCode =
        reservation.reason === 'paid_spark_forbidden'
          ? 'billing_required'
          : reservation.reason === 'payment_verification_required'
            ? 'payment_verification_required'
            : 'quota_exhausted';
      throw new SogniArtworkError(reservation.message, errCode);
    }

    const reservationId = reservation.record.id;
    const idemKey = input.idempotencyKey ?? input.requestId;
    let finalized = false;

    const finalizeOnce = async (
      status: 'succeeded' | 'failed' | 'quota_blocked',
      actualSpark: number | null,
      jobId?: string | null,
      errorMessage?: string | null,
    ) => {
      if (finalized) return;
      finalized = true;
      await this.sparkBudget.finalize({
        recordId: reservationId,
        idempotencyKey: idemKey,
        status,
        actualSpark,
        usageSource: actualSpark !== null ? 'provider_settled' : 'local_estimated',
        jobId,
        errorMessage,
      });
    };

    try {
      let sdkOut: SogniSdkGenerateOutput | null = null;
      let lastErr: SogniArtworkError | null = null;

      for (let attempt = 0; attempt <= this.maxTransientRetries; attempt += 1) {
        try {
          sdkOut = await this.sdkTransport.generateImage({
            appId: this.appId,
            apiKey,
            network,
            modelId: SOGNI_KREA_TURBO_MODEL_ID,
            positivePrompt: prompt,
            negativePrompt: input.negativePrompt?.trim().slice(0, 2000),
            width,
            height,
            steps,
            guidance,
            seed: input.seed,
            startingImage: input.startingImage,
            startingImageStrength,
            timeoutMs: this.timeoutMs,
            onProgress: input.onProgress,
          });
          lastErr = null;
          break;
        } catch (err) {
          const classified = classifySdkError(err, secrets);
          lastErr = classified;
          // NEVER retry auth, billing, quota exhaustion, or invalid request errors.
          if (!classified.retryable || attempt >= this.maxTransientRetries) {
            break;
          }
        }
      }

      if (lastErr || !sdkOut) {
        const finalErr = lastErr ?? new SogniArtworkError('Sogni Krea 2 Turbo returned no result.', 'provider_failed');
        const budgetStatus: 'quota_blocked' | 'failed' =
          finalErr.code === 'quota_exhausted' || finalErr.code === 'billing_required' || finalErr.code === 'auth_failed'
            ? 'quota_blocked'
            : 'failed';
        await finalizeOnce(budgetStatus, budgetStatus === 'quota_blocked' ? 0 : null, null, finalErr.message);
        throw finalErr;
      }

      let imageBuffer: Buffer;
      let safeImageUrl: string | null = null;

      if (sdkOut.imageBuffer && Buffer.isBuffer(sdkOut.imageBuffer)) {
        imageBuffer = sdkOut.imageBuffer;
        safeImageUrl = sdkOut.resultUrl ?? null;
      } else if (sdkOut.resultUrl) {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(sdkOut.resultUrl);
          if (parsedUrl.protocol !== 'https:' || isBlockedPrivateIpOrHost(parsedUrl.hostname)) {
            throw new Error('Disallowed URL scheme or private host');
          }
        } catch {
          const msg = 'Sogni returned an invalid or unsafe result URL.';
          await finalizeOnce('failed', null, sdkOut.jobId, msg);
          throw new SogniArtworkError(msg, 'invalid_response');
        }
        safeImageUrl = parsedUrl.toString();
        input.onProgress?.({
          progressPercent: 96,
          stage: 'downloading',
          projectId: sdkOut.projectId,
          jobId: sdkOut.jobId,
        });

        let dlRes: Response;
        try {
          dlRes = await this.fetchImpl(safeImageUrl, { signal: AbortSignal.timeout(30_000) });
        } catch (err) {
          const msg = redactSogniSecrets(err instanceof Error ? err.message : String(err), secrets);
          const dlErr = new SogniArtworkError(`Failed to download Sogni image: ${msg}`, 'provider_failed');
          await finalizeOnce('failed', null, sdkOut.jobId, dlErr.message);
          throw dlErr;
        }
        if (!dlRes.ok) {
          const dlErr = new SogniArtworkError(
            `Failed to download Sogni result image: HTTP ${dlRes.status}`,
            'provider_failed',
            dlRes.status,
          );
          await finalizeOnce('failed', null, sdkOut.jobId, dlErr.message);
          throw dlErr;
        }
        const contentLen = Number(dlRes.headers.get('content-length') ?? '0');
        if (Number.isFinite(contentLen) && contentLen > SOGNI_MAX_DOWNLOAD_BYTES) {
          const msg = `Sogni downloaded image exceeds ${SOGNI_MAX_DOWNLOAD_BYTES} bytes.`;
          await finalizeOnce('failed', null, sdkOut.jobId, msg);
          throw new SogniArtworkError(msg, 'invalid_image');
        }
        imageBuffer = Buffer.from(await dlRes.arrayBuffer());
      } else {
        const msg = 'Sogni returned neither image bytes nor a result URL.';
        await finalizeOnce('failed', null, sdkOut.jobId, msg);
        throw new SogniArtworkError(msg, 'invalid_response');
      }

      if (imageBuffer.length === 0 || imageBuffer.length > SOGNI_MAX_DOWNLOAD_BYTES) {
        const msg = 'Sogni image payload is empty or exceeds size ceiling.';
        await finalizeOnce('failed', sdkOut.actualSpark, sdkOut.jobId, msg);
        throw new SogniArtworkError(msg, 'invalid_image');
      }

      const imageInfo = validateGeneratedImageBuffer(imageBuffer);
      if (!imageInfo.ok) {
        const msg = `Sogni Krea 2 Turbo output failed raster validation: ${imageInfo.error}`;
        await finalizeOnce('failed', sdkOut.actualSpark, sdkOut.jobId, msg);
        throw new SogniArtworkError(msg, 'invalid_image');
      }

      await finalizeOnce('succeeded', sdkOut.actualSpark, sdkOut.jobId, null);

      input.onProgress?.({
        progressPercent: 100,
        stage: 'completed',
        projectId: sdkOut.projectId,
        jobId: sdkOut.jobId,
      });

      const sha256 = crypto.createHash('sha256').update(imageBuffer).digest('hex');
      const hasTransparentPixels =
        imageInfo.mimeType === 'image/png' ? hasTransparentPngPixels(imageBuffer) : false;

      return {
        status: 'completed',
        provider: 'sogni-krea-2-turbo',
        modelId: SOGNI_KREA_TURBO_MODEL_ID,
        transport: 'sogni_sdk_and_rest',
        network,
        requestId: input.requestId,
        projectId: sdkOut.projectId,
        jobId: sdkOut.jobId,
        imageUrl: safeImageUrl,
        imageBuffer,
        imageInfo,
        hasTransparentPixels,
        supportsTransparency: false,
        usedStartingImage: Boolean(input.startingImage),
        width: imageInfo.width,
        height: imageInfo.height,
        steps,
        guidance,
        seed: sdkOut.seed ?? (typeof input.seed === 'number' ? input.seed : null),
        sha256,
        estimatedSpark: costQuote.estimatedSpark,
        actualSpark: sdkOut.actualSpark,
        costUsd: 0,
        freeCreditOnlyMode: true,
        tokenType: 'spark',
        billingMode: 'tokens',
        commercialLicenseNotice: SOGNI_KREA_COMMERCIAL_LICENSE_NOTICE,
        generatedAt: new Date().toISOString(),
      };
    } catch (err) {
      if (!finalized) {
        await finalizeOnce('failed', null, null, redactSogniSecrets(err instanceof Error ? err.message : String(err), secrets));
      }
      throw err;
    }
  }
}

export const defaultSogniKreaProvider = new SogniKreaArtworkProvider();
