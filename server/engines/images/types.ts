export const FLUX_MODEL_ID = '@cf/black-forest-labs/flux-2-klein-4b' as const;
export const FLUX_PROVIDER_ID = 'cloudflare-workers-ai-flux' as const;

export const MAX_FLUX_REFERENCE_IMAGES = 4;
export const MAX_REFERENCE_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB per reference image
export const MAX_GENERATED_IMAGE_BYTES = 12 * 1024 * 1024; // 12 MiB decoded output cap
export const MIN_IMAGE_DIMENSION = 256;
export const MAX_IMAGE_DIMENSION = 1536;
export const DEFAULT_FLUX_WIDTH = 1024;
export const DEFAULT_FLUX_HEIGHT = 576;

export type AllowedImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp';
export type ImageGenerationPurpose = 'scene' | 'character_reference' | 'thumbnail';
export type ImageUsageStatus =
  | 'reserved'
  | 'succeeded'
  | 'failed'
  | 'quota_blocked'
  | 'deduplicated';

export interface ValidatedImageInfo {
  ok: boolean;
  mimeType: AllowedImageMimeType | null;
  extension: 'png' | 'jpg' | 'webp' | null;
  width: number;
  height: number;
  sizeBytes: number;
  checksumSha256: string;
  error: string | null;
}

export interface FluxReferenceImageInput {
  id: string;
  characterId?: string;
  data: Buffer;
  contentType: AllowedImageMimeType;
  filename?: string;
}

export interface FluxGenerateRequest {
  requestId: string;
  idempotencyKey?: string;
  purpose: ImageGenerationPurpose;
  prompt: string;
  width?: number;
  height?: number;
  referenceImages?: FluxReferenceImageInput[];
  productionRunId?: string | null;
  episodeId?: string | null;
  shotId?: string | null;
  characterId?: string | null;
  actorUserId?: string | null;
  seed?: number;
}

export interface ProviderUsageInfo {
  source: 'provider_reported' | 'estimated_unreported';
  neurons: number | null;
  raw?: Record<string, unknown> | null;
}

export interface FluxGenerateResult {
  ok: boolean;
  blocked: boolean;
  quotaExhausted: boolean;
  rateLimited: boolean;
  transient: boolean;
  requestId: string;
  providerId: typeof FLUX_PROVIDER_ID;
  modelId: string;
  imageBuffer: Buffer | null;
  imageInfo: ValidatedImageInfo | null;
  usage: ProviderUsageInfo;
  referenceIdsUsed: string[];
  attempts: number;
  deduplicated?: boolean;
  error: string | null;
}

export interface FluxProviderConfigStatus {
  providerId: typeof FLUX_PROVIDER_ID;
  modelId: string;
  configured: boolean;
  mode: 'worker_proxy' | 'cloudflare_rest' | 'unconfigured';
  missingEnvVars: string[];
  maxReferenceImages: number;
  paidFallbackEnabled: false;
  notes: string;
}

export interface ImageQuotaSettings {
  budgetVerified: boolean;
  dailyRequestLimit: number;
  monthlyRequestLimit: number;
  maxConcurrentRequests: number;
  maxRetries: number;
  verifiedNote: string;
  verifiedBy: string | null;
  verifiedAt: string | null;
  updatedAt: string;
}

export interface ImageUsageRecord {
  id: string;
  requestId: string;
  idempotencyKey: string | null;
  actorUserId: string | null;
  productionRunId: string | null;
  episodeId: string | null;
  shotId: string | null;
  characterId: string | null;
  provider: string;
  modelId: string;
  purpose: ImageGenerationPurpose;
  status: ImageUsageStatus;
  retryCount: number;
  referenceCount: number;
  usageSource: 'provider_reported' | 'estimated_unreported';
  neuronsUsed: number | null;
  estimatedUnits: number;
  isFreeTier: boolean;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ImageUsageSummary {
  settings: ImageQuotaSettings;
  dayUtc: string;
  monthUtc: string;
  dailyUsed: number;
  dailyRemaining: number | null;
  monthlyUsed: number;
  monthlyRemaining: number | null;
  inFlightRequests: number;
  byPurposeDaily: Record<ImageGenerationPurpose, number>;
  byPurposeMonthly: Record<ImageGenerationPurpose, number>;
  byStatusTotal: Record<string, number>;
  providerReportedNeuronsMonthly: number;
  unreportedRequestCountMonthly: number;
  quotaBlockedTotal: number;
  failedTotal: number;
  recentRecords: ImageUsageRecord[];
}
