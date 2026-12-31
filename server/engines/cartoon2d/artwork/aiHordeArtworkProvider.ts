/**
 * AI Horde community-hosted raster artwork adapter.
 *
 * Uses the public anonymous API by default (no paid account or API key).
 * Volunteer capacity is best-effort, not a guaranteed daily quota. This
 * provider is opt-in and only supports standalone transparent masters;
 * it deliberately refuses reference-conditioned character-part requests.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type {
  HostedRasterArtworkProvider,
  HostedRasterArtworkRequest,
  HostedRasterArtworkResult,
} from './hostedRasterArtworkProvider.ts';

const ANONYMOUS_API_KEY = '0000000000';
const DEFAULT_BASE_URL = 'https://aihorde.net/api';

export class AIHordeArtworkProviderError extends Error {
  constructor(
    message: string,
    public readonly code: 'not_configured' | 'invalid_request' | 'quota_exhausted' |
      'provider_unavailable' | 'provider_rejected' | 'invalid_response',
  ) {
    super(message);
    this.name = 'AIHordeArtworkProviderError';
  }
}

export interface AIHordeArtworkProviderOptions {
  enabled?: boolean;
  apiKey?: string;
  baseUrl?: string;
  modelAllowlist?: string[];
  timeoutMs?: number;
  pollIntervalMs?: number;
}

type HordeStatus = {
  done?: boolean;
  faulted?: boolean;
  fault_reason?: string;
  generations?: Array<{
    img?: string;
    model?: string;
    seed?: string;
    state?: string;
    censored?: boolean;
  }>;
};

function asPng(image: Buffer): Buffer {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frameforge-horde-'));
  const input = path.join(dir, 'result.image');
  const output = path.join(dir, 'result.png');
  try {
    fs.writeFileSync(input, image);
    const converted = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
      '-frames:v', '1', '-f', 'image2', output,
    ], { encoding: 'utf8', timeout: 30_000, maxBuffer: 2 * 1024 * 1024 });
    if (converted.error || converted.status !== 0 || !fs.existsSync(output)) {
      throw new AIHordeArtworkProviderError(
        'AI Horde returned WebP but the server could not convert it to the PNG format required by FrameForge.',
        'invalid_response',
      );
    }
    return fs.readFileSync(output);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readPngDimensions(data: Buffer): { width: number; height: number } | null {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (data.length < 24 || !data.subarray(0, 8).equals(signature) ||
      data.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

export class AIHordeArtworkProvider implements HostedRasterArtworkProvider<
  HostedRasterArtworkRequest,
  HostedRasterArtworkResult
> {
  private readonly enabled: boolean;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly modelAllowlist: string[];
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;

  constructor(options: AIHordeArtworkProviderOptions = {}) {
    this.enabled = options.enabled ?? process.env.AI_HORDE_ENABLE === 'true';
    this.apiKey = options.apiKey?.trim() || process.env.AI_HORDE_API_KEY?.trim() || ANONYMOUS_API_KEY;
    this.baseUrl = (options.baseUrl ?? process.env.AI_HORDE_API_URL ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.modelAllowlist = options.modelAllowlist ??
      (process.env.AI_HORDE_MODELS ?? '').split(',').map((value) => value.trim()).filter(Boolean);
    this.timeoutMs = Math.max(30_000, Math.min(900_000, options.timeoutMs ?? 840_000));
    this.pollIntervalMs = Math.max(2_000, Math.min(15_000, options.pollIntervalMs ?? 5_000));
  }

  getCapabilities() {
    return { referenceImageConditioning: false as const };
  }

  getConfiguration() {
    return {
      configured: this.enabled,
      enabled: this.enabled,
      credentialsPresent: this.apiKey !== ANONYMOUS_API_KEY,
      anonymousMode: this.apiKey === ANONYMOUS_API_KEY,
      modelAllowlist: this.modelAllowlist,
      providerId: 'ai-horde' as const,
      paidFallbackEnabled: false as const,
      quota: 'community-volunteer-capacity; no guaranteed daily reset' as const,
    };
  }

  private async requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
        headers: {
          apikey: this.apiKey,
          'Client-Agent': 'FrameForge:1.0.0:https://github.com/arafathussain480-cmd/Frameforge',
          accept: 'application/json',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
        },
      });
      const payload = await response.json().catch(() => ({})) as any;
      if (!response.ok) {
        const code = String(payload?.rc ?? '');
        const detail = typeof payload?.message === 'string' ? payload.message : '';
        if (response.status === 429 || code === 'TooManyPrompts') {
          const retryAfter = response.headers.get('retry-after');
          throw new AIHordeArtworkProviderError(
            `AI Horde queue/rate limit is full. Retry after ${retryAfter ?? 'the active anonymous requests finish'}; a registered personal API key avoids the shared anonymous queue but does not guarantee workers.`,
            'quota_exhausted',
          );
        }
        if (code === 'KudosUpfront') {
          throw new AIHordeArtworkProviderError(
            `AI Horde refused this request because the account lacks the required kudos: ${detail || 'reduce request cost or wait until kudos are available'}.`,
            'quota_exhausted',
          );
        }
        if (code === 'NoEligibleWorker') {
          throw new AIHordeArtworkProviderError(
            `AI Horde currently has no eligible worker for this request: ${detail || 'wait for compatible volunteer workers'}.`,
            'provider_unavailable',
          );
        }
        throw new AIHordeArtworkProviderError(
          `AI Horde returned HTTP ${response.status}${code ? ` (${code})` : ''}${detail ? `: ${detail}` : ''}.`,
          response.status >= 500 ? 'provider_unavailable' : 'provider_rejected',
        );
      }
      return payload as T;
    } catch (error) {
      if (error instanceof AIHordeArtworkProviderError) throw error;
      throw new AIHordeArtworkProviderError(
        controller.signal.aborted ? 'AI Horde API request timed out.' : 'AI Horde API request failed.',
        'provider_unavailable',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async generate(input: HostedRasterArtworkRequest): Promise<HostedRasterArtworkResult> {
    if (!this.enabled) {
      throw new AIHordeArtworkProviderError('AI Horde is disabled; set AI_HORDE_ENABLE=true after reviewing its free-capacity policy.', 'not_configured');
    }
    if (!input.requestId?.trim() || !input.prompt?.trim() || input.prompt.length > 7_500) {
      throw new AIHordeArtworkProviderError('A requestId and prompt of 1–7500 characters are required.', 'invalid_request');
    }
    if (input.referenceImageUrl) {
      throw new AIHordeArtworkProviderError(
        'AI Horde reference-image conditioning is not enabled in this adapter; refusing an unverified identity substitution.',
        'invalid_request',
      );
    }
    const width = input.width ?? 1024;
    const height = input.height ?? 1024;
    if (width % 64 !== 0 || height % 64 !== 0 || width < 512 || height < 512 || width > 1536 || height > 1536) {
      throw new AIHordeArtworkProviderError('AI Horde dimensions must be multiples of 64 between 512 and 1536.', 'invalid_request');
    }

    const payload: Record<string, unknown> = {
      prompt: input.negativePrompt?.trim()
        ? `${input.prompt.trim()}###${input.negativePrompt.trim()}`
        : input.prompt.trim(),
      params: {
        width,
        height,
        steps: 25,
        n: 1,
        cfg_scale: 7.5,
        sampler_name: 'k_euler_a',
      },
      nsfw: false,
      trusted_workers: false,
      validated_backends: true,
      slow_workers: true,
      extra_slow_workers: true,
      shared: true,
      r2: false,
    };
    if (this.modelAllowlist.length) payload.models = this.modelAllowlist;

    const submitted = await this.requestJson<{ id?: string; message?: string }>(
      `${this.baseUrl}/v2/generate/async`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    if (!submitted.id) {
      throw new AIHordeArtworkProviderError(submitted.message ?? 'AI Horde did not return a request ID.', 'provider_rejected');
    }

    const deadline = Date.now() + this.timeoutMs;
    let status: HordeStatus | null = null;
    while (Date.now() < deadline) {
      const check = await this.requestJson<{ done?: boolean; faulted?: boolean; fault_reason?: string }>(
        `${this.baseUrl}/v2/generate/check/${encodeURIComponent(submitted.id)}`,
      );
      if (check.faulted) {
        throw new AIHordeArtworkProviderError(check.fault_reason ?? 'AI Horde generation faulted.', 'provider_unavailable');
      }
      if (check.done) {
        status = await this.requestJson<HordeStatus>(
          `${this.baseUrl}/v2/generate/status/${encodeURIComponent(submitted.id)}`,
        );
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
    }

    if (!status) {
      await this.requestJson(`${this.baseUrl}/v2/generate/status/${encodeURIComponent(submitted.id)}`, { method: 'DELETE' }).catch(() => undefined);
      throw new AIHordeArtworkProviderError('AI Horde request exceeded the FrameForge wait limit and was cancelled.', 'provider_unavailable');
    }
    if (status.faulted || !status.generations?.length) {
      throw new AIHordeArtworkProviderError(status.fault_reason ?? 'AI Horde completed without an image.', 'provider_unavailable');
    }
    const generation = status.generations.find((item) => item.state === 'ok' && !item.censored && item.img);
    if (!generation?.img) {
      throw new AIHordeArtworkProviderError('AI Horde returned no uncensored image.', 'invalid_response');
    }

    let imageBytes: Buffer;
    if (/^https:\/\//i.test(generation.img)) {
      let imageUrl: URL;
      try {
        imageUrl = new URL(generation.img);
      } catch {
        throw new AIHordeArtworkProviderError('AI Horde returned an invalid image URL.', 'invalid_response');
      }
      if (imageUrl.username || imageUrl.password) {
        throw new AIHordeArtworkProviderError('AI Horde returned an unsafe image URL.', 'invalid_response');
      }
      const imageResponse = await fetch(imageUrl, {
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      const imageType = imageResponse.headers.get('content-type') ?? '';
      if (!imageResponse.ok || !imageType.startsWith('image/')) {
        throw new AIHordeArtworkProviderError('AI Horde image URL did not return a valid image.', 'invalid_response');
      }
      imageBytes = Buffer.from(await imageResponse.arrayBuffer());
    } else if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(generation.img)) {
      imageBytes = Buffer.from(generation.img.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, ''), 'base64');
    } else {
      throw new AIHordeArtworkProviderError('AI Horde returned neither a supported image URL nor an image data URL.', 'invalid_response');
    }
    if (!imageBytes.length || imageBytes.length > 15 * 1024 * 1024) {
      throw new AIHordeArtworkProviderError('AI Horde image was empty or exceeded 15 MB.', 'invalid_response');
    }
    const data = asPng(imageBytes);
    const dimensions = readPngDimensions(data);
    if (!dimensions || data.length > 15 * 1024 * 1024) {
      throw new AIHordeArtworkProviderError('AI Horde image could not be validated as PNG.', 'invalid_response');
    }
    return {
      status: 'completed',
      providerId: 'ai-horde',
      modelId: generation.model ?? 'community-worker-model',
      requestId: input.requestId,
      data,
      contentType: 'image/png',
      width: dimensions.width,
      height: dimensions.height,
      sha256: createHash('sha256').update(data).digest('hex'),
    };
  }
}
