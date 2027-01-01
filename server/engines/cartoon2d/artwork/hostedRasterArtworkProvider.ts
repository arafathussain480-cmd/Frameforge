/**
 * Provider-neutral contract for hosted raster artwork generation.
 *
 * This interface deliberately describes artwork capabilities rather than a
 * particular model or execution environment. Implementations must enforce
 * their own billing/quota policy and return image bytes for validation by the
 * asset pipeline before persistence or Synfig use.
 */
export type HostedRasterArtworkKind =
  | 'character_reference'
  | 'character_expression'
  | 'character_pose'
  | 'character_part'
  | 'environment_background'
  | 'environment_layer'
  | 'story_prop'
  | 'animal_reference';

export type HostedRasterProviderErrorCode =
  | 'not_configured'
  | 'invalid_request'
  | 'quota_exhausted'
  | 'billing_blocked'
  | 'provider_unavailable'
  | 'provider_rejected'
  | 'invalid_response';

export interface HostedRasterArtworkRequest {
  requestId: string;
  kind: HostedRasterArtworkKind;
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  seed?: number;
  /** Stable identity key for reusable character artwork. */
  characterIdentityKey?: string;
  /** Reference URL only when the provider explicitly supports conditioning. */
  referenceImageUrl?: string;
  /** True when the downstream asset contract requires genuine transparent pixels. */
  requiresTransparentBackground?: boolean;
  metadata?: Record<string, string | number | boolean>;
}

export interface HostedRasterArtworkResult {
  status: 'completed';
  providerId: string;
  modelId: string;
  requestId: string;
  data: Buffer;
  contentType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
  sha256: string;
}

export interface HostedRasterArtworkProvider<
  TRequest = HostedRasterArtworkRequest,
  TResult = HostedRasterArtworkResult,
> {
  getConfiguration(): { configured: boolean };
  getCapabilities?(): {
    referenceImageConditioning: boolean;
    transparentBackground?: boolean;
  };
  generate(input: TRequest): Promise<TResult>;
}

export class HostedRasterArtworkProviderError extends Error {
  constructor(
    message: string,
    public readonly code: HostedRasterProviderErrorCode,
    public readonly providerId?: string,
  ) {
    super(message);
    this.name = 'HostedRasterArtworkProviderError';
  }
}

/**
 * A quota failure is terminal for all models sharing the same provider account.
 * Callers must not switch Phoenix/Lucid (or sibling models) to evade that cap.
 */
export function isTerminalHostedRasterError(error: unknown): boolean {
  return error instanceof HostedRasterArtworkProviderError &&
    (error.code === 'quota_exhausted' || error.code === 'billing_blocked' ||
      error.code === 'not_configured' || error.code === 'invalid_request');
}
