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
}

export interface ThumbnailAssetRecord {
  id: string;
  runId: string;
  concept: ThumbnailConcept;
  imageUrl: string | null;
  cloudinaryUrl: string | null;
  status: 'planned' | 'generating' | 'ready' | 'failed' | 'blocked_paid_required';
  error: string | null;
  createdAt: string;
}

export interface ThumbnailProviderAdapter {
  readonly providerId: string;
  generateThumbnail(params: {
    concept: ThumbnailConcept;
    aspectRatio?: '16:9';
    settings: { paidApiCallsEnabled: boolean };
  }): Promise<{ ok: boolean; imageUrl: string | null; error: string | null }>;
}
