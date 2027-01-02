import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  applyVoiceProsodyConditioning,
  concatenateWavSegments,
  inspectWavBuffer,
  isTtsConfigured,
  type synthesizeDialogueLine,
} from '../cartoon2d/audioEngine.ts';
import type { CharacterDesign } from '../cartoon2d/types.ts';
import type { ProductionMode } from '../../types.ts';
import {
  buildVoiceDirectionForLanguage,
  detectExtendedVoiceEmotion,
  detectVoiceDeliveryEmotion,
  getEmotionAcousticPreset,
  normalizeGeminiVoice,
  normalizeTextForSpeech,
  segmentDialogueText,
  type SupportedVoiceLanguage,
} from '../voiceLanguage.ts';
import {
  defaultCharacterStore,
  type CharacterReferenceStore,
} from '../cinematic/characterStore.ts';
import { SmartCpuGpuManager, type probeLocalMithiCpuEnvironment } from './gpuManager.ts';
import {
  MithiTinyProvider,
  MithiV2FlashProvider,
  VoiceProviderRegistry,
} from './providers.ts';
import {
  buildSeededFallbackVoices,
  checkSpeechifyHealth,
  clampSpeechifySpeed,
  convertMp3BufferToWav,
  fetchAllSpeechifyVoices,
  inferCharacterGender,
  isSpeechifyConfigured,
  normalizeBangladeshiBangla,
  resolveSpeechifyVoiceForCharacter,
  synthesizeWithSpeechify,
  type SpeechifyBanglaVoice,
  type SpeechifyServiceOptions,
} from './speechifyTts.ts';
import { listPronunciationEntries } from './pronunciationStore.ts';
import {
  MITHI_HEALTH_CHECK_TIMEOUT_MS,
  USER_SAFE_VOICE_ERROR,
  recordVoiceFallbackDiagnostic,
} from './voiceFallbackDiagnostics.ts';
import {
  VoiceProviderError,
  type VoiceAutomationSettings,
  type VoiceEvaluationStatus,
  type VoiceFailureDiagnostic,
  type VoiceJobRecord,
  type VoiceProviderCapability,
  type VoiceProviderId,
  type VoiceSegmentCheckpoint,
  type VoiceSegmentInput,
  type VoiceSynthesisProvider,
  type VoiceSynthesizeSegmentRequest,
  type VoiceSynthesizeSegmentResult,
  type VoiceSystemStatusSnapshot,
  type VoiceWorkerHealth,
} from './types.ts';
import {
  defaultCharacterVoiceProfileStore,
  type CharacterVoiceProfileStore,
} from './voiceProfileStore.ts';
import { defaultVoiceStore, type VoiceAutomationStore } from './voiceStore.ts';

const execFileAsync = promisify(execFile);

const LEGACY_GEMINI_OR_MITHI_VOICE_IDS = new Set<string>([
  'kore',
  'puck',
  'charon',
  'fenrir',
  'zephyr',
  'charvi',
  'satvik',
  'ahana',
  'anirban',
  'vaidehi',
  'nakul',
  'malini',
  'vasant',
  'jahnavi',
  'siddhant',
]);

function isLegacyGeminiOrMithiVoiceId(voiceId: string | null | undefined): boolean {
  const clean = (voiceId ?? '').trim().toLowerCase();
  if (!clean) return true;
  if (LEGACY_GEMINI_OR_MITHI_VOICE_IDS.has(clean)) return true;
  return clean.endsWith('-en') && LEGACY_GEMINI_OR_MITHI_VOICE_IDS.has(clean.slice(0, -3));
}

export interface VoiceDialogueLineRequest {
  lineId: string;
  sceneId: string;
  speakerId: string;
  characterName: string;
  characterProfileId?: string | null;
  requestedVoiceId?: string | null;
  characterVoiceStyle?: string | null;
  isNarrator?: boolean;
  emotionHint?: string | null;
  text: string;
  startOffsetSeconds?: number;
  expectedDurationSeconds?: number;
  pitchSemitones?: number;
  speakingSpeed?: number;
  pronunciationMap?: Record<string, string>;
}

export function computeVoiceSegmentCacheKey(input: {
  providerId: VoiceProviderId;
  voiceId: string;
  language: SupportedVoiceLanguage;
  emotion: string;
  text: string;
  style?: string | null;
  pitchSemitones?: number;
  speakingSpeed?: number;
}): string {
  const pitch = Number((input.pitchSemitones ?? 0).toFixed(2));
  const speed = Number((input.speakingSpeed ?? 1.0).toFixed(3));
  const payloadObj: Record<string, unknown> = {
    v: 1,
    providerId: input.providerId,
    voiceId: input.voiceId,
    language: input.language,
    emotion: input.emotion,
    style: (input.style ?? '').trim(),
    text: input.text.trim(),
  };
  if (Math.abs(pitch) >= 0.05 || Math.abs(speed - 1.0) >= 0.015) {
    payloadObj.pitchSemitones = pitch;
    payloadObj.speakingSpeed = speed;
  }
  const payload = JSON.stringify(payloadObj);
  return crypto.createHash('sha256').update(payload, 'utf-8').digest('hex').slice(0, 32);
}

