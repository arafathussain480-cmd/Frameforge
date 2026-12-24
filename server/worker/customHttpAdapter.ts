import type { JobActionType, RenderJob } from '../types.ts';
import type {
  RemoteWorkerAdapter,
  WorkerAvailabilityResult,
  WorkerConfigurationSummary,
  WorkerDispatchResult,
  WorkerRunStatusResult,
} from './types.ts';

function isBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower === '169.254.169.254' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function validateEndpointUrl(rawUrl: string): URL | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (isBlockedHost(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export class CustomHttpWorkerAdapter implements RemoteWorkerAdapter {
  public readonly providerId = 'custom-http' as const;

  public getConfiguration(): WorkerConfigurationSummary {
    const raw = (process.env.WORKER_ENDPOINT_URL ?? '').trim();
    const validUrl = validateEndpointUrl(raw);
    const missing: string[] = [];
    if (!raw) missing.push('WORKER_ENDPOINT_URL');
    const callbackSecret = (process.env.WORKER_CALLBACK_SECRET ?? '').trim();

    return {
      provider: validUrl ? 'custom-http' : 'unconfigured',
      configured: Boolean(validUrl),
      displayName: 'Custom Remote Linux Worker (HTTP)',
      isTemporaryCandidate: false,
      missingEnvVars: missing,
      targetLabel: validUrl ? `${validUrl.origin}` : null,
      callbackConfigured: callbackSecret.length > 0,
      notes:
        raw && !validUrl
          ? 'WORKER_ENDPOINT_URL was rejected because only public http/https worker endpoints are allowed.'
          : 'Generic HTTP worker adapter allowing future migration off GitHub Actions to a dedicated Linux server or Cloud Run Job.',
    };
  }

  public async checkAvailability(): Promise<WorkerAvailabilityResult> {
    const checkedAt = new Date().toISOString();
    const validUrl = validateEndpointUrl((process.env.WORKER_ENDPOINT_URL ?? '').trim());
    if (!validUrl) {
      return {
        configured: false,
        reachable: false,
        status: 'worker_not_configured',
        message: 'Worker not configured. Set a valid public WORKER_ENDPOINT_URL on the server.',
        checkedAt,
        details: {},
      };
    }

    try {
      const healthUrl = new URL('/health', validUrl);
      const res = await fetch(healthUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        return {
          configured: true,
          reachable: false,
          status: 'unreachable',
          message: `Remote worker health check returned HTTP ${res.status}.`,
          checkedAt,
          details: {},
        };
      }
      return {
        configured: true,
        reachable: true,
        status: 'ready',
        message: `Connected to custom remote worker at ${validUrl.origin}.`,
        checkedAt,
        details: {},
      };
    } catch (error) {
      return {
        configured: true,
        reachable: false,
        status: 'unreachable',
        message: `Custom worker unreachable: ${error instanceof Error ? error.message : 'network error'}.`,
        checkedAt,
        details: {},
      };
    }
  }

  public async dispatchEngineTest(
    job: RenderJob,
    action: Exclude<JobActionType, 'provider-capability-audit'>,
  ): Promise<WorkerDispatchResult> {
    const validUrl = validateEndpointUrl((process.env.WORKER_ENDPOINT_URL ?? '').trim());
    if (!validUrl) {
      return {
        accepted: false,
        externalRunId: null,
        externalRunUrl: null,
        errorCode: 'worker_not_configured',
        message: 'Worker not configured. Set WORKER_ENDPOINT_URL on the server.',
      };
    }
    const secret = (process.env.WORKER_CALLBACK_SECRET ?? '').trim();
    try {
      const dispatchUrl = new URL('/jobs', validUrl);
      const res = await fetch(dispatchUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
        },
        body: JSON.stringify({ jobId: job.id, action }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        return {
          accepted: false,
          externalRunId: null,
          externalRunUrl: null,
          errorCode: 'dispatch_failed',
          message: `Custom worker rejected job (HTTP ${res.status}).`,
        };
      }
      const data = (await res.json().catch(() => ({}))) as { runId?: string; runUrl?: string };
      return {
        accepted: true,
        externalRunId: data.runId ?? null,
        externalRunUrl: data.runUrl ?? null,
        message: `Dispatched "${action}" to custom remote worker.`,
      };
    } catch (error) {
      return {
        accepted: false,
        externalRunId: null,
        externalRunUrl: null,
        errorCode: 'dispatch_failed',
        message: error instanceof Error ? error.message : 'Custom worker dispatch failed.',
      };
    }
  }

  public async runDiagnostics(): Promise<import('./types.ts').WorkerDiagnosticsReport> {
    const avail = await this.checkAvailability();
    const overallStatus = !avail.configured
      ? 'not_configured'
      : avail.reachable
        ? 'connected'
        : 'failed';
    return {
      overallStatus,
      statusLabel:
        overallStatus === 'not_configured'
          ? 'Not configured'
          : overallStatus === 'connected'
            ? 'Connected'
            : 'Failed',
      message: avail.message,
      checkedAt: avail.checkedAt,
      checks: [
        {
          id: 'config',
          label: '1. Worker endpoint configuration',
          status: avail.configured ? 'passed' : 'not_configured',
          detail: avail.message,
        },
      ],
      rateLimit: { remaining: null, limit: null, resetAt: null },
      usage: {
        available: false,
        totalMinutesUsed: null,
        includedMinutes: null,
        note: 'Not reported by custom HTTP worker adapter.',
      },
      latestRun: null,
      troubleshooting: null,
    };
  }

  public async fetchJobStatus(job: RenderJob): Promise<WorkerRunStatusResult> {
    return {
      found: false,
      externalRunId: job.externalRunId,
      status: job.status === 'running' ? 'running' : 'unknown',
      conclusion: null,
      externalRunUrl: job.externalRunUrl,
      message: 'Custom HTTP worker reports job status via authenticated callback POST /api/worker/callback.',
      artifacts: [],
    };
  }

  public async cancelJob(): Promise<{ cancelled: boolean; message: string }> {
    return {
      cancelled: false,
      message: 'Remote cancellation endpoint is not implemented on the custom worker adapter yet.',
    };
  }
}
