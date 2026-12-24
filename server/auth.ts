import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getRepository } from './db/index.ts';
import type { StateRepository } from './db/repository.ts';
import type {
  DashboardUser,
  RenderArtifact,
  RenderJob,
  StoredSession,
  UserRole,
} from './types.ts';

export const SESSION_COOKIE_NAME = 'ff_session';
export const CSRF_COOKIE_NAME = 'ff_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';

export const MIN_PASSWORD_LENGTH = 10;
const DEFAULT_SESSION_TTL_MINUTES = 480; // 8 hours
const MIN_SESSION_TTL_MINUTES = 5;
const MAX_SESSION_TTL_MINUTES = 10080; // 7 days

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LEN = 64;

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  source: 'env' | 'store';
}

export interface SessionContext {
  user: AuthenticatedUser;
  tokenHash: string;
  csrfToken: string;
  expiresAt: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authSession?: SessionContext;
    }
  }
}

export function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase().slice(0, 200);
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 200;
}

export function constantTimeEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf-8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf-8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf-8').digest('hex');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('base64url');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('base64url')}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedB64 = parts[5];
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p) || !salt || !expectedB64) {
    return false;
  }
  if (n < 1024 || n > 131072 || r < 1 || r > 32 || p < 1 || p > 16) return false;
  try {
    const expected = Buffer.from(expectedB64, 'base64url');
    if (expected.length < 16) return false;
    const derived = crypto.scryptSync(password, salt, expected.length, { N: n, r, p });
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function getSessionTtlMs(): number {
  const raw = Number(process.env.DASHBOARD_SESSION_TTL_MINUTES ?? DEFAULT_SESSION_TTL_MINUTES);
  const minutes = Number.isFinite(raw)
    ? Math.min(MAX_SESSION_TTL_MINUTES, Math.max(MIN_SESSION_TTL_MINUTES, Math.round(raw)))
    : DEFAULT_SESSION_TTL_MINUTES;
  return minutes * 60_000;
}

export interface EnvAdminConfig {
  configured: boolean;
  email: string;
  password: string;
  passwordHash: string;
}

export function getEnvAdminConfig(): EnvAdminConfig {
  const email = normalizeEmail(process.env.DASHBOARD_ADMIN_EMAIL) || 'admin@frameforge.local';
  const password = (process.env.DASHBOARD_ADMIN_PASSWORD ?? '').trim();
  const passwordHash = (process.env.DASHBOARD_ADMIN_PASSWORD_HASH ?? '').trim();
  const configured = Boolean(password || passwordHash);
  return { configured, email, password, passwordHash };
}

export async function isSetupRequired(repo: StateRepository = getRepository()): Promise<boolean> {
  const envAdmin = getEnvAdminConfig();
  if (envAdmin.configured) return false;
  return !(await repo.hasAnyAdminUser());
}

export function getSanitizedUser(user: AuthenticatedUser) {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
  };
}

export async function verifyCredentials(
  emailRaw: unknown,
  passwordRaw: unknown,
  repo: StateRepository = getRepository(),
): Promise<AuthenticatedUser | null> {
  const email = normalizeEmail(emailRaw);
  const password = typeof passwordRaw === 'string' ? passwordRaw : '';
  if (!email || !password) return null;

  // Configured env admin always takes precedence over any claimed fallback account.
  const envAdmin = getEnvAdminConfig();
  if (envAdmin.configured) {
    const emailMatches = constantTimeEqual(email, envAdmin.email);
    const passwordMatches = envAdmin.passwordHash
      ? verifyPassword(password, envAdmin.passwordHash)
      : constantTimeEqual(password, envAdmin.password);
    if (emailMatches && passwordMatches) {
      return {
        id: 'env_admin',
        email: envAdmin.email,
        role: 'admin',
        source: 'env',
      };
    }
  }

  const match = await repo.findUserByEmail(email);
  if (!match) {
    // Perform a dummy scrypt verification to reduce user-enumeration timing signal.
    verifyPassword(password, DUMMY_SCRYPT_HASH);
    return null;
  }
  if (!verifyPassword(password, match.passwordHash)) {
    return null;
  }
  // If env admin is configured, disallow fallback claimed-admin login if same email was shadowed.
  if (envAdmin.configured && match.role === 'admin' && normalizeEmail(match.email) === envAdmin.email) {
    return null;
  }
  return {
    id: match.id,
    email: match.email,
    role: match.role,
    source: 'store',
  };
}

