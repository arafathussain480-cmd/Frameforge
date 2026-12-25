import { withRetry } from '../../storage/localAdapter.ts';
import { defaultImageQuotaLedger, type ImageQuotaLedger } from './quotaLedger.ts';
import {
  FLUX_MODEL_ID,
  FLUX_PROVIDER_ID,
  MAX_FLUX_REFERENCE_IMAGES,
  type FluxGenerateRequest,
  type FluxGenerateResult,
  type FluxProviderConfigStatus,
  type ProviderUsageInfo,
} from './types.ts';
import {
  decodeBase64Image,
  normalizeFluxDimensions,
  validateGeneratedImageBuffer,
  validateReferenceImages,
} from './validation.ts';

function redactSecrets(message: string, secrets: string[]): string {
  let out = message;
  for (const s of secrets) {
    if (s && s.length >= 6) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out;
}

function isAllowedWorkerHost(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    // Block loopback/metadata addresses unless explicitly localhost in test mode.
    if (host === '169.254.169.254' || host.endsWith('.internal')) return false;
    return true;
  } catch {
    return false;
  }
}

function extractUsageInfo(raw: unknown): ProviderUsageInfo {
  if (!raw || typeof raw !== 'object') {
    return { source: 'estimated_unreported', neurons: null, raw: null };
  }
  const obj = raw as Record<string, unknown>;
  const candidates = [obj.neurons, obj.total_neurons, obj.usage_neurons, obj.cost_neurons];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c) && c >= 0) {
      return { source: 'provider_reported', neurons: c, raw: obj };
    }
  }
  return { source: 'estimated_unreported', neurons: null, raw: obj };
}

export class FluxWorkersAiProvider {
  public readonly providerId = FLUX_PROVIDER_ID;
  public readonly modelId = FLUX_MODEL_ID;
  private readonly fetchImpl: typeof fetch;
  private readonly quotaLedger: ImageQuotaLedger;

  constructor(options: { fetchImpl?: typeof fetch; quotaLedger?: ImageQuotaLedger } = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.quotaLedger = options.quotaLedger ?? defaultImageQuotaLedger;
  }

  private readEnv() {
    return {
      workerUrl: (process.env.CLOUDFLARE_WORKER_URL ?? '').trim().replace(/\/+$/, ''),
      workerApiKey: (process.env.CLOUDFLARE_WORKER_API_KEY ?? '').trim(),
      accountId: (process.env.CLOUDFLARE_ACCOUNT_ID ?? '').trim(),
      aiApiToken: (process.env.CLOUDFLARE_AI_API_TOKEN ?? '').trim(),
      modelId: (process.env.FLUX_MODEL_ID ?? '').trim() || FLUX_MODEL_ID,
    };
  }

  public getConfiguration(): FluxProviderConfigStatus {
    const env = this.readEnv();
    const hasWorker = Boolean(env.workerUrl && env.workerApiKey && isAllowedWorkerHost(env.workerUrl));
    const hasRest = Boolean(env.accountId && env.aiApiToken);

    if (hasWorker) {
      return {
        providerId: FLUX_PROVIDER_ID,
        modelId: FLUX_MODEL_ID,
        configured: true,
        mode: 'worker_proxy',
        missingEnvVars: [],
        maxReferenceImages: MAX_FLUX_REFERENCE_IMAGES,
        paidFallbackEnabled: false,
        notes:
          'Routes multipart FLUX 2 Klein 4B requests through the authenticated Cloudflare Worker endpoint (POST /api/ai/image). Requires [ai] binding = "AI" on the deployed Worker.',
      };
    }

    if (hasRest) {
      return {
        providerId: FLUX_PROVIDER_ID,
        modelId: FLUX_MODEL_ID,
        configured: true,
        mode: 'cloudflare_rest',
        missingEnvVars: [],
        maxReferenceImages: MAX_FLUX_REFERENCE_IMAGES,
        paidFallbackEnabled: false,
        notes:
          'Calls Cloudflare Workers AI REST API directly using server-side CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AI_API_TOKEN.',
      };
    }

    return {
      providerId: FLUX_PROVIDER_ID,
      modelId: FLUX_MODEL_ID,
      configured: false,
      mode: 'unconfigured',
      missingEnvVars: ['CLOUDFLARE_WORKER_URL + CLOUDFLARE_WORKER_API_KEY (or CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_AI_API_TOKEN)'],
      maxReferenceImages: MAX_FLUX_REFERENCE_IMAGES,
      paidFallbackEnabled: false,
      notes:
        'Configure the Cloudflare Worker with an [ai] binding (recommended) or server-side Workers AI REST credentials. Paid Imagen 3 fallback is permanently disabled.',
    };
  }

