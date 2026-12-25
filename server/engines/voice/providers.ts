import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  inspectWavBuffer,
  isTtsConfigured,
  synthesizeDialogueLine,
} from '../cartoon2d/audioEngine.ts';
import type { CharacterDesign, VoiceId } from '../cartoon2d/types.ts';
import {
  buildVoiceDirectionForLanguage,
  normalizeGeminiVoice,
  type SupportedVoiceLanguage,
} from '../voiceLanguage.ts';
import {
  getMithiScriptPath,
  getPythonBinaryPath,
  SmartCpuGpuManager,
  validateWorkerUrl,
} from './gpuManager.ts';
import {
  VoiceProviderError,
  type VoiceExecutionDevice,
  type VoiceOptionSpec,
  type VoiceProviderCapability,
  type VoiceProviderId,
  type VoiceSynthesisProvider,
  type VoiceSynthesizeSegmentRequest,
  type VoiceSynthesizeSegmentResult,
} from './types.ts';

const execFileAsync = promisify(execFile);

const MITHI_VOICES: VoiceOptionSpec[] = [
  { id: 'charvi', label: 'Charvi (Warm Female)', gender: 'female', languages: ['bn-BD', 'en-US'] },
  { id: 'satvik', label: 'Satvik (Clear Male)', gender: 'male', languages: ['bn-BD', 'en-US'] },
];

const GEMINI_VOICES: VoiceOptionSpec[] = [
  { id: 'Kore', label: 'Kore (Balanced Lead)', gender: 'female', languages: ['bn-BD', 'en-US'] },
  { id: 'Charon', label: 'Charon (Storyteller Narrator)', gender: 'male', languages: ['bn-BD', 'en-US'] },
  { id: 'Puck', label: 'Puck (Youthful / Expressive)', gender: 'male', languages: ['bn-BD', 'en-US'] },
  { id: 'Fenrir', label: 'Fenrir (Deep / Firm)', gender: 'male', languages: ['bn-BD', 'en-US'] },
  { id: 'Zephyr', label: 'Zephyr (Bright / Warm)', gender: 'female', languages: ['bn-BD', 'en-US'] },
];

function redactKey(msg: string): string {
  return msg.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]');
}

export class MithiTinyProvider implements VoiceSynthesisProvider {
  public readonly id: VoiceProviderId = 'mithi-tiny';
  public readonly displayName = 'Mithi Tiny (Open-Source CPU/GPU)';
  public readonly modelName = 'Oomni/mithi-tiny';
  public readonly license = {
    spdx: 'Apache-2.0',
    commercialUseAllowed: true,
    attributionRequired: false,
    notes: 'Apache License 2.0 (~13.2M params, ~9.9 MB safetensors, 24 kHz mono, 11 languages including bn and en).',
  };
  public readonly requiresPaidCredits = false;
  public readonly freeTierOnly = true;
  public readonly supportedLanguages: SupportedVoiceLanguage[] = ['bn-BD', 'en-US'];
  public readonly executionModes: VoiceExecutionDevice[] = ['cpu', 'gpu'];
  public readonly voices = MITHI_VOICES;

  private readonly gpuManager: SmartCpuGpuManager;
  private readonly fetchImpl?: typeof fetch;

  constructor(options: { gpuManager: SmartCpuGpuManager; fetchImpl?: typeof fetch }) {
    this.gpuManager = options.gpuManager;
    this.fetchImpl = options.fetchImpl;
  }

  public mapVoiceId(requestedVoice: string, isNarrator: boolean): string {
    const v = requestedVoice.trim().toLowerCase();
    if (v === 'charvi' || v === 'satvik') return v;
    if (v === 'kore' || v === 'zephyr') return 'charvi';
    if (v === 'charon' || v === 'puck' || v === 'fenrir') return 'satvik';
    return isNarrator ? 'satvik' : 'charvi';
  }

