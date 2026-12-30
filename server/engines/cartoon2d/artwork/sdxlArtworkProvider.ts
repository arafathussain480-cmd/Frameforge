/**
 * Free-first SDXL artwork worker client.
 *
 * This adapter talks to a self-hosted ComfyUI/SDXL worker (for example, a
 * temporary Colab T4 session). It never calls a paid hosted image API and
 * never falls back to FLUX. The worker contract is deliberately explicit so
 * the cartoon asset pipeline can adopt generated artwork only after the
 * worker and layered-asset conversion are implemented and verified.
 */

export type SdxlArtworkKind =
  | 'character_reference'
  | 'character_expression'
  | 'character_pose'
  | 'character_part'
  | 'environment_background'
  | 'story_prop';

const CHARACTER_PART_IDS = new Set([
  'head', 'face', 'hair_back', 'hair_front', 'eyes', 'eyebrows', 'eyelids', 'nose', 'mouth', 'neck', 'torso', 'pelvis',
  'left_upper_arm', 'left_forearm', 'left_hand', 'right_upper_arm', 'right_forearm', 'right_hand',
  'left_thigh', 'left_shin', 'left_foot', 'right_thigh', 'right_shin', 'right_foot', 'clothing', 'accessories',
]);

export interface SdxlArtworkRequest {
  requestId: string;
  kind: SdxlArtworkKind;
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  seed?: number;
  sceneId?: string;
  characterId?: string;
  /** Required for character_part; one articulated body-part identifier. */
  characterPart?: 'head' | 'face' | 'hair_back' | 'hair_front' | 'eyes' | 'eyebrows' | 'eyelids' | 'nose' | 'mouth' | 'neck' | 'torso' | 'pelvis' | 'left_upper_arm' | 'left_forearm' | 'left_hand' | 'right_upper_arm' | 'right_forearm' | 'right_hand' | 'left_thigh' | 'left_shin' | 'left_foot' | 'right_thigh' | 'right_shin' | 'right_foot' | 'clothing' | 'accessories';
  /** Stable identity key reused across scenes for the same character. */
  characterIdentityKey?: string;
  /** HTTPS reference images for image-to-image / identity conditioning. */
  referenceImageUrls?: string[];
  /** Lower values preserve more of the supplied character reference. */
  referenceDenoiseStrength?: number;
}

export interface SdxlArtworkResult {
  status: 'completed';
  provider: 'sdxl-comfyui';
  model: 'sdxl-base-1.0';
  requestId: string;
  imageUrl: string;
  width: number;
  height: number;
  seed: number;
  sha256: string;
  /** Must be exactly zero; paid generation is rejected. */
  costUsd: 0;
}

export interface SdxlArtworkProviderOptions {
  baseUrl?: string;
  apiToken?: string;
  timeoutMs?: number;
}

export interface SdxlArtworkProviderStatus {
  configured: boolean;
  provider: 'sdxl-comfyui';
  model: 'sdxl-base-1.0';
  execution: 'self_hosted_gpu';
  paidFallbackEnabled: false;
}

export class SdxlArtworkProviderError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'not_configured'
      | 'invalid_request'
      | 'worker_unavailable'
      | 'worker_rejected'
      | 'invalid_response'
      | 'paid_usage_rejected',
  ) {
    super(message);
    this.name = 'SdxlArtworkProviderError';
  }
}

function normalizeBaseUrl(value?: string): string | null {
  if (!value?.trim()) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new SdxlArtworkProviderError('SDXL worker URL is invalid.', 'invalid_request');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new SdxlArtworkProviderError('SDXL worker URL must be a valid HTTP(S) URL without embedded credentials.', 'invalid_request');
  }
  return url.toString().replace(/\/+$/, '');
}

function isValidReferenceUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

export class SdxlArtworkProvider {
  private readonly baseUrl: string | null;
  private readonly apiToken?: string;
  private readonly timeoutMs: number;

  constructor(options: SdxlArtworkProviderOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.apiToken = options.apiToken;
    this.timeoutMs = Math.max(5_000, Math.min(900_000, options.timeoutMs ?? 900_000));
  }

  getConfiguration(): SdxlArtworkProviderStatus {
    return {
      configured: Boolean(this.baseUrl && this.apiToken),
      provider: 'sdxl-comfyui',
      model: 'sdxl-base-1.0',
      execution: 'self_hosted_gpu',
      paidFallbackEnabled: false,
    };
  }