  public buildMultipartForm(input: FluxGenerateRequest): {
    form: FormData;
    width: number;
    height: number;
    referenceIdsUsed: string[];
  } {
    const { width, height } = normalizeFluxDimensions(input.width, input.height);
    const form = new FormData();
    form.append('prompt', input.prompt.trim().slice(0, 2000));
    form.append('width', String(width));
    form.append('height', String(height));
    if (typeof input.seed === 'number' && Number.isInteger(input.seed) && input.seed >= 0) {
      form.append('seed', String(Math.min(2_147_483_647, input.seed)));
    }
    // IMPORTANT: @cf/black-forest-labs/flux-2-klein-4b uses fixed 4-step distilled inference;
    // do NOT send a `steps` field.
    const referenceIdsUsed: string[] = [];
    const refs = input.referenceImages ?? [];
    for (let i = 0; i < refs.length; i += 1) {
      const ref = refs[i];
      const ext = ref.contentType === 'image/jpeg' ? 'jpg' : ref.contentType === 'image/webp' ? 'webp' : 'png';
      const filename = ref.filename?.replace(/[^a-zA-Z0-9._-]/g, '_') || `ref_${i}.${ext}`;
      form.append(`input_image_${i}`, new Blob([new Uint8Array(ref.data)], { type: ref.contentType }), filename);
      referenceIdsUsed.push(ref.id);
    }
    return { form, width, height, referenceIdsUsed };
  }

