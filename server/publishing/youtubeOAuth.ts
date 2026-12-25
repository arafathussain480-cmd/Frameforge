import crypto from 'node:crypto';
import { getPool } from '../db/client.js';

export const YOUTUBE_OAUTH_STATE_COOKIE = 'yt_oauth_state_nonce';
export const YOUTUBE_OAUTH_CALLBACK_PATH = '/auth/youtube/callback';
export const DEFAULT_YOUTUBE_REDIRECT_URI = 'https://frameforge-bd2p.onrender.com/auth/youtube/callback';
export const YOUTUBE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
] as const;

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 500;
const ACCESS_TOKEN_SAFETY_WINDOW_MS = 60_000;

export interface StoredYouTubeConnection {
  ownerUserId: string;
  encryptedRefreshToken: string;
  channelId: string | null;
  channelTitle: string | null;
  scopes: string[];
  tokenType: string;
  connectedAt: string;
  updatedAt: string;
}

export interface YouTubeApiQuotaSummary {
  dayUtc: string;
  dailyLimitUnits: number;
  dailyUsedUnits: number;
  dailyRemainingUnits: number;
  operationsToday: {
    videosInsert: number;
    thumbnailsSet: number;
    playlistItemsInsert: number;
    channelsList: number;
  };
  note: string;
}

export interface SanitizedYouTubeStatus {
  configured: boolean;
  connected: boolean;
  oauthConnected: boolean;
  envRefreshTokenConfigured: boolean;
  channelId: string | null;
  channelTitle: string | null;
  scopes: string[];
  requiredScopes: string[];
  redirectUri: string;
  callbackPath: string;
  missingEnvVars: string[];
  encryptionConfigured: boolean;
  connectedAt: string | null;
  updatedAt: string | null;
  apiQuota: YouTubeApiQuotaSummary;
  note: string;
}

interface PendingYouTubeOAuthState {
  nonceHash: string;
  ownerUserId: string;
  createdAt: number;
  expiresAt: number;
}

interface CachedAccessToken {
  accessToken: string;
  expiresAtMs: number;
}

interface YouTubeQuotaBucket {
  dayUtc: string;
  dailyUsedUnits: number;
  videosInsert: number;
  thumbnailsSet: number;
  playlistItemsInsert: number;
  channelsList: number;
}

type GlobalWithYouTubeState = typeof globalThis & {
  __frameforgeYouTubeOAuthStates?: Map<string, PendingYouTubeOAuthState>;
  __frameforgeYouTubeConnections?: Map<string, StoredYouTubeConnection>;
  __frameforgeYouTubeAccessTokens?: Map<string, CachedAccessToken>;
  __frameforgeYouTubeEphemeralKey?: Buffer;
  __frameforgeYouTubePgHasConnection?: boolean;
  __frameforgeYouTubeQuotaBucket?: YouTubeQuotaBucket;
};

const g = globalThis as GlobalWithYouTubeState;

function getPendingStates(): Map<string, PendingYouTubeOAuthState> {
  if (!g.__frameforgeYouTubeOAuthStates) {
    g.__frameforgeYouTubeOAuthStates = new Map();
  }
  return g.__frameforgeYouTubeOAuthStates;
}

function getMemoryConnections(): Map<string, StoredYouTubeConnection> {
  if (!g.__frameforgeYouTubeConnections) {
    g.__frameforgeYouTubeConnections = new Map();
  }
  return g.__frameforgeYouTubeConnections;
}

function getAccessTokenCache(): Map<string, CachedAccessToken> {
  if (!g.__frameforgeYouTubeAccessTokens) {
    g.__frameforgeYouTubeAccessTokens = new Map();
  }
  return g.__frameforgeYouTubeAccessTokens;
}

