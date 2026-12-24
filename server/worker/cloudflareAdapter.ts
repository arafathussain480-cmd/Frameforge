import type { JobActionType, RenderJob } from '../types.ts';
import type {
  DiagnosticCheckItem,
  RemoteWorkerAdapter,
  WorkerAvailabilityResult,
  WorkerConfigurationSummary,
  WorkerDiagnosticsReport,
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

function validateWorkerBaseUrl(rawUrl: string): URL | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.search || parsed.hash) return null;
    if (isBlockedHost(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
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
}

export interface CloudflareEnvState {
  baseUrl: URL | null;
  rawUrl: string;
  apiKey: string;
  missingServerVars: string[];
  urlRejected: boolean;
}

export function readCloudflareEnv(): CloudflareEnvState {
  const rawUrl = (process.env.CLOUDFLARE_WORKER_URL ?? '').trim().replace(/\/+$/, '');
  const apiKey = (process.env.CLOUDFLARE_WORKER_API_KEY ?? '').trim();
  const baseUrl = validateWorkerBaseUrl(rawUrl);
  const missingServerVars: string[] = [];
  if (!rawUrl) missingServerVars.push('CLOUDFLARE_WORKER_URL');
  if (!apiKey) missingServerVars.push('CLOUDFLARE_WORKER_API_KEY');
  return {
    baseUrl,
    rawUrl,
    apiKey,
    missingServerVars,
    urlRejected: Boolean(rawUrl && !baseUrl),
  };
}

export interface CloudflareArtifactItem {
  id: string;
  name: string;
  sizeBytes: number;
  expired: boolean;
  createdAt: string | null;
  expiresAt: string | null;
  downloadPath: string | null;
}

export interface CloudflareArtifactsResult {
  ok: boolean;
  ready: boolean;
  httpStatus: number;
  jobId: string;
  githubRunId: string | null;
  githubRunUrl: string | null;
  status: string | null;
  conclusion: string | null;
  artifacts: CloudflareArtifactItem[];
  message: string;
}

function redactSecret(text: string, secret: string): string {
  let out = text;
  if (secret) {
    out = out.split(secret).join('[REDACTED]');
  }
  out = out.replace(/\b(gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g, '[REDACTED]');
  return out;
}

export class CloudflareWorkerAdapter implements RemoteWorkerAdapter {
  public readonly providerId = 'cloudflare' as const;
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  public getConfiguration(): WorkerConfigurationSummary {
    const env = readCloudflareEnv();
    const configured = Boolean(env.baseUrl) && env.apiKey.length >= 16;

    const notes = env.urlRejected
      ? 'CLOUDFLARE_WORKER_URL was rejected (only public http/https URLs allowed).'
      : env.apiKey && env.apiKey.length < 16
        ? 'CLOUDFLARE_WORKER_API_KEY must be at least 16 characters.'
        : 'Coordinates automation via Cloudflare Worker -> GitHub Actions (Synfig + FFmpeg runs on GitHub Linux runners).';

    return {
      provider: configured ? 'cloudflare' : 'unconfigured',
      configured,
      displayName: 'Cloudflare Worker → GitHub Actions',
      isTemporaryCandidate: false,
      missingEnvVars: env.missingServerVars,
      targetLabel: env.baseUrl ? env.baseUrl.origin : null,
      callbackConfigured: Boolean(env.apiKey),
      notes,
    };
  }

  public async checkCloudflareHealth(): Promise<CloudflareHealthResult> {
    const checkedAt = new Date().toISOString();
    const env = readCloudflareEnv();
    if (!env.baseUrl) {
      return {
        configured: false,
        reachable: false,
        status: env.rawUrl || env.apiKey ? 'configuration_incomplete' : 'not_configured',
        message: env.urlRejected
          ? 'CLOUDFLARE_WORKER_URL was rejected because only public http/https origins are allowed.'
          : 'Cloudflare Worker not configured. Set CLOUDFLARE_WORKER_URL and CLOUDFLARE_WORKER_API_KEY on the server.',
        checkedAt,
        apiVersion: null,
        githubConfigured: null,
        authConfigured: null,
        corsConfigured: null,
        missingOnWorker: env.missingServerVars,
        target: null,
        persistenceMode: null,
        durableStorageConfigured: null,
      };
    }

    try {
      const res = await this.fetchImpl(new URL('/health', env.baseUrl), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return {
          configured: env.apiKey.length >= 16,
          reachable: false,
          status: 'unreachable',
          message: `Cloudflare Worker /health returned HTTP ${res.status}.`,
          checkedAt,
          apiVersion: null,
          githubConfigured: null,
          authConfigured: null,
          corsConfigured: null,
          missingOnWorker: [],
          target: null,
          persistenceMode: null,
          durableStorageConfigured: null,
        };
      }

      const data = (await res.json()) as {
        status?: string;
        api_version?: string;
        github_configured?: boolean;
        auth_configured?: boolean;
        cors_configured?: boolean;
        missing_config?: string[];
        target?: CloudflareHealthResult['target'];
        persistence?: { mode?: string; durable_storage_configured?: boolean };
      };

      const serverKeyReady = env.apiKey.length >= 16;
      const workerReady = data.status === 'ok' && Boolean(data.github_configured) && Boolean(data.auth_configured);
      const fullyReady = serverKeyReady && workerReady;

      const healthStatus: CloudflareHealthResult['status'] = fullyReady
        ? 'connected'
        : workerReady && !serverKeyReady
          ? 'configuration_incomplete'
          : 'degraded';

      const healthMessage = fullyReady
        ? `Connected to Cloudflare Worker v${data.api_version ?? '?'} targeting ${data.target?.owner}/${data.target?.repo} (${data.target?.workflow_file}).`
        : workerReady && !serverKeyReady
          ? 'Cloudflare Worker is reachable and ready, but CLOUDFLARE_WORKER_API_KEY is missing or shorter than 16 characters on this backend server.'
          : `Cloudflare Worker reachable, but configuration is incomplete on the Worker (missing: ${(data.missing_config ?? []).join(', ') || 'check auth/GitHub configuration'}).`;

      return {
        configured: serverKeyReady,
        reachable: true,
        status: healthStatus,
        message: healthMessage,
        checkedAt,
        apiVersion: data.api_version ?? null,
        githubConfigured: typeof data.github_configured === 'boolean' ? data.github_configured : null,
        authConfigured: typeof data.auth_configured === 'boolean' ? data.auth_configured : null,
        corsConfigured: typeof data.cors_configured === 'boolean' ? data.cors_configured : null,
        missingOnWorker: Array.isArray(data.missing_config) ? data.missing_config : [],
        target: data.target ?? null,
        persistenceMode: data.persistence?.mode ?? null,
        durableStorageConfigured:
          typeof data.persistence?.durable_storage_configured === 'boolean'
            ? data.persistence.durable_storage_configured
            : null,
      };
    } catch (error) {
      return {
        configured: env.apiKey.length >= 16,
        reachable: false,
        status: 'unreachable',
        message: redactSecret(
          `Failed to contact Cloudflare Worker: ${error instanceof Error ? error.message : 'network error'}.`,
          env.apiKey,
        ),
        checkedAt,
        apiVersion: null,
        githubConfigured: null,
        authConfigured: null,
        corsConfigured: null,
        missingOnWorker: [],
        target: null,
        persistenceMode: null,
        durableStorageConfigured: null,
      };
    }
  }

  public async checkAvailability(): Promise<WorkerAvailabilityResult> {
    const health = await this.checkCloudflareHealth();
    return {
      configured: health.configured,
      reachable: health.reachable,
      status:
        health.status === 'connected'
          ? 'ready'
          : health.status === 'not_configured' || health.status === 'configuration_incomplete'
            ? 'worker_not_configured'
            : 'unreachable',
      message: health.message,
      checkedAt: health.checkedAt,
      details: {
        repository: health.target ? `${health.target.owner}/${health.target.repo}` : undefined,
        workflowFile: health.target?.workflow_file,
      },
    };
  }

  public async runDiagnostics(): Promise<WorkerDiagnosticsReport> {
    const health = await this.checkCloudflareHealth();
    const env = readCloudflareEnv();
    const checks: DiagnosticCheckItem[] = [
      {
        id: 'config',
        label: '1. Server Cloudflare Worker configuration',
        status: health.configured ? 'passed' : 'not_configured',
        detail: health.configured
          ? `Target origin: ${env.baseUrl?.origin}`
          : `Missing: ${env.missingServerVars.join(', ') || 'valid URL/key (>=16 chars)'}.`,
        resolution: health.configured
          ? null
          : 'Set CLOUDFLARE_WORKER_URL and CLOUDFLARE_WORKER_API_KEY on the FrameForge backend server.',
      },
      {
        id: 'auth',
        label: '2. Cloudflare Worker authentication config',
        status:
          health.authConfigured === true
            ? 'passed'
            : health.authConfigured === false
              ? 'failed'
              : 'not_tested',
        detail:
          health.authConfigured === true
            ? 'FRAMEFORGE_API_KEY secret is set on Cloudflare Worker.'
            : health.authConfigured === false
              ? 'FRAMEFORGE_API_KEY secret is missing or shorter than 16 characters on Worker.'
              : 'Awaiting reachable Cloudflare Worker /health check.',
      },
      {
        id: 'repository',
        label: '3. Worker GitHub configuration',
        status:
          health.githubConfigured === true
            ? 'passed'
            : health.githubConfigured === false
              ? 'failed'
              : 'not_tested',
        detail:
          health.githubConfigured && health.target
            ? `${health.target.owner}/${health.target.repo} (${health.target.branch})`
            : health.missingOnWorker.length > 0
              ? `Missing on Worker: ${health.missingOnWorker.join(', ')}`
              : 'Awaiting Worker health check.',
      },
      {
        id: 'workflow',
        label: '4. Workflow file target',
        status: health.target?.workflow_file ? 'passed' : 'not_tested',
        detail: health.target?.workflow_file ?? 'engine-test-lab.yml',
      },
    ];

    const overallStatus =
      health.status === 'connected'
        ? 'connected'
        : health.status === 'not_configured'
          ? 'not_configured'
          : health.status === 'configuration_incomplete'
            ? 'configuration_incomplete'
            : 'failed';

    return {
      overallStatus,
      statusLabel:
        overallStatus === 'connected'
          ? 'Connected'
          : overallStatus === 'not_configured'
            ? 'Not configured'
            : overallStatus === 'configuration_incomplete'
              ? 'Configuration incomplete'
              : 'Failed',
      message: health.message,
      checkedAt: health.checkedAt,
      checks,
      rateLimit: { remaining: null, limit: null, resetAt: null },
      usage: {
        available: false,
        totalMinutesUsed: null,
        includedMinutes: null,
        note: 'GitHub Actions minutes are not exposed by the Cloudflare /health endpoint.',
      },
      latestRun: null,
      troubleshooting: null,
    };
  }

  public async dispatchEngineTest(
    job: RenderJob,
    action: Exclude<JobActionType, 'provider-capability-audit'>,
  ): Promise<WorkerDispatchResult> {
    const env = readCloudflareEnv();
    if (!env.baseUrl || env.apiKey.length < 16) {
      return {
        accepted: false,
        externalRunId: null,
        externalRunUrl: null,
        errorCode: 'worker_not_configured',
        message: 'Cloudflare Worker not configured. Set CLOUDFLARE_WORKER_URL and CLOUDFLARE_WORKER_API_KEY on the server.',
      };
    }

    try {
      const res = await this.fetchImpl(new URL('/api/jobs', env.baseUrl), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.apiKey}`,
        },
        body: JSON.stringify({
          job_id: job.id,
          production_mode: job.mode,
          action,
        }),
        signal: AbortSignal.timeout(15_000),
      });

      const body = (await res.json().catch(() => ({}))) as {
        dispatched?: boolean;
        github_run_id?: string | null;
        github_run_url?: string | null;
        message?: string;
        error?: string;
      };

      if (!res.ok || body.dispatched === false) {
        return {
          accepted: false,
          externalRunId: null,
          externalRunUrl: null,
          errorCode: res.status === 401 || res.status === 403 ? 'insufficient_permissions' : 'dispatch_failed',
          message: redactSecret(body.error ?? `Cloudflare Worker rejected job (HTTP ${res.status}).`, env.apiKey),
        };
      }

      return {
        accepted: true,
        externalRunId: body.github_run_id ?? null,
        externalRunUrl: body.github_run_url ?? null,
        message: redactSecret(
          body.message ?? 'Dispatched via Cloudflare Worker to GitHub Actions (HTTP 202/204).',
          env.apiKey,
        ),
      };
    } catch (error) {
      return {
        accepted: false,
        externalRunId: null,
        externalRunUrl: null,
        errorCode: 'dispatch_failed',
        message: redactSecret(
          `Network error calling Cloudflare Worker: ${error instanceof Error ? error.message : 'unknown error'}.`,
          env.apiKey,
        ),
      };
    }
  }

  public async fetchJobStatus(job: RenderJob): Promise<WorkerRunStatusResult> {
    const env = readCloudflareEnv();
    if (!env.baseUrl || env.apiKey.length < 16) {
      return {
        found: false,
        externalRunId: job.externalRunId,
        status: 'unknown',
        conclusion: null,
        externalRunUrl: job.externalRunUrl,
        message: 'Cloudflare Worker not configured.',
        artifacts: [],
      };
    }

    try {
      const res = await this.fetchImpl(new URL(`/api/jobs/${encodeURIComponent(job.id)}`, env.baseUrl), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${env.apiKey}`,
        },
        signal: AbortSignal.timeout(12_000),
      });

      const data = (await res.json().catch(() => ({}))) as {
        found?: boolean;
        github_run_id?: string | null;
        status?: WorkerRunStatusResult['status'];
        conclusion?: string | null;
        github_run_url?: string | null;
        progress?: string;
        error?: string | null;
      };

      if (!res.ok) {
        return {
          found: false,
          externalRunId: job.externalRunId,
          status: 'unknown',
          conclusion: null,
          externalRunUrl: job.externalRunUrl,
          message: redactSecret(data.error ?? `Cloudflare status check failed (HTTP ${res.status}).`, env.apiKey),
          artifacts: [],
        };
      }

      const artifacts: WorkerRunStatusResult['artifacts'] = [];
      if (data.status === 'completed' && data.conclusion === 'success') {
        const listed = await this.fetchJobArtifacts(job.id);
        for (const item of listed.artifacts) {
          artifacts.push({
            id: item.id,
            name: item.name,
            sizeBytes: item.sizeBytes,
            expired: item.expired,
            url: data.github_run_url ?? listed.githubRunUrl,
            downloadUrl: item.downloadPath,
          });
        }
      }

      return {
        found: Boolean(data.found),
        externalRunId: data.github_run_id ?? job.externalRunId,
        status: data.status ?? 'unknown',
        conclusion: data.conclusion ?? null,
        externalRunUrl: data.github_run_url ?? job.externalRunUrl,
        message: redactSecret(data.error ?? data.progress ?? `Status: ${data.status ?? 'unknown'}.`, env.apiKey),
        artifacts,
      };
    } catch (error) {
      return {
        found: false,
        externalRunId: job.externalRunId,
        status: 'unknown',
        conclusion: null,
        externalRunUrl: job.externalRunUrl,
        message: redactSecret(
          `Error polling Cloudflare Worker: ${error instanceof Error ? error.message : 'network error'}.`,
          env.apiKey,
        ),
        artifacts: [],
      };
    }
  }

  public async fetchJobArtifacts(jobId: string): Promise<CloudflareArtifactsResult> {
    const env = readCloudflareEnv();
    if (!env.baseUrl || env.apiKey.length < 16) {
      return {
        ok: false,
        ready: false,
        httpStatus: 503,
        jobId,
        githubRunId: null,
        githubRunUrl: null,
        status: null,
        conclusion: null,
        artifacts: [],
        message: 'Cloudflare Worker not configured. Set CLOUDFLARE_WORKER_URL and CLOUDFLARE_WORKER_API_KEY on the server.',
      };
    }

    try {
      const res = await this.fetchImpl(
        new URL(`/api/jobs/${encodeURIComponent(jobId)}/artifacts`, env.baseUrl),
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${env.apiKey}`,
          },
          signal: AbortSignal.timeout(12_000),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        ready?: boolean;
        github_run_id?: string | null;
        github_run_url?: string | null;
        status?: string | null;
        conclusion?: string | null;
        message?: string;
        error?: string;
        artifacts?: Array<{
          id: string;
          name: string;
          size_bytes: number;
          expired: boolean;
          created_at?: string | null;
          expires_at?: string | null;
          download_path: string | null;
        }>;
      };

      const artifacts: CloudflareArtifactItem[] = (data.artifacts ?? []).map((item) => ({
        id: String(item.id),
        name: item.name,
        sizeBytes: Number(item.size_bytes ?? 0),
        expired: Boolean(item.expired),
        createdAt: item.created_at ?? null,
        expiresAt: item.expires_at ?? null,
        downloadPath: item.download_path ?? null,
      }));

      return {
        ok: res.ok,
        ready: res.ok && Boolean(data.ready),
        httpStatus: res.status,
        jobId,
        githubRunId: data.github_run_id ?? null,
        githubRunUrl: data.github_run_url ?? null,
        status: data.status ?? null,
        conclusion: data.conclusion ?? null,
        artifacts,
        message: redactSecret(
          data.error ?? data.message ?? `Artifact query returned HTTP ${res.status}.`,
          env.apiKey,
        ),
      };
    } catch (error) {
      return {
        ok: false,
        ready: false,
        httpStatus: 504,
        jobId,
        githubRunId: null,
        githubRunUrl: null,
        status: null,
        conclusion: null,
        artifacts: [],
        message: redactSecret(
          `Error querying Cloudflare Worker artifacts: ${error instanceof Error ? error.message : 'network error'}.`,
          env.apiKey,
        ),
      };
    }
  }

  public async downloadJobArtifactViaWorker(
    jobId: string,
    artifactId: string,
  ): Promise<{ ok: boolean; data?: Buffer; message: string }> {
    const env = readCloudflareEnv();
    if (!env.baseUrl || env.apiKey.length < 16) {
      return { ok: false, message: 'Cloudflare Worker not configured.' };
    }
    try {
      const url = new URL(
        `/api/jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(artifactId)}/download`,
        env.baseUrl,
      );
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${env.apiKey}`,
        },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        return {
          ok: false,
          message: redactSecret(body.error ?? `Artifact proxy returned HTTP ${res.status}.`, env.apiKey),
        };
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > 50 * 1024 * 1024) {
        return { ok: false, message: `Downloaded archive size out of bounds (${buf.byteLength} bytes).` };
      }
      return { ok: true, data: buf, message: `Downloaded ${buf.byteLength} bytes via Cloudflare Worker proxy.` };
    } catch (error) {
      return {
        ok: false,
        message: redactSecret(
          `Cloudflare artifact download failed: ${error instanceof Error ? error.message : 'network error'}.`,
          env.apiKey,
        ),
      };
    }
  }

  public async cancelJob(): Promise<{ cancelled: boolean; message: string }> {
    return {
      cancelled: false,
      message: 'Cancellation via Cloudflare Worker is planned for a future phase (cancel directly on GitHub Actions if needed).',
    };
  }
}
