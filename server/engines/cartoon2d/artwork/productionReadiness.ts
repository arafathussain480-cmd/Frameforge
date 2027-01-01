import { ALL_MOUTH_VISEMES, CHARACTER_BODY_PARTS } from '../rigs/rig-v2/characterRigSchema.ts';
import type { EpisodeManifest } from '../types.ts';
import type { CloudflareLeonardoConfigStatus } from './leonardoArtworkProvider.ts';
import type { SogniKreaConfigStatus } from './sogniKreaProvider.ts';
import type { SogniSparkMonthlyStatus } from './sogniSparkBudget.ts';
import type { WorkersAiDailyNeuronStatus } from '../../images/workersAiNeuronBudget.ts';

export type ReadinessBlockerCategory =
  | 'characters'
  | 'expressions_visemes'
  | 'props'
  | 'environments'
  | 'animals'
  | 'quota'
  | 'policy';

export interface ReadinessBlocker {
  category: ReadinessBlockerCategory;
  code: string;
  message: string;
  affectedIds: string[];
}

export const ALL_CHARACTER_EXPRESSIONS = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'surprised',
  'afraid',
  'confused',
  'excited',
  'thinking',
] as const;

export interface CartoonProductionReadinessReport {
  readyForStrictRasterRender: boolean;
  strictModeEnabled: boolean;
  defaultRigVersion: 'synfig-rig-v1' | 'synfig-rig-v2';
  requiredCounts: {
    characters: number;
    bodyPartsPerCharacter: number;
    expressionsPerCharacter: number;
    visemesPerCharacter: number;
    scenes: number;
    props: number;
    animals: number;
  };
  providers: {
    cloudflareLeonardo: {
      eligibleForOpaqueEnvironments: boolean;
      supportsTransparency: false;
      supportsReferenceConditioning: false;
      blockedReason: string | null;
    };
    geminiImage: {
      eligible: false;
      blockedReason: string;
    };
    fluxCartoon: {
      enabled: false;
      blockedReason: string;
    };
    sogniKreaTurbo?: {
      eligibleForOpaqueEnvironments: boolean;
      eligibleForConceptAndReferenceEdits: boolean;
      supportsTransparency: false;
      supportsReferenceConditioning: true;
      blockedReason: string | null;
    };
  };
  neuronBudget: {
    hardFreeLimitNeurons: number;
    effectiveDailyLimitNeurons: number;
    reportedNeuronsUsed: number;
    estimatedUnreportedNeurons: number;
    totalAccountedNeurons: number;
    remainingNeurons: number;
    usageIsFullyConfirmed: boolean;
  } | null;
  sparkBudget?: {
    monthUtc: string;
    resetsAtMonthlyUtc: string;
    hardFreeMonthlyLimitSpark: number;
    effectiveMonthlyLimitSpark: number;
    monthlyAccountedSpark: number;
    remainingMonthlySpark: number;
    pausedQuotaExhausted: boolean;
  } | null;
  blockers: ReadinessBlocker[];
  warnings: string[];
}

export interface EvaluateReadinessOptions {
  strictModeEnabled?: boolean;
  cloudflareLeonardoConfig?: CloudflareLeonardoConfigStatus | null;
  sogniKreaConfig?: SogniKreaConfigStatus | null;
  neuronBudgetStatus?: WorkersAiDailyNeuronStatus | null;
  sogniBudgetStatus?: SogniSparkMonthlyStatus | null;
  cachedCharacterIds?: Set<string>;
  cachedPropIds?: Set<string>;
}

/**
 * Pure zero-cost pre-flight readiness gate for strict 2D cartoon production.
 * Makes ZERO network or provider calls so no Cloudflare Neurons are ever spent
 * on an episode that is guaranteed to fail closed on missing character/prop/animal assets.
 */
