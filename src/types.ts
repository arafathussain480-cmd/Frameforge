export type NavSection =
  | 'studio'
  | 'productions'
  | 'characters'
  | 'thumbnails'
  | 'overview'
  | 'modes'
  | 'test-lab'
  | 'jobs'
  | 'history'
  | 'storage'
  | 'settings';

export type ProductionMode = '2d_cartoon' | 'realistic_cinematic';

export type JobActionType =
  | 'probe-only'
  | 'synfig-ffmpeg-smoke-test'
  | 'provider-capability-audit';

export type JobStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'cancelled';

export type CheckpointStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface JobCheckpoint {
  id: string;
  label: string;
  status: CheckpointStatus;
  updatedAt: string | null;
  detail: string | null;
}

export interface JobLogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface RenderJob {
  id: string;
  title: string;
  mode: ProductionMode;
  action: JobActionType;
  engine: string;
  status: JobStatus;
  retryCount: number;
  maxRetries: number;
  resumable: boolean;
  externalRunId: string | null;
  externalRunUrl: string | null;
  workerProvider: string;
  quotaNote: string;
  errorMessage: string | null;
  checkpoints: JobCheckpoint[];
  logs: JobLogEntry[];
  resourceLimits: {
    maxRuntimeMinutes: number;
    maxMemoryMb: number;
    maxRetries: number;
    estimatedCostUsd: number;
  };
  artifactId: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface WorkerConfigurationSummary {
  provider: 'cloudflare' | 'github-actions' | 'custom-http' | 'unconfigured';
  configured: boolean;
  displayName: string;
  isTemporaryCandidate: boolean;
  missingEnvVars: string[];
  targetLabel: string | null;
  callbackConfigured: boolean;
  notes: string;
}

export interface CloudflareConfigDiagnostics {
  configured: boolean;
  lengthValid: boolean;
  workerUrlValid: boolean;
  providerSelected: boolean;
}

export interface CloudflareHealthResult {
  configured: boolean;
  reachable: boolean;
  status: 'connected' | 'not_configured' | 'configuration_incomplete' | 'unreachable' | 'degraded';
  message: string;
  checkedAt: string;
  apiVersion: string | null;
  githubConfigured: boolean | null;
  authConfigured: boolean | null;
  corsConfigured: boolean | null;
  missingOnWorker: string[];
  target: {
    owner: string;
    repo: string;
    workflow_file: string;
    branch: string;
  } | null;
  persistenceMode: string | null;
  durableStorageConfigured: boolean | null;
  diagnostics?: CloudflareConfigDiagnostics;
}

export interface WorkerAvailabilityResult {
  configured: boolean;
  reachable: boolean;
  status: 'ready' | 'worker_not_configured' | 'unreachable' | 'auth_error';
  message: string;
  checkedAt: string;
  details: {
    repository?: string;
    workflowFile?: string;
    workflowState?: string;
    latestRunId?: string | null;
    latestRunStatus?: string | null;
    latestRunConclusion?: string | null;
    latestRunUrl?: string | null;
  };
}

export type DiagnosticOverallStatus =
  | 'not_configured'
  | 'configuration_incomplete'
  | 'connected'
  | 'workflow_unavailable'
  | 'running'
  | 'completed'
  | 'failed';

export interface DiagnosticCheckItem {
  id:
    | 'config'
    | 'auth'
    | 'repository'
    | 'workflow'
    | 'dispatch_permission'
    | 'execution'
    | 'artifacts';
  label: string;
  status: 'passed' | 'warning' | 'failed' | 'not_configured' | 'not_tested';
  detail: string;
  resolution?: string | null;
}

export interface WorkerDiagnosticsReport {
  overallStatus: DiagnosticOverallStatus;
  statusLabel: string;
  message: string;
  checkedAt: string;
  checks: DiagnosticCheckItem[];
  rateLimit: {
    remaining: number | null;
    limit: number | null;
    resetAt: string | null;
  };
  usage: {
    available: boolean;
    totalMinutesUsed: number | null;
    includedMinutes: number | null;
    note: string;
  };
  latestRun: {
    id: string | null;
    status: string | null;
    conclusion: string | null;
    url: string | null;
    artifactCount: number;
  } | null;
  troubleshooting: string | null;
}

export interface WorkerTestReport {
  schemaVersion: number;
  generatedAt: string;
  action: string;
  status: 'completed' | 'failed' | 'not_tested';
  error: string | null;
  workerEnvironment: {
    provider: string;
    os: string | null;
    cpuCores: number | null;
    ramTotalMb: number | null;
    ramAvailableMb: number | null;
    diskTotalMb: number | null;
    diskAvailableMb: number | null;
  };
  tools: {
    synfigInstalled: boolean | null;
    synfigVersion: string | null;
    ffmpegInstalled: boolean | null;
    ffmpegVersion: string | null;
  };
  checks: {
    workerConfigured: boolean;
    synfigInstalled: boolean | null;
    ffmpegInstalled: boolean | null;
    resourcesChecked: boolean;
    projectCreated: boolean | null;
    renderCompleted: boolean | null;
    framesDiffer?: boolean | null;
    frameCount?: number | null;
    outputVerified: boolean | null;
  };
  artifact: {
    filename: string | null;
    sizeBytes: number;
    codec: string | null;
    width: number;
    height: number;
    durationSeconds: number;
  };
}

export interface RenderArtifact {
  id: string;
  jobId: string;
  mode: ProductionMode;
  filename: string;
  localPath: string | null;
  externalUrl: string | null;
  sizeBytes: number;
  codec: string | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  verifiedPlayable: boolean;
  validationNote: string;
  storageLocation: 'local' | 'github-actions-artifact' | 'unverified';
  createdAt: string;
}

export interface StorageStats {
  artifactsDirectory: string;
  artifactFileCount: number;
  artifactTotalBytes: number;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  status: 'measured' | 'not_tested';
}

export interface FirebaseStatus {
  configured: boolean;
  projectId: string | null;
  authReady: boolean;
  firestoreReady: boolean;
  note: string;
}

export interface CostProtectionSettings {
  freeFirstOnly: boolean;
  paidApiCallsEnabled: boolean;
  autoUpgradeBlocked: boolean;
  adminApprovalRequiredForPaid: boolean;
  stopOnQuotaExhaustion: boolean;
  singleAccountPolicyEnforced: boolean;
  monthlyPaidBudgetCapUsd: number;
  artifactRetentionDays: number;
}

export interface SystemStatus {
  phase: number;
  serverTime: string;
  jobCounts: {
    total: number;
    completed: number;
    running: number;
    failed: number;
    paused: number;
  };
  worker: WorkerConfigurationSummary;
  cloudflare?: WorkerConfigurationSummary;
  cloudflareDiagnostics?: CloudflareConfigDiagnostics;
  availableAdapters: WorkerConfigurationSummary[];
  firebase: FirebaseStatus;
  storage: StorageStats;
  costProtection: CostProtectionSettings;
  lastTestReport: WorkerTestReport | null;
  engineStatus: {
    cartoon2d: {
      primaryEngine: string;
      secondaryCandidate: string;
      status: 'worker_not_configured' | 'verified' | 'failed' | 'not_tested';
    };
    realisticCinematic: {
      engineType: string;
      trackedProviders: number;
      status: 'provider_verified' | 'not_tested';
    };
  };
  freeTierUsage: {
    githubActionsMinutesUsed: number | null;
    hostedVideoQuotaUsed: number | null;
    note: string;
  };
}

export type ProviderTestStatus =
  | 'not_tested'
  | 'evaluating'
  | 'verified_free'
  | 'quota_exhausted'
  | 'unavailable'
  | 'paid_only_blocked';

export interface ProviderEvaluation {
  id: string;
  providerName: string;
  modelName: string;
  freeQuota: string;
  maxClipDuration: string;
  resolution: string;
  watermark: string;
  commercialUsePermission: string;
  apiAvailability: string;
  testStatus: ProviderTestStatus;
  notes: string;
  lastVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SetupBundle {
  workflowPath: string;
  scriptPath: string;
  sifGeneratorPath: string;
  readmePath: string;
  requiredServerEnvVars: string[];
  optionalServerEnvVars: string[];
  githubRepoSecrets: string[];
}

export interface StorageProviderSummary {
  provider: 'cloudinary' | 'local';
  configured: boolean;
  durable: boolean;
  freeTierSummary: string;
  missingEnvVars: string[];
  notes: string;
}

export type PublishPlatform = 'youtube' | 'facebook_page' | 'facebook_reel' | 'manual_package';

export interface PublishingProviderSummary {
  platform: PublishPlatform;
  configured: boolean;
  missingEnvVars: string[];
  requiresExplicitOwnerAuthorization: boolean;
  notes: string;
}

export interface FacebookPageInfo {
  id: string;
  name: string;
  category: string | null;
  tasks: string[];
  canPublish: boolean;
}

export interface FacebookConnectionStatus {
  configured: boolean;
  connected: boolean;
  needsReauthorization: boolean;
  expiresAt: string | null;
  expiresInSeconds: number | null;
  selectedPageId: string | null;
  pages: FacebookPageInfo[];
  missingEnvVars: string[];
  requiredScopes: string[];
  callbackPath: string;
  encryptionConfigured: boolean;
  graphApiVersion: string;
  note: string;
}

export interface YouTubeApiQuotaSummary {
  dayUtc: string;
  dailyLimitUnits: number;
  dailyUsedUnits: number;
  dailyRemainingUnits: number;
  operationsToday: {
    videosInsert: number;
    thumbnailsSet: number;
    playlistItemsInsert: number;
    channelsList: number;
  };
  note: string;
}

export interface YouTubeConnectionStatus {
  configured: boolean;
  connected: boolean;
  oauthConnected: boolean;
  envRefreshTokenConfigured: boolean;
  channelId: string | null;
  channelTitle: string | null;
  scopes: string[];
  requiredScopes: string[];
  redirectUri: string;
  callbackPath: string;
  missingEnvVars: string[];
  encryptionConfigured: boolean;
  connectedAt: string | null;
  updatedAt: string | null;
  apiQuota: YouTubeApiQuotaSummary;
  note: string;
}

export interface PublishDestinationResult {
  platform: PublishPlatform;
  status:
    | 'pending'
    | 'waiting_approval'
    | 'ready'
    | 'uploading'
    | 'processing'
    | 'retrying'
    | 'published'
    | 'scheduled'
    | 'failed'
    | 'skipped';
  pageId: string | null;
  pageName: string | null;
  postId: string | null;
  postUrl: string | null;
  attempts: number;
  error: string | null;
  publishedAt: string | null;
}

export interface PublishJobRecord {
  id: string;
  idempotencyKey: string;
  ownerUserId: string;
  artifactId: string | null;
  videoUrl: string;
  storageProvider: 'cloudinary' | 'local';
  title: string;
  description: string;
  caption: string;
  hashtags: string[];
  thumbnailUrl: string | null;
  scheduledPublishTime: string | null;
  facebookPageId: string | null;
  destinations: PublishPlatform[];
  results: PublishDestinationResult[];
  overallStatus: 'pending' | 'completed' | 'partial_failed' | 'failed';
  retryCount: number;
  ownerAuthorized: boolean;
  createdAt: string;
  updatedAt: string;
}

export type CinematicProviderId =
  | 'runway-api'
  | 'veo-3.1-fast'
  | 'luma-api'
  | 'gemini-omni-1.2-flash'
  | 'kling-api'
  | 'pika-api';

export type CinematicImplementationStatus =
  | 'implemented_and_live_tested'
  | 'implemented_not_live_tested'
  | 'credentials_missing'
  | 'unavailable_or_unsupported'
  | 'disabled_by_config';

export interface CinematicCapabilityReport {
  providerId: CinematicProviderId;
  displayName: string;
  modelName: string;
  configured: boolean;
  requiresPaidCredits: boolean;
  freeTierClaimed: boolean;
  freeQuotaNote: string;
  maxClipDurationSeconds: number;
  supportedResolutions: string[];
  supportsCharacterReference: boolean;
  supportsImageToVideo?: boolean;
  supportsEndKeyframe?: boolean;
  supportsAudio: boolean;
  availability:
    | 'not_configured'
    | 'paid_only_blocked'
    | 'ready_paid_approved'
    | 'quota_exhausted'
    | 'auth_failed'
    | 'unavailable'
    | 'unsupported'
    | 'disabled_by_config';
  implementationStatus?: CinematicImplementationStatus;
  priorityRank?: number | null;
  missingEnvVars: string[];
  estimatedCostPerSecondUsd: number | null;
  costBasisNote?: string;
}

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
  | 'character_reference_prep'
  | 'image_generation'
  | 'voice_generation'
  | 'lip_sync_processing'
  | 'animation_rendering'
  | 'cinematic_movement'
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
  language?: 'bn-BD' | 'en-US';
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
  voiceId?: string;
  language?: string;
  emotion?: string;
  textPreview: string;
  modelUsed: string | null;
  durationSeconds: number;
  cached: boolean;
  status: 'synthesized' | 'cached' | 'skipped' | 'blocked';
}

export interface CharacterRefAssetSummary {
  characterId: string;
  characterName: string;
  profileId: string | null;
  referenceId: string | null;
  secureUrl: string | null;
  approved: boolean;
  source: 'library_approved' | 'unlinked';
}

export interface SceneImageAssetSummary {
  shotId: string;
  status: 'generated' | 'reused' | 'failed' | 'blocked_quota' | 'blocked_not_configured';
  publicId: string | null;
  assetId: string | null;
  secureUrl: string | null;
  checksumSha256: string | null;
  contentType: string | null;
  width: number;
  height: number;
  sizeBytes: number;
  referenceIdsUsed: string[];
  promptUsed: string;
  usageRequestId: string | null;
  error: string | null;
  generatedAt: string;
}

export interface FluxProviderConfigStatus {
  providerId: string;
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

export interface ImageUsageSummary {
  settings: ImageQuotaSettings;
  dayUtc: string;
  monthUtc: string;
  dailyUsed: number;
  dailyRemaining: number | null;
  monthlyUsed: number;
  monthlyRemaining: number | null;
  inFlightRequests: number;
  providerReportedNeuronsMonthly: number;
  unreportedRequestCountMonthly: number;
  quotaBlockedTotal: number;
  failedTotal: number;
}

export interface CharacterImmutableTraits {
  canonicalAppearance: string;
  facialStructure: string;
  ageAppearance: string;
  hairstyle: string;
  eyeDescription: string;
  fixedClothing: string;
  accessories: string;
  visualFeatures: string;
}

export interface CharacterReferenceRecord {
  id: string;
  characterId: string;
  ownerUserId: string;
  label: string;
  status: 'pending' | 'approved' | 'rejected';
  isPrimary: boolean;
  cloudinaryAssetId: string | null;
  cloudinaryPublicId: string;
  secureUrl: string;
  checksumSha256: string;
  contentType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
  sizeBytes: number;
  source: 'upload' | 'flux_generated';
  promptUsed: string | null;
  usedInRunIds: string[];
  createdAt: string;
  approvedAt: string | null;
  approvedBy: string | null;
}

export type CharacterGender = 'boy' | 'girl' | 'male' | 'female' | 'neutral';
export type CharacterRole = 'hero' | 'villain' | 'mother' | 'child' | 'narrator';
export type TopicEmotion = 'sad' | 'funny' | 'islamic_calm' | 'horror' | 'neutral';

export interface StoredVoiceCasting {
  autoAssigned: boolean;
  manualOverride: boolean;
  language: string;
  storyTopic: string;
  role: CharacterRole;
  topicEmotion: TopicEmotion;
  inferredGender: 'male' | 'female';
  inferredAgeGroup: 'child' | 'young_adult' | 'adult' | 'elderly';
  speed: number;
  pitch: number;
  reason: string;
  castedAt: string;
}

export interface SpeechifyBanglaVoice {
  id: string;
  display_name: string;
  gender: 'male' | 'female' | 'neutral';
  locale: string;
}

export interface SpeechifyUsageStatus {
  monthUtc: string;
  charactersUsed: number;
  warnThreshold: number;
  hardLimit: number;
  remainingChars: number;
  warning: boolean;
  blocked: boolean;
  requestCount: number;
  cacheHitCount: number;
}

export interface CharacterProfile {
  id: string;
  ownerUserId: string;
  name: string;
  styleMode: 'realistic_cinematic' | '2d_cartoon';
  immutableTraits: CharacterImmutableTraits;
  voiceId: 'Kore' | 'Puck' | 'Charon' | 'Zephyr' | 'Fenrir';
  gender?: CharacterGender | null;
  role?: CharacterRole | null;
  storyTopic?: string | null;
  voiceLanguage?: string;
  voiceEmotion?: TopicEmotion | null;
  speechifyVoiceId?: string | null;
  speechifySpeed?: number;
  speechifyPitch?: number;
  voiceCasting?: StoredVoiceCasting | null;
  primaryReferenceId: string | null;
  references: CharacterReferenceRecord[];
  createdAt: string;
  updatedAt: string;
}

export type ThumbnailStyle = 'realistic_cinematic' | '2d_cartoon';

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
  backgroundUrl: string | null;
  compositedUrl: string | null;
  compositedSvg: string | null;
  headlineText: string;
  brandLabel: string;
  width: number;
  height: number;
  sizeBytes: number;
  referenceIdsUsed: string[];
  usageRequestId: string | null;
  status: string;
  approvalStatus: 'pending' | 'approved' | 'rejected';
  approvedBy: string | null;
  approvedAt: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SceneProgressStatus = 'waiting' | 'rendering' | 'done' | 'failed';
export type AssemblyStepStatus = 'waiting' | 'working' | 'done' | 'failed';

export interface SceneProgressEntry {
  episodeId: string;
  manifestHash: string;
  sceneId: string;
  sceneHash: string;
  cacheKey: string;
  status: SceneProgressStatus;
  reused: boolean;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  filePath: string | null;
  cloudinaryUrl: string | null;
  cloudinaryPublicId: string | null;
}

export interface AssemblyStepProgressEntry {
  id: 'audio' | 'join' | 'final_video';
  label: string;
  status: AssemblyStepStatus;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  filePath: string | null;
  cloudinaryUrl: string | null;
  previewUrl: string | null;
}

export interface EpisodeProgressRecord {
  schemaVersion: 1;
  episodeId: string;
  manifestHash: string;
  status: 'waiting' | 'running' | 'completed' | 'failed' | 'stopped';
  updatedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  scenes: SceneProgressEntry[];
  assembly: {
    audio: AssemblyStepProgressEntry;
    join: AssemblyStepProgressEntry;
    final_video: AssemblyStepProgressEntry;
  };
}

export interface PipelineAssetsState {
  compiledSifCount?: number;
  lipSyncCueCount?: number;
  characterReferences?: CharacterRefAssetSummary[];
  sceneImages?: SceneImageAssetSummary[];
  movementPlan?: Array<{
    shotId: string;
    profileId: string;
    profileLabel: string;
    intensity: 'subtle' | 'balanced' | 'dynamic';
    durationSeconds: number;
    transitionOut: string;
    transitionDurationSeconds: number;
    parallaxMode: 'layered_parallax' | 'ken_burns_flat';
    parallaxHonestyNote: string;
    sourceCameraHint: string;
  }>;
  hybridReport?: {
    generatedAt: string;
    outputGenerationMode: 'ai_video' | 'hybrid_ai_and_still_motion' | 'photorealistic_still_image_motion';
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
    cost: {
      estimatedTotalUsd: number | null;
      actualTotalUsd: number | null;
      unknownCostShotCount: number;
      costKnown: boolean;
      maxCostPerRunUsd: number | null;
      budgetExceeded: boolean;
      currency: 'USD';
    };
    warnings: string[];
  } | null;
  qualityReport?: {
    passed: boolean;
    checkedAt: string;
    avSyncDriftSeconds: number | null;
    audioClippedSamples: number | null;
    audioPeakAmplitude: number | null;
    blackSegments: Array<{ startSeconds: number; endSeconds: number; durationSeconds: number }>;
    checks: Array<{
      category: 'video' | 'audio' | 'images' | 'production';
      name: string;
      passed: boolean;
      severity: 'error' | 'warning' | 'info';
      detail: string;
    }>;
    warnings: string[];
    errors: string[];
    summary: string;
  } | null;
  thumbnailAsset?: {
    id: string;
    compositedUrl: string | null;
    backgroundUrl: string | null;
    approvalStatus: 'pending' | 'approved' | 'rejected';
  } | null;
  voiceAssets?: VoiceAssetSummary[];
  subtitles?: {
    language: 'bn-BD' | 'en-US';
    format: 'srt';
    cueCount: number;
    srtContent: string;
    timingSource?: 'tts_timestamps' | 'audio_wav_duration' | 'estimated_script';
  } | null;
  subtitleSidecarPath?: string | null;
  postProcessWarnings?: string[];
  policyReport?: MonetizationPolicyReport | null;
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
    previewUrl?: string | null;
    checksumSha256: string | null;
    sizeBytes: number;
    thumbnailUrl: string | null;
  } | null;
  episodeProgress?: EpisodeProgressRecord | null;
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
  cinematicEngine?: 'still_image_cinematic' | 'paid_ai_video';
  movementIntensity?: 'subtle' | 'balanced' | 'dynamic';
  ttsLanguage?: string;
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
  estimatedCostUsd: number | null;
  actualCostUsd?: number | null;
  costKnown?: boolean;
  maxCostPerRunUsd?: number | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface QuotaCategorySummary {
  config: {
    category: string;
    label: string;
    provider: string;
    unit: 'requests' | 'minutes' | 'bytes' | 'transformations';
    dailyLimit: number;
    monthlyLimit: number;
    warningThresholdPercent: number;
    paused: boolean;
    verified: boolean;
    verifiedAt?: string | null;
    verifiedBy?: string | null;
    note: string;
    updatedAt: string;
    updatedBy: string | null;
  };
  dailyUsed: number;
  dailyRemaining: number | null;
  monthlyUsed: number;
  monthlyRemaining: number | null;
  dailyTokensUsed?: number;
  monthlyTokensUsed?: number;
  providerReportedMonthly: number;
  estimatedUnreportedMonthly: number;
  blockedCountMonthly: number;
  failedCountMonthly: number;
  percentOfDaily?: number | null;
  percentOfMonthly: number | null;
  resetsAtDaily?: string;
  resetsAtMonthly?: string;
  resetTimezone?: 'America/Los_Angeles' | 'UTC';
  hasFreeTier?: boolean;
  status: 'ok' | 'warning' | 'critical' | 'blocked' | 'unverified' | 'paused';
}

export interface QuotaGovernanceSummary {
  dayUtc: string;
  monthUtc: string;
  globalPaused: boolean;
  paidFallbackEnabled: false;
  warnPercent?: number;
  criticalPercent?: number;
  categories: QuotaCategorySummary[];
  warnings: string[];
  recentEvents: Array<{
    id: string;
    category: string;
    provider: string;
    units: number;
    unit: string;
    usageSource: 'provider_reported' | 'estimated_unreported';
    status: string;
    errorMessage: string | null;
    createdAt: string;
  }>;
  cloudinaryTracked?: {
    dataSource: 'tracked_metadata_estimate';
    videoCount: number;
    videoBytes: number;
    sceneImageCount: number;
    sceneImageBytes: number;
    characterRefCount: number;
    characterRefBytes: number;
    thumbnailCount: number;
    thumbnailBytes: number;
    totalStoredBytes: number;
    failedUploads: number;
    duplicateSkipped: number;
    retentionSafetyRule: string;
  };
}

export type PlanningBlockReason =
  | 'global_paused'
  | 'category_paused'
  | 'unverified_limit'
  | 'daily_limit_reached'
  | 'monthly_limit_reached'
  | 'missing_api_key'
  | null;

export interface QuotaPlanningCategoryDiagnostic {
  category: 'gemini_planning' | 'openrouter_planning';
  label: string;
  provider: string;
  resetTimezone: 'America/Los_Angeles' | 'UTC';
  verified: boolean;
  dailyLimit: number;
  monthlyLimit: number;
  dailyUsed: number;
  monthlyUsed: number;
  paused: boolean;
  verifiedAt: string | null;
  verifiedBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
  note: string;
  apiKeyConfigured: boolean;
  persistedSource: 'postgres' | 'file' | 'default';
  persistedVerified: boolean;
  persistedDailyLimit: number;
  persistedMonthlyLimit: number;
  runtimeMatchesPersisted: boolean;
  exactBlockReason: PlanningBlockReason;
  exactBlockMessage: string | null;
}

export interface QuotaDiagnosticsReport {
  checkedAt: string;
  runtimeEnvironment: 'production' | 'development' | 'test';
  persistenceBackend: 'postgres' | 'file';
  databaseConfigured: boolean;
  databaseConnected: boolean | null;
  lastPgReadAt: string | null;
  lastPgReadError: string | null;
  lastPgWriteAt: string | null;
  lastPgWriteError: string | null;
  pgConfigRowCount: number | null;
  configCacheTtlMs: number;
  localConfigFilePath: string;
  localConfigFileExists: boolean;
  globalPaused: boolean;
  planningCategories: QuotaPlanningCategoryDiagnostic[];
}

export interface CinematicCapacityReport {
  generatedAt: string;
  mode: 'realistic_cinematic_still_motion';
  target: {
    episodesPerDay: number;
    episodesPerMonth: number;
    episodeDurationMinutes: number;
    totalFinishedMinutesPerMonth: number;
    mandatoryPaidAiSpendUsd: 0;
  };
  benchmarkStatus: 'not_proven_until_real_authorized_benchmark';
  benchmarkNote: string;
  githubActions: {
    inspectedWorkflows: Array<{
      path: string;
      runnerType: string;
      timeoutMinutes: number;
      artifactRetentionDays: number;
      cacheEnabled: boolean;
      concurrencyGroup: string;
      cancelInProgress: boolean;
      retryStrategy: string;
    }>;
    measuredVsEstimated: Array<{
      metric: string;
      oneTenMinEpisode: string;
      thirtyTenMinEpisodes: string;
      dataSource: 'measured' | 'estimated';
    }>;
    planVisibilityCaveat: string;
  };
  cloudinary: {
    freeCreditsNote: string;
    multiBitrateMatrix: Array<{
      label: string;
      videoBitrateMbps: number;
      audioBitrateKbps: number;
      sizePer10MinMb: number;
      storage30EpisodesGb: number;
      fitsCloudinary25CreditsIf1xEgress: boolean;
    }>;
    estimatedImageAssets30EpisodesMb: number;
    retentionPolicyRules: string[];
  };
  distinctionNote: string;
}

export type VoiceEvaluationStatus = 'not_evaluated' | 'benchmark_pending' | 'ready' | 'failed';
export type GpuResourcePolicy = 'prefer_cpu_for_mithi' | 'prefer_gpu_when_healthy' | 'cpu_only';

export interface VoiceProviderCapability {
  providerId: string;
  displayName: string;
  modelName: string;
  license: {
    spdx: string;
    commercialUseAllowed: boolean;
    attributionRequired: boolean;
    notes: string;
  };
  configured: boolean;
  available: boolean;
  requiresPaidCredits: boolean;
  freeTierOnly: boolean;
  executionModes: Array<'cpu' | 'gpu'>;
  supportedLanguages: Array<'bn-BD' | 'en-US'>;
  voices: Array<{
    id: string;
    label: string;
    gender: 'female' | 'male' | 'neutral';
    languages: Array<'bn-BD' | 'en-US'>;
  }>;
  evaluationStatus: VoiceEvaluationStatus;
  qualityBenchmark: {
    sampleCount: number;
    lastEvaluatedAt: string | null;
    avgRealtimeFactor: number | null;
    avgLatencyMs: number | null;
    banglaSampleCount: number;
    englishSampleCount: number;
    humanListeningVerified: boolean;
    notes: string;
  };
  quota: {
    dailyMinuteLimit: number;
    monthlyMinuteLimit: number;
    dailyMinutesUsed: number;
    monthlyMinutesUsed: number;
    dailyRequestsUsed: number;
    monthlyRequestsUsed: number;
    quotaVerified: boolean;
    resetsNote: string;
  };
  missingPrerequisites: string[];
  notes: string;
}

export interface VoiceWorkerHealth {
  workerId: string;
  type: 'local_cpu' | 'http_cpu' | 'kaggle_gpu_notebook' | 'colab_gpu_notebook';
  displayName: string;
  device: 'cpu' | 'gpu';
  configured: boolean;
  available: boolean;
  healthy: boolean;
  endpointHost: string | null;
  gpuName: string | null;
  vramMb: number | null;
  freeQuotaRemainingMinutes: number | null;
  supportedProviders: string[];
  lastCheckedAt: string | null;
  error: string | null;
  lifecycleNote: string;
}

export type SpeechifyModelId = 'simba-3.5' | 'simba-english' | 'simba-multilingual';
export type SpeechifyLanguageCode = 'bn-BD' | 'bn';

export interface VoiceAutomationSettings {
  preferredProvider: string;
  speechifyModel?: SpeechifyModelId;
  speechifyLanguage?: SpeechifyLanguageCode;
  defaultCartoonLanguage: 'bn-BD' | 'en-US';
  defaultCinematicLanguage: 'bn-BD' | 'en-US';
  defaultVoices: {
    female: string;
    male: string;
    narrator: string;
  };
  gpuPolicy: GpuResourcePolicy;
  pauseWhenCapacityUnavailable: boolean;
  allowCrossModelMithiFallback?: boolean;
  allowGeminiOptionalFallback: boolean;
  dailyFreeMinuteCap: number;
  monthlyFreeMinuteCap: number;
  updatedAt: string;
  updatedBy: string | null;
}

export interface VoiceJobRecord {
  voiceJobId: string;
  idempotencyKey: string;
  episodeId: string;
  mode: ProductionMode;
  language: 'bn-BD' | 'en-US';
  preferredProvider: string;
  status: 'queued' | 'running' | 'paused' | 'completed' | 'failed';
  completedSegments: number;
  totalSegments: number;
  retryCount: number;
  pauseReason: string | null;
  errorMessage: string | null;
  actualAudioDurationSeconds: number;
  totalGenerationMs: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface VoiceSystemStatusSnapshot {
  settings: VoiceAutomationSettings;
  providers: VoiceProviderCapability[];
  workers: VoiceWorkerHealth[];
  quota: {
    dayUtc: string;
    monthUtc: string;
    dailyMinutesUsed: number;
    monthlyMinutesUsed: number;
    dailyFreeMinuteCap: number;
    monthlyFreeMinuteCap: number;
    dailyRequestsUsed: number;
    monthlyRequestsUsed: number;
    paidFallbackEnabled: false;
  };
  telemetry: {
    totalCompletedJobs: number;
    totalPausedJobs: number;
    avgGenerationMsPerSegment: number | null;
    avgAudioDurationSecondsPerSegment: number | null;
    avgRealtimeFactor: number | null;
  };
  bnReady?: boolean;
  readiness?: {
    ready: boolean;
    mithiHealthy: boolean;
    speechifyHealthy: boolean;
  };
  fallbackDiagnostics?: VoiceFallbackDiagnosticEntry[];
  recentJobs: VoiceJobRecord[];
}

export interface VoiceFallbackDiagnosticEntry {
  id: string;
  timestamp: string;
  source: 'pipeline' | 'voice_manager' | 'tts_route' | 'auto_resume';
  episodeId: string | null;
  voiceJobId: string | null;
  segmentId: string | null;
  characterId: string | null;
  characterName: string | null;
  language: string;
  primaryProvider: string;
  fallbackProvider: string;
  reason: string;
  mithiHealthy: boolean;
  mithiLatencyMs: number | null;
  speechifySucceeded: boolean;
  speechifyError: string | null;
}

export interface SpeechifyDebugSynthesisAttempt {
  attempt: number;
  endpoint: string;
  voiceId: string;
  language: string;
  model: string | null;
  statusCode: number | null;
  ok: boolean;
  contentType: string | null;
  audioBytes: number;
  errorBody: string | null;
}

export interface SpeechifyFemaleProbeResult {
  voiceId: string;
  gender: 'male' | 'female' | 'neutral';
  locale: string;
  statusCode: number | null;
  ok: boolean;
  audioBytes: number;
  errorBody: string | null;
}

export interface BanglaPronunciationEntry {
  id: string;
  ownerUserId: string | null;
  sourceWord: string;
  spokenReplacement: string;
  matchCase: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SpeechifyDebugReport {
  checkedAt: string;
  apiKeyConfigured: boolean;
  apiKeyLength: number;
  voicesEndpoint: string;
  voicesStatusCode: number | null;
  totalVoiceCount: number;
  countsByLocale: Record<string, number>;
  allVoices: Array<{ id: string; display_name: string; gender: 'male' | 'female' | 'neutral'; locale: string }>;
  bnVoiceCount: number;
  banglaMaleCount: number;
  banglaFemaleCount: number;
  banglaMaleVoices: Array<{ id: string; display_name: string; gender: 'male' | 'female' | 'neutral'; locale: string }>;
  banglaFemaleVoices: Array<{ id: string; display_name: string; gender: 'male' | 'female' | 'neutral'; locale: string }>;
  sampleBnVoices: Array<{ id: string; gender: 'male' | 'female' | 'neutral'; locale: string }>;
  voicesErrorBody: string | null;
  testPhrase: string;
  testSynthesis: SpeechifyDebugSynthesisAttempt | null;
  synthesisAttempts: SpeechifyDebugSynthesisAttempt[];
  femaleBanglaProbe: SpeechifyFemaleProbeResult[];
  workingFemaleBanglaVoices: string[];
}

export type SubtitleStyle = 'word_highlight' | 'full_line';
export type SubtitleTextSize = 'small' | 'medium' | 'large';
export type LogoPosition = 'top_right' | 'top_left' | 'bottom_right' | 'bottom_left';
export type LogoSize = 'small' | 'medium' | 'large';

export interface ChannelMediaSettings {
  schemaVersion: 1;
  subtitles: {
    enabled: boolean;
    style: SubtitleStyle;
    textSize: SubtitleTextSize;
  };
  logo: {
    enabled: boolean;
    position: LogoPosition;
    size: LogoSize;
    opacity: number;
    circularCrop?: boolean;
    logo: {
      filename: string;
      originalName: string;
      mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
      sizeBytes: number;
      sha256: string;
      uploadedAt: string;
    } | null;
  };
  policy: {
    madeForKids: boolean;
    realPeopleConsented: string[];
  };
  updatedAt: string;
  logoExists?: boolean;
  logoUrl?: string | null;
}

export type PolicyCheckStatus = 'pass' | 'warning' | 'problem';

export interface MonetizationPolicyReport {
  schemaVersion: 1;
  checkedAt: string;
  overallStatus: PolicyCheckStatus;
  aiDisclosureNeeded: boolean;
  madeForKids: boolean;
  maxSimilarityScore: number;
  similarRunId: string | null;
  checks: Array<{
    id: string;
    label: string;
    status: PolicyCheckStatus;
    reason: string;
  }>;
  metadata: {
    title: string;
    description: string;
    tags: string[];
    aiDisclosureNeeded: boolean;
    madeForKids: boolean;
    youtubeNotes: string;
    facebookNotes: string;
  };
  disclaimer: string;
}

export type RegisteredArtworkProviderId =
  | 'sogni-krea-2-turbo'
  | 'cloudflare-leonardo-phoenix'
  | 'cloudflare-leonardo-lucid'
  | 'sensenova-u1.6-lite'
  | 'flux-2-klein-4b';

export type ArtworkTaskType =
  | 'character_generation'
  | 'character_editing'
  | 'environment_artwork'
  | 'props_generation'
  | 'thumbnails';

export interface SogniAccountEligibilitySnapshot {
  checkedAt: string;
  username: string | null;
  emailVerified: boolean;
  paymentVerifiedOrExempt: boolean;
  requiresPaymentVerification: boolean;
  freeSparkAvailable: number;
  premiumSparkBalance: number;
  settledSparkBalance: number;
  totalNetSparkBalance: number;
  sogniTokenBalance: number;
  eligibleForFreeGeneration: boolean;
  blockingReason: string | null;
  statusCategory?: 'verified_eligible' | 'blocked_free_eligibility' | 'missing_credentials' | 'policy_blocked';
}

export interface SogniSparkReservePolicy {
  reserveRatio: number;
  reservedSpark: number;
  spendableSpark: number;
  remainingDaysInCycle: number;
  sustainableDailyAllowance: number;
  dailyPacingEnforced: boolean;
}

export interface SogniSparkMonthlyStatus {
  monthUtc: string;
  dayUtc: string;
  resetsAtMonthlyUtc: string;
  hardFreeMonthlyLimitSpark: number;
  effectiveMonthlyLimitSpark: number;
  effectiveDailyLimitSpark: number | null;
  maxSpendUsd: 0;
  freeCreditOnlyMode: true;
  paidSparkBlocked: boolean;
  paidFallbackEnabled: false;
  monthlyAccountedSpark: number;
  monthlyEstimatedOnlySpark: number;
  monthlySettledSpark: number;
  dailyAccountedSpark: number;
  remainingMonthlySpark: number;
  remainingDailySpark: number | null;
  pausedQuotaExhausted: boolean;
  inFlightCount: number;
  quotaBlockedCountMonth: number;
  recordCountMonth: number;
  accountSnapshot: SogniAccountEligibilitySnapshot | null;
  reservePolicy?: SogniSparkReservePolicy;
}

export interface WorkersAiDailyNeuronStatus {
  dayUtc: string;
  hardFreeLimitNeurons: number;
  effectiveDailyLimitNeurons: number;
  paidPlanBlocked?: boolean;
  reportedNeuronsUsed?: number;
  estimatedUnreportedNeurons?: number;
  externalFluxReportedNeurons?: number;
  externalFluxEstimatedUnreportedNeurons?: number;
  graphqlReportedDailyNeurons?: number | null;
  graphqlSyncedAt?: string | null;
  totalAccountedNeurons: number;
  remainingNeurons: number;
  recordCountToday: number;
  quotaBlockedCountToday: number;
  inFlightCount?: number;
  usageIsFullyConfirmed?: boolean;
  // Optional legacy aliases in case an older payload sends these keys
  resetsAtUtc?: string;
  hardFreeDailyLimitNeurons?: number;
  estimatedOnlyNeurons?: number;
  inFlightNeurons?: number;
  paidFallbackEnabled?: false;
}

export interface RegisteredArtworkProviderView {
  providerId: RegisteredArtworkProviderId;
  displayName: string;
  modelId: string;
  enabled: boolean;
  priority: number;
  dailyGenerationLimit: number;
  monthlyGenerationLimit: number;
  maxDailySpendUsd: 0;
  maxMonthlySpendUsd: 0;
  defaultWidth: number;
  defaultHeight: number;
  defaultSteps: number;
  paused: boolean;
  pauseReason: string | null;
  supportedTasks: ArtworkTaskType[];
  capabilities: {
    supportsTextToImage: boolean;
    supportsImageToImage: boolean;
    supportsReferenceConditioning: boolean;
    supportsTransparency: boolean;
    forbiddenForCartoonArtwork: boolean;
  };
  freeTierSummary: string;
  commercialLicenseNote: string;
  updatedAt: string;
  configuredInEnv: boolean;
  eligibleForRuntime: boolean;
  runtimeBlockReasons: string[];
  dailyUsedCount: number;
  monthlyUsedCount: number;
}

export interface ArtworkErrorLogEntry {
  id: string;
  providerId: RegisteredArtworkProviderId;
  task: ArtworkTaskType | string;
  message: string;
  occurredAt: string;
}

export interface ArtworkGenerationHistoryEntry {
  id: string;
  providerId: RegisteredArtworkProviderId;
  modelId: string;
  task: ArtworkTaskType | string;
  requestId: string;
  status: 'succeeded' | 'failed' | 'quota_blocked' | 'policy_blocked';
  dayUtc: string;
  monthUtc: string;
  sparkUsed: number | null;
  neuronsUsed: number | null;
  costUsd: 0;
  cloudinaryUrl: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface ArtworkProviderRegistrySnapshot {
  checkedAt: string;
  dayUtc: string;
  monthUtc: string;
  maxSpendUsd: 0;
  paidFallbackEnabled: false;
  providers: RegisteredArtworkProviderView[];
  routing: Record<ArtworkTaskType, RegisteredArtworkProviderId[]>;
  budgets: {
    sogniSpark: SogniSparkMonthlyStatus;
    cloudflareNeurons: WorkersAiDailyNeuronStatus;
  };
  recentErrors: ArtworkErrorLogEntry[];
  recentHistory: ArtworkGenerationHistoryEntry[];
}

export type ArtworkLibraryCategory =
  | 'characters'
  | 'character_views'
  | 'expressions'
  | 'visemes'
  | 'rig_parts'
  | 'environments'
  | 'props'
  | 'reference_images'
  | 'approved_production_assets';

export type ArtworkProvenanceSource = 'ai_generated' | 'artist_created' | 'licensed_free';

export interface ArtworkProvenanceMetadata {
  source: ArtworkProvenanceSource;
  providerId?: string;
  modelId?: string;
  artistOrAuthor?: string;
  license: string;
  commercialUseAllowed: boolean;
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
  overallPercentage: number;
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
  targetMonthlyMinutes: number;
  targetDailyMinutes: number;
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
