/**
 * Quota-aware hosted artwork selection.
 *
 * Cloudflare Phoenix/Lucid share one account quota. AI Horde is attempted
 * only when Cloudflare is disabled/not configured or explicitly reports
 * quota exhaustion. Transient Cloudflare errors do not trigger duplicate work.
 */
import type {
  HostedRasterArtworkProvider,
  HostedRasterArtworkRequest,
  HostedRasterArtworkResult,
} from './hostedRasterArtworkProvider.ts';
import { LeonardoArtworkProvider, type LeonardoArtworkRequest } from './leonardoArtworkProvider.ts';
import { AIHordeArtworkProvider } from './aiHordeArtworkProvider.ts';

export class QuotaFallbackArtworkProvider implements HostedRasterArtworkProvider<
  LeonardoArtworkRequest,
  HostedRasterArtworkResult
> {
  constructor(
    private readonly cloudflare: LeonardoArtworkProvider,
    private readonly aiHorde: AIHordeArtworkProvider,
  ) {}

  getCapabilities() {
    return { referenceImageConditioning: false as const };
  }

  getConfiguration() {
    const cloudflare = this.cloudflare.getConfiguration();
    const aiHorde = this.aiHorde.getConfiguration();
    return {
      configured: Boolean(cloudflare.configured || aiHorde.configured),
      cloudflareConfigured: Boolean(cloudflare.configured),
      aiHordeConfigured: Boolean(aiHorde.configured),
      paidFallbackEnabled: false as const,
      providerOrder: ['cloudflare-workers-ai', 'ai-horde'] as const,
    };
  }

  async generate(input: LeonardoArtworkRequest): Promise<HostedRasterArtworkResult> {
    const cloudflare = this.cloudflare.getConfiguration();
    if (!cloudflare.configured) {
      return this.aiHorde.generate(input as HostedRasterArtworkRequest);
    }
    try {
      return await this.cloudflare.generate(input);
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
      if (code !== 'quota_exhausted') throw error;
      return this.aiHorde.generate(input as HostedRasterArtworkRequest);
    }
  }
}