const DUMMY_SCRYPT_HASH = hashPassword('frameforge-timing-equalizer-not-a-real-password');

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  return process.env.NODE_ENV === 'production';
}

function buildCookieString(
  name: string,
  value: string,
  options: { httpOnly: boolean; maxAgeSeconds: number; secure: boolean },
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
  ];
  if (options.httpOnly) parts.push('HttpOnly');
  if (options.secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

export function setSessionCookies(
  req: Request,
  res: Response,
  rawSessionToken: string,
  csrfToken: string,
  ttlMs: number,
): void {
  const secure = isHttpsRequest(req);
  const maxAgeSeconds = Math.floor(ttlMs / 1000);
  res.setHeader('Set-Cookie', [
    buildCookieString(SESSION_COOKIE_NAME, rawSessionToken, {
      httpOnly: true,
      maxAgeSeconds,
      secure,
    }),
    buildCookieString(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      maxAgeSeconds,
      secure,
    }),
  ]);
}

export function clearSessionCookies(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  res.setHeader('Set-Cookie', [
    buildCookieString(SESSION_COOKIE_NAME, '', {
      httpOnly: true,
      maxAgeSeconds: 0,
      secure,
    }),
    buildCookieString(CSRF_COOKIE_NAME, '', {
      httpOnly: false,
      maxAgeSeconds: 0,
      secure,
    }),
  ]);
}

export async function createSessionForUser(
  user: AuthenticatedUser,
  repo: StateRepository = getRepository(),
): Promise<{
  rawToken: string;
  csrfToken: string;
  expiresAt: string;
  ttlMs: number;
}> {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  const csrfToken = crypto.randomBytes(24).toString('base64url');
  const nowMs = Date.now();
  const ttlMs = getSessionTtlMs();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();

  const record: StoredSession = {
    tokenHash,
    userId: user.id,
    email: user.email,
    role: user.role,
    csrfToken,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt,
  };

  await repo.createSession(record);

  return { rawToken, csrfToken, expiresAt, ttlMs };
}

export async function revokeSessionByToken(
  rawToken: string,
  repo: StateRepository = getRepository(),
): Promise<void> {
  if (!rawToken) return;
  const targetHash = hashSessionToken(rawToken);
  await repo.revokeSessionByTokenHash(targetHash);
}

export async function resolveSessionFromRequest(
  req: Request,
  repo: StateRepository = getRepository(),
): Promise<SessionContext | null> {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;

  const tokenHash = hashSessionToken(rawToken);
  const stored = await repo.findSessionByTokenHash(tokenHash);
  if (!stored) return null;

  const nowMs = Date.now();
  const expMs = Date.parse(stored.expiresAt);
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    // Clean up expired session opportunistically.
    await revokeSessionByToken(rawToken, repo);
    return null;
  }

  // Ensure the underlying user still exists and is active.
  if (stored.userId === 'env_admin') {
    const envAdmin = getEnvAdminConfig();
    if (!envAdmin.configured) return null;
    return {
      user: {
        id: 'env_admin',
        email: envAdmin.email,
        role: 'admin',
        source: 'env',
      },
      tokenHash,
      csrfToken: stored.csrfToken,
      expiresAt: stored.expiresAt,
    };
  }

  const user = await repo.findUserById(stored.userId);
  if (!user) return null;

  return {
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      source: 'store',
    },
    tokenHash,
    csrfToken: stored.csrfToken,
    expiresAt: stored.expiresAt,
  };
}

