import type { JobActionType, RenderJob } from '../types.ts';
import type {
  DiagnosticCheckItem,
  DiagnosticOverallStatus,
  RemoteWorkerAdapter,
  WorkerArtifactInfo,
  WorkerAvailabilityResult,
  WorkerConfigurationSummary,
  WorkerDiagnosticsReport,
  WorkerDispatchResult,
  WorkerRunStatusResult,
} from './types.ts';

interface GitHubEnvConfig {
  token: string;
  owner: string;
  repo: string;
  workflowFile: string;
  branch: string;
  callbackSecret: string;
}

function readGitHubConfig(): GitHubEnvConfig {
  return {
    token: (process.env.GITHUB_TOKEN ?? '').trim(),
    owner: (process.env.GITHUB_REPO_OWNER ?? '').trim(),
    repo: (process.env.GITHUB_REPO_NAME ?? '').trim(),
    workflowFile: (process.env.GITHUB_WORKFLOW_FILE ?? 'engine-test-lab.yml').trim() || 'engine-test-lab.yml',
    branch: (process.env.GITHUB_BRANCH ?? 'main').trim() || 'main',
    callbackSecret: (process.env.WORKER_CALLBACK_SECRET ?? '').trim(),
  };
}

function safeSegment(value: string): boolean {
  return /^[a-zA-Z0-9._-]+$/.test(value);
}

function parseRateLimit(headers: Headers): WorkerDiagnosticsReport['rateLimit'] {
  const remainingRaw = headers.get('x-ratelimit-remaining');
  const limitRaw = headers.get('x-ratelimit-limit');
  const resetRaw = headers.get('x-ratelimit-reset');
  return {
    remaining: remainingRaw !== null ? Number(remainingRaw) : null,
    limit: limitRaw !== null ? Number(limitRaw) : null,
    resetAt: resetRaw ? new Date(Number(resetRaw) * 1000).toISOString() : null,
  };
}

function diagnosticStatusLabel(status: DiagnosticOverallStatus): string {
  switch (status) {
    case 'not_configured':
      return 'Not configured';
    case 'configuration_incomplete':
      return 'Configuration incomplete';
    case 'connected':
      return 'Connected';
    case 'workflow_unavailable':
      return 'Workflow unavailable';
    case 'running':
      return 'Running';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
  }
}

function explainGitHubHttpError(status: number, headers: Headers, context: 'auth' | 'repo' | 'workflow' | 'dispatch'): {
  message: string;
  resolution: string;
  code: WorkerDispatchResult['errorCode'];
} {
  const remaining = headers.get('x-ratelimit-remaining');
  if (status === 401) {
    return {
      code: 'invalid_token',
      message: 'GitHub rejected the token (HTTP 401 Unauthorized).',
      resolution: 'Verify GITHUB_TOKEN is valid, unexpired, and pasted without extra spaces or quotes.',
    };
  }
  if (status === 403 && remaining === '0') {
    const resetRaw = headers.get('x-ratelimit-reset');
    const resetText = resetRaw ? new Date(Number(resetRaw) * 1000).toLocaleTimeString() : 'later';
    return {
      code: 'rate_limited',
      message: `GitHub API rate limit reached (HTTP 403). Resets around ${resetText}.`,
      resolution: 'Wait for the rate-limit window to reset before retrying diagnostics or polling.',
    };
  }
  if (status === 403) {
    return {
      code: 'insufficient_permissions',
      message: `Insufficient GitHub token permissions for ${context} (HTTP 403).`,
      resolution: 'Grant the fine-grained PAT repository access with Actions: Read and write and Metadata: Read.',
    };
  }
  if (status === 404) {
    if (context === 'workflow' || context === 'dispatch') {
      return {
        code: 'missing_workflow',
        message: 'Workflow file not found on the configured repository/branch (HTTP 404).',
        resolution: 'Confirm .github/workflows/engine-test-lab.yml is pushed to the configured branch and Actions are enabled.',
      };
    }
    return {
      code: 'missing_repository',
      message: 'Repository not found or not accessible to this token (HTTP 404).',
      resolution: 'Verify GITHUB_REPO_OWNER, GITHUB_REPO_NAME, and that the token selects this repository.',
    };
  }
  return {
    code: 'dispatch_failed',
    message: `GitHub API returned HTTP ${status} during ${context}.`,
    resolution: 'Retry after checking GitHub status and verifying repository settings.',
  };
}

export class GitHubActionsWorkerAdapter implements RemoteWorkerAdapter {
  public readonly providerId = 'github-actions' as const;