export function evaluateCartoonProductionReadiness(
  episode: EpisodeManifest,
  options: EvaluateReadinessOptions = {},
): CartoonProductionReadinessReport {
  const strictModeEnabled =
    options.strictModeEnabled ??
    (process.env.REQUIRE_AI_RASTER_ARTWORK === 'true');

  const characters = episode.characters ?? [];
  const scenes = episode.scenes ?? [];
  const animals = episode.animals ?? [];
  const props = scenes.flatMap((scene) =>
    (scene.environmentSpec?.props ?? []).map((prop) => ({ sceneId: scene.id, propId: prop.id })),
  );

  const cf = options.cloudflareLeonardoConfig ?? null;
  const sogni = options.sogniKreaConfig ?? null;
  const cachedChars = options.cachedCharacterIds ?? new Set<string>();
  const cachedProps = options.cachedPropIds ?? new Set<string>();
  const budget = options.neuronBudgetStatus ?? null;
  const sparkBudget = options.sogniBudgetStatus ?? null;

  const blockers: ReadinessBlocker[] = [];
  const warnings: string[] = [];

  let cfBlockedReason: string | null = null;
  if (!cf) {
    cfBlockedReason = 'Cloudflare Workers AI Leonardo adapter not attached.';
  } else if (cf.paidPlanBlocked) {
    cfBlockedReason = 'Blocked: paid/overage flags are forbidden under the $0 policy.';
  } else if (!cf.enabled) {
    cfBlockedReason = 'Disabled: set CLOUDFLARE_AI_ENABLE=true after confirming Workers Free hard-stop.';
  } else if (!cf.zeroCostConfirmed) {
    cfBlockedReason = 'Unconfirmed: set CLOUDFLARE_AI_ZERO_COST_CONFIRMED=true after verifying Free plan.';
  } else if (!cf.configured) {
    cfBlockedReason = `Missing credentials: ${cf.missingEnvVars.join(', ')}.`;
  } else if (budget && budget.remainingNeurons <= 0) {
    cfBlockedReason = `Daily free quota exhausted (${budget.totalAccountedNeurons}/${budget.effectiveDailyLimitNeurons} Neurons accounted).`;
  }

  let sogniBlockedReason: string | null = null;
  if (!sogni) {
    sogniBlockedReason = 'Sogni Krea 2 Turbo adapter not attached.';
  } else if (sogni.paidSparkBlocked) {
    sogniBlockedReason = 'Blocked: paid Spark/subscription flags are forbidden under $0 policy.';
  } else if (!sogni.enabled) {
    sogniBlockedReason = 'Disabled: set SOGNI_ENABLE=true after verifying Monthly Boost free Spark eligibility.';
  } else if (!sogni.zeroCostConfirmed) {
    sogniBlockedReason = 'Unconfirmed: set SOGNI_ZERO_COST_CONFIRMED=true after verifying free-credit-only mode.';
  } else if (!sogni.configured) {
    sogniBlockedReason = `Missing credentials: ${sogni.missingEnvVars.join(', ')}.`;
  } else if (sparkBudget?.accountSnapshot?.requiresPaymentVerification && !sogni.paymentMethodExempt) {
    sogniBlockedReason =
      sparkBudget.accountSnapshot.blockingReason ??
      'Sogni web account requires payment verification unless exempt (SOGNI_PAYMENT_METHOD_EXEMPT=true).';
  } else if (sparkBudget && (sparkBudget.pausedQuotaExhausted || sparkBudget.remainingMonthlySpark <= 0)) {
    sogniBlockedReason = `Monthly free Spark exhausted (${sparkBudget.monthlyAccountedSpark}/${sparkBudget.effectiveMonthlyLimitSpark} Spark; resets ${sparkBudget.resetsAtMonthlyUtc}).`;
  }

  const cfEligible = Boolean(cf?.eligibleForLiveGeneration && !cfBlockedReason);
  const sogniEligible = Boolean(sogni?.eligibleForLiveGeneration && !sogniBlockedReason);

  const uncachedCharacterIds = characters
    .map((c) => c.id)
    .filter((id) => !cachedChars.has(id));
  const uncachedPropIds = props
    .map((p) => `${p.sceneId}:${p.propId}`)
    .filter((_, idx) => !cachedProps.has(props[idx].propId));

  if (strictModeEnabled) {
    if (uncachedCharacterIds.length > 0) {
      blockers.push({
        category: 'characters',
        code: 'transparent_reference_character_provider_unavailable',
        message:
          'No eligible $0, no-GPU provider supports transparent cutout + reference-conditioned character generation. Supply verified transparent PNG character packs via manualCharacterPackImporter. Cloudflare Leonardo and Sogni Krea 2 Turbo output opaque raster images only.',
        affectedIds: uncachedCharacterIds,
      });
      blockers.push({
        category: 'expressions_visemes',
        code: 'viseme_expression_raster_provider_unavailable',
        message: `Strict mode requires identity-consistent raster expressions and all ${ALL_MOUTH_VISEMES.length} mouth visemes (${ALL_MOUTH_VISEMES.join(', ')}). Refusing SVG fallback.`,
        affectedIds: uncachedCharacterIds,
      });
    }

    if (uncachedPropIds.length > 0) {
      blockers.push({
        category: 'props',
        code: 'transparent_prop_provider_unavailable',
        message:
          'No eligible $0, no-GPU provider supplies transparent PNG prop cutouts. Import verified transparent PNG props; refusing SVG prop placeholders and stopping before spending Neurons or Spark on backgrounds.',
        affectedIds: uncachedPropIds,
      });
    }

    if (animals.length > 0) {
      blockers.push({
        category: 'animals',
        code: 'strict_raster_animal_provider_unavailable',
        message:
          'Strict raster mode refuses procedural SVG animal packs; no eligible $0 AI raster animal rig provider is configured.',
        affectedIds: animals.map((a) => a.id),
      });
    }

    if (scenes.length > 0 && !cfEligible && !sogniEligible) {
      blockers.push({
        category: 'environments',
        code: 'environment_raster_provider_unavailable',
        message:
          cfBlockedReason ??
          sogniBlockedReason ??
          'No eligible AI raster provider is configured for environment backgrounds.',
        affectedIds: scenes.map((s) => s.id),
      });
    }

    if (budget && budget.paidPlanBlocked) {
      blockers.push({
        category: 'policy',
        code: 'paid_plan_forbidden',
        message:
          'CLOUDFLARE_AI_PAID_PLAN / CLOUDFLARE_AI_ALLOW_OVERAGE must remain disabled under the strict $0 policy.',
        affectedIds: [],
      });
    }
  }

  if (budget && !budget.usageIsFullyConfirmed) {
    warnings.push(
      'Cloudflare Workers AI usage includes estimated unreported Neurons (inline usage omitted on binary responses); estimates are counted conservatively toward the 10,000 Neurons/day cap and are NOT confirmed usage.',
    );
  }

  return {
    readyForStrictRasterRender: blockers.length === 0,
    strictModeEnabled,
    defaultRigVersion:
      process.env.FRAMEFORGE_ENABLE_RIG_V2 === 'true' ? 'synfig-rig-v2' : 'synfig-rig-v1',
    requiredCounts: {
      characters: characters.length,
      bodyPartsPerCharacter: CHARACTER_BODY_PARTS.length,
      expressionsPerCharacter: ALL_CHARACTER_EXPRESSIONS.length,
      visemesPerCharacter: ALL_MOUTH_VISEMES.length,
      scenes: scenes.length,
      props: props.length,
      animals: animals.length,
    },
    providers: {
      cloudflareLeonardo: {
        eligibleForOpaqueEnvironments: cfEligible,
        supportsTransparency: false,
        supportsReferenceConditioning: false,
        blockedReason: cfBlockedReason,
      },
      geminiImage: {
        eligible: false,
        blockedReason:
          'Blocked by $0 policy: gemini-3.1-flash-lite-image requires a paid API key.',
      },
      fluxCartoon: {
        enabled: false,
        blockedReason: 'FLUX is explicitly disabled for 2D cartoon artwork.',
      },
      ...(sogni
        ? {
            sogniKreaTurbo: {
              eligibleForOpaqueEnvironments: sogniEligible,
              eligibleForConceptAndReferenceEdits: sogniEligible,
              supportsTransparency: false as const,
              supportsReferenceConditioning: true as const,
              blockedReason: sogniBlockedReason,
            },
          }
        : {}),
    },
    neuronBudget: budget
      ? {
          hardFreeLimitNeurons: budget.hardFreeLimitNeurons,
          effectiveDailyLimitNeurons: budget.effectiveDailyLimitNeurons,
          reportedNeuronsUsed: budget.reportedNeuronsUsed,
          estimatedUnreportedNeurons: budget.estimatedUnreportedNeurons,
          totalAccountedNeurons: budget.totalAccountedNeurons,
          remainingNeurons: budget.remainingNeurons,
          usageIsFullyConfirmed: budget.usageIsFullyConfirmed,
        }
      : null,
    ...(sparkBudget
      ? {
          sparkBudget: {
            monthUtc: sparkBudget.monthUtc,
            resetsAtMonthlyUtc: sparkBudget.resetsAtMonthlyUtc,
            hardFreeMonthlyLimitSpark: sparkBudget.hardFreeMonthlyLimitSpark,
            effectiveMonthlyLimitSpark: sparkBudget.effectiveMonthlyLimitSpark,
            monthlyAccountedSpark: sparkBudget.monthlyAccountedSpark,
            remainingMonthlySpark: sparkBudget.remainingMonthlySpark,
            pausedQuotaExhausted: sparkBudget.pausedQuotaExhausted,
          },
        }
      : {}),
    blockers,
    warnings,
  };
}
