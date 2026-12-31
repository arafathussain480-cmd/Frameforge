/**
 * Cloudflare Workers AI Leonardo image provider.
 *
 * Deliberately disabled unless both explicit opt-in flags are present. Workers
 * AI partner-model billing can exceed the free allocation; credentials alone
 * are never treated as permission to spend. This adapter returns validated PNG
 * bytes so callers can persist them through the existing Cloudinary library.
 */
import { createHash } from 'node:crypto';
import type { HostedRasterArtworkProvider, HostedRasterArtworkRequest, HostedRasterArtworkResult } from './hostedRasterArtworkProvider.ts';

export type LeonardoArtworkModel = '@cf/leonardo/phoenix-1.0' | '@cf/leonardo/lucid-origin';

export interface LeonardoArtworkRequest extends HostedRasterArtworkRequest {
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  guidance?: number;
  numSteps?: number;
  seed?: number;
}

export interface LeonardoArtworkResult extends HostedRasterArtworkResult {
  status: 'completed';
  providerId: 'cloudflare-workers-ai';
  modelId: LeonardoArtworkModel;
  costUsd: 0;
  provider: 'cloudflare-workers-ai';
  model: LeonardoArtworkModel;
  requestId: string;
  data: Buffer;
  contentType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
  sha256: string;
}

export class LeonardoArtworkProviderError extends Error {
  constructor(
    message: string,
    public readonly code: 'not_configured' | 'invalid_request' | 'quota_exhausted' |
      'provider_unavailable' | 'provider_rejected' | 'invalid_response',
  ) {
    super(message);
    this.name = 'LeonardoArtworkProviderError';
  }
}

export interface LeonardoArtworkProviderOptions {
  accountId?: string;
  apiToken?: string;
  enabled?: boolean;
  zeroCostConfirmed?: boolean;
  timeoutMs?: number;
  primaryModel?: LeonardoArtworkModel;
  fallbackModel?: LeonardoArtworkModel;
}

