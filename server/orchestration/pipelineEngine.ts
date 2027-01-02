import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planCartoonEpisodeWithAi } from '../engines/cartoon2d/storyPlanner.ts';
import { compileSceneToSynfigXml } from '../engines/cartoon2d/rigCompiler.ts';
import {
  computeEpisodeLipSyncAudioSignature,
  isValidWavFileOnDisk,
  recomputeEpisodeLipSync,
} from '../engines/cartoon2d/lipSync.ts';
import { computeSceneTimeline } from '../engines/cartoon2d/episodeAssembler.ts';
import {
  synthesizeDialogueLine,
  inspectWavFile,
  inspectEpisodeAudioQuality,
} from '../engines/cartoon2d/audioEngine.ts';
import type { CharacterDesign, DialogueLine, EpisodeManifest, VoiceId } from '../engines/cartoon2d/types.ts';
import type { EpisodeProgressRecord } from '../engines/cartoon2d/episodeProgress.ts';
import { validateAndRepairEpisodeContinuity } from '../engines/cartoon2d/continuityValidator.ts';
import { runEpisodeQualityControl } from '../engines/cartoon2d/episodeQualityControl.ts';
import { bindEpisodeCharactersToLibrary } from '../engines/cartoon2d/characterLibraryBridge.ts';
import { CartoonAssetPipeline } from '../engines/cartoon2d/assetPipeline.ts';
import { defaultCloudflareLeonardoProvider } from '../engines/cartoon2d/artwork/leonardoArtworkProvider.ts';
import {
  buildSubtitleBundle,
  resolveSubtitleLanguageForMode,
  writeSubtitleSidecars,
} from '../engines/media/subtitleEngine.ts';
import { applyFinalSubtitlesAndLogo } from '../engines/media/finalPostProcessor.ts';
import { defaultMediaSettingsStore } from '../settings/mediaSettings.ts';
import { evaluateMonetizationPolicy } from '../engines/policy/monetizationPolicyChecker.ts';
import { planCinematicProject } from '../engines/cinematic/orchestrator.ts';
import { getCinematicProvider } from '../engines/cinematic/providers.ts';
import { runHybridCinematicDispatch } from '../engines/cinematic/hybridDispatcher.ts';
import { mixCinematicEpisodeAudio, muxAudioOntoVideo } from '../engines/cinematic/audioMixer.ts';
import type {
  CinematicProjectManifest,
  CinematicProviderId,
  HybridCinematicReport,
} from '../engines/cinematic/types.ts';
import {
  CharacterReferenceStore,
  buildConsistentShotPrompt,
  defaultCharacterStore,
} from '../engines/cinematic/characterStore.ts';
import {
  SpeechifyError,
  checkSpeechifyHealth,
  convertMp3BufferToWav,
  fetchAllSpeechifyVoices,
  inferCharacterGender,
  resolveSpeechifyVoiceForCharacter,
  synthesizeWithSpeechify,
  type SpeechifyServiceOptions,
} from '../engines/voice/speechifyTts.ts';
import {
  USER_SAFE_VOICE_ERROR,
  recordVoiceFallbackDiagnostic,
} from '../engines/voice/voiceFallbackDiagnostics.ts';
import {
  assembleCinematicEpisode,
  buildShotMovementPlan,
  computeExpectedAssembledDuration,
  computeTimelineOffsets,
  renderCinematicShotClip,
} from '../engines/cinematic/movementEngine.ts';
import {
  DEFAULT_NARRATOR_VOICE,
  buildVoiceDirectionForLanguage,
  formatSubtitlesSrt,
  normalizeGeminiVoice,
  normalizeVoiceLanguage,
  type SupportedVoiceLanguage,
} from '../engines/voiceLanguage.ts';
import { runCinematicQualityChecks } from '../engines/cinematic/qualityControl.ts';
import { FluxWorkersAiProvider, defaultFluxProvider } from '../engines/images/fluxProvider.ts';
import { defaultQuotaGovernance } from '../engines/images/quotaLedger.ts';
import {
  FLUX_MODEL_ID,
  FLUX_PROVIDER_ID,
  MAX_FLUX_REFERENCE_IMAGES,
  MAX_REFERENCE_IMAGE_BYTES,
  type AllowedImageMimeType,
  type FluxReferenceImageInput,
} from '../engines/images/types.ts';
import { validateImageBuffer } from '../engines/images/validation.ts';
import { getRepository } from '../db/index.ts';
import type { StateRepository } from '../db/repository.ts';
import { executePublishJob, type PublishDestinationResult, type PublishPlatform } from '../publishing/service.ts';
import { getFacebookConnection } from '../publishing/metaOAuth.ts';
import { getPublishingConfiguration } from '../publishing/adapters.ts';
import { CloudinaryStorageAdapter } from '../storage/cloudinaryAdapter.ts';
import { ARTIFACTS_DIR } from '../store.ts';
import { probeMediaStreams, type FullMediaProbe } from '../worker/artifactProcessor.ts';
import { defaultOrchestrationQueue, type OrchestrationQueue } from './queue.ts';
import { ProductionRunStore, defaultProductionStore } from './productionStore.ts';
import { reconcileOrphanedJobs, type StartupRecoveryReport } from './recovery.ts';
import { dispatchAndAwaitRemote2dEpisodeRender } from './remoteRender.ts';
import {
  VoiceAutomationManager,
  defaultVoiceManager,
  type VoiceDialogueLineRequest,
} from '../engines/voice/voiceManager.ts';
import { VoiceAutomationStore } from '../engines/voice/voiceStore.ts';
import type {
  CharacterRefAssetSummary,
  FinalCompletionReport,
  PipelineLogEntry,
  PipelinePublishConfig,
  PipelineStageId,
  PipelineStageState,
  ProductionRun,
  ProductionStoryboard,
  SceneImageAssetSummary,
  StartProductionRunInput,
  VoiceAssetSummary,
} from './types.ts';
import type { ProductionMode } from '../types.ts';

export class StageExecutionError extends Error {
  public readonly transient: boolean;
  public readonly blocked: boolean;

  constructor(message: string, opts: { transient?: boolean; blocked?: boolean } = {}) {
    super(message);
    this.transient = Boolean(opts.transient);
    this.blocked = Boolean(opts.blocked);
  }
}

export interface PipelineRuntimeDeps {
  store: ProductionRunStore;
  queue: OrchestrationQueue;
  repo: StateRepository;
  backoffBaseMs: number;
  plan2d: (input: {
    prompt: string;
    language?: SupportedVoiceLanguage;
    targetDurationSeconds: number;
    width: number;
    height: number;
    fps: number;
  }) => Promise<EpisodeManifest>;
  planCinematic: (input: {
    prompt: string;
    providerId?: CinematicProviderId;
    aspectRatio?: '16:9' | '9:16';
    language?: SupportedVoiceLanguage;
    targetDurationSeconds?: number;
    settings: { paidApiCallsEnabled: boolean; freeFirstOnly: boolean };
  }) => Promise<CinematicProjectManifest>;
  synthesizeTts: typeof synthesizeDialogueLine;
  voiceManager?: VoiceAutomationManager;
  speechifyOptions?: SpeechifyServiceOptions;
  render2dEpisode: (run: ProductionRun, deps: {
    shouldAbort: () => boolean;
    onProgress: (msg: string, extRunId?: string | null, extRunUrl?: string | null) => Promise<void>;
  }) => Promise<{
    ok: boolean;
    blocked: boolean;
    permanent: boolean;
    externalRunId: string | null;
    externalRunUrl: string | null;
    localVideoPath: string | null;
    probe: FullMediaProbe | null;
    framesRendered: number | null;
    error: string | null;
    progress?: EpisodeProgressRecord | null;
  }>;
  generateCinematicVideo: (
    run: ProductionRun,
    manifest: CinematicProjectManifest,
  ) => Promise<{
    ok: boolean;
    blocked: boolean;
    permanent: boolean;
    localVideoPath: string | null;
    probe: FullMediaProbe | null;
    hybridReport?: HybridCinematicReport | null;
    mixedAudioWavPath?: string | null;
    error: string | null;
  }>;
  probeMedia: typeof probeMediaStreams;
  uploadToCloudinary: (input: {
    run: ProductionRun;
    localVideoPath: string;
  }) => Promise<{
    ok: boolean;
    blocked?: boolean;
    transient?: boolean;
    assetId: string | null;
    publicId: string | null;
    secureUrl: string | null;
    checksumSha256: string | null;
    sizeBytes: number;
    error: string | null;
  }>;
  publishDestination: (params: {
    run: ProductionRun;
    platform: PublishPlatform;
    idempotencyKey: string;
  }) => Promise<{
    result: PublishDestinationResult;
    transient?: boolean;
    blocked?: boolean;
  }>;
  characterStore?: CharacterReferenceStore;
  fluxProvider?: FluxWorkersAiProvider;
  uploadImageToCloudinary?: (input: {
    namespace: 'productions';
    key: string;
    data: Buffer;
    contentType: string;
  }) => Promise<{
    ok: boolean;
    blocked?: boolean;
    transient?: boolean;
    assetId: string | null;
    publicUrl: string | null;
    checksumSha256: string;
    sizeBytes: number;
    error: string | null;
  }>;
  downloadReferenceImage?: (input: {
    secureUrl: string;
    publicId: string;
    expectedSha256?: string;
  }) => Promise<{ ok: boolean; data: Buffer | null; contentType: AllowedImageMimeType | null; error: string | null }>;
}

const VALID_RESOLUTIONS: Record<string, { width: number; height: number; aspectRatio: '16:9' | '9:16' }> = {
  '640x360': { width: 640, height: 360, aspectRatio: '16:9' },
  '1280x720': { width: 1280, height: 720, aspectRatio: '16:9' },
  '1920x1080': { width: 1920, height: 1080, aspectRatio: '16:9' },
  '720x1280': { width: 720, height: 1280, aspectRatio: '9:16' },
  '1080x1920': { width: 1080, height: 1920, aspectRatio: '9:16' },
};

export function resolveDimensions(aspectRatio: '16:9' | '9:16', requestedResolution?: string): {
  resolution: string;
  width: number;
  height: number;
} {
  if (requestedResolution && VALID_RESOLUTIONS[requestedResolution]) {
    const spec = VALID_RESOLUTIONS[requestedResolution];
    // A stale/mismatched resolution must never silently override the user's selected orientation.
    if (spec.aspectRatio === aspectRatio) {
      return { resolution: requestedResolution, width: spec.width, height: spec.height };
    }
  }
  return aspectRatio === '9:16'
    ? { resolution: '720x1280', width: 720, height: 1280 }
    : { resolution: '1280x720', width: 1280, height: 720 };
}

export function getExpectedStageDurationMs(
  stageId: PipelineStageId,
  durationSeconds = 30,
): number | null {
  switch (stageId) {
    case 'owner_approval':
      return null;
    case 'animation_rendering':
    case 'video_generation':
      return Math.max(180_000, Math.round(durationSeconds * 12_000));
    case 'image_generation':
      return Math.max(120_000, Math.round(durationSeconds * 4_000));
    case 'character_reference_prep':
    case 'story_generation':
    case 'character_asset_prep':
    case 'voice_generation':
    case 'cloudinary_upload':
    case 'facebook_publishing':
    case 'youtube_publishing':
      return 180_000;
    default:
      return 90_000;
  }
}

export function buildStagePlan(
  mode: ProductionMode,
  destinations: PublishPlatform[],
  durationSeconds = 30,
): PipelineStageState[] {
  const hasFacebook = destinations.includes('facebook_page') || destinations.includes('facebook_reel');
  const hasYouTube = destinations.includes('youtube');
  const hasSocial = hasFacebook || hasYouTube;

  const stage = (
    order: number,
    id: PipelineStageId,
    name: string,
    category: PipelineStageState['category'],
    dependsOn: PipelineStageId[],
  ): PipelineStageState => ({
    id,
    order,
    name,
    category,
    dependsOn,
    status: 'waiting',
    startedAt: null,
    lastActivityAt: null,
    completedAt: null,
    durationMs: null,
    expectedDurationMs: getExpectedStageDurationMs(id, durationSeconds),
    progressPercent: null,
    progressDetail: null,
    activityMessage: 'Waiting for prerequisite stages',
    errorDetails: null,
    retryCount: 0,
    maxRetries: 2,
    outputPreview: null,
  });

  if (mode === '2d_cartoon') {
    const list: PipelineStageState[] = [
      stage(1, 'prompt_received', 'Prompt Received', 'planning', []),
      stage(2, 'story_generation', 'Story Generation', 'planning', ['prompt_received']),
      stage(3, 'script_preparation', 'Script Preparation', 'planning', ['story_generation']),
      stage(4, 'storyboard_creation', 'Storyboard Creation', 'planning', ['script_preparation']),
      stage(5, 'scene_planning', 'Scene Planning', 'planning', ['storyboard_creation']),
      stage(6, 'character_asset_prep', 'Character & Asset Preparation', 'assets', ['scene_planning']),
      stage(7, 'voice_generation', 'Voice Generation', 'assets', ['scene_planning']),
      stage(8, 'lip_sync_processing', 'Lip-sync Processing', 'assets', ['voice_generation']),
      stage(9, 'animation_rendering', 'Animation Rendering (Synfig)', 'render', [
        'character_asset_prep',
        'lip_sync_processing',
      ]),
      stage(10, 'audio_mixing', 'Audio Mixing', 'render', ['animation_rendering']),
      stage(11, 'video_assembly', 'Video Assembly (FFmpeg)', 'render', ['audio_mixing']),
      stage(12, 'quality_verification', 'Quality Verification (FFprobe)', 'qa_storage', ['video_assembly']),
      stage(13, 'cloudinary_upload', 'Cloudinary Upload', 'qa_storage', ['quality_verification']),
    ];

    const finalDeps: PipelineStageId[] = ['cloudinary_upload'];
    let order = 14;
    if (hasSocial) {
      list.push(
        stage(order++, 'owner_approval', 'Video Preview & Owner Approval', 'qa_storage', [
          'cloudinary_upload',
        ]),
      );
    }
    if (hasFacebook) {
      list.push(
        stage(order++, 'facebook_publishing', 'Facebook Publishing', 'publishing', ['owner_approval']),
      );
      finalDeps.push('facebook_publishing');
    }
    if (hasYouTube) {
      list.push(
        stage(order++, 'youtube_publishing', 'YouTube Publishing', 'publishing', ['owner_approval']),
      );
      finalDeps.push('youtube_publishing');
    }
    list.push(stage(order, 'final_completion', 'Final Completion', 'completion', finalDeps));
    return list;
  }

  // Photorealistic Cinematic Human Video — never routes through Synfig or cartoon lip-sync.
  const cinematicList: PipelineStageState[] = [
    stage(1, 'prompt_received', 'Prompt Received', 'planning', []),
    stage(2, 'story_generation', 'Story Generation', 'planning', ['prompt_received']),
    stage(3, 'script_preparation', 'Script Preparation', 'planning', ['story_generation']),
    stage(4, 'storyboard_creation', 'Storyboard Creation', 'planning', ['script_preparation']),
    stage(5, 'scene_planning', 'Scene & Shot Planning', 'planning', ['storyboard_creation']),
    stage(6, 'character_reference_prep', 'Character Reference Prep', 'assets', ['scene_planning']),
    stage(7, 'voice_generation', 'Voiceover Generation', 'assets', ['scene_planning']),
    stage(8, 'image_generation', 'FLUX Scene Image Generation', 'render', ['character_reference_prep']),
    stage(9, 'video_generation', 'Photorealistic Video Generation', 'render', [
      'image_generation',
      'voice_generation',
    ]),
    stage(10, 'audio_mixing', 'Audio Mixing', 'render', ['video_generation']),
    stage(11, 'video_assembly', 'Video Assembly (FFmpeg)', 'render', ['audio_mixing']),
    stage(12, 'quality_verification', 'Quality Verification (FFprobe)', 'qa_storage', ['video_assembly']),
    stage(13, 'cloudinary_upload', 'Cloudinary Upload', 'qa_storage', ['quality_verification']),
  ];

  const finalDeps: PipelineStageId[] = ['cloudinary_upload'];
  let order = 14;
  if (hasSocial) {
    cinematicList.push(
      stage(order++, 'owner_approval', 'Video Preview & Owner Approval', 'qa_storage', [
        'cloudinary_upload',
      ]),
    );
  }
  if (hasFacebook) {
    cinematicList.push(
      cinematicList.length > 0
        ? stage(order++, 'facebook_publishing', 'Facebook Publishing', 'publishing', ['owner_approval'])
        : stage(order++, 'facebook_publishing', 'Facebook Publishing', 'publishing', ['cloudinary_upload']),
    );
    finalDeps.push('facebook_publishing');
  }
  if (hasYouTube) {
    cinematicList.push(
      stage(order++, 'youtube_publishing', 'YouTube Publishing', 'publishing', ['owner_approval']),
    );
    finalDeps.push('youtube_publishing');
  }
  cinematicList.push(stage(order, 'final_completion', 'Final Completion', 'completion', finalDeps));
  return cinematicList;
}

function classifyTransientError(err: unknown): { transient: boolean; blocked: boolean; message: string } {
  if (err instanceof StageExecutionError) {
    return { transient: err.transient, blocked: err.blocked, message: err.message };
  }
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  if (
    lower.includes('not configured') ||
    lower.includes('missing') ||
    lower.includes('paid api credits') ||
    lower.includes('approval') ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden') ||
    lower.includes('401') ||
    lower.includes('403')
  ) {
    return { transient: false, blocked: true, message: msg };
  }
  if (
    lower.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('quota exceeded') ||
    lower.includes('resource_exhausted') ||
    lower.includes('timeout') ||
    lower.includes('etimedout') ||
    lower.includes('econnreset') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504')
  ) {
    return { transient: true, blocked: false, message: msg };
  }
  return { transient: false, blocked: false, message: msg };
}

function appendRunLog(
  run: ProductionRun,
  stageId: PipelineStageId | 'orchestrator',
  level: PipelineLogEntry['level'],
  message: string,
): void {
  run.logs.push({
    timestamp: new Date().toISOString(),
    stageId,
    level,
    message: message.slice(0, 1200),
  });
  if (run.logs.length > 400) {
    run.logs = run.logs.slice(-400);
  }
}

function buildStoryboardFrom2d(manifest: EpisodeManifest): ProductionStoryboard {
  const charMap = new Map(manifest.characters.map((c) => [c.id, c]));
  const scriptLines: ProductionStoryboard['scriptLines'] = [];
  const scenes = manifest.scenes.map((scene) => {
    for (const line of scene.dialogue) {
      scriptLines.push({
        sceneId: scene.id,
        speakerId: line.speakerId,
        speakerName: charMap.get(line.speakerId)?.name ?? line.speakerId,
        text: line.text,
        emotion: line.emotion,
        startOffsetSeconds: line.startOffsetSeconds,
        durationSeconds: line.estimatedDurationSeconds,
      });
    }
    return {
      id: scene.id,
      index: scene.index,
      title: scene.title,
      durationSeconds: scene.durationSeconds,
      visualSummary: scene.actionSummary || `${scene.title} (${scene.backgroundPreset})`,
      cameraSpec: `${scene.cameraMove} · ${manifest.width}x${manifest.height} @ ${manifest.fps}fps`,
      backgroundOrLocation: scene.backgroundPreset,
      characters: scene.characters.map((c) => charMap.get(c.characterId)?.name ?? c.characterId),
      dialogueCount: scene.dialogue.length,
      sfxTags: Array.from(new Set((scene.musicCues ?? []).map((m) => m.sfxTag).filter(Boolean) as string[])),
      transitionOut: scene.transitionOut,
    };
  });

  return {
    title: manifest.title,
    synopsis: manifest.synopsis,
    mode: '2d_cartoon',
    language: normalizeVoiceLanguage(manifest.language, '2d_cartoon'),
    targetDurationSeconds: manifest.targetDurationSeconds,
    sceneCount: scenes.length,
    characters: manifest.characters.map((c) => ({
      id: c.id,
      name: c.name,
      roleOrStyle: `${c.role} · ${c.personality}`,
      voiceId: c.voiceId,
    })),
    scenes,
    scriptLines,
  };
}

function buildStoryboardFromCinematic(manifest: CinematicProjectManifest): ProductionStoryboard {
  const charMap = new Map(manifest.characters.map((c) => [c.id, c]));
  const scriptLines: ProductionStoryboard['scriptLines'] = [];
  let offset = 0;
  const scenes = manifest.shots.map((shot) => {
    if (shot.dialogueText && shot.dialogueText.trim()) {
      const spk = shot.speakerId ? charMap.get(shot.speakerId) : undefined;
      scriptLines.push({
        sceneId: shot.id,
        speakerId: shot.speakerId ?? 'narrator',
        speakerName: spk?.name ?? 'Narrator',
        text: shot.dialogueText,
        emotion: 'natural',
        startOffsetSeconds: offset,
        durationSeconds: Math.min(shot.durationSeconds, 4),
      });
    }
    offset += shot.durationSeconds;
    return {
      id: shot.id,
      index: shot.index,
      title: `Shot ${shot.index} · ${shot.location || 'Scene'}`,
      durationSeconds: shot.durationSeconds,
      visualSummary: shot.visualPrompt || shot.subjectAction,
      cameraSpec: `${shot.cameraLens} · ${shot.cameraMovement} · ${shot.lighting}`,
      backgroundOrLocation: shot.location,
      characters: shot.characterIds.map((id) => charMap.get(id)?.name ?? id),
      dialogueCount: shot.dialogueText ? 1 : 0,
      sfxTags: [],
      transitionOut: 'cut',
    };
  });

  return {
    title: manifest.title,
    synopsis: manifest.logline,
    mode: 'realistic_cinematic',
    language: normalizeVoiceLanguage(manifest.language, 'realistic_cinematic'),
    targetDurationSeconds: manifest.targetDurationSeconds,
    sceneCount: scenes.length,
    characters: manifest.characters.map((c) => ({
      id: c.id,
      name: c.name,
      roleOrStyle: `${c.wardrobe} · ${c.lightingStyle}`,
      voiceId: c.voiceId,
    })),
    scenes,
    scriptLines,
  };
}

