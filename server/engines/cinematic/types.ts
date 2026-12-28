export type CinematicProviderId =
  | 'runway-api'
  | 'veo-3.1-fast'
  | 'luma-api'
  | 'gemini-omni-1.2-flash'
  | 'kling-api'
  | 'pika-api';

export type CinematicProviderAvailability =
  | 'paid_only_blocked'
  | 'not_configured'
  | 'ready_paid_approved'
  | 'quota_exhausted'
  | 'auth_failed'
  | 'unavailable'
  | 'unsupported'
  | 'disabled_by_config';

export type CinematicImplementationStatus =
  | 'implemented_and_live_tested'
  | 'implemented_not_live_tested'
  | 'credentials_missing'
  | 'unavailable_or_unsupported'
  | 'disabled_by_config';

export type CinematicFailureKind =
  | 'missing_credentials'
  | 'disabled_by_config'
  | 'paid_approval_required'
  | 'auth_failed'
  | 'quota_rate_limit'
  | 'deprecated_unsupported'
  | 'timeout_network'
  | 'provider_error'
  | 'invalid_output'
  | 'invalid_video_file'
  | 'budget_exceeded'
  | 'missing_keyframe';

export type CinematicOutputGenerationMode =
  | 'ai_video'
  | 'hybrid_ai_and_still_motion'
  | 'photorealistic_still_image_motion';

export interface CinematicCapabilityReport {
  providerId: CinematicProviderId;
  displayName: string;
  modelName: string;
  configured: boolean;
  requiresPaidCredits: boolean;
  freeTierClaimed: false;
  freeQuotaNote: string;
  maxClipDurationSeconds: number;
  supportedResolutions: string[];
  supportsCharacterReference: boolean;
  supportsImageToVideo?: boolean;
  supportsEndKeyframe?: boolean;
  supportsAudio: boolean;
  availability: CinematicProviderAvailability;
  implementationStatus?: CinematicImplementationStatus;
  priorityRank?: number | null;
  missingEnvVars: string[];
  estimatedCostPerSecondUsd: number | null;
  costBasisNote?: string;
}

export interface CinematicCharacterSheet {
  id: string;
  name: string;
  wardrobe: string;
  appearanceAnchor: string;
  lightingStyle: string;
  voiceId: 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';
  characterProfileId?: string | null;
  primaryReferenceId?: string | null;
  approvedReferenceIds?: string[];
  immutableTraits?: {
    canonicalAppearance: string;
    facialStructure: string;
    ageAppearance: string;
    hairstyle: string;
    eyeDescription: string;
    fixedClothing: string;
    accessories: string;
    visualFeatures: string;
  };
}

export interface GeneratedShotImageAsset {
  requestId: string;
  providerId: string;
  modelId: string;
  cloudinaryAssetId: string | null;
  cloudinaryPublicId: string;
  secureUrl: string;
  checksumSha256: string;
  contentType: string;
  width: number;
  height: number;
  sizeBytes: number;
  promptUsed: string;
  referenceIdsUsed: string[];
  usageSource: 'provider_reported' | 'estimated_unreported';
  neuronsUsed: number | null;
  generatedAt: string;
}

export interface CinematicShotAttempt {
  providerId: CinematicProviderId | 'still_image_cinematic';
  modelName: string;
  status: 'succeeded' | 'skipped' | 'failed' | 'retrying' | 'blocked';
  failureKind: CinematicFailureKind | null;
  httpStatus: number | null;
  externalJobId: string | null;
  reason: string | null;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  costUsd: number | null;
  costKnown: boolean;
}

export interface CinematicShotPlan {
  id: string;
  index: number;
  durationSeconds: number;
  location: string;
  cameraLens: string;
  cameraMovement: string;
  lighting: string;
  subjectAction: string;
  characterIds: string[];
  visualPrompt: string;
  negativePrompt: string;
  dialogueText: string;
  speakerId: string | null;
  status:
    | 'planned'
    | 'blocked_paid_required'
    | 'blocked_not_configured'
    | 'blocked_quota'
    | 'generating'
    | 'generated'
    | 'failed';
  outputClipPath?: string | null;
  generatedImage?: GeneratedShotImageAsset | null;
  errorMessage?: string | null;
  /** Which engine/provider produced the final accepted clip for this shot. */
  providerUsed?: CinematicProviderId | 'still_image_cinematic' | null;
  /** Honest classification: real AI video vs photorealistic still-image motion. */
  generationMode?: 'ai_video' | 'still_image_motion' | null;
  /** Persisted remote async job ID so resumed runs poll instead of double-billing. */
  externalJobId?: string | null;
  /** Provider owning externalJobId (for safe resume polling). */
  externalJobProviderId?: CinematicProviderId | null;
  /** Actual or estimated cost for this shot; null means unknown (never fake $0). */
  costUsd?: number | null;
  costKnown?: boolean;
  /** Why fallback occurred, if primary provider was not used. */
  fallbackReason?: string | null;
  /** Whether reference-image conditioning was passed to the provider. */
  referenceImageConditioned?: boolean;
  /** SHA-256 checksum of the validated output MP4. */
  checksumSha256?: string | null;
  /** Full chronological attempt trail for observability. */
  attemptHistory?: CinematicShotAttempt[];
}