  private getHeaders(token: string): Record<string, string> {
    return {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Frameforge-Phase1.1/1.0',
    };
  }

  public getConfiguration(): WorkerConfigurationSummary {
    const cfg = readGitHubConfig();
    const missing: string[] = [];
    if (!cfg.token) missing.push('GITHUB_TOKEN');
    if (!cfg.owner) missing.push('GITHUB_REPO_OWNER');
    if (!cfg.repo) missing.push('GITHUB_REPO_NAME');

    const invalidSegments =
      (cfg.owner && !safeSegment(cfg.owner)) ||
      (cfg.repo && !safeSegment(cfg.repo)) ||
      (cfg.workflowFile && !safeSegment(cfg.workflowFile));

    const configured = missing.length === 0 && !invalidSegments;
    const notes = invalidSegments
      ? 'GITHUB_REPO_OWNER, GITHUB_REPO_NAME, or GITHUB_WORKFLOW_FILE contains invalid characters.'
      : 'GitHub Actions is a temporary free remote Linux test worker candidate for Phase 1.1, not a permanent rendering server.';

    return {
      provider: configured ? 'github-actions' : 'unconfigured',
      configured,
      displayName: 'GitHub Actions (Temporary Test Worker)',
      isTemporaryCandidate: true,
      missingEnvVars: missing,
      targetLabel: cfg.owner && cfg.repo ? `${cfg.owner}/${cfg.repo} (${cfg.workflowFile} · ${cfg.branch})` : null,
      callbackConfigured: cfg.callbackSecret.length > 0,
      notes,
    };
  }