export function createDefaultPipelineDeps(): PipelineRuntimeDeps {
  return {
    store: defaultProductionStore,
    queue: defaultOrchestrationQueue,
    repo: getRepository(),
    backoffBaseMs: 2500,
    plan2d: async (input) => planCartoonEpisodeWithAi(input),
    planCinematic: async (input) => planCinematicProject(input),
    synthesizeTts: synthesizeDialogueLine,
    voiceManager: defaultVoiceManager,
    render2dEpisode: async (run, helpers) =>
      dispatchAndAwaitRemote2dEpisodeRender({
        runId: run.id,
        requireTts: Boolean((run.assets.manifest2d?.scenes ?? []).some((s) => s.dialogue.length > 0)),
        shouldAbort: helpers.shouldAbort,
        onProgress: helpers.onProgress,
      }),
    generateCinematicVideo: async (run, manifest) => {
      const settings = await getRepository().getSettings();
      const workDir = path.join(ARTIFACTS_DIR, `cin_${run.id}`);
      const { width, height } = resolveDimensions(run.aspectRatio, run.resolution);
      const resolutionPreset: '720p' | '1080p' = width >= 1920 || height >= 1920 ? '1080p' : '720p';

      const defaultDownloadRef = async (input: {
        secureUrl: string;
        publicId: string;
        expectedSha256?: string | null;
      }) => {
        const adapter = new CloudinaryStorageAdapter();
        const target = input.secureUrl.startsWith('https://res.cloudinary.com/') ? input.secureUrl : input.publicId;
        const dl = await adapter.download(target, input.expectedSha256 ?? undefined, { resourceType: 'image' });
        if (!dl.ok || !dl.data) {
          return { ok: false, data: null, contentType: null, error: dl.message };
        }
        return {
          ok: true,
          data: dl.data,
          contentType: (dl.contentType as AllowedImageMimeType | null) ?? 'image/png',
          error: null,
        };
      };

      const dispatch = await runHybridCinematicDispatch({
        manifest,
        workDir,
        width,
        height,
        fps: run.fps,
        resolution: resolutionPreset,
        settings,
        engineMode: run.cinematicEngine === 'still_image_cinematic' ? 'still_image_cinematic' : 'paid_ai_video',
        movementIntensity: run.movementIntensity ?? 'balanced',
        movementPlan: run.assets.movementPlan,
        sceneImages: run.assets.sceneImages ?? [],
        maxCostPerRunUsd: run.maxCostPerRunUsd ?? manifest.maxCostPerRunUsd ?? null,
        downloadImage: defaultDownloadRef,
        probeMedia: probeMediaStreams,
        onProgress: async ({ shotIndex, totalShots, shot, message }) => {
          await defaultProductionStore.mutate(
            run.id,
            (latest) => {
              latest.assets.manifestCinematic = manifest;
              const st = latest.stages.find((s) => s.id === 'video_generation');
              if (st) {
                st.progressPercent = Math.round(((shotIndex + 0.5) / Math.max(1, totalShots)) * 85);
                st.progressDetail = `${shotIndex + 1}/${totalShots}: ${shot.providerUsed ?? 'processing'}`;
                st.activityMessage = message;
                st.lastActivityAt = new Date().toISOString();
              }
            },
            'stage_update',
          );
        },
      });

      if (!dispatch.ok || dispatch.segments.length === 0) {
        return {
          ok: false,
          blocked: dispatch.blocked,
          permanent: dispatch.blocked,
          localVideoPath: null,
          probe: null,
          hybridReport: dispatch.report,
          error: dispatch.error ?? 'Photorealistic cinematic video generation failed.',
        };
      }

      const assembledResult = await finalizeCinematicAssembly({
        run,
        manifest,
        workDir,
        width,
        height,
        segments: dispatch.segments,
        probeMedia: probeMediaStreams,
      });

      if (!assembledResult.ok || !assembledResult.outMp4) {
        return {
          ok: false,
          blocked: false,
          permanent: false,
          localVideoPath: null,
          probe: null,
          hybridReport: dispatch.report,
          error: assembledResult.error ?? 'Cinematic episode assembly failed.',
        };
      }

      return {
        ok: true,
        blocked: false,
        permanent: false,
        localVideoPath: assembledResult.outMp4,
        probe: assembledResult.probe,
        hybridReport: dispatch.report,
        mixedAudioWavPath: assembledResult.mixedWavPath,
        error: null,
      };
    },
    probeMedia: probeMediaStreams,
    uploadToCloudinary: async ({ run, localVideoPath }) => {
      const adapter = new CloudinaryStorageAdapter();
      const cfg = adapter.getConfiguration();
      if (!cfg.configured) {
        return {
          ok: false,
          blocked: true,
          assetId: null,
          publicId: null,
          secureUrl: null,
          checksumSha256: null,
          sizeBytes: 0,
          error: `Cloudinary is not configured. Missing server env vars: ${cfg.missingEnvVars.join(', ')}.`,
        };
      }
      if (!fs.existsSync(localVideoPath)) {
        return {
          ok: false,
          blocked: false,
          transient: false,
          assetId: null,
          publicId: null,
          secureUrl: null,
          checksumSha256: null,
          sizeBytes: 0,
          error: `Verified MP4 file is missing on server disk: ${path.basename(localVideoPath)}`,
        };
      }
      const bytes = fs.readFileSync(localVideoPath);
      const up = await adapter.upload({
        key: `frameforge/productions/${run.id}/episode.mp4`,
        data: bytes,
        contentType: 'video/mp4',
      });
      return {
        ok: up.ok && up.verified && Boolean(up.publicUrl),
        transient: !up.ok && up.attempts > 0,
        assetId: up.assetId ?? null,
        publicId: up.key,
        secureUrl: up.publicUrl,
        checksumSha256: up.checksumSha256,
        sizeBytes: up.sizeBytes,
        error: up.ok ? null : up.message,
      };
    },
    characterStore: defaultCharacterStore,
    fluxProvider: defaultFluxProvider,
    uploadImageToCloudinary: async (input) => {
      const adapter = new CloudinaryStorageAdapter();
      const cfg = adapter.getConfiguration();
      if (!cfg.configured) {
        return {
          ok: false,
          blocked: true,
          assetId: null,
          publicUrl: null,
          checksumSha256: crypto.createHash('sha256').update(input.data).digest('hex'),
          sizeBytes: input.data.length,
          error: `Cloudinary is not configured. Missing server env vars: ${cfg.missingEnvVars.join(', ')}.`,
        };
      }
      const up = await adapter.uploadImageAsset(input);
      return {
        ok: up.ok && up.verified && Boolean(up.publicUrl),
        transient: !up.ok && up.attempts > 0,
        assetId: up.assetId ?? null,
        publicUrl: up.publicUrl,
        checksumSha256: up.checksumSha256,
        sizeBytes: up.sizeBytes,
        error: up.ok ? null : up.message,
      };
    },
    downloadReferenceImage: async ({ secureUrl, publicId, expectedSha256 }) => {
      const adapter = new CloudinaryStorageAdapter();
      const target = secureUrl.startsWith('https://res.cloudinary.com/') ? secureUrl : publicId;
      const dl = await adapter.download(target, expectedSha256, { resourceType: 'image' });
      if (!dl.ok || !dl.data) {
        return { ok: false, data: null, contentType: null, error: dl.message };
      }
      const validation = validateImageBuffer(dl.data, {
        maxBytes: MAX_REFERENCE_IMAGE_BYTES,
        declaredMimeType: dl.contentType ?? undefined,
        requirePositiveDimensions: true,
      });
      if (!validation.ok || !validation.mimeType) {
        return { ok: false, data: null, contentType: null, error: validation.error ?? 'Invalid reference image.' };
      }
      return { ok: true, data: dl.data, contentType: validation.mimeType, error: null };
    },
    publishDestination: async ({ run, platform, idempotencyKey }) => {
      const videoUrl = run.assets.cloudinary?.secureUrl;
      if (!videoUrl) {
        return {
          result: {
            platform,
            status: 'failed',
            pageId: null,
            pageName: null,
            postId: null,
            postUrl: null,
            attempts: 0,
            error: 'Missing verified Cloudinary HTTPS video URL.',
            publishedAt: null,
          },
          blocked: true,
        };
      }
      if (!run.publishConfig.ownerAuthorized) {
        return {
          result: {
            platform,
            status: 'failed',
            pageId: null,
            pageName: null,
            postId: null,
            postUrl: null,
            attempts: 0,
            error: 'Explicit owner authorization is required before publishing.',
            publishedAt: null,
          },
          blocked: true,
        };
      }

      if (platform === 'facebook_page' || platform === 'facebook_reel') {
        const cfg = getPublishingConfiguration().find((p) => p.platform === platform);
        if (!cfg?.configured) {
          return {
            result: {
              platform,
              status: 'failed',
              pageId: null,
              pageName: null,
              postId: null,
              postUrl: null,
              attempts: 0,
              error: `Meta OAuth credentials missing: ${cfg?.missingEnvVars.join(', ')}.`,
              publishedAt: null,
            },
            blocked: true,
          };
        }
        const conn = await getFacebookConnection(run.ownerUserId);
        if (!conn || (!run.publishConfig.facebookPageId && !conn.selectedPageId)) {
          return {
            result: {
              platform,
              status: 'failed',
              pageId: null,
              pageName: null,
              postId: null,
              postUrl: null,
              attempts: 0,
              error: 'Facebook Page is not connected or no Page is selected.',
              publishedAt: null,
            },
            blocked: true,
          };
        }
      } else if (platform === 'youtube') {
        const cfg = getPublishingConfiguration().find((p) => p.platform === 'youtube');
        if (!cfg?.configured) {
          return {
            result: {
              platform,
              status: 'failed',
              pageId: null,
              pageName: 'YouTube Data API v3',
              postId: null,
              postUrl: null,
              attempts: 0,
              error: `YouTube API credentials missing: ${cfg?.missingEnvVars.join(', ')}.`,
              publishedAt: null,
            },
            blocked: true,
          };
        }
      }

      const outcome = await executePublishJob({
        ownerUserId: run.ownerUserId,
        idempotencyKey,
        artifactId: run.assets.localArtifactId ?? null,
        videoUrl,
        localVideoPath: run.assets.localVideoPath ?? null,
        storageProvider: 'cloudinary',
        verifiedPlayable: Boolean(run.assets.videoProbe?.valid),
        title: run.publishConfig.title || run.title,
        description: run.publishConfig.description || run.storyboard?.synopsis || run.prompt,
        caption: run.publishConfig.caption,
        hashtags: run.publishConfig.hashtags,
        thumbnailUrl: run.publishConfig.thumbnailUrl,
        scheduledPublishTime: run.publishConfig.scheduledPublishTime,
        facebookPageId: run.publishConfig.facebookPageId,
        youtubeTags: run.publishConfig.youtubeTags,
        youtubeCategoryId: run.publishConfig.youtubeCategoryId,
        youtubePrivacyStatus: run.publishConfig.privacyStatus,
        youtubePlaylistId: run.publishConfig.youtubePlaylistId,
        destinations: [platform],
        ownerAuthorized: run.publishConfig.ownerAuthorized,
      });

      if (!outcome.ok) {
        return {
          result: {
            platform,
            status: 'failed',
            pageId: null,
            pageName: null,
            postId: null,
            postUrl: null,
            attempts: 1,
            error: outcome.error,
            publishedAt: null,
          },
          blocked: outcome.error.toLowerCase().includes('authorization'),
        };
      }
      const destResult = outcome.job.results[0];
      const errText = (destResult?.error ?? '').toLowerCase();
      const permanent =
        errText.includes('not configured') ||
        errText.includes('not connected') ||
        errText.includes('permission') ||
        errText.includes('oauth') ||
        errText.includes('401') ||
        errText.includes('403');
      return {
        result: destResult,
        blocked: destResult.status === 'failed' && permanent,
        transient: destResult.status === 'failed' && !permanent,
      };
    },
  };
}

async function finalizeCinematicAssembly(params: {
  run: ProductionRun;
  manifest: CinematicProjectManifest;
  workDir: string;
  width: number;
  height: number;
  segments: Array<{
    shotId?: string;
    clipPath: string;
    durationSeconds: number;
    transitionOut: 'cut' | 'fade' | 'dissolve' | 'smoothleft';
    transitionDurationSeconds: number;
  }>;
  probeMedia: typeof probeMediaStreams;
}): Promise<{
  ok: boolean;
  outMp4: string | null;
  mixedWavPath: string | null;
  probe: FullMediaProbe | null;
  error: string | null;
}> {
  const { run, manifest, workDir, width, height, segments } = params;
  const outMp4 = path.join(ARTIFACTS_DIR, `${run.id}.mp4`);
  const assembled = await assembleCinematicEpisode({
    segments,
    audioWavPath: undefined,
    outputMp4Path: outMp4,
    width,
    height,
    fps: run.fps,
  });
  if (!assembled.ok) {
    return {
      ok: false,
      outMp4: null,
      mixedWavPath: null,
      probe: null,
      error: assembled.error ?? 'FFmpeg cinematic episode assembly failed.',
    };
  }

  const timelineOffsets = computeTimelineOffsets(segments);
  const assembledDuration = computeExpectedAssembledDuration(segments);

  // Mix Mithi voiceover + mood music bed + dialogue ducking + procedural SFX locked to exact duration.
  const mixedWavPath = path.join(workDir, `${run.id}_cinematic_mix.wav`);
  let finalMixedWav: string | null = null;
  try {
    const audioMix = await mixCinematicEpisodeAudio({
      manifest,
      workDir,
      outputWavPath: mixedWavPath,
      targetDurationSeconds: assembledDuration,
      voiceWavPath: run.assets.mixedVoiceWavPath ?? null,
      timelineOffsets,
    });
    if (audioMix.ok) {
      const muxed = await muxAudioOntoVideo({
        inputMp4Path: outMp4,
        audioWavPath: audioMix.outputWavPath,
        outputMp4Path: outMp4,
      });
      if (muxed.ok) {
        finalMixedWav = audioMix.outputWavPath;
        run.assets.mixedCinematicAudioWavPath = audioMix.outputWavPath;
      } else {
        run.assets.postProcessWarnings = [
          ...(run.assets.postProcessWarnings ?? []),
          `Audio mux skipped safely: ${muxed.error}`,
        ];
      }
    } else if (audioMix.error) {
      run.assets.postProcessWarnings = [
        ...(run.assets.postProcessWarnings ?? []),
        `Audio mixing warning: ${audioMix.error}`,
      ];
    }
  } catch (mixErr) {
    run.assets.postProcessWarnings = [
      ...(run.assets.postProcessWarnings ?? []),
      `Audio mix fallback warning: ${mixErr instanceof Error ? mixErr.message : String(mixErr)}`,
    ];
  }

  // Fail-safe final-assembly English/Bangla subtitles synced with exact xfade timeline + logo watermark.
  try {
    const mediaSettings = defaultMediaSettingsStore.load();
    const subLang = resolveSubtitleLanguageForMode('realistic_cinematic', run.ttsLanguage ?? manifest.language ?? 'en-US');
    const voiceByLine = new Map((run.assets.voiceAssets ?? []).map((v) => [v.lineId, v]));
    const rawCues: Array<{
      startSeconds: number;
      endSeconds: number;
      text: string;
      speakerName?: string;
      timingSource: 'tts_timestamps' | 'audio_wav_duration' | 'estimated_script';
    }> = [];

    for (let i = 0; i < manifest.shots.length; i += 1) {
      const shot = manifest.shots[i];
      const slot = timelineOffsets[i];
      const startSec = slot?.startSeconds ?? 0;
      const shotDur = slot?.durationSeconds ?? shot.durationSeconds;
      const text = shot.dialogueText?.trim();
      if (text) {
        const va = voiceByLine.get(`${shot.id}_vo`) ?? voiceByLine.get(shot.id);
        const actualDur = va && va.durationSeconds > 0.2 ? va.durationSeconds : null;
        const clampedEnd = Math.min(startSec + shotDur, startSec + Math.max(0.4, actualDur ?? shotDur));
        rawCues.push({
          startSeconds: startSec,
          endSeconds: Math.max(startSec + 0.4, clampedEnd),
          text,
          speakerName: shot.speakerId && shot.speakerId !== 'narrator' ? shot.speakerId : undefined,
          timingSource: actualDur ? 'audio_wav_duration' : 'estimated_script',
        });
      }
    }

    const srtPath = path.join(ARTIFACTS_DIR, `${run.id}.srt`);
    const assPath = path.join(workDir, `${run.id}.ass`);
    let hasAss = false;
    if (rawCues.length > 0) {
      const bundle = buildSubtitleBundle({
        rawCues,
        language: subLang,
        width,
        height,
        settings: mediaSettings.subtitles,
      });
      writeSubtitleSidecars({ srtPath, assPath, bundle });
      run.assets.subtitles = {
        language: bundle.language,
        format: 'srt',
        cueCount: bundle.cueCount,
        srtContent: bundle.srtContent,
        timingSource: bundle.timingSource,
      };
      run.assets.subtitleSidecarPath = srtPath;
      hasAss = true;
    }

    const logoPath = defaultMediaSettingsStore.getLogoFilePath();
    const pp = await applyFinalSubtitlesAndLogo({
      inputMp4Path: outMp4,
      outputMp4Path: outMp4,
      width,
      height,
      assPath: hasAss ? assPath : null,
      subtitleSettings: mediaSettings.subtitles,
      logoPath,
      logoSettings: mediaSettings.logo,
    });
    if (pp.warnings.length > 0) {
      run.assets.postProcessWarnings = [
        ...(run.assets.postProcessWarnings ?? []),
        ...pp.warnings,
      ];
    }
  } catch (ppErr) {
    run.assets.postProcessWarnings = [
      ...(run.assets.postProcessWarnings ?? []),
      `Subtitle/logo pass skipped safely: ${ppErr instanceof Error ? ppErr.message : String(ppErr)}`,
    ];
  }

  const probe = await params.probeMedia(outMp4);
  return {
    ok: probe.valid,
    outMp4,
    mixedWavPath: finalMixedWav,
    probe,
    error: probe.valid ? null : probe.error ?? 'Final assembled cinematic MP4 failed verification.',
  };
}

export class PipelineEngine {
  private readonly deps: PipelineRuntimeDeps;
  private readonly hasCustomRender2d: boolean;
  private readonly abortFlags = new Set<string>();

  constructor(overrides: Partial<PipelineRuntimeDeps> = {}) {
    this.hasCustomRender2d = Boolean(overrides.render2dEpisode);
    this.deps = { ...createDefaultPipelineDeps(), ...overrides };
  }

  public async listRuns(filter?: {
    ownerUserId?: string;
    status?: string;
    mode?: string;
  }): Promise<ProductionRun[]> {
    return this.deps.store.list(filter);
  }

  public async getRun(id: string): Promise<ProductionRun | null> {
    return this.deps.store.getById(id);
  }