  public async getCapability(ctx: {
    dailyMinutesUsed: number;
    monthlyMinutesUsed: number;
    dailyRequestsUsed: number;
    monthlyRequestsUsed: number;
    dailyMinuteLimit: number;
    monthlyMinuteLimit: number;
    evaluationStatus: 'not_evaluated' | 'benchmark_pending' | 'ready' | 'failed';
    qualityBenchmark: VoiceProviderCapability['qualityBenchmark'];
    workers: VoiceProviderCapability['quota'] extends never ? never : import('./types.ts').VoiceWorkerHealth[];
  }): Promise<VoiceProviderCapability> {
    const eligibleWorkers = ctx.workers.filter((w) => w.supportedProviders.includes('mithi-tiny'));
    const configured = eligibleWorkers.some((w) => w.configured);
    const available = eligibleWorkers.some((w) => w.available && w.healthy);
    const missing: string[] = [];
    if (!available) {
      for (const w of eligibleWorkers) {
        if (w.error) missing.push(`${w.workerId}: ${w.error}`);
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
      notes: available
        ? 'Healthy Mithi Tiny worker detected. Quality evaluation reflects recorded real samples and listening checks.'
        : 'Not ready: install Python TTS deps + Oomni/mithi-tiny weights locally or connect a verified CPU/GPU HTTP worker.',
    };
  }

  public async synthesizeSegment(req: VoiceSynthesizeSegmentRequest): Promise<VoiceSynthesizeSegmentResult> {
    const { segment, worker, preferredDevice } = req;
    if (segment.language !== 'bn-BD' && segment.language !== 'en-US') {
      throw new VoiceProviderError(
        `Unsupported language '${String(segment.language)}' for FrameForge Mithi Tiny worker (supported: bn-BD, en-US).`,
        { code: 'SYNTHESIS_FAILED', recoverableWithFallback: false },
      );
    }
    const voiceUsed = this.mapVoiceId(segment.requestedVoiceId, segment.isNarrator);
    const langCode = segment.language === 'bn-BD' ? 'bn' : 'en';

    if (worker && worker.type !== 'local_cpu') {
      const cfg = this.gpuManager
        .getConfiguredRemoteWorkers()
        .find((c) => c.workerId === worker.workerId);
      if (!cfg || !cfg.url || !cfg.token) {
        throw new VoiceProviderError(`Remote worker ${worker.workerId} credentials unavailable.`, {
          code: 'NOT_CONFIGURED',
          recoverableWithFallback: true,
        });
      }
      const validated = validateWorkerUrl(cfg.url);
      if (!validated.ok) {
        throw new VoiceProviderError(validated.error, {
          code: 'WORKER_UNHEALTHY',
          recoverableWithFallback: true,
        });
      }

      const fetchFn = this.fetchImpl ?? fetch;
      const endpoint = `${validated.url.toString().replace(/\/+$/, '')}/synthesize`;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      try {
        const started = Date.now();
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            text: segment.text,
            lang: langCode,
            voice: voiceUsed,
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
          throw new VoiceProviderError(msg, {
            code: res.status >= 500 || res.status === 429 ? 'WORKER_UNHEALTHY' : 'SYNTHESIS_FAILED',
            transient: res.status >= 500 || res.status === 429,
            recoverableWithFallback: true,
          });
        }

        const wavBuffer = Buffer.from(payload.audioBase64, 'base64');
        const wavMetrics = inspectWavBuffer(wavBuffer);
        if (wavMetrics.durationSeconds <= 0.05 || (wavMetrics.rmsAmplitude <= 0.0005 && wavMetrics.peakAmplitude <= 0.002)) {
          throw new VoiceProviderError('Worker returned empty or silent WAV audio.', {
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
          providerId: this.id,
          modelUsed: this.modelName,
          voiceUsed,
          executionDevice:
            payload.deviceUsed === 'cuda' || payload.deviceUsed === 'gpu' ? 'gpu' : worker.device,
          workerId: worker.workerId,
          metadata: { workerType: worker.type },
        };
      } catch (err) {
        if (err instanceof VoiceProviderError) throw err;
        throw new VoiceProviderError(
          err instanceof Error ? err.message : `Remote Mithi worker ${worker.workerId} unreachable.`,
          {
            code: 'WORKER_UNHEALTHY',
            transient: true,
            recoverableWithFallback: true,
          },
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    // Local CPU subprocess path.
    const modelDir = (process.env.VOICE_MITHI_MODEL_DIR ?? '').trim();
    const scriptPath = getMithiScriptPath();
    if (!modelDir || !fs.existsSync(scriptPath)) {
      throw new VoiceProviderError(
        'Mithi Tiny local model weights (VOICE_MITHI_MODEL_DIR) or Python worker script not configured.',
        {
          code: 'NOT_CONFIGURED',
          recoverableWithFallback: true,
        },
      );
    }

    const tmpOut = path.join(
      os.tmpdir(),
      `ff_mithi_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.wav`,
    );
    try {
      const started = Date.now();
      const { stdout } = await execFileAsync(
        getPythonBinaryPath(),
        [
          scriptPath,
          '--model-dir',
          modelDir,
          '--device',
          'cpu',
          '--lang',
          langCode,
          '--voice',
          voiceUsed,
          '--text',
          segment.text,
          '--output',
          tmpOut,
          '--json',
        ],
        { timeout: 60_000, maxBuffer: 1024 * 1024 },
      );

      if (!fs.existsSync(tmpOut)) {
        throw new VoiceProviderError('Local Mithi worker did not produce an output WAV file.', {
          code: 'SYNTHESIS_FAILED',
          recoverableWithFallback: true,
        });
      }
      const wavBuffer = fs.readFileSync(tmpOut);
      const metrics = inspectWavBuffer(wavBuffer);
      if (metrics.durationSeconds <= 0.05 || (metrics.rmsAmplitude <= 0.0005 && metrics.peakAmplitude <= 0.002)) {
        throw new VoiceProviderError('Local Mithi worker generated empty or silent WAV audio.', {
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
        providerId: this.id,
        modelUsed: this.modelName,
        voiceUsed,
        executionDevice: 'cpu',
        workerId: 'local-cpu-worker',
      };
    } catch (err) {
      if (err instanceof VoiceProviderError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new VoiceProviderError(`Local Mithi Tiny CPU error: ${msg}`, {
        code: 'DEPENDENCIES_MISSING',
        recoverableWithFallback: true,
      });
    } finally {
      if (fs.existsSync(tmpOut)) {
        fs.unlinkSync(tmpOut);
      }
    }
  }
}

export class GeminiTtsProvider implements VoiceSynthesisProvider {
  public readonly id: VoiceProviderId = 'gemini-tts';
  public readonly displayName = 'Gemini TTS (Optional Free-Tier)';
  public readonly modelName = 'gemini-3.8-flash-lite-tts / gemini-3.8-flash-tts';
  public readonly license = {
    spdx: 'Proprietary-API-Free-Tier',
    commercialUseAllowed: true,
    attributionRequired: false,
    notes: 'Optional cloud API provider. Free-tier RPD/RPM limits apply and must never silently switch to paid billing.',
  };
  public readonly requiresPaidCredits = false;
  public readonly freeTierOnly = true;
  public readonly supportedLanguages: SupportedVoiceLanguage[] = ['bn-BD', 'en-US'];
  public readonly executionModes: VoiceExecutionDevice[] = ['cpu'];
  public readonly voices = GEMINI_VOICES;

  private readonly customSynthesizer?: typeof synthesizeDialogueLine;

  constructor(options: { synthesizer?: typeof synthesizeDialogueLine } = {}) {
    this.customSynthesizer = options.synthesizer;
  }

  public mapVoiceId(requestedVoice: string, isNarrator: boolean): VoiceId {
    return normalizeGeminiVoice(requestedVoice, isNarrator ? 'Charon' : 'Kore');
  }

  public async getCapability(ctx: {
    dailyMinutesUsed: number;
    monthlyMinutesUsed: number;
    dailyRequestsUsed: number;
    monthlyRequestsUsed: number;
    dailyMinuteLimit: number;
    monthlyMinuteLimit: number;
    evaluationStatus: 'not_evaluated' | 'benchmark_pending' | 'ready' | 'failed';
    qualityBenchmark: VoiceProviderCapability['qualityBenchmark'];
  }): Promise<VoiceProviderCapability> {
    const configured = Boolean(this.customSynthesizer) || isTtsConfigured();
    return {
      providerId: this.id,
      displayName: this.displayName,
      modelName: this.modelName,
      license: this.license,
      configured,
      available: configured,
      requiresPaidCredits: false,
      freeTierOnly: true,
      executionModes: ['cpu'],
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
        quotaVerified: false,
        resetsNote:
          'Google Gemini API free tier is subject to account RPM/RPD quotas. Verify your AI Studio limits before large batch runs.',
      },
      missingPrerequisites: configured ? [] : ['GEMINI_API_KEY not configured (optional provider).'],
      notes: configured
        ? 'Optional Gemini TTS provider configured; strictly bounded by configured free caps.'
        : 'Optional provider not configured (GEMINI_API_KEY unset). Not required when Mithi Tiny CPU/GPU worker is active.',
    };
  }

  public async synthesizeSegment(req: VoiceSynthesizeSegmentRequest): Promise<VoiceSynthesizeSegmentResult> {
    const synthFn = this.customSynthesizer ?? synthesizeDialogueLine;
    if (!this.customSynthesizer && !isTtsConfigured()) {
      throw new VoiceProviderError('GEMINI_API_KEY is not configured for optional Gemini TTS.', {
        code: 'NOT_CONFIGURED',
        recoverableWithFallback: true,
      });
    }

    const { segment } = req;
    const voiceId = this.mapVoiceId(segment.requestedVoiceId, segment.isNarrator);
    const direction = buildVoiceDirectionForLanguage({
      text: segment.text,
      language: segment.language,
      speakerId: segment.speakerId,
      speakerVoiceId: voiceId,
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
      description: 'FrameForge voice character',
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
      rigVersion: 'voice-automation',
    };

    const started = Date.now();
    try {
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
          language: direction.language,
          deliveryStyle: direction.style,
        },
      );
      const isRiffWav =
        res.wavBuffer.length >= 44 && res.wavBuffer.subarray(0, 4).toString('ascii') === 'RIFF';
      const metrics = inspectWavBuffer(res.wavBuffer);
      const allowMockNonRiff =
        Boolean(this.customSynthesizer) && !isRiffWav && res.durationSeconds > 0;
      if (!allowMockNonRiff && (metrics.durationSeconds <= 0.05 || (metrics.rmsAmplitude <= 0.0005 && metrics.peakAmplitude <= 0.002))) {
        throw new VoiceProviderError('Gemini TTS returned invalid or silent WAV buffer.', {
          code: 'INVALID_AUDIO',
          recoverableWithFallback: true,
        });
      }
      return {
        wavBuffer: res.wavBuffer,
        sampleRate: metrics.sampleRate > 0 ? metrics.sampleRate : 24000,
        channels: metrics.channels > 0 ? metrics.channels : 1,
        durationSeconds: metrics.durationSeconds > 0 ? metrics.durationSeconds : res.durationSeconds,
        elapsedMs: Math.max(1, Date.now() - started),
        providerId: this.id,
        modelUsed: res.modelUsed,
        voiceUsed: direction.voiceId,
        executionDevice: 'cpu',
        workerId: 'gemini-cloud-free-tier',
      };
    } catch (err) {
      if (err instanceof VoiceProviderError) throw err;
      const msg = redactKey(err instanceof Error ? err.message : String(err));
      const isQuota = /\b(429|quota|rate|resource_exhausted)\b/i.test(msg);
      const isTransient = /\b(500|502|503|504|ETIMEDOUT|ECONNRESET|timeout)\b/i.test(msg);
      throw new VoiceProviderError(msg, {
        code: isQuota ? 'QUOTA_EXHAUSTED' : isTransient ? 'TRANSIENT_FAILURE' : 'SYNTHESIS_FAILED',
        transient: isTransient && !isQuota,
        recoverableWithFallback: true,
      });
    }
  }
}

export class VoiceProviderRegistry {
  private readonly providers = new Map<VoiceProviderId, VoiceSynthesisProvider>();

  public register(provider: VoiceSynthesisProvider): void {
    this.providers.set(provider.id, provider);
  }

  public get(id: VoiceProviderId): VoiceSynthesisProvider | undefined {
    return this.providers.get(id);
  }

  public list(): VoiceSynthesisProvider[] {
    return Array.from(this.providers.values());
  }
}