  public async runDiagnostics(): Promise<WorkerDiagnosticsReport> {
    const checkedAt = new Date().toISOString();
    const cfg = readGitHubConfig();
    const summary = this.getConfiguration();

    const checks: DiagnosticCheckItem[] = [];
    let rateLimit: WorkerDiagnosticsReport['rateLimit'] = { remaining: null, limit: null, resetAt: null };
    const usage: WorkerDiagnosticsReport['usage'] = {
      available: false,
      totalMinutesUsed: null,
      includedMinutes: null,
      note: 'Runner usage minutes require billing scope or GitHub UI inspection (never estimated).',
    };

    const anyConfigured = Boolean(cfg.token || cfg.owner || cfg.repo);

    if (!summary.configured) {
      const overallStatus: DiagnosticOverallStatus = anyConfigured
        ? 'configuration_incomplete'
        : 'not_configured';
      const missingText = summary.missingEnvVars.join(', ') || 'invalid segment format';
      checks.push(
        {
          id: 'config',
          label: '1. GitHub configuration availability',
          status: 'not_configured',
          detail: anyConfigured
            ? `Incomplete configuration. Missing or invalid: ${missingText}.`
            : 'No GitHub worker environment variables are set on the server.',
          resolution: 'Set GITHUB_TOKEN, GITHUB_REPO_OWNER, and GITHUB_REPO_NAME as server-side environment variables.',
        },
        { id: 'auth', label: '2. GitHub API authentication', status: 'not_tested', detail: 'Requires GITHUB_TOKEN.' },
        { id: 'repository', label: '3. Repository accessibility', status: 'not_tested', detail: 'Requires repository owner and name.' },
        { id: 'workflow', label: '4. Workflow file availability', status: 'not_tested', detail: `Expecting .github/workflows/${cfg.workflowFile}` },
        { id: 'dispatch_permission', label: '5. Workflow dispatch permission', status: 'not_tested', detail: 'Verified via token scopes & workflow state.' },
        { id: 'execution', label: '6. Worker execution status', status: 'not_tested', detail: 'No GitHub runs queried yet.' },
        { id: 'artifacts', label: '7. Artifact availability', status: 'not_tested', detail: 'No completed workflow runs queried yet.' },
      );

      return {
        overallStatus,
        statusLabel: diagnosticStatusLabel(overallStatus),
        message: anyConfigured
          ? `Configuration incomplete. Missing: ${missingText}.`
          : 'Not configured. Set server-side GitHub environment variables to connect.',
        checkedAt,
        checks,
        rateLimit,
        usage,
        latestRun: null,
        troubleshooting: 'See the Android-friendly GitHub Worker Setup guide below to configure server secrets safely.',
      };
    }

    checks.push({
      id: 'config',
      label: '1. GitHub configuration availability',
      status: 'passed',
      detail: `Configured for ${cfg.owner}/${cfg.repo} · workflow ${cfg.workflowFile} · branch ${cfg.branch}.`,
    });

    try {
      // Check 2: Authentication
      const userRes = await fetch('https://api.github.com/user', {
        headers: this.getHeaders(cfg.token),
        signal: AbortSignal.timeout(10000),
      });
      rateLimit = parseRateLimit(userRes.headers);
      const oauthScopes = userRes.headers.get('x-oauth-scopes') ?? '';

      if (!userRes.ok) {
        const err = explainGitHubHttpError(userRes.status, userRes.headers, 'auth');
        checks.push({ id: 'auth', label: '2. GitHub API authentication', status: 'failed', detail: err.message, resolution: err.resolution });
        checks.push(
          { id: 'repository', label: '3. Repository accessibility', status: 'not_tested', detail: 'Blocked by authentication failure.' },
          { id: 'workflow', label: '4. Workflow file availability', status: 'not_tested', detail: 'Blocked by authentication failure.' },
          { id: 'dispatch_permission', label: '5. Workflow dispatch permission', status: 'not_tested', detail: 'Blocked by authentication failure.' },
          { id: 'execution', label: '6. Worker execution status', status: 'not_tested', detail: 'Blocked by authentication failure.' },
          { id: 'artifacts', label: '7. Artifact availability', status: 'not_tested', detail: 'Blocked by authentication failure.' },
        );
        return {
          overallStatus: 'failed',
          statusLabel: diagnosticStatusLabel('failed'),
          message: err.message,
          checkedAt,
          checks,
          rateLimit,
          usage,
          latestRun: null,
          troubleshooting: err.resolution,
        };
      }
      const userData = (await userRes.json()) as { login?: string };
      checks.push({
        id: 'auth',
        label: '2. GitHub API authentication',
        status: 'passed',
        detail: `Authenticated as GitHub user "${userData.login ?? 'unknown'}".`,
      });

      // Check 3: Repository accessibility
      const repoUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
      const repoRes = await fetch(repoUrl, {
        headers: this.getHeaders(cfg.token),
        signal: AbortSignal.timeout(10000),
      });
      rateLimit = parseRateLimit(repoRes.headers);
      if (!repoRes.ok) {
        const err = explainGitHubHttpError(repoRes.status, repoRes.headers, 'repo');
        checks.push({ id: 'repository', label: '3. Repository accessibility', status: 'failed', detail: err.message, resolution: err.resolution });
        checks.push(
          { id: 'workflow', label: '4. Workflow file availability', status: 'not_tested', detail: 'Blocked by repository access error.' },
          { id: 'dispatch_permission', label: '5. Workflow dispatch permission', status: 'not_tested', detail: 'Blocked by repository access error.' },
          { id: 'execution', label: '6. Worker execution status', status: 'not_tested', detail: 'Blocked by repository access error.' },
          { id: 'artifacts', label: '7. Artifact availability', status: 'not_tested', detail: 'Blocked by repository access error.' },
        );
        return {
          overallStatus: 'failed',
          statusLabel: diagnosticStatusLabel('failed'),
          message: err.message,
          checkedAt,
          checks,
          rateLimit,
          usage,
          latestRun: null,
          troubleshooting: err.resolution,
        };
      }
      const repoData = (await repoRes.json()) as { default_branch?: string; private?: boolean; permissions?: { push?: boolean } };
      checks.push({
        id: 'repository',
        label: '3. Repository accessibility',
        status: 'passed',
        detail: `Accessible (${repoData.private ? 'private' : 'public'} repo · default branch: ${repoData.default_branch ?? 'unknown'}).`,
      });

      // Check 4: Workflow file availability
      const wfUrl = `${repoUrl}/actions/workflows/${encodeURIComponent(cfg.workflowFile)}`;
      const wfRes = await fetch(wfUrl, {
        headers: this.getHeaders(cfg.token),
        signal: AbortSignal.timeout(10000),
      });
      rateLimit = parseRateLimit(wfRes.headers);
      if (!wfRes.ok) {
        const err = explainGitHubHttpError(wfRes.status, wfRes.headers, 'workflow');
        checks.push({ id: 'workflow', label: '4. Workflow file availability', status: 'failed', detail: err.message, resolution: err.resolution });
        checks.push(
          { id: 'dispatch_permission', label: '5. Workflow dispatch permission', status: 'not_tested', detail: 'Workflow must exist first.' },
          { id: 'execution', label: '6. Worker execution status', status: 'not_tested', detail: 'Workflow unavailable.' },
          { id: 'artifacts', label: '7. Artifact availability', status: 'not_tested', detail: 'Workflow unavailable.' },
        );
        return {
          overallStatus: 'workflow_unavailable',
          statusLabel: diagnosticStatusLabel('workflow_unavailable'),
          message: err.message,
          checkedAt,
          checks,
          rateLimit,
          usage,
          latestRun: null,
          troubleshooting: err.resolution,
        };
      }
      const wfData = (await wfRes.json()) as { state?: string; name?: string; path?: string };
      const wfActive = wfData.state === 'active';
      checks.push({
        id: 'workflow',
        label: '4. Workflow file availability',
        status: wfActive ? 'passed' : 'warning',
        detail: `Found "${wfData.name ?? cfg.workflowFile}" (${wfData.path ?? cfg.workflowFile}) · state: ${wfData.state ?? 'unknown'}.`,
        resolution: wfActive ? null : 'Enable the workflow in GitHub -> Actions before dispatching runs.',
      });

      // Check 5: Workflow dispatch permission check (never triggers a run unnecessarily)
      const isClassicToken = Boolean(oauthScopes);
      const hasClassicWorkflowScope = oauthScopes.split(',').map((s) => s.trim()).includes('workflow');
      const runsRes = await fetch(`${wfUrl}/runs?per_page=1`, {
        headers: this.getHeaders(cfg.token),
        signal: AbortSignal.timeout(10000),
      });
      rateLimit = parseRateLimit(runsRes.headers);

      if (runsRes.status === 403) {
        const err = explainGitHubHttpError(runsRes.status, runsRes.headers, 'dispatch');
        checks.push({
          id: 'dispatch_permission',
          label: '5. Workflow dispatch permission',
          status: 'failed',
          detail: err.message,
          resolution: err.resolution,
        });
      } else if (!wfActive) {
        checks.push({
          id: 'dispatch_permission',
          label: '5. Workflow dispatch permission',
          status: 'warning',
          detail: `Workflow state is "${wfData.state ?? 'inactive'}"; cannot dispatch until enabled.`,
          resolution: 'Open GitHub Actions tab and enable this workflow.',
        });
      } else if (isClassicToken && !hasClassicWorkflowScope) {
        checks.push({
          id: 'dispatch_permission',
          label: '5. Workflow dispatch permission',
          status: 'warning',
          detail: 'Classic PAT detected without "workflow" scope; dispatch may return HTTP 403.',
          resolution: 'Prefer a fine-grained PAT restricted to this repo with Actions: Read and write.',
        });
      } else {
        checks.push({
          id: 'dispatch_permission',
          label: '5. Workflow dispatch permission',
          status: 'passed',
          detail: isClassicToken
            ? 'Classic token includes workflow scope.'
            : 'Fine-grained PAT verified for Actions read access. Write dispatch permission is confirmed on first run.',
        });
      }

      // Check 6 & 7: Latest execution status & artifact availability
      let latestRun: WorkerDiagnosticsReport['latestRun'] = null;
      let overallStatus: DiagnosticOverallStatus = wfActive ? 'connected' : 'workflow_unavailable';

      if (runsRes.ok) {
        const runsData = (await runsRes.json()) as {
          workflow_runs?: Array<{
            id?: number;
            status?: string;
            conclusion?: string | null;
            html_url?: string;
          }>;
        };
        const first = runsData.workflow_runs?.[0];
        if (first && first.id) {
          const runId = String(first.id);
          let artifactCount = 0;
          const artRes = await fetch(`${repoUrl}/actions/runs/${encodeURIComponent(runId)}/artifacts`, {
            headers: this.getHeaders(cfg.token),
            signal: AbortSignal.timeout(10000),
          });
          if (artRes.ok) {
            const artData = (await artRes.json()) as { total_count?: number; artifacts?: unknown[] };
            artifactCount = artData.total_count ?? artData.artifacts?.length ?? 0;
          }

          latestRun = {
            id: runId,
            status: first.status ?? null,
            conclusion: first.conclusion ?? null,
            url: first.html_url ?? null,
            artifactCount,
          };

          checks.push({
            id: 'execution',
            label: '6. Worker execution status',
            status:
              first.status === 'in_progress' || first.status === 'queued'
                ? 'warning'
                : first.conclusion === 'success'
                  ? 'passed'
                  : 'failed',
            detail: `Latest run #${runId}: ${first.status ?? 'unknown'}${first.conclusion ? ` (${first.conclusion})` : ''}.`,
          });

          checks.push({
            id: 'artifacts',
            label: '7. Artifact availability',
            status: artifactCount > 0 ? 'passed' : 'not_tested',
            detail:
              artifactCount > 0
                ? `${artifactCount} artifact bundle(s) uploaded on run #${runId}.`
                : `No artifacts uploaded on run #${runId} yet.`,
          });

          if (first.status === 'in_progress' || first.status === 'queued') {
            overallStatus = 'running';
          } else if (first.status === 'completed' && first.conclusion === 'success') {
            overallStatus = 'completed';
          } else if (first.status === 'completed' && first.conclusion && first.conclusion !== 'success') {
            overallStatus = 'failed';
          }
        } else {
          checks.push({
            id: 'execution',
            label: '6. Worker execution status',
            status: 'not_tested',
            detail: 'No workflow runs have executed yet.',
          });
          checks.push({
            id: 'artifacts',
            label: '7. Artifact availability',
            status: 'not_tested',
            detail: 'Artifacts will appear after the first render test runs.',
          });
        }
      } else {
        checks.push({
          id: 'execution',
          label: '6. Worker execution status',
          status: 'failed',
          detail: `Could not list workflow runs (HTTP ${runsRes.status}).`,
        });
        checks.push({
          id: 'artifacts',
          label: '7. Artifact availability',
          status: 'not_tested',
          detail: 'Run status unavailable.',
        });
      }

      // Optional non-fatal check for GitHub Actions usage (usually requires user/org billing scope)
      try {
        const usageRes = await fetch(`https://api.github.com/users/${encodeURIComponent(cfg.owner)}/settings/billing/actions`, {
          headers: this.getHeaders(cfg.token),
          signal: AbortSignal.timeout(5000),
        });
        if (usageRes.ok) {
          const billing = (await usageRes.json()) as {
            total_minutes_used?: number;
            included_minutes?: number;
          };
          if (typeof billing.total_minutes_used === 'number') {
            usage.available = true;
            usage.totalMinutesUsed = billing.total_minutes_used;
            usage.includedMinutes = typeof billing.included_minutes === 'number' ? billing.included_minutes : null;
            usage.note = 'Measured from GitHub Actions billing API (read-only).';
          }
        }
      } catch {
        // Leave usage.available = false honestly.
      }

      return {
        overallStatus,
        statusLabel: diagnosticStatusLabel(overallStatus),
        message:
          overallStatus === 'connected'
            ? `Connected to ${cfg.owner}/${cfg.repo}. Ready to dispatch the first Synfig + FFmpeg test.`
            : overallStatus === 'running'
              ? `Connected. Workflow run #${latestRun?.id ?? '?'} is currently running.`
              : overallStatus === 'completed'
                ? `Connected. Latest workflow run #${latestRun?.id ?? '?'} completed successfully.`
                : overallStatus === 'failed'
                  ? `Connected, but latest run #${latestRun?.id ?? '?'} ended with "${latestRun?.conclusion ?? 'failure'}".`
                  : `Workflow "${cfg.workflowFile}" is not currently active.`,
        checkedAt,
        checks,
        rateLimit,
        usage,
        latestRun,
        troubleshooting: null,
      };
    } catch (error) {
      checks.push({
        id: 'auth',
        label: '2. GitHub API authentication',
        status: 'failed',
        detail: error instanceof Error ? error.message : 'Network error contacting GitHub API.',
        resolution: 'Confirm outbound HTTPS access to api.github.com and retry.',
      });
      return {
        overallStatus: 'failed',
        statusLabel: diagnosticStatusLabel('failed'),
        message: `Network error contacting GitHub API: ${error instanceof Error ? error.message : 'unknown error'}.`,
        checkedAt,
        checks,
        rateLimit,
        usage,
        latestRun: null,
        troubleshooting: 'Check server internet access to api.github.com.',
      };
    }
  }

