/**
 * FrameForge Phase 2 — Cloudflare Worker Core Handler
 *
 * Pure Web Standard implementation (Web Crypto + Fetch) with zero Node-only APIs.
 * Coordinates automation between FrameForge Dashboard and GitHub Actions.
 * Rendering NEVER executes inside Cloudflare Workers — GitHub Actions performs
 * Synfig + FFmpeg rendering on Ubuntu Linux.
 *
 * Persistence note: This Worker does NOT pretend in-memory Maps are durable.
 * Run state and artifacts are correlated authoritatively against GitHub Actions
 * using exact workflow, branch, event, job_id title, and artifact name checks.
 */

export interface WorkersAiBinding {
  run: (
    model: string,
    inputs: {
      multipart: {
        body: ReadableStream<Uint8Array> | null;
        contentType: string;
      };
    },
  ) => Promise<unknown>;
}

export interface CloudflareWorkerEnv {
  // Server-side secrets (configured via `wrangler secret put` — NEVER in frontend code)
  GITHUB_TOKEN?: string;
  FRAMEFORGE_API_KEY?: string;

  // Non-secret variables (configured in wrangler.toml [vars] or Cloudflare Dashboard)
  GITHUB_REPO_OWNER?: string;
  GITHUB_REPO_NAME?: string;
  GITHUB_WORKFLOW_FILE?: string;
  GITHUB_BRANCH?: string;

  // Optional Workers AI binding configured via [ai] binding = "AI" in wrangler.toml
  AI?: WorkersAiBinding;

  // Comma-separated allowlist of exact dashboard origins (e.g. "https://app.example.com")
  ALLOWED_ORIGINS?: string;
}

export const FLUX_WORKERS_AI_MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
const MAX_AI_MULTIPART_BYTES = 22 * 1024 * 1024;
const MAX_AI_REFERENCE_IMAGES = 4;
const MAX_AI_SINGLE_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_AI_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MIN_AI_DIM = 256;
const MAX_AI_DIM = 1536;

export const API_VERSION = '2.0.0';
const MAX_REQUEST_BYTES = 64 * 1024;
const GITHUB_TIMEOUT_MS = 12_000;
const ARTIFACT_MAX_BYTES = 50 * 1024 * 1024;

const ALLOWED_ACTIONS = new Set(['synfig-ffmpeg-smoke-test', 'probe-only']);
const ALLOWED_PRODUCTION_MODES = new Set(['2d_cartoon']);
const JOB_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const NUMERIC_ID_RE = /^\d+$/;

interface ResolvedConfig {
  githubToken: string;
  apiKey: string;
  owner: string;
  repo: string;
  workflowFile: string;
  branch: string;
  allowedOrigins: string[];
  githubConfigured: boolean;
  authConfigured: boolean;
  missing: string[];
}

export function resolveConfig(env: CloudflareWorkerEnv): ResolvedConfig {
  const githubToken = (env.GITHUB_TOKEN ?? '').trim();
  const apiKey = (env.FRAMEFORGE_API_KEY ?? '').trim();
  const owner = (env.GITHUB_REPO_OWNER ?? '').trim();
  const repo = (env.GITHUB_REPO_NAME ?? '').trim();
  const workflowFile = (env.GITHUB_WORKFLOW_FILE ?? 'engine-test-lab.yml').trim() || 'engine-test-lab.yml';
  const branch = (env.GITHUB_BRANCH ?? 'main').trim() || 'main';
  const allowedOrigins = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    // Explicitly ignore wildcard origins even if misconfigured in Dashboard
    .filter((s) => Boolean(s) && s !== '*');

  const missing: string[] = [];
  if (!githubToken) missing.push('GITHUB_TOKEN');
  if (!owner) missing.push('GITHUB_REPO_OWNER');
  if (!repo) missing.push('GITHUB_REPO_NAME');
  if (!workflowFile) missing.push('GITHUB_WORKFLOW_FILE');
  if (!branch) missing.push('GITHUB_BRANCH');

  const validSegments =
    (!owner || SAFE_SEGMENT_RE.test(owner)) &&
    (!repo || SAFE_SEGMENT_RE.test(repo)) &&
    SAFE_SEGMENT_RE.test(workflowFile) &&
    SAFE_SEGMENT_RE.test(branch);

  return {
    githubToken,
    apiKey,
    owner,
    repo,
    workflowFile,
    branch,
    allowedOrigins,
    githubConfigured: missing.length === 0 && validSegments,
    authConfigured: apiKey.length >= 16,
    missing: !validSegments ? [...missing, 'INVALID_REPO_SEGMENT'] : missing,
  };
}