function isPostgresEnabled(): boolean {
  return (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres'
    && Boolean((process.env.DATABASE_URL ?? '').trim());
}

export function getYouTubeRedirectUri(): string {
  const explicit = (process.env.YOUTUBE_REDIRECT_URI ?? '').trim();
  if (explicit) return explicit;
  return DEFAULT_YOUTUBE_REDIRECT_URI;
}

export function getYouTubeMissingEnvVars(): string[] {
  const missing: string[] = [];
  if (!(process.env.YOUTUBE_CLIENT_ID ?? '').trim()) missing.push('YOUTUBE_CLIENT_ID');
  if (!(process.env.YOUTUBE_CLIENT_SECRET ?? '').trim()) missing.push('YOUTUBE_CLIENT_SECRET');
  return missing;
}

export function isYouTubeOAuthConfigured(): boolean {
  return getYouTubeMissingEnvVars().length === 0;
}

export function isYouTubeTokenEncryptionConfigured(): boolean {
  return Boolean(
    (process.env.YOUTUBE_TOKEN_ENCRYPTION_KEY ?? '').trim()
    || (process.env.META_TOKEN_ENCRYPTION_KEY ?? '').trim(),
  );
}

function getEncryptionKey(): Buffer {
  const rawKey = (process.env.YOUTUBE_TOKEN_ENCRYPTION_KEY ?? '').trim()
    || (process.env.META_TOKEN_ENCRYPTION_KEY ?? '').trim();
  if (rawKey) {
    return crypto.createHash('sha256').update(rawKey, 'utf8').digest();
  }
  if (!g.__frameforgeYouTubeEphemeralKey) {
    g.__frameforgeYouTubeEphemeralKey = crypto.randomBytes(32);
  }
  return g.__frameforgeYouTubeEphemeralKey;
}

export function encryptYouTubeToken(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${authTag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

export function decryptYouTubeToken(encrypted: string): string {
  const parts = encrypted.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Stored YouTube token payload has an invalid format.');
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ctB64, 'base64url')),
    decipher.final(),
  ]);
  return plaintext.toString('utf8');
}

