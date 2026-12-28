import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { inspectWavBuffer } from '../cartoon2d/audioEngine.ts';
import type { SupportedVoiceLanguage } from '../voiceLanguage.ts';
import {
  getMithiScriptPath,
  getPythonBinaryPath,
  SmartCpuGpuManager,
  validateWorkerUrl,
} from './gpuManager.ts';
import {
  VoiceProviderError,
  type VoiceEvaluationStatus,
  type VoiceExecutionDevice,
  type VoiceOptionSpec,
  type VoiceProviderCapability,
  type VoiceProviderId,
  type VoiceSynthesisProvider,
  type VoiceSynthesizeSegmentRequest,
  type VoiceSynthesizeSegmentResult,
  type VoiceWorkerHealth,
} from './types.ts';

const execFileAsync = promisify(execFile);

export const MITHI_V2_FLASH_VOICES: VoiceOptionSpec[] = [
  { id: 'charvi', label: 'Charvi (Warm Female)', gender: 'female', languages: ['bn-BD', 'en-US'] },
  { id: 'satvik', label: 'Satvik (Clear Male)', gender: 'male', languages: ['bn-BD', 'en-US'] },
  { id: 'ahana', label: 'Ahana (Expressive Female)', gender: 'female', languages: ['bn-BD', 'en-US'] },
  { id: 'anirban', label: 'Anirban (Rich Male)', gender: 'male', languages: ['bn-BD', 'en-US'] },
  { id: 'vaidehi', label: 'Vaidehi (Calm Female)', gender: 'female', languages: ['bn-BD', 'en-US'] },
  { id: 'nakul', label: 'Nakul (Youthful Male)', gender: 'male', languages: ['bn-BD', 'en-US'] },
  { id: 'malini', label: 'Malini (Melodic Female)', gender: 'female', languages: ['bn-BD', 'en-US'] },
  { id: 'vasant', label: 'Vasant (Warm Male)', gender: 'male', languages: ['bn-BD', 'en-US'] },
  { id: 'jahnavi', label: 'Jahnavi (Bright Female)', gender: 'female', languages: ['bn-BD', 'en-US'] },
  { id: 'siddhant', label: 'Siddhant (Deep Narrator Male)', gender: 'male', languages: ['bn-BD', 'en-US'] },
];

export const MITHI_TINY_VOICES: VoiceOptionSpec[] = [
  { id: 'charvi', label: 'Charvi (Warm Female)', gender: 'female', languages: ['bn-BD', 'en-US'] },
  { id: 'satvik', label: 'Satvik (Clear Male)', gender: 'male', languages: ['bn-BD', 'en-US'] },
];

const MITHI_V2_FLASH_VOICE_SET = new Set(MITHI_V2_FLASH_VOICES.map((v) => v.id));
const MITHI_TINY_VOICE_SET = new Set(MITHI_TINY_VOICES.map((v) => v.id));

interface SharedMithiSynthConfig {
  providerId: 'mithi-v2-flash' | 'mithi-tiny';
  modelName: string;
  localModelDirEnvKeys: string[];
  gpuManager: SmartCpuGpuManager;
  fetchImpl?: typeof fetch;
  voiceUsed: string;
  req: VoiceSynthesizeSegmentRequest;
}

function parseRetryAfterMs(headers: Headers | undefined, payload: Record<string, unknown>): number | undefined {
  const bodyRetrySec = typeof payload.retryAfterSeconds === 'number' ? payload.retryAfterSeconds : undefined;
  if (bodyRetrySec !== undefined && Number.isFinite(bodyRetrySec) && bodyRetrySec > 0) {
    return Math.min(30_000, Math.round(bodyRetrySec * 1000));
  }
  const raw = headers?.get('retry-after');
  if (!raw) return undefined;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs > 0) {
    return Math.min(30_000, Math.round(secs * 1000));
  }
  return undefined;
}

function isStrictValidVoiceWav(wavMetrics: ReturnType<typeof inspectWavBuffer>): boolean {
  if (wavMetrics.durationSeconds <= 0.05) return false;
  if (wavMetrics.sampleRate < 8000 || wavMetrics.channels < 1 || wavMetrics.bitsPerSample !== 16) return false;
  if (wavMetrics.rmsAmplitude <= 0.0005 && wavMetrics.peakAmplitude <= 0.002) return false;
  return true;
}

