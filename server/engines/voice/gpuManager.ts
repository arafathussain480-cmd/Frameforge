import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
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

export async function probeLocalMithiCpuEnvironment(): Promise<{
  available: boolean;
  healthy: boolean;
  device: VoiceExecutionDevice;
  gpuName: string | null;
  vramMb: number | null;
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
      missingPrerequisites: ['scripts/voice/mithi_worker.py'],
      error: 'Local Mithi worker script is missing.',
    };
  }

  const modelDir = (process.env.VOICE_MITHI_MODEL_DIR ?? '').trim();
  const args = [scriptPath, '--check-only', '--device', 'cpu'];
  if (modelDir) {
    args.push('--model-dir', modelDir);
  }

  try {
    const { stdout } = await execFileAsync(getPythonBinaryPath(), args, {
      timeout: 8_000,
      maxBuffer: 512 * 1024,
    });
    const parsed = JSON.parse(stdout) as {
      ok?: boolean;
      missingDependencies?: string[];
      modelFilesPresent?: boolean;
      missingModelFiles?: string[];
      gpuName?: string | null;
      vramMb?: number | null;
    };
    const missing: string[] = [];
    if (Array.isArray(parsed.missingDependencies)) {
      for (const dep of parsed.missingDependencies) missing.push(`python:${dep}`);
    }
    if (!parsed.modelFilesPresent) {
      missing.push(
        modelDir
          ? `model_files(${(parsed.missingModelFiles ?? []).join(',')})`
          : 'VOICE_MITHI_MODEL_DIR (Oomni/mithi-tiny weights)',
      );
    }
    const ok = Boolean(parsed.ok);
    return {
      available: ok,
      healthy: ok,
      device: 'cpu',
      gpuName: parsed.gpuName ?? null,
      vramMb: typeof parsed.vramMb === 'number' ? parsed.vramMb : null,
      missingPrerequisites: missing,
      error: ok ? null : `Local Mithi CPU prerequisites incomplete (${missing.join(', ')})`,
    };
  } catch (err: unknown) {
    // Non-zero exit from --check-only still puts JSON report in stdout when dependencies/files are missing.
    const maybeErr = err as { stdout?: string; message?: string };
    if (maybeErr?.stdout) {
      try {
        const parsed = JSON.parse(maybeErr.stdout) as {
          ok?: boolean;
          missingDependencies?: string[];
          modelFilesPresent?: boolean;
          missingModelFiles?: string[];
        };
        const missing: string[] = [];
        for (const dep of parsed.missingDependencies ?? []) missing.push(`python:${dep}`);
        if (!parsed.modelFilesPresent) {
          missing.push(
            modelDir
              ? `model_files(${(parsed.missingModelFiles ?? []).join(',')})`
              : 'VOICE_MITHI_MODEL_DIR (Oomni/mithi-tiny weights)',
          );
        }
        return {
          available: false,
          healthy: false,
          device: 'cpu',
          gpuName: null,
          vramMb: null,
          missingPrerequisites: missing,
          error: `Local Mithi CPU prerequisites missing: ${missing.join(', ')}`,
        };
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
      missingPrerequisites: ['python3/mithi_worker_check'],
      error: maybeErr?.message ?? 'Failed to probe local Python Mithi environment.',
    };
  }
}

export class SmartCpuGpuManager {
  private cachedWorkers: VoiceWorkerHealth[] = [];
  private readonly customFetch?: typeof fetch;
  private readonly customLocalProbe?: typeof probeLocalMithiCpuEnvironment;

