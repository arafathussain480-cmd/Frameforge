/**
 * SenseNova U1 Fast hosted raster artwork adapter.
 *
 * Separate credentials and explicit opt-in are required. This adapter is
 * text-to-image only: it deliberately rejects reference-image requests because
 * U1 Fast reference conditioning has not been verified.
 *
 * It is not wired into production routing until a real account test confirms
 * endpoint access, zero-cost quota, commercial terms, and output quality.
 */
import { createHash } from 'node:crypto';
import type {
  HostedRasterArtworkProvider,
  HostedRasterArtworkRequest,
  HostedRasterArtworkResult,
} from './hostedRasterArtworkProvider.ts';

const DEFAULT_BASE_URL = 'https://token.sensenova.cn/v1';
const MODEL_ID = 'sensenova-u1-fast';

export class SenseNovaU1FastArtworkProviderError extends Error {
  constructor(
    message: string,
    public readonly code: 'not_configured' | 'invalid_request' | 'quota_exhausted' |
      'billing_blocked' | 'provider_unavailable' | 'provider_rejected' | 'invalid_response',
  ) {
    super(message);
    this.name = 'SenseNovaU1FastArtworkProviderError';
  }
}

export interface SenseNovaU1FastArtworkProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  enabled?: boolean;
  zeroCostConfirmed?: boolean;
  timeoutMs?: number;
}