async function synthesizeViaMithiWorker(cfg: SharedMithiSynthConfig): Promise<VoiceSynthesizeSegmentResult> {
  const { segment, worker, preferredDevice } = cfg.req;
  if (segment.language !== 'bn-BD' && segment.language !== 'en-US') {
    throw new VoiceProviderError(
      `Unsupported language '${String(segment.language)}' for ${cfg.modelName} (supported: bn-BD, en-US).`,
      { code: 'SYNTHESIS_FAILED', recoverableWithFallback: false },
    );
  }
  const langCode = segment.language === 'bn-BD' ? 'bn' : 'en';

  if (worker && worker.type !== 'local_cpu') {
    const endpointCfg = cfg.gpuManager
      .getConfiguredRemoteWorkers()
      .find((c) => c.workerId === worker.workerId);
    if (!endpointCfg || !endpointCfg.url || !endpointCfg.token) {
      throw new VoiceProviderError(`Remote worker ${worker.workerId} credentials unavailable.`, {
        code: 'NOT_CONFIGURED',
        recoverableWithFallback: true,
      });
    }
    const validated = validateWorkerUrl(endpointCfg.url);
    if (!validated.ok) {
      throw new VoiceProviderError(validated.error, {
        code: 'WORKER_UNHEALTHY',
        recoverableWithFallback: true,
      });
    }

    const fetchFn = cfg.fetchImpl ?? fetch;
    const endpoint = `${validated.url.toString().replace(/\/+$/, '')}/synthesize`;
    const controller = new AbortController();
    const timeoutMs = Number(process.env.VOICE_SYNTHESIS_TIMEOUT_MS ?? 180_000) || 180_000;
    const timeout = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
    try {
      const started = Date.now();
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${endpointCfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: cfg.providerId,
          provider: cfg.providerId,
          text: segment.text,
          lang: langCode,
          voice: cfg.voiceUsed,
          device: preferredDevice ?? worker.device,
        }),
        signal: controller.signal,
      });

      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok || payload.ok !== true || typeof payload.audioBase64 !== 'string') {
        const msg =
          typeof payload.error === 'string'
            ? payload.error
            : `Worker ${worker.workerId} failed with HTTP ${res.status}`;
        const rawErrCode = typeof payload.errorCode === 'string' ? payload.errorCode.toLowerCase() : '';
        const isQuota =
          res.status === 402 ||
          rawErrCode.includes('quota') ||
          /\bquota[_\s-]*exhausted\b|\binsufficient[_\s-]*quota\b/i.test(msg);
        if (isQuota) {
          throw new VoiceProviderError(msg, {
            code: 'QUOTA_EXHAUSTED',
            transient: false,
            recoverableWithFallback: true,
            httpStatus: res.status,
          });
        }
        if (res.status === 429 || rawErrCode.includes('rate_limit')) {
          throw new VoiceProviderError(msg, {
            code: 'RATE_LIMITED',
            transient: true,
            recoverableWithFallback: true,
            httpStatus: res.status,
            retryAfterMs: parseRetryAfterMs(res.headers, payload),
          });
        }
        throw new VoiceProviderError(msg, {
          code: res.status >= 500 || res.status === 408 ? 'WORKER_UNHEALTHY' : 'SYNTHESIS_FAILED',
          transient: res.status >= 500 || res.status === 408,
          recoverableWithFallback: true,
          httpStatus: res.status,
        });
      }

      const wavBuffer = Buffer.from(payload.audioBase64, 'base64');
      const wavMetrics = inspectWavBuffer(wavBuffer);
      if (!isStrictValidVoiceWav(wavMetrics)) {
        throw new VoiceProviderError('Worker returned empty, invalid-header, or silent WAV audio.', {
          code: 'INVALID_AUDIO',
          recoverableWithFallback: true,
        });
      }
      const elapsedMs =
        typeof payload.elapsedMs === 'number' && payload.elapsedMs > 0
          ? Math.round(payload.elapsedMs)
          : Math.max(1, Date.now() - started);

      return {
        wavBuffer,
        sampleRate: wavMetrics.sampleRate,
        channels: wavMetrics.channels,
        durationSeconds: wavMetrics.durationSeconds,
        elapsedMs,
        providerId: cfg.providerId,
        modelUsed: typeof payload.modelUsed === 'string' && payload.modelUsed ? payload.modelUsed : cfg.modelName,
        voiceUsed: typeof payload.voiceUsed === 'string' && payload.voiceUsed ? payload.voiceUsed : cfg.voiceUsed,
        executionDevice:
          payload.deviceUsed === 'cuda' || payload.deviceUsed === 'gpu' ? 'gpu' : worker.device,
        workerId: worker.workerId,
        metadata: {
          workerType: worker.type,
          languageUsed: langCode,
          nativeEmotionControlUsed: false,
        },
      };
    } catch (err) {
      if (err instanceof VoiceProviderError) throw err;
      const errMsg = err instanceof Error ? err.message : `Remote Mithi worker ${worker.workerId} unreachable.`;
      const isTimeout =
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) ||
        /\btimed?\s*out\b|ETIMEDOUT|ABORT_ERR/i.test(errMsg);
      throw new VoiceProviderError(errMsg, {
        code: isTimeout ? 'TIMEOUT' : 'WORKER_UNHEALTHY',
        transient: true,
        recoverableWithFallback: true,
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  // Local CPU subprocess path.
  const modelDir = cfg.localModelDirEnvKeys
    .map((k) => (process.env[k] ?? '').trim())
    .find((v) => v.length > 0) ?? '';
  const scriptPath = getMithiScriptPath();
  if (!modelDir || !fs.existsSync(scriptPath)) {
    throw new VoiceProviderError(
      `${cfg.modelName} local model weights (${cfg.localModelDirEnvKeys.join(' / ')}) or Python worker script not configured.`,
      {
        code: 'NOT_CONFIGURED',
        recoverableWithFallback: true,
      },
    );
  }

  const tmpOut = path.join(
    os.tmpdir(),
    `ff_${cfg.providerId.replace(/-/g, '_')}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.wav`,
  );
  try {
    const started = Date.now();
    const { stdout } = await execFileAsync(
      getPythonBinaryPath(),
      [
        scriptPath,
        '--model',
        cfg.providerId,
        '--model-dir',
        modelDir,
        '--device',
        'cpu',
        '--lang',
        langCode,
        '--voice',
        cfg.voiceUsed,
        '--text',
        segment.text,
        '--output',
        tmpOut,
        '--json',
      ],
      { timeout: 60_000, maxBuffer: 1024 * 1024 },
    );

    if (!fs.existsSync(tmpOut)) {
      throw new VoiceProviderError(`Local ${cfg.providerId} worker did not produce an output WAV file.`, {
        code: 'SYNTHESIS_FAILED',
        recoverableWithFallback: true,
      });
    }
    const wavBuffer = fs.readFileSync(tmpOut);
    const metrics = inspectWavBuffer(wavBuffer);
    if (!isStrictValidVoiceWav(metrics)) {
      throw new VoiceProviderError(`Local ${cfg.providerId} worker generated empty, corrupt, or silent WAV audio.`, {
        code: 'INVALID_AUDIO',
        recoverableWithFallback: true,
      });
    }
    let elapsedMs = Math.max(1, Date.now() - started);
    try {
      const parsed = JSON.parse(stdout) as { elapsedMs?: number };
      if (typeof parsed.elapsedMs === 'number' && parsed.elapsedMs > 0) {
        elapsedMs = Math.round(parsed.elapsedMs);
      }
    } catch {
      // ignore JSON parse errors when WAV is valid
    }

    return {
      wavBuffer,
      sampleRate: metrics.sampleRate,
      channels: metrics.channels,
      durationSeconds: metrics.durationSeconds,
      elapsedMs,
      providerId: cfg.providerId,
      modelUsed: cfg.modelName,
      voiceUsed: cfg.voiceUsed,
      executionDevice: 'cpu',
      workerId: 'local-cpu-worker',
      metadata: { languageUsed: langCode, nativeEmotionControlUsed: false },
    };
  } catch (err) {
    if (err instanceof VoiceProviderError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = /ETIMEDOUT|killed|timeout/i.test(msg);
    throw new VoiceProviderError(`Local ${cfg.modelName} CPU error: ${msg}`, {
      code: isTimeout ? 'TIMEOUT' : 'DEPENDENCIES_MISSING',
      transient: isTimeout,
      recoverableWithFallback: true,
    });
  } finally {
    if (fs.existsSync(tmpOut)) {
      fs.unlinkSync(tmpOut);
    }
  }
}

export class MithiV2FlashProvider implements VoiceSynthesisProvider {
  public readonly id: VoiceProviderId = 'mithi-v2-flash';
  public readonly displayName = 'Mithi v2 Flash (Bengali Primary, Open-Source)';
  public readonly modelName = 'Oomni/mithi-v2-flash';
  public readonly license = {
    spdx: 'Apache-2.0',
    commercialUseAllowed: true,
    attributionRequired: false,
    notes: 'Apache License 2.0 (~99.1M params, bf16 safetensors, 24 kHz mono, 10 voices, primary Bengali engine for 2D Cartoon narration and dialogue).',
  };
  public readonly requiresPaidCredits = false;
  public readonly freeTierOnly = true;
  public readonly supportedLanguages: SupportedVoiceLanguage[] = ['bn-BD', 'en-US'];
  public readonly executionModes: VoiceExecutionDevice[] = ['cpu', 'gpu'];
  public readonly voices = MITHI_V2_FLASH_VOICES;

  private readonly gpuManager: SmartCpuGpuManager;
  private readonly fetchImpl?: typeof fetch;

  constructor(options: { gpuManager: SmartCpuGpuManager; fetchImpl?: typeof fetch }) {
    this.gpuManager = options.gpuManager;
    this.fetchImpl = options.fetchImpl;
  }

  public mapVoiceId(requestedVoice: string, isNarrator: boolean): string {
    const v = requestedVoice.trim().toLowerCase();
    if (MITHI_V2_FLASH_VOICE_SET.has(v)) return v;
    if (v === 'kore' || v === 'zephyr') return 'charvi';
    if (v === 'charon') return 'siddhant';
    if (v === 'puck') return 'nakul';
    if (v === 'fenrir') return 'anirban';
    return isNarrator ? 'siddhant' : 'charvi';
  }

  public async getCapability(ctx: {
    dailyMinutesUsed: number;
    monthlyMinutesUsed: number;
    dailyRequestsUsed: number;
    monthlyRequestsUsed: number;
    dailyMinuteLimit: number;
    monthlyMinuteLimit: number;
    evaluationStatus: VoiceEvaluationStatus;
    qualityBenchmark: VoiceProviderCapability['qualityBenchmark'];
    workers: VoiceWorkerHealth[];
  }): Promise<VoiceProviderCapability> {
    const eligibleWorkers = ctx.workers.filter((w) => w.supportedProviders.includes('mithi-v2-flash'));
    const configured =
      Boolean((process.env.VOICE_MITHI_V2_FLASH_DIR ?? '').trim()) ||
      eligibleWorkers.some((w) => w.configured);
    const available = eligibleWorkers.some((w) => w.available && w.healthy);
    const missing: string[] = [];
    if (!available) {
      for (const w of eligibleWorkers) {
        if (w.error) missing.push(`${w.workerId}: ${w.error}`);
      }
      if (missing.length === 0) {
        missing.push('No healthy worker reports mithi-v2-flash (set VOICE_MITHI_V2_FLASH_DIR or connect a Kaggle/Colab worker loaded with Oomni/mithi-v2-flash).');
      }
    }

    return {
      providerId: this.id,
      displayName: this.displayName,
      modelName: this.modelName,
      license: this.license,
      configured,
      available,
      requiresPaidCredits: false,
      freeTierOnly: true,
      executionModes: ['cpu', 'gpu'],
      supportedLanguages: this.supportedLanguages,
      voices: this.voices,
      evaluationStatus: ctx.evaluationStatus,
      qualityBenchmark: ctx.qualityBenchmark,
      quota: {
        dailyMinuteLimit: ctx.dailyMinuteLimit,
        monthlyMinuteLimit: ctx.monthlyMinuteLimit,
        dailyRequestLimit: 0,
        monthlyRequestLimit: 0,
        dailyMinutesUsed: ctx.dailyMinutesUsed,
        monthlyMinutesUsed: ctx.monthlyMinutesUsed,
        dailyRequestsUsed: ctx.dailyRequestsUsed,
        monthlyRequestsUsed: ctx.monthlyRequestsUsed,
        quotaVerified: available,
        resetsNote: 'Open-source self-hosted/worker execution has no per-character billing; host CPU/GPU worker capacity caps apply.',
      },
      missingPrerequisites: missing.slice(0, 4),
      supportsSpeechGeneration: true,
      supportsNativeEmotionControl: false,
      supportsNativePitchControl: false,
      supportsNativeSpeedControl: false,
      notes: available
        ? 'Healthy Mithi v2 Flash worker detected (primary Bengali engine). Note: upstream Mithi accepts text/lang/voice only; pacing/pitch/emotion shaping uses punctuation and FFmpeg post-processing.'
        : 'Not ready: configure VOICE_MITHI_V2_FLASH_DIR locally or connect a verified CPU/GPU HTTP worker with Oomni/mithi-v2-flash loaded.',
    };
  }

  public async synthesizeSegment(req: VoiceSynthesizeSegmentRequest): Promise<VoiceSynthesizeSegmentResult> {
    const voiceUsed = this.mapVoiceId(req.segment.requestedVoiceId, req.segment.isNarrator);
    return synthesizeViaMithiWorker({
      providerId: 'mithi-v2-flash',
      modelName: this.modelName,
      localModelDirEnvKeys: ['VOICE_MITHI_V2_FLASH_DIR'],
      gpuManager: this.gpuManager,
      fetchImpl: this.fetchImpl,
      voiceUsed,
      req,
    });
  }
}

export class MithiTinyProvider implements VoiceSynthesisProvider {
  public readonly id: VoiceProviderId = 'mithi-tiny';
  public readonly displayName = 'Mithi Tiny (English Primary, Open-Source)';
  public readonly modelName = 'Oomni/mithi-tiny';
  public readonly license = {
    spdx: 'Apache-2.0',
    commercialUseAllowed: true,
    attributionRequired: false,
    notes: 'Apache License 2.0 (~13.2M params, ~9.9 MB safetensors, 24 kHz mono, primary English engine for Realistic Cinematic narration and dialogue; 11 languages including bn and en).',
  };
  public readonly requiresPaidCredits = false;
  public readonly freeTierOnly = true;
  public readonly supportedLanguages: SupportedVoiceLanguage[] = ['bn-BD', 'en-US'];
  public readonly executionModes: VoiceExecutionDevice[] = ['cpu', 'gpu'];
  public readonly voices = MITHI_TINY_VOICES;

  private readonly gpuManager: SmartCpuGpuManager;
  private readonly fetchImpl?: typeof fetch;

  constructor(options: { gpuManager: SmartCpuGpuManager; fetchImpl?: typeof fetch }) {
    this.gpuManager = options.gpuManager;
    this.fetchImpl = options.fetchImpl;
  }

  public mapVoiceId(requestedVoice: string, isNarrator: boolean): string {
    const v = requestedVoice.trim().toLowerCase();
    if (MITHI_TINY_VOICE_SET.has(v)) return v;
    if (v === 'kore' || v === 'zephyr' || v === 'ahana' || v === 'vaidehi' || v === 'malini' || v === 'jahnavi') {
      return 'charvi';
    }
    if (v === 'charon' || v === 'puck' || v === 'fenrir' || v === 'anirban' || v === 'nakul' || v === 'vasant' || v === 'siddhant') {
      return 'satvik';
    }
    return isNarrator ? 'satvik' : 'charvi';
  }

  public async getCapability(ctx: {
    dailyMinutesUsed: number;
    monthlyMinutesUsed: number;
    dailyRequestsUsed: number;
    monthlyRequestsUsed: number;
    dailyMinuteLimit: number;
    monthlyMinuteLimit: number;
    evaluationStatus: VoiceEvaluationStatus;
    qualityBenchmark: VoiceProviderCapability['qualityBenchmark'];
    workers: VoiceWorkerHealth[];
  }): Promise<VoiceProviderCapability> {
    const eligibleWorkers = ctx.workers.filter((w) => w.supportedProviders.includes('mithi-tiny'));
    const configured =
      Boolean((process.env.VOICE_MITHI_TINY_DIR ?? process.env.VOICE_MITHI_MODEL_DIR ?? '').trim()) ||
      eligibleWorkers.some((w) => w.configured);
    const available = eligibleWorkers.some((w) => w.available && w.healthy);
    const missing: string[] = [];
    if (!available) {
      for (const w of eligibleWorkers) {
        if (w.error) missing.push(`${w.workerId}: ${w.error}`);
      }
      if (missing.length === 0) {
        missing.push('No healthy worker reports mithi-tiny (set VOICE_MITHI_MODEL_DIR or connect a Kaggle/Colab worker loaded with Oomni/mithi-tiny).');
      }
    }

    return {
      providerId: this.id,
      displayName: this.displayName,
      modelName: this.modelName,
      license: this.license,
      configured,
      available,
      requiresPaidCredits: false,
      freeTierOnly: true,
      executionModes: ['cpu', 'gpu'],
      supportedLanguages: this.supportedLanguages,
      voices: this.voices,
      evaluationStatus: ctx.evaluationStatus,
      qualityBenchmark: ctx.qualityBenchmark,
      quota: {
        dailyMinuteLimit: ctx.dailyMinuteLimit,
        monthlyMinuteLimit: ctx.monthlyMinuteLimit,
        dailyRequestLimit: 0,
        monthlyRequestLimit: 0,
        dailyMinutesUsed: ctx.dailyMinutesUsed,
        monthlyMinutesUsed: ctx.monthlyMinutesUsed,
        dailyRequestsUsed: ctx.dailyRequestsUsed,
        monthlyRequestsUsed: ctx.monthlyRequestsUsed,
        quotaVerified: available,
        resetsNote: 'Open-source self-hosted/worker execution has no per-character billing; host CPU/GPU worker capacity caps apply.',
      },
      missingPrerequisites: missing.slice(0, 4),
      supportsSpeechGeneration: true,
      supportsNativeEmotionControl: false,
      supportsNativePitchControl: false,
      supportsNativeSpeedControl: false,
      notes: available
        ? 'Healthy Mithi Tiny worker detected (primary English engine). Note: upstream Mithi accepts text/lang/voice only; pacing/pitch/emotion shaping uses punctuation and FFmpeg post-processing.'
        : 'Not ready: install Python TTS deps + Oomni/mithi-tiny weights locally or connect a verified CPU/GPU HTTP worker.',
    };
  }

  public async synthesizeSegment(req: VoiceSynthesizeSegmentRequest): Promise<VoiceSynthesizeSegmentResult> {
    const voiceUsed = this.mapVoiceId(req.segment.requestedVoiceId, req.segment.isNarrator);
    return synthesizeViaMithiWorker({
      providerId: 'mithi-tiny',
      modelName: this.modelName,
      localModelDirEnvKeys: ['VOICE_MITHI_TINY_DIR', 'VOICE_MITHI_MODEL_DIR'],
      gpuManager: this.gpuManager,
      fetchImpl: this.fetchImpl,
      voiceUsed,
      req,
    });
  }
}

export class VoiceProviderRegistry {
  private readonly providers = new Map<VoiceProviderId, VoiceSynthesisProvider>();

  public register(provider: VoiceSynthesisProvider): void {
    if (provider.id === 'gemini-tts') {
      throw new Error('Gemini TTS is permanently disabled in FrameForge Mithi-only voice architecture.');
    }
    this.providers.set(provider.id, provider);
  }

  public get(id: VoiceProviderId): VoiceSynthesisProvider | undefined {
    if (id === 'gemini-tts') return undefined;
    return this.providers.get(id);
  }

  public list(): VoiceSynthesisProvider[] {
    return Array.from(this.providers.values());
  }
}