  public async checkAvailability(): Promise<WorkerAvailabilityResult> {
    const diag = await this.runDiagnostics();
    const cfg = readGitHubConfig();
    const statusMap: Record<DiagnosticOverallStatus, WorkerAvailabilityResult['status']> = {
      not_configured: 'worker_not_configured',
      configuration_incomplete: 'worker_not_configured',
      connected: 'ready',
      running: 'ready',
      completed: 'ready',
      workflow_unavailable: 'unreachable',
      failed: diag.checks.some((c) => c.id === 'auth' && c.status === 'failed') ? 'auth_error' : 'unreachable',
    };
    return {
      configured: diag.overallStatus !== 'not_configured' && diag.overallStatus !== 'configuration_incomplete',
      reachable: diag.overallStatus === 'connected' || diag.overallStatus === 'running' || diag.overallStatus === 'completed',
      status: statusMap[diag.overallStatus],
      message: diag.message,
      checkedAt: diag.checkedAt,
      details: {
        repository: cfg.owner && cfg.repo ? `${cfg.owner}/${cfg.repo}` : undefined,
        workflowFile: cfg.workflowFile,
        workflowState: diag.checks.find((c) => c.id === 'workflow')?.detail,
        latestRunId: diag.latestRun?.id ?? null,
        latestRunStatus: diag.latestRun?.status ?? null,
        latestRunConclusion: diag.latestRun?.conclusion ?? null,
        latestRunUrl: diag.latestRun?.url ?? null,
      },
    };
  }