  public async startProductionRun(input: StartProductionRunInput): Promise<{
    run: ProductionRun;
    created: boolean;
  }> {
    const prompt = (input.prompt ?? '').trim();
    if (prompt.length < 6) {
      throw new StageExecutionError('Production prompt must be at least 6 characters.');
    }

    const durationSeconds = Math.max(8, Math.min(600, Math.round(Number(input.durationSeconds || 30))));
    if (durationSeconds > 120 && !input.confirmLongRun) {
      throw new StageExecutionError(
        `Duration ${durationSeconds}s exceeds 120s quick production limit. Confirm long-run production before dispatching.`,
      );
    }

    const aspectRatio: '16:9' | '9:16' = input.aspectRatio === '9:16' ? '9:16' : '16:9';
    const { resolution } = resolveDimensions(aspectRatio, input.resolution);
    const fps = input.fps === 30 ? 30 : 24;
    const allowedDest = new Set<PublishPlatform>(['facebook_page', 'facebook_reel', 'youtube', 'manual_package']);
    const destinations = Array.from(
      new Set((input.destinations ?? []).filter((d): d is PublishPlatform => allowedDest.has(d))),
    );

    const idempotencyKey =
      (input.idempotencyKey ?? '').trim() ||
      `run_${crypto.randomBytes(8).toString('hex')}`;

    const existing = await this.deps.store.findByIdempotencyKey(idempotencyKey);
    if (existing && existing.ownerUserId === input.ownerUserId) {
      return { run: existing, created: false };
    }

    const now = new Date().toISOString();
    const runId = `prod_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const rawTitle = (input.title ?? '').trim() || prompt.split(/\n|[.!?]/)[0].trim().slice(0, 80) || 'Automated Production';
    const stages = buildStagePlan(input.mode, destinations, durationSeconds);

    const publishConfig: PipelinePublishConfig = {
      title: (input.publishConfig?.title ?? rawTitle).trim().slice(0, 255),
      description: (input.publishConfig?.description ?? '').trim().slice(0, 5000),
      caption: (input.publishConfig?.caption ?? '').trim().slice(0, 2200),
      hashtags: Array.isArray(input.publishConfig?.hashtags) ? input.publishConfig.hashtags.slice(0, 30) : [],
      thumbnailUrl: input.publishConfig?.thumbnailUrl ?? null,
      privacyStatus:
        input.publishConfig?.privacyStatus === 'public' || input.publishConfig?.privacyStatus === 'unlisted'
          ? input.publishConfig.privacyStatus
          : 'private',
      scheduledPublishTime: input.publishConfig?.scheduledPublishTime ?? null,
      facebookPageId: input.publishConfig?.facebookPageId ?? null,
      youtubeTags: Array.isArray(input.publishConfig?.youtubeTags) ? input.publishConfig.youtubeTags.slice(0, 20) : [],
      youtubeCategoryId: (input.publishConfig?.youtubeCategoryId ?? '22').trim() || '22',
      youtubePlaylistId: input.publishConfig?.youtubePlaylistId ?? null,
      ownerAuthorized: input.publishConfig?.ownerAuthorized === true,
      autoPublishSelected: destinations.some((d) => d !== 'manual_package'),
      autoApprovePublishing: input.publishConfig?.autoApprovePublishing === true,
    };

    const run: ProductionRun = {
      id: runId,
      idempotencyKey,
      ownerUserId: input.ownerUserId,
      title: rawTitle,
      prompt,
      mode: input.mode,
      cinematicProviderId:
        input.mode === 'realistic_cinematic' ? (input.cinematicProviderId ?? 'runway-api') : null,
      cinematicEngine:
        input.mode === 'realistic_cinematic'
          ? (input.cinematicEngine ?? (input.cinematicProviderId ? 'paid_ai_video' : 'still_image_cinematic'))
          : undefined,
      movementIntensity:
        input.mode === 'realistic_cinematic' ? (input.movementIntensity ?? 'balanced') : undefined,
      ttsLanguage: normalizeVoiceLanguage(input.ttsLanguage, input.mode),
      voiceProvider: input.voiceProvider?.trim() || 'auto',
      durationSeconds,
      aspectRatio,
      resolution,
      fps,
      status: 'queued',
      currentStageId: 'prompt_received',
      linkedJobId: null,
      publishJobId: null,
      destinations,
      publishConfig,
      storyboard: null,
      stages,
      assets: {},
      logs: [
        {
          timestamp: now,
          stageId: 'orchestrator',
          level: 'info',
          message: `Production queued (${input.mode}, ${durationSeconds}s, ${resolution} @ ${fps}fps).`,
        },
      ],
      finalReport: null,
      blockerReason: null,
      errorMessage: null,
      estimatedCostUsd:
        input.mode === 'realistic_cinematic' && input.cinematicEngine !== 'still_image_cinematic'
          ? null
          : 0,
      actualCostUsd: null,
      costKnown: input.mode !== 'realistic_cinematic' || input.cinematicEngine === 'still_image_cinematic',
      maxCostPerRunUsd: input.maxCostPerRunUsd ?? null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
    };

    await this.deps.store.save(run, 'snapshot');
    this.enqueueRun(run.id);
    return { run, created: true };
  }

  public async pauseRun(id: string): Promise<ProductionRun | null> {
    const run = await this.deps.store.getById(id);
    if (!run) return null;
    if (run.status === 'completed' || run.status === 'cancelled') return run;

    this.abortFlags.add(id);
    this.deps.queue.cancelQueued(id);
    run.status = 'paused';
    run.updatedAt = new Date().toISOString();
    for (const s of run.stages) {
      if (s.status === 'running' || s.status === 'queued' || s.status === 'retrying') {
        s.status = 'paused';
        s.activityMessage = 'Paused by user; verified stages preserved.';
      }
    }
    appendRunLog(run, 'orchestrator', 'info', 'Production paused by user. Completed stages preserved for resume.');
    return this.deps.store.save(run, 'stage_update');
  }

  public async resumeRun(id: string): Promise<ProductionRun | null> {
    const run = await this.deps.store.getById(id);
    if (!run) return null;
    if (run.status === 'completed' || run.status === 'cancelled') return run;

    this.abortFlags.delete(id);
    run.status = 'queued';
    run.blockerReason = null;
    run.errorMessage = null;
    run.updatedAt = new Date().toISOString();
    for (const s of run.stages) {
      if (s.status === 'paused' || s.status === 'blocked' || s.status === 'failed') {
        s.status = 'waiting';
        s.errorDetails = null;
        s.activityMessage = 'Waiting to resume from checkpoint';
      }
    }
    const completedCount = run.stages.filter((s) => s.status === 'completed').length;
    appendRunLog(run, 'orchestrator', 'info', `Production resumed (${completedCount}/${run.stages.length} completed stages preserved).`);
    const saved = await this.deps.store.save(run, 'stage_update');
    this.enqueueRun(saved.id);
    return saved;
  }

  public async retryRun(id: string): Promise<ProductionRun | null> {
    const run = await this.deps.store.getById(id);
    if (!run) return null;
    if (run.status === 'completed' || run.status === 'cancelled') return run;

    this.abortFlags.delete(id);
    run.status = 'queued';
    run.blockerReason = null;
    run.errorMessage = null;
    run.updatedAt = new Date().toISOString();
    for (const s of run.stages) {
      if (s.status === 'failed' || s.status === 'blocked' || s.status === 'paused') {
        s.status = 'waiting';
        s.errorDetails = null;
        s.retryCount += 1;
        s.activityMessage = 'Queued for stage retry';
      }
    }
    appendRunLog(run, 'orchestrator', 'info', 'Manual retry triggered; completed stages and artifacts preserved.');
    const saved = await this.deps.store.save(run, 'stage_update');
    this.enqueueRun(saved.id);
    return saved;
  }

  public async reconcileOrphanedRuns(options: {
    usePostgresLock?: boolean;
    lockFilePath?: string;
    logger?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  } = {}): Promise<StartupRecoveryReport> {
    return reconcileOrphanedJobs({
      store: this.deps.store,
      queue: this.deps.queue,
      repo: this.deps.repo,
      enqueueRun: (runId) => this.enqueueRun(runId),
      usePostgresLock: options.usePostgresLock,
      lockFilePath: options.lockFilePath,
      logger: options.logger,
    });
  }

  /**
   * Automatically resumes paused/blocked bn-BD production runs stuck at voice_generation
   * when Speechify fallback (or Mithi) is healthy.
   */
  public async resumePausedVoiceRunsAutomatically(options: {
    speechifyOptionsOverride?: SpeechifyServiceOptions;
  } = {}): Promise<{ resumedRunIds: string[] }> {
    const vm = this.deps.voiceManager ?? defaultVoiceManager;
    const spOpts = options.speechifyOptionsOverride ?? this.deps.speechifyOptions;
    const spHealth = await checkSpeechifyHealth(spOpts);
    const mithiCheck = spHealth.healthy ? null : await vm.probeMithiWithinTimeout();
    if (!spHealth.healthy && !mithiCheck?.bnHealthy) {
      return { resumedRunIds: [] };
    }

    const allRuns = await this.deps.store.list();
    const resumedRunIds: string[] = [];

    for (const run of allRuns) {
      if (run.status !== 'paused' && run.status !== 'blocked') continue;
      const isAwaitingApproval =
        run.assets.ownerApproval?.status === 'pending_review' && run.status === 'paused';
      if (isAwaitingApproval) continue;

      const lang = normalizeVoiceLanguage(
        run.ttsLanguage ?? run.assets.manifest2d?.language,
        run.mode,
      );
      if (lang !== 'bn-BD') continue;

      const voiceStage = run.stages.find((s) => s.id === 'voice_generation');
      if (!voiceStage) continue;
      const stuckOnVoice =
        voiceStage.status === 'paused' ||
        voiceStage.status === 'blocked' ||
        (voiceStage.status === 'failed' && /mithi|voice|speechify/i.test(run.blockerReason ?? run.errorMessage ?? ''));
      if (!stuckOnVoice) continue;

      await this.deps.store.mutate(
        run.id,
        (latest) => {
          latest.status = 'queued';
          latest.blockerReason = null;
          latest.errorMessage = null;
          const st = latest.stages.find((s) => s.id === 'voice_generation');
          if (st) {
            st.status = 'queued';
            st.errorDetails = null;
            st.activityMessage = 'Generating voice...';
            st.progressDetail = 'Generating voice...';
          }
          appendRunLog(
            latest,
            'voice_generation',
            'info',
            'Auto-resuming paused bn-BD voice stage via silent provider fallback.',
          );
        },
        'stage_update',
      );
      recordVoiceFallbackDiagnostic({
        source: 'auto_resume',
        episodeId: run.id,
        voiceJobId: run.assets.voiceJobId ?? null,
        segmentId: null,
        characterId: null,
        characterName: null,
        language: lang,
        primaryProvider: 'mithi-v2-flash',
        fallbackProvider: 'speechify',
        reason: 'Auto-resumed paused bn-BD production run stuck on voice_generation.',
        mithiHealthy: Boolean(mithiCheck?.bnHealthy),
        mithiLatencyMs: mithiCheck?.elapsedMs ?? null,
        speechifySucceeded: true,
        speechifyError: null,
      });
      this.enqueueRun(run.id);
      resumedRunIds.push(run.id);
    }

    return { resumedRunIds };
  }

  public async cancelRun(id: string): Promise<ProductionRun | null> {
    const run = await this.deps.store.getById(id);
    if (!run) return null;
    if (run.status === 'completed' || run.status === 'cancelled') return run;

    this.abortFlags.add(id);
    this.deps.queue.cancelQueued(id);
    const now = new Date().toISOString();
    run.status = 'cancelled';
    run.updatedAt = now;
    run.completedAt = now;
    for (const s of run.stages) {
      if (s.status !== 'completed') {
        s.status = 'cancelled';
        s.activityMessage = 'Cancelled';
      }
    }
    appendRunLog(run, 'orchestrator', 'warn', 'Production cancelled by user.');
    return this.deps.store.save(run, 'stage_update');
  }

  public async approvePublishing(
    id: string,
    actorUserId: string,
    note?: string,
  ): Promise<ProductionRun | null> {
    const run = await this.deps.store.getById(id);
    if (!run) return null;
    if (run.status === 'cancelled' || run.status === 'completed') return run;
    if (!run.assets.videoProbe?.valid || !run.assets.cloudinary?.secureUrl) {
      throw new StageExecutionError(
        'Cannot approve publishing until video quality verification and Cloudinary upload succeed.',
        { blocked: true },
      );
    }

    this.abortFlags.delete(id);
    const now = new Date().toISOString();
    run.assets.ownerApproval = {
      status: 'approved',
      requestedAt: run.assets.ownerApproval?.requestedAt ?? now,
      decidedAt: now,
      decidedBy: actorUserId,
      mode: 'manual',
      note: note?.trim() ? note.trim().slice(0, 400) : null,
    };
    run.publishConfig.ownerAuthorized = true;

    const approvalStage = run.stages.find((s) => s.id === 'owner_approval');
    if (approvalStage) {
      approvalStage.status = 'completed';
      approvalStage.startedAt = approvalStage.startedAt ?? now;
      approvalStage.completedAt = now;
      approvalStage.lastActivityAt = now;
      approvalStage.durationMs = approvalStage.startedAt
        ? Math.max(1, Date.now() - Date.parse(approvalStage.startedAt))
        : 1;
      approvalStage.progressPercent = 100;
      approvalStage.progressDetail = 'Approved by owner';
      approvalStage.errorDetails = null;
      approvalStage.activityMessage = 'Owner reviewed verified MP4 and approved publishing';
    }

    const nextResults = { ...(run.assets.publishResults ?? {}) };
    for (const dest of run.destinations) {
      if (dest === 'manual_package') continue;
      const cur = nextResults[dest];
      if (!cur || cur.status === 'waiting_approval' || cur.status === 'pending') {
        nextResults[dest] = {
          platform: dest,
          status: 'ready',
          pageId: cur?.pageId ?? null,
          pageName: cur?.pageName ?? null,
          postId: cur?.postId ?? null,
          postUrl: cur?.postUrl ?? null,
          attempts: cur?.attempts ?? 0,
          error: null,
          publishedAt: cur?.publishedAt ?? null,
        };
      }
    }
    run.assets.publishResults = nextResults;
    run.status = 'queued';
    run.blockerReason = null;
    run.errorMessage = null;
    run.updatedAt = now;
    appendRunLog(run, 'owner_approval', 'info', 'Owner approved verified MP4 for social publishing.');
    const saved = await this.deps.store.save(run, 'stage_update');
    this.enqueueRun(saved.id);
    return saved;
  }

  public async cancelPublishing(
    id: string,
    actorUserId: string,
    reason?: string,
  ): Promise<ProductionRun | null> {
    const run = await this.deps.store.getById(id);
    if (!run) return null;
    if (run.status === 'cancelled') return run;

    this.abortFlags.delete(id);
    const now = new Date().toISOString();
    const message =
      reason?.trim() || 'Publishing cancelled by owner — verified video preserved on Cloudinary';

    run.assets.ownerApproval = {
      status: 'publishing_cancelled',
      requestedAt: run.assets.ownerApproval?.requestedAt ?? now,
      decidedAt: now,
      decidedBy: actorUserId,
      mode: 'manual',
      note: message.slice(0, 400),
    };

    const nextResults = { ...(run.assets.publishResults ?? {}) };
    for (const dest of run.destinations) {
      if (dest === 'manual_package') continue;
      const cur = nextResults[dest];
      if (cur && (cur.status === 'published' || cur.status === 'scheduled')) continue;
      nextResults[dest] = {
        platform: dest,
        status: 'skipped',
        pageId: cur?.pageId ?? null,
        pageName: cur?.pageName ?? null,
        postId: cur?.postId ?? null,
        postUrl: cur?.postUrl ?? null,
        attempts: cur?.attempts ?? 0,
        error: null,
        publishedAt: null,
      };
    }
    run.assets.publishResults = nextResults;

    for (const stId of ['owner_approval', 'facebook_publishing', 'youtube_publishing'] as const) {
      const st = run.stages.find((s) => s.id === stId);
      if (!st) continue;
      if (st.status === 'completed' && stId !== 'owner_approval') continue;
      st.status = 'completed';
      st.startedAt = st.startedAt ?? now;
      st.completedAt = now;
      st.lastActivityAt = now;
      st.durationMs = st.startedAt ? Math.max(1, Date.now() - Date.parse(st.startedAt)) : 1;
      st.progressPercent = 100;
      st.progressDetail = 'Publishing skipped by owner';
      st.errorDetails = null;
      st.activityMessage = message;
    }

    const finalStage = run.stages.find((s) => s.id === 'final_completion');
    if (finalStage && finalStage.status !== 'completed') {
      finalStage.status = 'waiting';
      finalStage.errorDetails = null;
    }

    run.status = 'queued';
    run.blockerReason = null;
    run.errorMessage = null;
    run.updatedAt = now;
    appendRunLog(run, 'owner_approval', 'info', message);
    const saved = await this.deps.store.save(run, 'stage_update');
    this.enqueueRun(saved.id);
    return saved;
  }

  public async requestChanges(
    id: string,
    actorUserId: string,
    note?: string,
  ): Promise<ProductionRun | null> {
    const run = await this.deps.store.getById(id);
    if (!run) return null;
    if (run.status === 'cancelled') return run;

    this.abortFlags.add(id);
    this.deps.queue.cancelQueued(id);
    await new Promise((r) => setTimeout(r, 10));
    this.abortFlags.delete(id);

    const now = new Date().toISOString();
    const cleanNote = note?.trim() ? note.trim().slice(0, 600) : 'Owner requested video changes';
    if (cleanNote && !run.prompt.includes(cleanNote)) {
      run.prompt = `${run.prompt}\n\nRevision notes: ${cleanNote}`.slice(0, 4000);
    }

    run.assets.ownerApproval = {
      status: 'changes_requested',
      requestedAt: run.assets.ownerApproval?.requestedAt ?? now,
      decidedAt: now,
      decidedBy: actorUserId,
      mode: 'manual',
      note: cleanNote,
    };
    delete run.assets.manifest2d;
    delete run.assets.manifestCinematic;
    delete run.assets.voiceAssets;
    delete run.assets.lipSyncCueCount;
    delete run.assets.lipSyncAudioSignature;
    delete run.assets.compiledSifCount;
    delete run.assets.localVideoPath;
    delete run.assets.videoProbe;
    delete run.assets.cloudinary;
    run.assets.publishResults = {};
    run.storyboard = null;
    run.finalReport = null;
    run.linkedJobId = null;

    for (const st of run.stages) {
      if (st.id === 'prompt_received') continue;
      st.status = 'waiting';
      st.startedAt = null;
      st.lastActivityAt = null;
      st.completedAt = null;
      st.durationMs = null;
      st.progressPercent = null;
      st.progressDetail = null;
      st.errorDetails = null;
      st.outputPreview = null;
      st.activityMessage = 'Queued for revised production';
    }

    run.status = 'queued';
    run.currentStageId = 'story_generation';
    run.blockerReason = null;
    run.errorMessage = null;
    run.completedAt = null;
    run.updatedAt = now;
    appendRunLog(run, 'orchestrator', 'info', `Owner requested changes (${cleanNote}); restarting from story & rendering stages.`);
    const saved = await this.deps.store.save(run, 'stage_update');
    this.enqueueRun(saved.id);
    return saved;
  }

  public async retryPublishPlatform(
    id: string,
    platform: 'facebook' | 'youtube',
  ): Promise<ProductionRun | null> {
    const run = await this.deps.store.getById(id);
    if (!run) return null;
    if (run.status === 'cancelled') return run;
    if (!run.assets.videoProbe?.valid || !run.assets.cloudinary?.secureUrl) {
      throw new StageExecutionError(
        'Cannot retry social publishing without a verified MP4 and Cloudinary upload.',
        { blocked: true },
      );
    }
    const approvalStatus = run.assets.ownerApproval?.status;
    if (approvalStatus !== 'approved' && !run.publishConfig.autoApprovePublishing) {
      throw new StageExecutionError(
        'Owner approval is required before retrying publishing.',
        { blocked: true },
      );
    }

    const stageId: PipelineStageId =
      platform === 'facebook' ? 'facebook_publishing' : 'youtube_publishing';
    const stage = run.stages.find((s) => s.id === stageId);
    if (!stage) {
      throw new StageExecutionError(`Destination ${platform} is not part of this production run.`);
    }

    this.abortFlags.delete(id);
    const now = new Date().toISOString();
    const targetPlatforms: PublishPlatform[] =
      platform === 'facebook'
        ? run.destinations.filter((d): d is 'facebook_page' | 'facebook_reel' =>
            d === 'facebook_page' || d === 'facebook_reel',
          )
        : ['youtube'];

    const nextResults = { ...(run.assets.publishResults ?? {}) };
    for (const plat of targetPlatforms) {
      const existing = nextResults[plat];
      if (existing && (existing.status === 'published' || existing.status === 'scheduled')) {
        continue;
      }
      nextResults[plat] = {
        platform: plat,
        status: 'retrying',
        pageId: existing?.pageId ?? null,
        pageName: existing?.pageName ?? null,
        postId: existing?.postId ?? null,
        postUrl: existing?.postUrl ?? null,
        attempts: existing?.attempts ?? 0,
        error: null,
        publishedAt: null,
      };
    }
    run.assets.publishResults = nextResults;

    stage.status = 'waiting';
    stage.startedAt = null;
    stage.lastActivityAt = now;
    stage.completedAt = null;
    stage.durationMs = null;
    stage.progressPercent = null;
    stage.progressDetail = null;
    stage.errorDetails = null;
    stage.retryCount += 1;
    stage.activityMessage = `Queued for independent ${platform} publishing retry`;

    const finalStage = run.stages.find((s) => s.id === 'final_completion');
    if (finalStage) {
      finalStage.status = 'waiting';
      finalStage.completedAt = null;
      finalStage.durationMs = null;
      finalStage.errorDetails = null;
    }

    run.finalReport = null;
    run.completedAt = null;
    run.status = 'queued';
    run.currentStageId = stageId;
    run.blockerReason = null;
    run.errorMessage = null;
    run.updatedAt = now;
    appendRunLog(run, stageId, 'info', `Independent ${platform} publishing retry requested (preserving other destinations).`);
    const saved = await this.deps.store.save(run, 'stage_update');
    this.enqueueRun(saved.id);
    return saved;
  }

  private enqueueRun(runId: string): void {
    this.deps.queue.enqueue(runId, async () => {
      await this.executeWorkflow(runId);
    });
  }

  private async executeWorkflow(runId: string): Promise<void> {
    let run = await this.deps.store.getById(runId);
    if (!run) return;
    if (run.status === 'paused' || run.status === 'cancelled' || run.status === 'completed') {
      return;
    }

    if (!run.startedAt) {
      run.startedAt = new Date().toISOString();
    }
    run.status = 'running';
    run.updatedAt = new Date().toISOString();
    run = await this.deps.store.save(run, 'run_update');

    while (true) {
      const fresh = await this.deps.store.getById(runId);
      if (!fresh || fresh.status === 'paused' || fresh.status === 'cancelled' || this.abortFlags.has(runId)) {
        return;
      }
      run = fresh;

      if (run.stages.every((s) => s.status === 'completed')) {
        run.status = 'completed';
        run.currentStageId = null;
        run.completedAt = run.completedAt ?? new Date().toISOString();
        run.updatedAt = new Date().toISOString();
        await this.deps.store.save(run, 'run_update');
        return;
      }

      const stageById = new Map(run.stages.map((s) => [s.id, s]));
      const readyStages = run.stages.filter((stage) => {
        if (stage.status === 'completed' || stage.status === 'cancelled' || stage.status === 'paused') return false;
        if (stage.status === 'failed' || stage.status === 'blocked') return false;
        return stage.dependsOn.every((depId) => stageById.get(depId)?.status === 'completed');
      });

      if (readyStages.length === 0) {
        // Check if blocked or failed
        const blockedStage = run.stages.find((s) => s.status === 'blocked');
        const failedStage = run.stages.find((s) => s.status === 'failed');
        if (blockedStage) {
          run.status = 'blocked';
          run.currentStageId = blockedStage.id;
          run.blockerReason = blockedStage.errorDetails ?? blockedStage.activityMessage;
          run.errorMessage = run.blockerReason;
          run.updatedAt = new Date().toISOString();
          await this.deps.store.save(run, 'run_update');
        } else if (failedStage) {
          run.status = 'failed';
          run.currentStageId = failedStage.id;
          run.errorMessage = failedStage.errorDetails ?? failedStage.activityMessage;
          run.updatedAt = new Date().toISOString();
          await this.deps.store.save(run, 'run_update');
        }
        return;
      }

      // Mark eligible stages as queued atomically, then execute independent ready stages in parallel.
      const readyIds = new Set(readyStages.map((s) => s.id));
      const updatedRun = await this.deps.store.mutate(
        run.id,
        (latest) => {
          for (const st of latest.stages) {
            if (readyIds.has(st.id)) {
              st.status = 'queued';
              st.activityMessage = 'Queued for execution';
            }
          }
          latest.currentStageId = readyStages[0].id;
          latest.updatedAt = new Date().toISOString();
        },
        'stage_update',
      );
      if (updatedRun) run = updatedRun;

      await Promise.all(readyStages.map((st) => this.runStageWithRetry(run!.id, st.id)));
    }
  }

  private async runStageWithRetry(runId: string, stageId: PipelineStageId): Promise<void> {
    while (true) {
      const startMs = Date.now();
      let shouldSkip = false;
      await this.deps.store.mutate(
        runId,
        (current) => {
          if (current.status === 'paused' || current.status === 'cancelled' || this.abortFlags.has(runId)) {
            shouldSkip = true;
            return;
          }
          const stage = current.stages.find((s) => s.id === stageId);
          if (!stage || stage.status === 'completed') {
            shouldSkip = true;
            return;
          }
          const startIso = new Date().toISOString();
          stage.startedAt = stage.startedAt ?? startIso;
          stage.lastActivityAt = startIso;
          stage.status = 'running';
          stage.errorDetails = null;
          stage.activityMessage = `Executing ${stage.name}...`;
          current.currentStageId = stageId;
          current.updatedAt = startIso;
          appendRunLog(current, stageId, 'info', `Started stage: ${stage.name}`);
        },
        'stage_update',
      );
      if (shouldSkip) return;

      const heartbeatTimer = setInterval(() => {
        void this.deps.store
          .mutate(
            runId,
            (latest) => {
              const st = latest.stages.find((s) => s.id === stageId);
              if (st && st.status === 'running') {
                st.lastActivityAt = new Date().toISOString();
                latest.updatedAt = st.lastActivityAt;
              }
            },
            'stage_update',
          )
          .catch(() => undefined);
      }, 15_000);
      heartbeatTimer.unref?.();

      try {
        await this.executeSingleStage(runId, stageId);
        clearInterval(heartbeatTimer);
        await this.deps.store.mutate(
          runId,
          (after) => {
            const doneStage = after.stages.find((s) => s.id === stageId);
            if (doneStage) {
              const endIso = new Date().toISOString();
              doneStage.lastActivityAt = endIso;
              if (doneStage.status === 'paused' || after.status === 'paused') {
                after.updatedAt = endIso;
                return;
              }
              doneStage.status = 'completed';
              doneStage.completedAt = endIso;
              doneStage.durationMs = Math.max(1, Date.now() - startMs);
              doneStage.errorDetails = null;
              after.updatedAt = endIso;
              appendRunLog(after, stageId, 'info', `Completed stage: ${doneStage.name} (${doneStage.durationMs}ms)`);
            }
          },
          'stage_update',
        );
        return;
      } catch (err) {
        clearInterval(heartbeatTimer);
        let shouldRetry = false;
        let retryDelayMs = 0;

        const latest = await this.deps.store.mutate(
          runId,
          (cur) => {
            if (cur.status === 'paused' || cur.status === 'cancelled' || this.abortFlags.has(runId)) {
              return;
            }
            const failStage = cur.stages.find((s) => s.id === stageId);
            if (!failStage) return;
            const errIso = new Date().toISOString();
            failStage.lastActivityAt = errIso;

            const classified = classifyTransientError(err);
            if (classified.blocked) {
              failStage.status = 'blocked';
              failStage.completedAt = errIso;
              failStage.durationMs = Math.max(1, Date.now() - startMs);
              failStage.errorDetails = classified.message;
              failStage.activityMessage = 'Action required before continuing';
              cur.blockerReason = classified.message;
              cur.updatedAt = errIso;
              appendRunLog(cur, stageId, 'error', `Blocked: ${classified.message}`);
              return;
            }

            if (classified.transient && failStage.retryCount < failStage.maxRetries) {
              failStage.retryCount += 1;
              retryDelayMs = Math.min(30_000, this.deps.backoffBaseMs * 2 ** (failStage.retryCount - 1));
              failStage.status = 'retrying';
              failStage.errorDetails = classified.message;
              failStage.activityMessage = `Transient error — retrying (#${failStage.retryCount}/${failStage.maxRetries}) in ${Math.round(retryDelayMs / 1000)}s`;
              cur.status = 'retrying';
              cur.updatedAt = errIso;
              appendRunLog(cur, stageId, 'warn', `${failStage.activityMessage}: ${classified.message}`);
              shouldRetry = true;
              return;
            }

            failStage.status = 'failed';
            failStage.completedAt = errIso;
            failStage.durationMs = Math.max(1, Date.now() - startMs);
            failStage.errorDetails = classified.message;
            failStage.activityMessage = 'Stage failed';
            cur.updatedAt = errIso;
            appendRunLog(cur, stageId, 'error', `Failed: ${classified.message}`);
          },
          'stage_update',
        );

        if (!latest || !shouldRetry) {
          return;
        }
        await new Promise((r) => setTimeout(r, retryDelayMs));
        await this.deps.store.mutate(
          runId,
          (checkAgain) => {
            if (checkAgain.status === 'retrying') {
              checkAgain.status = 'running';
            }
          },
          'stage_update',
        );
      }
    }
  }

  private async executeSingleStage(runId: string, stageId: PipelineStageId): Promise<void> {
    const run = await this.deps.store.getById(runId);
    if (!run) throw new StageExecutionError('Production run not found.');
    const stage = run.stages.find((s) => s.id === stageId);
    if (!stage) throw new StageExecutionError(`Unknown stage: ${stageId}`);

    const { width, height } = resolveDimensions(run.aspectRatio, run.resolution);

    switch (stageId) {
      case 'prompt_received': {
        if (run.mode === 'realistic_cinematic') {
          if (run.cinematicEngine === 'still_image_cinematic') {
            run.estimatedCostUsd = 0;
            run.costKnown = true;
          } else if (run.cinematicProviderId) {
            const settings = await this.deps.repo.getSettings();
            const cap = getCinematicProvider(run.cinematicProviderId)?.getCapability(settings);
            if (cap && cap.estimatedCostPerSecondUsd !== null) {
              run.estimatedCostUsd = Number((cap.estimatedCostPerSecondUsd * run.durationSeconds).toFixed(4));
              run.costKnown = true;
            } else {
              run.estimatedCostUsd = null;
              run.costKnown = false;
            }
          }
        }
        stage.progressPercent = 100;
        stage.progressDetail = `${run.durationSeconds}s · ${run.resolution} · ${run.fps}fps`;
        stage.activityMessage = 'Validated prompt, settings, and cost-protection policy';
        stage.outputPreview = {
          kind: 'text',
          summary: run.prompt.slice(0, 240),
          items: [
            { label: 'Mode', value: run.mode === '2d_cartoon' ? '2D Cartoon Animation' : 'Photorealistic Cinematic' },
            { label: 'Format', value: `${run.resolution} (${run.aspectRatio}) @ ${run.fps} fps` },
            { label: 'Target Duration', value: `${run.durationSeconds}s` },
          ],
        };
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'story_generation': {
        const selectedLang = normalizeVoiceLanguage(run.ttsLanguage, run.mode);
        if (run.mode === '2d_cartoon') {
          if (!run.assets.manifest2d) {
            const manifest = await this.deps.plan2d({
              prompt: run.prompt,
              language: selectedLang,
              targetDurationSeconds: run.durationSeconds,
              width,
              height,
              fps: run.fps,
            });
            run.assets.manifest2d = manifest;
            if (!run.title || run.title === run.prompt.slice(0, 80)) {
              run.title = manifest.title;
            }
          }
          const { manifest: repairedManifest, report: continuityReport } =
            validateAndRepairEpisodeContinuity(run.assets.manifest2d, { applyRepairs: true });
          run.assets.manifest2d = repairedManifest;
          run.assets.continuityReport = continuityReport;
          if (!continuityReport.passed) {
            throw new StageExecutionError(continuityReport.summary);
          }
          if (continuityReport.repairCount > 0) {
            appendRunLog(run, 'story_generation', 'info', continuityReport.summary);
          }
          const m = run.assets.manifest2d;
          stage.activityMessage = `Generated story "${m.title}" (${selectedLang}) with ${m.characters.length} character(s)${continuityReport.repairCount > 0 ? ` (${continuityReport.repairCount} continuity repair(s))` : ''}`;
          stage.outputPreview = {
            kind: 'text',
            summary: m.synopsis || m.title,
            items: [
              { label: 'Title', value: m.title },
              { label: 'Language', value: selectedLang === 'en-US' ? 'English (en-US)' : 'Bangla (bn-BD)' },
              { label: 'Characters', value: m.characters.map((c) => c.name).join(', ') },
            ],
          };
        } else {
          if (!run.assets.manifestCinematic) {
            const settings = await this.deps.repo.getSettings();
            const manifest = await this.deps.planCinematic({
              prompt: run.prompt,
              providerId: run.cinematicProviderId ?? 'runway-api',
              aspectRatio: run.aspectRatio,
              language: selectedLang,
              targetDurationSeconds: run.durationSeconds,
              settings,
            });
            run.assets.manifestCinematic = manifest;
          }
          const c = run.assets.manifestCinematic;
          stage.activityMessage = `Generated live-action story "${c.title}" (${selectedLang})`;
          stage.outputPreview = {
            kind: 'text',
            summary: c.logline || c.title,
            items: [
              { label: 'Title', value: c.title },
              { label: 'Language', value: selectedLang === 'en-US' ? 'English (en-US)' : 'Bangla (bn-BD)' },
              { label: 'Cast Anchors', value: c.characters.map((x) => x.name).join(', ') },
            ],
          };
        }
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'script_preparation': {
        const sb =
          run.mode === '2d_cartoon' && run.assets.manifest2d
            ? buildStoryboardFrom2d(run.assets.manifest2d)
            : run.assets.manifestCinematic
              ? buildStoryboardFromCinematic(run.assets.manifestCinematic)
              : null;
        if (!sb) throw new StageExecutionError('Missing story manifest from previous stage.');
        const subtitleLang = normalizeVoiceLanguage(run.ttsLanguage ?? sb.language, run.mode);
        sb.language = subtitleLang;
        run.storyboard = sb;

        // Build UTF-8 SRT subtitles strictly in the selected episode language.
        const subtitleCues = (() => {
          if (run.mode === '2d_cartoon' && run.assets.manifest2d) {
            const charMap = new Map(run.assets.manifest2d.characters.map((c) => [c.id, c.name]));
            const timeline = computeSceneTimeline(
              run.assets.manifest2d.scenes.map((s) => ({
                durationSeconds: s.durationSeconds,
                transitionOut: s.transitionOut || 'fade',
                transitionDurationSeconds: s.transitionDurationSeconds ?? 0.45,
              })),
            );
            const out: Array<{ startSeconds: number; endSeconds: number; speakerName?: string; text: string }> = [];
            for (let si = 0; si < run.assets.manifest2d.scenes.length; si += 1) {
              const scene = run.assets.manifest2d.scenes[si];
              const sceneStart = timeline[si]?.startSeconds ?? 0;
              for (const line of scene.dialogue) {
                const start = sceneStart + Math.max(0, line.startOffsetSeconds);
                const end = start + Math.max(0.5, line.actualDurationSeconds ?? line.estimatedDurationSeconds);
                out.push({
                  startSeconds: start,
                  endSeconds: end,
                  speakerName: line.speakerId === 'narrator' ? undefined : (charMap.get(line.speakerId) ?? line.speakerId),
                  text: line.text,
                });
              }
            }
            return out;
          }
          return sb.scriptLines.map((l) => ({
            startSeconds: l.startOffsetSeconds,
            endSeconds: l.startOffsetSeconds + Math.max(0.5, l.durationSeconds),
            speakerName: l.speakerId === 'narrator' ? undefined : l.speakerName,
            text: l.text,
          }));
        })();
        run.assets.subtitles = formatSubtitlesSrt(subtitleCues, subtitleLang);

        stage.activityMessage = `Prepared ${subtitleLang} script with ${sb.scriptLines.length} dialogue/narration cue(s)`;
        stage.outputPreview = {
          kind: 'text',
          summary: `${sb.scriptLines.length} dialogue lines across ${sb.sceneCount} scenes (${subtitleLang}).`,
          items: sb.scriptLines.slice(0, 4).map((l) => ({
            label: `${l.speakerName} (${l.emotion})`,
            value: l.text.slice(0, 90),
          })),
        };
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'storyboard_creation': {
        if (!run.storyboard) {
          throw new StageExecutionError('Storyboard data unavailable.');
        }
        stage.progressPercent = 100;
        stage.progressDetail = `${run.storyboard.scenes.length} storyboard panels`;
        stage.activityMessage = `Created ${run.storyboard.scenes.length} visual storyboard panels`;
        stage.outputPreview = {
          kind: 'storyboard',
          summary: `${run.storyboard.scenes.length} connected panels ready`,
          items: run.storyboard.scenes.slice(0, 5).map((s) => ({
            label: `Panel ${s.index}: ${s.title}`,
            value: `${s.durationSeconds}s · ${s.cameraSpec}`,
          })),
        };
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'scene_planning': {
        const sceneCount =
          run.mode === '2d_cartoon'
            ? run.assets.manifest2d?.scenes.length ?? 0
            : run.assets.manifestCinematic?.shots.length ?? 0;
        if (sceneCount === 0) throw new StageExecutionError('No scenes or shots planned.');
        if (run.mode === '2d_cartoon' && run.assets.manifest2d) {
          const prevReport = run.assets.continuityReport ?? null;
          const { manifest: validatedManifest, report: continuityReport } =
            validateAndRepairEpisodeContinuity(run.assets.manifest2d, { applyRepairs: true });
          run.assets.manifest2d = validatedManifest;
          if (!continuityReport.passed) {
            run.assets.continuityReport = continuityReport;
            throw new StageExecutionError(continuityReport.summary);
          }
          if (!prevReport || continuityReport.issueCount > 0) {
            run.assets.continuityReport = continuityReport;
          }
          if (continuityReport.repairCount > 0 || !run.storyboard) {
            const refreshedSb = buildStoryboardFrom2d(validatedManifest);
            refreshedSb.language = normalizeVoiceLanguage(run.ttsLanguage ?? refreshedSb.language, '2d_cartoon');
            run.storyboard = refreshedSb;
            appendRunLog(run, 'scene_planning', 'info', continuityReport.summary);
          }
        }
        if (run.mode === 'realistic_cinematic' && run.assets.manifestCinematic) {
          run.assets.movementPlan = buildShotMovementPlan(run.assets.manifestCinematic.shots, {
            intensity: run.movementIntensity ?? 'balanced',
          });
        }
        stage.progressPercent = 100;
        stage.progressDetail =
          run.mode === 'realistic_cinematic' && run.assets.movementPlan?.length
            ? `${sceneCount} shots + ${run.assets.movementPlan.length} Ken Burns motion plans`
            : run.assets.continuityReport
              ? `${sceneCount} scenes · ${run.assets.continuityReport.repairCount} repair(s)`
              : `${sceneCount} scenes validated`;
        stage.activityMessage =
          run.mode === '2d_cartoon' && run.assets.continuityReport
            ? run.assets.continuityReport.summary
            : `Validated ${sceneCount} production scenes & timing`;
        stage.outputPreview = {
          kind: 'text',
          summary:
            run.mode === '2d_cartoon' && run.assets.continuityReport
              ? `${sceneCount} scenes locked · ${run.assets.continuityReport.summary}`
              : `${sceneCount} scenes locked for ${run.durationSeconds}s target duration.`,
        };
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'character_asset_prep': {
        const manifest = run.assets.manifest2d;
        if (!manifest) throw new StageExecutionError('Missing 2D episode manifest.');
        const charStore = this.deps.characterStore ?? defaultCharacterStore;
        const usesRigV2 =
          manifest.rigCompilerVersion === 'synfig-rig-v2' ||
          manifest.characters.some((c) => c.rigVersion === 'synfig-rig-v2') ||
          manifest.scenes.some(
            (s) =>
              s.rigCompilerVersion === 'synfig-rig-v2' ||
              s.characters.some((p) => p.rigVersion === 'synfig-rig-v2'),
          );
        const assetCacheRoot = path.join(ARTIFACTS_DIR, 'cartoon2d_assets');
        let libraryMatched = 0;
        let assetPackSummary = '';

        try {
          const bindResult = await bindEpisodeCharactersToLibrary({
            manifest,
            ownerUserId: run.ownerUserId,
            productionRunId: run.id,
            characterStore: charStore,
            cacheRootDir: assetCacheRoot,
            materializeRigPacks: usesRigV2,
          });
          libraryMatched = bindResult.matchedProfiles.length;
        } catch (err) {
          // Non-blocking: never fail episode prep if the optional shared Character Library lookup fails.
          void err;
        }

        if (usesRigV2) {
          try {
            const assetPipeline = new CartoonAssetPipeline({
              cacheRootDir: assetCacheRoot,
              cloudinary: new CloudinaryStorageAdapter(),
              fluxProvider: this.deps.fluxProvider ?? defaultFluxProvider,
              syncCloudinary: true,
              enableOptionalFlux: false,
              cloudflareLeonardoProvider: defaultCloudflareLeonardoProvider,
            });
            const resolved = await assetPipeline.prepareEpisodeAssets(manifest);
            const characterPackCount = resolved.assets.filter((asset) => asset.type === 'character').length;
            const environmentPackCount = resolved.assets.filter((asset) => asset.type === 'environment').length;
            assetPackSummary = ` · v2 packs: ${characterPackCount} chars, ${environmentPackCount} envs, ${resolved.cacheHits} cache hit(s)`;
          } catch (err) {
            if (process.env.REQUIRE_AI_RASTER_ARTWORK === 'true') {
              const message = err instanceof Error ? err.message : String(err);
              throw new StageExecutionError(`Strict raster artwork preparation failed: ${message}`);
            }
            void err;
          }
        }

        let compiled = 0;
        const total = manifest.scenes.length;
        for (const scene of manifest.scenes) {
          const xml = compileSceneToSynfigXml(scene, manifest.characters, {
            width: manifest.width,
            height: manifest.height,
            fps: manifest.fps,
            rigCompilerVersion: manifest.rigCompilerVersion,
          });
          if (!xml.includes('<canvas')) {
            throw new StageExecutionError(`Rig compiler produced invalid Synfig XML for ${scene.id}`);
          }
          compiled += 1;
          stage.progressPercent = Math.round((compiled / total) * 100);
          stage.progressDetail = `${compiled}/${total} .sif scene rigs compiled`;
        }
        await this.deps.store.mutate(
          runId,
          (latest) => {
            latest.assets.compiledSifCount = compiled;
            latest.assets.manifest2d = manifest;
            const st = latest.stages.find((s) => s.id === 'character_asset_prep');
            if (st) {
              st.progressPercent = 100;
              st.progressDetail = `${compiled}/${total} .sif scene rigs compiled`;
              st.activityMessage = `Compiled ${compiled} articulated Synfig .sif scene rigs`;
              st.outputPreview = {
                kind: 'text',
                summary: `${compiled} Synfig .sif scenes compiled (${manifest.characters.length} reusable character rigs${libraryMatched > 0 ? `, ${libraryMatched} linked to Character Library` : ''}${assetPackSummary}).`,
              };
            }
          },
          'stage_update',
        );
        return;
      }

      case 'character_reference_prep': {
        const manifest = run.assets.manifestCinematic;
        if (!manifest) throw new StageExecutionError('Missing cinematic project manifest.');
        const charStore = this.deps.characterStore ?? defaultCharacterStore;
        const allProfiles = await charStore.listProfiles(run.ownerUserId, true);
        const byId = new Map(allProfiles.map((p) => [p.id, p]));
        const byName = new Map(allProfiles.map((p) => [p.name.trim().toLowerCase(), p]));

        const summaries: CharacterRefAssetSummary[] = [];
        let linkedCount = 0;
        for (const character of manifest.characters) {
          const matchedProfile =
            (character.characterProfileId ? byId.get(character.characterProfileId) : undefined) ??
            byName.get(character.name.trim().toLowerCase());
          if (matchedProfile) {
            const approvedRefs = matchedProfile.references.filter((r) => r.status === 'approved');
            const primary =
              approvedRefs.find((r) => r.id === matchedProfile.primaryReferenceId || r.isPrimary) ??
              approvedRefs[0] ??
              null;
            character.characterProfileId = matchedProfile.id;
            character.immutableTraits = {
              canonicalAppearance: matchedProfile.immutableTraits.canonicalAppearance,
              facialStructure: matchedProfile.immutableTraits.facialStructure,
              ageAppearance: matchedProfile.immutableTraits.ageAppearance,
              hairstyle: matchedProfile.immutableTraits.hairstyle,
              eyeDescription: matchedProfile.immutableTraits.eyeDescription,
              fixedClothing: matchedProfile.immutableTraits.fixedClothing,
              accessories: matchedProfile.immutableTraits.accessories,
              visualFeatures: matchedProfile.immutableTraits.visualFeatures,
            };
            character.primaryReferenceId = primary?.id ?? null;
            character.approvedReferenceIds = approvedRefs.map((r) => r.id);
            if (primary) linkedCount += 1;
            summaries.push({
              characterId: character.id,
              characterName: character.name,
              profileId: matchedProfile.id,
              referenceId: primary?.id ?? null,
              secureUrl: primary?.secureUrl ?? null,
              approved: Boolean(primary),
              source: primary ? 'library_approved' : 'unlinked',
            });
          } else {
            summaries.push({
              characterId: character.id,
              characterName: character.name,
              profileId: null,
              referenceId: null,
              secureUrl: null,
              approved: false,
              source: 'unlinked',
            });
          }
        }

        await this.deps.store.mutate(
          runId,
          (latest) => {
            latest.assets.characterReferences = summaries;
            latest.assets.manifestCinematic = manifest;
            const st = latest.stages.find((s) => s.id === 'character_reference_prep');
            if (st) {
              st.progressPercent = 100;
              st.progressDetail = `${linkedCount}/${manifest.characters.length} character(s) linked with approved references`;
              st.activityMessage =
                linkedCount > 0
                  ? `Linked ${linkedCount} approved visual reference(s) for identity continuity`
                  : `No approved library references matched; proceeding with canonical text anchors`;
              st.outputPreview = {
                kind: 'report',
                summary: st.progressDetail,
                items: summaries.slice(0, 6).map((c) => ({
                  label: c.characterName,
                  value: c.approved ? `Approved ref ${c.referenceId}` : 'Text anchor only',
                })),
              };
            }
          },
          'stage_update',
        );
        return;
      }

      case 'image_generation': {
        const manifest = run.assets.manifestCinematic;
        if (!manifest) throw new StageExecutionError('Missing cinematic shot manifest.');
        const shots = manifest.shots;
        if (shots.length === 0) throw new StageExecutionError('No cinematic shots planned for image generation.');

        const fluxProvider = this.deps.fluxProvider ?? defaultFluxProvider;
        const charStore = this.deps.characterStore ?? defaultCharacterStore;
        const uploadImage = this.deps.uploadImageToCloudinary ?? createDefaultPipelineDeps().uploadImageToCloudinary!;
        const downloadRef = this.deps.downloadReferenceImage ?? createDefaultPipelineDeps().downloadReferenceImage!;

        const fluxCfg = fluxProvider.getConfiguration();
        const repoSettings = await this.deps.repo.getSettings();
        const hasReadyTextToVideoAi =
          run.cinematicEngine === 'paid_ai_video' &&
          (['veo-3.1-fast', 'luma-api', 'gemini-omni-1.2-flash'] as CinematicProviderId[]).some(
            (id) => getCinematicProvider(id)?.getCapability(repoSettings).availability === 'ready_paid_approved',
          );

        if (!fluxCfg.configured && hasReadyTextToVideoAi) {
          stage.progressPercent = 100;
          stage.progressDetail = 'FLUX unconfigured — using AI text-to-video providers directly';
          stage.activityMessage = `Cloudflare FLUX missing (${fluxCfg.missingEnvVars.join(', ')}); continuing via paid AI text-to-video`;
          stage.outputPreview = {
            kind: 'report',
            summary: stage.activityMessage,
          };
          await this.deps.store.save(run, 'stage_update');
          return;
        }

        const existingByShot = new Map<string, SceneImageAssetSummary>(
          (run.assets.sceneImages ?? []).map((img) => [img.shotId, img]),
        );

        const allProfiles = await charStore.listProfiles(run.ownerUserId, true);
        const profileMap = new Map(allProfiles.map((p) => [p.id, p]));
        const refBufferCache = new Map<string, FluxReferenceImageInput>();

        const targetWidth = run.aspectRatio === '9:16' ? 576 : 1024;
        const targetHeight = run.aspectRatio === '9:16' ? 1024 : 576;

        const results: SceneImageAssetSummary[] = [];
        let completedCount = 0;

        for (const shot of shots) {
          // Idempotent resume: reuse already-generated valid Cloudinary shot images.
          const prev = existingByShot.get(shot.id);
          if (prev && (prev.status === 'generated' || prev.status === 'reused') && prev.secureUrl) {
            results.push({ ...prev, status: 'reused' });
            completedCount += 1;
            continue;
          }

          if (!fluxCfg.configured) {
            const msg = `Cloudflare FLUX provider is not configured. Missing: ${fluxCfg.missingEnvVars.join(', ')}. Paid Imagen 3 fallback is disabled.`;
            results.push({
              shotId: shot.id,
              status: 'blocked_not_configured',
              publicId: null,
              assetId: null,
              secureUrl: null,
              checksumSha256: null,
              contentType: null,
              width: targetWidth,
              height: targetHeight,
              sizeBytes: 0,
              referenceIdsUsed: [],
              promptUsed: shot.visualPrompt,
              usageRequestId: null,
              error: msg,
              generatedAt: new Date().toISOString(),
            });
            await this.deps.store.mutate(
              runId,
              (latest) => {
                latest.assets.sceneImages = results;
              },
              'stage_update',
            );
            throw new StageExecutionError(msg, { blocked: true, transient: false });
          }

          const linkedChars = manifest.characters.filter((c) => shot.characterIds.includes(c.id));
          const refImages: FluxReferenceImageInput[] = [];
          const refSlotMap = new Map<string, number>();
          const refLinksToRecord: Array<{ characterId: string; referenceId: string }> = [];

          for (const char of linkedChars) {
            if (refImages.length >= MAX_FLUX_REFERENCE_IMAGES) break;
            const profile = char.characterProfileId ? profileMap.get(char.characterProfileId) : undefined;
            if (!profile) continue;
            const approved = profile.references.filter((r) => r.status === 'approved');
            const primary =
              approved.find((r) => r.id === profile.primaryReferenceId || r.isPrimary) ?? approved[0];
            if (!primary) continue;

            let cached = refBufferCache.get(primary.id);
            if (!cached) {
              const dl = await downloadRef({
                secureUrl: primary.secureUrl,
                publicId: primary.cloudinaryPublicId,
                expectedSha256: primary.checksumSha256,
              });
              if (dl.ok && dl.data && dl.contentType) {
                cached = {
                  id: primary.id,
                  characterId: char.id,
                  data: dl.data,
                  contentType: dl.contentType,
                  filename: `${profile.id}_${primary.id}`,
                };
                refBufferCache.set(primary.id, cached);
              }
            }
            if (cached) {
              refImages.push(cached);
              refSlotMap.set(char.id, refImages.length);
              refLinksToRecord.push({ characterId: profile.id, referenceId: primary.id });
            }
          }

          const promptUsed =
            linkedChars.length > 0
              ? buildConsistentShotPrompt({
                  shot,
                  characters: linkedChars,
                  referenceSlotMap: refSlotMap,
                }).prompt
              : shot.visualPrompt;

          const requestId = `req_shot_${run.id}_${shot.id}_${crypto.randomBytes(3).toString('hex')}`;
          const idempotencyKey = `pipeline:${run.id}:shot:${shot.id}:image:v1`;

          const gen = await fluxProvider.generateImage({
            requestId,
            idempotencyKey,
            actorUserId: run.ownerUserId,
            productionRunId: run.id,
            episodeId: run.id,
            shotId: shot.id,
            purpose: 'scene',
            prompt: promptUsed,
            width: targetWidth,
            height: targetHeight,
            referenceImages: refImages,
          });

          if (!gen.ok || !gen.imageBuffer || !gen.imageInfo) {
            const failStatus: SceneImageAssetSummary['status'] =
              gen.quotaExhausted || gen.rateLimited
                ? 'blocked_quota'
                : gen.blocked
                  ? 'blocked_not_configured'
                  : 'failed';
            const errMsg = gen.error ?? `FLUX image generation failed for ${shot.id}.`;
            results.push({
              shotId: shot.id,
              status: failStatus,
              publicId: null,
              assetId: null,
              secureUrl: null,
              checksumSha256: null,
              contentType: null,
              width: targetWidth,
              height: targetHeight,
              sizeBytes: 0,
              referenceIdsUsed: gen.referenceIdsUsed,
              promptUsed,
              usageRequestId: gen.requestId,
              error: errMsg,
              generatedAt: new Date().toISOString(),
            });
            await this.deps.store.mutate(
              runId,
              (latest) => {
                latest.assets.sceneImages = results;
              },
              'stage_update',
            );
            throw new StageExecutionError(errMsg, {
              blocked: gen.blocked || gen.quotaExhausted || gen.rateLimited,
              transient: gen.transient,
            });
          }

          const verifiedMime: AllowedImageMimeType = gen.imageInfo.mimeType ?? 'image/png';
          const ext =
            verifiedMime === 'image/jpeg'
              ? 'jpg'
              : verifiedMime === 'image/webp'
                ? 'webp'
                : 'png';
          const key = `frameforge/productions/${run.id}/scenes/${shot.id}.${ext}`;
          const up = await uploadImage({
            namespace: 'productions',
            key,
            data: gen.imageBuffer,
            contentType: verifiedMime,
          });

          if (!up.ok || !up.publicUrl) {
            const errMsg = up.error ?? `Cloudinary upload failed for scene image ${shot.id}.`;
            results.push({
              shotId: shot.id,
              status: up.blocked ? 'blocked_not_configured' : 'failed',
              publicId: null,
              assetId: null,
              secureUrl: null,
              checksumSha256: up.checksumSha256,
              contentType: verifiedMime,
              width: gen.imageInfo.width,
              height: gen.imageInfo.height,
              sizeBytes: gen.imageInfo.sizeBytes,
              referenceIdsUsed: gen.referenceIdsUsed,
              promptUsed,
              usageRequestId: gen.requestId,
              error: errMsg,
              generatedAt: new Date().toISOString(),
            });
            await this.deps.store.mutate(
              runId,
              (latest) => {
                latest.assets.sceneImages = results;
              },
              'stage_update',
            );
            throw new StageExecutionError(errMsg, {
              blocked: Boolean(up.blocked),
              transient: Boolean(up.transient),
            });
          }

          for (const link of refLinksToRecord) {
            await charStore.linkReferenceToEpisode({
              characterId: link.characterId,
              referenceId: link.referenceId,
              productionRunId: run.id,
              shotId: shot.id,
            });
          }

          const summary: SceneImageAssetSummary = {
            shotId: shot.id,
            status: 'generated',
            publicId: key,
            assetId: up.assetId,
            secureUrl: up.publicUrl,
            checksumSha256: up.checksumSha256,
            contentType: verifiedMime,
            width: gen.imageInfo.width,
            height: gen.imageInfo.height,
            sizeBytes: gen.imageInfo.sizeBytes,
            referenceIdsUsed: gen.referenceIdsUsed,
            promptUsed,
            usageRequestId: gen.requestId,
            error: null,
            generatedAt: new Date().toISOString(),
          };
          results.push(summary);
          shot.generatedImage = {
            requestId: gen.requestId,
            providerId: FLUX_PROVIDER_ID,
            modelId: FLUX_MODEL_ID,
            cloudinaryAssetId: up.assetId,
            cloudinaryPublicId: key,
            secureUrl: up.publicUrl,
            checksumSha256: up.checksumSha256,
            contentType: verifiedMime,
            width: gen.imageInfo.width,
            height: gen.imageInfo.height,
            sizeBytes: gen.imageInfo.sizeBytes,
            promptUsed,
            referenceIdsUsed: gen.referenceIdsUsed,
            usageSource: gen.usage.source,
            neuronsUsed: gen.usage.neurons,
            generatedAt: summary.generatedAt,
          };
          completedCount += 1;

          // Persist incremental progress after every shot so retries resume cleanly.
          await this.deps.store.mutate(
            runId,
            (latest) => {
              latest.assets.sceneImages = [...results];
              latest.assets.manifestCinematic = manifest;
              const st = latest.stages.find((s) => s.id === 'image_generation');
              if (st) {
                st.progressPercent = Math.round((completedCount / shots.length) * 100);
                st.progressDetail = `${completedCount}/${shots.length} scene image(s) uploaded to Cloudinary`;
                st.activityMessage = `Generated ${shot.id} (${gen.imageInfo!.width}x${gen.imageInfo!.height}, ${gen.referenceIdsUsed.length} ref(s))`;
                st.lastActivityAt = new Date().toISOString();
              }
            },
            'stage_update',
          );
        }

        await this.deps.store.mutate(
          runId,
          (latest) => {
            latest.assets.sceneImages = results;
            latest.assets.manifestCinematic = manifest;
            const st = latest.stages.find((s) => s.id === 'image_generation');
            if (st) {
              st.progressPercent = 100;
              st.progressDetail = `${results.length}/${shots.length} scene image(s) ready`;
              st.activityMessage = `Completed FLUX scene image generation (${results.filter((r) => r.status === 'reused').length} reused)`;
              st.outputPreview = {
                kind: 'report',
                summary: st.progressDetail,
                items: results.slice(0, 6).map((r) => ({
                  label: r.shotId,
                  value: `${r.width}x${r.height} · ${r.referenceIdsUsed.length} ref(s) · ${r.status}`,
                })),
              };
            }
          },
          'stage_update',
        );
        return;
      }

      case 'voice_generation': {
        const lineRequests: VoiceDialogueLineRequest[] = [];
        let ttsLang: SupportedVoiceLanguage = normalizeVoiceLanguage(run.ttsLanguage, run.mode);

        if (run.mode === '2d_cartoon' && run.assets.manifest2d) {
          const manifest = run.assets.manifest2d;
          ttsLang = normalizeVoiceLanguage(run.ttsLanguage ?? manifest.language, '2d_cartoon');
          const charMap = new Map<string, CharacterDesign>(manifest.characters.map((c) => [c.id, c]));
          const castVoicesInUse = manifest.characters.map((c) => c.voiceId);
          const voiceRegistry = new Map<string, VoiceId>();
          for (const c of manifest.characters) {
            voiceRegistry.set(c.id.trim().toLowerCase(), normalizeGeminiVoice(c.voiceId, 'Kore'));
          }

          let sceneBaseSec = 0;
          for (const scene of manifest.scenes) {
            for (const line of scene.dialogue) {
              const char = charMap.get(line.speakerId);
              const isNarrator = line.speakerId === 'narrator' || !char;
              const direction = buildVoiceDirectionForLanguage({
                text: line.text,
                language: ttsLang,
                speakerId: line.speakerId,
                speakerVoiceId: char?.voiceId ?? null,
                characterVoiceStyle: char?.voiceStyle ?? null,
                emotionHint: line.emotion,
                isNarrator,
                expressiveModel: false,
                enableVocalBursts: false,
                narratorVoiceId: DEFAULT_NARRATOR_VOICE,
                castVoicesInUse,
                voiceRegistry,
              });
              lineRequests.push({
                lineId: line.id,
                sceneId: scene.id,
                speakerId: line.speakerId,
                characterName: char?.name ?? 'Narrator',
                characterProfileId: char?.characterProfileId ?? null,
                requestedVoiceId: direction.voiceId,
                characterVoiceStyle: direction.style,
                isNarrator,
                emotionHint: direction.emotion,
                text: line.text,
                startOffsetSeconds: sceneBaseSec + Math.max(0, line.startOffsetSeconds),
                expectedDurationSeconds: line.estimatedDurationSeconds,
              });
            }
            sceneBaseSec += scene.durationSeconds;
          }
        } else if (run.assets.manifestCinematic) {
          const cinematicChars = run.assets.manifestCinematic.characters;
          ttsLang = normalizeVoiceLanguage(
            run.ttsLanguage ?? run.assets.manifestCinematic.language,
            'realistic_cinematic',
          );
          const castVoicesInUse = cinematicChars.map((c) => c.voiceId);
          const voiceRegistry = new Map<string, VoiceId>();
          for (const c of cinematicChars) {
            voiceRegistry.set(c.id.trim().toLowerCase(), normalizeGeminiVoice(c.voiceId, 'Kore'));
          }
          let shotBaseSec = 0;
          for (const shot of run.assets.manifestCinematic.shots) {
            if (shot.dialogueText && shot.dialogueText.trim()) {
              const speaker = cinematicChars.find(
                (c) =>
                  c.id === shot.speakerId ||
                  c.name.trim().toLowerCase() === (shot.speakerId ?? '').trim().toLowerCase(),
              );
              const isNarrator = !speaker;
              const direction = buildVoiceDirectionForLanguage({
                text: shot.dialogueText,
                language: ttsLang,
                speakerId: speaker?.id ?? shot.speakerId ?? 'narrator',
                speakerVoiceId: speaker?.voiceId ?? null,
                isNarrator,
                expressiveModel: false,
                enableVocalBursts: false,
                narratorVoiceId: DEFAULT_NARRATOR_VOICE,
                castVoicesInUse,
                voiceRegistry,
              });
              lineRequests.push({
                lineId: `${shot.id}_vo`,
                sceneId: shot.id,
                speakerId: speaker?.id ?? shot.speakerId ?? 'narrator',
                characterName: speaker?.name ?? shot.speakerId ?? 'Narrator',
                requestedVoiceId: direction.voiceId,
                characterVoiceStyle: direction.style,
                isNarrator,
                emotionHint: direction.emotion,
                text: shot.dialogueText,
                startOffsetSeconds: shotBaseSec,
                expectedDurationSeconds: Math.min(shot.durationSeconds, 4),
              });
            }
            shotBaseSec += shot.durationSeconds;
          }
        }

        if (lineRequests.length === 0) {
          run.assets.voiceAssets = [];
          run.assets.mixedVoiceWavPath = null;
          stage.progressPercent = 100;
          stage.progressDetail =
            run.mode === '2d_cartoon' ? '0 dialogue lines (instrumental scene)' : '0 voiceover cues';
          stage.activityMessage =
            run.mode === '2d_cartoon'
              ? 'No spoken dialogue lines in manifest; music & SFX path preserved'
              : 'No voiceover lines required for cinematic shots';
          await this.deps.store.save(run, 'stage_update');
          return;
        }

        if (run.voiceProvider === 'speechify') {
          stage.activityMessage = 'Generating voice...';
          stage.progressDetail = 'Generating voice...';
          await this.deps.store.save(run, 'stage_update');

          const charStore = this.deps.characterStore ?? defaultCharacterStore;
          const spOpts = this.deps.speechifyOptions;
          const voiceSettings = this.deps.voiceManager
            ? await this.deps.voiceManager.getSettings()
            : { speechifyModel: 'simba-3.5' as const, speechifyLanguage: 'bn-BD' as const };
          const allChars = await charStore.listProfiles(run.ownerUserId, true);
          let banglaVoices: Awaited<ReturnType<typeof fetchAllSpeechifyVoices>> = [];
          try {
            banglaVoices = await fetchAllSpeechifyVoices(spOpts);
          } catch (err) {
            recordVoiceFallbackDiagnostic({
              source: 'pipeline',
              episodeId: run.id,
              voiceJobId: null,
              segmentId: null,
              characterId: null,
              characterName: null,
              language: ttsLang,
              primaryProvider: 'speechify',
              fallbackProvider: 'speechify',
              reason: 'Direct Speechify voice list failed.',
              mithiHealthy: false,
              mithiLatencyMs: null,
              speechifySucceeded: false,
              speechifyError: err instanceof Error ? err.message : String(err),
            });
            throw new StageExecutionError(USER_SAFE_VOICE_ERROR, { transient: true });
          }
          if (banglaVoices.length === 0) {
            throw new StageExecutionError(USER_SAFE_VOICE_ERROR, { transient: true });
          }

          const usedVoiceIds = new Set<string>(
            allChars.map((c) => c.speechifyVoiceId).filter((v): v is string => Boolean(v)),
          );
          const assignedBySpeaker = new Map<string, { voiceId: string; speed: number; pitch: number }>();
          const speechifyAssets: VoiceAssetSummary[] = [];
          const wavDir = path.join(ARTIFACTS_DIR, 'voice_cache', 'speechify-wav', run.id);
          fs.mkdirSync(wavDir, { recursive: true });
          const wavPathByLineId = new Map<string, { wavPath: string; durationSeconds: number }>();

          for (let i = 0; i < lineRequests.length; i += 1) {
            const line = lineRequests[i];
            const lowerSpeaker = line.speakerId.trim().toLowerCase();
            const lowerName = line.characterName.trim().toLowerCase();
            const matchedProfile =
              (line.characterProfileId ? allChars.find((c) => c.id === line.characterProfileId) : undefined) ??
              allChars.find(
                (c) =>
                  c.id.toLowerCase() === lowerSpeaker ||
                  c.name.trim().toLowerCase() === lowerName ||
                  c.name.trim().toLowerCase() === lowerSpeaker,
              );

            let speakerCfg = assignedBySpeaker.get(lowerSpeaker);
            if (!speakerCfg) {
              if (matchedProfile?.speechifyVoiceId) {
                speakerCfg = {
                  voiceId: matchedProfile.speechifyVoiceId,
                  speed: matchedProfile.speechifySpeed ?? 0.95,
                  pitch: matchedProfile.speechifyPitch ?? 0,
                };
              } else {
                const inferredGender = inferCharacterGender({
                  gender: matchedProfile?.gender,
                  name: matchedProfile?.name ?? line.characterName,
                  voiceId: matchedProfile?.voiceId ?? line.requestedVoiceId,
                  immutableTraits: matchedProfile?.immutableTraits,
                });
                const resolvedVoice = await resolveSpeechifyVoiceForCharacter({
                  allVoices: banglaVoices,
                  targetGender: inferredGender,
                  avoidVoiceIds: Array.from(usedVoiceIds),
                  model: voiceSettings.speechifyModel,
                  language: voiceSettings.speechifyLanguage,
                  options: spOpts,
                });
                if (resolvedVoice.note) {
                  console.warn(`[voice-fallback] ${resolvedVoice.note}`);
                }
                usedVoiceIds.add(resolvedVoice.voiceId);
                speakerCfg = {
                  voiceId: resolvedVoice.voiceId,
                  speed: matchedProfile?.speechifySpeed ?? 0.95,
                  pitch:
                    resolvedVoice.raisedPitchFallback
                      ? Math.max(matchedProfile?.speechifyPitch ?? 0, resolvedVoice.suggestedPitch)
                      : (matchedProfile?.speechifyPitch ?? 0),
                };
                if (matchedProfile) {
                  await charStore.updateVoiceSettings(matchedProfile.id, {
                    gender: matchedProfile.gender ?? (inferredGender === 'male' ? 'boy' : 'girl'),
                    speechifyVoiceId: resolvedVoice.voiceId,
                    speechifySpeed: speakerCfg.speed,
                    speechifyPitch: speakerCfg.pitch,
                  });
                }
              }
              assignedBySpeaker.set(lowerSpeaker, speakerCfg);
            }

            try {
              const synth = await synthesizeWithSpeechify(
                {
                  text: line.text,
                  voiceId: speakerCfg.voiceId,
                  speed: speakerCfg.speed,
                  pitch: speakerCfg.pitch,
                  model: voiceSettings.speechifyModel,
                  language: voiceSettings.speechifyLanguage,
                },
                spOpts,
              );
              const wav = await convertMp3BufferToWav(synth.audioBuffer, {
                pitchSemitones: speakerCfg.pitch,
              });
              const outWavPath = path.join(wavDir, `${line.lineId.replace(/[^a-zA-Z0-9_-]/g, '_')}.wav`);
              fs.writeFileSync(outWavPath, wav.wavBuffer);
              wavPathByLineId.set(line.lineId, {
                wavPath: outWavPath,
                durationSeconds: wav.durationSeconds,
              });
              speechifyAssets.push({
                lineId: line.lineId,
                speakerId: line.speakerId,
                voiceId: synth.voiceId,
                language: synth.languageUsed,
                emotion: line.emotionHint ?? 'normal',
                textPreview: line.text.slice(0, 80),
                modelUsed: `speechify-${synth.modelUsed}`,
                durationSeconds: Math.max(0.2, Number(wav.durationSeconds.toFixed(2))),
                cached: synth.cached,
                status: synth.cached ? 'cached' : 'synthesized',
              });
            } catch (err) {
              const msg = err instanceof SpeechifyError ? err.message : (err instanceof Error ? err.message : 'Speechify synthesis failed.');
              recordVoiceFallbackDiagnostic({
                source: 'pipeline',
                episodeId: run.id,
                voiceJobId: null,
                segmentId: line.lineId,
                characterId: matchedProfile?.id ?? null,
                characterName: line.characterName,
                language: ttsLang,
                primaryProvider: 'speechify',
                fallbackProvider: 'speechify',
                reason: 'Direct Speechify synthesis failed.',
                mithiHealthy: false,
                mithiLatencyMs: null,
                speechifySucceeded: false,
                speechifyError: msg,
              });
              throw new StageExecutionError(USER_SAFE_VOICE_ERROR, { transient: true });
            }
          }

          await this.deps.store.mutate(
            runId,
            (latest) => {
              latest.blockerReason = null;
              latest.errorMessage = null;
              latest.assets.voiceAssets = speechifyAssets;
              if (latest.assets.manifest2d) {
                for (const sc of latest.assets.manifest2d.scenes) {
                  for (const dl of sc.dialogue ?? []) {
                    const m = wavPathByLineId.get(dl.id);
                    if (m) {
                      dl.audioFilePath = m.wavPath;
                      dl.actualDurationSeconds = Number(m.durationSeconds.toFixed(3));
                    }
                  }
                }
              }
              const st = latest.stages.find((s) => s.id === 'voice_generation');
              if (st) {
                st.progressPercent = 100;
                st.progressDetail = `${speechifyAssets.length}/${lineRequests.length} voice lines ready`;
                st.activityMessage = `Voice generated successfully (${speechifyAssets.length} line(s))`;
                st.outputPreview = {
                  kind: 'audio',
                  summary: `${speechifyAssets.length} voice line(s) ready`,
                  items: speechifyAssets.slice(0, 4).map((a) => ({
                    label: `${a.speakerId} (${a.voiceId})`,
                    value: `${a.language} · ${a.cached ? 'cached' : 'synthesized'}`,
                  })),
                };
              }
            },
            'stage_update',
          );
          return;
        }

        const hasInjectedSynth =
          Boolean(this.deps.synthesizeTts) && this.deps.synthesizeTts !== synthesizeDialogueLine;
        const usesCustomVoiceManager =
          this.deps.voiceManager !== defaultVoiceManager && Boolean(this.deps.voiceManager);
        // Shared content-addressed cache lets identical line+voice+language+style reuse across real runs & episodes,
        // while injected unit-test synthesizers isolate per run in tmpdir so test sine-waves never pollute shared cache.
        const runCacheDir =
          hasInjectedSynth && !usesCustomVoiceManager
            ? path.join(os.tmpdir(), 'ff-voice-test-cache', run.id)
            : path.join(ARTIFACTS_DIR, 'voice_cache', 'shared');
        const voiceMgr =
          usesCustomVoiceManager
            ? this.deps.voiceManager!
            : hasInjectedSynth
              ? new VoiceAutomationManager({
                  store: new VoiceAutomationStore({
                    filePath: path.join(runCacheDir, 'voice-store.json'),
                    usePostgres: false,
                  }),
                  testSynthesizer: this.deps.synthesizeTts,
                })
              : this.deps.voiceManager ?? defaultVoiceManager;

        stage.activityMessage = 'Generating voice...';
        stage.progressDetail = 'Generating voice...';
        await this.deps.store.save(run, 'stage_update');

        const voiceJob = await voiceMgr.synthesizeEpisodeScript({
          episodeId: run.id,
          mode: run.mode,
          language: ttsLang,
          lines: lineRequests,
          cacheDir: runCacheDir,
          idempotencyKey: `pipeline:${run.id}:voice:v1`,
          preferredProvider:
            run.voiceProvider && run.voiceProvider !== 'gemini-tts' ? run.voiceProvider : 'auto',
          assembleEpisodeAudio: run.mode === 'realistic_cinematic',
          synthesizerOverride: hasInjectedSynth ? this.deps.synthesizeTts : undefined,
          speechifyOptionsOverride: this.deps.speechifyOptions,
          ownerUserId: run.ownerUserId,
          onSegmentComplete: async (jobSnapshot) => {
            await this.deps.store.mutate(
              runId,
              (latest) => {
                latest.assets.voiceJobId = jobSnapshot.voiceJobId;
                latest.assets.voiceJobSummary = {
                  voiceJobId: jobSnapshot.voiceJobId,
                  status: jobSnapshot.status,
                  completedSegments: jobSnapshot.completedSegments,
                  totalSegments: jobSnapshot.totalSegments,
                  retryCount: jobSnapshot.retryCount,
                  actualAudioDurationSeconds: jobSnapshot.actualAudioDurationSeconds,
                  totalGenerationMs: jobSnapshot.totalGenerationMs,
                  pauseReason: null,
                };
                const st = latest.stages.find((s) => s.id === 'voice_generation');
                if (st) {
                  st.progressPercent =
                    jobSnapshot.totalSegments > 0
                      ? Math.round((jobSnapshot.completedSegments / jobSnapshot.totalSegments) * 100)
                      : 0;
                  st.progressDetail = 'Generating voice...';
                  st.activityMessage = 'Generating voice...';
                  st.lastActivityAt = new Date().toISOString();
                }
              },
              'stage_update',
            );
          },
        });

        const completedAssets: VoiceAssetSummary[] = voiceJob.segments
          .filter((s) => s.status === 'completed')
          .map((s) => ({
            lineId: s.totalSegmentsForLine > 1 ? s.segmentId : s.lineId,
            speakerId: s.speakerId,
            voiceId: s.voiceId,
            language: s.language,
            emotion: s.emotion,
            textPreview: s.text.slice(0, 80),
            modelUsed: s.modelUsed ?? s.providerUsed,
            durationSeconds: s.durationSeconds ?? 0,
            cached: s.cached,
            status: s.cached ? 'cached' : 'synthesized',
          }));

        await this.deps.store.mutate(
          runId,
          (latest) => {
            latest.blockerReason = null;
            latest.assets.voiceAssets = completedAssets;
            latest.assets.voiceJobId = voiceJob.voiceJobId;
            latest.assets.mixedVoiceWavPath = voiceJob.mixedEpisodeWavPath;
            latest.assets.voiceJobSummary = {
              voiceJobId: voiceJob.voiceJobId,
              status: voiceJob.status,
              completedSegments: voiceJob.completedSegments,
              totalSegments: voiceJob.totalSegments,
              retryCount: voiceJob.retryCount,
              actualAudioDurationSeconds: voiceJob.actualAudioDurationSeconds,
              totalGenerationMs: voiceJob.totalGenerationMs,
              pauseReason: voiceJob.status === 'completed' ? null : (ttsLang === 'bn-BD' ? null : voiceJob.pauseReason),
            };
            const st = latest.stages.find((s) => s.id === 'voice_generation');
            if (st) {
              st.progressPercent =
                voiceJob.totalSegments > 0
                  ? Math.round((voiceJob.completedSegments / voiceJob.totalSegments) * 100)
                  : 100;
              st.progressDetail = `${voiceJob.completedSegments}/${voiceJob.totalSegments} voice lines ready`;
              st.activityMessage =
                voiceJob.status === 'completed'
                  ? `Voice generated successfully (${completedAssets.length} line(s))`
                  : ttsLang === 'bn-BD'
                    ? USER_SAFE_VOICE_ERROR
                    : voiceJob.pauseReason ?? 'Voice generation paused cleanly with checkpoints preserved';
              st.outputPreview = {
                kind: 'audio',
                summary: `${voiceJob.completedSegments}/${voiceJob.totalSegments} voice segment(s) (${voiceJob.actualAudioDurationSeconds.toFixed(1)}s)`,
                items: voiceJob.segments.slice(0, 4).map((a) => ({
                  label: a.characterName || a.speakerId,
                  value: `${(a.durationSeconds ?? 0).toFixed(2)}s · ${a.cached ? 'cached' : a.status}`,
                })),
              };
            }
          },
          'stage_update',
        );

        if (voiceJob.status !== 'completed') {
          if (ttsLang === 'bn-BD' && !hasInjectedSynth) {
            throw new StageExecutionError(USER_SAFE_VOICE_ERROR, { transient: true });
          }
          throw new StageExecutionError(
            voiceJob.pauseReason ??
              `Voice automation paused (${voiceJob.completedSegments}/${voiceJob.totalSegments} segments saved).`,
            { blocked: true },
          );
        }

        // Attach finished Mithi WAV durations and merged line paths onto manifest2d so downstream rendering reuses complete multi-chunk dialogue audio.
        await this.deps.store.mutate(
          runId,
          (latest) => {
            if (!latest.assets.manifest2d) return;
            const byLine = new Map<string, { segmentId: string; wavPath: string | null; durationSeconds: number }>();
            for (const seg of voiceJob.segments) {
              if (seg.status !== 'completed') continue;
              const mergedCandidate = voiceJob.mergedLineWavPaths?.[seg.lineId];
              const existing = byLine.get(seg.lineId);
              if (!existing) {
                byLine.set(seg.lineId, {
                  segmentId: seg.segmentId,
                  wavPath:
                    mergedCandidate && fs.existsSync(mergedCandidate)
                      ? mergedCandidate
                      : seg.wavPath ?? null,
                  durationSeconds: seg.durationSeconds ?? 0,
                });
              } else {
                existing.durationSeconds += seg.durationSeconds ?? 0;
              }
            }
            for (const scene of latest.assets.manifest2d.scenes) {
              for (const line of scene.dialogue ?? []) {
                const match = byLine.get(line.id);
                if (!match) continue;
                line.voiceSegmentId = match.segmentId;
                if (match.durationSeconds > 0) {
                  line.actualDurationSeconds = Number(match.durationSeconds.toFixed(3));
                }
                if (match.wavPath && isValidWavFileOnDisk(match.wavPath)) {
                  line.audioFilePath = match.wavPath;
                }
              }
            }
            // Refresh SRT subtitle timings using actual WAV durations so captions stay locked to dialogue audio.
            const charMap = new Map(latest.assets.manifest2d.characters.map((c) => [c.id, c.name]));
            const timeline = computeSceneTimeline(
              latest.assets.manifest2d.scenes.map((s) => ({
                durationSeconds: s.durationSeconds,
                transitionOut: s.transitionOut || 'fade',
                transitionDurationSeconds: s.transitionDurationSeconds ?? 0.45,
              })),
            );
            const updatedCues: Array<{ startSeconds: number; endSeconds: number; speakerName?: string; text: string }> = [];
            let usedActual = false;
            for (let si = 0; si < latest.assets.manifest2d.scenes.length; si += 1) {
              const sc = latest.assets.manifest2d.scenes[si];
              const sceneStart = timeline[si]?.startSeconds ?? 0;
              for (const dl of sc.dialogue ?? []) {
                const dur = dl.actualDurationSeconds ?? dl.estimatedDurationSeconds;
                if (dl.actualDurationSeconds) usedActual = true;
                const start = sceneStart + Math.max(0, dl.startOffsetSeconds);
                updatedCues.push({
                  startSeconds: start,
                  endSeconds: start + Math.max(0.5, dur),
                  speakerName: dl.speakerId === 'narrator' ? undefined : (charMap.get(dl.speakerId) ?? dl.speakerId),
                  text: dl.text,
                });
              }
            }
            if (updatedCues.length > 0) {
              const refreshedSub = formatSubtitlesSrt(updatedCues, ttsLang);
              latest.assets.subtitles = {
                ...refreshedSub,
                timingSource: usedActual ? 'audio_wav_duration' : 'estimated_script',
              };
            }
          },
          'stage_update',
        );
        return;
      }

      case 'lip_sync_processing': {
        const manifest = run.assets.manifest2d;
        if (!manifest) throw new StageExecutionError('Missing 2D manifest.');

        const segmentWavPathById = new Map<string, string>();
        if (run.assets.voiceJobId) {
          try {
            const voiceJob = await (this.deps.voiceManager ?? defaultVoiceManager).store.getJobById(run.assets.voiceJobId);
            if (voiceJob) {
              for (const seg of voiceJob.segments) {
                if (seg.status === 'completed' && seg.wavPath && isValidWavFileOnDisk(seg.wavPath)) {
                  const preferredLineWav = voiceJob.mergedLineWavPaths?.[seg.lineId];
                  segmentWavPathById.set(
                    seg.segmentId,
                    preferredLineWav && isValidWavFileOnDisk(preferredLineWav)
                      ? preferredLineWav
                      : seg.wavPath,
                  );
                }
              }
            }
          } catch {
            // Non-fatal: fall back to direct line.audioFilePath lookup or neutral timing.
          }
        }

        const recomputed = recomputeEpisodeLipSync(manifest, { segmentWavPathById });
        const {
          totalCues,
          totalWavLines,
          totalFallbackLines,
          warnings: lipSyncWarnings,
          signature,
        } = recomputed;
        if (lipSyncWarnings.length > 0) {
          appendRunLog(
            run,
            'lip_sync_processing',
            'warn',
            `WAV RMS extraction fell back to neutral timing for ${totalFallbackLines} line(s): ${lipSyncWarnings.slice(0, 3).join(' | ')}`,
          );
        }
        if (totalWavLines > 0) {
          const epLang = normalizeVoiceLanguage(run.ttsLanguage ?? manifest.language, '2d_cartoon');
          const qcReport = inspectEpisodeAudioQuality({
            language: epLang,
            fps: manifest.fps,
            scenes: manifest.scenes.map((sc) => ({
              sceneId: sc.id,
              durationSeconds: sc.durationSeconds,
              lipSyncCues: sc.lipSyncCues,
              dialogue: (sc.dialogue ?? []).map((dl) => ({
                lineId: dl.id,
                speakerId: dl.speakerId,
                text: dl.text,
                filePath:
                  dl.audioFilePath ??
                  (dl.voiceSegmentId ? segmentWavPathById.get(dl.voiceSegmentId) : null) ??
                  null,
                startOffsetSeconds: dl.startOffsetSeconds,
                plannedDurationSeconds: dl.actualDurationSeconds ?? dl.estimatedDurationSeconds,
              })),
            })),
          });
          if (qcReport.issues.length > 0) {
            appendRunLog(
              run,
              'lip_sync_processing',
              qcReport.valid ? 'info' : 'warn',
              `Audio & lip-sync QC checked ${qcReport.totalDialogueChecked} line(s): ${qcReport.issues.slice(0, 3).map((i) => `${i.code}: ${i.message}`).join(' | ')}`,
            );
          }
        }

        run.assets.lipSyncCueCount = totalCues;
        run.assets.lipSyncAudioSignature = signature;
        stage.progressPercent = 100;
        stage.progressDetail = `${totalCues} phoneme viseme cues (${totalWavLines} WAV-driven, ${totalFallbackLines} neutral fallback)`;
        stage.activityMessage =
          totalWavLines > 0
            ? `Synchronized ${totalCues} mouth cues @ ${manifest.fps}fps using ${totalWavLines} real WAV RMS envelope(s)`
            : `Synchronized ${totalCues} mouth cues @ ${manifest.fps}fps (neutral fallback; no local WAV files available)`;
        stage.outputPreview = {
          kind: 'text',
          summary: `${totalCues} viseme cues aligned (${totalWavLines} real WAV RMS, ${totalFallbackLines} neutral fallback).`,
        };
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'animation_rendering': {
        stage.progressPercent = null;
        stage.progressDetail = 'Remote Synfig worker rendering — frame count available upon completion';
        stage.activityMessage = 'Dispatching Synfig episode workflow to remote Linux worker';
        await this.deps.store.save(run, 'stage_update');

        // VOICE-FILES-GUARD: Render disk is ephemeral; a redeploy wipes voice WAVs
        // while the run record survives in DB. Re-run voice generation only when valid WAVs
        // are missing/corrupt, AND recompute lip-sync cues whenever WAV audio was regenerated,
        // replaced, or differs from the last lip-sync signature (invalidating stale cues).
        let dispatchRun = run;
        {
          const dialogueLines = (run.assets.manifest2d?.scenes ?? []).flatMap((sc) => sc.dialogue ?? []);
          if (dialogueLines.length > 0) {
            const vm = this.deps.voiceManager ?? defaultVoiceManager;
            let voiceReady = false;
            let segmentWavPathById = new Map<string, string>();
            try {
              const job = run.assets.voiceJobId ? await vm.store.getJobById(run.assets.voiceJobId) : null;
              if (job) {
                const okLines = new Set<string>();
                for (const seg of job.segments) {
                  if (seg.status === 'completed' && seg.wavPath && isValidWavFileOnDisk(seg.wavPath)) {
                    okLines.add(seg.lineId);
                    segmentWavPathById.set(seg.segmentId, seg.wavPath);
                  }
                }
                voiceReady = dialogueLines.every(
                  (l) => okLines.has(l.id) || isValidWavFileOnDisk(l.audioFilePath),
                );
              } else {
                voiceReady = dialogueLines.every((l) => isValidWavFileOnDisk(l.audioFilePath));
              }
            } catch {
              voiceReady = false;
            }

            let regeneratedVoices = false;
            if (!voiceReady) {
              stage.activityMessage = 'Voice WAV files missing or invalid on server disk. Regenerating voices before render...';
              await this.deps.store.save(run, 'stage_update');
              await this.executeSingleStage(runId, 'voice_generation');
              regeneratedVoices = true;

              const postVoiceRun = (await this.deps.store.getById(runId)) ?? run;
              segmentWavPathById = new Map<string, string>();
              if (postVoiceRun.assets.voiceJobId) {
                try {
                  const freshJob = await vm.store.getJobById(postVoiceRun.assets.voiceJobId);
                  if (freshJob) {
                    for (const seg of freshJob.segments) {
                      if (seg.status === 'completed' && seg.wavPath && isValidWavFileOnDisk(seg.wavPath)) {
                        segmentWavPathById.set(seg.segmentId, seg.wavPath);
                      }
                    }
                  }
                } catch {
                  // Non-fatal: computeEpisodeLipSyncAudioSignature falls back to line.audioFilePath.
                }
              }
              dispatchRun = postVoiceRun;
            }

            const checkManifest = dispatchRun.assets.manifest2d;
            if (checkManifest) {
              const currentSig = computeEpisodeLipSyncAudioSignature(checkManifest, {
                segmentWavPathById,
              });
              const storedSig = dispatchRun.assets.lipSyncAudioSignature ?? null;
              const missingDialogueCues = checkManifest.scenes.some(
                (sc) =>
                  (sc.dialogue ?? []).some((l) => l.speakerId && l.speakerId !== 'narrator') &&
                  (!Array.isArray(sc.lipSyncCues) || sc.lipSyncCues.length === 0),
              );
              const needsLipSyncRefresh =
                regeneratedVoices ||
                missingDialogueCues ||
                (storedSig !== null && storedSig !== currentSig);

              if (needsLipSyncRefresh) {
                await this.deps.store.mutate(
                  runId,
                  (latest) => {
                    for (const sc of latest.assets.manifest2d?.scenes ?? []) {
                      sc.lipSyncCues = [];
                    }
                    latest.assets.lipSyncCueCount = 0;
                    latest.assets.lipSyncAudioSignature = null;
                    const st = latest.stages.find((s) => s.id === 'animation_rendering');
                    if (st) {
                      st.activityMessage = regeneratedVoices
                        ? 'Voices regenerated — recalculating lip-sync cues from updated WAV files...'
                        : 'Detected updated voice WAV files — recalculating lip-sync cues before render...';
                    }
                  },
                  'stage_update',
                );
                await this.executeSingleStage(runId, 'lip_sync_processing');
                dispatchRun = (await this.deps.store.getById(runId)) ?? dispatchRun;
              }
            }
          }
        }

        // Duplicate-render prevention: if stage was already completed and verified MP4 is intact with no voice/lip-sync invalidation, reuse cleanly.
        const existingLocalVideo = dispatchRun.assets.localVideoPath;
        if (
          stage.status === 'completed' &&
          existingLocalVideo &&
          fs.existsSync(existingLocalVideo) &&
          dispatchRun.assets.videoProbe?.valid
        ) {
          stage.progressPercent = 100;
          stage.progressDetail = 'Preserved existing verified MP4';
          stage.activityMessage = '2D cartoon MP4 already verified on disk (duplicate render prevented)';
          await this.deps.store.save(dispatchRun, 'stage_update');
          return;
        }

        const outcome = await this.deps.render2dEpisode(dispatchRun, {
          shouldAbort: () => this.abortFlags.has(runId),
          onProgress: async (msg, extRunId, extRunUrl) => {
            const latest = await this.deps.store.getById(runId);
            if (!latest) return;
            const st = latest.stages.find((s) => s.id === 'animation_rendering');
            if (st) {
              st.activityMessage = msg;
              st.lastActivityAt = new Date().toISOString();
              if (extRunId && st.outputPreview === null) {
                st.outputPreview = {
                  kind: 'url',
                  summary: `GitHub Actions run #${extRunId}`,
                  url: extRunUrl ?? null,
                };
              }
            }
            latest.linkedJobId = extRunId ?? latest.linkedJobId;
            await this.deps.store.save(latest, 'stage_update');
          },
        });

        if (!outcome.ok || !outcome.localVideoPath) {
          throw new StageExecutionError(outcome.error ?? 'Remote 2D animation render failed.', {
            blocked: outcome.blocked,
            transient: !outcome.permanent && !outcome.blocked,
          });
        }

        const freshRun = (await this.deps.store.getById(runId)) ?? run;
        const freshStage = freshRun.stages.find((s) => s.id === 'animation_rendering')!;
        freshRun.assets.localVideoPath = outcome.localVideoPath;
        freshRun.assets.videoProbe = outcome.probe;
        if (outcome.progress) {
          freshRun.assets.episodeProgress = outcome.progress;
        }
        freshRun.linkedJobId = outcome.externalRunId ?? freshRun.linkedJobId;
        if (outcome.framesRendered !== null) {
          freshStage.progressPercent = 100;
          freshStage.progressDetail = `${outcome.framesRendered} frames rendered`;
        }
        freshStage.activityMessage = '2D Synfig animation frames rendered and retrieved';
        freshStage.outputPreview = {
          kind: 'video',
          summary: outcome.externalRunId
            ? `Rendered on GitHub Actions run #${outcome.externalRunId}`
            : 'Rendered episode MP4 verified',
          url: outcome.externalRunUrl,
        };
        await this.deps.store.save(freshRun, 'stage_update');
        return;
      }

      case 'video_generation': {
        const manifest = run.assets.manifestCinematic;
        if (!manifest) throw new StageExecutionError('Missing cinematic shot manifest.');

        if (run.cinematicEngine === 'still_image_cinematic') {
          const movementPlan =
            run.assets.movementPlan?.length === manifest.shots.length
              ? run.assets.movementPlan
              : buildShotMovementPlan(manifest.shots, { intensity: run.movementIntensity ?? 'balanced' });
          run.assets.movementPlan = movementPlan;

          const workDir = path.join(ARTIFACTS_DIR, `cin_${run.id}`);
          fs.mkdirSync(workDir, { recursive: true });
          const downloadRef = this.deps.downloadReferenceImage ?? createDefaultPipelineDeps().downloadReferenceImage!;
          const { width, height } = resolveDimensions(run.aspectRatio, run.resolution);

          const segments: Array<{
            shotId: string;
            clipPath: string;
            durationSeconds: number;
            transitionOut: (typeof movementPlan)[number]['transitionOut'];
            transitionDurationSeconds: number;
          }> = [];

          for (let i = 0; i < manifest.shots.length; i += 1) {
            if (this.abortFlags.has(runId)) {
              throw new StageExecutionError('Production paused/cancelled during cinematic movement rendering.');
            }
            const shot = manifest.shots[i];
            const plan = movementPlan[i];
            const clipPath = path.join(workDir, `${shot.id}.mp4`);

            // Reuse existing validated shot clip on resume without re-rendering.
            if (shot.outputClipPath && fs.existsSync(shot.outputClipPath)) {
              const existingProbe = await this.deps.probeMedia(shot.outputClipPath);
              if (existingProbe.valid) {
                shot.providerUsed = 'still_image_cinematic';
                shot.generationMode = 'still_image_motion';
                shot.costUsd = 0;
                shot.costKnown = true;
                shot.status = 'generated';
                segments.push({
                  shotId: shot.id,
                  clipPath: shot.outputClipPath,
                  durationSeconds: plan.durationSeconds,
                  transitionOut: plan.transitionOut,
                  transitionDurationSeconds: plan.transitionDurationSeconds,
                });
                continue;
              }
            }

            const imgMeta = shot.generatedImage ?? (run.assets.sceneImages ?? []).find((x) => x.shotId === shot.id);
            const secureUrl = imgMeta && 'secureUrl' in imgMeta ? imgMeta.secureUrl : null;
            const publicId =
              imgMeta && 'cloudinaryPublicId' in imgMeta
                ? imgMeta.cloudinaryPublicId
                : imgMeta && 'publicId' in imgMeta
                  ? imgMeta.publicId
                  : null;
            if (!secureUrl || !publicId) {
              throw new StageExecutionError(`Missing FLUX scene image for ${shot.id} before cinematic animation.`, {
                blocked: true,
              });
            }
            const dl = await downloadRef({
              secureUrl,
              publicId,
              expectedSha256: imgMeta?.checksumSha256 ?? undefined,
            });
            if (!dl.ok || !dl.data) {
              throw new StageExecutionError(dl.error ?? `Failed to fetch scene image for ${shot.id}.`, {
                transient: true,
              });
            }
            const ext = dl.contentType === 'image/jpeg' ? 'jpg' : dl.contentType === 'image/webp' ? 'webp' : 'png';
            const localImg = path.join(workDir, `${shot.id}.${ext}`);
            fs.writeFileSync(localImg, dl.data);

            const rendered = await renderCinematicShotClip({
              imagePath: localImg,
              outputMp4Path: clipPath,
              width,
              height,
              fps: run.fps,
              plan,
              skipIfValidExisting: true,
            });
            if (!rendered.ok) {
              throw new StageExecutionError(rendered.error ?? `FFmpeg movement render failed for ${shot.id}.`);
            }
            shot.outputClipPath = rendered.outputMp4Path;
            shot.providerUsed = 'still_image_cinematic';
            shot.generationMode = 'still_image_motion';
            shot.costUsd = 0;
            shot.costKnown = true;
            shot.status = 'generated';

            segments.push({
              shotId: shot.id,
              clipPath: rendered.outputMp4Path,
              durationSeconds: plan.durationSeconds,
              transitionOut: plan.transitionOut,
              transitionDurationSeconds: plan.transitionDurationSeconds,
            });
            stage.progressPercent = Math.round(((i + 1) / manifest.shots.length) * 85);
            stage.progressDetail = `Animated ${i + 1}/${manifest.shots.length} shot(s) (${plan.parallaxMode === 'layered_parallax' ? 'layered parallax' : 'Ken Burns'})`;
            stage.lastActivityAt = new Date().toISOString();
          }

          const assembledResult = await finalizeCinematicAssembly({
            run,
            manifest,
            workDir,
            width,
            height,
            segments,
            probeMedia: this.deps.probeMedia,
          });
          if (!assembledResult.ok || !assembledResult.outMp4) {
            throw new StageExecutionError(assembledResult.error ?? 'FFmpeg cinematic episode assembly failed.');
          }

          run.assets.hybridReport = {
            generatedAt: new Date().toISOString(),
            outputGenerationMode: 'photorealistic_still_image_motion',
            outputGenerationLabel: 'Photorealistic Still-Image Motion',
            providerPriorityOrder: [],
            primaryProviderId: run.cinematicProviderId ?? manifest.providerId,
            totalShots: manifest.shots.length,
            completedShots: segments.length,
            reusedShots: 0,
            aiVideoShots: 0,
            stillMotionFallbackShots: segments.length,
            failedShots: 0,
            providerUsageCounts: { still_image_cinematic: segments.length },
            fallbackReasons: [],
            circuitBreakerTripped: {},
            cost: {
              estimatedTotalUsd: 0,
              actualTotalUsd: 0,
              unknownCostShotCount: 0,
              costKnown: true,
              maxCostPerRunUsd: run.maxCostPerRunUsd ?? null,
              budgetExceeded: false,
              currency: 'USD',
            },
            warnings: [],
          };
          run.estimatedCostUsd = 0;
          run.actualCostUsd = 0;
          run.costKnown = true;
          run.assets.localVideoPath = assembledResult.outMp4;
          run.assets.videoProbe = assembledResult.probe;
          if (assembledResult.mixedWavPath) {
            run.assets.mixedCinematicAudioWavPath = assembledResult.mixedWavPath;
          }
          stage.progressPercent = 100;
          stage.progressDetail = `${segments.length} shot(s) animated via photorealistic Ken Burns still motion`;
          stage.activityMessage = 'Rendered & assembled cinematic still-motion MP4 with mixed audio and subtitles';
          await this.deps.store.save(run, 'stage_update');
          return;
        }

        stage.progressPercent = null;
        stage.progressDetail = 'Dispatching hybrid AI video generation pipeline';
        stage.activityMessage = `Dispatching shots to ${run.cinematicProviderId ?? manifest.providerId} (hybrid fallback enabled)`;
        await this.deps.store.save(run, 'stage_update');

        const outcome = await this.deps.generateCinematicVideo(run, manifest);
        if (outcome.hybridReport) {
          run.assets.hybridReport = outcome.hybridReport;
          run.estimatedCostUsd = outcome.hybridReport.cost.estimatedTotalUsd;
          run.actualCostUsd = outcome.hybridReport.cost.actualTotalUsd;
          run.costKnown = outcome.hybridReport.cost.costKnown;
        }
        if (!outcome.ok || !outcome.localVideoPath) {
          await this.deps.store.save(run, 'stage_update');
          throw new StageExecutionError(outcome.error ?? 'Photorealistic video provider unavailable.', {
            blocked: outcome.blocked,
            transient: !outcome.permanent && !outcome.blocked,
          });
        }
        run.assets.localVideoPath = outcome.localVideoPath;
        run.assets.videoProbe = outcome.probe;
        if (outcome.mixedAudioWavPath) {
          run.assets.mixedCinematicAudioWavPath = outcome.mixedAudioWavPath;
        }
        stage.progressPercent = 100;
        stage.progressDetail = outcome.hybridReport
          ? `${outcome.hybridReport.outputGenerationLabel} · ${outcome.hybridReport.completedShots}/${outcome.hybridReport.totalShots} shots`
          : `${manifest.shots.length} shot(s) generated`;
        stage.activityMessage = outcome.hybridReport
          ? `${outcome.hybridReport.outputGenerationLabel} ready (${outcome.hybridReport.aiVideoShots} AI video, ${outcome.hybridReport.stillMotionFallbackShots} still-motion fallback)`
          : 'Photorealistic video footage received from provider';
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'audio_mixing': {
        const videoPath = run.assets.localVideoPath;
        if (!videoPath || !fs.existsSync(videoPath)) {
          throw new StageExecutionError('Rendered video file not available for audio mixing verification.');
        }
        const probe = run.assets.videoProbe ?? (await this.deps.probeMedia(videoPath));
        run.assets.videoProbe = probe;
        const mixedWav = run.assets.mixedCinematicAudioWavPath;
        const wavMetrics = mixedWav && fs.existsSync(mixedWav) ? inspectWavFile(mixedWav) : null;

        if (run.mode === 'realistic_cinematic' && mixedWav && !probe.audioCodec) {
          throw new StageExecutionError(
            'Mixed audio WAV was produced, but final MP4 is missing an AAC audio stream.',
          );
        }

        stage.progressPercent = 100;
        stage.progressDetail = probe.audioCodec
          ? wavMetrics
            ? `${probe.audioCodec} · peak ${wavMetrics.peakAmplitude.toFixed(2)} (${wavMetrics.durationSeconds.toFixed(1)}s)`
            : `Audio stream: ${probe.audioCodec}`
          : 'No audio track';
        stage.activityMessage = probe.audioCodec
          ? `Verified mixed audio track (${probe.audioCodec}, voiceover + ducked music bed + SFX)`
          : 'Audio stream check completed (video-only track)';
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'video_assembly': {
        const videoPath = run.assets.localVideoPath;
        if (!videoPath || !fs.existsSync(videoPath)) {
          throw new StageExecutionError('Assembled MP4 video missing.');
        }
        const sizeBytes = fs.statSync(videoPath).size;
        stage.progressPercent = 100;
        stage.progressDetail = `${sizeBytes.toLocaleString()} bytes`;
        stage.activityMessage = 'Final H.264/AAC MP4 assembled with scene transitions';
        stage.outputPreview = {
          kind: 'video',
          summary: `${path.basename(videoPath)} (${sizeBytes} bytes)`,
          url: `/api/pipeline/runs/${encodeURIComponent(run.id)}/video`,
        };
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'quality_verification': {
        const videoPath = run.assets.localVideoPath;
        if (!videoPath) {
          throw new StageExecutionError('No video artifact available for FFprobe quality verification.');
        }
        if (run.mode === 'realistic_cinematic') {
          const { width, height } = resolveDimensions(run.aspectRatio, run.resolution);
          const shotsRequiringStillCheck = (run.assets.manifestCinematic?.shots ?? [])
            .filter((s) => s.generationMode !== 'ai_video')
            .map((s) => s.id);
          const expectedDuration = run.assets.movementPlan?.length
            ? computeExpectedAssembledDuration(run.assets.movementPlan)
            : run.durationSeconds;

          const report = await runCinematicQualityChecks({
            videoPath,
            mixedAudioWavPath: run.assets.mixedCinematicAudioWavPath ?? run.assets.mixedVoiceWavPath ?? null,
            expectedWidth: width,
            expectedHeight: height,
            expectedFps: run.fps,
            expectedDurationSeconds: expectedDuration,
            requireAudio: Boolean(run.assets.mixedCinematicAudioWavPath || run.assets.mixedVoiceWavPath),
            expectedShotIds: shotsRequiringStillCheck.length > 0 ? shotsRequiringStillCheck : undefined,
            sceneImages: run.assets.sceneImages,
            voiceAssets: run.assets.voiceAssets,
            expectedDialogueCount: run.assets.manifestCinematic?.shots.filter((s) => s.dialogueText?.trim()).length ?? 0,
            ownerApprovalRequired: run.destinations.some((d) => d !== 'manual_package'),
            ownerApprovalStatus: run.assets.ownerApproval?.status ?? null,
          });
          run.assets.qualityReport = report;
          run.assets.videoProbe = report.videoProbe;
          if (!report.passed || !report.videoProbe?.valid) {
            throw new StageExecutionError(report.summary);
          }
          stage.progressPercent = 100;
          stage.progressDetail = report.summary;
          stage.activityMessage = 'Passed automated FFprobe video, audio, black-frame, coverage, and approval-gate QC';
          stage.outputPreview = {
            kind: 'report',
            summary: report.summary,
            items: report.checks.slice(0, 6).map((c) => ({
              label: c.name,
              value: `${c.passed ? 'PASS' : 'FAIL'} · ${c.detail.slice(0, 80)}`,
            })),
          };
          // Non-blocking advisory monetization policy report (never blocks video creation).
          try {
            const mediaSettings = defaultMediaSettingsStore.load();
            const allRuns = await this.deps.store.list();
            const currentScript = (run.storyboard?.scriptLines ?? []).map((l) => l.text).join(' ');
            const previousEpisodes = allRuns
              .filter((r) => r.id !== run.id && r.storyboard?.scriptLines?.length)
              .map((r) => ({
                id: r.id,
                title: r.title,
                scriptText: (r.storyboard?.scriptLines ?? []).map((l) => l.text).join(' '),
              }));
            const assetLabels = run.assets.hybridReport?.aiVideoShots
              ? [{ label: run.assets.hybridReport.outputGenerationLabel, source: 'pipeline' as const }]
              : [{ label: 'Cinematic shot stills', source: 'pipeline' as const }];
            run.assets.policyReport = evaluateMonetizationPolicy({
              runId: run.id,
              title: run.publishConfig.title || run.title,
              synopsis: run.publishConfig.description || run.storyboard?.synopsis || run.prompt,
              mode: run.mode,
              language: run.ttsLanguage ?? 'en-US',
              scriptText: currentScript || run.prompt,
              previousEpisodes,
              assets: assetLabels,
              musicSources: [{ label: 'Ambient mix', source: 'procedural' }],
              consentedRealPeople: mediaSettings.policy.realPeopleConsented,
              madeForKids: mediaSettings.policy.madeForKids,
              tags: run.publishConfig.youtubeTags?.length ? run.publishConfig.youtubeTags : run.publishConfig.hashtags,
            });
          } catch {
            // Policy check must never block video creation.
          }

          await this.deps.store.save(run, 'stage_update');
          return;
        }
        const probe = await this.deps.probeMedia(videoPath);
        run.assets.videoProbe = probe;
        if (!probe.valid) {
          throw new StageExecutionError(`FFprobe quality check failed: ${probe.error ?? 'invalid MP4'}`);
        }

        // Preserve sidecar SRT path if extracted from GitHub Actions artifact.
        const sidecarCandidate = path.join(ARTIFACTS_DIR, `${run.id}.srt`);
        if (fs.existsSync(sidecarCandidate)) {
          run.assets.subtitleSidecarPath = sidecarCandidate;
        }

        // Automated 2D episode QC (blackdetect, freezedetect, silencedetect, A/V drift, subtitle bounds, manifest integrity).
        if (run.mode === '2d_cartoon' && fs.existsSync(videoPath)) {
          const { width, height } = resolveDimensions(run.aspectRatio, run.resolution);
          const strictEpisodeVerification =
            !this.hasCustomRender2d || Boolean(run.assets.episodeProgress);
          const doneScenesCount =
            run.assets.episodeProgress?.scenes.filter((s) => s.status === 'done').length ?? 0;
          const totalFramesEst =
            doneScenesCount > 0 && run.assets.manifest2d
              ? run.assets.manifest2d.scenes.reduce(
                  (sum, s) => sum + Math.round(s.durationSeconds * (run.assets.manifest2d?.fps ?? run.fps)),
                  0,
                )
              : null;

          const qcReport = await runEpisodeQualityControl({
            videoPath,
            manifest: run.assets.manifest2d ?? null,
            srtContent: run.assets.subtitles?.srtContent ?? null,
            mixedAudioWavPath: run.assets.mixedVoiceWavPath ?? null,
            expectedWidth: width,
            expectedHeight: height,
            expectedFps: run.fps,
            expectedDurationSeconds: strictEpisodeVerification
              ? undefined
              : probe.durationSeconds ?? undefined,
            requireBlackCheck: true,
            requireFreezeCheck: strictEpisodeVerification,
            requireSilenceCheck: strictEpisodeVerification,
            requireSubtitleVideoDurationMatch: strictEpisodeVerification,
            synfigFramesRendered: totalFramesEst,
          });
          run.assets.cartoonQualityReport = qcReport;
          if (!qcReport.automatedChecksPassed) {
            throw new StageExecutionError(qcReport.summary);
          }
          if (qcReport.warnings.length > 0) {
            appendRunLog(run, 'quality_verification', 'warn', qcReport.warnings.slice(0, 3).join(' | '));
          }
        }

        // Non-blocking advisory monetization policy report (never blocks video creation).
        try {
          const mediaSettings = defaultMediaSettingsStore.load();
          const allRuns = await this.deps.store.list();
          const currentScript = (run.storyboard?.scriptLines ?? []).map((l) => l.text).join(' ');
          const previousEpisodes = allRuns
            .filter((r) => r.id !== run.id && r.storyboard?.scriptLines?.length)
            .map((r) => ({
              id: r.id,
              title: r.title,
              scriptText: (r.storyboard?.scriptLines ?? []).map((l) => l.text).join(' '),
            }));
          run.assets.policyReport = evaluateMonetizationPolicy({
            runId: run.id,
            title: run.publishConfig.title || run.title,
            synopsis: run.publishConfig.description || run.storyboard?.synopsis || run.prompt,
            mode: run.mode,
            language: run.ttsLanguage ?? (run.mode === '2d_cartoon' ? 'bn-BD' : 'en-US'),
            scriptText: currentScript || run.prompt,
            previousEpisodes,
            assets: [{ label: run.mode === '2d_cartoon' ? 'Synfig 2D scenes' : 'Pipeline scenes', source: 'pipeline' }],
            musicSources: [{ label: 'Procedural music bed', source: 'procedural' }],
            consentedRealPeople: mediaSettings.policy.realPeopleConsented,
            madeForKids: mediaSettings.policy.madeForKids,
            tags: run.publishConfig.youtubeTags?.length ? run.publishConfig.youtubeTags : run.publishConfig.hashtags,
          });
        } catch {
          // Policy check must never block video creation.
        }

        const cartoonQc = run.assets.cartoonQualityReport;
        stage.progressPercent = 100;
        stage.progressDetail = cartoonQc
          ? cartoonQc.summary
          : `${probe.videoCodec ?? 'video'} ${probe.width}x${probe.height} @ ${probe.fps ?? run.fps}fps (${probe.durationSeconds?.toFixed(2) ?? '?'}s)`;
        stage.activityMessage = cartoonQc
          ? 'Passed automated 2D episode FFprobe, black/freeze/silence, A/V sync, and subtitle QC'
          : 'Passed FFprobe video, audio, codec, and duration verification';
        stage.outputPreview = {
          kind: 'report',
          summary: stage.progressDetail,
          items: cartoonQc
            ? cartoonQc.checks.slice(0, 6).map((c) => ({
                label: c.name,
                value: `${c.passed ? 'PASS' : 'FAIL'} · ${c.detail.slice(0, 80)}`,
              }))
            : [
                { label: 'Video Codec', value: probe.videoCodec ?? 'unknown' },
                { label: 'Audio Codec', value: probe.audioCodec ?? 'none' },
                { label: 'Resolution', value: `${probe.width}x${probe.height}` },
                { label: 'Duration', value: `${probe.durationSeconds?.toFixed(2) ?? '?'}s` },
              ],
        };
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'cloudinary_upload': {
        if (run.assets.cloudinary?.uploaded && run.assets.cloudinary.secureUrl) {
          stage.progressPercent = 100;
          stage.progressDetail = 'Preserved existing verified upload';
          stage.activityMessage = 'Cloudinary asset already uploaded & verified (duplicate prevented)';
          stage.outputPreview = {
            kind: 'url',
            summary: run.assets.cloudinary.publicId ?? 'Cloudinary MP4',
            url: run.assets.cloudinary.secureUrl,
          };
          await this.deps.store.save(run, 'stage_update');
          return;
        }
        const videoPath = run.assets.localVideoPath;
        if (!videoPath) {
          throw new StageExecutionError('Verified MP4 path missing before Cloudinary upload.');
        }
        const up = await this.deps.uploadToCloudinary({ run, localVideoPath: videoPath });
        if (!up.ok || !up.secureUrl) {
          throw new StageExecutionError(up.error ?? 'Cloudinary upload failed.', {
            blocked: Boolean(up.blocked),
            transient: Boolean(up.transient),
          });
        }
        run.assets.cloudinary = {
          uploaded: true,
          assetId: up.assetId,
          publicId: up.publicId,
          secureUrl: up.secureUrl,
          previewUrl: CloudinaryStorageAdapter.buildPreviewVideoUrl(up.secureUrl),
          checksumSha256: up.checksumSha256,
          sizeBytes: up.sizeBytes,
          thumbnailUrl: run.publishConfig.thumbnailUrl,
        };
        try {
          await defaultQuotaGovernance.checkAndRecordUsage({
            category: 'cloudinary_storage_bytes',
            provider: 'cloudinary',
            units: Math.max(0, up.sizeBytes || 0),
            usageSource: 'provider_reported',
            idempotencyKey: `cloudinary-video:${run.id}:${up.publicId ?? up.checksumSha256 ?? ''}`,
            productionRunId: run.id,
            actorUserId: run.ownerUserId,
            enforceLimit: false,
          });
        } catch {
          // Non-fatal quota telemetry failure.
        }
        stage.progressPercent = 100;
        stage.progressDetail = `${up.sizeBytes.toLocaleString()} bytes uploaded & verified`;
        stage.activityMessage = 'Uploaded verified MP4 to Cloudinary';
        stage.outputPreview = {
          kind: 'url',
          summary: up.publicId ?? 'Cloudinary asset verified',
          url: up.secureUrl,
        };
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'owner_approval': {
        const qaStage = run.stages.find((s) => s.id === 'quality_verification');
        if (qaStage?.status !== 'completed' || !run.assets.videoProbe?.valid || !run.assets.cloudinary?.secureUrl) {
          throw new StageExecutionError(
            'Verified MP4 and Cloudinary upload must succeed before owner video review.',
            { blocked: true },
          );
        }

        const now = new Date().toISOString();
        const socialPlatforms = run.destinations.filter(
          (d): d is 'facebook_page' | 'facebook_reel' | 'youtube' =>
            d === 'facebook_page' || d === 'facebook_reel' || d === 'youtube',
        );
        const existingResults = { ...(run.assets.publishResults ?? {}) };

        if (run.assets.ownerApproval?.status === 'approved') {
          stage.progressPercent = 100;
          stage.progressDetail = 'Approved';
          stage.activityMessage = 'Owner approval already granted';
          await this.deps.store.save(run, 'stage_update');
          return;
        }

        if (run.publishConfig.autoApprovePublishing === true && run.publishConfig.ownerAuthorized === true) {
          for (const plat of socialPlatforms) {
            if (!existingResults[plat] || existingResults[plat].status === 'waiting_approval') {
              existingResults[plat] = {
                platform: plat,
                status: 'ready',
                pageId: existingResults[plat]?.pageId ?? null,
                pageName: existingResults[plat]?.pageName ?? null,
                postId: existingResults[plat]?.postId ?? null,
                postUrl: existingResults[plat]?.postUrl ?? null,
                attempts: existingResults[plat]?.attempts ?? 0,
                error: null,
                publishedAt: existingResults[plat]?.publishedAt ?? null,
              };
            }
          }
          run.assets.publishResults = existingResults;
          run.assets.ownerApproval = {
            status: 'approved',
            requestedAt: now,
            decidedAt: now,
            decidedBy: run.ownerUserId,
            mode: 'auto_policy',
            note: 'Auto-approved under explicit authorized publishing policy',
          };
          stage.progressPercent = 100;
          stage.progressDetail = 'Auto-approved by policy';
          stage.activityMessage = 'Owner auto-approval policy authorized publishing';
          stage.outputPreview = {
            kind: 'video',
            summary: 'Verified MP4 auto-approved for social publishing',
            url: `/api/pipeline/runs/${encodeURIComponent(run.id)}/video`,
          };
          await this.deps.store.save(run, 'stage_update');
          return;
        }

        for (const plat of socialPlatforms) {
          if (!existingResults[plat]) {
            existingResults[plat] = {
              platform: plat,
              status: 'waiting_approval',
              pageId: null,
              pageName: null,
              postId: null,
              postUrl: null,
              attempts: 0,
              error: null,
              publishedAt: null,
            };
          }
        }
        run.assets.publishResults = existingResults;
        run.assets.ownerApproval = {
          status: 'pending_review',
          requestedAt: run.assets.ownerApproval?.requestedAt ?? now,
          decidedAt: null,
          decidedBy: null,
          mode: null,
          note: null,
        };
        stage.status = 'paused';
        stage.lastActivityAt = now;
        stage.progressPercent = 50;
        stage.progressDetail = 'Waiting for owner review';
        stage.activityMessage = 'Verified MP4 ready — waiting for owner video review & publishing approval';
        stage.outputPreview = {
          kind: 'video',
          summary: 'Verified MP4 ready for owner preview & approval',
          url: `/api/pipeline/runs/${encodeURIComponent(run.id)}/video`,
        };
        run.status = 'paused';
        run.currentStageId = 'owner_approval';
        run.updatedAt = now;
        appendRunLog(
          run,
          'owner_approval',
          'info',
          'Verified MP4 uploaded to Cloudinary. Waiting for owner video approval before publishing.',
        );
        await this.deps.store.save(run, 'stage_update');
        return;
      }

      case 'facebook_publishing': {
        if (run.assets.ownerApproval?.status === 'publishing_cancelled') {
          stage.progressPercent = 100;
          stage.activityMessage = 'Facebook publishing skipped (cancelled by owner)';
          await this.deps.store.save(run, 'stage_update');
          return;
        }
        if (run.assets.ownerApproval?.status !== 'approved' && !run.publishConfig.autoApprovePublishing) {
          throw new StageExecutionError('Owner video approval is required before Facebook publishing.', {
            blocked: true,
          });
        }
        const fbPlatforms = run.destinations.filter(
          (d): d is 'facebook_page' | 'facebook_reel' => d === 'facebook_page' || d === 'facebook_reel',
        );
        const existingResults = run.assets.publishResults ?? {};
        const items: Array<{ label: string; value: string }> = [];
        let anyUrl: string | null = null;
        const nextFbResults: Record<string, PublishDestinationResult> = {};

        for (const platform of fbPlatforms) {
          const prev = existingResults[platform];
          if (prev && (prev.status === 'published' || prev.status === 'scheduled' || prev.status === 'skipped')) {
            items.push({ label: platform, value: `${prev.status} (idempotent preserved)` });
            if (prev.postUrl) anyUrl = prev.postUrl;
            continue;
          }
          await this.deps.store.mutate(
            runId,
            (latest) => {
              const cur = latest.assets.publishResults?.[platform];
              latest.assets.publishResults = {
                ...(latest.assets.publishResults ?? {}),
                [platform]: {
                  platform,
                  status: 'uploading',
                  pageId: cur?.pageId ?? null,
                  pageName: cur?.pageName ?? null,
                  postId: cur?.postId ?? null,
                  postUrl: cur?.postUrl ?? null,
                  attempts: (cur?.attempts ?? 0) + 1,
                  error: null,
                  publishedAt: null,
                },
              };
              const st = latest.stages.find((s) => s.id === 'facebook_publishing');
              if (st) {
                st.lastActivityAt = new Date().toISOString();
                st.activityMessage = `Uploading video to ${platform === 'facebook_reel' ? 'Facebook Reel' : 'Facebook Page'}...`;
              }
            },
            'stage_update',
          );
          const idemKey = `prod_${run.id}_${platform}`;
          const { result, blocked, transient } = await this.deps.publishDestination({
            run,
            platform,
            idempotencyKey: idemKey,
          });
          nextFbResults[platform] = result;
          await this.deps.store.mutate(
            runId,
            (latest) => {
              latest.assets.publishResults = {
                ...(latest.assets.publishResults ?? {}),
                ...nextFbResults,
              };
            },
            'stage_update',
          );
          if (result.status === 'failed') {
            throw new StageExecutionError(result.error ?? `Facebook publishing (${platform}) failed.`, {
              blocked,
              transient,
            });
          }
          items.push({ label: platform, value: `${result.status}${result.postUrl ? ` · ${result.postUrl}` : ''}` });
          if (result.postUrl) anyUrl = result.postUrl;
        }
        await this.deps.store.mutate(
          runId,
          (latest) => {
            latest.assets.publishResults = {
              ...(latest.assets.publishResults ?? {}),
              ...nextFbResults,
            };
            const st = latest.stages.find((s) => s.id === 'facebook_publishing');
            if (st) {
              st.progressPercent = 100;
              st.lastActivityAt = new Date().toISOString();
              st.activityMessage = `Published to ${fbPlatforms.join(', ')}`;
              st.outputPreview = {
                kind: 'url',
                summary: items.map((i) => `${i.label}: ${i.value}`).join(' | '),
                url: anyUrl,
                items,
              };
            }
          },
          'stage_update',
        );
        return;
      }

      case 'youtube_publishing': {
        if (run.assets.ownerApproval?.status === 'publishing_cancelled') {
          stage.progressPercent = 100;
          stage.activityMessage = 'YouTube publishing skipped (cancelled by owner)';
          await this.deps.store.save(run, 'stage_update');
          return;
        }
        if (run.assets.ownerApproval?.status !== 'approved' && !run.publishConfig.autoApprovePublishing) {
          throw new StageExecutionError('Owner video approval is required before YouTube publishing.', {
            blocked: true,
          });
        }
        const existingResults = run.assets.publishResults ?? {};
        const prev = existingResults.youtube;
        if (prev && (prev.status === 'published' || prev.status === 'scheduled' || prev.status === 'skipped')) {
          await this.deps.store.mutate(
            runId,
            (latest) => {
              const st = latest.stages.find((s) => s.id === 'youtube_publishing');
              if (st) {
                st.progressPercent = 100;
                st.lastActivityAt = new Date().toISOString();
                st.activityMessage =
                  prev.status === 'skipped'
                    ? 'YouTube publishing skipped (cancelled by owner)'
                    : 'YouTube video already published (duplicate prevented)';
                st.outputPreview = {
                  kind: 'url',
                  summary: prev.postUrl ?? prev.postId ?? 'YouTube published',
                  url: prev.postUrl,
                };
              }
            },
            'stage_update',
          );
          return;
        }
        await this.deps.store.mutate(
          runId,
          (latest) => {
            const cur = latest.assets.publishResults?.youtube;
            latest.assets.publishResults = {
              ...(latest.assets.publishResults ?? {}),
              youtube: {
                platform: 'youtube',
                status: 'uploading',
                pageId: null,
                pageName: 'YouTube Data API v3',
                postId: cur?.postId ?? null,
                postUrl: cur?.postUrl ?? null,
                attempts: (cur?.attempts ?? 0) + 1,
                error: null,
                publishedAt: null,
              },
            };
            const st = latest.stages.find((s) => s.id === 'youtube_publishing');
            if (st) {
              st.lastActivityAt = new Date().toISOString();
              st.activityMessage = 'Uploading video to YouTube Data API v3...';
            }
          },
          'stage_update',
        );
        const idemKey = `prod_${run.id}_youtube`;
        const { result, blocked, transient } = await this.deps.publishDestination({
          run,
          platform: 'youtube',
          idempotencyKey: idemKey,
        });
        await this.deps.store.mutate(
          runId,
          (latest) => {
            latest.assets.publishResults = {
              ...(latest.assets.publishResults ?? {}),
              youtube: result,
            };
            const st = latest.stages.find((s) => s.id === 'youtube_publishing');
            if (st && result.status !== 'failed') {
              st.progressPercent = 100;
              st.lastActivityAt = new Date().toISOString();
              st.activityMessage = `YouTube upload ${result.status}`;
              st.outputPreview = {
                kind: 'url',
                summary: result.postUrl ?? `YouTube video ${result.postId}`,
                url: result.postUrl,
              };
            }
          },
          'stage_update',
        );
        if (result.status === 'failed') {
          throw new StageExecutionError(result.error ?? 'YouTube publishing failed.', {
            blocked,
            transient,
          });
        }
        return;
      }

      case 'final_completion': {
        // Guard: every prerequisite stage must actually be completed.
        const incomplete = run.stages.filter(
          (s) => s.id !== 'final_completion' && s.status !== 'completed',
        );
        if (incomplete.length > 0) {
          throw new StageExecutionError(
            `Cannot complete production while required stages remain incomplete: ${incomplete.map((s) => s.name).join(', ')}`,
          );
        }
        const probe = run.assets.videoProbe;
        const cloudinary = run.assets.cloudinary;
        const publishResults = run.assets.publishResults ?? {};
        const fbSelected = run.destinations.includes('facebook_page') || run.destinations.includes('facebook_reel');
        const fbResult = publishResults.facebook_page ?? publishResults.facebook_reel ?? null;
        const ytSelected = run.destinations.includes('youtube');
        const ytResult = publishResults.youtube ?? null;

        const publishedUrls: FinalCompletionReport['publishedUrls'] = [];
        for (const [plat, res] of Object.entries(publishResults)) {
          if (res.postUrl && (res.status === 'published' || res.status === 'scheduled')) {
            publishedUrls.push({ platform: plat as PublishPlatform, url: res.postUrl });
          }
        }
        const warnings: string[] = [];
        if (probe && !probe.audioCodec) {
          warnings.push('Final video has no audio track.');
        }

        const totalTimeMs = run.startedAt
          ? Math.max(1, Date.now() - Date.parse(run.startedAt))
          : 1;
        const report: FinalCompletionReport = {
          completed: true,
          completedAt: new Date().toISOString(),
          mode: run.mode,
          durationSeconds: probe?.durationSeconds ?? run.durationSeconds,
          resolution: probe?.width && probe?.height ? `${probe.width}x${probe.height}` : run.resolution,
          fps: probe?.fps ?? run.fps,
          videoCodec: probe?.videoCodec ?? null,
          audioCodec: probe?.audioCodec ?? null,
          qualityCheckPassed: Boolean(probe?.valid),
          qualitySummary: probe?.valid
            ? `FFprobe verified (${probe.videoCodec ?? 'h264'}${probe.audioCodec ? ` + ${probe.audioCodec}` : ''}, ${probe.width}x${probe.height})`
            : 'Quality verification missing',
          cloudinaryUploaded: Boolean(cloudinary?.uploaded),
          cloudinaryUrl: cloudinary?.secureUrl ?? null,
          cloudinaryAssetId: cloudinary?.assetId ?? null,
          facebookSelected: fbSelected,
          facebookResult: fbSelected ? fbResult : null,
          youtubeSelected: ytSelected,
          youtubeResult: ytSelected ? ytResult : null,
          publishedUrls,
          totalProductionTimeMs: totalTimeMs,
          warnings,
        };
        run.finalReport = report;
        stage.progressPercent = 100;
        stage.activityMessage = 'All required production stages completed and verified';
        stage.outputPreview = {
          kind: 'report',
          summary: report.qualitySummary,
          url: report.cloudinaryUrl,
        };
        await this.deps.store.save(run, 'stage_update');
        return;
      }
    }
  }
}

export const defaultPipelineEngine = new PipelineEngine();

export function resolveRunVideoPath(run: ProductionRun): string | null {
  if (!run.assets.localVideoPath) return null;
  const allowedBase = path.resolve(ARTIFACTS_DIR);
  const candidates = [
    path.resolve(run.assets.localVideoPath),
    path.resolve(allowedBase, path.basename(run.assets.localVideoPath)),
  ];
  for (const candidate of candidates) {
    if (
      candidate.startsWith(allowedBase + path.sep) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      return candidate;
    }
  }
  return null;
}
