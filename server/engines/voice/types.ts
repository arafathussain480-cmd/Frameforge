import type { ProductionMode } from '../../types.ts';
import type { SupportedVoiceLanguage, VoiceDeliveryEmotion } from '../voiceLanguage.ts';

export type VoiceProviderId = 'mithi-v2-flash' | 'mithi-tiny' | (string & {});

export type VoiceExecutionDevice = 'cpu' | 'gpu';

export type VoiceWorkerType =
  | 'local_cpu'
  | 'http_cpu'
  | 'kaggle_gpu_notebook'
  | 'colab_gpu_notebook';

export type VoiceEvaluationStatus =
  | 'not_evaluated'
  | 'benchmark_pending'
  | 'ready'
  | 'failed';

export type GpuResourcePolicy =
  | 'prefer_cpu_for_mithi'
  | 'prefer_gpu_when_healthy'
  | 'cpu_only';

export interface VoiceProviderLicenseInfo {
  spdx: string;
  commercialUseAllowed: boolean;
  attributionRequired: boolean;
  notes: string;
}

export interface VoiceOptionSpec {
  id: string;
  label: string;
  gender: 'female' | 'male' | 'neutral';
  languages: SupportedVoiceLanguage[];
}

export interface VoiceQualityBenchmarkSummary {
  sampleCount: number;
  lastEvaluatedAt: string | null;
  avgRealtimeFactor: number | null;
  avgLatencyMs: number | null;
  banglaSampleCount: number;
  englishSampleCount: number;
  humanListeningVerified: boolean;
  notes: string;
}

export interface VoiceProviderQuotaStatus {
  dailyMinuteLimit: number;
  monthlyMinuteLimit: number;
  dailyRequestLimit: number;
  monthlyRequestLimit: number;
  dailyMinutesUsed: number;
  monthlyMinutesUsed: number;
  dailyRequestsUsed: number;
  monthlyRequestsUsed: number;
  quotaVerified: boolean;
  resetsNote: string;
}

export interface VoiceProviderCapability {
  providerId: VoiceProviderId;
  displayName: string;
  modelName: string;
  license: VoiceProviderLicenseInfo;
  configured: boolean;
  available: boolean;
  requiresPaidCredits: boolean;
  freeTierOnly: boolean;
  executionModes: VoiceExecutionDevice[];
  supportedLanguages: SupportedVoiceLanguage[];
  voices: VoiceOptionSpec[];
  evaluationStatus: VoiceEvaluationStatus;
  qualityBenchmark: VoiceQualityBenchmarkSummary;
  quota: VoiceProviderQuotaStatus;
  missingPrerequisites: string[];
  notes: string;
  /** Honest feature support flags for Phase 4/5 provider capability reporting. */
  supportsSpeechGeneration?: boolean;
  supportsNativeEmotionControl?: boolean;
  supportsNativePitchControl?: boolean;
  supportsNativeSpeedControl?: boolean;
}

export interface VoiceWorkerHealth {
  workerId: string;
  type: VoiceWorkerType;
  displayName: string;
  device: VoiceExecutionDevice;
  configured: boolean;
  available: boolean;
  healthy: boolean;
  endpointHost: string | null;
  gpuName: string | null;
  vramMb: number | null;
  freeQuotaRemainingMinutes: number | null;
  supportedProviders: VoiceProviderId[];
  supportedLanguagesByProvider?: Record<string, SupportedVoiceLanguage[]>;
  modelStatuses?: Record<
    string,
    {
      available: boolean;
      loaded: boolean;
      modelRepo: string;
      missingFiles: string[];
    }
  >;
  lastCheckedAt: string | null;
  error: string | null;
  lifecycleNote: string;
}

export type SpeechifyModelId = 'simba-3.5' | 'simba-english' | 'simba-multilingual';
export type SpeechifyLanguageCode = 'bn-BD' | 'bn';

