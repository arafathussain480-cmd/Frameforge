import { defaultQuotaGovernance, type QuotaCategory } from '../images/quotaLedger.ts';
import { isOpenRouterConfigured, resolveOpenRouterModelChain } from './openRouterClient.ts';

export interface FreeChainCandidate<T> {
  id: string;
  label: string;
  provider: string;
  model: string;
  requiresPaidCredits: boolean;
  quotaCategory?: QuotaCategory;
  /** Optional explicit unit count for quota check/recording (defaults to 1). */
  quotaUnits?: number;
  /** If false, candidate is skipped with a clear log reason (e.g. env var unset). */
  available: boolean;
  unavailableReason?: string;
  execute: () => Promise<T>;
}

export interface FreeChainAttemptLog {
  candidateId: string;
  model: string;
  provider: string;
  status: 'succeeded' | 'skipped_unavailable' | 'blocked_paid' | 'blocked_quota' | 'failed';
  reason: string | null;
  switchedTo: string | null;
  timestamp: string;
}

export interface FreeChainResult<T> {
  ok: boolean;
  pausedCleanly: boolean;
  value: T | null;
  selectedModel: string | null;
  selectedProvider: string | null;
  fallbackUsed: boolean;
  attempts: FreeChainAttemptLog[];
  warnings: string[];
  error: string | null;
}

export interface FallbackChainDefinition {
  job:
    | 'story_script'
    | 'thumbnail_direction'
    | 'images'
    | 'thumbnail'
    | 'bangla_voice'
    | 'english_voice'
    | 'realistic_video';
  steps: Array<{
    order: number;
    model: string;
    provider: string;
    free: boolean;
    configured: boolean;
    note: string;
  }>;
  hasMultipleFreeModels: boolean;
  paidModelsBlocked: true;
}

export const DEFAULT_GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_CLOUDFLARE_IMAGE_FALLBACK_MODEL = '@cf/black-forest-labs/flux-1-schnell';

export function resolveGeminiFallbackModel(): string {
  return (process.env.GEMINI_FALLBACK_MODEL ?? '').trim() || DEFAULT_GEMINI_FALLBACK_MODEL;
}

export function resolveCloudflareImageFallbackModel(): string {
  return (process.env.CLOUDFLARE_IMAGE_FALLBACK_MODEL ?? '').trim() || DEFAULT_CLOUDFLARE_IMAGE_FALLBACK_MODEL;
}

/**
 * Reports the honest, live-configured free-tier fallback chain for every job.
 * Note: Cloudflare Workers AI models share ONE 10,000 Neurons/day free budget.
 */
