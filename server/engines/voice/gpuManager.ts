import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import type { SupportedVoiceLanguage } from '../voiceLanguage.ts';
import { MITHI_HEALTH_CHECK_TIMEOUT_MS } from './voiceFallbackDiagnostics.ts';
import type {
  GpuManagerDecision,
  VoiceAutomationSettings,
  VoiceExecutionDevice,
  VoiceProviderCapability,
  VoiceProviderId,
  VoiceWorkerHealth,
} from './types.ts';

const execFileAsync = promisify(execFile);

export interface ConfiguredWorkerEndpoint {
  workerId: string;
  type: VoiceWorkerHealth['type'];
  displayName: string;
  device: VoiceExecutionDevice;
  url: string | null;
  token: string | null;
  lifecycleNote: string;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (!lower) return true;
  if (lower === 'localhost' || lower === '::1' || lower.endsWith('.local')) return true;
  const ipVer = net.isIP(lower);
  if (ipVer === 4) {
    const [a, b] = lower.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  if (ipVer === 6) {
    if (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

export function validateWorkerUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return { ok: false, error: 'Empty worker URL.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Malformed worker URL.' };
  }
  const allowLocal = (process.env.VOICE_ALLOW_LOCALHOST_WORKERS ?? '').trim().toLowerCase() === 'true';
  if (parsed.protocol !== 'https:' && !(allowLocal && parsed.protocol === 'http:')) {
    return {
      ok: false,
      error: 'Worker URL must use HTTPS (unless VOICE_ALLOW_LOCALHOST_WORKERS=true in local dev/test).',
    };
  }
  if (!allowLocal && isPrivateOrLoopbackHost(parsed.hostname)) {
    return {
      ok: false,
      error: 'Private/loopback worker hosts are blocked by SSRF protection.',
    };
  }
  return { ok: true, url: parsed };
}

export function getPythonBinaryPath(): string {
  const envBin = (process.env.VOICE_PYTHON_BIN ?? '').trim();
  if (envBin) return envBin;
  return 'python3';
}

export function getMithiScriptPath(): string {
  return path.resolve(process.cwd(), 'scripts', 'voice', 'mithi_worker.py');
}

function normalizeModelLanguages(raw: unknown): SupportedVoiceLanguage[] {
  if (!Array.isArray(raw)) return ['bn-BD', 'en-US'];
  const out = new Set<SupportedVoiceLanguage>();
  for (const item of raw) {
    const val = String(item).trim().toLowerCase();
    if (val === 'bn' || val === 'bn-bd') out.add('bn-BD');
    if (val === 'en' || val === 'en-us') out.add('en-US');
  }
  return out.size > 0 ? Array.from(out) : [];
}

function parseModelStatuses(
  rawModels: unknown,
): {
  modelStatuses?: VoiceWorkerHealth['modelStatuses'];
  supportedProviders?: VoiceProviderId[];
  supportedLanguagesByProvider?: Record<string, SupportedVoiceLanguage[]>;
} {
  if (!rawModels || typeof rawModels !== 'object') return {};
  const modelStatuses: NonNullable<VoiceWorkerHealth['modelStatuses']> = {};
  const supportedProviders: VoiceProviderId[] = [];
  const supportedLanguagesByProvider: Record<string, SupportedVoiceLanguage[]> = {};

  for (const [id, info] of Object.entries(rawModels as Record<string, unknown>)) {
    if (!info || typeof info !== 'object') continue;
    const obj = info as Record<string, unknown>;
    const ok = obj.ok === true;
    const loaded = obj.modelLoaded === true;
    const missingFiles = Array.isArray(obj.missingModelFiles)
      ? obj.missingModelFiles.map(String)
      : [];
    const modelRepo = typeof obj.modelRepo === 'string' ? obj.modelRepo : id;
    modelStatuses[id] = { available: ok, loaded, modelRepo, missingFiles };
    if (ok) {
      supportedProviders.push(id as VoiceProviderId);
    }
    supportedLanguagesByProvider[id] = normalizeModelLanguages(obj.supportedLanguages);
  }
  return { modelStatuses, supportedProviders, supportedLanguagesByProvider };
}

export async function probeLocalMithiCpuEnvironment(): Promise<{
  available: boolean;
  healthy: boolean;
  device: VoiceExecutionDevice;
  gpuName: string | null;
  vramMb: number | null;
  supportedProviders: VoiceProviderId[];
  supportedLanguagesByProvider?: Record<string, SupportedVoiceLanguage[]>;
  modelStatuses?: VoiceWorkerHealth['modelStatuses'];
  missingPrerequisites: string[];
  error: string | null;
}> {
  const scriptPath = getMithiScriptPath();
  if (!fs.existsSync(scriptPath)) {
    return {
      available: false,
      healthy: false,
      device: 'cpu',
      gpuName: null,
      vramMb: null,
      supportedProviders: [],
      missingPrerequisites: ['scripts/voice/mithi_worker.py'],
      error: 'Local Mithi worker script is missing.',
    };
  }

  const flashDir = (process.env.VOICE_MITHI_V2_FLASH_DIR ?? '').trim();
  const tinyDir = (process.env.VOICE_MITHI_TINY_DIR ?? process.env.VOICE_MITHI_MODEL_DIR ?? '').trim();
  const args = [scriptPath, '--check-only', '--model', 'all', '--device', 'cpu'];
  if (flashDir) args.push('--flash-model-dir', flashDir);
  if (tinyDir) args.push('--tiny-model-dir', tinyDir);

  const buildFromParsed = (parsed: Record<string, unknown>) => {
    const missing: string[] = [];
    if (Array.isArray(parsed.missingDependencies)) {
      for (const dep of parsed.missingDependencies) missing.push(`python:${String(dep)}`);
    }
    const modelsParsed = parseModelStatuses(parsed.models);
    const readyProviders = Array.isArray(parsed.supportedProviders)
      ? (parsed.supportedProviders as VoiceProviderId[])
      : modelsParsed.supportedProviders ?? [];

    if (modelsParsed.modelStatuses) {
      for (const [mid, st] of Object.entries(modelsParsed.modelStatuses)) {
        if (!st.available) {
          const envHint = mid === 'mithi-v2-flash' ? 'VOICE_MITHI_V2_FLASH_DIR' : 'VOICE_MITHI_MODEL_DIR';
          const hasDir = mid === 'mithi-v2-flash' ? Boolean(flashDir) : Boolean(tinyDir);
          missing.push(
            hasDir
              ? `${mid}:model_files(${st.missingFiles.join(',')})`
              : `${envHint} (${st.modelRepo} weights)`,
          );
        }
      }
    } else if (!parsed.modelFilesPresent) {
      missing.push(
        tinyDir
          ? `model_files(${(Array.isArray(parsed.missingModelFiles) ? parsed.missingModelFiles : []).join(',')})`
          : 'VOICE_MITHI_MODEL_DIR (Oomni/mithi-tiny weights)',
      );
    }

    const ok = Boolean(parsed.ok) && readyProviders.length > 0;
    return {
      available: ok,
      healthy: ok,
      device: 'cpu' as const,
      gpuName: typeof parsed.gpuName === 'string' ? parsed.gpuName : null,
      vramMb: typeof parsed.vramMb === 'number' ? parsed.vramMb : null,
      supportedProviders: readyProviders,
      supportedLanguagesByProvider: modelsParsed.supportedLanguagesByProvider,
      modelStatuses: modelsParsed.modelStatuses,
      missingPrerequisites: missing,
      error: ok ? null : `Local Mithi CPU prerequisites incomplete (${missing.join(', ')})`,
    };
  };

  try {
    const { stdout } = await execFileAsync(getPythonBinaryPath(), args, {
      timeout: MITHI_HEALTH_CHECK_TIMEOUT_MS,
      maxBuffer: 512 * 1024,
    });
    return buildFromParsed(JSON.parse(stdout) as Record<string, unknown>);
  } catch (err: unknown) {
    const maybeErr = err as { stdout?: string; message?: string };
    if (maybeErr?.stdout) {
      try {
        return buildFromParsed(JSON.parse(maybeErr.stdout) as Record<string, unknown>);
      } catch {
        // fall through
      }
    }
    return {
      available: false,
      healthy: false,
      device: 'cpu',
      gpuName: null,
      vramMb: null,
      supportedProviders: [],
      missingPrerequisites: ['python3/mithi_worker_check'],
      error: maybeErr?.message ?? 'Failed to probe local Python Mithi environment.',
    };
  }
}

export class SmartCpuGpuManager {
  private cachedWorkers: VoiceWorkerHealth[] = [];
  private readonly workerCooldowns = new Map<string, { untilMs: number; reason: string }>();
  private readonly customFetch?: typeof fetch;
  private readonly customLocalProbe?: typeof probeLocalMithiCpuEnvironment;
  private readonly healthTimeoutMs: number;

  constructor(options: {
    fetchImpl?: typeof fetch;
    localProbe?: typeof probeLocalMithiCpuEnvironment;
    healthTimeoutMs?: number;
  } = {}) {
    this.customFetch = options.fetchImpl;
    this.customLocalProbe = options.localProbe;
    this.healthTimeoutMs = Math.max(200, options.healthTimeoutMs ?? MITHI_HEALTH_CHECK_TIMEOUT_MS);
  }

  public getConfiguredRemoteWorkers(): ConfiguredWorkerEndpoint[] {
    return [
      {
        workerId: 'http-cpu-worker',
        type: 'http_cpu',
        displayName: 'External CPU Voice Worker',
        device: 'cpu',
        url: (process.env.VOICE_CPU_WORKER_URL ?? '').trim() || null,
        token: (process.env.VOICE_CPU_WORKER_TOKEN ?? process.env.VOICE_WORKER_TOKEN ?? '').trim() || null,
        lifecycleNote: 'Optional persistent HTTP CPU worker running scripts/voice/mithi_worker.py --serve.',
      },
      {
        workerId: 'kaggle-gpu-worker',
        type: 'kaggle_gpu_notebook',
        displayName: 'Kaggle GPU Notebook Worker (Temporary)',
        device: 'gpu',
        url: (process.env.VOICE_KAGGLE_WORKER_URL ?? '').trim() || null,
        token: (process.env.VOICE_KAGGLE_WORKER_TOKEN ?? process.env.VOICE_WORKER_TOKEN ?? '').trim() || null,
        lifecycleNote:
          'Temporary user-started Kaggle notebook worker via authenticated HTTPS tunnel serving Mithi v2 Flash (bn-BD) and Mithi Tiny (en-US).',
      },
      {
        workerId: 'colab-gpu-worker',
        type: 'colab_gpu_notebook',
        displayName: 'Google Colab GPU Notebook Worker (Temporary)',
        device: 'gpu',
        url: (process.env.VOICE_COLAB_WORKER_URL ?? '').trim() || null,
        token: (process.env.VOICE_COLAB_WORKER_TOKEN ?? process.env.VOICE_WORKER_TOKEN ?? '').trim() || null,
        lifecycleNote:
          'Temporary user-started Google Colab GPU worker via authenticated HTTPS tunnel serving Mithi v2 Flash (bn-BD) and Mithi Tiny (en-US).',
      },
    ];
  }

  private async probeRemoteWorker(cfg: ConfiguredWorkerEndpoint): Promise<VoiceWorkerHealth> {
    const now = new Date().toISOString();
    const defaultSupported: VoiceProviderId[] = ['mithi-v2-flash', 'mithi-tiny'];
    if (!cfg.url) {
      return {
        workerId: cfg.workerId,
        type: cfg.type,
        displayName: cfg.displayName,
        device: cfg.device,
        configured: false,
        available: false,
        healthy: false,
        endpointHost: null,
        gpuName: null,
        vramMb: null,
        freeQuotaRemainingMinutes: null,
        supportedProviders: defaultSupported,
        lastCheckedAt: now,
        error: 'Not configured (worker endpoint URL not set).',
        lifecycleNote: cfg.lifecycleNote,
      };
    }

    const validated = validateWorkerUrl(cfg.url);
    if (!validated.ok) {
      return {
        workerId: cfg.workerId,
        type: cfg.type,
        displayName: cfg.displayName,
        device: cfg.device,
        configured: false,
        available: false,
        healthy: false,
        endpointHost: null,
        gpuName: null,
        vramMb: null,
        freeQuotaRemainingMinutes: null,
        supportedProviders: defaultSupported,
        lastCheckedAt: now,
        error: validated.error,
        lifecycleNote: cfg.lifecycleNote,
      };
    }

    if (!cfg.token) {
      return {
        workerId: cfg.workerId,
        type: cfg.type,
        displayName: cfg.displayName,
        device: cfg.device,
        configured: false,
        available: false,
        healthy: false,
        endpointHost: validated.url.host,
        gpuName: null,
        vramMb: null,
        freeQuotaRemainingMinutes: null,
        supportedProviders: defaultSupported,
        lastCheckedAt: now,
        error: 'Worker Bearer token is missing.',
        lifecycleNote: cfg.lifecycleNote,
      };
    }

    const fetchFn = this.customFetch ?? fetch;
    const healthUrl = `${validated.url.toString().replace(/\/+$/, '')}/health`;
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error(`Mithi health check timed out after ${this.healthTimeoutMs}ms`)),
      this.healthTimeoutMs,
    );
    try {
      const res = await fetchFn(healthUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const modelsParsed = parseModelStatuses(body.models);
      const rawModels =
        body.models && typeof body.models === 'object'
          ? (body.models as Record<string, Record<string, unknown>>)
          : null;

      let reportedProviders: VoiceProviderId[];
      if (Array.isArray(body.supportedProviders)) {
        reportedProviders = body.supportedProviders
          .map((p) => String(p))
          .filter((p) => p !== 'gemini-tts') as VoiceProviderId[];
      } else if (modelsParsed.supportedProviders) {
        reportedProviders = modelsParsed.supportedProviders;
      } else if (typeof body.provider === 'string' && body.provider !== 'gemini-tts') {
        reportedProviders = [body.provider as VoiceProviderId];
      } else {
        reportedProviders = ['mithi-tiny'];
      }

      if (rawModels) {
        reportedProviders = reportedProviders.filter((id) => {
          const info = rawModels[id];
          if (!info || typeof info !== 'object') return true;
          if (info.modelLoaded === false) return false;
          if (info.ok === false) return false;
          return true;
        });
      }

      const modelLoadedOk = body.modelLoaded !== false;
      const ok = res.ok && body.ok === true && modelLoadedOk && reportedProviders.length > 0;

      const perModelErrorSummary = rawModels
        ? Object.entries(rawModels)
            .map(([id, info]) => {
              if (!info || typeof info !== 'object') return null;
              const detail =
                typeof info.loadError === 'string' && info.loadError.trim()
                  ? info.loadError.trim()
                  : typeof info.modelDirError === 'string' && info.modelDirError.trim()
                    ? info.modelDirError.trim()
                    : null;
              return detail ? `${id}: ${detail}` : null;
            })
            .filter((v): v is string => Boolean(v))
            .join('; ')
        : '';

      const rawError = ok
        ? null
        : typeof body.error === 'string' && body.error.trim()
          ? body.error.trim()
          : typeof body.loadError === 'string' && body.loadError.trim()
            ? body.loadError.trim()
            : perModelErrorSummary
              ? perModelErrorSummary
              : !modelLoadedOk
                ? 'Worker responded HTTP 200 but reported modelLoaded=false.'
                : res.ok && body.ok === true && reportedProviders.length === 0
                  ? 'Worker responded HTTP 200 but no Mithi models are loaded and healthy.'
                  : `Health check returned HTTP ${res.status}`;

      return {
        workerId: cfg.workerId,
        type: cfg.type,
        displayName: cfg.displayName,
        device: body.cudaAvailable ? 'gpu' : cfg.device,
        configured: true,
        available: ok,
        healthy: ok,
        endpointHost: validated.url.host,
        gpuName: typeof body.gpuName === 'string' ? body.gpuName : null,
        vramMb: typeof body.vramMb === 'number' ? body.vramMb : null,
        freeQuotaRemainingMinutes:
          typeof body.freeQuotaRemainingMinutes === 'number' ? body.freeQuotaRemainingMinutes : null,
        supportedProviders: reportedProviders,
        supportedLanguagesByProvider: modelsParsed.supportedLanguagesByProvider,
        modelStatuses: modelsParsed.modelStatuses,
        lastCheckedAt: now,
        error: rawError ? rawError.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]') : null,
        lifecycleNote: cfg.lifecycleNote,
      };
    } catch (err) {
      return {
        workerId: cfg.workerId,
        type: cfg.type,
        displayName: cfg.displayName,
        device: cfg.device,
        configured: true,
        available: false,
        healthy: false,
        endpointHost: validated.url.host,
        gpuName: null,
        vramMb: null,
        freeQuotaRemainingMinutes: null,
        supportedProviders: defaultSupported,
        lastCheckedAt: now,
        error: err instanceof Error ? err.message : 'Worker health probe failed.',
        lifecycleNote: cfg.lifecycleNote,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  public async probeAllWorkers(): Promise<VoiceWorkerHealth[]> {
    const localProbeFn = this.customLocalProbe ?? probeLocalMithiCpuEnvironment;
    const local = await localProbeFn();
    const hasLocalConfig =
      Boolean((process.env.VOICE_MITHI_V2_FLASH_DIR ?? '').trim()) ||
      Boolean((process.env.VOICE_MITHI_TINY_DIR ?? process.env.VOICE_MITHI_MODEL_DIR ?? '').trim()) ||
      local.available;

    const localSupported: VoiceProviderId[] =
      local.supportedProviders && local.supportedProviders.length > 0
        ? local.supportedProviders
        : local.available
          ? ['mithi-tiny']
          : ['mithi-v2-flash', 'mithi-tiny'];

    const localWorker: VoiceWorkerHealth = {
      workerId: 'local-cpu-worker',
      type: 'local_cpu',
      displayName: 'Local Host CPU (Python Worker)',
      device: 'cpu',
      configured: hasLocalConfig,
      available: local.available,
      healthy: local.healthy,
      endpointHost: 'local-subprocess',
      gpuName: local.gpuName,
      vramMb: local.vramMb,
      freeQuotaRemainingMinutes: null,
      supportedProviders: localSupported,
      supportedLanguagesByProvider: local.supportedLanguagesByProvider,
      modelStatuses: local.modelStatuses,
      lastCheckedAt: new Date().toISOString(),
      error: local.error,
      lifecycleNote: 'Runs Oomni/mithi-v2-flash (bn-BD) and Oomni/mithi-tiny (en-US) on local CPU when Python dependencies and model weights are present.',
    };

    const remotes = await Promise.all(
      this.getConfiguredRemoteWorkers().map((cfg) => this.probeRemoteWorker(cfg)),
    );

    this.cachedWorkers = [localWorker, ...remotes];
    return this.cachedWorkers;
  }

  public getLastKnownWorkers(): VoiceWorkerHealth[] {
    return this.cachedWorkers;
  }

  public markWorkerUnhealthy(workerId: string, reason: string): void {
    this.cachedWorkers = this.cachedWorkers.map((w) =>
      w.workerId === workerId
        ? { ...w, healthy: false, available: false, error: reason, lastCheckedAt: new Date().toISOString() }
        : w,
    );
  }

  public markWorkerCooldown(workerId: string, reason: string, cooldownMs = 30_000): void {
    this.workerCooldowns.set(workerId, {
      untilMs: Date.now() + Math.max(100, cooldownMs),
      reason,
    });
  }

  public clearWorkerCooldown(workerId: string): void {
    this.workerCooldowns.delete(workerId);
  }

  public getWorkerCooldown(workerId: string): { untilMs: number; reason: string } | null {
    const entry = this.workerCooldowns.get(workerId);
    if (!entry) return null;
    if (Date.now() >= entry.untilMs) {
      this.workerCooldowns.delete(workerId);
      return null;
    }
    return entry;
  }

  private workerSupportsLanguage(
    worker: VoiceWorkerHealth,
    providerId: VoiceProviderId,
    language: SupportedVoiceLanguage,
  ): boolean {
    if (!worker.supportedProviders.includes(providerId)) return false;
    const perProviderLangs = worker.supportedLanguagesByProvider?.[providerId];
    if (Array.isArray(perProviderLangs)) {
      return perProviderLangs.includes(language);
    }
    return true;
  }

  public selectExecutionPlan(input: {
    settings: VoiceAutomationSettings;
    capabilities: VoiceProviderCapability[];
    workers: VoiceWorkerHealth[];
    language?: SupportedVoiceLanguage;
    requestedProvider?: 'auto' | VoiceProviderId;
    estimatedAudioSeconds: number;
    quotaRemainingDailyMinutes: number;
    quotaRemainingMonthlyMinutes: number;
    excludedWorkerIds?: Set<string>;
    excludedProviderIds?: Set<VoiceProviderId>;
  }): GpuManagerDecision {
    const { settings, capabilities, workers, excludedWorkerIds, excludedProviderIds } = input;
    const language: SupportedVoiceLanguage = input.language ?? 'en-US';
    const requested = input.requestedProvider ?? settings.preferredProvider;

    // Hard block Gemini TTS in the Mithi-only voice architecture.
    if (requested === 'gemini-tts') {
      return {
        eligible: false,
        chosenProviderId: null,
        chosenWorker: null,
        executionDevice: null,
        fallbackCandidates: [],
        pauseReason:
          'Gemini TTS is permanently disabled in FrameForge Mithi-only voice architecture. Use mithi-v2-flash (Bengali primary), mithi-tiny (English primary), or auto.',
        explanation: 'Requested provider gemini-tts is blocked by Mithi-only voice policy.',
      };
    }

    // Zero paid / zero Gemini silent fallback rule.
    const eligibleProviders = capabilities.filter(
      (c) =>
        c.providerId !== 'gemini-tts' &&
        !c.requiresPaidCredits &&
        c.freeTierOnly &&
        c.supportedLanguages.includes(language) &&
        !excludedProviderIds?.has(c.providerId),
    );

    if (settings.dailyFreeMinuteCap > 0 && input.quotaRemainingDailyMinutes <= 0) {
      return {
        eligible: false,
        chosenProviderId: null,
        chosenWorker: null,
        executionDevice: null,
        fallbackCandidates: [],
        pauseReason: 'Configured daily free voice minute cap reached; pausing job cleanly without paid fallback.',
        explanation: 'Daily free quota cap exhausted.',
      };
    }
    if (settings.monthlyFreeMinuteCap > 0 && input.quotaRemainingMonthlyMinutes <= 0) {
      return {
        eligible: false,
        chosenProviderId: null,
        chosenWorker: null,
        executionDevice: null,
        fallbackCandidates: [],
        pauseReason: 'Configured monthly free voice minute cap reached; pausing job cleanly without paid fallback.',
        explanation: 'Monthly free quota cap exhausted.',
      };
    }

    const estimatedMinutes = Math.max(0.01, (input.estimatedAudioSeconds || 0) / 60);
    const healthyWorkers = workers.filter(
      (w) =>
        w.healthy &&
        w.available &&
        !excludedWorkerIds?.has(w.workerId) &&
        !this.getWorkerCooldown(w.workerId),
    );
    const healthyCpuWorkers = healthyWorkers.filter((w) => w.device === 'cpu');
    const healthyGpuWorkers = healthyWorkers.filter(
      (w) =>
        w.device === 'gpu' &&
        (w.freeQuotaRemainingMinutes === null || w.freeQuotaRemainingMinutes >= Math.max(0.25, estimatedMinutes)),
    );

    // Language-strict model priority:
    // - bn-BD (2D Cartoon default): primary mithi-v2-flash, fallback mithi-tiny (only if bn-BD supported & allowed)
    // - en-US (Realistic Cinematic default): primary mithi-tiny, fallback mithi-v2-flash (only if en-US supported & allowed)
    const primaryId: VoiceProviderId = language === 'bn-BD' ? 'mithi-v2-flash' : 'mithi-tiny';
    const secondaryId: VoiceProviderId = language === 'bn-BD' ? 'mithi-tiny' : 'mithi-v2-flash';

    const primaryCap = eligibleProviders.find((p) => p.providerId === primaryId);
    const secondaryCap = eligibleProviders.find((p) => p.providerId === secondaryId);
    const customProviders = eligibleProviders.filter(
      (p) => p.providerId !== 'mithi-v2-flash' && p.providerId !== 'mithi-tiny',
    );
    const allowCrossModel = settings.allowCrossModelMithiFallback !== false;

    const candidateProviders: VoiceProviderCapability[] = [];
    if (requested !== 'auto') {
      const exact = eligibleProviders.find((p) => p.providerId === requested);
      if (exact) candidateProviders.push(exact);
      if (allowCrossModel) {
        for (const extra of [primaryCap, secondaryCap, ...customProviders]) {
          if (extra && !candidateProviders.some((c) => c.providerId === extra.providerId)) {
            candidateProviders.push(extra);
          }
        }
      }
    } else {
      if (primaryCap) candidateProviders.push(primaryCap);
      candidateProviders.push(...customProviders);
      if (allowCrossModel && secondaryCap) candidateProviders.push(secondaryCap);
    }

    const planCandidates: Array<{
      providerId: VoiceProviderId;
      worker: VoiceWorkerHealth | null;
      device: VoiceExecutionDevice;
    }> = [];

    for (const prov of candidateProviders) {
      const isMithiWorkerModel = prov.providerId === 'mithi-v2-flash' || prov.providerId === 'mithi-tiny';
      if (isMithiWorkerModel) {
        const allowGpu = settings.gpuPolicy === 'prefer_gpu_when_healthy';
        if (allowGpu) {
          for (const gw of healthyGpuWorkers) {
            if (this.workerSupportsLanguage(gw, prov.providerId, language)) {
              planCandidates.push({ providerId: prov.providerId, worker: gw, device: 'gpu' });
            }
          }
        }
        for (const cw of healthyCpuWorkers) {
          if (this.workerSupportsLanguage(cw, prov.providerId, language)) {
            planCandidates.push({ providerId: prov.providerId, worker: cw, device: 'cpu' });
          }
        }
        if (settings.gpuPolicy === 'prefer_cpu_for_mithi') {
          for (const gw of healthyGpuWorkers) {
            if (this.workerSupportsLanguage(gw, prov.providerId, language)) {
              planCandidates.push({ providerId: prov.providerId, worker: gw, device: 'gpu' });
            }
          }
        }
      } else if (prov.available) {
        planCandidates.push({
          providerId: prov.providerId,
          worker: null,
          device: 'cpu',
        });
      }
    }

    if (planCandidates.length === 0) {
      const workerDiagnostics = workers
        .map((w) => {
          const reason = (w.error ?? (w.healthy ? `does not support ${language}` : 'unhealthy'))
            .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
            .slice(0, 140);
          return `${w.workerId}: ${reason}`;
        })
        .join('; ');
      const diagSuffix = workerDiagnostics ? ` Diagnostics: ${workerDiagnostics}.` : '';
      return {
        eligible: false,
        chosenProviderId: null,
        chosenWorker: null,
        executionDevice: null,
        fallbackCandidates: [],
        pauseReason:
          `No eligible Mithi voice model (${primaryId}${allowCrossModel ? ` or ${secondaryId}` : ''}) is currently healthy for ${language}. Job paused cleanly with completed checkpoints preserved (Gemini TTS and paid fallbacks disabled).${diagSuffix}`,
        explanation:
          `Neither Mithi v2 Flash nor Mithi Tiny has a healthy worker supporting ${language}.${diagSuffix}`,
      };
    }

    const [primary, ...rest] = planCandidates;
    return {
      eligible: true,
      chosenProviderId: primary.providerId,
      chosenWorker: primary.worker,
      executionDevice: primary.device,
      fallbackCandidates: rest,
      pauseReason: null,
      explanation: `Selected ${primary.providerId} for ${language} on ${primary.device.toUpperCase()} (${primary.worker?.displayName ?? 'provider'}). ${rest.length} fallback candidate(s) available.`,
    };
  }
}