export async function createStoreUser(
  input: {
    email: string;
    password: string;
    role: UserRole;
  },
  repo: StateRepository = getRepository(),
): Promise<DashboardUser> {
  const now = new Date().toISOString();
  const user: DashboardUser = {
    id: `usr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    email: normalizeEmail(input.email),
    passwordHash: hashPassword(input.password),
    role: input.role,
    createdAt: now,
    updatedAt: now,
  };
  return repo.createUser(user);
}

export function getAllowedOrigins(): Set<string> {
  const raw = process.env.ALLOWED_ORIGINS ?? '';
  const origins = new Set<string>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        origins.add(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore invalid origin entries.
    }
  }
  const appUrl = (process.env.APP_URL ?? '').trim();
  if (appUrl) {
    try {
      const parsed = new URL(appUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        origins.add(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore placeholder APP_URL values.
    }
  }
  return origins;
}

export function verifySameOrigin(req: Request): boolean {
  const rawOrigin = req.headers.origin;
  const rawReferer = req.headers.referer;
  const candidate = typeof rawOrigin === 'string' && rawOrigin.trim()
    ? rawOrigin.trim()
    : typeof rawReferer === 'string' && rawReferer.trim()
      ? rawReferer.trim()
      : '';

  if (!candidate) {
    // Non-browser clients without Origin/Referer still have to pass X-CSRF-Token check on protected mutations.
    return true;
  }

  let parsedOrigin: string;
  try {
    parsedOrigin = new URL(candidate).origin.toLowerCase();
  } catch {
    return false;
  }

  const hostHeader = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();

  if (hostHeader) {
    const candidateHost = new URL(parsedOrigin).host.toLowerCase();
    if (candidateHost === hostHeader) {
      return true;
    }
  }

  return getAllowedOrigins().has(parsedOrigin);
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function createRequireAuth(repo?: StateRepository) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const session = await resolveSessionFromRequest(req, repo ?? getRepository());
      if (!session) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      req.authSession = session;

      if (!SAFE_METHODS.has(req.method.toUpperCase())) {
        if (!verifySameOrigin(req)) {
          res.status(403).json({ error: 'Cross-origin request rejected.' });
          return;
        }
        const providedCsrf = String(req.headers[CSRF_HEADER_NAME] ?? '').trim();
        if (!providedCsrf || !constantTimeEqual(providedCsrf, session.csrfToken)) {
          res.status(403).json({ error: 'Invalid or missing CSRF token.' });
          return;
        }
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requireAuth = createRequireAuth();

export function requireRole(...allowedRoles: UserRole[]) {
  const allowed = new Set<UserRole>(allowedRoles);
  return (req: Request, res: Response, next: NextFunction): void => {
    const session = req.authSession;
    if (!session) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!allowed.has(session.user.role)) {
      res.status(403).json({ error: 'Insufficient permissions for this action.' });
      return;
    }
    next();
  };
}

export function canAccessJob(user: AuthenticatedUser, job: RenderJob): boolean {
  if (user.role === 'admin') return true;
  if (!job.ownerId) return false; // Legacy unowned jobs are admin-only.
  return job.ownerId === user.id;
}

export function canAccessArtifact(
  user: AuthenticatedUser,
  artifact: RenderArtifact,
  parentJob: RenderJob | undefined,
): boolean {
  if (user.role === 'admin') return true;
  const ownerId = artifact.ownerId ?? parentJob?.ownerId ?? null;
  if (!ownerId) return false;
  return ownerId === user.id;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export class LoginRateLimiter {
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, RateBucket>();

  constructor(maxAttempts = 8, windowMs = 15 * 60_000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  private prune(nowMs: number): void {
    if (this.buckets.size < 256) return;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= nowMs) this.buckets.delete(key);
    }
  }

  public check(keys: string[], nowMs = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    this.prune(nowMs);
    let maxWait = 0;
    for (const key of keys) {
      const bucket = this.buckets.get(key);
      if (!bucket || bucket.resetAt <= nowMs) continue;
      if (bucket.count >= this.maxAttempts) {
        const wait = Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000));
        if (wait > maxWait) maxWait = wait;
      }
    }
    return { allowed: maxWait === 0, retryAfterSeconds: maxWait };
  }

  public recordFailure(keys: string[], nowMs = Date.now()): void {
    this.prune(nowMs);
    for (const key of keys) {
      const bucket = this.buckets.get(key);
      if (!bucket || bucket.resetAt <= nowMs) {
        this.buckets.set(key, { count: 1, resetAt: nowMs + this.windowMs });
      } else {
        bucket.count += 1;
      }
    }
  }

  public reset(keys: string[]): void {
    for (const key of keys) {
      this.buckets.delete(key);
    }
  }
}

export function getClientKey(req: Request): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return `ip:${ip}`;
}

export function hashIp(req: Request): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return crypto.createHash('sha256').update(ip, 'utf-8').digest('hex').slice(0, 16);
}
