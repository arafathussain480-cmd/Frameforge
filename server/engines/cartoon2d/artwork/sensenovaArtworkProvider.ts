import crypto from 'node:crypto';
import { decodeBase64Image, validateGeneratedImageBuffer } from '../../images/validation.ts';
import type { ValidatedImageInfo } from '../../images/types.ts';
import { hasTransparentPngPixels } from './pngTransparency.ts';

export type SenseNovaRegion = 'international' | 'mainland_china' | 'custom';

export const SENSENOVA_REGIONAL_BASE_URLS: Record<'international' | 'mainland_china', string> = {
  international: 'https://token.sensenova.ai/v1',
  mainland_china: 'https://token.sensenova.cn/v1',
};

export const SENSENOVA_DEFAULT_IMAGE_MODEL = 'sensenova-u1.6-lite';

const SENSENOVA_ALLOWED_HOST_SUFFIXES = ['.sensenova.ai', '.sensenova.cn', '.sensecore.cn'];

const SENSENOVA_CHAT_MODEL_PATTERN = /(?:^|[-_/])(flash|chat|deepseek|qwen|sensechat|llm)(?:$|[-_./])/i;

const MAX_IMAGE_DOWNLOAD_BYTES = 15 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const MODEL_LIST_TIMEOUT_MS = 20_000;

export type SenseNovaErrorCode =
  | 'disabled_by_policy'
  | 'zero_cost_unconfirmed'
  | 'not_configured'
  | 'invalid_request'
  | 'auth_failed'
  | 'permission_denied'
  | 'endpoint_or_model_not_found'
  | 'quota_exhausted'
  | 'provider_failed'
  | 'timeout'
  | 'network_error'
  | 'invalid_response'
  | 'invalid_image';

export class SenseNovaArtworkError extends Error {
  constructor(
    public readonly code: SenseNovaErrorCode,
    message: string,
    public readonly options: {
      httpStatus?: number | null;
      region?: SenseNovaRegion;
      endpointPath?: string;
      modelId?: string;
      retryable?: boolean;
    } = {},
  ) {
    super(message);
    this.name = 'SenseNovaArtworkError';
  }
}

export interface SenseNovaConfiguration {
  provider: 'sensenova';
  enabled: boolean;
  configured: boolean;
  zeroCostConfirmed: boolean;
  eligibleForLiveGeneration: boolean;
  paidFallbackEnabled: false;
  region: SenseNovaRegion;
  baseUrl: string;
  imagesEndpoint: string;
  modelsEndpoint: string;
  modelId: string;
  missingEnvVars: string[];
  configError: string | null;
}

export interface SenseNovaGenerateRequest {
  requestId: string;
  prompt: string;
  model?: string;
  size?: string;
  responseFormat?: 'b64_json' | 'url';
  outputFormat?: 'png' | 'jpeg' | 'webp';
}

export interface SenseNovaGenerateResult {
  status: 'completed';
  provider: 'sensenova';
  region: SenseNovaRegion;
  endpointPath: '/images/generations';
  model: string;
  requestId: string;
  httpStatus: number;
  responseSource: 'b64_json' | 'url';
  imageBuffer: Buffer;
  validated: ValidatedImageInfo;
  hasTransparentPixels: boolean;
  sha256: string;
  /** Always null until billing/quota is explicitly confirmed per response; never fake $0 without account evidence. */
  costUsd: null;
  costStatus: 'zero_cost_confirmed_by_operator';
}

export interface SenseNovaModelListResult {
  httpStatus: number;
  region: SenseNovaRegion;
  endpointPath: '/models';
  modelIds: string[];
  targetModelId: string;
  targetModelListed: boolean;
}

export interface SenseNovaProviderOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  apiKey?: string;
  baseUrl?: string;
  region?: 'international' | 'mainland_china';
  modelId?: string;
  allowUnsafeBaseUrlForTest?: boolean;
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

function parseBoolEnv(raw?: string): boolean {
  return /^(1|true|yes)$/i.test((raw ?? '').trim());
}

/** Strips API keys, Bearer headers, and signed query strings from logs and errors. */
export function redactSenseNovaSecrets(message: string, secrets: string[] = []): string {
  let out = String(message ?? '');
  for (const s of secrets) {
    if (s && s.length >= 6) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|access_token|api_key|key|sig|signature|X-Amz-Signature|X-Amz-Credential|X-Tos-Signature)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_KEY]');
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return true;
  if (host === '[::1]' || host.startsWith('[fc') || host.startsWith('[fd') || host.startsWith('[fe80:')) return true;
  return false;
}