export function redactYouTubeSecrets(message: string, extraSecrets: string[] = []): string {
  let out = message;
  const candidates = [
    (process.env.YOUTUBE_CLIENT_ID ?? '').trim(),
    (process.env.YOUTUBE_CLIENT_SECRET ?? '').trim(),
    (process.env.YOUTUBE_REFRESH_TOKEN ?? '').trim(),
    (process.env.YOUTUBE_TOKEN_ENCRYPTION_KEY ?? '').trim(),
    (process.env.META_TOKEN_ENCRYPTION_KEY ?? '').trim(),
    ...extraSecrets,
  ];
  for (const s of candidates) {
    if (s && s.length >= 6) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out
    .replace(/\bya29\.[0-9A-Za-z._-]+\b/g, '[REDACTED]')
    .replace(/\b1\/\/[0-9A-Za-z._-]+\b/g, '[REDACTED]');
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function pruneExpiredStates(): void {
  const states = getPendingStates();
  const now = Date.now();
  for (const [key, entry] of states.entries()) {
    if (entry.expiresAt <= now) {
      states.delete(key);
    }
  }
  if (states.size >= MAX_PENDING_STATES) {
    const oldestKey = states.keys().next().value;
    if (oldestKey) states.delete(oldestKey);
  }
}

export function createYouTubeOAuthState(ownerUserId: string): {
  state: string;
  nonce: string;
  expiresAt: number;
} {
  pruneExpiredStates();
  const state = crypto.randomBytes(24).toString('base64url');
  const nonce = crypto.randomBytes(24).toString('base64url');
  const now = Date.now();
  const expiresAt = now + STATE_TTL_MS;

  getPendingStates().set(state, {
    nonceHash: sha256Hex(nonce),
    ownerUserId,
    createdAt: now,
    expiresAt,
  });

  return { state, nonce, expiresAt };
}

export function expireYouTubeOAuthStateForTests(state: string): void {
  const record = getPendingStates().get(state);
  if (record) {
    record.expiresAt = Date.now() - 1000;
  }
}

export function consumeYouTubeOAuthState(
  state: string | undefined,
  nonceCookie: string | undefined,
): { ok: true; ownerUserId: string } | { ok: false; error: string } {
  pruneExpiredStates();
  if (!state || !nonceCookie) {
    return { ok: false, error: 'Missing YouTube OAuth state or browser verification cookie.' };
  }
  const states = getPendingStates();
  const record = states.get(state);
  // Always delete on first check so state is strictly single-use and replay-proof.
  states.delete(state);

  if (!record) {
    return { ok: false, error: 'Invalid, expired, or already-used YouTube OAuth state.' };
  }
  if (record.expiresAt <= Date.now()) {
    return { ok: false, error: 'YouTube OAuth authorization session expired. Please try again.' };
  }

  const incomingHash = sha256Hex(nonceCookie);
  if (!constantTimeHexEqual(record.nonceHash, incomingHash)) {
    return { ok: false, error: 'YouTube OAuth browser-bound CSRF verification failed.' };
  }

  return { ok: true, ownerUserId: record.ownerUserId };
}

export function buildYouTubeStateCookieHeader(nonce: string, isHttps = true): string {
  const secureFlag = isHttps ? ' Secure;' : '';
  const sameSite = isHttps ? 'None' : 'Lax';
  return `${YOUTUBE_OAUTH_STATE_COOKIE}=${encodeURIComponent(nonce)}; HttpOnly;${secureFlag} SameSite=${sameSite}; Path=${YOUTUBE_OAUTH_CALLBACK_PATH}; Max-Age=600`;
}

export function clearYouTubeStateCookieHeader(isHttps = true): string {
  const secureFlag = isHttps ? ' Secure;' : '';
  const sameSite = isHttps ? 'None' : 'Lax';
  return `${YOUTUBE_OAUTH_STATE_COOKIE}=; HttpOnly;${secureFlag} SameSite=${sameSite}; Path=${YOUTUBE_OAUTH_CALLBACK_PATH}; Max-Age=0`;
}

export function buildYouTubeAuthUrl(state: string): string {
  const clientId = (process.env.YOUTUBE_CLIENT_ID ?? '').trim();
  if (!clientId) {
    throw new Error('YOUTUBE_CLIENT_ID is not configured.');
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getYouTubeRedirectUri(),
    response_type: 'code',
    scope: YOUTUBE_OAUTH_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export function setCachedYouTubeAccessToken(
  ownerUserId: string,
  accessToken: string,
  expiresInSeconds?: number,
): void {
  const ttlMs = typeof expiresInSeconds === 'number' && Number.isFinite(expiresInSeconds) && expiresInSeconds > 60
    ? expiresInSeconds * 1000
    : 3600_000;
  getAccessTokenCache().set(ownerUserId, {
    accessToken,
    expiresAtMs: Date.now() + ttlMs - ACCESS_TOKEN_SAFETY_WINDOW_MS,
  });
}

export function getCachedYouTubeAccessToken(ownerUserId: string): string | null {
  const entry = getAccessTokenCache().get(ownerUserId);
  if (!entry) return null;
  if (entry.expiresAtMs <= Date.now()) {
    getAccessTokenCache().delete(ownerUserId);
    return null;
  }
  return entry.accessToken;
}

export function clearCachedYouTubeAccessToken(ownerUserId?: string): void {
  if (ownerUserId) {
    getAccessTokenCache().delete(ownerUserId);
  } else {
    getAccessTokenCache().clear();
  }
}

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

interface GoogleChannelsResponse {
  items?: Array<{
    id?: string;
    snippet?: {
      title?: string;
    };
  }>;
  error?: {
    message?: string;
  };
}

export async function exchangeCodeForYouTubeConnection(params: {
  code: string;
  ownerUserId: string;
  fetchImpl?: typeof fetch;
}): Promise<StoredYouTubeConnection> {
  const clientId = (process.env.YOUTUBE_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.YOUTUBE_CLIENT_SECRET ?? '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('YouTube OAuth credentials (YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET) are not configured.');
  }

  const fetchImpl = params.fetchImpl ?? fetch;
  const redirectUri = getYouTubeRedirectUri();

  const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: params.code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
    signal: AbortSignal.timeout(20_000),
  });

  const tokenJson = (await tokenRes.json().catch(() => ({}))) as GoogleTokenResponse;
  if (!tokenRes.ok || !tokenJson.access_token) {
    const rawMsg = tokenJson.error_description || tokenJson.error || `HTTP ${tokenRes.status}`;
    throw new Error(
      redactYouTubeSecrets(
        `YouTube OAuth code exchange failed: ${rawMsg}`,
        [clientId, clientSecret, params.code, tokenJson.access_token ?? '', tokenJson.refresh_token ?? ''],
      ),
    );
  }

  const existing = await getYouTubeConnection(params.ownerUserId);
  const rawRefreshToken = (tokenJson.refresh_token ?? '').trim();
  let encryptedRefreshToken: string;
  if (rawRefreshToken) {
    encryptedRefreshToken = encryptYouTubeToken(rawRefreshToken);
  } else if (existing?.encryptedRefreshToken) {
    // Preserve existing valid refresh token if Google omits refresh_token on re-consent.
    encryptedRefreshToken = existing.encryptedRefreshToken;
  } else {
    throw new Error(
      'Google OAuth did not return an offline refresh token. Ensure access_type=offline and prompt=consent, then retry.',
    );
  }

  // Keep access token only in short-lived memory cache, never persisted to Postgres.
  setCachedYouTubeAccessToken(params.ownerUserId, tokenJson.access_token, tokenJson.expires_in);

  let channelId: string | null = existing?.channelId ?? null;
  let channelTitle: string | null = existing?.channelTitle ?? null;
  try {
    const chRes = await fetchImpl(
      'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${tokenJson.access_token}`,
        },
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (chRes.ok) {
      recordYouTubeApiQuotaUsage('channels.list');
      const chJson = (await chRes.json().catch(() => ({}))) as GoogleChannelsResponse;
      const first = chJson.items?.[0];
      if (first?.id) channelId = first.id;
      if (first?.snippet?.title) channelTitle = first.snippet.title;
    }
  } catch {
    // Non-fatal: refresh token exchange succeeded even if channel snippet lookup failed transiently.
  }

  const scopes = typeof tokenJson.scope === 'string' && tokenJson.scope.trim()
    ? tokenJson.scope.trim().split(/\s+/).filter(Boolean)
    : [...YOUTUBE_OAUTH_SCOPES];

  const nowIso = new Date().toISOString();
  return {
    ownerUserId: params.ownerUserId,
    encryptedRefreshToken,
    channelId,
    channelTitle,
    scopes,
    tokenType: tokenJson.token_type || 'Bearer',
    connectedAt: existing?.connectedAt ?? nowIso,
    updatedAt: nowIso,
  };
}

export async function saveYouTubeConnection(conn: StoredYouTubeConnection): Promise<void> {
  getMemoryConnections().set(conn.ownerUserId, conn);
  g.__frameforgeYouTubePgHasConnection = true;

  if (isPostgresEnabled()) {
    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO youtube_connections (
           owner_user_id, encrypted_refresh_token, channel_id, channel_title,
           scope, token_type, connected_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (owner_user_id) DO UPDATE SET
           encrypted_refresh_token = EXCLUDED.encrypted_refresh_token,
           channel_id = EXCLUDED.channel_id,
           channel_title = EXCLUDED.channel_title,
           scope = EXCLUDED.scope,
           token_type = EXCLUDED.token_type,
           updated_at = EXCLUDED.updated_at`,
        [
          conn.ownerUserId,
          conn.encryptedRefreshToken,
          conn.channelId,
          conn.channelTitle,
          conn.scopes.join(' '),
          conn.tokenType,
          conn.connectedAt,
          conn.updatedAt,
        ],
      );
    } catch {
      // Allow ephemeral operation if migration 005 has not been applied yet.
    }
  }
}

function mapPgRow(row: {
  owner_user_id: string;
  encrypted_refresh_token: string;
  channel_id: string | null;
  channel_title: string | null;
  scope: string;
  token_type: string;
  connected_at: string | Date;
  updated_at: string | Date;
}): StoredYouTubeConnection {
  return {
    ownerUserId: row.owner_user_id,
    encryptedRefreshToken: row.encrypted_refresh_token,
    channelId: row.channel_id,
    channelTitle: row.channel_title,
    scopes: String(row.scope || '').split(/\s+/).filter(Boolean),
    tokenType: row.token_type || 'Bearer',
    connectedAt: new Date(row.connected_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function getYouTubeConnection(ownerUserId: string): Promise<StoredYouTubeConnection | null> {
  const mem = getMemoryConnections().get(ownerUserId);
  if (mem) return mem;

  if (isPostgresEnabled()) {
    try {
      const pool = getPool();
      const res = await pool.query<{
        owner_user_id: string;
        encrypted_refresh_token: string;
        channel_id: string | null;
        channel_title: string | null;
        scope: string;
        token_type: string;
        connected_at: string | Date;
        updated_at: string | Date;
      }>('SELECT * FROM youtube_connections WHERE owner_user_id = $1 LIMIT 1', [ownerUserId]);
      const row = res.rows[0];
      if (!row) return null;
      const mapped = mapPgRow(row);
      getMemoryConnections().set(ownerUserId, mapped);
      g.__frameforgeYouTubePgHasConnection = true;
      return mapped;
    } catch {
      return null;
    }
  }
  return null;
}

export async function getActiveYouTubeConnection(
  preferredOwnerUserId?: string | null,
): Promise<StoredYouTubeConnection | null> {
  if (preferredOwnerUserId) {
    const direct = await getYouTubeConnection(preferredOwnerUserId);
    if (direct) return direct;
  }

  // Fallback to any connected admin account stored in memory or Postgres.
  const firstMem = getMemoryConnections().values().next().value as StoredYouTubeConnection | undefined;
  if (firstMem) return firstMem;

  if (isPostgresEnabled()) {
    try {
      const pool = getPool();
      const res = await pool.query<{
        owner_user_id: string;
        encrypted_refresh_token: string;
        channel_id: string | null;
        channel_title: string | null;
        scope: string;
        token_type: string;
        connected_at: string | Date;
        updated_at: string | Date;
      }>('SELECT * FROM youtube_connections ORDER BY updated_at DESC LIMIT 1');
      const row = res.rows[0];
      if (!row) return null;
      const mapped = mapPgRow(row);
      getMemoryConnections().set(mapped.ownerUserId, mapped);
      g.__frameforgeYouTubePgHasConnection = true;
      return mapped;
    } catch {
      return null;
    }
  }
  return null;
}

export function hasStoredYouTubeConnection(): boolean {
  return getMemoryConnections().size > 0 || Boolean(g.__frameforgeYouTubePgHasConnection);
}

export async function rotateYouTubeRefreshToken(
  ownerUserId: string,
  newRefreshToken: string,
): Promise<void> {
  const trimmed = newRefreshToken.trim();
  if (!trimmed) return;
  const existing = await getYouTubeConnection(ownerUserId);
  if (!existing) return;
  const updated: StoredYouTubeConnection = {
    ...existing,
    encryptedRefreshToken: encryptYouTubeToken(trimmed),
    updatedAt: new Date().toISOString(),
  };
  await saveYouTubeConnection(updated);
}

export async function disconnectYouTubeConnection(ownerUserId?: string): Promise<void> {
  if (ownerUserId) {
    getMemoryConnections().delete(ownerUserId);
    clearCachedYouTubeAccessToken(ownerUserId);
  } else {
    getMemoryConnections().clear();
    clearCachedYouTubeAccessToken();
  }

  if (isPostgresEnabled()) {
    try {
      const pool = getPool();
      if (ownerUserId) {
        await pool.query('DELETE FROM youtube_connections WHERE owner_user_id = $1', [ownerUserId]);
      } else {
        await pool.query('DELETE FROM youtube_connections');
      }
    } catch {
      // Ignore if migration 005 has not been applied yet.
    }
  }

  if (getMemoryConnections().size === 0) {
    g.__frameforgeYouTubePgHasConnection = false;
  }
}

function getQuotaBucket(): YouTubeQuotaBucket {
  const todayUtc = new Date().toISOString().slice(0, 10);
  if (!g.__frameforgeYouTubeQuotaBucket || g.__frameforgeYouTubeQuotaBucket.dayUtc !== todayUtc) {
    g.__frameforgeYouTubeQuotaBucket = {
      dayUtc: todayUtc,
      dailyUsedUnits: 0,
      videosInsert: 0,
      thumbnailsSet: 0,
      playlistItemsInsert: 0,
      channelsList: 0,
    };
  }
  return g.__frameforgeYouTubeQuotaBucket;
}

const YOUTUBE_OPERATION_COSTS = {
  'videos.insert': 1600,
  'thumbnails.set': 50,
  'playlistItems.insert': 50,
  'channels.list': 1,
} as const;

export function recordYouTubeApiQuotaUsage(
  operation: keyof typeof YOUTUBE_OPERATION_COSTS,
): YouTubeApiQuotaSummary {
  const bucket = getQuotaBucket();
  const units = YOUTUBE_OPERATION_COSTS[operation];
  bucket.dailyUsedUnits += units;
  if (operation === 'videos.insert') bucket.videosInsert += 1;
  else if (operation === 'thumbnails.set') bucket.thumbnailsSet += 1;
  else if (operation === 'playlistItems.insert') bucket.playlistItemsInsert += 1;
  else if (operation === 'channels.list') bucket.channelsList += 1;
  return getYouTubeApiQuotaSummary();
}

export function getYouTubeApiQuotaSummary(): YouTubeApiQuotaSummary {
  const bucket = getQuotaBucket();
  const rawLimit = Number(process.env.YOUTUBE_DAILY_QUOTA_UNITS ?? '10000');
  const dailyLimitUnits = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 10000;
  return {
    dayUtc: bucket.dayUtc,
    dailyLimitUnits,
    dailyUsedUnits: bucket.dailyUsedUnits,
    dailyRemainingUnits: Math.max(0, dailyLimitUnits - bucket.dailyUsedUnits),
    operationsToday: {
      videosInsert: bucket.videosInsert,
      thumbnailsSet: bucket.thumbnailsSet,
      playlistItemsInsert: bucket.playlistItemsInsert,
      channelsList: bucket.channelsList,
    },
    note: 'Tracked separately from AI generation quotas (YouTube Data API v3 default 10,000 units/day; videos.insert = 1,600 units).',
  };
}

export async function refreshYouTubeAccessTokenForConnection(params: {
  ownerUserId?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; accessToken: string; rotatedRefreshToken: boolean; source: 'oauth_store' | 'env_fallback' }
  | { ok: false; error: string; permanent: boolean }
> {
  const clientId = (process.env.YOUTUBE_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.YOUTUBE_CLIENT_SECRET ?? '').trim();
  if (!clientId || !clientSecret) {
    return {
      ok: false,
      error: 'YouTube OAuth credentials (YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET) are not configured.',
      permanent: true,
    };
  }

  const storedConn = await getActiveYouTubeConnection(params.ownerUserId);
  let refreshToken = '';
  let source: 'oauth_store' | 'env_fallback' = 'env_fallback';

  if (storedConn) {
    try {
      refreshToken = decryptYouTubeToken(storedConn.encryptedRefreshToken);
      source = 'oauth_store';
    } catch {
      return {
        ok: false,
        error: 'Stored YouTube refresh token could not be decrypted. Please reconnect YouTube OAuth.',
        permanent: true,
      };
    }
  } else {
    refreshToken = (process.env.YOUTUBE_REFRESH_TOKEN ?? '').trim();
  }

  if (!refreshToken) {
    return {
      ok: false,
      error: 'YouTube is not connected. Authorize YouTube OAuth or set YOUTUBE_REFRESH_TOKEN.',
      permanent: true,
    };
  }

  const fetchImpl = params.fetchImpl ?? fetch;
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
    signal: AbortSignal.timeout(20_000),
  });

  const payload = (await res.json().catch(() => ({}))) as GoogleTokenResponse;
  if (!res.ok || !payload.access_token) {
    const raw = payload.error_description || payload.error || `HTTP ${res.status}`;
    const safe = redactYouTubeSecrets(raw, [
      clientId,
      clientSecret,
      refreshToken,
      payload.access_token ?? '',
      payload.refresh_token ?? '',
    ]);
    const permanent = res.status === 400 || res.status === 401 || res.status === 403;
    return {
      ok: false,
      error: `YouTube OAuth token refresh failed: ${safe}`,
      permanent,
    };
  }

  let rotatedRefreshToken = false;
  if (storedConn) {
    setCachedYouTubeAccessToken(storedConn.ownerUserId, payload.access_token, payload.expires_in);
    const nextRefresh = (payload.refresh_token ?? '').trim();
    if (nextRefresh && nextRefresh !== refreshToken) {
      await rotateYouTubeRefreshToken(storedConn.ownerUserId, nextRefresh);
      rotatedRefreshToken = true;
    }
  }

  return {
    ok: true,
    accessToken: payload.access_token,
    rotatedRefreshToken,
    source,
  };
}

export function clearAllYouTubeStateForTests(): void {
  getPendingStates().clear();
  getMemoryConnections().clear();
  getAccessTokenCache().clear();
  g.__frameforgeYouTubePgHasConnection = false;
  g.__frameforgeYouTubeQuotaBucket = undefined;
}

export async function getSanitizedYouTubeStatus(
  ownerUserId?: string | null,
): Promise<SanitizedYouTubeStatus> {
  const missingEnvVars = getYouTubeMissingEnvVars();
  const configured = missingEnvVars.length === 0;
  const encryptionConfigured = isYouTubeTokenEncryptionConfigured();
  const envRefreshTokenConfigured = Boolean((process.env.YOUTUBE_REFRESH_TOKEN ?? '').trim());
  const redirectUri = getYouTubeRedirectUri();
  const conn = await getActiveYouTubeConnection(ownerUserId);
  const connected = Boolean(conn);

  let note = 'Connect your YouTube channel via Google OAuth 2.0 to authorize server-side uploads.';
  if (!configured) {
    note = `YouTube OAuth is not configured. Missing: ${missingEnvVars.join(', ')}.`;
  } else if (conn) {
    note = encryptionConfigured
      ? 'Refresh token is encrypted server-side with AES-256-GCM and never returned to the browser.'
      : 'Refresh token is encrypted with an ephemeral runtime key. Set YOUTUBE_TOKEN_ENCRYPTION_KEY (or META_TOKEN_ENCRYPTION_KEY) for persistence across restarts.';
  } else if (envRefreshTokenConfigured) {
    note = 'Using legacy YOUTUBE_REFRESH_TOKEN environment fallback. Connect via Google OAuth 2.0 for managed channel status and automatic token rotation.';
  }

  return {
    configured,
    connected,
    oauthConnected: connected,
    envRefreshTokenConfigured,
    channelId: conn?.channelId ?? null,
    channelTitle: conn?.channelTitle ?? null,
    scopes: conn?.scopes ? [...conn.scopes] : [],
    requiredScopes: [...YOUTUBE_OAUTH_SCOPES],
    redirectUri,
    callbackPath: YOUTUBE_OAUTH_CALLBACK_PATH,
    missingEnvVars,
    encryptionConfigured,
    connectedAt: conn?.connectedAt ?? null,
    updatedAt: conn?.updatedAt ?? null,
    apiQuota: getYouTubeApiQuotaSummary(),
    note,
  };
}

export function renderYouTubeOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
  channelTitle?: string | null,
): string {
  const payload = success
    ? {
        type: 'OAUTH_AUTH_SUCCESS',
        provider: 'youtube',
        channelTitle: channelTitle ?? null,
      }
    : {
        type: 'OAUTH_AUTH_ERROR',
        provider: 'youtube',
        error: errorMessage ?? 'YouTube authorization failed.',
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const heading = success ? 'YouTube Connected' : 'YouTube Authorization Failed';
  const body = success
    ? channelTitle
      ? `YouTube channel "${channelTitle}" was authorized. You can close this window.`
      : 'Your YouTube channel was authorized. You can close this window.'
    : (errorMessage ?? 'Please close this window and try connecting again.');
  const escapedBody = body
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${heading}</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0B0D10; color: #F8FAFC; display: grid; place-items: center; min-height: 100vh; }
    .card { max-width: 400px; padding: 24px; border: 1px solid #202630; background: #12161B; border-radius: 10px; text-align: center; }
    h1 { margin: 0 0 8px; font-size: 16px; }
    p { margin: 0 0 14px; font-size: 13px; color: #94A3B8; line-height: 1.5; }
    a { color: #60A5FA; font-size: 12px; text-decoration: none; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${heading}</h1>
    <p>${escapedBody}</p>
    <a href="/">Return to FrameForge</a>
  </div>
  <script>
    (function () {
      var data = ${safeJson};
      try {
        if (window.opener && window.opener !== window) {
          window.opener.postMessage(data, window.location.origin);
        }
      } catch (e) {}
      if (${success ? 'true' : 'false'}) {
        setTimeout(function () { window.close(); }, 600);
      }
    })();
  </script>
</body>
</html>`;
}
