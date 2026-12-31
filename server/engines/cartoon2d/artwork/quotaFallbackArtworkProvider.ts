/**
 * Zero-cost-aware hosted artwork selection.
 *
 * Cloudflare Phoenix/Lucid share one account quota. SenseNova is used next
 * after Cloudflare is unavailable by configuration or quota exhaustion.
 * AI Horde is the final text-to-image fallback. Reference-conditioned requests
 * are routed exclusively to SenseNova; they are never downgraded to text-only
 * generation because that would silently break character identity.
 */
import type {
  HostedRasterArtworkProvider,
  HostedRasterArtworkRequest,
  HostedRasterArtworkResult,
} from './hostedRasterArtworkProvider.ts';
import { LeonardoArtworkProvider, type LeonardoArtworkRequest } from './leonardoArtworkProvider.ts';
import { AIHordeArtworkProvider } from './aiHordeArtworkProvider.ts';
import { SenseNovaArtworkProvider } from './senseNovaArtworkProvider.ts';

export class QuotaFallbackArtworkProvider implements HostedRasterArtworkProvider<
  LeonardoArtworkRequest,
  HostedRasterArtworkResult
> {
  constructor(
    private readonly cloudflare: LeonardoArtworkProvider,
    private readonly aiHorde: AIHordeArtworkProvider,
    private readonly senseNova: SenseNovaArtworkProvider = new SenseNovaArtworkProvider(),
  ) {}

  getCapabilities() {
    return { referenceImageConditioning: true as const };
  }

  getConfiguration() {
    const cloudflare = this.cloudflare.getConfiguration();
    const senseNova = this.senseNova.getConfiguration();
    const aiHorde = this.aiHorde.getConfiguration();
    return {
      configured: Boolean(cloudflare.configured || senseNova.configured || aiHorde.configured),
      cloudflareConfigured: Boolean(cloudflare.configured),
      senseNovaConfigured: Boolean(senseNova.configured),
      aiHordeConfigured: Boolean(aiHorde.configured),
      paidFallbackEnabled: false as const,
      providerOrder: ['cloudflare-workers-ai', 'sensenova', 'ai-horde'] as const,
      referenceProvider: 'sensenova' as const,
    };
  }

  private async generateSenseNovaOrHorde(input: LeonardoArtworkRequest): Promise<HostedRasterArtworkResult> {
    if (!this.senseNova.getConfiguration().configured) {
      return this.aiHorde.generate(input as HostedRasterArtworkRequest);
    }
    try {
      return await this.senseNova.generate(input as HostedRasterArtworkRequest);
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
      if (code !== 'quota_exhausted') throw error;
      return this.aiHorde.generate(input as HostedRasterArtworkRequest);
    }
  }

  async generate(input: LeonardoArtworkRequest): Promise<HostedRasterArtworkResult> {
    // Identity-conditioned work must never be silently converted to text-only.
    if (input.referenceImageUrl) {
      return this.senseNova.generate(input as HostedRasterArtworkRequest);
    }

    const cloudflare = this.cloudflare.getConfiguration();
    if (!cloudflare.configured) return this.generateSenseNovaOrHorde(input);

    try {
      return await this.cloudflare.generate(input);
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
      if (code !== 'quota_exhausted') throw error;
      return this.generateSenseNovaOrHorde(input);
    }
  }
}