export function normalizeSenseNovaBaseUrl(
  rawUrl: string,
  options: { allowUnsafeBaseUrlForTest?: boolean } = {},
): { baseUrl: string; region: SenseNovaRegion } {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SenseNovaArtworkError('not_configured', 'Invalid SenseNova base URL format.');
  }

  if (parsed.username || parsed.password) {
    throw new SenseNovaArtworkError('not_configured', 'SenseNova base URL must not embed credentials.');
  }
  if (parsed.search || parsed.hash) {
    throw new SenseNovaArtworkError('not_configured', 'SenseNova base URL must not contain query parameters or fragments.');
  }

  const host = parsed.hostname.toLowerCase();
  if (!options.allowUnsafeBaseUrlForTest) {
    if (parsed.protocol !== 'https:') {
      throw new SenseNovaArtworkError('not_configured', 'SenseNova base URL must use https://.');
    }
    if (isPrivateOrLocalHost(host)) {
      throw new SenseNovaArtworkError('not_configured', 'SenseNova base URL must not target a local or private host.');
    }
    const allowedHost = SENSENOVA_ALLOWED_HOST_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix));
    if (!allowedHost) {
      throw new SenseNovaArtworkError(
        'not_configured',
        'SenseNova base URL host must belong to sensenova.ai, sensenova.cn, or sensecore.cn.',
      );
    }
  } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SenseNovaArtworkError('not_configured', 'SenseNova base URL must use http:// or https://.');
  }

  let pathname = parsed.pathname.replace(/\/+$/, '');
  // Normalize full endpoint paths accidentally pasted as base URLs.
  pathname = pathname.replace(/\/(images\/generations|images\/edits|chat\/completions|models)$/i, '');
  if (!pathname || pathname === '/') {
    pathname = '/v1';
  } else if (!/\/v\d+$/i.test(pathname)) {
    pathname = `${pathname}/v1`;
  }

  const baseUrl = `${parsed.origin}${pathname}`;
  let region: SenseNovaRegion = 'custom';
  if (host === 'token.sensenova.ai' || host.endsWith('.sensenova.ai')) {
    region = 'international';
  } else if (host === 'token.sensenova.cn' || host.endsWith('.sensenova.cn') || host.endsWith('.sensecore.cn')) {
    region = 'mainland_china';
  }
  return { baseUrl, region };
}

function validateSafeImageModelId(modelId: string): string {
  const cleaned = modelId.trim();
  if (!cleaned || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,95}$/.test(cleaned)) {
    throw new SenseNovaArtworkError('invalid_request', 'Invalid SenseNova image model ID format.');
  }
  if (SENSENOVA_CHAT_MODEL_PATTERN.test(cleaned)) {
    throw new SenseNovaArtworkError(
      'invalid_request',
      `Model "${cleaned}" appears to be a chat/text model, not an image-generation model. Keep image-generation and chat-completion APIs separate.`,
      { modelId: cleaned },
    );
  }
  return cleaned;
}

function sanitizeUpstreamMessage(rawBody: string, secrets: string[]): string {
  if (!rawBody) return '';
  let candidate = '';
  try {
    const parsed = JSON.parse(rawBody) as { error?: { message?: unknown; code?: unknown }; message?: unknown };
    if (typeof parsed?.error?.message === 'string') candidate = parsed.error.message;
    else if (typeof parsed?.message === 'string') candidate = parsed.message;
    else if (typeof parsed?.error?.code === 'string') candidate = parsed.error.code;
  } catch {
    // Do not echo arbitrary raw HTML/text bodies; only take short single-line diagnostics after redaction.
    candidate = rawBody.replace(/\s+/g, ' ').trim().slice(0, 120);
  }
  return redactSenseNovaSecrets(candidate, secrets).slice(0, 220);
}

