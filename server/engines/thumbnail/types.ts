export type ThumbnailStyle = 'realistic_cinematic' | '2d_cartoon';

export type ThumbnailApprovalStatus = 'pending' | 'approved' | 'rejected';

export type ThumbnailAssetStatus =
  | 'planned'
  | 'generating'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'failed'
  | 'blocked_quota'
  | 'blocked_not_configured'
  | 'blocked_paid_required';

export interface ThumbnailConcept {
  title: string;
  headline: string;
  subjectAndComposition: string;
  facialExpressionAndEmotion: string;
  lightingAndEnvironment: string;
  imagePrompt: string;
  seoTitle: string;
  seoDescription: string;
  keywords: string[];
  style?: ThumbnailStyle;
  brandLabel?: string;
}

export interface ThumbnailAssetRecord {
  id: string;
  runId: string;
  productionRunId: string | null;
  ownerUserId: string;
  style: ThumbnailStyle;
  concept: ThumbnailConcept;
  providerId: string;
  modelId: string;
  imageUrl: string | null;
  cloudinaryUrl: string | null;
  backgroundPublicId: string | null;
  backgroundAssetId: string | null;
  backgroundUrl: string | null;
  backgroundChecksumSha256: string | null;
  compositedPublicId: string | null;
  compositedAssetId: string | null;
  compositedUrl: string | null;
  compositedChecksumSha256: string | null;
  compositedSvg: string | null;
  headlineText: string;
  brandLabel: string;
  width: number;
  height: number;
  sizeBytes: number;
  referenceIdsUsed: string[];
  usageRequestId: string | null;
  status: ThumbnailAssetStatus;
  approvalStatus: ThumbnailApprovalStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ThumbnailProviderAdapter {
  readonly providerId: string;
  generateThumbnail(params: {
    concept: ThumbnailConcept;
    aspectRatio?: '16:9';
    settings: { paidApiCallsEnabled: boolean };
  }): Promise<{ ok: boolean; imageUrl: string | null; error: string | null }>;
}
