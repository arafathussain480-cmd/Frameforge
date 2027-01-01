/**
 * Guarded stub/reference for Google Gemini image generation (`gemini-3.1-flash-lite-image`).
 *
 * POLICY NOTICE:
 * Per Gemini API billing policy, `gemini-3.1-flash-lite-image` requires a paid
 * API key and is NOT approved for automatic free-tier cartoon production under
 * FrameForge's hard $0 spending limit.
 *
 * Do NOT report `costUsd: 0` or route cartoon artwork here automatically.
 */

export interface GeminiArtworkRequest {
  requestId: string;
  kind: string;
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  seed?: number;
  sceneId?: string;
  characterId?: string;
  characterPart?: string;
  characterIdentityKey?: string;
  referenceImageUrls?: string[];
  referenceDenoiseStrength?: number;
}

export interface GeminiArtworkResult {
  status: 'completed';
  provider: 'google-gemini-image';
  model: 'gemini-3.1-flash-lite-image';
  requestId: string;
  imageUrl: string;
  width: number;
  height: number;
  seed: number;
  sha256: string;
  costUsd: null;
  costStatus: 'requires_paid_api_key';
}

export class GeminiArtworkProvider {
  getConfiguration() {
    const apiKeyPresent = Boolean((process.env.GEMINI_API_KEY ?? '').trim());
    return {
      configured: false,
      eligibleForLiveGeneration: false,
      apiKeyPresent,
      provider: 'google-gemini-image' as const,
      model: 'gemini-3.1-flash-lite-image' as const,
      execution: 'cloud_api' as const,
      requiresPaidApiKey: true as const,
      paidFallbackEnabled: false as const,
      costUsd: null,
      blockedReason:
        'Blocked by FrameForge $0 policy: gemini-3.1-flash-lite-image requires a paid API key and is not free-tier verified.',
    };
  }

  async generate(_input: GeminiArtworkRequest): Promise<GeminiArtworkResult> {
    throw new Error(
      'Blocked by FrameForge $0 policy: gemini-3.1-flash-lite-image requires a paid API key. Paid fallback is disabled.',
    );
  }
}
