import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type Request, type Response } from 'express';
import { ARTIFACTS_DIR, loadState, updateState } from './server/store.ts';
import {
  LoginRateLimiter,
  MIN_PASSWORD_LENGTH,
  SESSION_COOKIE_NAME,
  canAccessArtifact,
  canAccessJob,
  clearSessionCookies,
  constantTimeEqual,
  createSessionForUser,
  createStoreUser,
  getClientKey,
  getEnvAdminConfig,
  getSanitizedUser,
  isSetupRequired,
  isValidEmail,
  normalizeEmail,
  parseCookies,
  requireAuth,
  requireRole,
  resolveSessionFromRequest,
  revokeSessionByToken,
  setSessionCookies,
  verifyCredentials,
  verifySameOrigin,
} from './server/auth.ts';
import type {
  JobActionType,
  JobCheckpoint,
  ProductionMode,
  ProviderEvaluation,
  ProviderTestStatus,
  RenderArtifact,
  RenderJob,
  UserRole,
  WorkerTestReport,
} from './server/types.ts';
import {
  cloudflareAdapter,
  getActiveWorkerAdapter,
  getAdapterForJob,
  getRequestedWorkerProvider,
  listWorkerAdapters,
} from './server/worker/manager.ts';
import type { CloudflareWorkerAdapter } from './server/worker/cloudflareAdapter.ts';
import type { RemoteWorkerAdapter } from './server/worker/types.ts';
import { processArtifactZip } from './server/worker/artifactProcessor.ts';
import { applyRemotePollStatus, AWAITING_VERIFICATION_LOG, isMp4VerificationComplete } from './server/worker/completionGuard.ts';

const PORT = Number(process.env.PORT ?? 3000);
const isProduction = process.env.NODE_ENV === 'production';

