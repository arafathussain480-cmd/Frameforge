/**
 * Core type definitions for FrameForge's multi-source production artwork factory,
 * reusable asset library, character pack staging pipeline, and sustainable production manager.
 * Strict $0 cost policy is enforced on all records.
 */

export const ARTWORK_LIBRARY_CATEGORIES = [
  'characters',
  'character_views',
  'expressions',
  'visemes',
  'rig_parts',
  'environments',
  'props',
  'reference_images',
  'approved_production_assets',
] as const;

export type ArtworkLibraryCategory = (typeof ARTWORK_LIBRARY_CATEGORIES)[number];

export const ARTWORK_PROVENANCE_SOURCES = [
  'ai_generated',
  'artist_created',
  'licensed_free',
] as const;

export type ArtworkProvenanceSource = (typeof ARTWORK_PROVENANCE_SOURCES)[number];

export interface ArtworkProvenanceMetadata {
  source: ArtworkProvenanceSource;
  providerId?: string;
  modelId?: string;
  artistOrAuthor?: string;
  license: string;
  commercialUseAllowed: boolean;
  /** Strict $0 budget requirement: cost must be 0. */
  costUsd: 0;
  sourceUrl?: string;
  originalFileName?: string;
  importedAt: string;
  promptOrDescription?: string;
}

export type CharacterPackStage =
  | 'draft'
  | 'master_reference_ready'
  | 'views_expressions_ready'
  | 'alpha_cutout_ready'
  | 'rig_parts_segmented'
  | 'in_human_review'
  | 'approved';

export interface CharacterPackCompleteness {
  overallPercentage: number; // 0 to 100
  isAnimationReady: boolean;
  hasMasterReference: boolean;
  viewsCount: number;
  requiredViewsCount: 4;
  missingViews: string[];
  rigPartsCount: number;
  requiredRigPartsCount: 26;
  missingRigParts: string[];
  expressionsCount: number;
  requiredExpressionsCount: 9;
  missingExpressions: string[];
  visemesCount: number;
  requiredVisemesCount: 8;
  missingVisemes: string[];
  propsCount: number;
  transparentPngVerified: boolean;
}

export interface CharacterPackRecord {
  packId: string;
  characterId: string;
  characterName: string;
  characterIdentityKey: string;
  source: ArtworkProvenanceSource;
  stage: CharacterPackStage;
  approvalStatus: 'pending' | 'approved' | 'rejected';
  completeness: CharacterPackCompleteness;
  masterReferenceAssetId?: string;
  viewsAssetIds: Record<string, string>;
  partsAssetIds: Record<string, string>;
  expressionsAssetIds: Record<string, string>;
  visemesAssetIds: Record<string, string>;
  provenance: ArtworkProvenanceMetadata;
  createdAt: string;
  updatedAt: string;
}

export interface ReusableAssetRecord {
  id: string;
  assetHash: string;
  category: ArtworkLibraryCategory;
  assetKind: string;
  providerId: string;
  modelId: string;
  cloudinaryPublicId: string;
  secureUrl: string;
  checksumSha256: string;
  width: number;
  height: number;
  sizeBytes: number;
  prompt: string;
  characterIdentityKey?: string;
  environmentType?: string;
  timeOfDay?: string;
  weather?: string;
  tags: string[];
  assetVersion: number;
  commercialLicenseStatus: string;
  provenance: ArtworkProvenanceMetadata;
  approvalStatus: 'pending' | 'approved' | 'rejected';
  hasAlphaCutout: boolean;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface EpisodeAssetAuditResult {
  episodeId: string;
  totalRequiredAssets: number;
  reusableLibraryAssets: Array<{
    category: ArtworkLibraryCategory;
    slot: string;
    assetId: string;
    secureUrl: string;
    checksumSha256: string;
  }>;
  missingAssets: Array<{
    category: ArtworkLibraryCategory;
    slot: string;
    description: string;
    suggestedProvider: string;
  }>;
  reusePercentage: number;
  canProceedWithoutGeneration: boolean;
  auditedAt: string;
}

export interface MonthlyProductionPacingStatus {
  targetMonthlyMinutes: number; // 300 minutes (30 days * 10 min/day)
  targetDailyMinutes: number; // 10 minutes/day
  currentCompletedMinutes: number;
  currentCompletedSeconds: number;
  daysPassedInMonth: number;
  daysRemainingInMonth: number;
  pacingPercentage: number;
  averageDailyMinutesProduced: number;
  sustainableProjectedMinutes: number;
  realisticCapacityNote: string;
  libraryAssetCount: number;
  libraryReuseRatePercentage: number;
  sparkBudgetStatus: {
    freeRemainingSpark: number;
    reservedSpark: number;
    spendableSpark: number;
    sustainableDailyAllowance: number;
  };
  cloudflareStatus: {
    dailyLimitNeuron: number;
    dailyUsedNeuron: number;
  };
}