function classifyHttpError(params: {
  status: number;
  bodyText: string;
  region: SenseNovaRegion;
  endpointPath: string;
  modelId: string;
  secrets: string[];
}): SenseNovaArtworkError {
  const { status, bodyText, region, endpointPath, modelId, secrets } = params;
  const detail = sanitizeUpstreamMessage(bodyText, secrets);
  const suffix = detail ? ` Details: ${detail}` : '';
  const meta = { httpStatus: status, region, endpointPath, modelId, retryable: false };

  if (status === 401) {
    return new SenseNovaArtworkError(
      'auth_failed',
      `SenseNova HTTP 401 Unauthorized on ${region} ${endpointPath}: API key is invalid, expired, or does not belong to this region.${suffix}`,
      meta,
    );
  }
  if (status === 403) {
    return new SenseNovaArtworkError(
      'permission_denied',
      `SenseNova HTTP 403 Forbidden on ${region} ${endpointPath}: account lacks permission or plan access for model "${modelId}".${suffix}`,
      meta,
    );
  }
  if (status === 404) {
    const looksLikeModelMissing = /model/i.test(detail);
    const reason = looksLikeModelMissing
      ? `model "${modelId}" is not available on this ${region} account/region`
      : `endpoint ${endpointPath} or model "${modelId}" was not found on ${region}`;
    return new SenseNovaArtworkError(
      'endpoint_or_model_not_found',
      `SenseNova HTTP 404 Not Found: ${reason}. Run GET /models to verify account-listed model IDs and confirm SENSENOVA_REGION matches your API key.${suffix}`,
      meta,
    );
  }
  if (status === 429) {
    return new SenseNovaArtworkError(
      'quota_exhausted',
      `SenseNova HTTP 429 Rate Limit / Quota Exhausted on ${region} ${endpointPath}. Stopping without paid fallback.${suffix}`,
      meta,
    );
  }
  if (status >= 500 && status <= 599) {
    return new SenseNovaArtworkError(
      'provider_failed',
      `SenseNova HTTP ${status} server error on ${region} ${endpointPath}. Request was not retried automatically to prevent duplicate quota usage.${suffix}`,
      meta,
    );
  }
  return new SenseNovaArtworkError(
    'provider_failed',
    `SenseNova HTTP ${status} request failed on ${region} ${endpointPath}.${suffix}`,
    meta,
  );
}