  constructor(options: {
    fetchImpl?: typeof fetch;
    localProbe?: typeof probeLocalMithiCpuEnvironment;
  } = {}) {
    this.customFetch = options.fetchImpl;
    this.customLocalProbe = options.localProbe;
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
          'Temporary user-started Kaggle notebook worker via authenticated HTTPS tunnel. FrameForge never scrapes or auto-launches Kaggle.',
      },
      {
        workerId: 'colab-gpu-worker',
        type: 'colab_gpu_notebook',
        displayName: 'Google Colab GPU Notebook Worker (Temporary)',
        device: 'gpu',
        url: (process.env.VOICE_COLAB_WORKER_URL ?? '').trim() || null,
        token: (process.env.VOICE_COLAB_WORKER_TOKEN ?? process.env.VOICE_WORKER_TOKEN ?? '').trim() || null,
        lifecycleNote:
          'Temporary user-started Google Colab GPU worker via authenticated HTTPS tunnel. FrameForge never scrapes or auto-launches Colab.',
      },
    ];
  }

  private async probeRemoteWorker(cfg: ConfiguredWorkerEndpoint): Promise<VoiceWorkerHealth> {
    const now = new Date().toISOString();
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
        supportedProviders: ['mithi-tiny'],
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
        supportedProviders: ['mithi-tiny'],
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
        supportedProviders: ['mithi-tiny'],
        lastCheckedAt: now,
        error: 'Worker Bearer token is missing.',
        lifecycleNote: cfg.lifecycleNote,
      };
    }

    const fetchFn = this.customFetch ?? fetch;
    const healthUrl = `${validated.url.toString().replace(/\/+$/, '')}/health`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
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
      const ok = res.ok && body.ok === true;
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
        supportedProviders: Array.isArray(body.supportedProviders)
          ? (body.supportedProviders as VoiceProviderId[])
          : ['mithi-tiny'],
        lastCheckedAt: now,
        error: ok
          ? null
          : typeof body.error === 'string'
            ? body.error
            : `Health check returned HTTP ${res.status}`,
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
        supportedProviders: ['mithi-tiny'],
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
    const localWorker: VoiceWorkerHealth = {
      workerId: 'local-cpu-worker',
      type: 'local_cpu',
      displayName: 'Local Host CPU (Python Worker)',
      device: 'cpu',
      configured: Boolean((process.env.VOICE_MITHI_MODEL_DIR ?? '').trim()) || local.available,
      available: local.available,
      healthy: local.healthy,
      endpointHost: 'local-subprocess',
      gpuName: local.gpuName,
      vramMb: local.vramMb,
      freeQuotaRemainingMinutes: null,
      supportedProviders: ['mithi-tiny'],
      lastCheckedAt: new Date().toISOString(),
      error: local.error,
      lifecycleNote: 'Runs Oomni/mithi-tiny on local CPU when Python dependencies and model weights are present.',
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

  public selectExecutionPlan(input: {
    settings: VoiceAutomationSettings;
    capabilities: VoiceProviderCapability[];
    workers: VoiceWorkerHealth[];
    requestedProvider?: 'auto' | VoiceProviderId;
    estimatedAudioSeconds: number;
    quotaRemainingDailyMinutes: number;
    quotaRemainingMonthlyMinutes: number;
    excludedWorkerIds?: Set<string>;
    excludedProviderIds?: Set<VoiceProviderId>;
  }): GpuManagerDecision {
    const { settings, capabilities, workers, excludedWorkerIds, excludedProviderIds } = input;

    // Zero paid silent fallback rule: filter strictly to free-tier-only providers.
    const freeProviders = capabilities.filter(
      (c) =>
        !c.requiresPaidCredits &&
        c.freeTierOnly &&
        !excludedProviderIds?.has(c.providerId),
    );

    // Check global configured daily/monthly free-minute caps before generating speech.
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

    const healthyWorkers = workers.filter(
      (w) => w.healthy && w.available && !excludedWorkerIds?.has(w.workerId),
    );
    const healthyCpuWorkers = healthyWorkers.filter((w) => w.device === 'cpu');
    const healthyGpuWorkers = healthyWorkers.filter(
      (w) => w.device === 'gpu' && (w.freeQuotaRemainingMinutes === null || w.freeQuotaRemainingMinutes > 0.25),
    );

    const requested = input.requestedProvider ?? settings.preferredProvider;
    const candidateProviders: VoiceProviderCapability[] = [];

    const mithiCap = freeProviders.find((p) => p.providerId === 'mithi-tiny');
    const geminiCap = freeProviders.find((p) => p.providerId === 'gemini-tts');
    const customProviders = freeProviders.filter(
      (p) => p.providerId !== 'mithi-tiny' && p.providerId !== 'gemini-tts',
    );

    if (requested !== 'auto') {
      const exact = freeProviders.find((p) => p.providerId === requested);
      if (exact) candidateProviders.push(exact);
    } else {
      // Auto policy: Mithi Tiny first (open-source Apache-2.0 CPU-capable), then any other custom free provider,
      // then optional Gemini TTS free tier if permitted.
      if (mithiCap) candidateProviders.push(mithiCap);
      candidateProviders.push(...customProviders);
      if (geminiCap && settings.allowGeminiOptionalFallback) candidateProviders.push(geminiCap);
    }

    // If user requested explicit provider and fallback is allowed in settings when auto-recovering, append backups.
    if (requested !== 'auto') {
      for (const extra of [mithiCap, ...customProviders, ...(settings.allowGeminiOptionalFallback ? [geminiCap] : [])]) {
        if (extra && !candidateProviders.some((c) => c.providerId === extra.providerId)) {
          candidateProviders.push(extra);
        }
      }
    }

    const planCandidates: Array<{
      providerId: VoiceProviderId;
      worker: VoiceWorkerHealth | null;
      device: VoiceExecutionDevice;
    }> = [];

    for (const prov of candidateProviders) {
      if (prov.providerId === 'mithi-tiny') {
        const allowGpu = settings.gpuPolicy === 'prefer_gpu_when_healthy';
        // Mithi Tiny (~13.2M params) runs cleanly on CPU; keep CPU primary unless GPU policy + healthy GPU worker dictate otherwise.
        if (allowGpu) {
          for (const gw of healthyGpuWorkers) {
            if (gw.supportedProviders.includes('mithi-tiny')) {
              planCandidates.push({ providerId: 'mithi-tiny', worker: gw, device: 'gpu' });
            }
          }
        }
        for (const cw of healthyCpuWorkers) {
          if (cw.supportedProviders.includes('mithi-tiny')) {
            planCandidates.push({ providerId: 'mithi-tiny', worker: cw, device: 'cpu' });
          }
        }
        // Even if policy was prefer_cpu_for_mithi, if NO CPU worker is available AND a healthy temporary GPU worker is up (and policy isn't cpu_only), allow GPU!
        if (settings.gpuPolicy === 'prefer_cpu_for_mithi') {
          for (const gw of healthyGpuWorkers) {
            if (gw.supportedProviders.includes('mithi-tiny')) {
              planCandidates.push({ providerId: 'mithi-tiny', worker: gw, device: 'gpu' });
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
      return {
        eligible: false,
        chosenProviderId: null,
        chosenWorker: null,
        executionDevice: null,
        fallbackCandidates: [],
        pauseReason:
          'No eligible free voice provider or CPU/GPU worker is currently configured and healthy. Job paused cleanly with completed checkpoints preserved.',
        explanation:
          'Neither local/HTTP Mithi Tiny CPU workers, healthy Kaggle/Colab GPU workers, nor optional Gemini TTS free-tier credentials are available.',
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
      explanation: `Selected ${primary.providerId} on ${primary.device.toUpperCase()} (${primary.worker?.displayName ?? 'provider API'}). ${rest.length} fallback candidate(s) available.`,
    };
  }
}
