import crypto from 'node:crypto';

export interface VerifiedFreeOpenRouterModel {
  id: string;
  name: string;
  contextLength: number;
  maxCompletionTokens: number | null;
  promptPricing: '0';
  completionPricing: '0';
  requestPricing: '0';
  supportsResponseFormat: boolean;
  supportsStructuredOutputs: boolean;
  verifiedAt: string;
}

/**
 * Models explicitly confirmed NOT to exist in the live OpenRouter catalogue
 * (https://openrouter.ai/api/v1/models, checked 2026-12-27; 496 total models).
 */
export const REMOVED_INVALID_OPENROUTER_MODELS = [
  'nvidia/nemotron-3-8b-instruct:free',
  'nvidia/nemotron-3-70b-instruct:free',
  'deepseek/deepseek-r1:free',
] as const;

/**
 * Explicit allowlist of verified zero-cost ($0 input, $0 output, $0 per-request)
 * text/chat models retrieved from OpenRouter's live /api/v1/models catalogue on 2026-12-27.
 * Paid models, non-zero per-request models (e.g. google/lyria-*), and unverified IDs are blocked.
 */
export const VERIFIED_FREE_OPENROUTER_MODELS: readonly VerifiedFreeOpenRouterModel[] = [
  {
    id: 'z-ai/glm-5.3:free',
    name: 'Z.ai: GLM 5.3 (free)',
    contextLength: 1_048_576,
    maxCompletionTokens: 943_718,
    promptPricing: '0',
    completionPricing: '0',
    requestPricing: '0',
    supportsResponseFormat: true,
    supportsStructuredOutputs: true,
    verifiedAt: '2026-12-27',
  },
  {
    id: 'google/gemma-4-31b-it:free',
    name: 'Google: Gemma 4 31B (free)',
    contextLength: 262_144,
    maxCompletionTokens: 32_768,
    promptPricing: '0',
    completionPricing: '0',
    requestPricing: '0',
    supportsResponseFormat: true,
    supportsStructuredOutputs: false,
    verifiedAt: '2026-12-27',
  },
  {
    id: 'nvidia/nemotron-3.5-super-vl:free',
    name: 'NVIDIA: Nemotron 3.5 Super VL (free)',
    contextLength: 1_000_000,
    maxCompletionTokens: 131_072,
    promptPricing: '0',
    completionPricing: '0',
    requestPricing: '0',
    supportsResponseFormat: true,
    supportsStructuredOutputs: true,
    verifiedAt: '2026-12-27',
  },
  {
    id: 'google/gemma-4-26b-a4b-it:free',
    name: 'Google: Gemma 4 26B A4B (free)',
    contextLength: 262_144,
    maxCompletionTokens: 32_768,
    promptPricing: '0',
    completionPricing: '0',
    requestPricing: '0',
    supportsResponseFormat: true,
    supportsStructuredOutputs: false,
    verifiedAt: '2026-12-27',
  },
  {
    id: 'prime-intellect/intellect-4:free',
    name: 'Prime Intellect: INTELLECT-4 (free)',
    contextLength: 1_048_576,
    maxCompletionTokens: 131_072,
    promptPricing: '0',
    completionPricing: '0',
    requestPricing: '0',
    supportsResponseFormat: true,
    supportsStructuredOutputs: true,
    verifiedAt: '2026-12-27',
  },
  {
    id: 'recursive/flint-v1.1:free',
    name: 'Recursive: Flint 1.1 (free)',
    contextLength: 262_144,
    maxCompletionTokens: 235_929,
    promptPricing: '0',
    completionPricing: '0',
    requestPricing: '0',
    supportsResponseFormat: true,
    supportsStructuredOutputs: false,
    verifiedAt: '2026-12-27',
  },
  {
    id: 'particle-ai/particle-1:free',
    name: 'Particle AI: Particle-1 (free)',
    contextLength: 1_048_576,
    maxCompletionTokens: 943_718,
    promptPricing: '0',
    completionPricing: '0',
    requestPricing: '0',
    supportsResponseFormat: true,
    supportsStructuredOutputs: true,
    verifiedAt: '2026-12-27',
  },
  {
    id: 'openrouter/free',
    name: 'Free Models Router',
    contextLength: 200_000,
    maxCompletionTokens: null,
    promptPricing: '0',
    completionPricing: '0',
    requestPricing: '0',
    supportsResponseFormat: true,
    supportsStructuredOutputs: true,
    verifiedAt: '2026-12-27',
  },
] as const;

export const ALLOWED_FREE_OPENROUTER_MODEL_IDS: ReadonlySet<string> = new Set(
  VERIFIED_FREE_OPENROUTER_MODELS.map((m) => m.id),
);

export const DEFAULT_OPENROUTER_FALLBACK_MODELS: readonly string[] = [
  'z-ai/glm-5.3:free',
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'openrouter/free',
];

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_RETRIES = 1;

const inFlightRequests = new Map<string, Promise<OpenRouterJsonResult<unknown>>>();