export interface CinematicProjectManifest {
  schemaVersion: 1;
  id: string;
  pipeline: 'realistic_cinematic';
  title: string;
  logline: string;
  aspectRatio: '16:9' | '9:16';
  language?: 'bn-BD' | 'en-US';
  targetDurationSeconds: number;
  providerId: CinematicProviderId;
  providerFallbackOrder?: CinematicProviderId[];
  maxCostPerRunUsd?: number | null;
  /** Film-wide lighting and color continuity anchor applied to every shot. */
  lightingBible?: string | null;
  colorPalette?: string | null;
  /** Actual planning model that succeeded inside runFreeTierChain. */
  selectedPlannerModel?: string | null;
  characters: CinematicCharacterSheet[];
  shots: CinematicShotPlan[];
  estimatedTotalCostUsd: number | null;
  blockedReason: string | null;
  createdAt: string;
}

export interface CinematicProviderSubmitInput {
  shot: CinematicShotPlan;
  characters: CinematicCharacterSheet[];
  aspectRatio: '16:9' | '9:16';
  resolution?: '720p' | '1080p';
  /** Start-frame image URL (HTTPS) or data URI for I2V providers. */
  keyframeImageUrl?: string | null;
  /** Raw keyframe bytes + mime type (for Veo base64 bytes or Runway/Luma fallback data URI). */
  keyframeBytes?: Buffer | null;
  keyframeMimeType?: string | null;
  /** Optional end-frame URL for Luma keyframe interpolation. */
  endKeyframeImageUrl?: string | null;
  /** Film-wide lighting/color anchor text appended cleanly. */
  lightingBible?: string | null;
  idempotencyKey?: string | null;
}

export interface CinematicProviderSubmitResult {
  ok: boolean;
  externalJobId: string | null;
  status: 'queued' | 'running' | 'completed' | 'failed';
  outputVideoUrl?: string | null;
  outputVideoBase64?: string | null;
  estimatedCostUsd: number | null;
  costKnown: boolean;
  failureKind: CinematicFailureKind | null;
  httpStatus: number | null;
  retryAfterMs?: number | null;
  error: string | null;
  rawStatus?: string | null;
}

export interface CinematicProviderPollResult {
  ok: boolean;
  externalJobId: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  progressPercent?: number | null;
  outputVideoUrl: string | null;
  outputVideoBase64?: string | null;
  actualCostUsd: number | null;
  costKnown: boolean;
  failureKind: CinematicFailureKind | null;
  httpStatus: number | null;
  retryAfterMs?: number | null;
  error: string | null;
  rawStatus?: string | null;
}

export interface CinematicProviderDownloadResult {
  ok: boolean;
  filePath: string | null;
  sizeBytes: number;
  checksumSha256: string | null;
  failureKind: CinematicFailureKind | null;
  httpStatus: number | null;
  error: string | null;
}

export interface CinematicProviderSettings {
  paidApiCallsEnabled: boolean;
  freeFirstOnly: boolean;
}

export interface CinematicProviderAdapter {
  readonly providerId: CinematicProviderId;
  getCapability(settings: CinematicProviderSettings): CinematicCapabilityReport;
  submitShot?(
    input: CinematicProviderSubmitInput,
    settings: CinematicProviderSettings,
  ): Promise<CinematicProviderSubmitResult>;
  pollShot?(
    externalJobId: string,
    settings: CinematicProviderSettings,
  ): Promise<CinematicProviderPollResult>;
  downloadShot?(
    videoUrl: string,
    destPath: string,
    settings: CinematicProviderSettings,
  ): Promise<CinematicProviderDownloadResult>;
  generateShot(
    shot: CinematicShotPlan,
    characters: CinematicCharacterSheet[],
    settings: CinematicProviderSettings,
  ): Promise<{ ok: boolean; status: CinematicShotPlan['status']; clipPath: string | null; error: string | null }>;
}

export interface HybridCinematicCostSummary {
  estimatedTotalUsd: number | null;
  actualTotalUsd: number | null;
  unknownCostShotCount: number;
  costKnown: boolean;
  maxCostPerRunUsd: number | null;
  budgetExceeded: boolean;
  currency: 'USD';
}

export interface HybridCinematicReport {
  generatedAt: string;
  outputGenerationMode: CinematicOutputGenerationMode;
  outputGenerationLabel:
    | 'AI Generated Video'
    | 'Hybrid (AI Video + Photorealistic Still-Image Motion)'
    | 'Photorealistic Still-Image Motion';
  providerPriorityOrder: CinematicProviderId[];
  primaryProviderId: CinematicProviderId;
  totalShots: number;
  completedShots: number;
  reusedShots: number;
  aiVideoShots: number;
  stillMotionFallbackShots: number;
  failedShots: number;
  providerUsageCounts: Record<string, number>;
  fallbackReasons: string[];
  circuitBreakerTripped: Record<string, { failureKind: CinematicFailureKind; reason: string }>;
  cost: HybridCinematicCostSummary;
  warnings: string[];
}