export function describeActiveFreeTierChains(): FallbackChainDefinition[] {
  const secondaryGemini = resolveGeminiFallbackModel();
  const secondaryCfImage = resolveCloudflareImageFallbackModel();
  const hasGeminiKey = Boolean((process.env.GEMINI_API_KEY ?? '').trim());
  const hasCf =
    Boolean((process.env.CLOUDFLARE_WORKER_URL ?? '').trim()) ||
    (Boolean((process.env.CLOUDFLARE_ACCOUNT_ID ?? '').trim()) &&
      Boolean((process.env.CLOUDFLARE_AI_API_TOKEN ?? process.env.CLOUDFLARE_API_TOKEN ?? process.env.CF_AI_API_TOKEN ?? '').trim()));
  const allowGeminiTts = (process.env.ALLOW_GEMINI_TTS_FALLBACK ?? '').trim().toLowerCase() === 'true';

  const geminiSteps: FallbackChainDefinition['steps'] = [
    {
      order: 1,
      model: 'gemini-helium',
      provider: 'google-gemini-api',
      free: true,
      configured: hasGeminiKey,
      note: 'Primary free Gemini text/JSON model (check live RPD in Google AI Studio).',
    },
  ];
  if (secondaryGemini && secondaryGemini !== 'gemini-helium') {
    geminiSteps.push({
      order: 2,
      model: secondaryGemini,
      provider: 'google-gemini-api',
      free: true,
      configured: hasGeminiKey,
      note: 'Secondary Gemini model (separate per-model quota bucket per Google AI Studio docs; verify live free RPD in your project).',
    });
  }
  const hasOpenRouter = isOpenRouterConfigured();
  const openRouterModels = resolveOpenRouterModelChain();
  for (const orModel of openRouterModels) {
    geminiSteps.push({
      order: geminiSteps.length + 1,
      model: orModel,
      provider: 'openrouter-free',
      free: true,
      configured: hasOpenRouter,
      note: 'Verified $0/$0 OpenRouter free-tier fallback (separate openrouter_planning quota bucket; paid routing hard-blocked).',
    });
  }

  const imageSteps: FallbackChainDefinition['steps'] = [
    {
      order: 1,
      model: '@cf/black-forest-labs/flux-2-klein-4b',
      provider: 'cloudflare-workers-ai',
      free: true,
      configured: hasCf,
      note: 'Primary free image model (10,000 Neurons/day shared Workers AI budget).',
    },
  ];
  if (secondaryCfImage && secondaryCfImage !== '@cf/black-forest-labs/flux-2-klein-4b') {
    imageSteps.push({
      order: 2,
      model: secondaryCfImage,
      provider: 'cloudflare-workers-ai',
      free: true,
      configured: hasCf,
      note: 'Secondary free-tier-eligible Workers AI image model (SHARES the same 10,000 Neurons/day budget; helps on single-model errors, not extra neurons).',
    });
  }
  imageSteps.push({
    order: imageSteps.length + 1,
    model: 'local-procedural-svg',
    provider: 'frameforge-local',
    free: true,
    configured: true,
    note: 'Unlimited local fallback for 2D cartoon backgrounds only. Imagen 3 stays hard-blocked.',
  });

  return [
    {
      job: 'story_script',
      steps: geminiSteps,
      hasMultipleFreeModels: geminiSteps.length > 1,
      paidModelsBlocked: true,
    },
    {
      job: 'thumbnail_direction',
      steps: geminiSteps,
      hasMultipleFreeModels: geminiSteps.length > 1,
      paidModelsBlocked: true,
    },
    {
      job: 'images',
      steps: imageSteps,
      hasMultipleFreeModels: Boolean(secondaryCfImage) || true, // includes local procedural 2D fallback
      paidModelsBlocked: true,
    },
    {
      job: 'thumbnail',
      steps: [
        {
          order: 1,
          model: 'local-svg-compositor',
          provider: 'frameforge-local',
          free: true,
          configured: true,
          note: 'Unlimited local compositor using existing scene frame + Noto Sans Bengali/Inter overlay.',
        },
        {
          order: 2,
          model: '@cf/black-forest-labs/flux-2-klein-4b',
          provider: 'cloudflare-workers-ai',
          free: true,
          configured: hasCf,
          note: 'Only called when explicitly requested by the user (useImageModel: true).',
        },
      ],
      hasMultipleFreeModels: true,
      paidModelsBlocked: true,
    },
    {
      job: 'bangla_voice',
      steps: [
        {
          order: 1,
          model: 'Oomni/mithi-v2-flash',
          provider: 'mithi-v2-flash',
          free: true,
          configured: true,
          note: 'Primary Apache-2.0 Bangla TTS (10 voices). Runs on app-server configured Mithi worker.',
        },
        {
          order: 2,
          model: 'Oomni/mithi-tiny',
          provider: 'mithi-tiny',
          free: true,
          configured: true,
          note: 'Secondary Apache-2.0 Bangla TTS (2 voices).',
        },
        ...(allowGeminiTts
          ? [
              {
                order: 3,
                model: 'gemini-3.8-flash-lite-tts',
                provider: 'google-gemini-tts',
                free: true,
                configured: hasGeminiKey,
                note: 'Explicit opt-in emergency backup only (ALLOW_GEMINI_TTS_FALLBACK=true; ~10 RPD free cap).',
              },
            ]
          : []),
      ],
      hasMultipleFreeModels: true,
      paidModelsBlocked: true,
    },
    {
      job: 'english_voice',
      steps: [
        {
          order: 1,
          model: 'Oomni/mithi-tiny',
          provider: 'mithi-tiny',
          free: true,
          configured: true,
          note: 'Primary Apache-2.0 English TTS (2 voices).',
        },
        {
          order: 2,
          model: 'Oomni/mithi-v2-flash',
          provider: 'mithi-v2-flash',
          free: true,
          configured: true,
          note: 'Secondary Apache-2.0 English TTS (10 voices).',
        },
      ],
      hasMultipleFreeModels: true,
      paidModelsBlocked: true,
    },
    {
      job: 'realistic_video',
      steps: [
        {
          order: 1,
          model: 'still_image_cinematic (FLUX + FFmpeg Ken Burns)',
          provider: 'frameforge-local',
          free: true,
          configured: hasCf,
          note: 'Motion style (not real AI video): FLUX keyframes + FFmpeg zoom/pan + Mithi narration + English subtitles. Paid video APIs stay blocked.',
        },
      ],
      hasMultipleFreeModels: false,
      paidModelsBlocked: true,
    },
  ];
}

export function isRateLimitOrQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|quota|rate[ _-]?limit|resource[ _-]?exhausted|too many requests|limit exceeded)\b/i.test(msg);
}

export function isAuthFailureError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(401|403|unauthorized|permission[ _-]?denied|invalid[ _-]?api[ _-]?key|api_key_invalid|forbidden)\b/i.test(msg);
}

