import type { CinematicProviderId, CinematicProjectManifest } from '../engines/cinematic/types.ts';
import type { EpisodeManifest } from '../engines/cartoon2d/types.ts';
import type { PublishDestinationResult, PublishPlatform } from '../publishing/service.ts';
import type { ProductionMode } from '../types.ts';

export type PipelineStageStatus =
  | 'waiting'
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'retrying'
  | 'paused'
  | 'blocked'
  | 'cancelled';

export type PipelineStageId =
  | 'prompt_received'
  | 'story_generation'
  | 'script_preparation'
  | 'storyboard_creation'
  | 'scene_planning'
  | 'character_asset_prep'
  | 'voice_generation'
  | 'lip_sync_processing'
  | 'animation_rendering'
  | 'video_generation'
  | 'audio_mixing'
  | 'video_assembly'
  | 'quality_verification'
  | 'cloudinary_upload'
  | 'owner_approval'
  | 'facebook_publishing'
  | 'youtube_publishing'
  | 'final_completion';

export interface StageOutputPreview {
  kind: 'text' | 'storyboard' | 'audio' | 'video' | 'url' | 'report';
  summary: string;
  url?: string | null;
  items?: Array<{ label: string; value: string }>;
}

export interface PipelineStageState {
  id: PipelineStageId;
  order: number;
  name: string;
  category: 'planning' | 'assets' | 'render' | 'qa_storage' | 'publishing' | 'completion';
  dependsOn: PipelineStageId[];
  status: PipelineStageStatus;
  startedAt: string | null;
  lastActivityAt?: string | null;
  completedAt: string | null;
  durationMs: number | null;
  expectedDurationMs?: number | null;
  /** Only populated when genuinely measurable (e.g., scenes compiled, frames rendered, bytes uploaded). Null otherwise. */
  progressPercent: number | null;
  progressDetail: string | null;
  activityMessage: string;
  errorDetails: string | null;
  retryCount: number;
  maxRetries: number;
  outputPreview: StageOutputPreview | null;
}

export interface PipelinePublishConfig {
  title: string;
  description: string;
  caption: string;
  hashtags: string[];
  thumbnailUrl: string | null;
  privacyStatus: 'private' | 'unlisted' | 'public';
  scheduledPublishTime: string | null;
  facebookPageId: string | null;
  youtubeTags: string[];
  youtubeCategoryId: string;
  youtubePlaylistId: string | null;
  ownerAuthorized: boolean;
  autoPublishSelected: boolean;
  autoApprovePublishing?: boolean;
}

export interface StoryboardSceneCard {
  id: string;
  index: number;
  title: string;
  durationSeconds: number;
  visualSummary: string;
  cameraSpec: string;
  backgroundOrLocation: string;
  characters: string[];
  dialogueCount: number;
  sfxTags: string[];
  transitionOut: string;
}

export interface ProductionStoryboard {
  title: string;
  synopsis: string;
  mode: ProductionMode;
  targetDurationSeconds: number;
  sceneCount: number;
  characters: Array<{
    id: string;
    name: string;
    roleOrStyle: string;
    voiceId: string;
  }>;
  scenes: StoryboardSceneCard[];
  scriptLines: Array<{
    sceneId: string;
    speakerId: string;
    speakerName: string;
    text: string;
    emotion: string;
    startOffsetSeconds: number;
    durationSeconds: number;
  }>;
}

export interface PipelineLogEntry {
  timestamp: string;
  stageId: PipelineStageId | 'orchestrator';
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface VoiceAssetSummary {
  lineId: string;
  speakerId: string;
  textPreview: string;
  modelUsed: string | null;
  durationSeconds: number;
  cached: boolean;
  status: 'synthesized' | 'cached' | 'skipped' | 'blocked';
}

export interface PipelineAssetsState {
  manifest2d?: EpisodeManifest | null;
  manifestCinematic?: CinematicProjectManifest | null;
  compiledSifCount?: number;
  lipSyncCueCount?: number;
  voiceAssets?: VoiceAssetSummary[];
  localVideoPath?: string | null;
  localVideoAvailable?: boolean;
  localArtifactId?: string | null;
  videoProbe?: {
    valid: boolean;
    videoCodec: string | null;
    audioCodec: string | null;
    width: number | null;
    height: number | null;
    fps: number | null;
    durationSeconds: number | null;
    sizeBytes: number;
    error: string | null;
  } | null;
  cloudinary?: {
    uploaded: boolean;
    assetId: string | null;
    publicId: string | null;
    secureUrl: string | null;
    checksumSha256: string | null;
    sizeBytes: number;
    thumbnailUrl: string | null;
  } | null;
  ownerApproval?: {
    status: 'not_needed' | 'pending_review' | 'approved' | 'changes_requested' | 'publishing_cancelled';
    requestedAt?: string | null;
    decidedAt?: string | null;
    decidedBy?: string | null;
    mode?: 'manual' | 'auto_policy' | null;
    note?: string | null;
  } | null;
  publishResults?: Record<string, PublishDestinationResult>;
}

export interface FinalCompletionReport {
  completed: boolean;
  completedAt: string;
  mode: ProductionMode;
  durationSeconds: number | null;
  resolution: string | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  qualityCheckPassed: boolean;
  qualitySummary: string;
  cloudinaryUploaded: boolean;
  cloudinaryUrl: string | null;
  cloudinaryAssetId: string | null;
  facebookSelected: boolean;
  facebookResult: PublishDestinationResult | null;
  youtubeSelected: boolean;
  youtubeResult: PublishDestinationResult | null;
  publishedUrls: Array<{ platform: PublishPlatform; url: string }>;
  totalProductionTimeMs: number;
  warnings: string[];
}

export interface ProductionRun {
  id: string;
  idempotencyKey: string;
  ownerUserId: string;
  title: string;
  prompt: string;
  mode: ProductionMode;
  cinematicProviderId: CinematicProviderId | null;
  durationSeconds: number;
  aspectRatio: '16:9' | '9:16';
  resolution: string;
  fps: number;
  status: PipelineStageStatus;
  currentStageId: PipelineStageId | null;
  linkedJobId: string | null;
  publishJobId: string | null;
  destinations: PublishPlatform[];
  publishConfig: PipelinePublishConfig;
  storyboard: ProductionStoryboard | null;
  stages: PipelineStageState[];
  assets: PipelineAssetsState;
  logs: PipelineLogEntry[];
  finalReport: FinalCompletionReport | null;
  blockerReason: string | null;
  errorMessage: string | null;
  estimatedCostUsd: number;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface StartProductionRunInput {
  ownerUserId: string;
  idempotencyKey?: string;
  title?: string;
  prompt: string;
  mode: ProductionMode;
  cinematicProviderId?: CinematicProviderId;
  durationSeconds: number;
  aspectRatio?: '16:9' | '9:16';
  resolution?: string;
  fps?: number;
  destinations?: PublishPlatform[];
  publishConfig?: Partial<PipelinePublishConfig>;
  confirmLongRun?: boolean;
}