  public async dispatchEngineTest(
    job: RenderJob,
    action: Exclude<JobActionType, 'provider-capability-audit'>,
  ): Promise<WorkerDispatchResult> {
    const summary = this.getConfiguration();
    const cfg = readGitHubConfig();

    if (!summary.configured) {
      return {
        accepted: false,
        externalRunId: null,
        externalRunUrl: null,
        errorCode: 'worker_not_configured',
        message: `Worker not configured. Set ${summary.missingEnvVars.join(', ')} on the server before running a remote render test.`,
        troubleshooting: 'Follow the GitHub Worker Setup guide to configure backend environment variables.',
      };
    }

    if (action !== 'probe-only' && action !== 'synfig-ffmpeg-smoke-test') {
      return {
        accepted: false,
        externalRunId: null,
        externalRunUrl: null,
        errorCode: 'unsupported_action',
        message: `Action "${action}" is not allowed on the remote worker.`,
      };
    }

    try {
      const dispatchUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${encodeURIComponent(cfg.workflowFile)}/dispatches`;
      const res = await fetch(dispatchUrl, {
        method: 'POST',
        headers: {
          ...this.getHeaders(cfg.token),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ref: cfg.branch,
          inputs: {
            job_id: job.id,
            action,
          },
        }),
        signal: AbortSignal.timeout(12000),
      });

      if (res.status !== 204) {
        const err = explainGitHubHttpError(res.status, res.headers, 'dispatch');
        const bodyText = await res.text().catch(() => '');
        return {
          accepted: false,
          externalRunId: null,
          externalRunUrl: null,
          errorCode: err.code,
          message: `${err.message}${bodyText ? ` ${bodyText.slice(0, 180)}` : ''}`,
          troubleshooting: err.resolution,
        };
      }

      // Briefly poll once (non-blocking retry up to 3x) to capture the actual run ID immediately when GitHub creates it.
      let detectedRunId: string | null = null;
      let detectedRunUrl: string | null = `https://github.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${encodeURIComponent(cfg.workflowFile)}`;

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await new Promise((r) => setTimeout(r, 1500));
        const lookup = await this.findRunForJob(cfg, job.id, job.createdAt);
        if (lookup?.id) {
          detectedRunId = lookup.id;
          detectedRunUrl = lookup.html_url ?? detectedRunUrl;
          break;
        }
      }

      return {
        accepted: true,
        externalRunId: detectedRunId,
        externalRunUrl: detectedRunUrl,
        message: detectedRunId
          ? `Dispatched "${action}" — GitHub Actions run #${detectedRunId} started on ${cfg.owner}/${cfg.repo}.`
          : `Dispatched "${action}" to ${cfg.owner}/${cfg.repo} (${cfg.branch}). Run ID will appear on next status poll.`,
      };
    } catch (error) {
      return {
        accepted: false,
        externalRunId: null,
        externalRunUrl: null,
        errorCode: 'dispatch_failed',
        message: `Network error dispatching GitHub Actions workflow: ${error instanceof Error ? error.message : 'unknown error'}.`,
        troubleshooting: 'Check outbound HTTPS connectivity to api.github.com and retry.',
      };
    }
  }

  private async findRunForJob(
    cfg: GitHubEnvConfig,
    jobId: string,
    createdAtIso: string,
  ): Promise<{ id: string; status: string; conclusion: string | null; html_url: string | null } | null> {
    const listUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${encodeURIComponent(cfg.workflowFile)}/runs?per_page=15`;
    const res = await fetch(listUrl, {
      headers: this.getHeaders(cfg.token),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      workflow_runs?: Array<{
        id?: number;
        display_title?: string;
        name?: string;
        status?: string;
        conclusion?: string | null;
        html_url?: string;
        created_at?: string;
      }>;
    };
    const runs = data.workflow_runs ?? [];
    const exactMatch = runs.find(
      (r) =>
        (r.display_title && r.display_title.includes(jobId)) ||
        (r.name && r.name.includes(jobId)),
    );
    if (exactMatch?.id) {
      return {
        id: String(exactMatch.id),
        status: exactMatch.status ?? 'unknown',
        conclusion: exactMatch.conclusion ?? null,
        html_url: exactMatch.html_url ?? null,
      };
    }
    const createdMs = new Date(createdAtIso).getTime();
    const timeMatch = runs.find((run) => {
      const runMs = run.created_at ? new Date(run.created_at).getTime() : 0;
      return runMs >= createdMs - 15_000;
    });
    if (timeMatch?.id) {
      return {
        id: String(timeMatch.id),
        status: timeMatch.status ?? 'unknown',
        conclusion: timeMatch.conclusion ?? null,
        html_url: timeMatch.html_url ?? null,
      };
    }
    return null;
  }

  public async fetchJobStatus(job: RenderJob): Promise<WorkerRunStatusResult> {
    const summary = this.getConfiguration();
    const cfg = readGitHubConfig();
    if (!summary.configured) {
      return {
        found: false,
        externalRunId: null,
        status: 'unknown',
        conclusion: null,
        externalRunUrl: null,
        message: 'Worker not configured.',
        artifacts: [],
      };
    }

    try {
      let runId = job.externalRunId;
      let runUrl = job.externalRunUrl;
      let ghStatus = 'unknown';
      let conclusion: string | null = null;

      if (runId && /^\d+$/.test(runId)) {
        const url = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/runs/${encodeURIComponent(runId)}`;
        const res = await fetch(url, {
          headers: this.getHeaders(cfg.token),
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
          const err = explainGitHubHttpError(res.status, res.headers, 'workflow');
          return {
            found: false,
            externalRunId: runId,
            status: 'unknown',
            conclusion: null,
            externalRunUrl: runUrl,
            message: err.message,
            artifacts: [],
          };
        }
        const run = (await res.json()) as {
          status?: string;
          conclusion?: string | null;
          html_url?: string;
        };
        ghStatus = run.status ?? 'unknown';
        conclusion = run.conclusion ?? null;
        runUrl = run.html_url ?? runUrl;
      } else {
        const match = await this.findRunForJob(cfg, job.id, job.createdAt);
        if (!match) {
          return {
            found: false,
            externalRunId: null,
            status: 'queued',
            conclusion: null,
            externalRunUrl: runUrl,
            message: 'Waiting for GitHub Actions to register the dispatched workflow run.',
            artifacts: [],
          };
        }
        runId = match.id;
        ghStatus = match.status;
        conclusion = match.conclusion;
        runUrl = match.html_url ?? runUrl;
      }

      const artifacts: WorkerArtifactInfo[] = [];
      if (runId && /^\d+$/.test(runId)) {
        const artUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/runs/${encodeURIComponent(runId)}/artifacts`;
        const artRes = await fetch(artUrl, {
          headers: this.getHeaders(cfg.token),
          signal: AbortSignal.timeout(10000),
        });
        if (artRes.ok) {
          const artData = (await artRes.json()) as {
            artifacts?: Array<{
              id?: number;
              name?: string;
              size_in_bytes?: number;
              expired?: boolean;
              archive_download_url?: string;
            }>;
          };
          for (const item of artData.artifacts ?? []) {
            if (!item.id) continue;
            artifacts.push({
              id: String(item.id),
              name: item.name ?? 'artifact',
              sizeBytes: item.size_in_bytes ?? 0,
              expired: Boolean(item.expired),
              url: runUrl,
              downloadUrl: item.archive_download_url ?? null,
            });
          }
        }
      }

      let mappedStatus: WorkerRunStatusResult['status'] = 'unknown';
      if (ghStatus === 'queued' || ghStatus === 'requested' || ghStatus === 'waiting') {
        mappedStatus = 'queued';
      } else if (ghStatus === 'in_progress') {
        mappedStatus = 'running';
      } else if (ghStatus === 'completed') {
        if (conclusion === 'success') mappedStatus = 'completed';
        else if (conclusion === 'cancelled') mappedStatus = 'cancelled';
        else mappedStatus = 'failed';
      }

      return {
        found: true,
        externalRunId: runId ?? null,
        status: mappedStatus,
        conclusion,
        externalRunUrl: runUrl,
        message: `GitHub Actions run #${runId}: ${ghStatus}${conclusion ? ` (${conclusion})` : ''}.`,
        artifacts,
      };
    } catch (error) {
      return {
        found: false,
        externalRunId: job.externalRunId,
        status: 'unknown',
        conclusion: null,
        externalRunUrl: job.externalRunUrl,
        message: `Error polling GitHub Actions: ${error instanceof Error ? error.message : 'unknown error'}.`,
        artifacts: [],
      };
    }
  }

  public async fetchJobLogs(runId: string): Promise<{ ok: boolean; logs: string; message: string }> {
    const cfg = readGitHubConfig();
    if (!this.getConfiguration().configured || !/^\d+$/.test(runId)) {
      return { ok: false, logs: '', message: 'Worker not configured or invalid run ID.' };
    }
    try {
      const jobsUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/runs/${encodeURIComponent(runId)}/jobs`;
      const jobsRes = await fetch(jobsUrl, {
        headers: this.getHeaders(cfg.token),
        signal: AbortSignal.timeout(10000),
      });
      if (!jobsRes.ok) {
        return { ok: false, logs: '', message: `Job list request returned HTTP ${jobsRes.status}.` };
      }
      const jobsData = (await jobsRes.json()) as {
        jobs?: Array<{ id?: number; name?: string; conclusion?: string | null; steps?: Array<{ name?: string; status?: string; conclusion?: string | null }> }>;
      };
      const job = jobsData.jobs?.[0];
      if (!job?.id) {
        return { ok: false, logs: '', message: 'No jobs recorded inside this workflow run yet.' };
      }

      const logUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/jobs/${encodeURIComponent(String(job.id))}/logs`;
      const logRes = await fetch(logUrl, {
        headers: this.getHeaders(cfg.token),
        signal: AbortSignal.timeout(15000),
        redirect: 'follow',
      });
      if (logRes.ok) {
        const text = await logRes.text();
        // Scrub any accidental token substring before returning logs.
        const scrubbed = cfg.token ? text.split(cfg.token).join('[REDACTED]') : text;
        return {
          ok: true,
          logs: scrubbed.slice(-12000),
          message: `Retrieved execution logs for job "${job.name ?? job.id}".`,
        };
      }

      // Fallback to structured step summary if raw logs are unavailable
      const stepLines = (job.steps ?? []).map(
        (s) => `${s.name ?? 'step'}: ${s.status ?? 'unknown'}${s.conclusion ? ` (${s.conclusion})` : ''}`,
      );
      return {
        ok: stepLines.length > 0,
        logs: stepLines.join('\n'),
        message: `Raw log download returned HTTP ${logRes.status}; showing step summary.`,
      };
    } catch (error) {
      return {
        ok: false,
        logs: '',
        message: `Failed to retrieve GitHub Actions logs: ${error instanceof Error ? error.message : 'network error'}.`,
      };
    }
  }

  public async downloadArtifactArchive(
    artifactId: string,
  ): Promise<{ ok: boolean; data?: Buffer; message: string }> {
    const cfg = readGitHubConfig();
    if (!this.getConfiguration().configured || !/^\d+$/.test(artifactId)) {
      return { ok: false, message: 'Worker not configured or invalid artifact ID.' };
    }
    try {
      const url = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/artifacts/${encodeURIComponent(artifactId)}/zip`;
      const res = await fetch(url, {
        headers: this.getHeaders(cfg.token),
        signal: AbortSignal.timeout(30000),
        redirect: 'follow',
      });
      if (!res.ok) {
        const err = explainGitHubHttpError(res.status, res.headers, 'workflow');
        return { ok: false, message: `Artifact download failed: ${err.message}` };
      }
      const arrayBuf = await res.arrayBuffer();
      if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > 50 * 1024 * 1024) {
        return { ok: false, message: `Artifact archive size out of safe bounds (${arrayBuf.byteLength} bytes).` };
      }
      return {
        ok: true,
        data: Buffer.from(arrayBuf),
        message: `Downloaded artifact archive (${arrayBuf.byteLength} bytes).`,
      };
    } catch (error) {
      return {
        ok: false,
        message: `Artifact download error: ${error instanceof Error ? error.message : 'network error'}.`,
      };
    }
  }

  public async cancelJob(job: RenderJob): Promise<{ cancelled: boolean; message: string }> {
    const cfg = readGitHubConfig();
    if (!this.getConfiguration().configured) {
      return { cancelled: false, message: 'Worker not configured.' };
    }
    if (!job.externalRunId || !/^\d+$/.test(job.externalRunId)) {
      return { cancelled: false, message: 'No external GitHub Actions run ID recorded yet.' };
    }
    try {
      const url = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/runs/${encodeURIComponent(job.externalRunId)}/cancel`;
      const res = await fetch(url, {
        method: 'POST',
        headers: this.getHeaders(cfg.token),
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 202) {
        return { cancelled: true, message: `Cancel requested for GitHub Actions run #${job.externalRunId}.` };
      }
      return { cancelled: false, message: `GitHub Actions cancel returned HTTP ${res.status}.` };
    } catch (error) {
      return { cancelled: false, message: error instanceof Error ? error.message : 'Cancel request failed.' };
    }
  }
}