export interface VoiceAutomationSettings {
  preferredProvider: 'auto' | VoiceProviderId;
  speechifyModel: SpeechifyModelId;
  speechifyLanguage: SpeechifyLanguageCode;
  defaultCartoonLanguage: SupportedVoiceLanguage;
  defaultCinematicLanguage: SupportedVoiceLanguage;
  defaultVoices: {
    female: string;
    male: string;
    narrator: string;
  };
  gpuPolicy: GpuResourcePolicy;
  pauseWhenCapacityUnavailable: boolean;
  allowCrossModelMithiFallback: boolean;
  /** @deprecated Gemini TTS is permanently disabled; always coerced to false. */
  allowGeminiOptionalFallback: false;
  dailyFreeMinuteCap: number;
  monthlyFreeMinuteCap: number;
  updatedAt: string;
  updatedBy: string | null;
}

export interface VoiceSegmentInput {
  segmentId: string;
  lineId: string;
  sceneId: string;
  segmentIndex: number;
  totalSegmentsForLine: number;
  speakerId: string;
  characterName: string;
  characterProfileId?: string | null;
  requestedVoiceId: string;
  characterVoiceStyle?: string | null;
  isNarrator: boolean;
  language: SupportedVoiceLanguage;
  emotion: VoiceDeliveryEmotion;
  text: string;
  pauseAfterMs: number;
  startOffsetSeconds?: number;
  expectedDurationSeconds?: number;
  pitchSemitones?: number;
  speakingSpeed?: number;
  pronunciationMap?: Record<string, string>;
}

export interface VoiceSegmentCheckpoint {
  segmentId: string;
  lineId: string;
  sceneId: string;
  segmentIndex: number;
  totalSegmentsForLine: number;
  speakerId: string;
  characterName: string;
  voiceId: string;
  language: SupportedVoiceLanguage;
  emotion: VoiceDeliveryEmotion;
  text: string;
  cacheKey: string;
  status: 'pending' | 'synthesizing' | 'completed' | 'failed' | 'paused';
  providerUsed: string | null;
  workerId: string | null;
  executionDevice: VoiceExecutionDevice | null;
  modelUsed: string | null;
  wavPath: string | null;
  durationSeconds: number | null;
  elapsedGenerationMs: number | null;
  pauseAfterMs: number;
  startOffsetSeconds: number;
  cached: boolean;
  retryCount: number;
  error: string | null;
  postProcessing?: {
    pitchSemitones: number;
    speakingSpeed: number;
    nativeEmotionControl: boolean;
    acousticPostProcessingApplied: boolean;
  };
  updatedAt: string;
}

export type VoiceJobStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed';

export interface VoiceFailureDiagnostic {
  timestamp: string;
  segmentId: string;
  providerId: string | null;
  workerId: string | null;
  errorCode: string;
  httpStatus?: number | null;
  attempt: number;
  transient: boolean;
  message: string;
}

export interface VoiceJobRecord {
  voiceJobId: string;
  idempotencyKey: string;
  episodeId: string;
  mode: ProductionMode;
  language: SupportedVoiceLanguage;
  preferredProvider: 'auto' | VoiceProviderId;
  status: VoiceJobStatus;
  stage?: 'queued' | 'probing' | 'synthesizing' | 'merging' | 'assembling' | 'completed' | 'paused' | 'failed';
  progressPercent?: number;
  completedSegments: number;
  totalSegments: number;
  retryCount: number;
  pauseReason: string | null;
  errorMessage: string | null;
  actualAudioDurationSeconds: number;
  totalGenerationMs: number;
  mixedEpisodeWavPath: string | null;
  mergedLineWavPaths?: Record<string, string>;
  failureDiagnostics?: VoiceFailureDiagnostic[];
  segments: VoiceSegmentCheckpoint[];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface VoiceUsageEvent {
  id: string;
  voiceJobId: string;
  episodeId: string;
  segmentId: string;
  providerId: VoiceProviderId;
  workerId: string;
  executionDevice: VoiceExecutionDevice;
  language: SupportedVoiceLanguage;
  audioDurationSeconds: number;
  generationMs: number;
  cached: boolean;
  status: 'succeeded' | 'failed' | 'paused_no_capacity';
  errorMessage: string | null;
  createdAt: string;
}

export interface VoiceQualitySampleRecord {
  id: string;
  providerId: VoiceProviderId;
  language: SupportedVoiceLanguage;
  voiceId: string;
  executionDevice: VoiceExecutionDevice;
  audioDurationSeconds: number;
  generationMs: number;
  realtimeFactor: number;
  rmsAmplitude: number;
  peakAmplitude: number;
  humanListeningVerified: boolean;
  notes: string;
  createdAt: string;
}

export interface VoiceSynthesizeSegmentRequest {
  segment: VoiceSegmentInput;
  worker?: VoiceWorkerHealth | null;
  preferredDevice?: VoiceExecutionDevice;
  expressive?: boolean;
}

export interface VoiceSynthesizeSegmentResult {
  wavBuffer: Buffer;
  sampleRate: number;
  channels: number;
  durationSeconds: number;
  elapsedMs: number;
  providerId: VoiceProviderId;
  modelUsed: string;
  voiceUsed: string;
  executionDevice: VoiceExecutionDevice;
  workerId: string;
  metadata?: Record<string, unknown>;
}

export class VoiceProviderError extends Error {
  public readonly code:
    | 'NOT_CONFIGURED'
    | 'DEPENDENCIES_MISSING'
    | 'WORKER_UNHEALTHY'
    | 'RATE_LIMITED'
    | 'TIMEOUT'
    | 'QUOTA_EXHAUSTED'
    | 'PAID_BLOCKED'
    | 'TRANSIENT_FAILURE'
    | 'INVALID_AUDIO'
    | 'SYNTHESIS_FAILED';
  public readonly transient: boolean;
  public readonly recoverableWithFallback: boolean;
  public readonly httpStatus?: number;
  public readonly retryAfterMs?: number;