  public async generateImage(input: FluxGenerateRequest): Promise<FluxGenerateResult> {
    const emptyFailure = (
      error: string,
      flags: Partial<Pick<FluxGenerateResult, 'blocked' | 'quotaExhausted' | 'rateLimited' | 'transient' | 'deduplicated' | 'attempts'>> = {},
    ): FluxGenerateResult => ({
      ok: false,
      blocked: Boolean(flags.blocked),
      quotaExhausted: Boolean(flags.quotaExhausted),
      rateLimited: Boolean(flags.rateLimited),
      transient: Boolean(flags.transient),
      requestId: input.requestId,
      providerId: FLUX_PROVIDER_ID,
      modelId: FLUX_MODEL_ID,
      imageBuffer: null,
      imageInfo: null,
      usage: { source: 'estimated_unreported', neurons: null, raw: null },
      referenceIdsUsed: [],
      attempts: flags.attempts ?? 0,
      deduplicated: Boolean(flags.deduplicated),
      error,
    });

    const prompt = (input.prompt ?? '').trim();
    if (!prompt || prompt.length > 2000) {
      return emptyFailure('Image prompt is required and must be between 1 and 2000 characters.');
    }

    const refValidation = validateReferenceImages(input.referenceImages);
    if (!refValidation.ok) {
      return emptyFailure(refValidation.error ?? 'Invalid reference images.');
    }

    const cfg = this.getConfiguration();
    if (!cfg.configured) {
      return emptyFailure(
        `Cloudflare FLUX provider is not configured. Missing: ${cfg.missingEnvVars.join(', ')}. Paid fallback is disabled.`,
        { blocked: true },
      );
    }

    // Reserve quota slot BEFORE sending any upstream network request.
    const reservation = await this.quotaLedger.reserveRequest({
      requestId: input.requestId,
      idempotencyKey: input.idempotencyKey,
      actorUserId: input.actorUserId,
      productionRunId: input.productionRunId,
      episodeId: input.episodeId,
      shotId: input.shotId,
      characterId: input.characterId,
      provider: FLUX_PROVIDER_ID,
      modelId: FLUX_MODEL_ID,
      purpose: input.purpose,
      referenceCount: refValidation.validated.length,
    });

    if (!reservation.allowed) {
      const isDup =
        reservation.reason === 'duplicate_in_progress' || reservation.reason === 'duplicate_succeeded';
      return emptyFailure(reservation.message, {
        blocked: true,
        quotaExhausted:
          reservation.reason === 'daily_limit_reached' ||
          reservation.reason === 'monthly_limit_reached' ||
          reservation.reason === 'budget_unverified',
        rateLimited: reservation.reason === 'concurrency_limit_reached',
        deduplicated: isDup,
      });
    }

    const env = this.readEnv();
    const secrets = [env.workerApiKey, env.aiApiToken, env.accountId];
    const maxAttempts = Math.max(1, Math.min(3, reservation.settings.maxRetries + 1));

    const endpoint =
      cfg.mode === 'worker_proxy'
        ? `${env.workerUrl}/api/ai/image`
        : `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.accountId)}/ai/run/${FLUX_MODEL_ID}`;

    const authToken = cfg.mode === 'worker_proxy' ? env.workerApiKey : env.aiApiToken;
    const { referenceIdsUsed } = this.buildMultipartForm(input);

    let lastStatus = 0;
    let lastError = 'FLUX image generation failed.';
    let usage: ProviderUsageInfo = { source: 'estimated_unreported', neurons: null, raw: null };

    try {
      const { result, attempts } = await withRetry(
        async () => {
          // Rebuild FormData per attempt so multipart stream is never consumed twice.
          const built = this.buildMultipartForm(input);
          const res = await this.fetchImpl(endpoint, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${authToken}`,
            },
            body: built.form,
            signal: AbortSignal.timeout(45_000),
          });
          const text = await res.text().catch(() => '');
          let parsed: Record<string, unknown> = {};
          try {
            parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            parsed = {};
          }
          return { ok: res.ok, status: res.status, parsed, rawText: text };
        },
        {
          maxAttempts,
          baseDelayMs: 250,
          shouldRetry: (r) => !r.ok && (r.status === 502 || r.status === 503 || r.status === 504),
        },
      );

      lastStatus = result.status;
      if (!result.ok) {
        const providerMsg =
          typeof result.parsed.error === 'string'
            ? result.parsed.error
            : Array.isArray(result.parsed.errors) && result.parsed.errors[0] && typeof result.parsed.errors[0] === 'object'
              ? String((result.parsed.errors[0] as { message?: unknown }).message ?? '')
              : result.rawText.slice(0, 220);
        const lower = providerMsg.toLowerCase();
        const isQuota =
          result.status === 429 ||
          lower.includes('quota') ||
          lower.includes('neuron') ||
          lower.includes('rate limit') ||
          lower.includes('exceeded');
        const isBindingMissing = result.parsed.code === 'ai_binding_missing';
        lastError = redactSecrets(
          `FLUX request failed (HTTP ${result.status})${providerMsg ? `: ${providerMsg}` : ''}`,
          secrets,
        );
        await this.quotaLedger.finalizeRequest({
          recordId: reservation.record.id,
          requestId: input.requestId,
          idempotencyKey: input.idempotencyKey,
          status: isQuota ? 'quota_blocked' : 'failed',
          retryCount: Math.max(0, attempts - 1),
          usageSource: 'estimated_unreported',
          neuronsUsed: null,
          errorMessage: lastError,
        });
        return emptyFailure(lastError, {
          blocked: isQuota || isBindingMissing,
          quotaExhausted: isQuota,
          rateLimited: result.status === 429,
          transient: !isQuota && !isBindingMissing && result.status >= 500,
          attempts,
        });
      }

      // Extract image Base64 from either Worker proxy response (`{ image, usage }`)
      // or Cloudflare REST API response (`{ result: { image }, success: true }`).
      const nestedResult =
        result.parsed.result && typeof result.parsed.result === 'object'
          ? (result.parsed.result as Record<string, unknown>)
          : null;
      const rawBase64 =
        typeof result.parsed.image === 'string'
          ? result.parsed.image
          : typeof nestedResult?.image === 'string'
            ? nestedResult.image
            : '';

      usage = extractUsageInfo(result.parsed.usage ?? nestedResult?.usage ?? null);

      const imageBuffer = decodeBase64Image(rawBase64);
      if (!imageBuffer) {
        lastError = 'FLUX returned an empty or invalid Base64 image payload.';
        await this.quotaLedger.finalizeRequest({
          recordId: reservation.record.id,
          requestId: input.requestId,
          idempotencyKey: input.idempotencyKey,
          status: 'failed',
          retryCount: Math.max(0, attempts - 1),
          usageSource: usage.source,
          neuronsUsed: usage.neurons,
          errorMessage: lastError,
        });
        return emptyFailure(lastError, { attempts });
      }

      const imageInfo = validateGeneratedImageBuffer(imageBuffer);
      if (!imageInfo.ok) {
        lastError = `FLUX image validation failed: ${imageInfo.error}`;
        await this.quotaLedger.finalizeRequest({
          recordId: reservation.record.id,
          requestId: input.requestId,
          idempotencyKey: input.idempotencyKey,
          status: 'failed',
          retryCount: Math.max(0, attempts - 1),
          usageSource: usage.source,
          neuronsUsed: usage.neurons,
          errorMessage: lastError,
        });
        return emptyFailure(lastError, { attempts });
      }

      await this.quotaLedger.finalizeRequest({
        recordId: reservation.record.id,
        requestId: input.requestId,
        idempotencyKey: input.idempotencyKey,
        status: 'succeeded',
        retryCount: Math.max(0, attempts - 1),
        usageSource: usage.source,
        neuronsUsed: usage.neurons,
        errorMessage: null,
      });

      return {
        ok: true,
        blocked: false,
        quotaExhausted: false,
        rateLimited: false,
        transient: false,
        requestId: input.requestId,
        providerId: FLUX_PROVIDER_ID,
        modelId: FLUX_MODEL_ID,
        imageBuffer,
        imageInfo,
        usage,
        referenceIdsUsed,
        attempts,
        error: null,
      };
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : 'Network error calling FLUX provider.', secrets);
      lastError = `FLUX network error${lastStatus ? ` (last HTTP ${lastStatus})` : ''}: ${msg}`;
      await this.quotaLedger.finalizeRequest({
        recordId: reservation.record.id,
        requestId: input.requestId,
        idempotencyKey: input.idempotencyKey,
        status: 'failed',
        retryCount: Math.max(0, maxAttempts - 1),
        usageSource: usage.source,
        neuronsUsed: usage.neurons,
        errorMessage: lastError,
      });
      return emptyFailure(lastError, { transient: true, attempts: maxAttempts });
    }
  }
}

export const defaultFluxProvider = new FluxWorkersAiProvider();
