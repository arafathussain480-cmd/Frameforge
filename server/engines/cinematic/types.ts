export type CinematicProviderId =
  | 'gemini-omni-1.2-flash'
  | 'runway-api'
  | 'kling-api'
  | 'luma-api'
  | 'pika-api';

export type CinematicProviderAvailability =
  | 'paid_only_blocked'
  | 'not_configured'
  | 'ready_paid_approved'
  | 'quota_exhausted';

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
  supportsAudio: boolean;
  availability: CinematicProviderAvailability;
  missingEnvVars: string[];
  estimatedCostPerSecondUsd: number | null;
}

export interface CinematicCharacterSheet {
  id: string;
  name: string;
  wardrobe: string;
  appearanceAnchor: string;
  lightingStyle: string;
  voiceId: 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';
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
  status: 'planned' | 'blocked_paid_required' | 'blocked_not_configured' | 'generating' | 'generated' | 'failed';
  outputClipPath?: string | null;
  errorMessage?: string | null;
}

export interface CinematicProjectManifest {
  schemaVersion: 1;
  id: string;
  pipeline: 'realistic_cinematic';
  title: string;
  logline: string;
  aspectRatio: '16:9' | '9:16';
  targetDurationSeconds: number;
  providerId: CinematicProviderId;
  characters: CinematicCharacterSheet[];
  shots: CinematicShotPlan[];
  estimatedTotalCostUsd: number | null;
  blockedReason: string | null;
  createdAt: string;
}

export interface CinematicProviderAdapter {
  readonly providerId: CinematicProviderId;
  getCapability(settings: { paidApiCallsEnabled: boolean; freeFirstOnly: boolean }): CinematicCapabilityReport;
  generateShot(
    shot: CinematicShotPlan,
    characters: CinematicCharacterSheet[],
    settings: { paidApiCallsEnabled: boolean; freeFirstOnly: boolean },
  ): Promise<{ ok: boolean; status: CinematicShotPlan['status']; clipPath: string | null; error: string | null }>;
}