function readImage(data: Buffer): {
  contentType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
} | null {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (data.length >= 24 && data.subarray(0, 8).equals(png) &&
      data.toString('ascii', 12, 16) === 'IHDR') {
    return { contentType: 'image/png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) { offset++; continue; }
      const marker = data[offset + 1];
      const length = data.readUInt16BE(offset + 2);
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return { contentType: 'image/jpeg', height: data.readUInt16BE(offset + 5), width: data.readUInt16BE(offset + 7) };
      }
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  if (data.length >= 30 && data.toString('ascii', 0, 4) === 'RIFF' &&
      data.toString('ascii', 8, 12) === 'WEBP' &&
      data.toString('ascii', 12, 16) === 'VP8X') {
    return {
      contentType: 'image/webp',
      width: 1 + data.readUIntLE(24, 3),
      height: 1 + data.readUIntLE(27, 3),
    };
  }
  return null;
}

export class SenseNovaU1FastArtworkProvider implements HostedRasterArtworkProvider<
  HostedRasterArtworkRequest,
  HostedRasterArtworkResult
> {
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly enabled: boolean;
  private readonly zeroCostConfirmed: boolean;
  private readonly timeoutMs: number;

  constructor(options: SenseNovaU1FastArtworkProviderOptions = {}) {
    this.apiKey = options.apiKey?.trim() || process.env.SENSENOVA_U1_FAST_API_KEY?.trim();
    this.baseUrl = (options.baseUrl ?? process.env.SENSENOVA_U1_FAST_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.enabled = options.enabled ?? process.env.SENSENOVA_U1_FAST_ENABLE === 'true';
    this.zeroCostConfirmed = options.zeroCostConfirmed ?? process.env.SENSENOVA_U1_FAST_ZERO_COST_CONFIRMED === 'true';
    this.timeoutMs = Math.max(10_000, Math.min(180_000, options.timeoutMs ?? 90_000));
  }

  getCapabilities() {
    return { referenceImageConditioning: false as const };
  }

  getConfiguration() {
    return {
      configured: Boolean(this.apiKey && this.enabled && this.zeroCostConfirmed),
      credentialsPresent: Boolean(this.apiKey),
      enabled: this.enabled,
      zeroCostConfirmed: this.zeroCostConfirmed,
      providerId: 'sensenova-u1-fast' as const,
      modelId: MODEL_ID,
      referenceImageConditioning: false as const,
      paidFallbackEnabled: false as const,
      quotaPolicy: 'must-be-verified-against-account; no-paid-fallback' as const,
    };
  }

  async generate(input: HostedRasterArtworkRequest): Promise<HostedRasterArtworkResult> {
    if (!this.apiKey || !this.enabled || !this.zeroCostConfirmed) {
      throw new SenseNovaU1FastArtworkProviderError(
        'SenseNova U1 Fast is disabled. Configure its separate API key and explicitly confirm zero-cost access before testing.',
        'not_configured',
      );
    }
    if (!input.requestId?.trim() || !input.prompt?.trim() || input.prompt.length > 12_000) {
      throw new SenseNovaU1FastArtworkProviderError('A requestId and prompt of 1–12000 characters are required.', 'invalid_request');
    }
    if (input.referenceImageUrl) {
      throw new SenseNovaU1FastArtworkProviderError(
        'U1 Fast reference-image conditioning is not verified; reference requests are blocked.',
        'invalid_request',
      );
    }

    const width = input.width ?? 1024;
    const height = input.height ?? 1024;
    if (!Number.isInteger(width) || !Number.isInteger(height) ||
        width < 512 || height < 512 || width > 4096 || height > 4096 ||
        width % 32 !== 0 || height % 32 !== 0 ||
        width / height > 3 || height / width > 3) {
      throw new SenseNovaU1FastArtworkProviderError(
        'SenseNova dimensions must be multiples of 32, between 512 and 4096, with aspect ratio no wider than 3:1.',
        'invalid_request',
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const body = {
        model: MODEL_ID,
        prompt: input.negativePrompt?.trim()
          ? `${input.prompt.trim()}\nAvoid: ${input.negativePrompt.trim()}`
          : input.prompt.trim(),
        n: 1,
        size: `${width}x${height}`,
        watermark: false,
        prompt_extend: true,
        response_format: 'b64_json',
      };
      const response = await fetch(`${this.baseUrl}/images/generations`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => ({})) as any;
      if (response.status === 402 || response.status === 429) {
        throw new SenseNovaU1FastArtworkProviderError(
          `SenseNova U1 Fast quota or billing limit reached (HTTP ${response.status}); generation stopped without paid fallback.`,
          response.status === 402 ? 'billing_blocked' : 'quota_exhausted',
        );
      }
      if (!response.ok) {
        const message = typeof payload?.error?.message === 'string'
          ? payload.error.message
          : typeof payload?.message === 'string' ? payload.message : `HTTP ${response.status}`;
        throw new SenseNovaU1FastArtworkProviderError(
          `SenseNova U1 Fast rejected the request (HTTP ${response.status}): ${message}${[401, 403].includes(response.status) ? ' Verify that the separate U1 Fast Token Plan key matches SENSENOVA_U1_FAST_BASE_URL and has permission for sensenova-u1-fast. Mainland endpoint: https://token.sensenova.cn/v1; international endpoint: https://token.sensenova.ai/v1. Credentials are never logged.' : ''}`,
          response.status >= 500 ? 'provider_unavailable' : 'provider_rejected',
        );
      }

      const encoded = payload?.data?.[0]?.b64_json;
      if (typeof encoded !== 'string' || !encoded.trim()) {
        throw new SenseNovaU1FastArtworkProviderError(
          'SenseNova U1 Fast response did not contain data[0].b64_json.',
          'invalid_response',
        );
      }
      const data = Buffer.from(encoded, 'base64');
      if (!data.length || data.length > 15 * 1024 * 1024) {
        throw new SenseNovaU1FastArtworkProviderError('SenseNova U1 Fast image is empty or exceeds the 15 MB safety limit.', 'invalid_response');
      }
      const image = readImage(data);
      if (!image || image.width < 1 || image.height < 1) {
        throw new SenseNovaU1FastArtworkProviderError('SenseNova U1 Fast returned an unsupported or corrupt raster image.', 'invalid_response');
      }
      return {
        status: 'completed',
        providerId: 'sensenova-u1-fast',
        modelId: MODEL_ID,
        requestId: input.requestId,
        data,
        contentType: image.contentType,
        width: image.width,
        height: image.height,
        sha256: createHash('sha256').update(data).digest('hex'),
      };
    } catch (error) {
      if (error instanceof SenseNovaU1FastArtworkProviderError) throw error;
      const detail = error instanceof Error
        ? error.message.replace(/https?:\/\/[^\s)]+/g, '[provider-url]').slice(0, 240)
        : String(error).slice(0, 240);
      throw new SenseNovaU1FastArtworkProviderError(
        controller.signal.aborted
          ? 'SenseNova U1 Fast image request timed out.'
          : `SenseNova U1 Fast transport/request failed (${error instanceof Error ? error.name : 'unknown'}): ${detail || 'no additional error detail'}. Check network access and confirm the Token Plan region. API credentials are not logged.`,
        'provider_unavailable',
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
