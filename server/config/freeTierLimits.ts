/**
 * Single editable source of truth for free-tier limits across all metered services.
 * Update these numbers whenever a provider changes its free plan.
 *
 * Warning thresholds:
 *  - 70%: early warning ("warning")
 *  - 90%: urgent warning ("critical")
 *  - 100%: hard stop before crossing into paid usage ("blocked")
 */
export const FREE_TIER_WARN_PERCENT = 70;
export const FREE_TIER_CRITICAL_PERCENT = 90;

export interface FreeTierLimitDefinition {
  dailyLimit: number;
  monthlyLimit: number;
  unit: 'requests' | 'minutes' | 'bytes' | 'transformations';
  hasFreeTier: boolean;
  sourceNote: string;
}

export const FREE_TIER_LIMITS = {
  /**
   * GitHub Actions Free plan (personal accounts, private repos):
   * 2,000 Linux minutes/month. Public repos have free standard runners under fair-use TOS.
   * Source: GitHub Billing docs ("About billing for GitHub Actions").
   */
  github_actions_minutes: {
    dailyLimit: 200,
    monthlyLimit: 2000,
    unit: 'minutes',
    hasFreeTier: true,
    sourceNote: 'GitHub Free plan: 2,000 Linux minutes/month on private repos (check GitHub billing docs).',
  } satisfies FreeTierLimitDefinition,

  /**
   * GitHub Actions Free plan artifact storage:
   * 500 MB included on personal Free accounts.
   * Source: GitHub Billing docs ("About billing for GitHub Actions").
   */
  github_actions_artifacts: {
    dailyLimit: 500 * 1024 * 1024,
    monthlyLimit: 500 * 1024 * 1024,
    unit: 'bytes',
    hasFreeTier: true,
    sourceNote: 'GitHub Free plan: 500 MB included artifact storage (7-day retention helps stay under cap).',
  } satisfies FreeTierLimitDefinition,

  /**
   * Cloudinary Free plan:
   * 25 monthly credits shared across storage (1 credit = 1 GB), bandwidth (1 credit = 1 GB),
   * and transformations (1 credit = 1,000 transformations).
   * Conservative split below keeps total <= 25 credits (8 GB storage + 15 GB bandwidth + 2k transforms).
   * Source: Cloudinary Pricing docs (Free tier = 25 credits/month).
   */
  cloudinary_storage_bytes: {
    dailyLimit: 2 * 1024 * 1024 * 1024,
    monthlyLimit: 8 * 1024 * 1024 * 1024,
    unit: 'bytes',
    hasFreeTier: true,
    sourceNote: 'Cloudinary Free (~25 shared credits/mo): conservative 8 GB storage share (8 credits).',
  } satisfies FreeTierLimitDefinition,

  cloudinary_bandwidth_bytes: {
    dailyLimit: 1 * 1024 * 1024 * 1024,
    monthlyLimit: 15 * 1024 * 1024 * 1024,
    unit: 'bytes',
    hasFreeTier: true,
    sourceNote: 'Cloudinary Free (~25 shared credits/mo): conservative 15 GB bandwidth share (15 credits).',
  } satisfies FreeTierLimitDefinition,

  cloudinary_transformations: {
    dailyLimit: 200,
    monthlyLimit: 2000,
    unit: 'transformations',
    hasFreeTier: true,
    sourceNote: 'Cloudinary Free (~25 shared credits/mo): conservative 2,000 transformations share (2 credits).',
  } satisfies FreeTierLimitDefinition,

  /**
   * Google Gemini API free tier (gemini-helium story/shot/thumbnail planning):
   * Limits vary by account/model and change frequently in Google AI Studio.
   * Conservative editable defaults below prevent runaway loops.
   * Source: Google AI Studio / Gemini API rate limits dashboard.
   */
  gemini_planning: {
    dailyLimit: 50,
    monthlyLimit: 1000,
    unit: 'requests',
    hasFreeTier: true,
    sourceNote: 'Gemini API free tier (check your live RPD/TPM quota in Google AI Studio; editable default).',
  } satisfies FreeTierLimitDefinition,

  /**
   * OpenRouter free-tier planning fallback (strictly verified $0/$0 allowlisted models only):
   * Tracked separately from Gemini planning so Gemini quota exhaustion never blocks OpenRouter fallback.
   * Source: OpenRouter live /api/v1/models catalogue (verified 2026-12-27; resets daily UTC).
   */
  openrouter_planning: {
    dailyLimit: 50,
    monthlyLimit: 1000,
    unit: 'requests',
    hasFreeTier: true,
    sourceNote: 'OpenRouter free-tier ($0/$0 allowlisted models only; separate from Gemini quota, resets UTC).',
  } satisfies FreeTierLimitDefinition,

  /**
   * Google Gemini TTS (gemini-3.8-flash-lite-tts / gemini-3.8-flash-tts):
   * Production voice uses Mithi-only local/GPU workers by policy; Gemini TTS is disabled by default.
   * Editable conservative cap retained if manually enabled for tests.
   * Source: Google AI Studio / Gemini API pricing & rate limits.
   */
  gemini_tts: {
    dailyLimit: 0,
    monthlyLimit: 0,
    unit: 'requests',
    hasFreeTier: false,
    sourceNote: 'Disabled by default (Mithi-only voice policy). Confirm live AI Studio free allowance before raising.',
  } satisfies FreeTierLimitDefinition,

  /**
   * Cloudflare Workers AI (@cf/black-forest-labs/flux-2-klein-4b):
   * Free tier includes 10,000 Neurons/day; exact neuron cost per image depends on resolution/steps.
   * Verify live count in Cloudflare Dashboard before raising in Settings.
   * Source: Cloudflare Workers AI pricing docs.
   */
  flux_scene: {
    dailyLimit: 20,
    monthlyLimit: 400,
    unit: 'requests',
    hasFreeTier: true,
    sourceNote: 'Cloudflare Workers AI Free (10,000 Neurons/day); conservative editable request cap.',
  } satisfies FreeTierLimitDefinition,

  flux_character_ref: {
    dailyLimit: 10,
    monthlyLimit: 150,
    unit: 'requests',
    hasFreeTier: true,
    sourceNote: 'Cloudflare Workers AI Free (shared 10,000 Neurons/day budget); conservative editable cap.',
  } satisfies FreeTierLimitDefinition,

  flux_thumbnail: {
    dailyLimit: 10,
    monthlyLimit: 150,
    unit: 'requests',
    hasFreeTier: true,
    sourceNote: 'Cloudflare Workers AI Free (shared 10,000 Neurons/day budget); conservative editable cap.',
  } satisfies FreeTierLimitDefinition,
} as const;

