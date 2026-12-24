import type {
  CinematicCapabilityReport,
  CinematicCharacterSheet,
  CinematicProviderAdapter,
  CinematicProviderId,
  CinematicShotPlan,
} from './types.ts';

function evaluateStatus(params: {
  configured: boolean;
  requiresPaidCredits: boolean;
  paidApiCallsEnabled: boolean;
}): CinematicCapabilityReport['availability'] {
  if (!params.configured) return 'not_configured';
  if (params.requiresPaidCredits && !params.paidApiCallsEnabled) return 'paid_only_blocked';
  return 'ready_paid_approved';
}

function createPaidProviderAdapter(meta: {
  providerId: CinematicProviderId;
  displayName: string;
  modelName: string;
  envVars: string[];
  maxClipDurationSeconds: number;
  supportedResolutions: string[];
  supportsCharacterReference: boolean;
  supportsAudio: boolean;
  freeQuotaNote: string;
  estimatedCostPerSecondUsd: number | null;
}): CinematicProviderAdapter {
  return {
    providerId: meta.providerId,
    getCapability(settings) {
      const missingEnvVars = meta.envVars.filter((k) => !(process.env[k] ?? '').trim());
      const configured = missingEnvVars.length === 0;
      const availability = evaluateStatus({
        configured,
        requiresPaidCredits: true,
        paidApiCallsEnabled: settings.paidApiCallsEnabled,
      });
      return {
        providerId: meta.providerId,
        displayName: meta.displayName,
        modelName: meta.modelName,
        configured,
        requiresPaidCredits: true,
        freeTierClaimed: false,
        freeQuotaNote: meta.freeQuotaNote,
        maxClipDurationSeconds: meta.maxClipDurationSeconds,
        supportedResolutions: meta.supportedResolutions,
        supportsCharacterReference: meta.supportsCharacterReference,
        supportsAudio: meta.supportsAudio,
        availability,
        missingEnvVars,
        estimatedCostPerSecondUsd: meta.estimatedCostPerSecondUsd,
      };
    },
    async generateShot(_shot: CinematicShotPlan, _characters: CinematicCharacterSheet[], settings) {
      const cap = this.getCapability(settings);
      if (cap.availability === 'paid_only_blocked') {
        return {
          ok: false,
          status: 'blocked_paid_required',
          clipPath: null,
          error: `${meta.displayName} requires paid API credits and explicit administrator approval ("APPROVE PAID SERVICES"). No paid call was executed.`,
        };
      }
      if (!cap.configured) {
        return {
          ok: false,
          status: 'blocked_not_configured',
          clipPath: null,
          error: `${meta.displayName} is not configured. Missing server env vars: ${cap.missingEnvVars.join(', ')}.`,
        };
      }
      // Do not fabricate video bytes — real provider submission requires live funded API credentials & polling endpoint contract.
      return {
        ok: false,
        status: 'failed',
        clipPath: null,
        error: `${meta.displayName} live video submission is gated pending funded account verification.`,
      };
    },
  };
}

export const CINEMATIC_PROVIDERS: CinematicProviderAdapter[] = [
  createPaidProviderAdapter({
    providerId: 'gemini-omni-1.2-flash',
    displayName: 'Gemini Omni Flash (Veo-class)',
    modelName: 'gemini-omni-1.2-flash',
    envVars: ['GEMINI_API_KEY'],
    maxClipDurationSeconds: 8,
    supportedResolutions: ['720p', '1080p'],
    supportsCharacterReference: true,
    supportsAudio: true,
    freeQuotaNote: 'Requires a billing-enabled paid Gemini API key (no unlimited free video quota).',
    estimatedCostPerSecondUsd: null,
  }),
  createPaidProviderAdapter({
    providerId: 'runway-api',
    displayName: 'Runway API',
    modelName: 'gen4_turbo / gen3a_turbo',
    envVars: ['RUNWAY_API_KEY'],
    maxClipDurationSeconds: 10,
    supportedResolutions: ['720p', '1080p'],
    supportsCharacterReference: true,
    supportsAudio: false,
    freeQuotaNote: 'Commercial API billing required; verify current credit pricing directly with Runway.',
    estimatedCostPerSecondUsd: null,
  }),
  createPaidProviderAdapter({
    providerId: 'kling-api',
    displayName: 'Kling AI API',
    modelName: 'kling-video',
    envVars: ['KLING_API_KEY'],
    maxClipDurationSeconds: 10,
    supportedResolutions: ['720p', '1080p'],
    supportsCharacterReference: true,
    supportsAudio: false,
    freeQuotaNote: 'Paid API credits required; free web-UI trial credits are separate from API quotas.',
    estimatedCostPerSecondUsd: null,
  }),
  createPaidProviderAdapter({
    providerId: 'luma-api',
    displayName: 'Luma Dream Machine API',
    modelName: 'ray-2',
    envVars: ['LUMA_API_KEY'],
    maxClipDurationSeconds: 9,
    supportedResolutions: ['720p', '1080p'],
    supportsCharacterReference: true,
    supportsAudio: false,
    freeQuotaNote: 'Paid API billing required; verify current quota directly with Luma.',
    estimatedCostPerSecondUsd: null,
  }),
  createPaidProviderAdapter({
    providerId: 'pika-api',
    displayName: 'Pika API (Third-party / Partner)',
    modelName: 'pika-v2',
    envVars: ['PIKA_API_KEY'],
    maxClipDurationSeconds: 5,
    supportedResolutions: ['720p', '1080p'],
    supportsCharacterReference: false,
    supportsAudio: false,
    freeQuotaNote: 'No guaranteed free production API quota; check partner pricing before enabling.',
    estimatedCostPerSecondUsd: null,
  }),
];

export function getCinematicProvider(providerId: CinematicProviderId): CinematicProviderAdapter | undefined {
  return CINEMATIC_PROVIDERS.find((p) => p.providerId === providerId);
}

export function listCinematicCapabilities(settings: {
  paidApiCallsEnabled: boolean;
  freeFirstOnly: boolean;
}): CinematicCapabilityReport[] {
  return CINEMATIC_PROVIDERS.map((p) => p.getCapability(settings));
}