export function redactSecrets(input: string, cfg: ResolvedConfig): string {
  let out = input;
  if (cfg.githubToken) {
    out = out.split(cfg.githubToken).join('[REDACTED]');
  }
  if (cfg.apiKey) {
    out = out.split(cfg.apiKey).join('[REDACTED]');
  }
  // Redact common GitHub token patterns defensively.
  out = out.replace(/\b(gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g, '[REDACTED]');
  return out;
}

function buildCorsHeaders(request: Request, cfg: ResolvedConfig): {
  headers: Record<string, string>;
  originAllowed: boolean;
} {
  const origin = request.headers.get('Origin');
  if (!origin) {
    // Non-browser server-to-server call (no Origin header)
    return { headers: { Vary: 'Origin' }, originAllowed: true };
  }
  const normalized = origin.replace(/\/+$/, '');
  const allowed = cfg.allowedOrigins.includes(normalized);
  if (!allowed) {
    return { headers: { Vary: 'Origin' }, originAllowed: false };
  }
  return {
    originAllowed: true,
    headers: {
      'Access-Control-Allow-Origin': normalized,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    },
  };
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders,
    },
  });
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const digestA = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(a)));
  const digestB = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(b)));
  if (digestA.length !== digestB.length) return false;
  let diff = 0;
  for (let i = 0; i < digestA.length; i += 1) {
    diff |= digestA[i] ^ digestB[i];
  }
  return diff === 0;
}

async function verifyAuth(
  request: Request,
  cfg: ResolvedConfig,
): Promise<{ ok: boolean; status: number; message: string }> {
  if (!cfg.authConfigured) {
    return {
      ok: false,
      status: 503,
      message:
        'Worker authentication is not configured. Set FRAMEFORGE_API_KEY (minimum 16 characters) as a Cloudflare Worker secret.',
    };
  }
  const authHeader = request.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return {
      ok: false,
      status: 401,
      message: 'Missing Authorization Bearer token.',
    };
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return { ok: false, status: 401, message: 'Empty Authorization Bearer token.' };
  }
  const matches = await constantTimeEqual(token, cfg.apiKey);
  if (!matches) {
    return { ok: false, status: 401, message: 'Invalid API key.' };
  }
  return { ok: true, status: 200, message: 'Authenticated.' };
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'FrameForge-Cloudflare-Worker/2.0',
  };
}

