import type { WorkersAiDailyNeuronStatus } from '../../images/workersAiNeuronBudget.ts';
import {
  CloudflareLeonardoArtworkProvider,
  type CloudflareLeonardoConfigStatus,
} from './leonardoArtworkProvider.ts';
import {
  SenseNovaArtworkProvider,
  type SenseNovaConfiguration,
} from './sensenovaArtworkProvider.ts';

import {
  SogniKreaArtworkProvider,
  SOGNI_KREA_COMMERCIAL_LICENSE_NOTICE,
  SOGNI_KREA_TURBO_MODEL_ID,
  type SogniKreaConfigStatus,
} from './sogniKreaProvider.ts';
import type { SogniSparkMonthlyStatus } from './sogniSparkBudget.ts';

export type AuditedArtworkProviderId =
  | 'sogni-krea-2-turbo'
  | 'cloudflare-leonardo-phoenix'
  | 'cloudflare-leonardo-lucid'
  | 'sensenova-u1.6-lite'
  | 'ai-horde'
  | 'pollinations'
  | 'qwen-image'
  | 'flux-2-klein-4b'
  | 'gemini-3.1-flash-lite-image';

export type SupportLevel = boolean | 'unwired' | 'model_dependent' | 'worker_dependent';

export interface ProviderCapabilitySpec {
  providerId: AuditedArtworkProviderId;
  displayName: string;
  modelId: string;
  implementedInRepo: boolean;
  repoModulePath: string | null;
  capabilities: {
    textToImage: boolean;
    referenceConditioning: SupportLevel;
    imageToImage: SupportLevel;
    transparentPngAlpha: boolean;
    multiViewConsistency: SupportLevel;
    expressionConsistency: SupportLevel;
    characterIdentityConsistency: SupportLevel;
  };
  commercialUse: {
    status: 'allowed' | 'model_or_worker_dependent' | 'watermarked_beta_or_paid_required' | 'paid_tier_only';
    summary: string;
  };
  zeroCostPolicy: {
    hasRecurringFreeAllowance: boolean;
    freeQuotaSummary: string;
    requiresPaidFallbackOrCredits: boolean;
    requiresLocalOrCustomGpu: boolean;
    forbiddenForCartoonArtwork: boolean;
    blockedByZeroCostPolicy: boolean;
  };
  auditNotes: string;
}

export interface AuditedProviderRuntimeStatus extends ProviderCapabilitySpec {
  runtime: {
    configured: boolean;
    enabled: boolean;
    zeroCostConfirmed: boolean;
    eligibleForOpaqueEnvironments: boolean;
    eligibleForTransparentCharacterPack: boolean;
    blockingReasons: string[];
  };
}

export interface CharacterArtworkProviderAuditReport {
  checkedAt: string;
  eligibleCharacterPackProviderId: AuditedArtworkProviderId | null;
  eligibleEnvironmentProviderId: AuditedArtworkProviderId | null;
  strictCharacterRequirements: {
    requiresTextToImage: true;
    requiresReferenceConditioning: true;
    requiresTransparentPngAlpha: true;
    requiresIdentityConsistency: true;
    requiresZeroCost: true;
    forbidsGpuWorkers: true;
    forbidsFluxForCartoon: true;
  };
  providers: AuditedProviderRuntimeStatus[];
  summaryBlockers: string[];
}