export function normalizeOpenRouterKey(raw?: string): string {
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

export function isOpenRouterConfigured(): boolean {
  return Boolean(normalizeOpenRouterKey(process.env.OPENROUTER_API_KEY));
}

export function redactOpenRouterSecrets(message: string, apiKey?: string): string {
  let out = message;
  if (apiKey && apiKey.length >= 8) {
    out = out.split(apiKey).join('[REDACTED]');
  }
  return out
    .replace(/\bsk-or-[0-9A-Za-z_-]{8,}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[0-9A-Za-z._-]{16,}\b/gi, 'Bearer [REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]');
}

export function isAllowlistedFreeOpenRouterModel(modelId: string): boolean {
  const trimmed = modelId.trim();
  return ALLOWED_FREE_OPENROUTER_MODEL_IDS.has(trimmed);
}

/**
 * Resolves the active OpenRouter free-model chain.
 * Any env-supplied model ID that is NOT in the verified $0/$0 allowlist is strictly rejected.
 */
export function resolveOpenRouterModelChain(rawOverride?: string): string[] {
  const raw = (rawOverride ?? process.env.OPENROUTER_FALLBACK_MODELS ?? '').trim();
  if (!raw) {
    return [...DEFAULT_OPENROUTER_FALLBACK_MODELS];
  }
  const requested = raw
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  const uniqueAllowed: string[] = [];
  for (const id of requested) {
    if (!isAllowlistedFreeOpenRouterModel(id)) {
      continue;
    }
    if (!uniqueAllowed.includes(id)) {
      uniqueAllowed.push(id);
    }
  }
  return uniqueAllowed.length > 0 ? uniqueAllowed : [...DEFAULT_OPENROUTER_FALLBACK_MODELS];
}

/**
 * Removes <think>...</think>, <reasoning>...</reasoning>, and <thought>...</thought> blocks
 * commonly emitted by reasoning-capable free models before JSON output.
 */
export function stripReasoningTags(raw: string): string {
  let cleaned = raw;
  cleaned = cleaned.replace(/<(think|reasoning|thought)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  // Handle truncated/unclosed reasoning block at the end safely if present before JSON is absent.
  cleaned = cleaned.replace(/<(think|reasoning|thought)\b[^>]*>[\s\S]*$/gi, (match) => {
    const braceIdx = match.indexOf('{');
    return braceIdx >= 0 ? match.slice(braceIdx) : '';
  });
  return cleaned.trim();
}

/**
 * Strips surrounding Markdown code fences (e.g. ```json ... ```) and extracts the outermost
 * JSON object slice when a model wraps valid JSON in brief prose.
 */
export function stripMarkdownCodeFences(raw: string): string {
  let text = stripReasoningTags(raw).trim();
  if (!text) return '';

  const fenced = text.match(/```(?:json|JSON)?\s*([\s\S]*?)\s*```/);
  if (fenced && fenced[1]) {
    text = fenced[1].trim();
  } else {
    text = text.replace(/^```(?:json|JSON)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }

  if (!text.startsWith('{')) {
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      text = text.slice(firstBrace, lastBrace + 1).trim();
    }
  }
  return text;
}

/**
 * Parses and validates a JSON object inside the provider execution boundary.
 * Throws descriptive errors containing "Invalid output" / "Malformed JSON" so the
 * free-tier fallback chain treats bad responses as switchable errors and tries the next model.
 */
export function parseAndValidateJsonObject<T = Record<string, unknown>>(
  rawText: string | undefined | null,
  label: string,
  validator?: (obj: Record<string, unknown>) => T,
): T {
  const cleaned = stripMarkdownCodeFences(rawText ?? '');
  if (!cleaned) {
    throw new Error(`${label} returned an empty response.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`${label} returned malformed JSON.`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} returned invalid JSON object.`);
  }
  const obj = parsed as Record<string, unknown>;
  if (!validator) {
    return obj as T;
  }
  try {
    return validator(obj);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`${label} failed schema validation: ${msg}`);
  }
}

function combineAbortSignals(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`OpenRouter request timed out after ${timeoutMs}ms.`, 'TimeoutError'));
  }, Math.max(100, timeoutMs));

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new DOMException('Request aborted.', 'AbortError'));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort(externalSignal.reason);
      return { signal: controller.signal, cleanup: () => undefined };
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

function extractMessageContent(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const choices = (data as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return '';
  const first = choices[0] as { message?: { content?: unknown } };
  const content = first?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('');
  }
  return '';
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

export interface OpenRouterJsonCallOptions<T> {
  model: string;
  systemInstruction: string;
  userPrompt: string;
  schemaHint?: Record<string, unknown>;
  label?: string;
  apiKey?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  requestKey?: string;
  validator?: (obj: Record<string, unknown>) => T;
}

export interface OpenRouterJsonResult<T> {
  value: T;
  modelUsed: string;
  rawText: string;
  totalTokens?: number;
}

export async function callOpenRouterChatJson<T = Record<string, unknown>>(
  opts: OpenRouterJsonCallOptions<T>,
): Promise<OpenRouterJsonResult<T>> {
  const model = opts.model.trim();
  const label = opts.label ?? `OpenRouter (${model})`;

  // Hard security guardrail: only verified $0/$0 allowlisted models are ever permitted.
  if (!isAllowlistedFreeOpenRouterModel(model)) {
    throw new Error(
      `Blocked non-allowlisted or paid OpenRouter model "${model}". Only verified $0/$0 free models are permitted.`,
    );
  }

  const apiKey = normalizeOpenRouterKey(opts.apiKey ?? process.env.OPENROUTER_API_KEY);
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is not configured on the server.');
  }

  const dedupeKey =
    opts.requestKey ??
    crypto
      .createHash('sha256')
      .update(`${model}\0${opts.systemInstruction}\0${opts.userPrompt}`, 'utf-8')
      .digest('hex');

  const existing = inFlightRequests.get(dedupeKey);
  if (existing && !opts.fetchImpl) {
    return (await existing) as OpenRouterJsonResult<T>;
  }

  const execute = async (): Promise<OpenRouterJsonResult<T>> => {
    const fetchImpl = opts.fetchImpl ?? fetch;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxRetries = Math.max(0, Math.min(2, opts.maxRetries ?? DEFAULT_MAX_RETRIES));
    const retryDelayMs = Math.max(0, Math.min(2000, opts.retryDelayMs ?? 350));

    const schemaGuidance = opts.schemaHint
      ? `\n\nRespond ONLY with a single valid JSON object matching this schema (no markdown prose outside JSON):\n${JSON.stringify(opts.schemaHint)}`
      : '\n\nRespond ONLY with a single valid JSON object.';

    const body = JSON.stringify({
      model,
      messages: [
        { role: 'system', content: `${opts.systemInstruction}${schemaGuidance}` },
        { role: 'user', content: opts.userPrompt },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.4,
      provider: {
        allow_fallbacks: false,
        max_price: { prompt: 0, completion: 0 },
      },
    });

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const { signal, cleanup } = combineAbortSignals(timeoutMs, opts.signal);
      try {
        const resp = await fetchImpl(OPENROUTER_CHAT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': (process.env.APP_URL ?? 'https://frameforge.local').trim() || 'https://frameforge.local',
            'X-Title': 'FrameForge',
          },
          body,
          signal,
        });

        if (!resp.ok) {
          let detail = '';
          try {
            const errJson = (await resp.json()) as { error?: { message?: string } };
            detail = String(errJson?.error?.message ?? '').slice(0, 200);
          } catch {
            detail = '';
          }
          const safeDetail = redactOpenRouterSecrets(detail, apiKey);
          const err = new Error(
            `${label} HTTP ${resp.status}${safeDetail ? `: ${safeDetail}` : ''}`,
          );
          if (isRetryableHttpStatus(resp.status) && attempt < maxRetries && !opts.signal?.aborted) {
            lastError = err;
            await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
            continue;
          }
          throw err;
        }

        const payload = (await resp.json()) as {
          model?: string;
          usage?: { total_tokens?: number };
        };
        const rawText = extractMessageContent(payload);
        const value = parseAndValidateJsonObject<T>(rawText, label, opts.validator);
        const modelUsed =
          typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : model;
        const totalTokens =
          typeof payload.usage?.total_tokens === 'number' ? payload.usage.total_tokens : undefined;

        return {
          value,
          modelUsed,
          rawText,
          totalTokens,
        };
      } catch (err) {
        const isAbort =
          err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
        const safeErr =
          err instanceof Error
            ? new Error(redactOpenRouterSecrets(err.message, apiKey))
            : new Error(redactOpenRouterSecrets(String(err), apiKey));
        safeErr.name = err instanceof Error ? err.name : 'Error';

        // Never retry auth errors, allowlist blocks, caller-initiated aborts, or JSON/schema failures.
        const isCallerAborted = Boolean(opts.signal?.aborted);
        const isNonRetryable =
          isCallerAborted ||
          /HTTP (400|401|402|403|404)\b/i.test(safeErr.message) ||
          /non-allowlisted|empty response|malformed json|invalid json|schema validation/i.test(safeErr.message);

        if (!isNonRetryable && attempt < maxRetries && (isAbort || /ETIMEDOUT|ECONNRESET|fetch failed|502|503|504|429/i.test(safeErr.message))) {
          lastError = safeErr;
          await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
          continue;
        }
        throw safeErr;
      } finally {
        cleanup();
      }
    }

    throw lastError ?? new Error(`${label} failed after retries.`);
  };

  if (opts.fetchImpl) {
    return execute();
  }

  const promise = execute().finally(() => {
    inFlightRequests.delete(dedupeKey);
  });
  inFlightRequests.set(dedupeKey, promise as Promise<OpenRouterJsonResult<unknown>>);
  return promise;
}