  private async request<T>(pathname: string, init: RequestInit = {}): Promise<T> {
    if (!this.baseUrl) {
      throw new SdxlArtworkProviderError('SDXL worker is not configured.', 'not_configured');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}${pathname}`, {
        ...init,
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          ...(this.apiToken ? { authorization: `Bearer ${this.apiToken}` } : {}),
          ...(init.headers ?? {}),
        },
      });
      if (!response.ok) {
        throw new SdxlArtworkProviderError(
          `SDXL worker returned HTTP ${response.status}.`,
          response.status >= 500 ? 'worker_unavailable' : 'worker_rejected',
        );
      }
      return await response.json() as T;
    } catch (error) {
      if (error instanceof SdxlArtworkProviderError) throw error;
      const message = error instanceof Error ? error.message : 'Unknown worker error';
      throw new SdxlArtworkProviderError(
        controller.signal.aborted ? 'SDXL worker request timed out.' : `SDXL worker request failed: ${message}`,
        'worker_unavailable',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async checkHealth(): Promise<{ ready: boolean; compatible: boolean; workerBuild?: string; gpu?: string; vramMb?: number }> {
    const result = await this.request<{
      ready?: boolean;
      workerBuild?: string;
      cutoutFormatVersion?: number;
      backgroundRemovalAvailable?: boolean;
      gpu?: string;
      vramMb?: number;
    }>('/health', { method: 'GET' });
    const compatible = result.cutoutFormatVersion === 2 &&
      result.backgroundRemovalAvailable === true &&
      result.workerBuild === 'cutout-rgba-v2';
    return {
      ready: result.ready === true && compatible,
      compatible,
      ...(typeof result.workerBuild === 'string' ? { workerBuild: result.workerBuild } : {}),
      ...(typeof result.gpu === 'string' ? { gpu: result.gpu } : {}),
      ...(Number.isFinite(result.vramMb) ? { vramMb: Number(result.vramMb) } : {}),
    };
  }

  async generate(input: SdxlArtworkRequest): Promise<SdxlArtworkResult> {
    const prompt = input.prompt?.trim();
    if (!input.requestId?.trim() || !prompt || prompt.length > 12_000) {
      throw new SdxlArtworkProviderError('A requestId and a prompt of 1–12000 characters are required.', 'invalid_request');
    }

    const width = input.width ?? 1024;
    const height = input.height ?? 1024;
    if (
      !Number.isInteger(width) || !Number.isInteger(height) ||
      width < 512 || height < 512 || width > 1536 || height > 1536 ||
      width % 64 !== 0 || height % 64 !== 0
    ) {
      throw new SdxlArtworkProviderError('SDXL dimensions must be multiples of 64 between 512 and 1536.', 'invalid_request');
    }

    if (input.kind === 'character_part') {
      if (!input.characterPart || !CHARACTER_PART_IDS.has(input.characterPart)) {
        throw new SdxlArtworkProviderError('characterPart must be one of the 26 supported rig identifiers.', 'invalid_request');
      }
      if (!input.characterId?.trim() || !input.characterIdentityKey?.trim()) {
        throw new SdxlArtworkProviderError('characterId and characterIdentityKey are required for identity-consistent character parts.', 'invalid_request');
      }
    } else if (input.characterPart !== undefined) {
      throw new SdxlArtworkProviderError('characterPart is only valid for character_part artwork.', 'invalid_request');
    }

    const references = input.referenceImageUrls ?? [];
    if (references.length > 1 || references.some((url) => !isValidReferenceUrl(url))) {
      throw new SdxlArtworkProviderError('Reference images must use credential-free HTTPS URLs.', 'invalid_request');
    }

    const denoise = input.referenceDenoiseStrength ?? 0.42;
    if (!Number.isFinite(denoise) || denoise < 0.15 || denoise > 0.75) {
      throw new SdxlArtworkProviderError('Reference denoise strength must be between 0.15 and 0.75.', 'invalid_request');
    }

    const result = await this.request<Partial<SdxlArtworkResult>>('/v1/artwork/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...input,
        prompt,
        width,
        height,
        model: 'sdxl-base-1.0',
        provider: 'sdxl-comfyui',
        allowPaidFallback: false,
        allowFlux: false,
        referenceDenoiseStrength: denoise,
      }),
    });

    if (result.status !== 'completed' || result.requestId !== input.requestId ||
        result.provider !== 'sdxl-comfyui' || result.model !== 'sdxl-base-1.0' ||
        typeof result.imageUrl !== 'string' || !isValidReferenceUrl(result.imageUrl) ||
        !Number.isInteger(result.width) || !Number.isInteger(result.height) ||
        !Number.isInteger(result.seed) || typeof result.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/i.test(result.sha256)) {
      throw new SdxlArtworkProviderError('SDXL worker returned an incomplete or invalid artwork result.', 'invalid_response');
    }

    if (result.costUsd !== 0) {
      throw new SdxlArtworkProviderError('Worker reported non-zero generation cost; result rejected by the $0 policy.', 'paid_usage_rejected');
    }

    return result as SdxlArtworkResult;
  }
}