  constructor(
    message: string,
    opts: {
      code: VoiceProviderError['code'];
      transient?: boolean;
      recoverableWithFallback?: boolean;
      httpStatus?: number;
      retryAfterMs?: number;
    },
  ) {
    super(message);
    this.code = opts.code;
    this.transient = Boolean(opts.transient);
    this.recoverableWithFallback = Boolean(opts.recoverableWithFallback);
    this.httpStatus = opts.httpStatus;
    this.retryAfterMs = opts.retryAfterMs;
  }
}

export interface VoiceSynthesisProvider {
  readonly id: VoiceProviderId;
  readonly displayName: string;
  readonly modelName: string;
  readonly license: VoiceProviderLicenseInfo;
  readonly requiresPaidCredits: boolean;
  readonly freeTierOnly: boolean;
  readonly supportedLanguages: SupportedVoiceLanguage[];
  readonly executionModes: VoiceExecutionDevice[];
  readonly voices: VoiceOptionSpec[];

  getCapability(ctx: {
    dailyMinutesUsed: number;
    monthlyMinutesUsed: number;
    dailyRequestsUsed: number;
    monthlyRequestsUsed: number;
    dailyMinuteLimit: number;
    monthlyMinuteLimit: number;
    evaluationStatus: VoiceEvaluationStatus;
    qualityBenchmark: VoiceQualityBenchmarkSummary;
    workers: VoiceWorkerHealth[];
  }): Promise<VoiceProviderCapability>;

  mapVoiceId(requestedVoice: string, isNarrator: boolean, language: SupportedVoiceLanguage): string;

  synthesizeSegment(req: VoiceSynthesizeSegmentRequest): Promise<VoiceSynthesizeSegmentResult>;
}

export interface GpuManagerDecision {
  eligible: boolean;
  chosenProviderId: VoiceProviderId | null;
  chosenWorker: VoiceWorkerHealth | null;
  executionDevice: VoiceExecutionDevice | null;
  fallbackCandidates: Array<{ providerId: VoiceProviderId; worker: VoiceWorkerHealth | null; device: VoiceExecutionDevice }>;
  pauseReason: string | null;
  explanation: string;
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
  externalCapabilities?: {
    geminiTts: {
      configured: boolean;
      enabled: false;
      supportsSpeechGeneration: true;
      supportsNativeEmotionControl: true;
      statusReason: string;
    };
    openRouterTts: {
      configured: boolean;
      enabled: false;
      supportsSpeechGeneration: false;
      capability: 'text_chat_completions_only';
      note: string;
    };
  };
  bnReady?: boolean;
  readiness?: {
    ready: boolean;
    mithiHealthy: boolean;
    speechifyHealthy: boolean;
  };
  fallbackDiagnostics?: Array<{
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
  }>;
  recentJobs: VoiceJobRecord[];
}