function parseRateLimit(headers: Headers) {
  const remaining = headers.get('x-ratelimit-remaining');
  const limit = headers.get('x-ratelimit-limit');
  const reset = headers.get('x-ratelimit-reset');
  return {
    remaining: remaining !== null ? Number(remaining) : null,
    limit: limit !== null ? Number(limit) : null,
    reset_at: reset ? new Date(Number(reset) * 1000).toISOString() : null,
  };
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = GITHUB_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface GitHubRunSummary {
  id: number;
  name?: string;
  display_title?: string;
  event?: string;
  path?: string;
  head_branch?: string;
  status?: string;
  conclusion?: string | null;
  html_url?: string;
  created_at?: string;
  updated_at?: string;
}

interface GitHubArtifactSummary {
  id: number;
  name: string;
  size_in_bytes: number;
  expired: boolean;
  created_at?: string;
  expires_at?: string;
}

function runMatchesJobStrict(
  run: GitHubRunSummary,
  jobId: string,
  cfg: ResolvedConfig,
): boolean {
  if (run.event && run.event !== 'workflow_dispatch') return false;
  if (run.head_branch && run.head_branch !== cfg.branch) return false;
  if (run.path && !run.path.endsWith(`/${cfg.workflowFile}`) && run.path !== cfg.workflowFile) {
    return false;
  }

  // Exact run-name pattern from .github/workflows/engine-test-lab.yml:
  // run-name: "Frameforge 2D Test · ${{ inputs.job_id }} (${{ inputs.action }})"
  const title = `${run.display_title ?? ''} ${run.name ?? ''}`;
  const exactToken = new RegExp(`(?:^|[^a-zA-Z0-9_-])${jobId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-zA-Z0-9_-])`);
  return exactToken.test(title);
}

function artifactMatchesJob(artifact: GitHubArtifactSummary, jobId: string): boolean {
  // Exact artifact pattern from .github/workflows/engine-test-lab.yml:
  // name: engine-test-${{ inputs.job_id }}-${{ github.run_id }}
  return artifact.name.startsWith(`engine-test-${jobId}-`);
}

async function findCorrelatedRun(
  fetchImpl: typeof fetch,
  cfg: ResolvedConfig,
  jobId: string,
): Promise<{
  run: GitHubRunSummary | null;
  rateLimit: ReturnType<typeof parseRateLimit>;
  error?: string;
  httpStatus?: number;
}> {
  const url = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${encodeURIComponent(cfg.workflowFile)}/runs?event=workflow_dispatch&branch=${encodeURIComponent(cfg.branch)}&per_page=30`;
  const res = await fetchWithTimeout(fetchImpl, url, {
    method: 'GET',
    headers: githubHeaders(cfg.githubToken),
  });
  const rateLimit = parseRateLimit(res.headers);

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    return {
      run: null,
      rateLimit,
      httpStatus: res.status,
      error: redactSecrets(
        `GitHub API returned HTTP ${res.status} while discovering workflow run${raw ? `: ${raw.slice(0, 160)}` : ''}.`,
        cfg,
      ),
    };
  }

  const data = (await res.json()) as { workflow_runs?: GitHubRunSummary[] };
  const matches = (data.workflow_runs ?? []).filter((r) => runMatchesJobStrict(r, jobId, cfg));
  if (matches.length === 0) {
    return { run: null, rateLimit };
  }
  // Pick the newest matching run for this exact job_id.
  matches.sort((a, b) => {
    const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
    const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
    return tb - ta;
  });
  return { run: matches[0], rateLimit };
}

function mapJobStatus(
  ghStatus?: string,
  conclusion?: string | null,
): 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' {
  if (ghStatus === 'in_progress') return 'running';
  if (ghStatus === 'completed') {
    if (conclusion === 'success') return 'completed';
    if (conclusion === 'cancelled') return 'cancelled';
    return 'failed';
  }
  return 'queued';
}

function describeProgress(status: string, conclusion: string | null): string {
  switch (status) {
    case 'queued':
      return 'Queued on GitHub Actions Ubuntu runner (waiting for start).';
    case 'running':
      return 'Running Synfig + FFmpeg test workflow on remote Linux runner.';
    case 'completed':
      return conclusion === 'success'
        ? 'GitHub Actions render completed successfully.'
        : `GitHub Actions run finished with conclusion "${conclusion ?? 'unknown'}".`;
    case 'cancelled':
      return 'GitHub Actions workflow run was cancelled.';
    default:
      return 'GitHub Actions workflow run failed.';
  }
}

export async function handleWorkerRequest(
  request: Request,
  env: CloudflareWorkerEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const cfg = resolveConfig(env);
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const { headers: corsHeaders, originAllowed } = buildCorsHeaders(request, cfg);

  // Strict CORS preflight handling
  if (request.method === 'OPTIONS') {
    if (!originAllowed) {
      return jsonResponse({ error: 'Origin not allowed by CORS policy.' }, 403, { Vary: 'Origin' });
    }
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  // Reject disallowed browser origins on API routes
  if (request.headers.get('Origin') && !originAllowed && pathname !== '/health') {
    return jsonResponse({ error: 'Origin not allowed by CORS policy.' }, 403, { Vary: 'Origin' });
  }

  // 1. GET /health — Never leaks secrets or tokens
  if (request.method === 'GET' && pathname === '/health') {
    return jsonResponse(
      {
        status: cfg.githubConfigured && cfg.authConfigured ? 'ok' : 'degraded',
        worker: 'cloudflare',
        api_version: API_VERSION,
        github_configured: cfg.githubConfigured,
        auth_configured: cfg.authConfigured,
        ai_configured: Boolean(env.AI && typeof env.AI.run === 'function'),
        ai_model: FLUX_WORKERS_AI_MODEL,
        cors_configured: cfg.allowedOrigins.length > 0,
        missing_config: cfg.missing,
        target: cfg.owner && cfg.repo
          ? {
              owner: cfg.owner,
              repo: cfg.repo,
              workflow_file: cfg.workflowFile,
              branch: cfg.branch,
            }
          : null,
        persistence: {
          mode: 'stateless-github-correlated',
          durable_storage_configured: false,
          note: 'No D1, Durable Objects, or Queues bound yet. Free-first stateless coordination correlates jobs directly with GitHub Actions.',
        },
        timestamp: new Date().toISOString(),
      },
      200,
      corsHeaders,
    );
  }

  // All /api/* endpoints require strict authentication
  if (pathname.startsWith('/api/')) {
    const auth = await verifyAuth(request, cfg);
    if (!auth.ok) {
      return jsonResponse({ error: auth.message }, auth.status, corsHeaders);
    }
  }

  // 1b. POST /api/ai/image — Dedicated FLUX 2 Klein 4B image endpoint (separate from 2D GitHub bridge)
  if (request.method === 'POST' && pathname === '/api/ai/image') {
    if (!env.AI || typeof env.AI.run !== 'function') {
      return jsonResponse(
        {
          error: 'Cloudflare Workers AI binding (env.AI) is not configured on this Worker.',
          code: 'ai_binding_missing',
          model: FLUX_WORKERS_AI_MODEL,
        },
        503,
        corsHeaders,
      );
    }

    const reqContentType = (request.headers.get('Content-Type') ?? '').toLowerCase();
    if (!reqContentType.includes('multipart/form-data')) {
      return jsonResponse(
        { error: 'Expected multipart/form-data request for FLUX 2 Klein 4B.' },
        400,
        corsHeaders,
      );
    }

    const declaredLen = Number(request.headers.get('Content-Length') ?? '0');
    if (declaredLen > MAX_AI_MULTIPART_BYTES) {
      return jsonResponse(
        { error: `Multipart payload exceeds maximum allowed size (${MAX_AI_MULTIPART_BYTES} bytes).` },
        413,
        corsHeaders,
      );
    }

    let incomingForm: FormData;
    try {
      incomingForm = await request.formData();
    } catch {
      return jsonResponse({ error: 'Invalid multipart/form-data payload.' }, 400, corsHeaders);
    }

    const requestedModel = String(incomingForm.get('model') ?? FLUX_WORKERS_AI_MODEL).trim();
    if (requestedModel !== FLUX_WORKERS_AI_MODEL) {
      return jsonResponse(
        {
          error: `Unsupported model "${requestedModel.slice(0, 80)}". Only ${FLUX_WORKERS_AI_MODEL} is allowlisted.`,
        },
        400,
        corsHeaders,
      );
    }

    const prompt = String(incomingForm.get('prompt') ?? '').trim();
    if (!prompt || prompt.length > 2000) {
      return jsonResponse(
        { error: 'Field "prompt" is required and must be between 1 and 2000 characters.' },
        400,
        corsHeaders,
      );
    }

    const parseDim = (field: string, fallback: number): number | null => {
      const raw = incomingForm.get(field);
      if (raw === null || String(raw).trim() === '') return fallback;
      const num = Number(raw);
      if (!Number.isFinite(num)) return null;
      const rounded = Math.round(num);
      if (rounded < MIN_AI_DIM || rounded > MAX_AI_DIM) return null;
      return rounded;
    };

    const width = parseDim('width', 1024);
    const height = parseDim('height', 576);
    if (width === null || height === null) {
      return jsonResponse(
        { error: `Dimensions must be numbers between ${MIN_AI_DIM} and ${MAX_AI_DIM}.` },
        400,
        corsHeaders,
      );
    }

    // Disallow unsupported `steps` parameter (flux-2-klein-4b uses fixed 4-step distilled inference).
    if (incomingForm.has('steps') && String(incomingForm.get('steps') ?? '').trim() !== '') {
      return jsonResponse(
        { error: `${FLUX_WORKERS_AI_MODEL} uses fixed 4-step inference; "steps" cannot be overridden.` },
        400,
        corsHeaders,
      );
    }

    const forwardForm = new FormData();
    forwardForm.append('prompt', prompt);
    forwardForm.append('width', String(width));
    forwardForm.append('height', String(height));

    const seedRaw = incomingForm.get('seed');
    if (seedRaw !== null && String(seedRaw).trim() !== '') {
      const seedNum = Number(seedRaw);
      if (!Number.isInteger(seedNum) || seedNum < 0 || seedNum > 2_147_483_647) {
        return jsonResponse({ error: 'Field "seed" must be a non-negative 32-bit integer.' }, 400, corsHeaders);
      }
      forwardForm.append('seed', String(seedNum));
    }

    // Validate up to 4 optional reference images: input_image_0 .. input_image_3
    let refCount = 0;
    for (const [key, value] of incomingForm.entries()) {
      if (!key.startsWith('input_image_')) continue;
      const match = /^input_image_([0-3])$/.exec(key);
      if (!match) {
        return jsonResponse(
          { error: `Invalid reference image field "${key}". Only input_image_0 through input_image_3 are allowed (max ${MAX_AI_REFERENCE_IMAGES}).` },
          400,
          corsHeaders,
        );
      }
      if (typeof value === 'string') {
        return jsonResponse({ error: `Field "${key}" must be an image file upload.` }, 400, corsHeaders);
      }
      const mime = (value.type || '').toLowerCase().replace('image/jpg', 'image/jpeg');
      if (!ALLOWED_AI_IMAGE_TYPES.has(mime)) {
        return jsonResponse(
          { error: `Reference image "${key}" has unsupported MIME type "${mime || 'unknown'}". Allowed: image/png, image/jpeg, image/webp.` },
          400,
          corsHeaders,
        );
      }
      if (value.size <= 0 || value.size > MAX_AI_SINGLE_IMAGE_BYTES) {
        return jsonResponse(
          { error: `Reference image "${key}" size (${value.size} bytes) must be between 1 and ${MAX_AI_SINGLE_IMAGE_BYTES} bytes.` },
          400,
          corsHeaders,
        );
      }
      forwardForm.append(key, value, value.name || `${key}.png`);
      refCount += 1;
    }
    if (refCount > MAX_AI_REFERENCE_IMAGES) {
      return jsonResponse(
        { error: `At most ${MAX_AI_REFERENCE_IMAGES} reference images are permitted.` },
        400,
        corsHeaders,
      );
    }

    try {
      const formResponse = new Response(forwardForm);
      const multipartContentType = formResponse.headers.get('content-type') ?? 'multipart/form-data';
      const rawOutput = (await env.AI.run(FLUX_WORKERS_AI_MODEL, {
        multipart: {
          body: formResponse.body,
          contentType: multipartContentType,
        },
      })) as {
        image?: unknown;
        result?: { image?: unknown; usage?: Record<string, unknown> };
        usage?: Record<string, unknown>;
      } | null;

      const imageBase64 =
        typeof rawOutput?.image === 'string'
          ? rawOutput.image
          : typeof rawOutput?.result?.image === 'string'
            ? rawOutput.result.image
            : '';

      if (!imageBase64.trim()) {
        return jsonResponse(
          { error: 'Workers AI returned an empty or missing image payload.', code: 'empty_ai_image' },
          502,
          corsHeaders,
        );
      }

      const usage = rawOutput?.usage ?? rawOutput?.result?.usage ?? null;
      return jsonResponse(
        {
          ok: true,
          model: FLUX_WORKERS_AI_MODEL,
          image: imageBase64,
          reference_count: refCount,
          width,
          height,
          usage: usage && typeof usage === 'object' ? usage : null,
        },
        200,
        corsHeaders,
      );
    } catch (error) {
      const rawMsg = error instanceof Error ? error.message : 'Workers AI invocation failed.';
      const lower = rawMsg.toLowerCase();
      const isRateOrQuota =
        lower.includes('429') ||
        lower.includes('rate limit') ||
        lower.includes('quota') ||
        lower.includes('neuron') ||
        lower.includes('exceeded');
      return jsonResponse(
        {
          error: redactSecrets(`Workers AI error: ${rawMsg.slice(0, 260)}`, cfg),
          code: isRateOrQuota ? 'quota_or_rate_limited' : 'ai_provider_error',
        },
        isRateOrQuota ? 429 : 502,
        corsHeaders,
      );
    }
  }

  // 2. POST /api/jobs — Dispatch validated Synfig/FFmpeg smoke test or probe
  if (request.method === 'POST' && pathname === '/api/jobs') {
    if (!cfg.githubConfigured) {
      return jsonResponse(
        {
          error: `GitHub Worker configuration incomplete. Missing: ${cfg.missing.join(', ')}.`,
        },
        503,
        corsHeaders,
      );
    }

    const contentLength = Number(request.headers.get('Content-Length') ?? '0');
    if (contentLength > MAX_REQUEST_BYTES) {
      return jsonResponse({ error: `Request body exceeds ${MAX_REQUEST_BYTES} bytes.` }, 413, corsHeaders);
    }

    const rawText = await request.text();
    if (new TextEncoder().encode(rawText).byteLength > MAX_REQUEST_BYTES) {
      return jsonResponse({ error: `Request body exceeds ${MAX_REQUEST_BYTES} bytes.` }, 413, corsHeaders);
    }

    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return jsonResponse({ error: 'JSON object body required.' }, 400, corsHeaders);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body.' }, 400, corsHeaders);
    }

    // Explicitly block caller-supplied repository/workflow/branch/command overrides
    for (const forbiddenKey of ['repo', 'owner', 'repository', 'workflow', 'branch', 'command', 'shell']) {
      if (forbiddenKey in body) {
        return jsonResponse(
          { error: `Field "${forbiddenKey}" is not permitted. Target repository and workflow are locked on the Worker.` },
          400,
          corsHeaders,
        );
      }
    }

    const jobId = typeof body.job_id === 'string' ? body.job_id.trim() : '';
    const productionMode = typeof body.production_mode === 'string' ? body.production_mode.trim() : '';
    const action = typeof body.action === 'string' ? body.action.trim() : '';

    if (!JOB_ID_RE.test(jobId)) {
      return jsonResponse(
        { error: 'Invalid job_id. Use 3-80 alphanumeric, underscore, or hyphen characters.' },
        400,
        corsHeaders,
      );
    }
    if (!ALLOWED_PRODUCTION_MODES.has(productionMode)) {
      return jsonResponse(
        {
          error:
            'Unsupported production_mode for this GitHub Synfig worker. Keep 2D cartoon and realistic cinematic pipelines strictly separate.',
        },
        400,
        corsHeaders,
      );
    }
    if (!ALLOWED_ACTIONS.has(action)) {
      return jsonResponse(
        {
          error: 'Unsupported action. Accepted values for engine-test-lab.yml: "synfig-ffmpeg-smoke-test", "probe-only".',
        },
        400,
        corsHeaders,
      );
    }

    // Dispatch workflow_dispatch using EXACT workflow input names: job_id, action
    const dispatchUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${encodeURIComponent(cfg.workflowFile)}/dispatches`;

    try {
      const dispatchRes = await fetchWithTimeout(fetchImpl, dispatchUrl, {
        method: 'POST',
        headers: {
          ...githubHeaders(cfg.githubToken),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ref: cfg.branch,
          inputs: {
            job_id: jobId,
            action,
          },
        }),
      });

      const rateLimit = parseRateLimit(dispatchRes.headers);

      if (dispatchRes.status !== 204) {
        const errBody = await dispatchRes.text().catch(() => '');
        const hint =
          dispatchRes.status === 403
            ? ' Verify GITHUB_TOKEN has "Actions: Read and write" and "Metadata: Read" on this repository.'
            : dispatchRes.status === 404
              ? ' Verify GITHUB_REPO_OWNER, GITHUB_REPO_NAME, GITHUB_WORKFLOW_FILE, GITHUB_BRANCH, and repository access for GITHUB_TOKEN.'
              : '';
        const safeErr = redactSecrets(
          `GitHub workflow_dispatch rejected (HTTP ${dispatchRes.status})${errBody ? `: ${errBody.slice(0, 220)}` : ''}.${hint}`,
          cfg,
        );
        return jsonResponse(
          {
            dispatched: false,
            job_id: jobId,
            error: safeErr,
            rate_limit: rateLimit,
          },
          dispatchRes.status === 429 ? 429 : dispatchRes.status === 403 ? 403 : 502,
          corsHeaders,
        );
      }

      // HTTP 204 only proves GitHub accepted the dispatch — NOT that rendering finished.
      const discovered = await findCorrelatedRun(fetchImpl, cfg, jobId).catch(() => ({
        run: null,
        rateLimit,
      }));

      const now = new Date().toISOString();
      const workflowActionsUrl = `https://github.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${encodeURIComponent(cfg.workflowFile)}`;

      return jsonResponse(
        {
          dispatched: true,
          completed: false,
          job_id: jobId,
          production_mode: productionMode,
          action,
          github_run_id: discovered.run ? String(discovered.run.id) : null,
          github_run_url: discovered.run?.html_url ?? workflowActionsUrl,
          status: discovered.run ? mapJobStatus(discovered.run.status, discovered.run.conclusion) : 'queued',
          conclusion: discovered.run?.conclusion ?? null,
          message:
            'GitHub Actions accepted workflow_dispatch (HTTP 204). Render has not completed yet — poll GET /api/jobs/:id for live status.',
          rate_limit: discovered.rateLimit,
          created_at: now,
          updated_at: now,
        },
        202,
        corsHeaders,
      );
    } catch (error) {
      return jsonResponse(
        {
          dispatched: false,
          job_id: jobId,
          error: redactSecrets(
            `Network error calling GitHub Actions: ${error instanceof Error ? error.message : 'timeout or connection error'}.`,
            cfg,
          ),
        },
        504,
        corsHeaders,
      );
    }
  }

  // 3. GET /api/jobs/:id — Live correlated run status
  const jobMatch = /^\/api\/jobs\/([a-zA-Z0-9_-]{3,80})$/.exec(pathname);
  if (request.method === 'GET' && jobMatch) {
    if (!cfg.githubConfigured) {
      return jsonResponse(
        { error: `GitHub Worker configuration incomplete. Missing: ${cfg.missing.join(', ')}.` },
        503,
        corsHeaders,
      );
    }
    const jobId = jobMatch[1];
    try {
      const result = await findCorrelatedRun(fetchImpl, cfg, jobId);
      if (result.error) {
        return jsonResponse(
          { job_id: jobId, error: result.error, rate_limit: result.rateLimit },
          result.httpStatus === 403 ? 403 : 502,
          corsHeaders,
        );
      }
      if (!result.run) {
        return jsonResponse(
          {
            job_id: jobId,
            github_run_id: null,
            status: 'queued',
            conclusion: null,
            found: false,
            github_run_url: null,
            progress: 'No matching GitHub Actions run registered yet for this job ID.',
            created_at: null,
            updated_at: new Date().toISOString(),
            rate_limit: result.rateLimit,
            error: null,
          },
          200,
          corsHeaders,
        );
      }

      const mapped = mapJobStatus(result.run.status, result.run.conclusion);
      return jsonResponse(
        {
          job_id: jobId,
          github_run_id: String(result.run.id),
          status: mapped,
          conclusion: result.run.conclusion ?? null,
          found: true,
          github_run_url: result.run.html_url ?? null,
          progress: describeProgress(mapped, result.run.conclusion ?? null),
          created_at: result.run.created_at ?? null,
          updated_at: result.run.updated_at ?? new Date().toISOString(),
          rate_limit: result.rateLimit,
          error:
            mapped === 'failed'
              ? `GitHub Actions run #${result.run.id} ended with conclusion "${result.run.conclusion ?? 'failure'}".`
              : null,
          persistence_mode: 'stateless-github-correlated',
        },
        200,
        corsHeaders,
      );
    } catch (error) {
      return jsonResponse(
        {
          job_id: jobId,
          error: redactSecrets(
            `Error polling GitHub Actions: ${error instanceof Error ? error.message : 'network error'}.`,
            cfg,
          ),
        },
        504,
        corsHeaders,
      );
    }
  }

  // 4. GET /api/jobs/:id/artifacts — Authenticated artifact discovery (only after success!)
  const artifactsMatch = /^\/api\/jobs\/([a-zA-Z0-9_-]{3,80})\/artifacts$/.exec(pathname);
  if (request.method === 'GET' && artifactsMatch) {
    if (!cfg.githubConfigured) {
      return jsonResponse(
        { error: `GitHub Worker configuration incomplete. Missing: ${cfg.missing.join(', ')}.` },
        503,
        corsHeaders,
      );
    }
    const jobId = artifactsMatch[1];
    try {
      const correlated = await findCorrelatedRun(fetchImpl, cfg, jobId);
      if (correlated.error) {
        return jsonResponse(
          { job_id: jobId, ready: false, error: correlated.error, rate_limit: correlated.rateLimit },
          correlated.httpStatus === 403 ? 403 : 502,
          corsHeaders,
        );
      }
      if (!correlated.run) {
        return jsonResponse(
          {
            job_id: jobId,
            ready: false,
            github_run_id: null,
            artifacts: [],
            message: 'No matching GitHub Actions run found for this job ID yet.',
            rate_limit: correlated.rateLimit,
          },
          404,
          corsHeaders,
        );
      }

      const mapped = mapJobStatus(correlated.run.status, correlated.run.conclusion);
      if (mapped !== 'completed' || correlated.run.conclusion !== 'success') {
        return jsonResponse(
          {
            job_id: jobId,
            ready: false,
            github_run_id: String(correlated.run.id),
            status: mapped,
            conclusion: correlated.run.conclusion ?? null,
            artifacts: [],
            message: `Artifact is not ready. Run #${correlated.run.id} status is "${mapped}" (conclusion: ${correlated.run.conclusion ?? 'pending'}).`,
            rate_limit: correlated.rateLimit,
          },
          409,
          corsHeaders,
        );
      }

      const artUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/runs/${encodeURIComponent(String(correlated.run.id))}/artifacts`;
      const artRes = await fetchWithTimeout(fetchImpl, artUrl, {
        method: 'GET',
        headers: githubHeaders(cfg.githubToken),
      });
      const rateLimit = parseRateLimit(artRes.headers);
      if (!artRes.ok) {
        return jsonResponse(
          {
            job_id: jobId,
            ready: false,
            error: redactSecrets(`Failed to query artifacts (HTTP ${artRes.status}).`, cfg),
            rate_limit: rateLimit,
          },
          502,
          corsHeaders,
        );
      }

      const artData = (await artRes.json()) as { artifacts?: GitHubArtifactSummary[] };
      const matching = (artData.artifacts ?? []).filter((a) => artifactMatchesJob(a, jobId));
      const active = matching.filter((a) => !a.expired);

      return jsonResponse(
        {
          job_id: jobId,
          ready: active.length > 0,
          github_run_id: String(correlated.run.id),
          github_run_url: correlated.run.html_url ?? null,
          artifacts: matching.map((a) => ({
            id: String(a.id),
            name: a.name,
            size_bytes: a.size_in_bytes,
            expired: a.expired,
            created_at: a.created_at ?? null,
            expires_at: a.expires_at ?? null,
            // Authenticated proxy endpoint — NEVER exposes GITHUB_TOKEN or credentialed public links
            download_path: a.expired
              ? null
              : `/api/jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(String(a.id))}/download`,
          })),
          message:
            active.length > 0
              ? `${active.length} verified artifact bundle(s) available for authenticated download.`
              : 'Run completed, but no non-expired artifact matching this job ID was found.',
          rate_limit: rateLimit,
        },
        200,
        corsHeaders,
      );
    } catch (error) {
      return jsonResponse(
        {
          job_id: jobId,
          ready: false,
          error: redactSecrets(
            `Error retrieving artifacts: ${error instanceof Error ? error.message : 'network error'}.`,
            cfg,
          ),
        },
        504,
        corsHeaders,
      );
    }
  }

  // 5. GET /api/jobs/:id/artifacts/:artifactId/download — Authenticated zip proxy
  const downloadMatch = /^\/api\/jobs\/([a-zA-Z0-9_-]{3,80})\/artifacts\/(\d+)\/download$/.exec(pathname);
  if (request.method === 'GET' && downloadMatch) {
    if (!cfg.githubConfigured) {
      return jsonResponse({ error: 'GitHub Worker configuration incomplete.' }, 503, corsHeaders);
    }
    const [, jobId, artifactId] = downloadMatch;
    if (!NUMERIC_ID_RE.test(artifactId)) {
      return jsonResponse({ error: 'Invalid artifact ID.' }, 400, corsHeaders);
    }

    try {
      // Strictly confirm artifact belongs to this job's correlated successful run!
      const correlated = await findCorrelatedRun(fetchImpl, cfg, jobId);
      if (correlated.error) {
        return jsonResponse(
          { error: correlated.error, rate_limit: correlated.rateLimit },
          correlated.httpStatus === 403 ? 403 : 502,
          corsHeaders,
        );
      }
      if (!correlated.run || correlated.run.status !== 'completed' || correlated.run.conclusion !== 'success') {
        return jsonResponse(
          { error: 'Artifact download denied: correlated run is missing or did not succeed.' },
          409,
          corsHeaders,
        );
      }

      const listUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/runs/${encodeURIComponent(String(correlated.run.id))}/artifacts`;
      const listRes = await fetchWithTimeout(fetchImpl, listUrl, {
        method: 'GET',
        headers: githubHeaders(cfg.githubToken),
      });
      if (!listRes.ok) {
        return jsonResponse({ error: `Failed to verify artifact ownership (HTTP ${listRes.status}).` }, 502, corsHeaders);
      }
      const listData = (await listRes.json()) as { artifacts?: GitHubArtifactSummary[] };
      const owned = (listData.artifacts ?? []).find(
        (a) => String(a.id) === artifactId && artifactMatchesJob(a, jobId) && !a.expired,
      );
      if (!owned) {
        return jsonResponse({ error: 'Artifact does not belong to this job or has expired.' }, 404, corsHeaders);
      }

      const zipUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/artifacts/${encodeURIComponent(artifactId)}/zip`;
      // Handle GitHub's 302 redirect manually so GITHUB_TOKEN is NEVER forwarded
      // to the pre-signed Azure Blob Storage download URL.
      const initialRes = await fetchWithTimeout(
        fetchImpl,
        zipUrl,
        {
          method: 'GET',
          headers: githubHeaders(cfg.githubToken),
          redirect: 'manual',
        },
        15_000,
      );

      let zipRes: Response = initialRes;
      if (initialRes.status >= 300 && initialRes.status < 400) {
        const location = initialRes.headers.get('Location') ?? '';
        let redirectUrl: URL;
        try {
          redirectUrl = new URL(location);
        } catch {
          return jsonResponse({ error: 'GitHub returned an invalid artifact redirect URL.' }, 502, corsHeaders);
        }
        const host = redirectUrl.hostname.toLowerCase();
        const allowedArtifactHost =
          host.endsWith('.blob.core.windows.net') ||
          host.endsWith('.githubusercontent.com') ||
          host === 'api.github.com';
        if (redirectUrl.protocol !== 'https:' || !allowedArtifactHost) {
          return jsonResponse({ error: 'Artifact redirect target was rejected by host allowlist.' }, 502, corsHeaders);
        }
        zipRes = await fetchWithTimeout(
          fetchImpl,
          redirectUrl.toString(),
          {
            method: 'GET',
            redirect: 'follow',
          },
          30_000,
        );
      }

      if (!zipRes.ok) {
        return jsonResponse(
          { error: redactSecrets(`GitHub artifact download failed (HTTP ${zipRes.status}).`, cfg) },
          502,
          corsHeaders,
        );
      }

      const contentLen = Number(zipRes.headers.get('Content-Length') ?? '0');
      if (contentLen > ARTIFACT_MAX_BYTES) {
        return jsonResponse({ error: 'Artifact exceeds maximum allowed size (50 MB).' }, 413, corsHeaders);
      }

      const data = await zipRes.arrayBuffer();
      if (data.byteLength === 0 || data.byteLength > ARTIFACT_MAX_BYTES) {
        return jsonResponse({ error: `Invalid artifact payload size (${data.byteLength} bytes).` }, 502, corsHeaders);
      }

      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Length': String(data.byteLength),
          'Content-Disposition': `attachment; filename="${owned.name.replace(/[^a-zA-Z0-9._-]/g, '_')}.zip"`,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          ...corsHeaders,
        },
      });
    } catch (error) {
      return jsonResponse(
        {
          error: redactSecrets(
            `Artifact proxy error: ${error instanceof Error ? error.message : 'network error'}.`,
            cfg,
          ),
        },
        504,
        corsHeaders,
      );
    }
  }

  return jsonResponse({ error: 'Route not found.' }, 404, corsHeaders);
}