export const AUDITED_PROVIDER_CAPABILITIES: readonly ProviderCapabilitySpec[] = [
  {
    providerId: 'sogni-krea-2-turbo',
    displayName: 'Sogni Supernet — Krea 2 Turbo',
    modelId: SOGNI_KREA_TURBO_MODEL_ID,
    implementedInRepo: true,
    repoModulePath: 'server/engines/cartoon2d/artwork/sogniKreaProvider.ts',
    capabilities: {
      textToImage: true,
      referenceConditioning: true,
      imageToImage: true,
      transparentPngAlpha: false,
      multiViewConsistency: false,
      expressionConsistency: false,
      characterIdentityConsistency: false,
    },
    commercialUse: {
      status: 'allowed',
      summary: SOGNI_KREA_COMMERCIAL_LICENSE_NOTICE,
    },
    zeroCostPolicy: {
      hasRecurringFreeAllowance: true,
      freeQuotaSummary:
        'Sogni Monthly Boost grants up to 400 free Spark/month (claimed when balance < 800; resets UTC monthly). Paid Spark, Unlimited subscriptions, auto top-up, and paid fallback are strictly blocked ($0 max spend). Web accounts require payment verification unless exempt.',
      requiresPaidFallbackOrCredits: false,
      requiresLocalOrCustomGpu: false,
      forbiddenForCartoonArtwork: false,
      blockedByZeroCostPolicy: false,
    },
    auditNotes:
      'Integrated via @sogni-ai/sogni-client + Sogni REST. Supports fast text-to-image and single startingImage img2img concept/reference edits at 8 default steps, plus opaque environment scenes and thumbnails. Does NOT output native transparent RGBA PNG cutouts and does NOT guarantee 26-part/multi-view/expression rig lock without verified cutout tools.',
  },
  {
    providerId: 'cloudflare-leonardo-phoenix',
    displayName: 'Cloudflare Workers AI — Leonardo Phoenix 1.0',
    modelId: '@cf/leonardo/phoenix-1.0',
    implementedInRepo: true,
    repoModulePath: 'server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts',
    capabilities: {
      textToImage: true,
      referenceConditioning: false,
      imageToImage: false,
      transparentPngAlpha: false,
      multiViewConsistency: false,
      expressionConsistency: false,
      characterIdentityConsistency: false,
    },
    commercialUse: {
      status: 'allowed',
      summary: 'Cloudflare Workers AI REST output is usable for production scenes; opaque backgrounds only.',
    },
    zeroCostPolicy: {
      hasRecurringFreeAllowance: true,
      freeQuotaSummary: 'Shares 10,000 Neurons/day Workers AI Free allowance (~530 Neurons per 512x512 tile + 10/step; resets 00:00 UTC).',
      requiresPaidFallbackOrCredits: false,
      requiresLocalOrCustomGpu: false,
      forbiddenForCartoonArtwork: false,
      blockedByZeroCostPolicy: false,
    },
    auditNotes:
      'Implemented and hard-budgeted via WorkersAiNeuronBudget. Valid ONLY for opaque environment backgrounds; lacks input reference image, img2img, identity lock, and native RGBA transparency.',
  },
  {
    providerId: 'cloudflare-leonardo-lucid',
    displayName: 'Cloudflare Workers AI — Leonardo Lucid Origin',
    modelId: '@cf/leonardo/lucid-origin',
    implementedInRepo: true,
    repoModulePath: 'server/engines/cartoon2d/artwork/leonardoArtworkProvider.ts',
    capabilities: {
      textToImage: true,
      referenceConditioning: false,
      imageToImage: false,
      transparentPngAlpha: false,
      multiViewConsistency: false,
      expressionConsistency: false,
      characterIdentityConsistency: false,
    },
    commercialUse: {
      status: 'allowed',
      summary: 'Cloudflare Workers AI REST output is usable for production scenes; opaque backgrounds only.',
    },
    zeroCostPolicy: {
      hasRecurringFreeAllowance: true,
      freeQuotaSummary: 'Shares 10,000 Neurons/day Workers AI Free allowance (~636 Neurons per 512x512 tile + 12/step; resets 00:00 UTC).',
      requiresPaidFallbackOrCredits: false,
      requiresLocalOrCustomGpu: false,
      forbiddenForCartoonArtwork: false,
      blockedByZeroCostPolicy: false,
    },
    auditNotes:
      'Implemented and hard-budgeted via WorkersAiNeuronBudget. Supports text-to-image only (no reference conditioning, img2img, or transparent RGBA PNG output).',
  },
  {
    providerId: 'sensenova-u1.6-lite',
    displayName: 'SenseNova U1.6 Lite',
    modelId: 'sensenova-u1.6-lite',
    implementedInRepo: true,
    repoModulePath: 'server/engines/cartoon2d/artwork/sensenovaArtworkProvider.ts',
    capabilities: {
      textToImage: true,
      referenceConditioning: 'unwired',
      imageToImage: 'unwired',
      transparentPngAlpha: false,
      multiViewConsistency: 'unwired',
      expressionConsistency: 'unwired',
      characterIdentityConsistency: 'unwired',
    },
    commercialUse: {
      status: 'watermarked_beta_or_paid_required',
      summary: 'Open weights are Apache 2.0, but hosted SenseNova API Token Plan free beta outputs default to watermarked/rate-limited access and require account model verification.',
    },
    zeroCostPolicy: {
      hasRecurringFreeAllowance: false,
      freeQuotaSummary: 'Hosted public beta was listed at $0 during preview, but model access on user credentials previously failed with HTTP 404 and paid tiers are planned.',
      requiresPaidFallbackOrCredits: false,
      requiresLocalOrCustomGpu: false,
      forbiddenForCartoonArtwork: false,
      blockedByZeroCostPolicy: false,
    },
    auditNotes:
      'Text-to-image (/v1/images/generations) is implemented and gated off by default. Upstream /v1/images/edits exists in SenseNova-U1.6 specs, NOT wired or live-verified in repo, and does NOT output native transparent RGBA PNG cutouts.',
  },
  {
    providerId: 'ai-horde',
    displayName: 'AI Horde (Stable Horde)',
    modelId: 'stable-horde-community',
    implementedInRepo: false,
    repoModulePath: null,
    capabilities: {
      textToImage: true,
      referenceConditioning: 'worker_dependent',
      imageToImage: true,
      transparentPngAlpha: false,
      multiViewConsistency: false,
      expressionConsistency: false,
      characterIdentityConsistency: false,
    },
    commercialUse: {
      status: 'model_or_worker_dependent',
      summary: 'Crowdsourced volunteer workers run heterogeneous checkpoints (including non-commercial checkpoints and FLUX workers) with unpredictable licensing and privacy.',
    },
    zeroCostPolicy: {
      hasRecurringFreeAllowance: true,
      freeQuotaSummary: 'Free volunteer GPU queue (faster with free Kudos); only referenced as env vars in unimplemented .github/workflows/four-model-artwork-comparison.yml.',
      requiresPaidFallbackOrCredits: false,
      requiresLocalOrCustomGpu: false,
      forbiddenForCartoonArtwork: false,
      blockedByZeroCostPolicy: false,
    },
    auditNotes:
      'Not implemented in server code. Outputs WebP/PNG RGB without guaranteed alpha cutouts, non-deterministic across volunteer nodes, and cannot enforce non-FLUX / commercial checkpoint licensing reliably.',
  },
  {
    providerId: 'pollinations',
    displayName: 'Pollinations.ai',
    modelId: 'pollinations-image',
    implementedInRepo: false,
    repoModulePath: null,
    capabilities: {
      textToImage: true,
      referenceConditioning: 'model_dependent',
      imageToImage: 'model_dependent',
      transparentPngAlpha: false,
      multiViewConsistency: false,
      expressionConsistency: false,
      characterIdentityConsistency: false,
    },
    commercialUse: {
      status: 'model_or_worker_dependent',
      summary: 'Aggregator routes default requests through FLUX unless pinned and blends free/credit-billed models without fixed SLA or transparent cutout guarantees.',
    },
    zeroCostPolicy: {
      hasRecurringFreeAllowance: false,
      freeQuotaSummary: 'Rate-limited anonymous free endpoint coexists with enter.pollinations.ai Pollen credits; not integrated in repo.',
      requiresPaidFallbackOrCredits: false,
      requiresLocalOrCustomGpu: false,
      forbiddenForCartoonArtwork: false,
      blockedByZeroCostPolicy: false,
    },
    auditNotes:
      'Zero code or config exists in FrameForge. Default routing uses FLUX (prohibited for cartoon artwork) and returns opaque RGB raster images without native alpha channels.',
  },
  {
    providerId: 'qwen-image',
    displayName: 'Qwen Image (Alibaba DashScope / ModelScope)',
    modelId: 'qwen-image',
    implementedInRepo: false,
    repoModulePath: null,
    capabilities: {
      textToImage: true,
      referenceConditioning: 'model_dependent',
      imageToImage: 'model_dependent',
      transparentPngAlpha: false,
      multiViewConsistency: 'model_dependent',
      expressionConsistency: 'model_dependent',
      characterIdentityConsistency: 'model_dependent',
    },
    commercialUse: {
      status: 'paid_tier_only',
      summary: 'Hosted DashScope Qwen-Image APIs use one-time free trial quotas then PAYG billing; open weights on ModelScope/HuggingFace require GPU hosting.',
    },
    zeroCostPolicy: {
      hasRecurringFreeAllowance: false,
      freeQuotaSummary: 'No recurring $0 serverless API in Cloudflare Workers AI (Cloudflare hosts Qwen text/VL models only) or FrameForge; DashScope trial expires to PAYG.',
      requiresPaidFallbackOrCredits: true,
      requiresLocalOrCustomGpu: true,
      forbiddenForCartoonArtwork: false,
      blockedByZeroCostPolicy: true,
    },
    auditNotes:
      'Not integrated in FrameForge (only a substring match inside SENSENOVA_CHAT_MODEL_PATTERN). Blocked under strict $0 / no-GPU / no-trial-promo policy.',
  },
  {
    providerId: 'flux-2-klein-4b',
    displayName: 'Cloudflare Workers AI — FLUX 2 Klein 4B',
    modelId: '@cf/black-forest-labs/flux-2-klein-4b',
    implementedInRepo: true,
    repoModulePath: 'server/engines/images/fluxProvider.ts',
    capabilities: {
      textToImage: true,
      referenceConditioning: true,
      imageToImage: true,
      transparentPngAlpha: false,
      multiViewConsistency: 'model_dependent',
      expressionConsistency: 'model_dependent',
      characterIdentityConsistency: 'model_dependent',
    },
    commercialUse: {
      status: 'allowed',
      summary: 'Explicitly FORBIDDEN for 2D cartoon artwork under FrameForge policy rules.',
    },
    zeroCostPolicy: {
      hasRecurringFreeAllowance: true,
      freeQuotaSummary: 'Shares 10,000 Neurons/day Workers AI allocation, but explicitly prohibited for 2D cartoon artwork.',
      requiresPaidFallbackOrCredits: false,
      requiresLocalOrCustomGpu: false,
      forbiddenForCartoonArtwork: true,
      blockedByZeroCostPolicy: false,
    },
    auditNotes:
      'Preserved strictly for non-cartoon features if enabled; permanently blocked for cartoon character, expression, viseme, prop, and scene artwork.',
  },
  {
    providerId: 'gemini-3.1-flash-lite-image',
    displayName: 'Google Gemini Image (gemini-3.1-flash-lite-image)',
    modelId: 'gemini-3.1-flash-lite-image',
    implementedInRepo: true,
    repoModulePath: 'server/engines/cartoon2d/artwork/geminiArtworkProvider.ts',
    capabilities: {
      textToImage: true,
      referenceConditioning: true,
      imageToImage: true,
      transparentPngAlpha: false,
      multiViewConsistency: 'model_dependent',
      expressionConsistency: 'model_dependent',
      characterIdentityConsistency: 'model_dependent',
    },
    commercialUse: {
      status: 'paid_tier_only',
      summary: 'Requires paid API billing; blocked by FrameForge $0 policy.',
    },
    zeroCostPolicy: {
      hasRecurringFreeAllowance: false,
      freeQuotaSummary: 'Zero recurring $0 quota for gemini-3.1-flash-lite-image.',
      requiresPaidFallbackOrCredits: true,
      requiresLocalOrCustomGpu: false,
      forbiddenForCartoonArtwork: false,
      blockedByZeroCostPolicy: true,
    },
    auditNotes: 'Explicitly stubbed to throw under $0 policy.',
  },
] as const;