function imageBuffer(value: unknown): Buffer | null {
  if (Buffer.isBuffer(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.trim().replace(/^data:image\/(?:png|jpeg|webp);base64,/i, '');
  try {
    const decoded = Buffer.from(raw, 'base64');
    return decoded.length ? decoded : null;
  } catch {
    return null;
  }
}

function detectImage(data: Buffer): { contentType: LeonardoArtworkResult['contentType']; width: number; height: number } | null {
  // PNG
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) {
    return { contentType: 'image/png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  // JPEG: scan for a supported Start Of Frame marker.
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let i = 2;
    while (i + 9 < data.length) {
      if (data[i] !== 0xff) { i++; continue; }
      const marker = data[i + 1];
      const length = data.readUInt16BE(i + 2);
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
        return { contentType: 'image/jpeg', height: data.readUInt16BE(i + 5), width: data.readUInt16BE(i + 7) };
      }
      if (length < 2) break;
      i += 2 + length;
    }
  }
  // WebP
  if (data.length >= 30 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    const kind = data.toString('ascii', 12, 16);
    if (kind === 'VP8X') return { contentType: 'image/webp', width: 1 + data.readUIntLE(24, 3), height: 1 + data.readUIntLE(27, 3) };
    if (kind === 'VP8 ') return { contentType: 'image/webp', width: 1, height: 1 };
    if (kind === 'VP8L') return { contentType: 'image/webp', width: 1, height: 1 };
  }
  return null;
}

export class LeonardoArtworkProvider implements HostedRasterArtworkProvider<LeonardoArtworkRequest, LeonardoArtworkResult> {
  private readonly accountId?: string;
  private readonly apiToken?: string;
  private readonly enabled: boolean;
  private readonly zeroCostConfirmed: boolean;
  private readonly timeoutMs: number;
  private readonly primaryModel: LeonardoArtworkModel;
  private readonly fallbackModel: LeonardoArtworkModel;

  constructor(options: LeonardoArtworkProviderOptions = {}) {
    this.accountId = options.accountId?.trim();
    this.apiToken = options.apiToken?.trim();
    this.enabled = options.enabled ?? process.env.CLOUDFLARE_AI_ENABLE === 'true';
    this.zeroCostConfirmed = options.zeroCostConfirmed ?? process.env.CLOUDFLARE_AI_ZERO_COST_CONFIRMED === 'true';
    this.timeoutMs = Math.max(5_000, Math.min(180_000, options.timeoutMs ?? 90_000));
    this.primaryModel = options.primaryModel ?? '@cf/leonardo/phoenix-1.0';
    this.fallbackModel = options.fallbackModel ?? '@cf/leonardo/lucid-origin';
  }

  /** Current Cloudflare request adapter has no verified reference-image input support. */
  getCapabilities() {
    return { referenceImageConditioning: false as const };
  }

  getConfiguration() {
    const accountId = this.accountId ?? process.env.CLOUDFLARE_ACCOUNT_ID;
    const apiToken = this.apiToken ?? process.env.CLOUDFLARE_API_TOKEN;
    const policyEnabled = this.enabled && this.zeroCostConfirmed;
    return {
      configured: Boolean(accountId && apiToken && policyEnabled),
      credentialsPresent: Boolean(accountId && apiToken),
      enabled: this.enabled,
      zeroCostConfirmed: this.zeroCostConfirmed,
      primaryModel: this.primaryModel,
      fallbackModel: this.fallbackModel,
      paidFallbackEnabled: false as const,
      execution: 'cloudflare_workers_ai' as const,
    };
  }

  private async runModel(model: LeonardoArtworkModel, input: LeonardoArtworkRequest): Promise<LeonardoArtworkResult> {
    const accountId = this.accountId ?? process.env.CLOUDFLARE_ACCOUNT_ID;
    const apiToken = this.apiToken ?? process.env.CLOUDFLARE_API_TOKEN;
    if (!accountId || !apiToken || !this.enabled || !this.zeroCostConfirmed) {
      throw new LeonardoArtworkProviderError(
        'Cloudflare image generation is disabled. Verify account billing/free allocation before enabling both explicit policy flags.',
        'not_configured',
      );
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            prompt: input.prompt.trim(),
            ...(input.negativePrompt ? { negative_prompt: input.negativePrompt } : {}),
            width: input.width ?? 1024,
            height: input.height ?? 1024,
            guidance: input.guidance ?? 2,
            num_steps: input.numSteps ?? 25,
            ...(Number.isInteger(input.seed) ? { seed: input.seed } : {}),
          }),
        },
      );
      if (response.status === 402 || response.status === 429) {
        throw new LeonardoArtworkProviderError(`Cloudflare quota or billing limit reached (HTTP ${response.status}); stopping without trying another model.`, 'quota_exhausted');
      }
      if (!response.ok) {
        throw new LeonardoArtworkProviderError(`Cloudflare ${model} returned HTTP ${response.status}.`, response.status >= 500 ? 'provider_unavailable' : 'provider_rejected');
      }
      const contentTypeHeader = response.headers.get('content-type') ?? '';
      let bytes: Buffer | null = null;
      if (contentTypeHeader.startsWith('image/')) {
        bytes = Buffer.from(await response.arrayBuffer());
      } else {
        const payload = await response.json() as any;
        if (payload?.success === false) {
          const message = Array.isArray(payload.errors) ? payload.errors.map((e: any) => e?.message).filter(Boolean).join('; ') : 'Cloudflare rejected the request.';
          throw new LeonardoArtworkProviderError(message, 'provider_rejected');
        }
        const result = payload?.result ?? payload;
        bytes = imageBuffer(result?.image ?? result?.image_base64 ?? result?.data?.[0]?.b64_json ?? result?.output?.[0]);
      }
      if (!bytes || bytes.length === 0 || bytes.length > 10 * 1024 * 1024) {
        throw new LeonardoArtworkProviderError('Cloudflare returned no supported image bytes or the image exceeded 10 MB.', 'invalid_response');
      }
      const info = detectImage(bytes);
      if (!info || info.width < 1 || info.height < 1) {
        throw new LeonardoArtworkProviderError('Cloudflare returned an unsupported or corrupt image.', 'invalid_response');
      }
      return {
        status: 'completed',
        provider: 'cloudflare-workers-ai',
        providerId: 'cloudflare-workers-ai',
        model,
        modelId: model,
        costUsd: 0,
        requestId: input.requestId,
        data: bytes,
        contentType: info.contentType,
        width: info.width,
        height: info.height,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    } catch (error) {
      if (error instanceof LeonardoArtworkProviderError) throw error;
      throw new LeonardoArtworkProviderError(
        controller.signal.aborted ? 'Cloudflare image request timed out.' : 'Cloudflare image request failed.',
        'provider_unavailable',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async generate(input: LeonardoArtworkRequest): Promise<LeonardoArtworkResult> {
    if (input.referenceImageUrl) {
      throw new LeonardoArtworkProviderError(
        'Reference-image conditioning is not supported by this adapter; refusing a text-only identity substitute.',
        'invalid_request',
      );
    }
    if (!input.requestId?.trim() || !input.prompt?.trim() || input.prompt.length > 12_000) {
      throw new LeonardoArtworkProviderError('A requestId and prompt of 1–12000 characters are required.', 'invalid_request');
    }
    const width = input.width ?? 1024;
    const height = input.height ?? 1024;
    if (![512, 768, 1024, 1536, 2048].includes(width) || ![512, 768, 1024, 1536, 2048].includes(height)) {
      throw new LeonardoArtworkProviderError('Image width and height must be supported dimensions from 512 to 2048.', 'invalid_request');
    }
    try {
      return await this.runModel(this.primaryModel, input);
    } catch (error) {
      // Quota/billing failures must stop immediately: the fallback shares the
      // same Cloudflare account and cannot legitimately bypass exhausted quota.
      if (error instanceof LeonardoArtworkProviderError &&
          ['quota_exhausted', 'not_configured', 'invalid_request'].includes(error.code)) throw error;
      return this.runModel(this.fallbackModel, input);
    }
  }
}
