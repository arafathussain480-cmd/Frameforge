import crypto from 'node:crypto';
import { decodeBase64Image, validateGeneratedImageBuffer } from '../../images/validation.ts';
import type { ValidatedImageInfo } from '../../images/types.ts';
import { hasTransparentPngPixels } from './pngTransparency.ts';
import {
  CLOUDFLARE_WORKERS_AI_FREE_DAILY_NEURONS,
  WorkersAiNeuronBudget,
  defaultWorkersAiNeuronBudget,
  extractReportedNeuronsFromResponse,
  type WorkersAiUsageSource,
} from '../../images/workersAiNeuronBudget.ts';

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

function redactSecrets(message: string, secrets: string[]): string {
  let out = String(message ?? '');
  for (const s of secrets) {
    if (s && s.length >= 6) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out.replace(/\b(Bearer\s+)[A-Za-z0-9._-]{12,}/gi, '$1[REDACTED]');
}

export type LeonardoDirectModelId = 'leonardo-phoenix-1.0' | 'lucid-origin';
export type CloudflareLeonardoModelId = '@cf/leonardo/phoenix-1.0' | '@cf/leonardo/lucid-origin';
export type LeonardoModelId = LeonardoDirectModelId | CloudflareLeonardoModelId;

/**
 * Verified model UUIDs for the direct Leonardo.ai Production REST API
 * (https://docs.leonardo.ai/docs/models):
 *   - Phoenix 1.0:  de7d3faf-762f-48e0-b3b7-9d0ac3a3fcf3
 *   - Lucid Origin: 7b592283-e8a7-4c5a-9ba6-d18c31f258b9
 *
 * NOTE: Direct Leonardo.ai API uses LEONARDO_API_KEY and is a PAYG track
 * separate from web app tokens (no recurring free API tier).
 * Do NOT mix these UUIDs or credentials with Cloudflare Workers AI.
 */
export const LEONARDO_DIRECT_MODEL_UUIDS: Record<LeonardoDirectModelId, string> = {
  'leonardo-phoenix-1.0': 'de7d3faf-762f-48e0-b3b7-9d0ac3a3fcf3',
  'lucid-origin': '7b592283-e8a7-4c5a-9ba6-d18c31f258b9',
};

/**
 * Official Cloudflare Workers AI model IDs for Leonardo partner models
 * (https://developers.cloudflare.com/workers-ai/models/).
 *
 * Pricing notes (per Cloudflare Workers AI docs):
 *   - @cf/leonardo/phoenix-1.0:  ~530 Neurons / 512x512 tile + 10 Neurons / step
 *   - @cf/leonardo/lucid-origin: ~636 Neurons / 512x512 tile + 12 Neurons / step
 *   - Shared free allowance: 10,000 Neurons/day across Workers AI (resets 00:00 UTC).
 *   - Workers Free plan hard-stops at 10,000 Neurons/day; Workers Paid bills overage.
 *
 * Do NOT mix these IDs or Cloudflare credentials with direct Leonardo.ai API.
 */
export const CLOUDFLARE_LEONARDO_PRICING = {
  '@cf/leonardo/phoenix-1.0': {
    neuronsPer512Tile: 530,
    neuronsPerStep: 10,
    defaultSteps: 25,
    maxSteps: 50,
    defaultGuidance: 2,
    minGuidance: 2,
    maxGuidance: 10,
    defaultWidth: 1024,
    defaultHeight: 1024,
    maxDimension: 2048,
    responseFormat: 'binary_image' as const,
  },
  '@cf/leonardo/lucid-origin': {
    neuronsPer512Tile: 636,
    neuronsPerStep: 12,
    defaultSteps: 25,
    maxSteps: 40,
    defaultGuidance: 4.5,
    minGuidance: 0,
    maxGuidance: 10,
    defaultWidth: 1120,
    defaultHeight: 1120,
    maxDimension: 2500,
    responseFormat: 'json_base64' as const,
  },
} as const;

export function estimateCloudflareLeonardoNeurons(
  modelId: CloudflareLeonardoModelId,
  width: number,
  height: number,
  steps: number,
): number {
  const spec = CLOUDFLARE_LEONARDO_PRICING[modelId];
  const tiles = Math.max(1, Math.ceil(width / 512) * Math.ceil(height / 512));
  return tiles * spec.neuronsPer512Tile + Math.max(1, Math.round(steps)) * spec.neuronsPerStep;
}

export type LeonardoErrorCode =
  | 'not_configured'
  | 'disabled_by_policy'
  | 'zero_cost_unconfirmed'
  | 'invalid_request'
  | 'auth_failed'
  | 'billing_required'
  | 'quota_exhausted'
  | 'provider_failed'
  | 'timeout'
  | 'invalid_response'
  | 'invalid_image';

export class LeonardoArtworkError extends Error {
  constructor(
    message: string,
    public readonly code: LeonardoErrorCode,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'LeonardoArtworkError';
  }
}

export interface LeonardoArtworkRequest {
  requestId: string;
  modelId?: LeonardoModelId;
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  steps?: number;
  guidance?: number;
  seed?: number;
}

export interface LeonardoArtworkResult {
  status: 'completed';
  provider: 'cloudflare-workers-ai' | 'leonardo-ai-direct';
  transport: 'cloudflare_workers_ai_rest' | 'leonardo_rest_v1';
  modelId: LeonardoModelId;
  upstreamModelIdentifier: string;
  requestId: string;
  generationId?: string;
  imageUrl?: string;
  imageBuffer: Buffer;
  imageInfo: ValidatedImageInfo;
  hasTransparentPixels: boolean;
  supportsTransparency: false;
  supportsReferenceConditioning: false;
  width: number;
  height: number;
  seed: number | null;
  sha256: string;
  estimatedNeurons: number | null;
  /** Provider-reported Neurons from response headers/JSON, or null when unreported (never an estimate). */
  actualNeurons: number | null;
  usageSource: WorkersAiUsageSource;
  /**
   * Honest billing metadata: never claim costUsd = 0 unless verified from the
   * provider's billing endpoint. Free-tier usage is recorded separately.
   */
  costUsd: null;
  costStatus: 'operator_confirmed_free_allowance' | 'unverified';
  billingTrack: 'cloudflare_workers_ai_shared_10k_neurons_daily' | 'leonardo_production_api_payg';
}

export interface CloudflareLeonardoProviderOptions {
  defaultModel?: CloudflareLeonardoModelId;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  neuronBudget?: WorkersAiNeuronBudget;
}

export interface CloudflareLeonardoConfigStatus {
  provider: 'cloudflare-workers-ai';
  transport: 'cloudflare_workers_ai_rest';
  models: readonly CloudflareLeonardoModelId[];
  configured: boolean;
  enabled: boolean;
  zeroCostConfirmed: boolean;
  paidPlanBlocked: boolean;
  hardDailyNeuronLimit: typeof CLOUDFLARE_WORKERS_AI_FREE_DAILY_NEURONS;
  eligibleForLiveGeneration: boolean;
  missingEnvVars: string[];
  supportsTransparency: false;
  supportsReferenceConditioning: false;
  sharedFreeBudgetNote: string;
  paidFallbackEnabled: false;
}

export class CloudflareLeonardoArtworkProvider {
  public readonly providerId = 'cloudflare-workers-ai' as const;
  private readonly defaultModel: CloudflareLeonardoModelId;
  private readonly fetchImpl: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;
  private readonly timeoutMs: number;
  private readonly neuronBudget: WorkersAiNeuronBudget;

  constructor(options: CloudflareLeonardoProviderOptions = {}) {
    this.defaultModel = options.defaultModel ?? '@cf/leonardo/phoenix-1.0';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.env = options.env ?? process.env;
    this.timeoutMs = Math.max(5_000, Math.min(180_000, options.timeoutMs ?? 90_000));
    this.neuronBudget = options.neuronBudget ?? defaultWorkersAiNeuronBudget;
  }

  private readCredentials() {
    const accountId = normalizeEnvSecret(this.env.CLOUDFLARE_ACCOUNT_ID);
    const apiToken = normalizeEnvSecret(
      this.env.CLOUDFLARE_AI_API_TOKEN ||
        this.env.CLOUDFLARE_API_TOKEN ||
        this.env.CF_AI_API_TOKEN,
    );
    const enabled = normalizeEnvSecret(this.env.CLOUDFLARE_AI_ENABLE).toLowerCase() === 'true';
    const zeroCostConfirmed =
      normalizeEnvSecret(this.env.CLOUDFLARE_AI_ZERO_COST_CONFIRMED).toLowerCase() === 'true';
    const paidPlanBlocked =
      normalizeEnvSecret(this.env.CLOUDFLARE_AI_PAID_PLAN).toLowerCase() === 'true' ||
      normalizeEnvSecret(this.env.CLOUDFLARE_AI_ALLOW_OVERAGE).toLowerCase() === 'true';
    return { accountId, apiToken, enabled, zeroCostConfirmed, paidPlanBlocked };
  }

  public getConfiguration(): CloudflareLeonardoConfigStatus {
    const { accountId, apiToken, enabled, zeroCostConfirmed, paidPlanBlocked } = this.readCredentials();
    const missingEnvVars: string[] = [];
    if (!accountId) missingEnvVars.push('CLOUDFLARE_ACCOUNT_ID');
    if (!apiToken) missingEnvVars.push('CLOUDFLARE_AI_API_TOKEN (or CLOUDFLARE_API_TOKEN / CF_AI_API_TOKEN)');
    const configured = Boolean(accountId && apiToken);

    return {
      provider: 'cloudflare-workers-ai',
      transport: 'cloudflare_workers_ai_rest',
      models: ['@cf/leonardo/phoenix-1.0', '@cf/leonardo/lucid-origin'] as const,
      configured,
      enabled,
      zeroCostConfirmed,
      paidPlanBlocked,
      hardDailyNeuronLimit: CLOUDFLARE_WORKERS_AI_FREE_DAILY_NEURONS,
      eligibleForLiveGeneration: configured && enabled && zeroCostConfirmed && !paidPlanBlocked,
      missingEnvVars,
      supportsTransparency: false,
      supportsReferenceConditioning: false,
      sharedFreeBudgetNote:
        'Shares the 10,000 Neurons/day Cloudflare Workers AI free allocation (hard-stop enforced in FrameForge; Workers Free stops at 10,000; Workers Paid overages are forbidden).',
      paidFallbackEnabled: false,
    };
  }

  public async generate(input: LeonardoArtworkRequest): Promise<LeonardoArtworkResult> {
    const { accountId, apiToken, enabled, zeroCostConfirmed, paidPlanBlocked } = this.readCredentials();
    const secrets = [accountId, apiToken];

    if (paidPlanBlocked) {
      throw new LeonardoArtworkError(
        'Cloudflare Workers AI paid/overage flags are forbidden under the $0 policy. Disable CLOUDFLARE_AI_PAID_PLAN and CLOUDFLARE_AI_ALLOW_OVERAGE.',
        'billing_required',
      );
    }
    if (!enabled) {
      throw new LeonardoArtworkError(
        'Cloudflare Workers AI Leonardo generation is disabled. Set CLOUDFLARE_AI_ENABLE=true only after confirming free-plan hard-stop.',
        'disabled_by_policy',
      );
    }
    if (!zeroCostConfirmed) {
      throw new LeonardoArtworkError(
        'Cloudflare Workers AI zero-cost usage is not confirmed. Set CLOUDFLARE_AI_ZERO_COST_CONFIRMED=true after verifying Workers Free plan.',
        'zero_cost_unconfirmed',
      );
    }
    if (!accountId || !apiToken) {
      throw new LeonardoArtworkError(
        'Cloudflare Workers AI credentials are missing (CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AI_API_TOKEN). Do not reuse LEONARDO_API_KEY here.',
        'not_configured',
      );
    }

    const prompt = (input.prompt ?? '').trim();
    if (!input.requestId?.trim() || !prompt || prompt.length > 2048) {
      throw new LeonardoArtworkError(
        'A requestId and prompt of 1–2048 characters are required.',
        'invalid_request',
      );
    }

    const requested = input.modelId ?? this.defaultModel;
    if (requested !== '@cf/leonardo/phoenix-1.0' && requested !== '@cf/leonardo/lucid-origin') {
      throw new LeonardoArtworkError(
        `Model "${String(requested)}" is not a Cloudflare Workers AI Leonardo model ID. Use "@cf/leonardo/phoenix-1.0" or "@cf/leonardo/lucid-origin".`,
        'invalid_request',
      );
    }

    const spec = CLOUDFLARE_LEONARDO_PRICING[requested];
    const width = Math.round(input.width ?? spec.defaultWidth);
    const height = Math.round(input.height ?? spec.defaultHeight);
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 256 ||
      height < 256 ||
      width > spec.maxDimension ||
      height > spec.maxDimension
    ) {
      throw new LeonardoArtworkError(
        `${requested} dimensions must be integers between 256 and ${spec.maxDimension}.`,
        'invalid_request',
      );
    }

    const steps = Math.max(1, Math.min(spec.maxSteps, Math.round(input.steps ?? spec.defaultSteps)));
    const guidance = Math.max(spec.minGuidance, Math.min(spec.maxGuidance, input.guidance ?? spec.defaultGuidance));
    const estimatedNeurons = estimateCloudflareLeonardoNeurons(requested, width, height, steps);

    const payload: Record<string, unknown> = {
      prompt,
      width,
      height,
      guidance,
    };
    if (requested === '@cf/leonardo/phoenix-1.0') {
      payload.num_steps = steps;
      if (input.negativePrompt?.trim()) {
        payload.negative_prompt = input.negativePrompt.trim().slice(0, 1000);
      }
    } else {
      payload.steps = steps;
    }
    if (typeof input.seed === 'number' && Number.isInteger(input.seed) && input.seed >= 0) {
      payload.seed = input.seed;
    }

    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${requested}`;

    // Pre-flight shared 10,000 Neurons/day Free allowance check — stops BEFORE fetch.
    const reservation = await this.neuronBudget.reserve({
      requestId: input.requestId,
      idempotencyKey: input.requestId,
      provider: this.providerId,
      modelId: requested,
      estimatedNeurons,
    });
    if (!reservation.allowed || !reservation.record) {
      throw new LeonardoArtworkError(
        reservation.message,
        reservation.reason === 'paid_plan_forbidden' ? 'billing_required' : 'quota_exhausted',
      );
    }

    const reservationId = reservation.record.id;
    let finalized = false;
    const finalizeOnce = async (
      status: 'succeeded' | 'failed' | 'quota_blocked',
      reportedNeurons: number | null,
      errorMessage?: string | null,
    ) => {
      if (finalized) return;
      finalized = true;
      await this.neuronBudget.finalize({
        recordId: reservationId,
        idempotencyKey: input.requestId,
        status,
        reportedNeurons,
        errorMessage,
      });
    };

    try {
      let response: Response;
      try {
        // Single request per operation — NO automatic retries that could consume quota.
        response = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiToken}`,
            'content-type': 'application/json',
            accept: 'application/json, image/png, image/jpeg, image/webp',
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        const isTimeout =
          err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        const msg = redactSecrets(err instanceof Error ? err.message : String(err), secrets);
        const errorText = isTimeout
          ? `Cloudflare Workers AI (${requested}) request timed out after ${this.timeoutMs}ms.`
          : `Cloudflare Workers AI (${requested}) network error: ${msg}`;
        await finalizeOnce('failed', null, errorText);
        throw new LeonardoArtworkError(errorText, isTimeout ? 'timeout' : 'provider_failed');
      }

      if (response.status === 401 || response.status === 403) {
        const errorText = `Cloudflare Workers AI (${requested}) authentication failed (HTTP ${response.status}). Stopped without retry.`;
        await finalizeOnce('quota_blocked', 0, errorText);
        throw new LeonardoArtworkError(errorText, 'auth_failed', response.status);
      }
      if (response.status === 402) {
        const errorText = `Cloudflare Workers AI (${requested}) requires billing/payment (HTTP 402). Stopped under $0 policy.`;
        await finalizeOnce('quota_blocked', 0, errorText);
        throw new LeonardoArtworkError(errorText, 'billing_required', 402);
      }
      if (response.status === 429) {
        const errorText = `Cloudflare Workers AI (${requested}) quota exhausted or rate-limited (HTTP 429). Stopped without retry.`;
        await finalizeOnce('quota_blocked', 0, errorText);
        throw new LeonardoArtworkError(errorText, 'quota_exhausted', 429);
      }

      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

      if (!response.ok) {
        const errBody = redactSecrets((await response.text().catch(() => '')).slice(0, 300), secrets);
        const lower = errBody.toLowerCase();
        if (lower.includes('neuron') || lower.includes('quota') || lower.includes('limit exceeded')) {
          const errorText = `Cloudflare Workers AI (${requested}) free quota exhausted (HTTP ${response.status}): ${errBody}`;
          await finalizeOnce('quota_blocked', 0, errorText);
          throw new LeonardoArtworkError(errorText, 'quota_exhausted', response.status);
        }
        const errorText = `Cloudflare Workers AI (${requested}) failed (HTTP ${response.status}): ${errBody}`;
        await finalizeOnce('failed', null, errorText);
        throw new LeonardoArtworkError(errorText, 'provider_failed', response.status);
      }

      let imageBuffer: Buffer | null = null;
      let parsedJson: Record<string, unknown> | null = null;
      if (contentType.startsWith('image/')) {
        imageBuffer = Buffer.from(await response.arrayBuffer());
      } else {
        const rawText = await response.text().catch(() => '');
        try {
          parsedJson = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
        } catch {
          parsedJson = null;
        }
        if (!parsedJson) {
          const errorText = `Cloudflare Workers AI (${requested}) returned non-image, non-JSON response.`;
          await finalizeOnce('failed', null, errorText);
          throw new LeonardoArtworkError(errorText, 'invalid_response');
        }
        if (parsedJson.success === false) {
          const msg = redactSecrets(
            JSON.stringify(parsedJson.errors ?? parsedJson.error ?? 'unknown error').slice(0, 260),
            secrets,
          );
          const isQuota = /quota|neuron|limit/i.test(msg);
          const errorText = `Cloudflare Workers AI (${requested}) rejected request: ${msg}`;
          await finalizeOnce(isQuota ? 'quota_blocked' : 'failed', isQuota ? 0 : null, errorText);
          throw new LeonardoArtworkError(errorText, isQuota ? 'quota_exhausted' : 'provider_failed');
        }
        const nested =
          parsedJson.result && typeof parsedJson.result === 'object'
            ? (parsedJson.result as Record<string, unknown>)
            : null;
        const base64 =
          typeof nested?.image === 'string'
            ? nested.image
            : typeof parsedJson.image === 'string'
              ? parsedJson.image
              : '';
        imageBuffer = decodeBase64Image(base64);
      }

      const neuronUsage = extractReportedNeuronsFromResponse(response.headers, parsedJson);

      if (!imageBuffer || imageBuffer.length === 0) {
        const errorText = `Cloudflare Workers AI (${requested}) returned empty image bytes.`;
        await finalizeOnce('failed', neuronUsage.reportedNeurons, errorText);
        throw new LeonardoArtworkError(errorText, 'invalid_response');
      }

      const imageInfo = validateGeneratedImageBuffer(imageBuffer);
      if (!imageInfo.ok) {
        const errorText = `Cloudflare Workers AI (${requested}) image validation failed: ${imageInfo.error}`;
        await finalizeOnce('failed', neuronUsage.reportedNeurons, errorText);
        throw new LeonardoArtworkError(errorText, 'invalid_image');
      }

      await finalizeOnce('succeeded', neuronUsage.reportedNeurons, null);

      const sha256 = crypto.createHash('sha256').update(imageBuffer).digest('hex');
      const hasTransparentPixels =
        imageInfo.mimeType === 'image/png' ? hasTransparentPngPixels(imageBuffer) : false;

      return {
        status: 'completed',
        provider: 'cloudflare-workers-ai',
        transport: 'cloudflare_workers_ai_rest',
        modelId: requested,
        upstreamModelIdentifier: requested,
        requestId: input.requestId,
        imageBuffer,
        imageInfo,
        hasTransparentPixels,
        supportsTransparency: false,
        supportsReferenceConditioning: false,
        width: imageInfo.width,
        height: imageInfo.height,
        seed: typeof input.seed === 'number' ? input.seed : null,
        sha256,
        estimatedNeurons,
        actualNeurons: neuronUsage.reportedNeurons,
        usageSource: neuronUsage.usageSource,
        costUsd: null,
        costStatus: 'operator_confirmed_free_allowance',
        billingTrack: 'cloudflare_workers_ai_shared_10k_neurons_daily',
      };
    } catch (err) {
      if (!finalized) {
        await finalizeOnce('failed', null, redactSecrets(err instanceof Error ? err.message : String(err), secrets));
      }
      throw err;
    }
  }
}