function hasBoolEnv(env: NodeJS.ProcessEnv, key: string): boolean {
  return /^(1|true|yes)$/i.test((env[key] ?? '').trim());
}

export function auditCharacterArtworkProviders(options: {
  env?: NodeJS.ProcessEnv;
  sogniKreaConfig?: SogniKreaConfigStatus | null;
  sogniBudgetStatus?: SogniSparkMonthlyStatus | null;
  cloudflareLeonardoConfig?: CloudflareLeonardoConfigStatus | null;
  senseNovaConfig?: SenseNovaConfiguration | null;
  neuronBudgetStatus?: WorkersAiDailyNeuronStatus | null;
} = {}): CharacterArtworkProviderAuditReport {
  const env = options.env ?? process.env;
  const sogniConfig =
    options.sogniKreaConfig ??
    new SogniKreaArtworkProvider({ env }).getConfiguration();
  const sogniBudget = options.sogniBudgetStatus ?? null;
  const cfConfig =
    options.cloudflareLeonardoConfig ??
    new CloudflareLeonardoArtworkProvider({ env }).getConfiguration();
  const snConfig =
    options.senseNovaConfig ??
    new SenseNovaArtworkProvider({ env }).getConfiguration();
  const neuronBudget = options.neuronBudgetStatus ?? null;

  const evaluateCloudflareLeonardo = (spec: ProviderCapabilitySpec): AuditedProviderRuntimeStatus => {
    const reasons: string[] = [];
    if (cfConfig.paidPlanBlocked) {
      reasons.push('CLOUDFLARE_AI_PAID_PLAN or CLOUDFLARE_AI_ALLOW_OVERAGE is enabled (forbidden under $0 policy).');
    }
    if (!cfConfig.enabled) reasons.push('CLOUDFLARE_AI_ENABLE is not true.');
    if (!cfConfig.zeroCostConfirmed) reasons.push('CLOUDFLARE_AI_ZERO_COST_CONFIRMED is not true.');
    if (!cfConfig.configured) reasons.push(`Missing Cloudflare credentials: ${cfConfig.missingEnvVars.join(', ')}.`);
    if (neuronBudget && neuronBudget.remainingNeurons <= 0) {
      reasons.push(`Workers AI daily free limit reached (${neuronBudget.totalAccountedNeurons}/${neuronBudget.effectiveDailyLimitNeurons} Neurons).`);
    }

    const envEligible = reasons.length === 0 && cfConfig.eligibleForLiveGeneration;
    const charReasons = [
      ...reasons,
      'Does NOT support reference-image conditioning (cannot lock character identity across parts, views, expressions, or visemes).',
      'Does NOT support native transparent PNG alpha cutouts (outputs opaque raster pixels only).',
    ];

    return {
      ...spec,
      runtime: {
        configured: cfConfig.configured,
        enabled: cfConfig.enabled,
        zeroCostConfirmed: cfConfig.zeroCostConfirmed,
        eligibleForOpaqueEnvironments: envEligible,
        eligibleForTransparentCharacterPack: false,
        blockingReasons: charReasons,
      },
    };
  };

  const providers: AuditedProviderRuntimeStatus[] = AUDITED_PROVIDER_CAPABILITIES.map((spec) => {
    if (spec.providerId === 'sogni-krea-2-turbo') {
      const reasons: string[] = [];
      if (sogniConfig.paidSparkBlocked) {
        reasons.push('Paid Spark, Unlimited subscription, auto top-up, or maxSpendUsd > 0 flags are forbidden under $0 policy.');
      }
      if (!sogniConfig.enabled) reasons.push('SOGNI_ENABLE is not true.');
      if (!sogniConfig.zeroCostConfirmed) reasons.push('SOGNI_ZERO_COST_CONFIRMED is not true.');
      if (!sogniConfig.configured) reasons.push('Missing SOGNI_API_KEY.');
      if (sogniBudget) {
        if (sogniBudget.accountSnapshot?.requiresPaymentVerification && !sogniConfig.paymentMethodExempt) {
          reasons.push(
            sogniBudget.accountSnapshot.blockingReason ??
              'Sogni web account requires verified payment method eligibility unless exempt.',
          );
        }
        if (sogniBudget.pausedQuotaExhausted || sogniBudget.remainingMonthlySpark <= 0) {
          reasons.push(
            `Sogni free monthly Spark quota exhausted (${sogniBudget.monthlyAccountedSpark}/${sogniBudget.effectiveMonthlyLimitSpark} Spark accounted; resets ${sogniBudget.resetsAtMonthlyUtc}).`,
          );
        }
      }
      const envEligible = reasons.length === 0 && sogniConfig.eligibleForLiveGeneration;
      return {
        ...spec,
        runtime: {
          configured: sogniConfig.configured,
          enabled: sogniConfig.enabled,
          zeroCostConfirmed: sogniConfig.zeroCostConfirmed,
          eligibleForOpaqueEnvironments: envEligible,
          eligibleForTransparentCharacterPack: false,
          blockingReasons: [
            ...reasons,
            'Supports text-to-image and single startingImage img2img concept/reference edits, NOT native transparent RGBA PNG cutouts or deterministic multi-view/expression/26-part rig packs.',
          ],
        },
      };
    }

    if (spec.providerId === 'cloudflare-leonardo-phoenix' || spec.providerId === 'cloudflare-leonardo-lucid') {
      return evaluateCloudflareLeonardo(spec);
    }

    if (spec.providerId === 'sensenova-u1.6-lite') {
      const reasons: string[] = [];
      if (!snConfig.enabled) reasons.push('SENSENOVA_ENABLE is not true.');
      if (!snConfig.zeroCostConfirmed) reasons.push('SENSENOVA_ZERO_COST_CONFIRMED is not true.');
      const snKeyMissing = snConfig.missingEnvVars.filter(
        (v) => !v.startsWith('SENSENOVA_ENABLE') && !v.startsWith('SENSENOVA_ZERO_COST_CONFIRMED'),
      );
      if (!snConfig.configured && snKeyMissing.length > 0) {
        reasons.push(`Missing SenseNova config/key: ${snKeyMissing.join(', ')}.`);
      }
      if (snConfig.configError) reasons.push(snConfig.configError);
      reasons.push('Reference-image conditioning (/images/edits) and live account model availability (GET /models) are not verified.');
      reasons.push('Does NOT natively generate transparent RGBA PNG cutouts.');
      return {
        ...spec,
        runtime: {
          configured: snConfig.configured,
          enabled: snConfig.enabled,
          zeroCostConfirmed: snConfig.zeroCostConfirmed,
          eligibleForOpaqueEnvironments: false,
          eligibleForTransparentCharacterPack: false,
          blockingReasons: reasons,
        },
      };
    }

    if (spec.providerId === 'ai-horde') {
      const configured = Boolean((env.AI_HORDE_API_KEY ?? '').trim());
      const enabled = hasBoolEnv(env, 'AI_HORDE_ENABLE');
      return {
        ...spec,
        runtime: {
          configured,
          enabled,
          zeroCostConfirmed: enabled,
          eligibleForOpaqueEnvironments: false,
          eligibleForTransparentCharacterPack: false,
          blockingReasons: [
            'No AI Horde provider client exists in FrameForge.',
            'Crowdsourced volunteer workers lack deterministic character identity lock, commercial checkpoint guarantees, FLUX exclusion guarantees, and native transparent PNG alpha cutouts.',
          ],
        },
      };
    }

    if (spec.providerId === 'pollinations') {
      return {
        ...spec,
        runtime: {
          configured: false,
          enabled: false,
          zeroCostConfirmed: false,
          eligibleForOpaqueEnvironments: false,
          eligibleForTransparentCharacterPack: false,
          blockingReasons: [
            'No Pollinations provider client exists in FrameForge.',
            'Default routing uses FLUX (forbidden for cartoon artwork), lacks transparent PNG alpha output, and does not guarantee identity consistency across character slots.',
          ],
        },
      };
    }

    if (spec.providerId === 'qwen-image') {
      return {
        ...spec,
        runtime: {
          configured: false,
          enabled: false,
          zeroCostConfirmed: false,
          eligibleForOpaqueEnvironments: false,
          eligibleForTransparentCharacterPack: false,
          blockingReasons: [
            'No Qwen Image integration exists in FrameForge or Cloudflare Workers AI catalog.',
            'Hosted DashScope APIs transition to PAYG after trial credits, and open weights require GPU workers (forbidden under $0 / no-GPU policy).',
          ],
        },
      };
    }

    if (spec.providerId === 'flux-2-klein-4b') {
      const configured = Boolean(
        (env.CLOUDFLARE_WORKER_URL && env.CLOUDFLARE_WORKER_API_KEY) ||
          (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_AI_API_TOKEN),
      );
      return {
        ...spec,
        runtime: {
          configured,
          enabled: false,
          zeroCostConfirmed: false,
          eligibleForOpaqueEnvironments: false,
          eligibleForTransparentCharacterPack: false,
          blockingReasons: [
            'FLUX 2 Klein 4B is explicitly forbidden for 2D cartoon artwork by project rules.',
            'Does NOT produce native transparent RGBA PNG cutouts.',
          ],
        },
      };
    }

    // gemini-3.1-flash-lite-image
    return {
      ...spec,
      runtime: {
        configured: Boolean((env.GEMINI_API_KEY ?? '').trim()),
        enabled: false,
        zeroCostConfirmed: false,
        eligibleForOpaqueEnvironments: false,
        eligibleForTransparentCharacterPack: false,
        blockingReasons: [
          'Blocked by strict $0 policy: gemini-3.1-flash-lite-image requires a paid API key.',
        ],
      },
    };
  });

  const eligibleChar = providers.find((p) => p.runtime.eligibleForTransparentCharacterPack)?.providerId ?? null;
  const eligibleEnv = providers.find((p) => p.runtime.eligibleForOpaqueEnvironments)?.providerId ?? null;

  const summaryBlockers: string[] = [];
  if (!eligibleChar) {
    summaryBlockers.push(
      'No existing $0, no-GPU, non-FLUX provider currently supports reference-conditioned, identity-consistent transparent PNG character generation.',
    );
  }
  if (!eligibleEnv) {
    summaryBlockers.push(
      'No opaque environment raster provider is currently eligible (Cloudflare Workers AI credentials/flags are unconfigured or budget is exhausted).',
    );
  }

  return {
    checkedAt: new Date().toISOString(),
    eligibleCharacterPackProviderId: eligibleChar,
    eligibleEnvironmentProviderId: eligibleEnv,
    strictCharacterRequirements: {
      requiresTextToImage: true,
      requiresReferenceConditioning: true,
      requiresTransparentPngAlpha: true,
      requiresIdentityConsistency: true,
      requiresZeroCost: true,
      forbidsGpuWorkers: true,
      forbidsFluxForCartoon: true,
    },
    providers,
    summaryBlockers,
  };
}