function createJobId(): string {
  return `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function createId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function safeString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function isValidHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function getFirebaseConfigStatus(): {
  configured: boolean;
  projectId: string | null;
  authReady: boolean;
  firestoreReady: boolean;
  note: string;
} {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    return {
      configured: false,
      projectId: null,
      authReady: false,
      firestoreReady: false,
      note: 'firebase-applet-config.json is not present. Platform runs in local server-file persistence mode with zero paid billing.',
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
      projectId?: string;
      apiKey?: string;
      firestoreDatabaseId?: string;
    };
    const valid = Boolean(raw.projectId && raw.apiKey && raw.projectId !== 'remixed-project-id');
    return {
      configured: valid,
      projectId: valid ? raw.projectId ?? null : null,
      authReady: valid,
      firestoreReady: valid && Boolean(raw.firestoreDatabaseId),
      note: valid
        ? 'Firebase configuration detected on disk.'
        : 'firebase-applet-config.json is incomplete or contains placeholder values.',
    };
  } catch {
    return {
      configured: false,
      projectId: null,
      authReady: false,
      firestoreReady: false,
      note: 'firebase-applet-config.json could not be parsed.',
    };
  }
}

function getStorageStats(): {
  artifactsDirectory: string;
  artifactFileCount: number;
  artifactTotalBytes: number;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  status: 'measured' | 'not_tested';
} {
  let artifactFileCount = 0;
  let artifactTotalBytes = 0;
  try {
    if (fs.existsSync(ARTIFACTS_DIR)) {
      for (const entry of fs.readdirSync(ARTIFACTS_DIR, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const stat = fs.statSync(path.join(ARTIFACTS_DIR, entry.name));
        artifactFileCount += 1;
        artifactTotalBytes += stat.size;
      }
    }
  } catch {
    // Keep counts at zero if directory cannot be inspected.
  }

  let diskTotalBytes: number | null = null;
  let diskFreeBytes: number | null = null;
  try {
    if (typeof fs.statfsSync === 'function') {
      const statfs = fs.statfsSync(ARTIFACTS_DIR);
      diskTotalBytes = Number(statfs.blocks) * Number(statfs.bsize);
      diskFreeBytes = Number(statfs.bavail) * Number(statfs.bsize);
    }
  } catch {
    diskTotalBytes = null;
    diskFreeBytes = null;
  }

  return {
    artifactsDirectory: 'data/artifacts',
    artifactFileCount,
    artifactTotalBytes,
    diskTotalBytes,
    diskFreeBytes,
    status: diskTotalBytes !== null && diskFreeBytes !== null ? 'measured' : 'not_tested',
  };
}

function buildCheckpointsForAction(action: JobActionType): JobCheckpoint[] {
  if (action === 'probe-only') {
    return [
      { id: 'worker_check', label: 'Verify remote worker configuration', status: 'pending', updatedAt: null, detail: null },
      { id: 'tool_probe', label: 'Check Synfig & FFmpeg installation', status: 'pending', updatedAt: null, detail: null },
      { id: 'resource_probe', label: 'Measure CPU, RAM, and disk space', status: 'pending', updatedAt: null, detail: null },
      { id: 'report_saved', label: 'Save diagnostic report', status: 'pending', updatedAt: null, detail: null },
    ];
  }
  if (action === 'provider-capability-audit') {
    return [
      { id: 'quota_check', label: 'Confirm free-tier policy & cost guardrails', status: 'pending', updatedAt: null, detail: null },
      { id: 'spec_review', label: 'Verify provider documentation manually', status: 'pending', updatedAt: null, detail: null },
      { id: 'record_saved', label: 'Update provider evaluation entry', status: 'pending', updatedAt: null, detail: null },
    ];
  }
  return [
    { id: 'worker_check', label: 'Verify remote Linux worker configured', status: 'pending', updatedAt: null, detail: null },
    { id: 'tool_probe', label: 'Verify Synfig CLI & FFmpeg installed', status: 'pending', updatedAt: null, detail: null },
    { id: 'resource_probe', label: 'Check CPU, RAM, and free disk space', status: 'pending', updatedAt: null, detail: null },
    { id: 'project_created', label: 'Generate original 2D .sif test animation', status: 'pending', updatedAt: null, detail: null },
    { id: 'render_frames', label: 'Render 72 frames via Synfig CLI', status: 'pending', updatedAt: null, detail: null },
    { id: 'encode_video', label: 'Encode H.264 MP4 via FFmpeg', status: 'pending', updatedAt: null, detail: null },
    { id: 'verify_output', label: 'Validate output file exists & is playable', status: 'pending', updatedAt: null, detail: null },
  ];
}

function appendLog(job: RenderJob, level: 'info' | 'warn' | 'error', message: string): void {
  job.logs.push({
    timestamp: new Date().toISOString(),
    level,
    message: message.slice(0, 1200),
  });
  if (job.logs.length > 250) {
    job.logs = job.logs.slice(-250);
  }
}

function applyReportToJob(
  s: { lastTestReport: WorkerTestReport | null },
  job: RenderJob,
  rawReport: Record<string, unknown>,
  now: string,
): WorkerTestReport {
  const env = (rawReport.workerEnvironment ?? {}) as Record<string, unknown>;
  const tools = (rawReport.tools ?? {}) as Record<string, unknown>;
  const checks = (rawReport.checks ?? {}) as Record<string, unknown>;
  const artifact = (rawReport.artifact ?? {}) as Record<string, unknown>;

  const reportStatus = rawReport.status === 'completed' ? 'completed' : 'failed';
  const report: WorkerTestReport = {
    schemaVersion: typeof rawReport.schemaVersion === 'number' ? rawReport.schemaVersion : 2,
    generatedAt: safeString(rawReport.generatedAt, 64) || now,
    action: safeString(rawReport.action, 64) || job.action,
    status: reportStatus,
    error: safeString(rawReport.error, 500) || null,
    workerEnvironment: {
      provider: safeString(env.provider, 64) || job.workerProvider,
      os: safeString(env.os, 120) || null,
      cpuCores: typeof env.cpuCores === 'number' ? env.cpuCores : null,
      ramTotalMb: typeof env.ramTotalMb === 'number' ? env.ramTotalMb : null,
      ramAvailableMb: typeof env.ramAvailableMb === 'number' ? env.ramAvailableMb : null,
      diskTotalMb: typeof env.diskTotalMb === 'number' ? env.diskTotalMb : null,
      diskAvailableMb: typeof env.diskAvailableMb === 'number' ? env.diskAvailableMb : null,
    },
    tools: {
      synfigInstalled: typeof tools.synfigInstalled === 'boolean' ? tools.synfigInstalled : null,
      synfigVersion: safeString(tools.synfigVersion, 160) || null,
      ffmpegInstalled: typeof tools.ffmpegInstalled === 'boolean' ? tools.ffmpegInstalled : null,
      ffmpegVersion: safeString(tools.ffmpegVersion, 160) || null,
    },
    checks: {
      workerConfigured: true,
      synfigInstalled: typeof tools.synfigInstalled === 'boolean' ? tools.synfigInstalled : null,
      ffmpegInstalled: typeof tools.ffmpegInstalled === 'boolean' ? tools.ffmpegInstalled : null,
      resourcesChecked: typeof env.cpuCores === 'number' && env.cpuCores > 0,
      projectCreated: typeof checks.projectCreated === 'boolean' ? checks.projectCreated : null,
      renderCompleted: typeof checks.renderCompleted === 'boolean' ? checks.renderCompleted : null,
      framesDiffer: typeof checks.framesDiffer === 'boolean' ? checks.framesDiffer : null,
      frameCount: typeof checks.frameCount === 'number' ? checks.frameCount : null,
      outputVerified: typeof checks.outputVerified === 'boolean' ? checks.outputVerified : null,
    },
    artifact: {
      filename: safeString(artifact.filename, 120) || null,
      sizeBytes: typeof artifact.sizeBytes === 'number' ? artifact.sizeBytes : 0,
      codec: safeString(artifact.codec, 40) || null,
      width: typeof artifact.width === 'number' ? artifact.width : 0,
      height: typeof artifact.height === 'number' ? artifact.height : 0,
      durationSeconds: typeof artifact.durationSeconds === 'number' ? artifact.durationSeconds : 0,
    },
  };

  s.lastTestReport = report;

  const setCp = (id: string, status: JobCheckpoint['status'], detail: string | null) => {
    const cp = job.checkpoints.find((c) => c.id === id);
    if (cp) {
      cp.status = status;
      cp.updatedAt = now;
      cp.detail = detail;
    }
  };

  setCp('worker_check', 'completed', 'Remote Linux worker executed and reported back.');
  setCp(
    'tool_probe',
    report.tools.synfigInstalled && report.tools.ffmpegInstalled ? 'completed' : 'failed',
    `Synfig: ${report.tools.synfigInstalled ? report.tools.synfigVersion ?? 'installed' : 'missing'} · FFmpeg: ${report.tools.ffmpegInstalled ? report.tools.ffmpegVersion ?? 'installed' : 'missing'}`,
  );
  setCp(
    'resource_probe',
    report.checks.resourcesChecked ? 'completed' : 'failed',
    `CPU: ${report.workerEnvironment.cpuCores ?? 'unknown'} · RAM: ${report.workerEnvironment.ramTotalMb ?? 'unknown'} MB · Free Disk: ${report.workerEnvironment.diskAvailableMb ?? 'unknown'} MB`,
  );

  if (job.action === 'synfig-ffmpeg-smoke-test') {
    setCp('project_created', report.checks.projectCreated ? 'completed' : 'failed', null);
    setCp(
      'render_frames',
      report.checks.renderCompleted ? 'completed' : 'failed',
      typeof report.checks.frameCount === 'number' && report.checks.frameCount > 0
        ? `${report.checks.frameCount} PNG frames rendered${report.checks.framesDiffer ? ' · motion verified' : ''}`
        : null,
    );
    setCp('encode_video', report.artifact.sizeBytes > 0 ? 'completed' : 'failed', null);
    setCp(
      'verify_output',
      report.checks.outputVerified ? 'completed' : 'failed',
      report.checks.outputVerified
        ? `${report.artifact.codec ?? 'video'} ${report.artifact.width}x${report.artifact.height} (${report.artifact.durationSeconds}s)`
        : report.error,
    );
  } else {
    setCp('report_saved', 'completed', 'Environment probe report saved.');
  }

  return report;
}

function verifyCallbackToken(req: Request): boolean {
  const configured = (process.env.WORKER_CALLBACK_SECRET ?? '').trim();
  if (!configured) return false;
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) return false;
  const provided = header.slice('Bearer '.length).trim();
  if (!provided) return false;
  return constantTimeEqual(provided, configured);
}

const VALID_MODES = new Set<ProductionMode>(['2d_cartoon', 'realistic_cinematic']);
const VALID_ACTIONS = new Set<JobActionType>([
  'probe-only',
  'synfig-ffmpeg-smoke-test',
  'provider-capability-audit',
]);
const VALID_PROVIDER_STATUSES = new Set<ProviderTestStatus>([
  'not_tested',
  'evaluating',
  'verified_free',
  'quota_exhausted',
  'unavailable',
  'paid_only_blocked',
]);

const VALID_ROLES = new Set<UserRole>(['admin', 'operator', 'viewer']);

export interface CreateAppOptions {
  cloudflareAdapterOverride?: CloudflareWorkerAdapter;
  loginMaxAttempts?: number;
  loginWindowMs?: number;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();
  const activeCloudflareAdapter = options.cloudflareAdapterOverride ?? cloudflareAdapter;
  const loginLimiter = new LoginRateLimiter(options.loginMaxAttempts ?? 8, options.loginWindowMs ?? 15 * 60_000);

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '512kb' }));

  // ------------------------------------------------------------------
  // Public liveness endpoint (zero secrets or infrastructure details)
  // ------------------------------------------------------------------
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  // ------------------------------------------------------------------
  // Dashboard authentication & session routes
  // ------------------------------------------------------------------
  app.get('/api/auth/session', (req: Request, res: Response) => {
    const envAdmin = getEnvAdminConfig();
    const session = resolveSessionFromRequest(req);
    if (!session) {
      res.json({
        authenticated: false,
        setupRequired: isSetupRequired(),
        envAdminConfigured: envAdmin.configured,
        user: null,
        csrfToken: null,
        expiresAt: null,
      });
      return;
    }
    res.json({
      authenticated: true,
      setupRequired: false,
      envAdminConfigured: envAdmin.configured,
      user: getSanitizedUser(session.user),
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
    });
  });

  app.post('/api/auth/setup', (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }
    const envAdmin = getEnvAdminConfig();
    if (envAdmin.configured) {
      res.status(409).json({
        error: 'First-run setup is disabled because DASHBOARD_ADMIN_PASSWORD / DASHBOARD_ADMIN_PASSWORD_HASH is configured.',
      });
      return;
    }
    if (!isSetupRequired()) {
      res.status(409).json({ error: 'Administrator account has already been initialized.' });
      return;
    }

    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
      return;
    }

    const created = createStoreUser({ email, password, role: 'admin' });
    const sessionUser = { id: created.id, email: created.email, role: created.role, source: 'store' as const };
    const session = createSessionForUser(sessionUser);
    setSessionCookies(req, res, session.rawToken, session.csrfToken, session.ttlMs);

    res.status(201).json({
      authenticated: true,
      user: getSanitizedUser(sessionUser),
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const rateKeys = [getClientKey(req), email ? `email:${email}` : 'email:empty'];
    const limit = loginLimiter.check(rateKeys);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({
        error: `Too many failed sign-in attempts. Try again in ${limit.retryAfterSeconds} seconds.`,
      });
      return;
    }

    if (!email || !password) {
      loginLimiter.recordFailure(rateKeys);
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const user = verifyCredentials(email, password);
    if (!user) {
      loginLimiter.recordFailure(rateKeys);
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    loginLimiter.reset(rateKeys);
    const session = createSessionForUser(user);
    setSessionCookies(req, res, session.rawToken, session.csrfToken, session.ttlMs);

    res.json({
      authenticated: true,
      user: getSanitizedUser(user),
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
    });
  });

  app.post('/api/auth/logout', requireAuth, (req: Request, res: Response) => {
    const cookies = parseCookies(req);
    revokeSessionByToken(cookies[SESSION_COOKIE_NAME] ?? '');
    clearSessionCookies(req, res);
    res.json({ ok: true, authenticated: false });
  });

  app.get('/api/auth/users', requireAuth, requireRole('admin'), (_req: Request, res: Response) => {
    const envAdmin = getEnvAdminConfig();
    const storeUsers = (loadState().users ?? []).map((u) => ({
      id: u.id,
      email: u.email,
      role: u.role,
      createdAt: u.createdAt,
      source: 'store' as const,
    }));
    const users = envAdmin.configured
      ? [{ id: 'env_admin', email: envAdmin.email, role: 'admin' as const, createdAt: null, source: 'env' as const }, ...storeUsers]
      : storeUsers;
    res.json({ users });
  });

  app.post('/api/auth/users', requireAuth, requireRole('admin'), (req: Request, res: Response) => {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const roleRaw = safeString(req.body?.role, 32) as UserRole;
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Valid email address is required.' });
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
      return;
    }
    if (!VALID_ROLES.has(roleRaw)) {
      res.status(400).json({ error: 'Role must be "admin", "operator", or "viewer".' });
      return;
    }
    const existing = (loadState().users ?? []).some((u) => normalizeEmail(u.email) === email);
    if (existing) {
      res.status(409).json({ error: 'A user with this email already exists.' });
      return;
    }
    const created = createStoreUser({ email, password, role: roleRaw });
    res.status(201).json({
      user: {
        id: created.id,
        email: created.email,
        role: created.role,
        createdAt: created.createdAt,
      },
    });
  });

  app.get('/api/system/status', requireAuth, (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const state = loadState();
    const visibleJobs = state.jobs.filter((j) => canAccessJob(user, j));
    const adapter = getActiveWorkerAdapter();
    const workerConfig = adapter.getConfiguration();
    const firebase = getFirebaseConfigStatus();
    const storage = getStorageStats();

    const completedJobs = visibleJobs.filter((j) => j.status === 'completed').length;
    const runningJobs = visibleJobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
    const failedJobs = visibleJobs.filter((j) => j.status === 'failed' || j.status === 'blocked').length;

    res.json({
      phase: 2,
      serverTime: new Date().toISOString(),
      jobCounts: {
        total: visibleJobs.length,
        completed: completedJobs,
        running: runningJobs,
        failed: failedJobs,
        paused: visibleJobs.filter((j) => j.status === 'paused').length,
      },
      worker: workerConfig,
      requestedProvider: getRequestedWorkerProvider(),
      cloudflare: activeCloudflareAdapter.getConfiguration(),
      availableAdapters: listWorkerAdapters().map((a) => a.getConfiguration()),
      firebase,
      storage: user.role === 'admin'
        ? storage
        : { ...storage, artifactsDirectory: 'restricted' },
      costProtection: state.settings,
      lastTestReport: user.role === 'admin' ? state.lastTestReport : null,
      engineStatus: {
        cartoon2d: {
          primaryEngine: 'Synfig',
          secondaryCandidate: 'OpenToonz',
          status: !workerConfig.configured
            ? 'worker_not_configured'
            : state.lastTestReport?.checks.outputVerified
              ? 'verified'
              : state.lastTestReport?.status === 'failed'
                ? 'failed'
                : 'not_tested',
        },
        realisticCinematic: {
          engineType: 'Hosted AI video-generation providers (independent)',
          trackedProviders: state.providers.length,
          status: state.providers.some((p) => p.testStatus === 'verified_free')
            ? 'provider_verified'
            : 'not_tested',
        },
      },
      freeTierUsage: {
        githubActionsMinutesUsed: null,
        hostedVideoQuotaUsed: null,
        note: 'Not tested — live quota counters require authenticated provider API access.',
      },
    });
  });

  app.post('/api/worker/check', requireAuth, requireRole('admin', 'operator'), async (_req: Request, res: Response) => {
    const adapter = getActiveWorkerAdapter();
    const result = await adapter.checkAvailability();
    res.json(result);
  });

  app.post('/api/worker/diagnostics', requireAuth, requireRole('admin', 'operator'), async (_req: Request, res: Response) => {
    const adapter = getActiveWorkerAdapter();
    const report = await adapter.runDiagnostics();
    res.json(report);
  });

  // ------------------------------------------------------------------
  // Phase 2: Cloudflare Worker -> GitHub Actions proxy routes
  // Secrets (CLOUDFLARE_WORKER_API_KEY, GITHUB_TOKEN) never leave server.
  // ------------------------------------------------------------------
  app.get('/api/cloudflare/status', (req: Request, res: Response) => {
    const cfg = activeCloudflareAdapter.getConfiguration();
    const session = resolveSessionFromRequest(req);
    if (!session) {
      // Public deployment probe: reveal no worker URL, repo, missing env names, or internal notes.
      res.json({
        configured: cfg.configured,
        provider: cfg.configured ? 'cloudflare' : 'unconfigured',
        status: cfg.configured ? 'configured' : 'unconfigured',
        timestamp: new Date().toISOString(),
      });
      return;
    }
    res.json({
      worker: cfg,
      apiVersion: '2.0.0',
      persistenceMode: 'stateless-github-correlated',
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/cloudflare/health', requireAuth, requireRole('admin', 'operator'), async (_req: Request, res: Response) => {
    const result = await activeCloudflareAdapter.checkCloudflareHealth();
    res.json(result);
  });

  app.post('/api/cloudflare/jobs', requireAuth, requireRole('admin', 'operator'), async (req: Request, res: Response) => {
    const rawAction = safeString(req.body?.action, 64) || 'synfig-ffmpeg-smoke-test';
    if (rawAction !== 'synfig-ffmpeg-smoke-test' && rawAction !== 'probe-only') {
      res.status(400).json({ error: 'Only "synfig-ffmpeg-smoke-test" or "probe-only" are allowed.' });
      return;
    }

    const state = loadState();
    if (!state.settings.freeFirstOnly) {
      res.status(403).json({ error: 'Free-first policy must remain active.' });
      return;
    }

    const cfg = activeCloudflareAdapter.getConfiguration();
    const now = new Date().toISOString();
    const job: RenderJob = {
      id: createJobId(),
      ownerId: req.authSession!.user.id,
      title:
        rawAction === 'probe-only'
          ? 'Cloudflare → 2D Worker Probe'
          : 'Cloudflare → Synfig + FFmpeg Test',
      mode: '2d_cartoon',
      action: rawAction,
      engine: 'Synfig CLI + FFmpeg (via Cloudflare → GitHub Actions)',
      status: cfg.configured ? 'queued' : 'blocked',
      retryCount: 0,
      maxRetries: 2,
      resumable: true,
      externalRunId: null,
      externalRunUrl: null,
      workerProvider: cfg.configured ? 'cloudflare' : 'unconfigured',
      quotaNote: 'Free-first Cloudflare Worker + GitHub Actions Ubuntu runner.',
      errorMessage: null,
      checkpoints: buildCheckpointsForAction(rawAction),
      logs: [],
      resourceLimits: {
        maxRuntimeMinutes: 15,
        maxMemoryMb: 4096,
        maxRetries: 2,
        estimatedCostUsd: 0,
      },
      artifactId: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
    };

    appendLog(job, 'info', `Created Cloudflare orchestration job (${rawAction}).`);

    if (!cfg.configured) {
      const msg = `Cloudflare Worker not configured. Missing server env vars: ${cfg.missingEnvVars.join(', ')}.`;
      job.status = 'blocked';
      job.errorMessage = msg;
      job.checkpoints[0].status = 'failed';
      job.checkpoints[0].updatedAt = now;
      job.checkpoints[0].detail = msg;
      appendLog(job, 'error', msg);
      updateState((s) => {
        s.jobs.unshift(job);
      });
      res.status(409).json({ job, dispatched: false, message: msg });
      return;
    }

    job.checkpoints[0].status = 'completed';
    job.checkpoints[0].updatedAt = now;
    job.checkpoints[0].detail = `Cloudflare Worker target: ${cfg.targetLabel}`;

    const dispatch = await activeCloudflareAdapter.dispatchEngineTest(job, rawAction);
    if (!dispatch.accepted) {
      job.status = 'failed';
      job.errorMessage = dispatch.message;
      appendLog(job, 'error', dispatch.message);
      updateState((s) => {
        s.jobs.unshift(job);
      });
      res.status(502).json({ job, dispatched: false, message: dispatch.message });
      return;
    }

    // HTTP 202/204 only proves dispatch — keep job in queued/running until GitHub confirms completion.
    job.status = dispatch.externalRunId ? 'running' : 'queued';
    job.startedAt = new Date().toISOString();
    job.externalRunId = dispatch.externalRunId;
    job.externalRunUrl = dispatch.externalRunUrl;
    appendLog(job, 'info', dispatch.message);

    updateState((s) => {
      s.jobs.unshift(job);
    });

    res.status(202).json({ job, dispatched: true, message: dispatch.message });
  });

  app.post('/api/cloudflare/jobs/:id/poll', requireAuth, requireRole('admin', 'operator'), async (req: Request, res: Response) => {
    const job = loadState().jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    const remote = await activeCloudflareAdapter.fetchJobStatus(job);
    const updated = updateState((s) => {
      const target = s.jobs.find((j) => j.id === job.id);
      if (!target) return null;
      const now = new Date().toISOString();
      const transition = applyRemotePollStatus(target, remote, now);
      appendLog(target, transition.logLevel, transition.logMessage);
      return target;
    });
    res.json({ job: updated, remoteStatus: remote });
  });

  app.get('/api/cloudflare/jobs/:id/artifacts', requireAuth, async (req: Request, res: Response) => {
    const job = loadState().jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    const listed = await activeCloudflareAdapter.fetchJobArtifacts(job.id);
    res.status(listed.ok ? 200 : listed.httpStatus).json({
      jobId: job.id,
      ready: listed.ready,
      githubRunId: listed.githubRunId,
      githubRunUrl: listed.githubRunUrl,
      status: listed.status,
      conclusion: listed.conclusion,
      artifacts: listed.artifacts.map((a) => ({
        id: a.id,
        name: a.name,
        sizeBytes: a.sizeBytes,
        expired: a.expired,
        createdAt: a.createdAt,
        expiresAt: a.expiresAt,
        // Never expose direct credentialed links or Worker API keys to browsers.
        downloadAvailable: !a.expired && listed.ready,
      })),
      message: listed.message,
    });
  });

  app.post('/api/cloudflare/jobs/:id/artifacts', requireAuth, requireRole('admin', 'operator'), async (req: Request, res: Response) => {
    const job = loadState().jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }

    const listed = await activeCloudflareAdapter.fetchJobArtifacts(job.id);
    if (!listed.ok || !listed.ready) {
      res.status(listed.ok ? 409 : listed.httpStatus).json({
        error: listed.message,
        ready: false,
        status: listed.status,
        conclusion: listed.conclusion,
        githubRunId: listed.githubRunId,
      });
      return;
    }

    const candidate = listed.artifacts.find((a) => !a.expired);
    if (!candidate) {
      res.status(404).json({
        error: 'Run completed successfully, but no non-expired artifact matching this job ID was found.',
      });
      return;
    }

    const remote = {
      externalRunId: listed.githubRunId,
      externalRunUrl: listed.githubRunUrl,
    };

    const dl = await activeCloudflareAdapter.downloadJobArtifactViaWorker(job.id, candidate.id);
    if (!dl.ok || !dl.data) {
      updateState((s) => {
        const target = s.jobs.find((j) => j.id === job.id);
        if (target) {
          appendLog(target, 'error', dl.message);
          target.updatedAt = new Date().toISOString();
        }
      });
      res.status(502).json({ error: dl.message });
      return;
    }

    const artifactId = job.artifactId ?? createId('art');
    const processed = await processArtifactZip(dl.data, artifactId);
    const now = new Date().toISOString();

    const result = updateState((s) => {
      const target = s.jobs.find((j) => j.id === job.id);
      if (!target) return { job: null, artifact: null };
      if (remote.externalRunId) target.externalRunId = remote.externalRunId;
      if (remote.externalRunUrl) target.externalRunUrl = remote.externalRunUrl;

      if (processed.logTail) {
        for (const line of processed.logTail.split(/\r?\n/).slice(-35)) {
          if (line.trim()) appendLog(target, 'info', line.trim());
        }
      }
      if (processed.report) {
        applyReportToJob(s, target, processed.report, now);
      }
      appendLog(target, processed.ok ? 'info' : 'error', processed.message);

      let storedArtifact: RenderArtifact | null = null;
      const mp4Verified = isMp4VerificationComplete(processed);
      if (mp4Verified && processed.mp4StoredFilename && processed.mp4Probe) {
        const existingIdx = s.artifacts.findIndex((a) => a.id === artifactId || a.jobId === target.id);
        storedArtifact = {
          id: artifactId,
          jobId: target.id,
          ownerId: target.ownerId ?? null,
          mode: target.mode,
          filename: 'test-animation.mp4',
          localPath: processed.mp4StoredFilename,
          externalUrl: remote.externalRunUrl ?? target.externalRunUrl,
          sizeBytes: processed.mp4SizeBytes,
          codec: processed.mp4Probe.codec,
          width: processed.mp4Probe.width,
          height: processed.mp4Probe.height,
          durationSeconds: processed.mp4Probe.durationSeconds,
          verifiedPlayable: true,
          validationNote: 'Retrieved via Cloudflare Worker proxy and verified with server-side ffprobe.',
          storageLocation: 'local',
          createdAt: now,
        };
        if (existingIdx >= 0) s.artifacts[existingIdx] = storedArtifact;
        else s.artifacts.unshift(storedArtifact);
        target.artifactId = storedArtifact.id;
        target.status = 'completed';
        target.errorMessage = null;
        target.completedAt = now;
      } else {
        // Never mark a render job completed without a downloaded, ffprobe-verified MP4.
        if (target.status === 'completed') {
          target.status = 'running';
          target.completedAt = null;
        }
        target.errorMessage = processed.message;
      }
      target.updatedAt = now;
      return { job: target, artifact: storedArtifact };
    });

    const verifiedOk = isMp4VerificationComplete(processed);
    res.json({
      ok: verifiedOk,
      message: processed.message,
      job: result.job,
      artifact: result.artifact,
      mp4Probe: processed.mp4Probe,
    });
  });

  app.post('/api/worker/test-lab/run', requireAuth, requireRole('admin', 'operator'), async (req: Request, res: Response) => {
    const rawAction = safeString(req.body?.action, 64) || 'synfig-ffmpeg-smoke-test';
    if (rawAction !== 'probe-only' && rawAction !== 'synfig-ffmpeg-smoke-test') {
      res.status(400).json({ error: 'Only "probe-only" or "synfig-ffmpeg-smoke-test" actions are permitted.' });
      return;
    }

    const state = loadState();
    if (!state.settings.freeFirstOnly) {
      res.status(403).json({ error: 'Free-first policy must remain active in Phase 1.' });
      return;
    }

    const adapter =
      options.cloudflareAdapterOverride && getRequestedWorkerProvider() === 'cloudflare'
        ? options.cloudflareAdapterOverride
        : getActiveWorkerAdapter();
    const config = adapter.getConfiguration();
    const now = new Date().toISOString();

    const job: RenderJob = {
      id: createJobId(),
      ownerId: req.authSession!.user.id,
      title:
        rawAction === 'probe-only'
          ? '2D Worker Environment Probe'
          : '2D Synfig + FFmpeg Render Smoke Test',
      mode: '2d_cartoon',
      action: rawAction,
      engine: 'Synfig CLI + FFmpeg',
      status: config.configured ? 'queued' : 'blocked',
      retryCount: 0,
      maxRetries: 2,
      resumable: true,
      externalRunId: null,
      externalRunUrl: null,
      workerProvider: config.configured ? config.provider : 'unconfigured',
      quotaNote: 'Free-tier Linux worker only ($0.00 estimated cost).',
      errorMessage: null,
      checkpoints: buildCheckpointsForAction(rawAction),
      logs: [],
      resourceLimits: {
        maxRuntimeMinutes: 15,
        maxMemoryMb: 4096,
        maxRetries: 2,
        estimatedCostUsd: 0,
      },
      artifactId: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
    };

    appendLog(job, 'info', `Created Phase 1 Engine Test Lab job (${rawAction}).`);

    if (!config.configured) {
      const msg = `Worker not configured. Missing server env vars: ${config.missingEnvVars.join(', ')}.`;
      job.status = 'blocked';
      job.errorMessage = msg;
      job.checkpoints[0].status = 'failed';
      job.checkpoints[0].updatedAt = now;
      job.checkpoints[0].detail = msg;
      appendLog(job, 'error', msg);
      appendLog(job, 'info', 'No local or simulated rendering was executed. Configure a remote Linux worker to run this test.');
      updateState((s) => {
        s.jobs.unshift(job);
      });
      res.status(409).json({ job, dispatched: false, message: msg });
      return;
    }

    job.checkpoints[0].status = 'completed';
    job.checkpoints[0].updatedAt = now;
    job.checkpoints[0].detail = `Adapter "${config.provider}" configured (${config.targetLabel ?? 'ready'}).`;

    const dispatch = await adapter.dispatchEngineTest(job, rawAction);
    if (!dispatch.accepted) {
      job.status = 'failed';
      job.errorMessage = dispatch.message;
      appendLog(job, 'error', dispatch.message);
      if (dispatch.troubleshooting) {
        appendLog(job, 'info', `Resolution: ${dispatch.troubleshooting}`);
      }
      updateState((s) => {
        s.jobs.unshift(job);
      });
      res.status(502).json({
        job,
        dispatched: false,
        message: dispatch.message,
        errorCode: dispatch.errorCode,
        troubleshooting: dispatch.troubleshooting,
      });
      return;
    }

    job.status = dispatch.externalRunId ? 'running' : 'queued';
    job.startedAt = new Date().toISOString();
    job.externalRunId = dispatch.externalRunId;
    job.externalRunUrl = dispatch.externalRunUrl;
    appendLog(job, 'info', dispatch.message);

    updateState((s) => {
      s.jobs.unshift(job);
    });

    res.status(202).json({ job, dispatched: true, message: dispatch.message });
  });

  app.post('/api/worker/callback', (req: Request, res: Response) => {
    if (!verifyCallbackToken(req)) {
      res.status(401).json({ error: 'Unauthorized worker callback.' });
      return;
    }

    const jobId = safeString(req.body?.jobId, 80);
    if (!jobId) {
      res.status(400).json({ error: 'Missing jobId.' });
      return;
    }

    const externalRunId = safeString(req.body?.externalRunId, 64) || null;
    const externalRunUrl = isValidHttpUrl(safeString(req.body?.externalRunUrl, 500));
    const logTail = safeString(req.body?.logTail, 16000);
    const rawReport = req.body?.report as Record<string, unknown> | undefined;

    const updated = updateState((s) => {
      const job = s.jobs.find((j) => j.id === jobId);
      if (!job) return null;

      const now = new Date().toISOString();
      job.updatedAt = now;
      if (externalRunId) job.externalRunId = externalRunId;
      if (externalRunUrl) job.externalRunUrl = externalRunUrl;

      if (logTail) {
        for (const line of logTail.split(/\r?\n/).slice(-40)) {
          if (line.trim()) appendLog(job, 'info', line.trim());
        }
      }

      if (rawReport && typeof rawReport === 'object') {
        const report = applyReportToJob(s, job, rawReport, now);
        const reportStatus = report.status === 'completed' ? 'completed' : 'failed';

        if (report.checks.outputVerified && report.artifact.filename && !job.artifactId) {
          const artifactRecord: RenderArtifact = {
            id: createId('art'),
            jobId: job.id,
            ownerId: job.ownerId ?? null,
            mode: job.mode,
            filename: report.artifact.filename,
            localPath: null,
            externalUrl: externalRunUrl,
            sizeBytes: report.artifact.sizeBytes,
            codec: report.artifact.codec,
            width: report.artifact.width || null,
            height: report.artifact.height || null,
            durationSeconds: report.artifact.durationSeconds || null,
            verifiedPlayable: true,
            validationNote: 'Validated via ffprobe on remote Linux worker. Click "Sync Artifact" to download MP4 for inline playback.',
            storageLocation: 'github-actions-artifact',
            createdAt: now,
          };
          s.artifacts.unshift(artifactRecord);
          job.artifactId = artifactRecord.id;
        }

        if (job.action === 'synfig-ffmpeg-smoke-test' && reportStatus === 'completed') {
          // Remote webhook alone cannot complete a render job before local MP4 verification.
          job.status = 'running';
          job.completedAt = null;
          appendLog(job, 'info', AWAITING_VERIFICATION_LOG);
        } else {
          job.status = reportStatus;
          job.errorMessage = report.error;
          job.completedAt = now;
        }
      }

      return job;
    });

    if (!updated) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }

    res.json({ ok: true, jobId: updated.id, status: updated.status });
  });

  app.get('/api/jobs', requireAuth, (req: Request, res: Response) => {
    const statusFilter = safeString(req.query.status, 32);
    const modeFilter = safeString(req.query.mode, 32);
    const state = loadState();
    let jobs = state.jobs.filter((j) => canAccessJob(req.authSession!.user, j));
    if (statusFilter && statusFilter !== 'all') {
      jobs = jobs.filter((j) => j.status === statusFilter);
    }
    if (modeFilter && modeFilter !== 'all') {
      jobs = jobs.filter((j) => j.mode === modeFilter);
    }
    res.json({ jobs });
  });

  app.get('/api/jobs/:id', requireAuth, (req: Request, res: Response) => {
    const job = loadState().jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    res.json({ job });
  });

  app.post('/api/jobs', requireAuth, requireRole('admin', 'operator'), async (req: Request, res: Response) => {
    const title = safeString(req.body?.title, 120);
    const mode = safeString(req.body?.mode, 32) as ProductionMode;
    const action = safeString(req.body?.action, 64) as JobActionType;
    const shouldDispatch = req.body?.dispatch !== false;

    if (!title) {
      res.status(400).json({ error: 'Job title is required.' });
      return;
    }
    if (!VALID_MODES.has(mode)) {
      res.status(400).json({ error: 'Invalid production mode.' });
      return;
    }
    if (!VALID_ACTIONS.has(action)) {
      res.status(400).json({ error: 'Unsupported job action. Arbitrary shell commands are not permitted.' });
      return;
    }
    if (mode === '2d_cartoon' && action === 'provider-capability-audit') {
      res.status(400).json({ error: 'Keep production pipelines independent: provider audits belong to realistic_cinematic.' });
      return;
    }
    if (mode === 'realistic_cinematic' && action !== 'provider-capability-audit') {
      res.status(400).json({ error: 'Keep production pipelines independent: Synfig jobs belong to 2d_cartoon.' });
      return;
    }

    const now = new Date().toISOString();
    const adapter =
      options.cloudflareAdapterOverride && getRequestedWorkerProvider() === 'cloudflare'
        ? options.cloudflareAdapterOverride
        : getActiveWorkerAdapter();
    const config = adapter.getConfiguration();
    const isRemote2DAction =
      mode === '2d_cartoon' &&
      (action === 'synfig-ffmpeg-smoke-test' || action === 'probe-only');

    const job: RenderJob = {
      id: createJobId(),
      ownerId: req.authSession!.user.id,
      title,
      mode,
      action,
      engine:
        mode === '2d_cartoon'
          ? config.provider === 'cloudflare'
            ? 'Synfig CLI + FFmpeg (via Cloudflare → GitHub Actions)'
            : 'Synfig CLI + FFmpeg'
          : 'Hosted AI Video Provider Tracker',
      status: 'queued',
      retryCount: 0,
      maxRetries: 2,
      resumable: true,
      externalRunId: null,
      externalRunUrl: null,
      workerProvider: mode === '2d_cartoon' ? (config.configured ? config.provider : 'unconfigured') : 'manual-evaluation',
      quotaNote: 'Free-first policy enforced. Paid API calls blocked by default.',
      errorMessage: null,
      checkpoints: buildCheckpointsForAction(action),
      logs: [
        {
          timestamp: now,
          level: 'info',
          message: `Job queued (${mode} · ${action}). No paid resources allocated.`,
        },
      ],
      resourceLimits: {
        maxRuntimeMinutes: 15,
        maxMemoryMb: 4096,
        maxRetries: 2,
        estimatedCostUsd: 0,
      },
      artifactId: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
    };

    // Route Job Queue 2D dispatch through Cloudflare when WORKER_PROVIDER=cloudflare
    // (or active adapter is Cloudflare) and credentials are configured.
    if (isRemote2DAction && adapter.providerId === 'cloudflare' && shouldDispatch) {
      if (!config.configured) {
        const msg = `Cloudflare Worker not configured. Missing server env vars: ${config.missingEnvVars.join(', ')}.`;
        job.status = 'blocked';
        job.errorMessage = msg;
        job.checkpoints[0].status = 'failed';
        job.checkpoints[0].updatedAt = now;
        job.checkpoints[0].detail = msg;
        appendLog(job, 'warn', msg);
        updateState((s) => {
          s.jobs.unshift(job);
        });
        res.status(201).json({ job, dispatched: false, message: msg });
        return;
      }

      job.checkpoints[0].status = 'completed';
      job.checkpoints[0].updatedAt = now;
      job.checkpoints[0].detail = `Cloudflare Worker target: ${config.targetLabel}`;
      const dispatch = await adapter.dispatchEngineTest(job, action);
      if (!dispatch.accepted) {
        job.status = 'failed';
        job.errorMessage = dispatch.message;
        appendLog(job, 'error', dispatch.message);
        updateState((s) => {
          s.jobs.unshift(job);
        });
        res.status(502).json({ job, dispatched: false, message: dispatch.message });
        return;
      }

      job.status = dispatch.externalRunId ? 'running' : 'queued';
      job.startedAt = new Date().toISOString();
      job.externalRunId = dispatch.externalRunId;
      job.externalRunUrl = dispatch.externalRunUrl;
      appendLog(job, 'info', dispatch.message);
      updateState((s) => {
        s.jobs.unshift(job);
      });
      res.status(202).json({ job, dispatched: true, message: dispatch.message });
      return;
    }

    updateState((s) => {
      s.jobs.unshift(job);
    });
    res.status(201).json({ job, dispatched: false });
  });

  app.post('/api/jobs/:id/refresh', requireAuth, requireRole('admin', 'operator'), async (req: Request, res: Response) => {
    const state = loadState();
    const job = state.jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    if (job.mode !== '2d_cartoon') {
      res.json({ job, message: 'Manual evaluation job has no remote worker run.' });
      return;
    }

    const status = await (
      job.workerProvider === 'cloudflare' && options.cloudflareAdapterOverride
        ? options.cloudflareAdapterOverride
        : getAdapterForJob(job)
    ).fetchJobStatus(job);
    const updated = updateState((s) => {
      const target = s.jobs.find((j) => j.id === job.id);
      if (!target) return null;
      const now = new Date().toISOString();
      const transition = applyRemotePollStatus(target, status, now);
      appendLog(target, transition.logLevel, transition.logMessage);
      return target;
    });

    res.json({ job: updated, remoteStatus: status });
  });

  app.post('/api/jobs/:id/logs', requireAuth, requireRole('admin', 'operator'), async (req: Request, res: Response) => {
    const state = loadState();
    const job = state.jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    const adapter: RemoteWorkerAdapter =
      job.workerProvider === 'cloudflare' && options.cloudflareAdapterOverride
        ? options.cloudflareAdapterOverride
        : getAdapterForJob(job);
    if (!adapter.fetchJobLogs) {
      res.status(400).json({ error: 'Active worker adapter does not support remote log retrieval.' });
      return;
    }

    let runId = job.externalRunId;
    if (!runId) {
      const status = await adapter.fetchJobStatus(job);
      runId = status.externalRunId;
    }
    if (!runId) {
      res.status(404).json({ error: 'No GitHub Actions run ID found for this job yet.' });
      return;
    }

    const logResult = await adapter.fetchJobLogs(runId);
    const updated = updateState((s) => {
      const target = s.jobs.find((j) => j.id === job.id);
      if (!target) return null;
      target.externalRunId = runId;
      appendLog(target, logResult.ok ? 'info' : 'warn', logResult.message);
      target.updatedAt = new Date().toISOString();
      return target;
    });

    res.json({
      ok: logResult.ok,
      logs: logResult.logs,
      message: logResult.message,
      job: updated,
    });
  });

  app.post('/api/jobs/:id/sync-artifacts', requireAuth, requireRole('admin', 'operator'), async (req: Request, res: Response) => {
    const state = loadState();
    const job = state.jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, job)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    if (job.mode !== '2d_cartoon') {
      res.status(400).json({ error: 'Artifacts sync applies to remote 2D worker jobs only.' });
      return;
    }

    const adapter =
      job.workerProvider === 'cloudflare' && options.cloudflareAdapterOverride
        ? options.cloudflareAdapterOverride
        : getAdapterForJob(job);
    let runId = job.externalRunId;
    let externalRunUrl = job.externalRunUrl;
    let remoteStatusLabel: string = job.status;
    let dl: { ok: boolean; data?: Buffer; message: string };

    if (adapter.providerId === 'cloudflare') {
      const listed = await activeCloudflareAdapter.fetchJobArtifacts(job.id);
      runId = listed.githubRunId ?? runId;
      externalRunUrl = listed.githubRunUrl ?? externalRunUrl;
      remoteStatusLabel = listed.status ?? remoteStatusLabel;
      if (!listed.ok || !listed.ready) {
        res.status(listed.ok ? 409 : listed.httpStatus).json({
          error: listed.message,
          ready: false,
          status: listed.status,
          conclusion: listed.conclusion,
          githubRunId: listed.githubRunId,
        });
        return;
      }
      const targetArtifact = listed.artifacts.find((a) => !a.expired);
      if (!targetArtifact) {
        res.status(410).json({ error: 'The GitHub Actions artifact for this run has expired (7-day retention).' });
        return;
      }
      dl = await activeCloudflareAdapter.downloadJobArtifactViaWorker(job.id, targetArtifact.id);
    } else {
      if (!adapter.downloadArtifactArchive) {
        res.status(400).json({ error: 'Active worker adapter does not support artifact archive download.' });
        return;
      }

      const remoteStatus = await adapter.fetchJobStatus(job);
      runId = remoteStatus.externalRunId ?? runId;
      externalRunUrl = remoteStatus.externalRunUrl ?? externalRunUrl;
      remoteStatusLabel = remoteStatus.status;
      if (!remoteStatus.found || remoteStatus.artifacts.length === 0) {
        res.status(404).json({
          error: 'No uploaded artifacts found on GitHub Actions for this job yet.',
          remoteStatus,
        });
        return;
      }

      const targetArtifact = remoteStatus.artifacts.find((a) => !a.expired);
      if (!targetArtifact) {
        res.status(410).json({ error: 'The GitHub Actions artifact for this run has expired (7-day retention).' });
        return;
      }

      dl = await adapter.downloadArtifactArchive(targetArtifact.id);
    }

    if (!dl.ok || !dl.data) {
      updateState((s) => {
        const j = s.jobs.find((item) => item.id === job.id);
        if (j) {
          if (runId) j.externalRunId = runId;
          appendLog(j, 'error', dl.message);
          j.updatedAt = new Date().toISOString();
        }
      });
      res.status(502).json({ error: dl.message });
      return;
    }

    const artifactId = job.artifactId ?? createId('art');
    const processed = await processArtifactZip(dl.data, artifactId);
    const now = new Date().toISOString();

    const result = updateState((s) => {
      const target = s.jobs.find((j) => j.id === job.id);
      if (!target) return { job: null, artifact: null };
      if (runId) target.externalRunId = runId;
      if (externalRunUrl) target.externalRunUrl = externalRunUrl;

      if (processed.logTail) {
        for (const line of processed.logTail.split(/\r?\n/).slice(-35)) {
          if (line.trim()) appendLog(target, 'info', line.trim());
        }
      }

      if (processed.report) {
        applyReportToJob(s, target, processed.report, now);
      }

      appendLog(target, processed.ok ? 'info' : 'error', processed.message);

      let storedArtifact: RenderArtifact | null = null;
      const mp4Verified = isMp4VerificationComplete(processed);
      if (mp4Verified && processed.mp4StoredFilename && processed.mp4Probe) {
        const existingIdx = s.artifacts.findIndex((a) => a.id === artifactId || a.jobId === target.id);
        storedArtifact = {
          id: artifactId,
          jobId: target.id,
          ownerId: target.ownerId ?? null,
          mode: target.mode,
          filename: 'test-animation.mp4',
          localPath: processed.mp4StoredFilename,
          externalUrl: externalRunUrl ?? target.externalRunUrl,
          sizeBytes: processed.mp4SizeBytes,
          codec: processed.mp4Probe.codec,
          width: processed.mp4Probe.width,
          height: processed.mp4Probe.height,
          durationSeconds: processed.mp4Probe.durationSeconds,
          verifiedPlayable: true,
          validationNote:
            adapter.providerId === 'cloudflare'
              ? 'Retrieved via Cloudflare Worker proxy and independently verified via server-side ffprobe.'
              : 'Downloaded from GitHub Actions and independently verified via server-side ffprobe.',
          storageLocation: 'local',
          createdAt: now,
        };
        if (existingIdx >= 0) {
          s.artifacts[existingIdx] = storedArtifact;
        } else {
          s.artifacts.unshift(storedArtifact);
        }
        target.artifactId = storedArtifact.id;
        target.status = 'completed';
        target.errorMessage = null;
        target.completedAt = now;
      } else {
        target.errorMessage = processed.message;
        if (remoteStatusLabel === 'failed') {
          target.status = 'failed';
          target.completedAt = now;
        } else if (target.status === 'completed') {
          target.status = 'running';
          target.completedAt = null;
        }
      }
      target.updatedAt = now;
      return { job: target, artifact: storedArtifact };
    });

    const verifiedOk = isMp4VerificationComplete(processed);
    res.json({
      ok: verifiedOk,
      message: processed.message,
      job: result.job,
      artifact: result.artifact,
      mp4Probe: processed.mp4Probe,
    });
  });

  app.post('/api/jobs/:id/pause', requireAuth, requireRole('admin', 'operator'), (req: Request, res: Response) => {
    const existing = loadState().jobs.find((j) => j.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, existing)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    const updated = updateState((s) => {
      const job = s.jobs.find((j) => j.id === req.params.id);
      if (!job) return null;
      if (job.status === 'completed' || job.status === 'cancelled') return job;
      job.status = 'paused';
      job.updatedAt = new Date().toISOString();
      appendLog(job, 'info', 'Job paused by user. Completed checkpoints are preserved for resume.');
      return job;
    });
    res.json({ job: updated });
  });

  app.post('/api/jobs/:id/resume', requireAuth, requireRole('admin', 'operator'), (req: Request, res: Response) => {
    const existing = loadState().jobs.find((j) => j.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, existing)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    const updated = updateState((s) => {
      const job = s.jobs.find((j) => j.id === req.params.id);
      if (!job) return null;
      if (job.status !== 'paused' && job.status !== 'blocked') return job;
      job.status = 'queued';
      job.errorMessage = null;
      job.updatedAt = new Date().toISOString();
      const preserved = job.checkpoints.filter((c) => c.status === 'completed').length;
      appendLog(job, 'info', `Job resumed (${preserved} completed checkpoint(s) will be skipped).`);
      return job;
    });
    res.json({ job: updated });
  });

  app.post('/api/jobs/:id/retry', requireAuth, requireRole('admin', 'operator'), async (req: Request, res: Response) => {
    const existing = loadState().jobs.find((j) => j.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, existing)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    if (existing.retryCount >= existing.maxRetries) {
      res.status(409).json({ error: `Retry limit reached (${existing.maxRetries}/${existing.maxRetries}).` });
      return;
    }

    const adapter =
      existing.workerProvider === 'cloudflare' && options.cloudflareAdapterOverride
        ? options.cloudflareAdapterOverride
        : getAdapterForJob(existing);
    const config = adapter.getConfiguration();
    const now = new Date().toISOString();

    if (
      existing.mode === '2d_cartoon' &&
      (existing.action === 'probe-only' || existing.action === 'synfig-ffmpeg-smoke-test') &&
      !config.configured
    ) {
      const updated = updateState((s) => {
        const job = s.jobs.find((j) => j.id === existing.id);
        if (!job) return null;
        job.retryCount += 1;
        job.status = 'blocked';
        job.errorMessage = `Worker not configured. Missing: ${config.missingEnvVars.join(', ')}.`;
        job.updatedAt = now;
        appendLog(job, 'error', `Retry blocked — ${job.errorMessage}`);
        return job;
      });
      res.status(409).json({ job: updated, error: updated?.errorMessage });
      return;
    }

    const updated = updateState((s) => {
      const job = s.jobs.find((j) => j.id === existing.id);
      if (!job) return null;
      job.retryCount += 1;
      job.errorMessage = null;
      job.status = 'queued';
      job.workerProvider = config.configured ? config.provider : job.workerProvider;
      job.updatedAt = now;
      let skipped = 0;
      for (const cp of job.checkpoints) {
        if (cp.status === 'completed') {
          skipped += 1;
        } else {
          cp.status = 'pending';
          cp.detail = null;
        }
      }
      appendLog(job, 'info', `Retry #${job.retryCount} queued. Preserving ${skipped} completed checkpoint(s).`);
      return job;
    });

    if (
      updated &&
      updated.mode === '2d_cartoon' &&
      (updated.action === 'probe-only' || updated.action === 'synfig-ffmpeg-smoke-test')
    ) {
      const dispatch = await adapter.dispatchEngineTest(updated, updated.action);
      const finalJob = updateState((s) => {
        const target = s.jobs.find((j) => j.id === updated.id);
        if (!target) return null;
        if (dispatch.accepted) {
          target.status = dispatch.externalRunId ? 'running' : 'queued';
          target.externalRunId = dispatch.externalRunId;
          target.externalRunUrl = dispatch.externalRunUrl;
          appendLog(target, 'info', dispatch.message);
        } else {
          target.status = 'failed';
          target.errorMessage = dispatch.message;
          appendLog(target, 'error', dispatch.message);
        }
        target.updatedAt = new Date().toISOString();
        return target;
      });
      res.json({ job: finalJob, dispatched: dispatch.accepted });
      return;
    }

    res.json({ job: updated, dispatched: false });
  });

  app.post('/api/jobs/:id/cancel', requireAuth, requireRole('admin', 'operator'), async (req: Request, res: Response) => {
    const existing = loadState().jobs.find((j) => j.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(req.authSession!.user, existing)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this job.' });
      return;
    }
    let cancelNote = 'Cancelled locally.';
    if (existing.mode === '2d_cartoon' && existing.externalRunId) {
      const adapter =
        existing.workerProvider === 'cloudflare' && options.cloudflareAdapterOverride
          ? options.cloudflareAdapterOverride
          : getAdapterForJob(existing);
      const result = await adapter.cancelJob(existing);
      cancelNote = result.message;
    }
    const updated = updateState((s) => {
      const job = s.jobs.find((j) => j.id === existing.id);
      if (!job) return null;
      job.status = 'cancelled';
      job.updatedAt = new Date().toISOString();
      job.completedAt = new Date().toISOString();
      appendLog(job, 'warn', cancelNote);
      return job;
    });
    res.json({ job: updated });
  });

  app.get('/api/artifacts', requireAuth, (req: Request, res: Response) => {
    const user = req.authSession!.user;
    const state = loadState();
    const visibleArtifacts = state.artifacts.filter((art) => {
      const parentJob = state.jobs.find((j) => j.id === art.jobId);
      return canAccessArtifact(user, art, parentJob);
    });
    const storage = getStorageStats();
    res.json({
      artifacts: visibleArtifacts,
      storage: user.role === 'admin' ? storage : { ...storage, artifactsDirectory: 'restricted' },
    });
  });

  app.get('/api/artifacts/:id/video', requireAuth, (req: Request, res: Response) => {
    const state = loadState();
    const artifact = state.artifacts.find((a) => a.id === req.params.id);
    if (!artifact) {
      res.status(404).json({ error: 'No local video file stored for this artifact.' });
      return;
    }
    const parentJob = state.jobs.find((j) => j.id === artifact.jobId);
    if (!canAccessArtifact(req.authSession!.user, artifact, parentJob)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this artifact.' });
      return;
    }
    if (!artifact.localPath) {
      res.status(404).json({ error: 'No local video file stored for this artifact.' });
      return;
    }

    const resolved = path.resolve(ARTIFACTS_DIR, path.basename(artifact.localPath));
    if (!resolved.startsWith(ARTIFACTS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Artifact file not found on server.' });
      return;
    }

    const stat = fs.statSync(resolved);
    const total = stat.size;
    const range = req.headers.range;

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) {
        res.status(416).end();
        return;
      }
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        res.status(416).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(resolved, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(resolved).pipe(res);
  });

  app.get('/api/providers', requireAuth, (_req: Request, res: Response) => {
    res.json({ providers: loadState().providers });
  });

  app.post('/api/providers', requireAuth, requireRole('admin', 'operator'), (req: Request, res: Response) => {
    const providerName = safeString(req.body?.providerName, 100);
    const modelName = safeString(req.body?.modelName, 120);
    if (!providerName || !modelName) {
      res.status(400).json({ error: 'Provider name and model name are required.' });
      return;
    }
    const statusRaw = (safeString(req.body?.testStatus, 32) || 'not_tested') as ProviderTestStatus;
    const testStatus = VALID_PROVIDER_STATUSES.has(statusRaw) ? statusRaw : 'not_tested';
    const now = new Date().toISOString();

    const record: ProviderEvaluation = {
      id: createId('prv'),
      providerName,
      modelName,
      freeQuota: safeString(req.body?.freeQuota, 160) || 'Not tested',
      maxClipDuration: safeString(req.body?.maxClipDuration, 80) || 'Not tested',
      resolution: safeString(req.body?.resolution, 80) || 'Not tested',
      watermark: safeString(req.body?.watermark, 80) || 'Not tested',
      commercialUsePermission: safeString(req.body?.commercialUsePermission, 120) || 'Not tested',
      apiAvailability: safeString(req.body?.apiAvailability, 120) || 'Not tested',
      testStatus,
      notes: safeString(req.body?.notes, 500),
      lastVerifiedAt: testStatus === 'not_tested' ? null : now,
      createdAt: now,
      updatedAt: now,
    };

    updateState((s) => {
      s.providers.unshift(record);
    });
    res.status(201).json({ provider: record });
  });

  app.patch('/api/providers/:id', requireAuth, requireRole('admin', 'operator'), (req: Request, res: Response) => {
    const updated = updateState((s) => {
      const target = s.providers.find((p) => p.id === req.params.id);
      if (!target) return null;
      const now = new Date().toISOString();
      if (req.body?.providerName !== undefined) target.providerName = safeString(req.body.providerName, 100) || target.providerName;
      if (req.body?.modelName !== undefined) target.modelName = safeString(req.body.modelName, 120) || target.modelName;
      if (req.body?.freeQuota !== undefined) target.freeQuota = safeString(req.body.freeQuota, 160) || 'Not tested';
      if (req.body?.maxClipDuration !== undefined) target.maxClipDuration = safeString(req.body.maxClipDuration, 80) || 'Not tested';
      if (req.body?.resolution !== undefined) target.resolution = safeString(req.body.resolution, 80) || 'Not tested';
      if (req.body?.watermark !== undefined) target.watermark = safeString(req.body.watermark, 80) || 'Not tested';
      if (req.body?.commercialUsePermission !== undefined) target.commercialUsePermission = safeString(req.body.commercialUsePermission, 120) || 'Not tested';
      if (req.body?.apiAvailability !== undefined) target.apiAvailability = safeString(req.body.apiAvailability, 120) || 'Not tested';
      if (req.body?.notes !== undefined) target.notes = safeString(req.body.notes, 500);
      if (req.body?.testStatus !== undefined) {
        const nextStatus = safeString(req.body.testStatus, 32) as ProviderTestStatus;
        if (VALID_PROVIDER_STATUSES.has(nextStatus)) {
          target.testStatus = nextStatus;
          target.lastVerifiedAt = nextStatus === 'not_tested' ? null : now;
        }
      }
      target.updatedAt = now;
      return target;
    });

    if (!updated) {
      res.status(404).json({ error: 'Provider entry not found.' });
      return;
    }
    res.json({ provider: updated });
  });

  app.delete('/api/providers/:id', requireAuth, requireRole('admin', 'operator'), (req: Request, res: Response) => {
    const removed = updateState((s) => {
      const idx = s.providers.findIndex((p) => p.id === req.params.id);
      if (idx === -1) return false;
      s.providers.splice(idx, 1);
      return true;
    });
    if (!removed) {
      res.status(404).json({ error: 'Provider entry not found.' });
      return;
    }
    res.json({ deleted: true });
  });

  app.get('/api/settings', requireAuth, (req: Request, res: Response) => {
    const state = loadState();
    const isAdmin = req.authSession!.user.role === 'admin';
    res.json({
      settings: state.settings,
      worker: isAdmin
        ? getActiveWorkerAdapter().getConfiguration()
        : {
            ...getActiveWorkerAdapter().getConfiguration(),
            targetLabel: null,
            missingEnvVars: [],
          },
      firebase: getFirebaseConfigStatus(),
      callbackEndpoint: '/api/worker/callback',
    });
  });

  app.patch('/api/settings', requireAuth, requireRole('admin'), (req: Request, res: Response) => {
    const wantPaid = req.body?.paidApiCallsEnabled === true;
    const confirmation = safeString(req.body?.adminApprovalConfirmation, 64);

    if (wantPaid && confirmation !== 'APPROVE PAID SERVICES') {
      res.status(403).json({
        error: 'Cost protection blocked enabling paid API calls. Explicit administrator approval text ("APPROVE PAID SERVICES") is required.',
      });
      return;
    }

    const updated = updateState((s) => {
      if (typeof req.body?.stopOnQuotaExhaustion === 'boolean') {
        s.settings.stopOnQuotaExhaustion = req.body.stopOnQuotaExhaustion;
      }
      if (typeof req.body?.artifactRetentionDays === 'number') {
        s.settings.artifactRetentionDays = Math.min(90, Math.max(1, Math.round(req.body.artifactRetentionDays)));
      }
      if (wantPaid && confirmation === 'APPROVE PAID SERVICES') {
        s.settings.paidApiCallsEnabled = true;
      } else if (req.body?.paidApiCallsEnabled === false) {
        s.settings.paidApiCallsEnabled = false;
      }
      // Strictly keep safety guardrails locked on in Phase 1.
      s.settings.freeFirstOnly = true;
      s.settings.autoUpgradeBlocked = true;
      s.settings.adminApprovalRequiredForPaid = true;
      s.settings.singleAccountPolicyEnforced = true;
      return s.settings;
    });

    res.json({ settings: updated });
  });

  app.get('/api/worker/setup-bundle', requireAuth, requireRole('admin'), (_req: Request, res: Response) => {
    res.json({
      workflowPath: '.github/workflows/engine-test-lab.yml',
      scriptPath: 'worker/run_test_lab.sh',
      sifGeneratorPath: 'worker/generate_test_sif.py',
      readmePath: 'worker/README.md',
      requiredServerEnvVars: [
        'GITHUB_TOKEN',
        'GITHUB_REPO_OWNER',
        'GITHUB_REPO_NAME',
      ],
      optionalServerEnvVars: [
        'WORKER_PROVIDER',
        'CLOUDFLARE_WORKER_URL',
        'CLOUDFLARE_WORKER_API_KEY',
        'GITHUB_WORKFLOW_FILE',
        'GITHUB_BRANCH',
        'WORKER_CALLBACK_SECRET',
        'WORKER_ENDPOINT_URL',
        'DASHBOARD_ADMIN_EMAIL',
        'DASHBOARD_ADMIN_PASSWORD',
        'DASHBOARD_ADMIN_PASSWORD_HASH',
        'DASHBOARD_SESSION_TTL_MINUTES',
        'ALLOWED_ORIGINS',
      ],
      githubRepoSecrets: [
        'WORKER_CALLBACK_URL',
        'WORKER_CALLBACK_SECRET',
      ],
    });
  });

  app.use('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  return app;
}

async function createServer() {
  const app = createApp();

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Frameforge Phase 2 server listening on http://localhost:${PORT}`);
  });
}

const isMainModule =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  createServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