function isSafeImageDownloadUrl(rawUrl: string, allowUnsafeForTest: boolean): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return null;
    if (!allowUnsafeForTest) {
      if (parsed.protocol !== 'https:') return null;
      if (isPrivateOrLocalHost(parsed.hostname)) return null;
    } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export class SenseNovaArtworkProvider {
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly apiKeyOverride?: string;
  private readonly baseUrlOverride?: string;
  private readonly regionOverride?: 'international' | 'mainland_china';
  private readonly modelIdOverride?: string;
  private readonly allowUnsafeBaseUrlForTest: boolean;

  constructor(options: SenseNovaProviderOptions = {}) {
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.apiKeyOverride = options.apiKey;
    this.baseUrlOverride = options.baseUrl;
    this.regionOverride = options.region;
    this.modelIdOverride = options.modelId;
    this.allowUnsafeBaseUrlForTest = Boolean(options.allowUnsafeBaseUrlForTest);
  }

  private resolveApiKey(): string {
    return normalizeEnvSecret(
      this.apiKeyOverride ?? this.env.SENSENOVA_API_KEY ?? this.env.SENSENOVA_U1_FAST_API_KEY,
    );
  }

  private resolveBaseUrlAndRegion(): { baseUrl: string; region: SenseNovaRegion; error: string | null } {
    const rawOverride = (
      this.baseUrlOverride ??
      this.env.SENSENOVA_BASE_URL ??
      this.env.SENSENOVA_U16_LITE_BASE_URL ??
      this.env.SENSENOVA_U1_FAST_BASE_URL ??
      ''
    ).trim();

    if (rawOverride) {
      try {
        const normalized = normalizeSenseNovaBaseUrl(rawOverride, {
          allowUnsafeBaseUrlForTest: this.allowUnsafeBaseUrlForTest,
        });
        return { baseUrl: normalized.baseUrl, region: normalized.region, error: null };
      } catch (err) {
        return {
          baseUrl: '',
          region: 'custom',
          error: err instanceof Error ? err.message : 'Invalid SenseNova base URL.',
        };
      }
    }

    const regionRaw = (this.regionOverride ?? this.env.SENSENOVA_REGION ?? 'international').trim().toLowerCase();
    const region: 'international' | 'mainland_china' =
      regionRaw === 'mainland_china' || regionRaw === 'cn' || regionRaw === 'china'
        ? 'mainland_china'
        : 'international';
    return {
      baseUrl: SENSENOVA_REGIONAL_BASE_URLS[region],
      region,
      error: null,
    };
  }

  public getConfiguration(): SenseNovaConfiguration {
    const enabled = parseBoolEnv(this.env.SENSENOVA_ENABLE ?? this.env.SENSENOVA_U1_FAST_ENABLE);
    const zeroCostConfirmed = parseBoolEnv(
      this.env.SENSENOVA_ZERO_COST_CONFIRMED ?? this.env.SENSENOVA_U1_FAST_ZERO_COST_CONFIRMED,
    );
    const apiKey = this.resolveApiKey();
    const { baseUrl, region, error: urlError } = this.resolveBaseUrlAndRegion();
    const modelId = (this.modelIdOverride ?? this.env.SENSENOVA_IMAGE_MODEL ?? SENSENOVA_DEFAULT_IMAGE_MODEL).trim();

    const missingEnvVars: string[] = [];
    if (!apiKey) missingEnvVars.push('SENSENOVA_API_KEY');
    if (!enabled) missingEnvVars.push('SENSENOVA_ENABLE=true');
    if (!zeroCostConfirmed) missingEnvVars.push('SENSENOVA_ZERO_COST_CONFIRMED=true');

    let modelError: string | null = null;
    try {
      validateSafeImageModelId(modelId);
    } catch (err) {
      modelError = err instanceof Error ? err.message : 'Invalid model ID.';
    }

    const configError = urlError ?? modelError;
    const configured = Boolean(apiKey && baseUrl && !configError);
    const eligibleForLiveGeneration = Boolean(enabled && zeroCostConfirmed && configured);

    return {
      provider: 'sensenova',
      enabled,
      configured,
      zeroCostConfirmed,
      eligibleForLiveGeneration,
      paidFallbackEnabled: false,
      region,
      baseUrl,
      imagesEndpoint: baseUrl ? `${baseUrl}/images/generations` : '',
      modelsEndpoint: baseUrl ? `${baseUrl}/models` : '',
      modelId,
      missingEnvVars,
      configError,
    };
  }

  /**
   * Non-billing model discovery probe (`GET /models`).
   * Does not require SENSENOVA_ENABLE or SENSENOVA_ZERO_COST_CONFIRMED because no image is generated.
   */
  public async listModels(targetModelId?: string): Promise<SenseNovaModelListResult> {
    const apiKey = this.resolveApiKey();
    const { baseUrl, region, error: urlError } = this.resolveBaseUrlAndRegion();
    if (urlError) {
      throw new SenseNovaArtworkError('not_configured', urlError, { region, endpointPath: '/models' });
    }
    if (!apiKey) {
      throw new SenseNovaArtworkError(
        'not_configured',
        'Missing SENSENOVA_API_KEY; no model-list request was sent.',
        { region, endpointPath: '/models' },
      );
    }

    const modelToCheck = (
      targetModelId ??
      this.modelIdOverride ??
      this.env.SENSENOVA_IMAGE_MODEL ??
      SENSENOVA_DEFAULT_IMAGE_MODEL
    ).trim();

    let response: Response;
    try {
      response = await this.fetchImpl(`${baseUrl}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(Math.min(this.timeoutMs, MODEL_LIST_TIMEOUT_MS)),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new SenseNovaArtworkError(
          'timeout',
          `SenseNova GET /models timed out on ${region}.`,
          { region, endpointPath: '/models', modelId: modelToCheck },
        );
      }
      throw new SenseNovaArtworkError(
        'network_error',
        `SenseNova GET /models network failure on ${region}: ${redactSenseNovaSecrets(msg, [apiKey])}`,
        { region, endpointPath: '/models', modelId: modelToCheck },
      );
    }

    const rawText = await response.text();
    if (!response.ok) {
      throw classifyHttpError({
        status: response.status,
        bodyText: rawText,
        region,
        endpointPath: '/models',
        modelId: modelToCheck,
        secrets: [apiKey],
      });
    }

    let parsed: { data?: Array<{ id?: unknown }> } | null = null;
    try {
      parsed = JSON.parse(rawText) as { data?: Array<{ id?: unknown }> };
    } catch {
      throw new SenseNovaArtworkError(
        'invalid_response',
        `SenseNova GET /models returned invalid JSON on ${region}.`,
        { httpStatus: response.status, region, endpointPath: '/models', modelId: modelToCheck },
      );
    }

    const modelIds = Array.isArray(parsed?.data)
      ? parsed.data
          .map((item) => (typeof item?.id === 'string' ? item.id.trim() : ''))
          .filter(Boolean)
      : [];

    return {
      httpStatus: response.status,
      region,
      endpointPath: '/models',
      modelIds,
      targetModelId: modelToCheck,
      targetModelListed: modelIds.includes(modelToCheck),
    };
  }

  /**
   * Generates a single image via SenseNova's OpenAI-compatible `POST /images/generations` endpoint.
   * Never retries POST automatically to avoid duplicate billable or quota-consuming calls.
   * Fails closed under FrameForge's $0 policy when disabled or zero-cost access is unconfirmed.
   */
  public async generate(input: SenseNovaGenerateRequest): Promise<SenseNovaGenerateResult> {
    const cfg = this.getConfiguration();
    if (!cfg.enabled) {
      throw new SenseNovaArtworkError(
        'disabled_by_policy',
        'SenseNova image generation is disabled. Set SENSENOVA_ENABLE=true only after verifying free quota in your SenseNova console.',
        { region: cfg.region, endpointPath: '/images/generations', modelId: cfg.modelId },
      );
    }
    if (!cfg.zeroCostConfirmed) {
      throw new SenseNovaArtworkError(
        'zero_cost_unconfirmed',
        'SenseNova zero-cost access is unconfirmed. Set SENSENOVA_ZERO_COST_CONFIRMED=true only after verifying $0 quota for this account.',
        { region: cfg.region, endpointPath: '/images/generations', modelId: cfg.modelId },
      );
    }
    if (cfg.configError) {
      throw new SenseNovaArtworkError('not_configured', cfg.configError, {
        region: cfg.region,
        endpointPath: '/images/generations',
        modelId: cfg.modelId,
      });
    }
    const apiKey = this.resolveApiKey();
    if (!apiKey) {
      throw new SenseNovaArtworkError(
        'not_configured',
        'Missing SENSENOVA_API_KEY; no image-generation request was sent.',
        { region: cfg.region, endpointPath: '/images/generations', modelId: cfg.modelId },
      );
    }

    const prompt = String(input.prompt ?? '').trim();
    if (!prompt) {
      throw new SenseNovaArtworkError('invalid_request', 'Image prompt must not be empty.', {
        region: cfg.region,
        endpointPath: '/images/generations',
      });
    }

    const modelId = validateSafeImageModelId(input.model ?? cfg.modelId);
    const size = String(input.size ?? '1024x1024').trim();
    if (!/^\d{3,4}x\d{3,4}$/.test(size)) {
      throw new SenseNovaArtworkError('invalid_request', 'Image size must be formatted as WIDTHxHEIGHT (e.g. 1024x1024).', {
        region: cfg.region,
        endpointPath: '/images/generations',
        modelId,
      });
    }
    const responseFormat = input.responseFormat ?? 'b64_json';
    const payload: Record<string, unknown> = {
      model: modelId,
      prompt,
      n: 1,
      size,
      response_format: responseFormat,
    };
    if (input.outputFormat) {
      payload.output_format = input.outputFormat;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${cfg.baseUrl}/images/generations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new SenseNovaArtworkError(
          'timeout',
          `SenseNova POST /images/generations timed out on ${cfg.region} after ${this.timeoutMs}ms. Request was not retried automatically.`,
          { region: cfg.region, endpointPath: '/images/generations', modelId },
        );
      }
      throw new SenseNovaArtworkError(
        'network_error',
        `SenseNova POST /images/generations network failure on ${cfg.region}: ${redactSenseNovaSecrets(msg, [apiKey])}`,
        { region: cfg.region, endpointPath: '/images/generations', modelId },
      );
    }

    const rawText = await response.text();
    if (!response.ok) {
      throw classifyHttpError({
        status: response.status,
        bodyText: rawText,
        region: cfg.region,
        endpointPath: '/images/generations',
        modelId,
        secrets: [apiKey],
      });
    }

    let parsed: { data?: Array<{ b64_json?: unknown; url?: unknown }> } | null = null;
    try {
      parsed = JSON.parse(rawText) as { data?: Array<{ b64_json?: unknown; url?: unknown }> };
    } catch {
      throw new SenseNovaArtworkError(
        'invalid_response',
        `SenseNova returned malformed JSON from ${cfg.region} /images/generations.`,
        { httpStatus: response.status, region: cfg.region, endpointPath: '/images/generations', modelId },
      );
    }

    const first = Array.isArray(parsed?.data) ? parsed.data[0] : undefined;
    if (!first || typeof first !== 'object') {
      throw new SenseNovaArtworkError(
        'invalid_response',
        'SenseNova returned an empty image list (missing data[0]).',
        { httpStatus: response.status, region: cfg.region, endpointPath: '/images/generations', modelId },
      );
    }

    let imageBuffer: Buffer;
    let responseSource: 'b64_json' | 'url';

    if (typeof first.b64_json === 'string' && first.b64_json.trim()) {
      const decoded = decodeBase64Image(first.b64_json.trim());
      if (!decoded || decoded.length === 0) {
        throw new SenseNovaArtworkError('invalid_image', 'SenseNova returned invalid base64 image data.', {
          httpStatus: response.status,
          region: cfg.region,
          endpointPath: '/images/generations',
          modelId,
        });
      }
      imageBuffer = decoded;
      responseSource = 'b64_json';
    } else if (typeof first.url === 'string' && first.url.trim()) {
      const safeUrl = isSafeImageDownloadUrl(first.url.trim(), this.allowUnsafeBaseUrlForTest);
      if (!safeUrl) {
        throw new SenseNovaArtworkError(
          'invalid_image',
          'SenseNova returned an unsafe or invalid image URL (must be public HTTPS).',
          { httpStatus: response.status, region: cfg.region, endpointPath: '/images/generations', modelId },
        );
      }
      let imgRes: Response;
      try {
        imgRes = await this.fetchImpl(safeUrl.toString(), {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(Math.min(this.timeoutMs, 30_000)),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
          throw new SenseNovaArtworkError('timeout', 'Timed out downloading image returned by SenseNova.', {
            httpStatus: response.status,
            region: cfg.region,
            endpointPath: '/images/generations',
            modelId,
          });
        }
        throw new SenseNovaArtworkError(
          'network_error',
          `Failed to download image returned by SenseNova: ${redactSenseNovaSecrets(msg, [apiKey, safeUrl.toString()])}`,
          { httpStatus: response.status, region: cfg.region, endpointPath: '/images/generations', modelId },
        );
      }
      if (!imgRes.ok) {
        throw new SenseNovaArtworkError(
          'invalid_image',
          `Failed to download image returned by SenseNova (HTTP ${imgRes.status}).`,
          { httpStatus: imgRes.status, region: cfg.region, endpointPath: '/images/generations', modelId },
        );
      }
      const contentLen = Number(imgRes.headers.get('content-length') || '0');
      if (Number.isFinite(contentLen) && contentLen > MAX_IMAGE_DOWNLOAD_BYTES) {
        throw new SenseNovaArtworkError('invalid_image', 'SenseNova image exceeded maximum allowed file size.', {
          httpStatus: response.status,
          region: cfg.region,
          endpointPath: '/images/generations',
          modelId,
        });
      }
      imageBuffer = Buffer.from(await imgRes.arrayBuffer());
      responseSource = 'url';
    } else {
      throw new SenseNovaArtworkError(
        'invalid_response',
        'SenseNova response data[0] contained neither b64_json nor url.',
        { httpStatus: response.status, region: cfg.region, endpointPath: '/images/generations', modelId },
      );
    }

    const validated = validateGeneratedImageBuffer(imageBuffer);
    if (!validated.ok || validated.width < 16 || validated.height < 16) {
      throw new SenseNovaArtworkError(
        'invalid_image',
        `SenseNova returned invalid image bytes: ${validated.error ?? 'dimensions too small'}`,
        { httpStatus: response.status, region: cfg.region, endpointPath: '/images/generations', modelId },
      );
    }

    const sha256 = crypto.createHash('sha256').update(imageBuffer).digest('hex');
    return {
      status: 'completed',
      provider: 'sensenova',
      region: cfg.region,
      endpointPath: '/images/generations',
      model: modelId,
      requestId: input.requestId,
      httpStatus: response.status,
      responseSource,
      imageBuffer,
      validated,
      hasTransparentPixels: hasTransparentPngPixels(imageBuffer),
      sha256,
      costUsd: null,
      costStatus: 'zero_cost_confirmed_by_operator',
    };
  }
}

export const defaultSenseNovaArtworkProvider = new SenseNovaArtworkProvider();