export interface LeonardoDirectProviderOptions {
  defaultModel?: LeonardoDirectModelId;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
  maxPollAttempts?: number;
  pollIntervalMs?: number;
  timeoutMs?: number;
}

export interface LeonardoDirectConfigStatus {
  provider: 'leonardo-ai-direct';
  transport: 'leonardo_rest_v1';
  models: readonly LeonardoDirectModelId[];
  modelUuids: Record<LeonardoDirectModelId, string>;
  configured: boolean;
  enabled: boolean;
  zeroCostConfirmed: boolean;
  eligibleForLiveGeneration: boolean;
  missingEnvVars: string[];
  supportsTransparency: false;
  supportsReferenceConditioning: false;
  billingWarning: string;
  paidFallbackEnabled: false;
}

export class LeonardoArtworkProvider {
  public readonly providerId = 'leonardo-ai-direct' as const;
  private readonly defaultModel: LeonardoDirectModelId;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly env: NodeJS.ProcessEnv;
  private readonly maxPollAttempts: number;
  private readonly pollIntervalMs: number;
  private readonly timeoutMs: number;

  constructor(options: LeonardoDirectModelId | LeonardoDirectProviderOptions = 'leonardo-phoenix-1.0') {
    if (typeof options === 'string') {
      this.defaultModel = options;
      this.fetchImpl = fetch;
      this.sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms));
      this.env = process.env;
      this.maxPollAttempts = 20;
      this.pollIntervalMs = 2_000;
      this.timeoutMs = 30_000;
    } else {
      this.defaultModel = options.defaultModel ?? 'leonardo-phoenix-1.0';
      this.fetchImpl = options.fetchImpl ?? fetch;
      this.sleepImpl = options.sleepImpl ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
      this.env = options.env ?? process.env;
      this.maxPollAttempts = Math.max(1, Math.min(60, options.maxPollAttempts ?? 20));
      this.pollIntervalMs = Math.max(0, Math.min(10_000, options.pollIntervalMs ?? 2_000));
      this.timeoutMs = Math.max(5_000, Math.min(120_000, options.timeoutMs ?? 30_000));
    }
  }

  private readCredentials() {
    const apiKey = normalizeEnvSecret(this.env.LEONARDO_API_KEY);
    const enabled = normalizeEnvSecret(this.env.LEONARDO_DIRECT_API_ENABLE).toLowerCase() === 'true';
    const zeroCostConfirmed =
      normalizeEnvSecret(this.env.LEONARDO_DIRECT_ZERO_COST_CONFIRMED).toLowerCase() === 'true';
    return { apiKey, enabled, zeroCostConfirmed };
  }

  public getConfiguration(): LeonardoDirectConfigStatus {
    const { apiKey, enabled, zeroCostConfirmed } = this.readCredentials();
    const missingEnvVars: string[] = [];
    if (!apiKey) missingEnvVars.push('LEONARDO_API_KEY');
    const configured = Boolean(apiKey);
    return {
      provider: 'leonardo-ai-direct',
      transport: 'leonardo_rest_v1',
      models: ['leonardo-phoenix-1.0', 'lucid-origin'] as const,
      modelUuids: { ...LEONARDO_DIRECT_MODEL_UUIDS },
      configured,
      enabled,
      zeroCostConfirmed,
      eligibleForLiveGeneration: configured && enabled && zeroCostConfirmed,
      missingEnvVars,
      supportsTransparency: false,
      supportsReferenceConditioning: false,
      billingWarning:
        'Direct Leonardo.ai Production API is a dollar-denominated PAYG track separate from web tokens (no recurring free tier; one-time starter credit only).',
      paidFallbackEnabled: false,
    };
  }

  public async generate(input: LeonardoArtworkRequest): Promise<LeonardoArtworkResult> {
    const { apiKey, enabled, zeroCostConfirmed } = this.readCredentials();
    const secrets = [apiKey];

    if (!enabled) {
      throw new LeonardoArtworkError(
        'Direct Leonardo.ai REST API is disabled under the $0 policy. Set LEONARDO_DIRECT_API_ENABLE=true only if using verified non-billed credit.',
        'disabled_by_policy',
      );
    }
    if (!zeroCostConfirmed) {
      throw new LeonardoArtworkError(
        'Direct Leonardo.ai API zero-cost status is not confirmed. Set LEONARDO_DIRECT_ZERO_COST_CONFIRMED=true only after confirming free starter credit with auto top-up OFF.',
        'zero_cost_unconfirmed',
      );
    }
    if (!apiKey) {
      throw new LeonardoArtworkError(
        'LEONARDO_API_KEY is not configured. Do not reuse Cloudflare Workers AI tokens for direct Leonardo.ai REST API.',
        'not_configured',
      );
    }

    const prompt = (input.prompt ?? '').trim();
    if (!input.requestId?.trim() || !prompt || prompt.length > 1500) {
      throw new LeonardoArtworkError(
        'A requestId and prompt of 1–1500 characters are required for direct Leonardo.ai API.',
        'invalid_request',
      );
    }

    const requested = input.modelId ?? this.defaultModel;
    if (requested !== 'leonardo-phoenix-1.0' && requested !== 'lucid-origin') {
      throw new LeonardoArtworkError(
        `Model "${String(requested)}" is not a direct Leonardo.ai model ID. Use "leonardo-phoenix-1.0" or "lucid-origin" (do not pass @cf/leonardo/* IDs here).`,
        'invalid_request',
      );
    }

    const leonardoModelUuid = LEONARDO_DIRECT_MODEL_UUIDS[requested];
    const width = Math.round(input.width ?? 1024);
    const height = Math.round(input.height ?? 1024);
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 512 ||
      height < 512 ||
      width > 1536 ||
      height > 1536 ||
      width % 8 !== 0 ||
      height % 8 !== 0
    ) {
      throw new LeonardoArtworkError(
        'Direct Leonardo.ai API dimensions must be multiples of 8 between 512 and 1536.',
        'invalid_request',
      );
    }

    let submitRes: Response;
    try {
      // Single submission — NO automatic retries that could double-bill credits.
      submitRes = await this.fetchImpl('https://cloud.leonardo.ai/api/rest/v1/generations', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          prompt,
          ...(input.negativePrompt?.trim() ? { negative_prompt: input.negativePrompt.trim().slice(0, 1000) } : {}),
          modelId: leonardoModelUuid,
          width,
          height,
          num_images: 1,
          public: false,
          ...(typeof input.seed === 'number' && Number.isInteger(input.seed) && input.seed >= 0
            ? { seed: input.seed }
            : {}),
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const isTimeout =
        err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      const msg = redactSecrets(err instanceof Error ? err.message : String(err), secrets);
      throw new LeonardoArtworkError(
        isTimeout
          ? `Leonardo.ai direct submission timed out after ${this.timeoutMs}ms.`
          : `Leonardo.ai direct submission failed: ${msg}`,
        isTimeout ? 'timeout' : 'provider_failed',
      );
    }

    if (submitRes.status === 401 || submitRes.status === 403) {
      throw new LeonardoArtworkError(
        `Leonardo.ai authentication failed (HTTP ${submitRes.status}). Stopped without retry.`,
        'auth_failed',
        submitRes.status,
      );
    }
    if (submitRes.status === 402) {
      throw new LeonardoArtworkError(
        'Leonardo.ai billing/credits required (HTTP 402). Stopped under $0 policy.',
        'billing_required',
        402,
      );
    }
    if (submitRes.status === 429) {
      throw new LeonardoArtworkError(
        'Leonardo.ai rate limit or quota exhausted (HTTP 429). Stopped without retry.',
        'quota_exhausted',
        429,
      );
    }
    if (!submitRes.ok) {
      const text = redactSecrets((await submitRes.text().catch(() => '')).slice(0, 260), secrets);
      throw new LeonardoArtworkError(
        `Leonardo.ai generation submission failed (HTTP ${submitRes.status}): ${text}`,
        'provider_failed',
        submitRes.status,
      );
    }

    const submitData = (await submitRes.json().catch(() => null)) as {
      sdGenerationJob?: { generationId?: string };
    } | null;
    const generationId = submitData?.sdGenerationJob?.generationId;
    if (!generationId) {
      throw new LeonardoArtworkError(
        'Leonardo.ai did not return a generationId.',
        'invalid_response',
      );
    }

    let imageUrl: string | null = null;
    let seed: number | null = typeof input.seed === 'number' ? input.seed : null;
    for (let attempt = 0; attempt < this.maxPollAttempts; attempt += 1) {
      if (attempt > 0 || this.pollIntervalMs > 0) {
        await this.sleepImpl(this.pollIntervalMs);
      }
      let pollRes: Response;
      try {
        pollRes = await this.fetchImpl(
          `https://cloud.leonardo.ai/api/rest/v1/generations/${encodeURIComponent(generationId)}`,
          {
            headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(Math.min(this.timeoutMs, 20_000)),
          },
        );
      } catch {
        continue;
      }
      if (pollRes.status === 401 || pollRes.status === 403) {
        throw new LeonardoArtworkError(
          `Leonardo.ai polling auth failed (HTTP ${pollRes.status}).`,
          'auth_failed',
          pollRes.status,
        );
      }
      if (pollRes.status === 402) {
        throw new LeonardoArtworkError(
          'Leonardo.ai billing required during polling (HTTP 402).',
          'billing_required',
          402,
        );
      }
      if (pollRes.status === 429) {
        throw new LeonardoArtworkError(
          'Leonardo.ai rate-limited during polling (HTTP 429).',
          'quota_exhausted',
          429,
        );
      }
      if (!pollRes.ok) continue;
      const pollData = (await pollRes.json().catch(() => null)) as {
        generations_by_pk?: {
          status?: string;
          seed?: number;
          generated_images?: Array<{ url?: string }>;
        };
      } | null;
      const pk = pollData?.generations_by_pk;
      if (pk?.status === 'COMPLETE' && pk.generated_images?.[0]?.url) {
        imageUrl = pk.generated_images[0].url;
        if (typeof pk.seed === 'number' && Number.isFinite(pk.seed)) seed = pk.seed;
        break;
      }
      if (pk?.status === 'FAILED') {
        throw new LeonardoArtworkError(
          `Leonardo.ai generation job ${generationId} failed server-side.`,
          'provider_failed',
        );
      }
    }

    if (!imageUrl) {
      throw new LeonardoArtworkError(
        `Leonardo.ai generation job ${generationId} timed out after ${this.maxPollAttempts} polling attempts.`,
        'timeout',
      );
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(imageUrl);
      if (parsedUrl.protocol !== 'https:') {
        throw new Error('non-https');
      }
    } catch {
      throw new LeonardoArtworkError(
        'Leonardo.ai returned an invalid or non-HTTPS image URL.',
        'invalid_response',
      );
    }

    let imgRes: Response;
    try {
      imgRes = await this.fetchImpl(parsedUrl.toString(), {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err), secrets);
      throw new LeonardoArtworkError(
        `Failed to download image from Leonardo.ai URL: ${msg}`,
        'provider_failed',
      );
    }
    if (!imgRes.ok) {
      throw new LeonardoArtworkError(
        `Failed to download generated image from Leonardo.ai URL: HTTP ${imgRes.status}`,
        'provider_failed',
        imgRes.status,
      );
    }

    const imageBuffer = Buffer.from(await imgRes.arrayBuffer());
    const imageInfo = validateGeneratedImageBuffer(imageBuffer);
    if (!imageInfo.ok) {
      throw new LeonardoArtworkError(
        `Leonardo.ai downloaded image failed raster validation: ${imageInfo.error}`,
        'invalid_image',
      );
    }

    const sha256 = crypto.createHash('sha256').update(imageBuffer).digest('hex');
    const hasTransparentPixels =
      imageInfo.mimeType === 'image/png' ? hasTransparentPngPixels(imageBuffer) : false;

    return {
      status: 'completed',
      provider: 'leonardo-ai-direct',
      transport: 'leonardo_rest_v1',
      modelId: requested,
      upstreamModelIdentifier: leonardoModelUuid,
      requestId: input.requestId,
      generationId,
      imageUrl: parsedUrl.toString(),
      imageBuffer,
      imageInfo,
      hasTransparentPixels,
      supportsTransparency: false,
      supportsReferenceConditioning: false,
      width: imageInfo.width,
      height: imageInfo.height,
      seed,
      sha256,
      estimatedNeurons: null,
      actualNeurons: null,
      usageSource: 'estimated_unreported',
      costUsd: null,
      costStatus: 'operator_confirmed_free_allowance',
      billingTrack: 'leonardo_production_api_payg',
    };
  }
}

export const defaultCloudflareLeonardoProvider = new CloudflareLeonardoArtworkProvider();
export const defaultLeonardoProvider = new LeonardoArtworkProvider('leonardo-phoenix-1.0');