export function getNextDailyResetUtcIso(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0)).toISOString();
}

export function getNextMonthlyResetUtcIso(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0)).toISOString();
}

/**
 * Google AI Studio free-tier RPD counters reset at midnight America/Los_Angeles (PT),
 * which shifts between UTC-8 (PST) and UTC-7 (PDT).
 */
export function getNextDailyResetPacificIso(now = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(formatter.formatToParts(now).map((p) => [p.type, p.value]));
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);

  // Build next calendar day in Pacific Time, then solve exact UTC instant using timezone offset.
  const nextPtDateUtcGuess = new Date(Date.UTC(year, month - 1, day + 1, 8, 0, 0));
  const check = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(nextPtDateUtcGuess);
  const cp = Object.fromEntries(check.map((p) => [p.type, p.value]));
  const hourAtGuess = Number(cp.hour) % 24;
  // Adjust back to exact 00:00:00 PT (handles both PST UTC-8 and PDT UTC-7).
  return new Date(nextPtDateUtcGuess.getTime() - hourAtGuess * 3_600_000).toISOString();
}

export function getNextDailyResetIsoForCategory(category: keyof typeof FREE_TIER_LIMITS, now = new Date()): string {
  if (category === 'gemini_planning' || category === 'gemini_tts') {
    return getNextDailyResetPacificIso(now);
  }
  return getNextDailyResetUtcIso(now);
}