function writeAtomic(filePath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, filePath);
  } finally {
    if (fs.existsSync(tmp)) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

export function cleanupOrphanedVoiceTempFiles(cacheDir: string): number {
  let removed = 0;
  const subdirs = ['voice-segments', 'voice-lines', 'voice-episodes', 'sfx'];
  for (const sub of subdirs) {
    const dir = path.join(cacheDir, sub);
    if (!fs.existsSync(dir)) continue;
    try {
      for (const name of fs.readdirSync(dir)) {
        if (/\.tmp(?:\.wav)?$/i.test(name)) {
          try {
            fs.unlinkSync(path.join(dir, name));
            removed += 1;
          } catch {
            // Ignore locked temp file
          }
        }
      }
    } catch {
      // Ignore unreadable directory
    }
  }
  return removed;
}

/**
 * Wraps an injected test synthesis stub as a language-matched Mithi mock provider
 * so pipeline tests work cleanly without ever registering or calling Gemini TTS.
 */
function createInjectedMithiTestProvider(
  baseProvider: VoiceSynthesisProvider,
  synthFn: typeof synthesizeDialogueLine,
): VoiceSynthesisProvider {
  return {
    id: baseProvider.id,
    displayName: `${baseProvider.displayName} (Test Stub)`,
    modelName: baseProvider.modelName,
    license: baseProvider.license,
    requiresPaidCredits: false,
    freeTierOnly: true,
    supportedLanguages: baseProvider.supportedLanguages,
    executionModes: ['cpu'],
    voices: baseProvider.voices,
    mapVoiceId: (requested, isNarrator, language) =>
      baseProvider.mapVoiceId(requested, isNarrator, language),
    getCapability: async (ctx) => {
      const cap = await baseProvider.getCapability(ctx);
      return { ...cap, configured: true, available: true };
    },
    synthesizeSegment: async (req: VoiceSynthesizeSegmentRequest): Promise<VoiceSynthesizeSegmentResult> => {
      const { segment } = req;
      const mappedVoice = baseProvider.mapVoiceId(
        segment.requestedVoiceId,
        segment.isNarrator,
        segment.language,
      );
      const direction = buildVoiceDirectionForLanguage({
        text: segment.text,
        language: segment.language,
        speakerId: segment.speakerId,
        speakerVoiceId: normalizeGeminiVoice(
          segment.requestedVoiceId,
          segment.isNarrator ? 'Charon' : 'Kore',
        ),
        characterVoiceStyle: segment.characterVoiceStyle ?? null,
        emotionHint: segment.emotion,
        isNarrator: segment.isNarrator,
        expressiveModel: Boolean(req.expressive),
        enableVocalBursts: Boolean(req.expressive),
      });
      const synthChar: CharacterDesign = {
        id: segment.speakerId,
        name: segment.characterName || segment.speakerId,
        role: segment.isNarrator ? 'narrator' : 'lead',
        description: 'FrameForge test character',
        personality: direction.emotion,
        voiceId: direction.voiceId,
        voiceStyle: direction.style,
        heightScale: 1,
        buildScale: 1,
        palette: {
          skinHex: '#F1C7A3',
          hairHex: '#1F2937',
          shirtHex: '#3B82F6',
          pantsHex: '#1E293B',
          accentHex: '#F59E0B',
        },
        rigVersion: 'voice-test-stub',
      };
      const started = Date.now();
      const res = await synthFn(
        {
          id: segment.segmentId,
          speakerId: segment.speakerId,
          text: direction.directedText,
          startOffsetSeconds: segment.startOffsetSeconds ?? 0,
          estimatedDurationSeconds: segment.expectedDurationSeconds ?? 3,
          emotion: 'neutral',
        },
        synthChar,
        {
          expressive: Boolean(req.expressive),
          language: segment.language,
          deliveryStyle: direction.style,
        },
      );
      const metrics = inspectWavBuffer(res.wavBuffer);
      return {
        wavBuffer: res.wavBuffer,
        sampleRate: metrics.sampleRate > 0 ? metrics.sampleRate : 24000,
        channels: metrics.channels > 0 ? metrics.channels : 1,
        durationSeconds: metrics.durationSeconds > 0 ? metrics.durationSeconds : res.durationSeconds,
        elapsedMs: Math.max(1, Date.now() - started),
        providerId: baseProvider.id,
        modelUsed: baseProvider.modelName,
        voiceUsed: mappedVoice,
        executionDevice: 'cpu',
        workerId: 'injected-test-stub',
      };
    },
  };
}

/**
 * Mixes completed segment WAV files at their timeline timestamps (or sequentially with
 * natural breathing pauses when timestamps overlap or aren't explicitly spread) into a
 * single normalized stereo 48 kHz WAV for FFmpeg video assembly.
 */
export async function buildTimedEpisodeVoiceWav(input: {
  segments: VoiceSegmentCheckpoint[];
  outputWavPath: string;
  totalDurationSeconds?: number;
}): Promise<{ ok: boolean; outputWavPath: string; durationSeconds: number; error: string | null }> {
  const ready = input.segments.filter((s) => {
    if (s.status !== 'completed' || !s.wavPath || !fs.existsSync(s.wavPath)) return false;
    try {
      const m = inspectWavBuffer(fs.readFileSync(s.wavPath));
      return m.durationSeconds > 0.02 && m.sampleRate > 0;
    } catch {
      return false;
    }
  });
  if (ready.length === 0) {
    return {
      ok: false,
      outputWavPath: input.outputWavPath,
      durationSeconds: 0,
      error: 'No valid completed voice segment WAV files available to assemble.',
    };
  }

  fs.mkdirSync(path.dirname(input.outputWavPath), { recursive: true });

  const inputs: string[] = [];
  const filters: string[] = [];
  const mixLabels: string[] = [];

  let cursorSeconds = 0;
  let maxEndSeconds = 0;
  ready.forEach((seg, idx) => {
    const startSec = Math.max(cursorSeconds, seg.startOffsetSeconds || 0);
    const delayMs = Math.round(startSec * 1000);
    const dur = seg.durationSeconds ?? 1.5;
    cursorSeconds = startSec + dur + Math.max(0.18, seg.pauseAfterMs / 1000);
    if (cursorSeconds > maxEndSeconds) maxEndSeconds = cursorSeconds;

    inputs.push('-i', path.resolve(seg.wavPath!));
    const lbl = `[v${idx}]`;
    filters.push(
      `[${idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${delayMs}|${delayMs}${lbl}`,
    );
    mixLabels.push(lbl);
  });

  const targetDur = Math.max(maxEndSeconds, input.totalDurationSeconds ?? 0);
  const durStr = targetDur.toFixed(3);
  filters.push(
    `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.89:attack=2:release=50:level=disabled,atrim=0:${durStr},apad=whole_dur=${durStr}[outa]`,
  );

  const tmpOut = `${input.outputWavPath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp.wav`;
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        ...inputs,
        '-filter_complex',
        filters.join(';'),
        '-map',
        '[outa]',
        '-c:a',
        'pcm_s16le',
        '-ar',
        '48000',
        '-ac',
        '2',
        tmpOut,
      ],
      { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const metrics = inspectWavBuffer(fs.readFileSync(tmpOut));
    if (metrics.durationSeconds <= 0) {
      return {
        ok: false,
        outputWavPath: input.outputWavPath,
        durationSeconds: 0,
        error: 'Assembled episode WAV has zero duration.',
      };
    }
    fs.renameSync(tmpOut, input.outputWavPath);
    return {
      ok: true,
      outputWavPath: input.outputWavPath,
      durationSeconds: metrics.durationSeconds,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      outputWavPath: input.outputWavPath,
      durationSeconds: 0,
      error: err instanceof Error ? err.message : 'FFmpeg episode voice mix failed.',
    };
  } finally {
    if (fs.existsSync(tmpOut)) {
      try {
        fs.unlinkSync(tmpOut);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

export class VoiceAutomationManager {
  public readonly store: VoiceAutomationStore;
  public readonly profileStore: CharacterVoiceProfileStore;
  public readonly characterStore: CharacterReferenceStore;
  public readonly gpuManager: SmartCpuGpuManager;
  public readonly registry: VoiceProviderRegistry;
  private readonly retryBaseMs: number;
  private readonly mithiHealthTimeoutMs: number;
  private readonly speechifyOptions: SpeechifyServiceOptions;
  private readonly customTestSynth?: typeof synthesizeDialogueLine;
  private readonly inFlightByKey = new Map<string, Promise<VoiceJobRecord>>();

  constructor(options: {
    store?: VoiceAutomationStore;
    profileStore?: CharacterVoiceProfileStore;
    characterStore?: CharacterReferenceStore;
    gpuManager?: SmartCpuGpuManager;
    registry?: VoiceProviderRegistry;
    fetchImpl?: typeof fetch;
    localProbe?: typeof probeLocalMithiCpuEnvironment;
    testSynthesizer?: typeof synthesizeDialogueLine;
    retryBaseMs?: number;
    mithiHealthTimeoutMs?: number;
    speechifyOptions?: SpeechifyServiceOptions;
  } = {}) {
    this.store = options.store ?? defaultVoiceStore;
    this.profileStore = options.profileStore ?? defaultCharacterVoiceProfileStore;
    this.characterStore = options.characterStore ?? defaultCharacterStore;
    this.mithiHealthTimeoutMs = Math.max(200, options.mithiHealthTimeoutMs ?? MITHI_HEALTH_CHECK_TIMEOUT_MS);
    this.speechifyOptions = options.speechifyOptions ?? {};
    this.gpuManager =
      options.gpuManager ??
      new SmartCpuGpuManager({
        fetchImpl: options.fetchImpl,
        localProbe: options.localProbe,
        healthTimeoutMs: this.mithiHealthTimeoutMs,
      });
    this.retryBaseMs = options.retryBaseMs ?? 300;
    this.customTestSynth = options.testSynthesizer;

    if (options.registry) {
      this.registry = options.registry;
    } else {
      this.registry = new VoiceProviderRegistry();
      this.registry.register(
        new MithiV2FlashProvider({ gpuManager: this.gpuManager, fetchImpl: options.fetchImpl }),
      );
      this.registry.register(
        new MithiTinyProvider({ gpuManager: this.gpuManager, fetchImpl: options.fetchImpl }),
      );
    }
  }

  public registerProvider(provider: VoiceSynthesisProvider): void {
    this.registry.register(provider);
  }

  public async probeWorkers(): Promise<VoiceWorkerHealth[]> {
    return this.gpuManager.probeAllWorkers();
  }

  public async probeMithiWithinTimeout(): Promise<{
    workers: VoiceWorkerHealth[];
    timedOut: boolean;
    elapsedMs: number;
    bnHealthy: boolean;
    reason: string | null;
  }> {
    const started = Date.now();
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const workers = await Promise.race([
        this.gpuManager.probeAllWorkers(),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(
            () => reject(new Error(`Mithi health check timed out after ${this.mithiHealthTimeoutMs}ms`)),
            this.mithiHealthTimeoutMs,
          );
        }),
      ]);
      const elapsedMs = Date.now() - started;
      const bnHealthy = workers.some(
        (w) =>
          w.healthy &&
          w.available &&
          !this.gpuManager.getWorkerCooldown(w.workerId) &&
          (w.supportedProviders.includes('mithi-v2-flash') || w.supportedProviders.includes('mithi-tiny')) &&
          (!w.supportedLanguagesByProvider ||
            Object.values(w.supportedLanguagesByProvider).some((langs) => langs.includes('bn-BD'))),
      );
      const reason = bnHealthy
        ? null
        : workers
            .map((w) => `${w.workerId}: ${w.error ?? 'unhealthy'}`)
            .join('; ') || 'No healthy Mithi worker available for bn-BD.';
      return { workers, timedOut: false, elapsedMs, bnHealthy, reason };
    } catch (err) {
      const elapsedMs = Date.now() - started;
      return {
        workers: [],
        timedOut: true,
        elapsedMs,
        bnHealthy: false,
        reason: err instanceof Error ? err.message : 'Mithi health check failed.',
      };
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  public async checkReadiness(speechifyOverride?: SpeechifyServiceOptions): Promise<{
    ready: boolean;
    mithiHealthy: boolean;
    speechifyHealthy: boolean;
    mithiReason: string | null;
    speechifyReason: string | null;
    workers: VoiceWorkerHealth[];
  }> {
    const [mithiProbe, speechifyHealth] = await Promise.all([
      this.probeMithiWithinTimeout(),
      checkSpeechifyHealth(speechifyOverride ?? this.speechifyOptions),
    ]);
    return {
      ready: mithiProbe.bnHealthy || speechifyHealth.healthy,
      mithiHealthy: mithiProbe.bnHealthy,
      speechifyHealthy: speechifyHealth.healthy,
      mithiReason: mithiProbe.reason,
      speechifyReason: speechifyHealth.reason,
      workers: mithiProbe.workers,
    };
  }

  public async getCapabilities(workers?: VoiceWorkerHealth[]): Promise<VoiceProviderCapability[]> {
    const activeWorkers = workers ?? (await this.gpuManager.probeAllWorkers());
    const settings = await this.store.getSettings();
    const caps: VoiceProviderCapability[] = [];

    for (const provider of this.registry.list()) {
      const usage = await this.store.getUsageSummary(provider.id);
      const evalStatus = await this.store.getEvaluationStatus(provider.id);
      const benchmark = await this.store.getQualityBenchmarkSummary(provider.id);
      caps.push(
        await provider.getCapability({
          dailyMinutesUsed: usage.dailyMinutesUsed,
          monthlyMinutesUsed: usage.monthlyMinutesUsed,
          dailyRequestsUsed: usage.dailyRequestsUsed,
          monthlyRequestsUsed: usage.monthlyRequestsUsed,
          dailyMinuteLimit: settings.dailyFreeMinuteCap,
          monthlyMinuteLimit: settings.monthlyFreeMinuteCap,
          evaluationStatus: evalStatus,
          qualityBenchmark: benchmark,
          workers: activeWorkers,
        }),
      );
    }
    return caps;
  }

  public async getSettings() {
    return this.store.getSettings();
  }

  public async testMithiSynthesis(input: {
    text: string;
    language: string;
    voiceId?: string;
  }): Promise<
    | {
        ok: true;
        providerUsed: string;
        model: string;
        voiceId: string;
        language: string;
        statusCode: number;
        responseTimeMs: number;
        contentType: 'audio/wav';
        audioBuffer: Buffer;
      }
    | {
        ok: false;
        providerUsed: string;
        model: string;
        voiceId: string;
        language: string;
        statusCode: number;
        responseTimeMs: number;
        error: string;
      }
  > {
    const startedAt = Date.now();
    const providerId = 'mithi-v2-flash';
    const modelName = 'Oomni/mithi-v2-flash';
    const langNormalized = input.language === 'en-US' ? 'en-US' : 'bn-BD';
    const provider = this.registry.get(providerId);
    const voiceId = (input.voiceId ?? '').trim() || 'charvi';

    if (!provider) {
      return {
        ok: false,
        providerUsed: providerId,
        model: modelName,
        voiceId,
        language: input.language,
        statusCode: 503,
        responseTimeMs: Math.max(1, Date.now() - startedAt),
        error: 'Mithi provider is not registered.',
      };
    }

    const probe = await this.probeMithiWithinTimeout();
    const healthyWorker = probe.workers.find(
      (w) =>
        w.configured &&
        w.healthy &&
        w.supportedProviders.includes(providerId) &&
        ((w.supportedLanguagesByProvider?.[providerId] ?? []).includes(langNormalized) ||
          (w.supportedLanguagesByProvider?.[providerId] ?? []).length === 0),
    );

    if (!probe.bnHealthy || !healthyWorker) {
      const responseTimeMs = Math.max(1, Date.now() - startedAt);
      const errMsg = probe.reason ?? 'Mithi worker is unhealthy or timed out within 5s.';
      console.error('[mithi-test]', {
        provider: providerId,
        model: modelName,
        voice_id: voiceId,
        language: input.language,
        statusCode: 503,
        responseTimeMs,
        error: errMsg,
      });
      return {
        ok: false,
        providerUsed: providerId,
        model: modelName,
        voiceId,
        language: input.language,
        statusCode: 503,
        responseTimeMs,
        error: errMsg,
      };
    }

    const mappedVoice = provider.mapVoiceId(voiceId, false, langNormalized);
    try {
      const synth = await provider.synthesizeSegment({
        segment: {
          segmentId: 'tts_test_seg_1',
          lineId: 'tts_test_line_1',
          sceneId: 'tts_test_scene_1',
          segmentIndex: 0,
          totalSegmentsForLine: 1,
          speakerId: 'tts_test',
          characterName: 'Test Speaker',
          requestedVoiceId: mappedVoice,
          isNarrator: false,
          language: langNormalized,
          emotion: 'normal',
          text: input.text,
          pauseAfterMs: 0,
        },
        worker: healthyWorker,
        preferredDevice: healthyWorker.device,
      });
      const responseTimeMs = Math.max(1, Date.now() - startedAt);
      console.info('[mithi-test]', {
        provider: synth.providerId,
        model: synth.modelUsed,
        voice_id: synth.voiceUsed,
        language: input.language,
        statusCode: 200,
        responseTimeMs,
        audioBytes: synth.wavBuffer.length,
      });
      return {
        ok: true,
        providerUsed: synth.providerId,
        model: synth.modelUsed,
        voiceId: synth.voiceUsed,
        language: input.language,
        statusCode: 200,
        responseTimeMs,
        contentType: 'audio/wav',
        audioBuffer: synth.wavBuffer,
      };
    } catch (err) {
      const responseTimeMs = Math.max(1, Date.now() - startedAt);
      const errMsg = err instanceof Error ? err.message : String(err);
      const statusCode =
        err instanceof VoiceProviderError && err.httpStatus ? err.httpStatus : 502;
      console.error('[mithi-test]', {
        provider: providerId,
        model: modelName,
        voice_id: mappedVoice,
        language: input.language,
        statusCode,
        responseTimeMs,
        error: errMsg,
      });
      return {
        ok: false,
        providerUsed: providerId,
        model: modelName,
        voiceId: mappedVoice,
        language: input.language,
        statusCode,
        responseTimeMs,
        error: errMsg,
      };
    }
  }

  public async getStatus(speechifyOverride?: SpeechifyServiceOptions): Promise<VoiceSystemStatusSnapshot> {
    const settings = await this.store.getSettings();
    const readiness = await this.checkReadiness(speechifyOverride);
    const workers = readiness.workers;
    const providers = await this.getCapabilities(workers);
    const totalUsage = await this.store.getUsageSummary();
    const recentJobs = await this.store.listJobs(20);

    return {
      settings,
      providers,
      workers,
      bnReady: readiness.ready,
      readiness: {
        ready: readiness.ready,
        mithiHealthy: readiness.mithiHealthy,
        speechifyHealthy: readiness.speechifyHealthy,
      },
      quota: {
        dayUtc: totalUsage.dayUtc,
        monthUtc: totalUsage.monthUtc,
        dailyMinutesUsed: totalUsage.dailyMinutesUsed,
        monthlyMinutesUsed: totalUsage.monthlyMinutesUsed,
        dailyFreeMinuteCap: settings.dailyFreeMinuteCap,
        monthlyFreeMinuteCap: settings.monthlyFreeMinuteCap,
        dailyRequestsUsed: totalUsage.dailyRequestsUsed,
        monthlyRequestsUsed: totalUsage.monthlyRequestsUsed,
        paidFallbackEnabled: false,
      },
      telemetry: {
        totalCompletedJobs: recentJobs.filter((j) => j.status === 'completed').length,
        totalPausedJobs: recentJobs.filter((j) => j.status === 'paused').length,
        avgGenerationMsPerSegment: totalUsage.avgGenerationMsPerSegment,
        avgAudioDurationSecondsPerSegment: totalUsage.avgAudioDurationSecondsPerSegment,
        avgRealtimeFactor: totalUsage.avgRealtimeFactor,
      },
      externalCapabilities: {
        geminiTts: {
          configured: isTtsConfigured(),
          enabled: false,
          supportsSpeechGeneration: true,
          supportsNativeEmotionControl: true,
          statusReason: 'Permanently disabled by FrameForge voice policy (dailyLimit=0, monthlyLimit=0).',
        },
        openRouterTts: {
          configured: Boolean((process.env.OPENROUTER_API_KEY ?? '').trim()),
          enabled: false,
          supportsSpeechGeneration: false,
          capability: 'text_chat_completions_only',
          note: 'OpenRouter integration supports text/JSON chat completions only; it has no TTS/audio generation endpoint.',
        },
      },
      recentJobs,
    };
  }

  public async updateSettings(
    patch: Partial<Omit<VoiceAutomationSettings, 'updatedAt' | 'updatedBy'>>,
    actorUserId: string,
  ): Promise<VoiceAutomationSettings> {
    return this.store.updateSettings(patch, actorUserId);
  }

  public async setProviderEvaluationStatus(
    providerId: VoiceProviderId,
    status: VoiceEvaluationStatus,
  ): Promise<void> {
    await this.store.setEvaluationStatus(providerId, status);
  }

  private async resolveLinesWithProfiles(
    lines: VoiceDialogueLineRequest[],
    mode: ProductionMode,
  ): Promise<VoiceDialogueLineRequest[]> {
    if (mode !== '2d_cartoon') return lines;
    const out: VoiceDialogueLineRequest[] = [];
    for (const line of lines) {
      const resolved = await this.profileStore.resolveForSpeaker({
        characterProfileId: line.characterProfileId,
        characterId: line.speakerId,
        characterName: line.characterName,
        requestedVoiceId: line.requestedVoiceId,
        isNarrator: Boolean(line.isNarrator || line.speakerId === 'narrator'),
        defaultPitchSemitones: line.pitchSemitones,
        defaultSpeakingSpeed: line.speakingSpeed,
        defaultPronunciationMap: line.pronunciationMap,
      });
      const hasExplicitNonLegacyVoice =
        Boolean(line.requestedVoiceId) && !isLegacyGeminiOrMithiVoiceId(line.requestedVoiceId);
      out.push({
        ...line,
        requestedVoiceId: hasExplicitNonLegacyVoice
          ? line.requestedVoiceId!.trim()
          : resolved.profile
            ? resolved.voiceId
            : (line.requestedVoiceId?.trim() || resolved.voiceId),
        pitchSemitones: line.pitchSemitones ?? resolved.pitchSemitones,
        speakingSpeed: line.speakingSpeed ?? resolved.speakingSpeed,
        pronunciationMap: {
          ...resolved.pronunciationMap,
          ...(line.pronunciationMap ?? {}),
        },
        emotionHint: line.emotionHint ?? resolved.profile?.baselineEmotion ?? null,
      });
    }
    return out;
  }

  private buildSegmentsFromLines(input: {
    lines: VoiceDialogueLineRequest[];
    language: SupportedVoiceLanguage;
    settings: VoiceAutomationSettings;
    maxSegmentChars?: number;
  }): VoiceSegmentInput[] {
    const segments: VoiceSegmentInput[] = [];
    const maxChars = input.maxSegmentChars ?? 220;

    for (const line of input.lines) {
      const normalized = normalizeTextForSpeech(line.text, input.language, line.pronunciationMap);
      if (!normalized) continue;
      const chunks = segmentDialogueText(normalized, input.language, maxChars);
      const isNarrator = Boolean(line.isNarrator || line.speakerId === 'narrator');
      const emotion = detectVoiceDeliveryEmotion(normalized, line.emotionHint ?? null, isNarrator);
      const extEmotion = detectExtendedVoiceEmotion(normalized, line.emotionHint ?? null, isNarrator);
      const preset = getEmotionAcousticPreset(extEmotion);
      const requestedVoice =
        line.requestedVoiceId?.trim() ||
        (isNarrator ? input.settings.defaultVoices.narrator : input.settings.defaultVoices.female);

      let chunkOffset = line.startOffsetSeconds ?? 0;
      const totalDuration = line.expectedDurationSeconds ?? Math.max(1.5, chunks.length * 2.2);
      const perChunkEst = totalDuration / Math.max(1, chunks.length);

      chunks.forEach((chunkText, idx) => {
        const segmentId = `${line.lineId}__seg${idx + 1}`;
        segments.push({
          segmentId,
          lineId: line.lineId,
          sceneId: line.sceneId,
          segmentIndex: idx,
          totalSegmentsForLine: chunks.length,
          speakerId: line.speakerId,
          characterName: line.characterName || line.speakerId,
          characterProfileId: line.characterProfileId ?? null,
          requestedVoiceId: requestedVoice,
          characterVoiceStyle: line.characterVoiceStyle ?? null,
          isNarrator,
          language: input.language,
          emotion,
          text: chunkText,
          pauseAfterMs: idx === chunks.length - 1 ? Math.max(360, preset.pauseAfterMs) : 200,
          startOffsetSeconds: Number(chunkOffset.toFixed(3)),
          expectedDurationSeconds: Number(perChunkEst.toFixed(3)),
          pitchSemitones: line.pitchSemitones ?? 0,
          speakingSpeed: line.speakingSpeed ?? 1.0,
          pronunciationMap: line.pronunciationMap,
        });
        chunkOffset += perChunkEst + 0.2;
      });
    }
    return segments;
  }

  public async synthesizeEpisodeScript(input: {
    episodeId: string;
    mode: ProductionMode;
    language: SupportedVoiceLanguage;
    lines: VoiceDialogueLineRequest[];
    cacheDir: string;
    idempotencyKey?: string;
    preferredProvider?: 'auto' | VoiceProviderId;
    expressive?: boolean;
    assembleEpisodeAudio?: boolean;
    maxSegmentAttempts?: number;
    onSegmentComplete?: (job: VoiceJobRecord) => Promise<void> | void;
    synthesizerOverride?: typeof synthesizeDialogueLine;
    speechifyOptionsOverride?: SpeechifyServiceOptions;
    ownerUserId?: string;
  }): Promise<VoiceJobRecord> {
    const idempotencyKey =
      input.idempotencyKey?.trim() || `voice:${input.episodeId}:${input.language}:v1`;

    // Prevent concurrent duplicate synthesis jobs for the same idempotencyKey.
    const existingInFlight = this.inFlightByKey.get(idempotencyKey);
    if (existingInFlight) {
      return existingInFlight;
    }

    const runPromise = this.executeSynthesizeEpisodeScript(input, idempotencyKey).finally(() => {
      this.inFlightByKey.delete(idempotencyKey);
    });
    this.inFlightByKey.set(idempotencyKey, runPromise);
    return runPromise;
  }

  private async executeSynthesizeEpisodeScript(
    input: {
      episodeId: string;
      mode: ProductionMode;
      language: SupportedVoiceLanguage;
      lines: VoiceDialogueLineRequest[];
      cacheDir: string;
      idempotencyKey?: string;
      preferredProvider?: 'auto' | VoiceProviderId;
      expressive?: boolean;
      assembleEpisodeAudio?: boolean;
      maxSegmentAttempts?: number;
      onSegmentComplete?: (job: VoiceJobRecord) => Promise<void> | void;
      synthesizerOverride?: typeof synthesizeDialogueLine;
      speechifyOptionsOverride?: SpeechifyServiceOptions;
      ownerUserId?: string;
    },
    idempotencyKey: string,
  ): Promise<VoiceJobRecord> {
    cleanupOrphanedVoiceTempFiles(input.cacheDir);

    const existing = await this.store.findJobByIdempotencyKey(idempotencyKey);

    if (existing && existing.status === 'completed') {
      const allFilesExist = existing.segments.every(
        (s) => s.status === 'completed' && s.wavPath && fs.existsSync(s.wavPath),
      );
      const episodeWavReady =
        input.assembleEpisodeAudio === false ||
        existing.segments.length === 0 ||
        Boolean(existing.mixedEpisodeWavPath && fs.existsSync(existing.mixedEpisodeWavPath));
      const mergedLinesReady = existing.segments.every((s) => {
        if (s.totalSegmentsForLine <= 1) return true;
        const mp = existing.mergedLineWavPaths?.[s.lineId];
        return Boolean(mp && fs.existsSync(mp));
      });
      if (allFilesExist && episodeWavReady && mergedLinesReady) {
        return existing;
      }
    }

    const settings = await this.store.getSettings();
    const isBn = input.language === 'bn-BD';
    const defaultPrimaryId: VoiceProviderId = isBn ? 'mithi-v2-flash' : 'mithi-tiny';
    const requestedProvider = input.preferredProvider ?? settings.preferredProvider;
    const speechifyExplicitlyRequested = requestedProvider === 'speechify';

    const activeSynthOverride = input.synthesizerOverride ?? this.customTestSynth;
    const baseOverrideTarget =
      this.registry.get(defaultPrimaryId) ?? this.registry.get('mithi-tiny') ?? this.registry.list()[0];
    const injectedMithiStub =
      activeSynthOverride && baseOverrideTarget
        ? createInjectedMithiTestProvider(baseOverrideTarget, activeSynthOverride)
        : undefined;

    const activeSpeechifyOpts = input.speechifyOptionsOverride ?? this.speechifyOptions;
    const mithiProbe =
      injectedMithiStub
        ? {
            workers: await this.gpuManager.probeAllWorkers(),
            timedOut: false,
            elapsedMs: 0,
            bnHealthy: true,
            reason: null,
          }
        : speechifyExplicitlyRequested
          ? {
              workers: [],
              timedOut: false,
              elapsedMs: 0,
              bnHealthy: false,
              reason: 'Speechify explicitly requested for this production.',
            }
          : await this.probeMithiWithinTimeout();
    const workers = mithiProbe.workers;

    const canUseSpeechifyFallback =
      !injectedMithiStub &&
      (isBn || speechifyExplicitlyRequested) &&
      isSpeechifyConfigured(activeSpeechifyOpts.apiKey);
    let preferSpeechifyForJob =
      !injectedMithiStub &&
      (speechifyExplicitlyRequested || (isBn && !mithiProbe.bnHealthy));
    let lastMithiFailureReason: string | null = mithiProbe.reason;

    let cachedSpeechifyVoices: SpeechifyBanglaVoice[] | null = null;
    const assignedSpeechifyBySpeaker = new Map<
      string,
      { voiceId: string; speed: number; pitch: number; characterId: string | null }
    >();
    const usedSpeechifyVoiceIds: string[] = [];
    const pronunciationEntries = isBn
      ? await listPronunciationEntries({
          filePath: activeSpeechifyOpts.pronunciationFilePath,
          usePostgresOverride: activeSpeechifyOpts.usePostgresOverride,
        }).catch(() => [])
      : [];

    const profiledLines = await this.resolveLinesWithProfiles(input.lines, input.mode);
    const segmentInputs = this.buildSegmentsFromLines({
      lines: profiledLines,
      language: input.language,
      settings,
    });

    const now = new Date().toISOString();
    let job: VoiceJobRecord;
    if (existing) {
      job = structuredClone(existing);
      job.status = 'running';
      job.stage = 'probing';
      job.pauseReason = null;
      job.errorMessage = null;
      job.failureDiagnostics = Array.isArray(job.failureDiagnostics) ? job.failureDiagnostics : [];
      job.mergedLineWavPaths = job.mergedLineWavPaths ?? {};
      job.updatedAt = now;
    } else {
      const checkpoints: VoiceSegmentCheckpoint[] = segmentInputs.map((seg) => ({
        segmentId: seg.segmentId,
        lineId: seg.lineId,
        sceneId: seg.sceneId,
        segmentIndex: seg.segmentIndex,
        totalSegmentsForLine: seg.totalSegmentsForLine,
        speakerId: seg.speakerId,
        characterName: seg.characterName,
        voiceId: seg.requestedVoiceId,
        language: seg.language,
        emotion: seg.emotion,
        text: seg.text,
        cacheKey: computeVoiceSegmentCacheKey({
          providerId: requestedProvider === 'auto' ? 'any' : requestedProvider,
          voiceId: seg.requestedVoiceId,
          language: seg.language,
          emotion: seg.emotion,
          style: seg.characterVoiceStyle,
          text: seg.text,
          pitchSemitones: seg.pitchSemitones,
          speakingSpeed: seg.speakingSpeed,
        }),
        status: 'pending',
        providerUsed: null,
        workerId: null,
        executionDevice: null,
        modelUsed: null,
        wavPath: null,
        durationSeconds: null,
        elapsedGenerationMs: null,
        pauseAfterMs: seg.pauseAfterMs,
        startOffsetSeconds: seg.startOffsetSeconds ?? 0,
        cached: false,
        retryCount: 0,
        error: null,
        updatedAt: now,
      }));
      job = {
        voiceJobId: `vjob_${crypto.randomBytes(6).toString('hex')}`,
        idempotencyKey,
        episodeId: input.episodeId,
        mode: input.mode,
        language: input.language,
        preferredProvider: requestedProvider,
        status: 'running',
        stage: 'probing',
        progressPercent: 0,
        completedSegments: 0,
        totalSegments: checkpoints.length,
        retryCount: 0,
        pauseReason: null,
        errorMessage: null,
        actualAudioDurationSeconds: 0,
        totalGenerationMs: 0,
        mixedEpisodeWavPath: null,
        mergedLineWavPaths: {},
        failureDiagnostics: [],
        segments: checkpoints,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
    }

    this.recomputeJobTotals(job);
    job = await this.store.saveJob(job);

    if (job.segments.length === 0) {
      job.status = 'completed';
      job.stage = 'completed';
      job.progressPercent = 100;
      job.completedAt = new Date().toISOString();
      job.updatedAt = job.completedAt;
      return this.store.saveJob(job);
    }

    job.stage = 'synthesizing';
    job = await this.store.saveJob(job);

    const excludedWorkers = new Set<string>();
    const excludedProviders = new Set<VoiceProviderId>();

    for (let i = 0; i < job.segments.length; i += 1) {
      let cp = job.segments[i];
      if (cp.status === 'completed' && cp.wavPath && fs.existsSync(cp.wavPath)) {
        continue;
      }

      const segInput = segmentInputs[i] ?? {
        segmentId: cp.segmentId,
        lineId: cp.lineId,
        sceneId: cp.sceneId,
        segmentIndex: cp.segmentIndex,
        totalSegmentsForLine: cp.totalSegmentsForLine,
        speakerId: cp.speakerId,
        characterName: cp.characterName,
        requestedVoiceId: cp.voiceId,
        characterVoiceStyle: null,
        isNarrator: cp.speakerId === 'narrator',
        language: cp.language,
        emotion: cp.emotion,
        text: cp.text,
        pauseAfterMs: cp.pauseAfterMs,
        startOffsetSeconds: cp.startOffsetSeconds,
      };

      // Check deterministic disk cache first before consuming any worker or quota.
      const segmentCacheDir = path.join(input.cacheDir, 'voice-segments');
      const cachedWavPath = path.join(segmentCacheDir, `${cp.cacheKey}.wav`);
      const cachedMetaPath = path.join(segmentCacheDir, `${cp.cacheKey}.json`);
      if (fs.existsSync(cachedWavPath)) {
        const buf = fs.readFileSync(cachedWavPath);
        const metrics = inspectWavBuffer(buf);
        let meta: {
          providerUsed?: string;
          modelUsed?: string;
          voiceId?: string;
          workerId?: string;
          durationSeconds?: number;
        } = {};
        if (fs.existsSync(cachedMetaPath)) {
          try {
            meta = JSON.parse(fs.readFileSync(cachedMetaPath, 'utf-8')) as typeof meta;
          } catch {
            meta = {};
          }
        }
        const validRiff =
          metrics.durationSeconds > 0.05 && !(metrics.rmsAmplitude <= 0.0005 && metrics.peakAmplitude <= 0.002);
        const validMockCache =
          Boolean(activeSynthOverride) && typeof meta.durationSeconds === 'number' && meta.durationSeconds > 0;
        if (validRiff || validMockCache) {
          cp.status = 'completed';
          cp.wavPath = cachedWavPath;
          cp.durationSeconds = validRiff ? metrics.durationSeconds : meta.durationSeconds!;
          cp.elapsedGenerationMs = 0;
          cp.providerUsed = meta.providerUsed ?? 'cache';
          cp.modelUsed = meta.modelUsed ?? null;
          cp.voiceId = meta.voiceId ?? cp.voiceId;
          cp.workerId = meta.workerId ?? 'disk-cache';
          cp.executionDevice = 'cpu';
          cp.cached = true;
          cp.error = null;
          cp.updatedAt = new Date().toISOString();
          this.recomputeJobTotals(job);
          job = await this.store.saveJob(job);
          if (input.onSegmentComplete) await input.onSegmentComplete(job);
          continue;
        }
      }

      cp.status = 'synthesizing';
      cp.updatedAt = new Date().toISOString();
      job = await this.store.saveJob(job);
      cp = job.segments[i];

      let segmentSynthesized = false;
      let segmentFailureReason: string | null = null;

      // Attempt eligible Mithi providers/workers first (when healthy for bn-BD); otherwise silently fall back to Speechify.
      while (!segmentSynthesized && !preferSpeechifyForJob) {
        const capabilities = await this.getCapabilities(workers);
        const effectiveWorkers = [...workers];

        if (injectedMithiStub) {
          const idx = capabilities.findIndex((c) => c.providerId === injectedMithiStub.id);
          if (idx >= 0) {
            capabilities[idx] = { ...capabilities[idx], configured: true, available: true };
          }
          effectiveWorkers.push({
            workerId: 'injected-test-stub',
            type: 'local_cpu',
            displayName: 'Injected Test Mithi Stub',
            device: 'cpu',
            configured: true,
            available: true,
            healthy: true,
            endpointHost: 'in-process-test',
            gpuName: null,
            vramMb: null,
            freeQuotaRemainingMinutes: null,
            supportedProviders: [injectedMithiStub.id],
            supportedLanguagesByProvider: { [injectedMithiStub.id]: ['bn-BD', 'en-US'] },
            lastCheckedAt: new Date().toISOString(),
            error: null,
            lifecycleNote: 'In-process test stub for unit tests only.',
          });
        }

        const usage = await this.store.getUsageSummary();
        const remainingDaily =
          settings.dailyFreeMinuteCap > 0
            ? settings.dailyFreeMinuteCap - usage.dailyMinutesUsed
            : 9999;
        const remainingMonthly =
          settings.monthlyFreeMinuteCap > 0
            ? settings.monthlyFreeMinuteCap - usage.monthlyMinutesUsed
            : 9999;

        const decision = this.gpuManager.selectExecutionPlan({
          settings,
          capabilities,
          workers: effectiveWorkers,
          language: input.language,
          requestedProvider: input.preferredProvider,
          estimatedAudioSeconds: segInput.expectedDurationSeconds ?? 3,
          quotaRemainingDailyMinutes: remainingDaily,
          quotaRemainingMonthlyMinutes: remainingMonthly,
          excludedWorkerIds: excludedWorkers,
          excludedProviderIds: excludedProviders,
        });

        if (!decision.eligible || !decision.chosenProviderId) {
          segmentFailureReason =
            decision.pauseReason ?? segmentFailureReason ?? 'No eligible Mithi voice provider or worker.';
          break;
        }

        const provider =
          injectedMithiStub && decision.chosenProviderId === injectedMithiStub.id && decision.chosenWorker?.workerId === 'injected-test-stub'
            ? injectedMithiStub
            : this.registry.get(decision.chosenProviderId);
        if (!provider) {
          excludedProviders.add(decision.chosenProviderId);
          continue;
        }

        const maxAttempts = Math.min(4, Math.max(1, input.maxSegmentAttempts ?? 2));
        const maxJobRetries = Math.max(12, job.totalSegments * 4);
        let attempt = 0;
        let fallbackTriggered = false;

        while (attempt < maxAttempts && !segmentSynthesized && !fallbackTriggered) {
          attempt += 1;
          try {
            const segmentForProvider =
              isBn && !injectedMithiStub
                ? {
                    ...segInput,
                    text: normalizeBangladeshiBangla(segInput.text, pronunciationEntries),
                  }
                : segInput;
            const res = await provider.synthesizeSegment({
              segment: segmentForProvider,
              worker: decision.chosenWorker,
              preferredDevice: decision.executionDevice ?? 'cpu',
              expressive: input.expressive,
            });

            const pitchShift = segInput.pitchSemitones ?? 0;
            const speedMult = segInput.speakingSpeed ?? 1.0;
            const needsProsody =
              Math.abs(pitchShift) >= 0.05 || Math.abs(speedMult - 1.0) >= 0.015;
            const conditioned = needsProsody
              ? await applyVoiceProsodyConditioning({
                  wavBuffer: res.wavBuffer,
                  pitchSemitones: pitchShift,
                  speakingSpeed: speedMult,
                  applyLimiterAndFade: true,
                })
              : null;
            const finalWavBuffer = conditioned?.wavBuffer ?? res.wavBuffer;
            const finalDurationSeconds = conditioned?.durationSeconds ?? res.durationSeconds;

            writeAtomic(cachedWavPath, finalWavBuffer);
            writeAtomic(
              cachedMetaPath,
              JSON.stringify({
                cacheKey: cp.cacheKey,
                providerUsed: res.providerId,
                modelUsed: res.modelUsed,
                voiceId: res.voiceUsed,
                workerId: res.workerId,
                executionDevice: res.executionDevice,
                durationSeconds: finalDurationSeconds,
                postProcessing: {
                  pitchSemitones: pitchShift,
                  speakingSpeed: speedMult,
                  nativeEmotionControl: false,
                  acousticPostProcessingApplied: Boolean(conditioned?.applied),
                },
                createdAt: new Date().toISOString(),
              }),
            );

            const completedAt = new Date().toISOString();
            cp.status = 'completed';
            cp.wavPath = cachedWavPath;
            cp.durationSeconds = finalDurationSeconds;
            cp.elapsedGenerationMs = res.elapsedMs;
            cp.providerUsed = res.providerId;
            cp.modelUsed = res.modelUsed;
            cp.voiceId = res.voiceUsed;
            cp.workerId = res.workerId;
            cp.executionDevice = res.executionDevice;
            cp.cached = false;
            cp.error = null;
            cp.postProcessing = {
              pitchSemitones: pitchShift,
              speakingSpeed: speedMult,
              nativeEmotionControl: false,
              acousticPostProcessingApplied: Boolean(conditioned?.applied),
            };
            cp.updatedAt = completedAt;

            const metrics = inspectWavBuffer(finalWavBuffer);
            await this.store.recordUsageEvent({
              id: `vuse_${crypto.randomBytes(6).toString('hex')}`,
              voiceJobId: job.voiceJobId,
              episodeId: job.episodeId,
              segmentId: cp.segmentId,
              providerId: res.providerId,
              workerId: res.workerId,
              executionDevice: res.executionDevice,
              language: cp.language,
              audioDurationSeconds: res.durationSeconds,
              generationMs: res.elapsedMs,
              cached: false,
              status: 'succeeded',
              errorMessage: null,
              createdAt: completedAt,
            });

            await this.store.recordBenchmarkSample({
              id: `vbench_${crypto.randomBytes(5).toString('hex')}`,
              providerId: res.providerId,
              language: cp.language,
              voiceId: res.voiceUsed,
              executionDevice: res.executionDevice,
              audioDurationSeconds: res.durationSeconds,
              generationMs: res.elapsedMs,
              realtimeFactor: Number(((res.elapsedMs / 1000) / Math.max(0.1, res.durationSeconds)).toFixed(3)),
              rmsAmplitude: metrics.rmsAmplitude,
              peakAmplitude: metrics.peakAmplitude,
              humanListeningVerified: false,
              notes: `Auto-recorded ${res.providerId} segment synthesis on ${res.executionDevice}`,
              createdAt: completedAt,
            });

            this.recomputeJobTotals(job);
            job = await this.store.saveJob(job);
            cp = job.segments[i];
            if (input.onSegmentComplete) await input.onSegmentComplete(job);
            segmentSynthesized = true;
          } catch (err) {
            const vErr =
              err instanceof VoiceProviderError
                ? err
                : new VoiceProviderError(err instanceof Error ? err.message : String(err), {
                    code: 'SYNTHESIS_FAILED',
                    recoverableWithFallback: true,
                  });
            cp.retryCount += 1;
            job.retryCount += 1;
            segmentFailureReason = vErr.message;

            const diag: VoiceFailureDiagnostic = {
              timestamp: new Date().toISOString(),
              segmentId: cp.segmentId,
              providerId: decision.chosenProviderId,
              workerId: decision.chosenWorker?.workerId ?? null,
              errorCode: vErr.code,
              httpStatus: vErr.httpStatus ?? null,
              attempt,
              transient: vErr.transient,
              message: vErr.message.slice(0, 260),
            };
            job.failureDiagnostics = [...(job.failureDiagnostics ?? []), diag].slice(-50);

            if (job.retryCount > maxJobRetries) {
              fallbackTriggered = true;
              segmentFailureReason = `Retry limit exceeded (${job.retryCount}/${maxJobRetries}): ${vErr.message}`;
              break;
            }

            if (vErr.transient && attempt < maxAttempts) {
              const waitMs =
                vErr.retryAfterMs !== undefined
                  ? Math.min(2000, vErr.retryAfterMs)
                  : Math.min(2000, this.retryBaseMs * Math.pow(2, attempt - 1));
              await new Promise((r) => setTimeout(r, waitMs));
              continue;
            }

            if (vErr.code === 'NOT_CONFIGURED' || vErr.code === 'DEPENDENCIES_MISSING' || vErr.code === 'QUOTA_EXHAUSTED') {
              excludedProviders.add(decision.chosenProviderId);
            } else if (vErr.code === 'RATE_LIMITED' && decision.chosenWorker) {
              excludedWorkers.add(decision.chosenWorker.workerId);
              this.gpuManager.markWorkerCooldown(
                decision.chosenWorker.workerId,
                vErr.message,
                Math.max(2_000, vErr.retryAfterMs ?? 15_000),
              );
            } else if (decision.chosenWorker) {
              excludedWorkers.add(decision.chosenWorker.workerId);
              this.gpuManager.markWorkerUnhealthy(decision.chosenWorker.workerId, vErr.message);
            } else {
              excludedProviders.add(decision.chosenProviderId);
            }
            fallbackTriggered = true;
          }
        }
        if (job.retryCount > maxJobRetries) {
          break;
        }
      }

      if (!segmentSynthesized && (isBn || speechifyExplicitlyRequested) && !injectedMithiStub) {
        preferSpeechifyForJob = true;
        const mithiFailDetail =
          lastMithiFailureReason ??
          segmentFailureReason ??
          'Mithi worker unhealthy, timed out, or prerequisites incomplete.';

        if (canUseSpeechifyFallback) {
          const startedSp = Date.now();
          try {
            const allChars = await this.characterStore.listProfiles(input.ownerUserId ?? '', true);
            const savedProfileVoiceIds = allChars
              .map((c) => c.speechifyVoiceId)
              .filter((v): v is string => Boolean(v));

            const speakerKey = segInput.speakerId.trim().toLowerCase();
            const lowerName = segInput.characterName.trim().toLowerCase();
            const matchedProfile =
              (segInput.characterProfileId
                ? allChars.find((c) => c.id === segInput.characterProfileId)
                : undefined) ??
              allChars.find(
                (c) =>
                  c.id.toLowerCase() === speakerKey ||
                  c.name.trim().toLowerCase() === lowerName ||
                  c.name.trim().toLowerCase() === speakerKey,
              );

            const explicitManualSpeechifyVoice =
              segInput.requestedVoiceId && !isLegacyGeminiOrMithiVoiceId(segInput.requestedVoiceId)
                ? segInput.requestedVoiceId.trim()
                : null;

            const requestedLineSpeed =
              typeof segInput.speakingSpeed === 'number' &&
              Number.isFinite(segInput.speakingSpeed) &&
              Math.abs(segInput.speakingSpeed - 1.0) >= 0.01
                ? clampSpeechifySpeed(segInput.speakingSpeed)
                : null;
            const requestedLinePitch =
              typeof segInput.pitchSemitones === 'number' &&
              Number.isFinite(segInput.pitchSemitones) &&
              Math.abs(segInput.pitchSemitones) >= 0.05
                ? segInput.pitchSemitones
                : null;

            let speakerCfg = assignedSpeechifyBySpeaker.get(speakerKey);
            if (!speakerCfg) {
              if (explicitManualSpeechifyVoice) {
                speakerCfg = {
                  voiceId: explicitManualSpeechifyVoice,
                  speed: requestedLineSpeed ?? matchedProfile?.speechifySpeed ?? 0.95,
                  pitch: requestedLinePitch ?? matchedProfile?.speechifyPitch ?? 0,
                  characterId: matchedProfile?.id ?? null,
                };
                usedSpeechifyVoiceIds.push(speakerCfg.voiceId);
              } else if (matchedProfile?.speechifyVoiceId) {
                speakerCfg = {
                  voiceId: matchedProfile.speechifyVoiceId,
                  speed: requestedLineSpeed ?? matchedProfile.speechifySpeed ?? 0.95,
                  pitch: requestedLinePitch ?? matchedProfile.speechifyPitch ?? 0,
                  characterId: matchedProfile.id,
                };
                usedSpeechifyVoiceIds.push(speakerCfg.voiceId);
              } else {
                if (!cachedSpeechifyVoices) {
                  try {
                    const fetchedVoices = await fetchAllSpeechifyVoices(activeSpeechifyOpts);
                    cachedSpeechifyVoices =
                      fetchedVoices.length > 0 ? fetchedVoices : buildSeededFallbackVoices();
                  } catch (catalogErr) {
                    console.warn(
                      '[voice-fallback] Speechify /v1/voices catalog unavailable in production; using tested Speechify voice fallback pool:',
                      catalogErr instanceof Error ? catalogErr.message : String(catalogErr),
                    );
                    cachedSpeechifyVoices = buildSeededFallbackVoices();
                  }
                }
                const inferredGender = inferCharacterGender({
                  gender: matchedProfile?.gender,
                  name: matchedProfile?.name ?? segInput.characterName,
                  voiceId: matchedProfile?.voiceId ?? segInput.requestedVoiceId,
                  immutableTraits: matchedProfile?.immutableTraits,
                });
                const resolvedVoice = await resolveSpeechifyVoiceForCharacter({
                  allVoices: cachedSpeechifyVoices,
                  targetGender: inferredGender,
                  avoidVoiceIds: [...savedProfileVoiceIds, ...usedSpeechifyVoiceIds],
                  model: settings.speechifyModel,
                  language: settings.speechifyLanguage,
                  options: activeSpeechifyOpts,
                });
                if (resolvedVoice.note) {
                  console.warn(`[voice-fallback] ${resolvedVoice.note}`);
                }
                usedSpeechifyVoiceIds.push(resolvedVoice.voiceId);
                const resolvedBasePitch =
                  requestedLinePitch ?? matchedProfile?.speechifyPitch ?? 0;
                speakerCfg = {
                  voiceId: resolvedVoice.voiceId,
                  speed: requestedLineSpeed ?? matchedProfile?.speechifySpeed ?? 0.95,
                  pitch:
                    resolvedVoice.raisedPitchFallback
                      ? Math.max(resolvedBasePitch, resolvedVoice.suggestedPitch)
                      : resolvedBasePitch,
                  characterId: matchedProfile?.id ?? null,
                };
                if (matchedProfile) {
                  await this.characterStore.updateVoiceSettings(matchedProfile.id, {
                    gender: matchedProfile.gender ?? (inferredGender === 'male' ? 'boy' : 'girl'),
                    speechifyVoiceId: resolvedVoice.voiceId,
                    speechifySpeed: speakerCfg.speed,
                    speechifyPitch: speakerCfg.pitch,
                  });
                }
              }
              assignedSpeechifyBySpeaker.set(speakerKey, speakerCfg);
            }

            const synth = await synthesizeWithSpeechify(
              {
                text: segInput.text,
                voiceId: speakerCfg.voiceId,
                speed: speakerCfg.speed,
                pitch: speakerCfg.pitch,
                model: settings.speechifyModel,
                language: isBn
                  ? settings.speechifyLanguage
                  : (settings.speechifyLanguage || 'en-US'),
              },
              {
                ...activeSpeechifyOpts,
                pronunciationEntries,
              },
            );
            const wav = await convertMp3BufferToWav(synth.audioBuffer, {
              pitchSemitones: speakerCfg.pitch,
            });

            writeAtomic(cachedWavPath, wav.wavBuffer);
            writeAtomic(
              cachedMetaPath,
              JSON.stringify({
                cacheKey: cp.cacheKey,
                providerUsed: 'speechify',
                modelUsed: `speechify-${synth.modelUsed}`,
                voiceId: synth.voiceId,
                workerId: 'speechify-api',
                executionDevice: 'cpu',
                durationSeconds: wav.durationSeconds,
                createdAt: new Date().toISOString(),
              }),
            );

            const completedAt = new Date().toISOString();
            const elapsedMs = Math.max(1, Date.now() - startedSp);
            cp.status = 'completed';
            cp.wavPath = cachedWavPath;
            cp.durationSeconds = wav.durationSeconds;
            cp.elapsedGenerationMs = synth.cached ? 0 : elapsedMs;
            cp.providerUsed = 'speechify';
            cp.modelUsed = `speechify-${synth.modelUsed}`;
            cp.voiceId = synth.voiceId;
            cp.workerId = 'speechify-api';
            cp.executionDevice = 'cpu';
            cp.cached = synth.cached;
            cp.error = null;
            cp.updatedAt = completedAt;

            await this.store.recordUsageEvent({
              id: `vuse_${crypto.randomBytes(6).toString('hex')}`,
              voiceJobId: job.voiceJobId,
              episodeId: job.episodeId,
              segmentId: cp.segmentId,
              providerId: 'speechify',
              workerId: 'speechify-api',
              executionDevice: 'cpu',
              language: cp.language,
              audioDurationSeconds: wav.durationSeconds,
              generationMs: elapsedMs,
              cached: synth.cached,
              status: 'succeeded',
              errorMessage: null,
              createdAt: completedAt,
            });

            if (requestedProvider !== 'speechify') {
              recordVoiceFallbackDiagnostic({
                source: 'voice_manager',
                episodeId: job.episodeId,
                voiceJobId: job.voiceJobId,
                segmentId: cp.segmentId,
                characterId: speakerCfg.characterId,
                characterName: segInput.characterName,
                language: cp.language,
                primaryProvider: defaultPrimaryId,
                fallbackProvider: 'speechify',
                reason: mithiFailDetail,
                mithiHealthy: mithiProbe.bnHealthy,
                mithiLatencyMs: mithiProbe.elapsedMs,
                speechifySucceeded: true,
                speechifyError: null,
              });
            }

            this.recomputeJobTotals(job);
            job = await this.store.saveJob(job);
            cp = job.segments[i];
            if (input.onSegmentComplete) await input.onSegmentComplete(job);
            segmentSynthesized = true;
          } catch (spErr) {
            const spMsg = spErr instanceof Error ? spErr.message : String(spErr);
            recordVoiceFallbackDiagnostic({
              source: 'voice_manager',
              episodeId: job.episodeId,
              voiceJobId: job.voiceJobId,
              segmentId: cp.segmentId,
              characterId: segInput.characterProfileId ?? null,
              characterName: segInput.characterName,
              language: cp.language,
              primaryProvider: defaultPrimaryId,
              fallbackProvider: 'speechify',
              reason: mithiFailDetail,
              mithiHealthy: mithiProbe.bnHealthy,
              mithiLatencyMs: mithiProbe.elapsedMs,
              speechifySucceeded: false,
              speechifyError: spMsg,
            });
            segmentFailureReason = USER_SAFE_VOICE_ERROR;
          }
        } else {
          recordVoiceFallbackDiagnostic({
            source: 'voice_manager',
            episodeId: job.episodeId,
            voiceJobId: job.voiceJobId,
            segmentId: cp.segmentId,
            characterId: segInput.characterProfileId ?? null,
            characterName: segInput.characterName,
            language: cp.language,
            primaryProvider: defaultPrimaryId,
            fallbackProvider: 'speechify',
            reason: mithiFailDetail,
            mithiHealthy: mithiProbe.bnHealthy,
            mithiLatencyMs: mithiProbe.elapsedMs,
            speechifySucceeded: false,
            speechifyError: 'SPEECHIFY_API_KEY is not configured.',
          });
          segmentFailureReason = USER_SAFE_VOICE_ERROR;
        }
      }

      if (!segmentSynthesized) {
        if ((isBn || speechifyExplicitlyRequested) && !injectedMithiStub) {
          // Both Mithi and Speechify failed: fail cleanly with user-safe message (do NOT pause or show blocked).
          cp.status = 'failed';
          cp.error = USER_SAFE_VOICE_ERROR;
          cp.updatedAt = new Date().toISOString();
          job.status = 'failed';
          job.stage = 'failed';
          job.pauseReason = null;
          job.errorMessage = USER_SAFE_VOICE_ERROR;
          job.updatedAt = new Date().toISOString();
          this.recomputeJobTotals(job);
          await this.store.recordUsageEvent({
            id: `vuse_${crypto.randomBytes(6).toString('hex')}`,
            voiceJobId: job.voiceJobId,
            episodeId: job.episodeId,
            segmentId: cp.segmentId,
            providerId: 'speechify',
            workerId: 'none',
            executionDevice: 'cpu',
            language: cp.language,
            audioDurationSeconds: 0,
            generationMs: 0,
            cached: false,
            status: 'failed',
            errorMessage: USER_SAFE_VOICE_ERROR,
            createdAt: job.updatedAt,
          });
          return this.store.saveJob(job);
        }

        cp.status = 'paused';
        cp.error = segmentFailureReason ?? 'Voice synthesis paused due to unavailable Mithi resources.';
        cp.updatedAt = new Date().toISOString();
        job.status = 'paused';
        job.stage = 'paused';
        job.pauseReason =
          segmentFailureReason ?? 'Mithi voice models/workers unavailable; job paused cleanly with completed checkpoints.';
        job.errorMessage = job.pauseReason;
        job.updatedAt = new Date().toISOString();
        this.recomputeJobTotals(job);
        await this.store.recordUsageEvent({
          id: `vuse_${crypto.randomBytes(6).toString('hex')}`,
          voiceJobId: job.voiceJobId,
          episodeId: job.episodeId,
          segmentId: cp.segmentId,
          providerId: requestedProvider === 'auto' ? defaultPrimaryId : requestedProvider,
          workerId: 'none',
          executionDevice: 'cpu',
          language: cp.language,
          audioDurationSeconds: 0,
          generationMs: 0,
          cached: false,
          status: 'paused_no_capacity',
          errorMessage: job.pauseReason,
          createdAt: job.updatedAt,
        });
        return this.store.saveJob(job);
      }
    }

    // Merge multi-segment dialogue chunks into one contiguous WAV per lineId cleanly
    job.stage = 'merging';
    job.mergedLineWavPaths = job.mergedLineWavPaths ?? {};
    const segsByLine = new Map<string, VoiceSegmentCheckpoint[]>();
    for (const seg of job.segments) {
      if (seg.status !== 'completed' || !seg.wavPath || !fs.existsSync(seg.wavPath)) continue;
      const list = segsByLine.get(seg.lineId) ?? [];
      list.push(seg);
      segsByLine.set(seg.lineId, list);
    }
    for (const [lineId, group] of segsByLine.entries()) {
      const sorted = [...group].sort((a, b) => a.segmentIndex - b.segmentIndex);
      if (sorted.length === 1) {
        const singlePath = sorted[0].wavPath!;
        const singleMetrics = inspectWavBuffer(fs.readFileSync(singlePath));
        const validSingle = injectedMithiStub
          ? fs.statSync(singlePath).size > 0
          : singleMetrics.durationSeconds > 0.02 && singleMetrics.sampleRate > 0;
        if (!validSingle) {
          job.status = 'failed';
          job.stage = 'failed';
          job.pauseReason = null;
          job.errorMessage = USER_SAFE_VOICE_ERROR;
          job.updatedAt = new Date().toISOString();
          return this.store.saveJob(job);
        }
        job.mergedLineWavPaths[lineId] = singlePath;
      } else {
        const lineKey = crypto
          .createHash('sha256')
          .update(JSON.stringify(sorted.map((s) => ({ k: s.cacheKey, p: s.pauseAfterMs }))), 'utf-8')
          .digest('hex')
          .slice(0, 24);
        const mergedPath = path.join(input.cacheDir, 'voice-lines', `${lineKey}.wav`);
        if (fs.existsSync(mergedPath) && inspectWavBuffer(fs.readFileSync(mergedPath)).durationSeconds > 0.05) {
          job.mergedLineWavPaths[lineId] = mergedPath;
        } else {
          try {
            await concatenateWavSegments({
              segments: sorted.map((s) => ({ wavPath: s.wavPath!, pauseAfterMs: s.pauseAfterMs })),
              outputWavPath: mergedPath,
            });
            const mergedMetrics = fs.existsSync(mergedPath)
              ? inspectWavBuffer(fs.readFileSync(mergedPath))
              : { durationSeconds: 0, sampleRate: 0 };
            if (mergedMetrics.durationSeconds <= 0.02 || mergedMetrics.sampleRate <= 0) {
              throw new Error(`Merged WAV for line ${lineId} is invalid or empty.`);
            }
            job.mergedLineWavPaths[lineId] = mergedPath;
          } catch (mergeErr) {
            recordVoiceFallbackDiagnostic({
              source: 'voice_manager',
              episodeId: job.episodeId,
              voiceJobId: job.voiceJobId,
              segmentId: lineId,
              characterId: null,
              characterName: sorted[0]?.characterName ?? null,
              language: input.language,
              primaryProvider: defaultPrimaryId,
              fallbackProvider: 'speechify',
              reason: 'Failed to merge multi-chunk dialogue audio segments.',
              mithiHealthy: mithiProbe.bnHealthy,
              mithiLatencyMs: mithiProbe.elapsedMs,
              speechifySucceeded: false,
              speechifyError: mergeErr instanceof Error ? mergeErr.message : String(mergeErr),
            });
            job.status = 'failed';
            job.stage = 'failed';
            job.pauseReason = null;
            job.errorMessage = USER_SAFE_VOICE_ERROR;
            job.updatedAt = new Date().toISOString();
            return this.store.saveJob(job);
          }
        }
      }
    }

    if (input.assembleEpisodeAudio !== false && job.segments.length > 0) {
      job.stage = 'assembling';
      const episodeWav = path.join(input.cacheDir, 'voice-episodes', `${input.episodeId}_dialogue.wav`);
      const assembled = await buildTimedEpisodeVoiceWav({
        segments: job.segments,
        outputWavPath: episodeWav,
      });
      if (!assembled.ok) {
        if (!injectedMithiStub) {
          recordVoiceFallbackDiagnostic({
            source: 'voice_manager',
            episodeId: job.episodeId,
            voiceJobId: job.voiceJobId,
            segmentId: null,
            characterId: null,
            characterName: null,
            language: input.language,
            primaryProvider: defaultPrimaryId,
            fallbackProvider: 'speechify',
            reason: 'Episode voice WAV assembly failed.',
            mithiHealthy: mithiProbe.bnHealthy,
            mithiLatencyMs: mithiProbe.elapsedMs,
            speechifySucceeded: false,
            speechifyError: assembled.error ?? 'Episode voice assembly failed.',
          });
          job.status = 'failed';
          job.stage = 'failed';
          job.pauseReason = null;
          job.errorMessage = USER_SAFE_VOICE_ERROR;
          job.updatedAt = new Date().toISOString();
          return this.store.saveJob(job);
        }
      } else {
        job.mixedEpisodeWavPath = assembled.outputWavPath;
      }
    }

    const doneAt = new Date().toISOString();
    job.status = 'completed';
    job.stage = 'completed';
    job.progressPercent = 100;
    job.pauseReason = null;
    job.errorMessage = null;
    job.completedAt = doneAt;
    job.updatedAt = doneAt;
    this.recomputeJobTotals(job);
    return this.store.saveJob(job);
  }

  public async resumeVoiceJob(
    voiceJobId: string,
    options: {
      cacheDir: string;
      synthesizerOverride?: typeof synthesizeDialogueLine;
      speechifyOptionsOverride?: SpeechifyServiceOptions;
    },
  ): Promise<VoiceJobRecord | null> {
    const existing = await this.store.getJobById(voiceJobId);
    if (!existing) return null;
    if (existing.status === 'completed') return existing;

    const lines: VoiceDialogueLineRequest[] = [];
    const seenLineIds = new Map<string, { segs: VoiceSegmentCheckpoint[] }>();
    for (const seg of existing.segments) {
      const entry = seenLineIds.get(seg.lineId) ?? { segs: [] };
      entry.segs.push(seg);
      seenLineIds.set(seg.lineId, entry);
    }

    for (const [lineId, group] of seenLineIds.entries()) {
      const sorted = [...group.segs].sort((a, b) => a.segmentIndex - b.segmentIndex);
      lines.push({
        lineId,
        sceneId: sorted[0].sceneId,
        speakerId: sorted[0].speakerId,
        characterName: sorted[0].characterName,
        requestedVoiceId: sorted[0].voiceId,
        isNarrator: sorted[0].speakerId === 'narrator',
        emotionHint: sorted[0].emotion,
        text: sorted.map((s) => s.text).join(' '),
        startOffsetSeconds: sorted[0].startOffsetSeconds,
      });
    }

    return this.synthesizeEpisodeScript({
      episodeId: existing.episodeId,
      mode: existing.mode,
      language: existing.language,
      lines,
      cacheDir: options.cacheDir,
      idempotencyKey: existing.idempotencyKey,
      preferredProvider: existing.preferredProvider,
      synthesizerOverride: options.synthesizerOverride,
      speechifyOptionsOverride: options.speechifyOptionsOverride,
    });
  }

  /**
   * Automatically resumes all paused bn-BD voice jobs using the silent Mithi -> Speechify fallback chain.
   */
  public async resumePausedBnJobs(options: {
    cacheDirResolver: (episodeId: string) => string;
    speechifyOptionsOverride?: SpeechifyServiceOptions;
  }): Promise<{ resumed: number; completed: number; failed: number; jobIds: string[] }> {
    const health = await checkSpeechifyHealth(options.speechifyOptionsOverride ?? this.speechifyOptions);
    if (!health.healthy) {
      return { resumed: 0, completed: 0, failed: 0, jobIds: [] };
    }
    const jobs = await this.store.listJobs(50);
    const pausedBn = jobs.filter((j) => j.status === 'paused' && j.language === 'bn-BD');
    let completed = 0;
    let failed = 0;
    const jobIds: string[] = [];

    for (const job of pausedBn) {
      jobIds.push(job.voiceJobId);
      const updated = await this.resumeVoiceJob(job.voiceJobId, {
        cacheDir: options.cacheDirResolver(job.episodeId),
        speechifyOptionsOverride: options.speechifyOptionsOverride,
      });
      if (updated?.status === 'completed') {
        completed += 1;
      } else {
        failed += 1;
      }
      recordVoiceFallbackDiagnostic({
        source: 'auto_resume',
        episodeId: job.episodeId,
        voiceJobId: job.voiceJobId,
        segmentId: null,
        characterId: null,
        characterName: null,
        language: job.language,
        primaryProvider: 'mithi-v2-flash',
        fallbackProvider: 'speechify',
        reason: 'Auto-resumed paused bn-BD voice job via Speechify fallback.',
        mithiHealthy: false,
        mithiLatencyMs: null,
        speechifySucceeded: updated?.status === 'completed',
        speechifyError: updated?.status === 'completed' ? null : USER_SAFE_VOICE_ERROR,
      });
    }

    return { resumed: pausedBn.length, completed, failed, jobIds };
  }

  private recomputeJobTotals(job: VoiceJobRecord): void {
    const completed = job.segments.filter((s) => s.status === 'completed');
    job.completedSegments = completed.length;
    job.progressPercent =
      job.totalSegments > 0
        ? Math.min(100, Math.round((completed.length / job.totalSegments) * 100))
        : 100;
    job.actualAudioDurationSeconds = Number(
      completed.reduce((sum, s) => sum + (s.durationSeconds ?? 0), 0).toFixed(3),
    );
    job.totalGenerationMs = completed.reduce((sum, s) => sum + (s.elapsedGenerationMs ?? 0), 0);
  }
}

export const defaultVoiceManager = new VoiceAutomationManager();