export function isDeprecatedModelError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(404|not[ _-]?found|deprecated|model.*not.*exist|no longer supported|retired)\b/i.test(msg);
}

export function isInvalidOutputError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(empty response|no output|malformed json|invalid json|unexpected end of json|unexpected token|schema validation|missing required|unusable)\b/i.test(msg);
}

export function isSwitchableFreeError(err: unknown): boolean {
  if (isAuthFailureError(err)) return false;
  const msg = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : '';
  return (
    isRateLimitOrQuotaError(err) ||
    isDeprecatedModelError(err) ||
    isInvalidOutputError(err) ||
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    /\b(500|502|503|504|overloaded|unavailable|ETIMEDOUT|ECONNRESET|ECONNREFUSED|timeout|timed out|aborted)\b/i.test(msg)
  );
}

/**
 * Executes a free-tier-only fallback chain in strict order.
 * - Never executes any candidate with requiresPaidCredits=true.
 * - Reserves quota BEFORE calling upstream and commits ONLY on success; refunds reservation on failure.
 * - Does not bypass duplicate idempotency hits silently.
 * - Logs every fallback clearly (noting when candidates share the same account/provider quota pool).
 * - Returns pausedCleanly=true when every free candidate is unavailable/exhausted.
 */
export async function runFreeTierChain<T>(params: {
  job: string;
  candidates: FreeChainCandidate<T>[];
  productionRunId?: string | null;
  actorUserId?: string | null;
  idempotencyKeyPrefix?: string | null;
  enforceQuota?: boolean;
  logger?: (message: string) => void;
}): Promise<FreeChainResult<T>> {
  const log = params.logger ?? ((msg: string) => console.log(msg));
  const attempts: FreeChainAttemptLog[] = [];
  const warnings: string[] = [];
  const enforceQuota = params.enforceQuota !== false;

  const findNextFreeModelLabel = (startIdx: number): string | null => {
    for (let j = startIdx + 1; j < params.candidates.length; j += 1) {
      const c = params.candidates[j];
      if (!c.requiresPaidCredits && c.available) return `${c.model} (${c.provider})`;
    }
    return null;
  };

  for (let i = 0; i < params.candidates.length; i += 1) {
    const cand = params.candidates[i];
    const now = new Date().toISOString();

    // Hard rule: never fall back to paid models automatically.
    if (cand.requiresPaidCredits) {
      const reason = 'Blocked by free-only policy (requiresPaidCredits=true).';
      attempts.push({
        candidateId: cand.id,
        model: cand.model,
        provider: cand.provider,
        status: 'blocked_paid',
        reason,
        switchedTo: findNextFreeModelLabel(i),
        timestamp: now,
      });
      log(`[FREE-CHAIN] ${params.job}: ${cand.model} skipped — ${reason}`);
      continue;
    }

    if (!cand.available) {
      const nextLabel = findNextFreeModelLabel(i);
      const reason = cand.unavailableReason ?? 'Not configured or unavailable.';
      attempts.push({
        candidateId: cand.id,
        model: cand.model,
        provider: cand.provider,
        status: 'skipped_unavailable',
        reason,
        switchedTo: nextLabel,
        timestamp: now,
      });
      log(
        `[FREE-CHAIN] ${params.job}: ${cand.model} unavailable (${reason})${nextLabel ? ` -> switching to ${nextLabel}` : ' -> no further free option'}`,
      );
      continue;
    }

    let reservedEventId: string | null = null;
    if (cand.quotaCategory && enforceQuota) {
      const quotaCheck = await defaultQuotaGovernance.checkAndRecordUsage({
        category: cand.quotaCategory,
        provider: cand.provider,
        units: cand.quotaUnits ?? 1,
        usageSource: 'estimated_unreported',
        idempotencyKey: params.idempotencyKeyPrefix
          ? `${params.idempotencyKeyPrefix}:${cand.id}`
          : null,
        productionRunId: params.productionRunId ?? null,
        actorUserId: params.actorUserId ?? null,
        enforceLimit: true,
        reserveOnly: true,
      });

      // Emit early 70% / 90% warnings cleanly.
      try {
        const summary = await defaultQuotaGovernance.getSummary(5);
        const catSummary = summary.categories.find((c) => c.config.category === cand.quotaCategory);
        if (catSummary && (catSummary.status === 'warning' || catSummary.status === 'critical')) {
          const pct = Math.max(catSummary.percentOfDaily ?? 0, catSummary.percentOfMonthly ?? 0);
          const warnMsg = `[QUOTA ${catSummary.status.toUpperCase()}] ${catSummary.config.label} at ${pct}% (resets daily ${catSummary.resetsAtDaily}, monthly ${catSummary.resetsAtMonthly}).`;
          warnings.push(warnMsg);
          log(warnMsg);
        }
      } catch {
        // Non-fatal warning lookup.
      }

      if (!quotaCheck.allowed) {
        const nextLabel = findNextFreeModelLabel(i);
        const isDup = quotaCheck.reason === 'duplicate';
        attempts.push({
          candidateId: cand.id,
          model: cand.model,
          provider: cand.provider,
          status: 'blocked_quota',
          reason: quotaCheck.message,
          switchedTo: isDup ? null : nextLabel,
          timestamp: new Date().toISOString(),
        });
        if (isDup) {
          log(`[FREE-CHAIN] ${params.job}: ${cand.model} blocked as duplicate idempotency key.`);
          return {
            ok: false,
            pausedCleanly: true,
            value: null,
            selectedModel: null,
            selectedProvider: null,
            fallbackUsed: attempts.length > 1,
            attempts,
            warnings,
            error: quotaCheck.message,
          };
        }
        log(
          `[FREE-CHAIN] ${params.job}: ${cand.model} blocked by quota (${quotaCheck.message})${nextLabel ? ` -> switching to ${nextLabel}` : ' -> chain exhausted, pausing cleanly'}`,
        );
        continue;
      }

      reservedEventId = quotaCheck.event.id;
    }

    try {
      const value = await cand.execute();
      if (reservedEventId) {
        await defaultQuotaGovernance.finalizeUsageEvent(reservedEventId, 'succeeded');
      }
      attempts.push({
        candidateId: cand.id,
        model: cand.model,
        provider: cand.provider,
        status: 'succeeded',
        reason: null,
        switchedTo: null,
        timestamp: new Date().toISOString(),
      });
      const fallbackUsed = attempts.some((a) => a.status !== 'succeeded');
      if (fallbackUsed) {
        log(`[FREE-CHAIN] ${params.job}: succeeded using fallback model ${cand.model} (${cand.provider}).`);
      }
      return {
        ok: true,
        pausedCleanly: false,
        value,
        selectedModel: cand.model,
        selectedProvider: cand.provider,
        fallbackUsed,
        attempts,
        warnings,
        error: null,
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = rawMsg
        .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED]')
        .replace(/\bsk-or-[0-9A-Za-z_-]{8,}\b/g, '[REDACTED]')
        .slice(0, 320);

      // Refund local reservation so failed upstream requests do not burn local quota.
      if (reservedEventId) {
        await defaultQuotaGovernance.finalizeUsageEvent(reservedEventId, 'failed_refunded', safeMsg);
      }

      const authFailed = isAuthFailureError(err);
      const nextCand = params.candidates.slice(i + 1).find((c) => !c.requiresPaidCredits && c.available) ?? null;
      const nextLabel = nextCand ? `${nextCand.model} (${nextCand.provider})` : null;
      const samePoolNote =
        nextCand && nextCand.provider === cand.provider
          ? ' [note: shares same provider account — does not bypass account-wide limits]'
          : '';
      const canSwitch = isSwitchableFreeError(err) && Boolean(nextLabel);

      attempts.push({
        candidateId: cand.id,
        model: cand.model,
        provider: cand.provider,
        status: 'failed',
        reason: authFailed ? `Authentication failed: ${safeMsg}` : safeMsg,
        switchedTo: canSwitch ? nextLabel : null,
        timestamp: new Date().toISOString(),
      });

      if (canSwitch) {
        log(`[FREE-CHAIN] ${params.job}: ${cand.model} failed (${safeMsg}) -> switching to ${nextLabel}${samePoolNote}`);
        continue;
      }

      if (!isSwitchableFreeError(err)) {
        log(
          `[FREE-CHAIN] ${params.job}: ${cand.model} failed with non-retryable ${authFailed ? 'authentication' : ''} error (${safeMsg}).`,
        );
        return {
          ok: false,
          pausedCleanly: false,
          value: null,
          selectedModel: null,
          selectedProvider: null,
          fallbackUsed: attempts.length > 1,
          attempts,
          warnings,
          error: safeMsg,
        };
      }

      log(`[FREE-CHAIN] ${params.job}: ${cand.model} failed (${safeMsg}) -> no further free option; pausing cleanly.`);
    }
  }

  const summary =
    attempts.length > 0
      ? attempts.map((a) => `${a.model}: ${a.status}${a.reason ? ` (${a.reason})` : ''}`).join(' | ')
      : 'No free candidates configured.';

  return {
    ok: false,
    pausedCleanly: true,
    value: null,
    selectedModel: null,
    selectedProvider: null,
    fallbackUsed: attempts.length > 1,
    attempts,
    warnings,
    error: `All free models exhausted for ${params.job}; job paused cleanly without any paid fallback. Details: ${summary}`,
  };
}
