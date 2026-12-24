import crypto from 'node:crypto';
import { getPool } from '../db/client.js';

export const META_OAUTH_STATE_COOKIE = 'fb_oauth_state_nonce';
export const META_OAUTH_CALLBACK_PATH = '/auth/facebook/callback';
export const META_OAUTH_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
] as const;

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 500;
const PUBLISH_TASKS = new Set(['CREATE_CONTENT', 'MANAGE']);
const DEFAULT_GRAPH_VERSION = 'v21.0';

export interface StoredFacebookPage {
  id: string;
  name: string;
  category: string | null;
  tasks: string[];
  canPublish: boolean;
  encryptedAccessToken: string;
}

export interface StoredFacebookConnection {
  ownerUserId: string;
  encryptedUserAccessToken: string;
  tokenType: string;
  expiresAt: string | null;
  selectedPageId: string | null;
  pages: StoredFacebookPage[];
  connectedAt: string;
  updatedAt: string;
}

export interface SanitizedFacebookPage {
  id: string;
  name: string;
  category: string | null;
  tasks: string[];
  canPublish: boolean;
}

export interface SanitizedFacebookStatus {
  configured: boolean;
  connected: boolean;
  needsReauthorization: boolean;
  expiresAt: string | null;
  expiresInSeconds: number | null;
  selectedPageId: string | null;
  pages: SanitizedFacebookPage[];
  missingEnvVars: string[];
  requiredScopes: string[];
  callbackPath: string;
  encryptionConfigured: boolean;
  graphApiVersion: string;
  note: string;
}

interface PendingOAuthState {
  nonceHash: string;
  ownerUserId: string;
  createdAt: number;
  expiresAt: number;
}

type GlobalWithMetaState = typeof globalThis & {
  __frameforgeMetaOAuthStates?: Map<string, PendingOAuthState>;
  __frameforgeMetaConnections?: Map<string, StoredFacebookConnection>;
  __frameforgeMetaEphemeralKey?: Buffer;
};

const g = globalThis as GlobalWithMetaState;

function getPendingStates(): Map<string, PendingOAuthState> {
  if (!g.__frameforgeMetaOAuthStates) {
    g.__frameforgeMetaOAuthStates = new Map();
  }
  return g.__frameforgeMetaOAuthStates;
}

function getMemoryConnections(): Map<string, StoredFacebookConnection> {
  if (!g.__frameforgeMetaConnections) {
    g.__frameforgeMetaConnections = new Map();
  }
  return g.__frameforgeMetaConnections;
}

function isPostgresEnabled(): boolean {
  return (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres'
    && Boolean((process.env.DATABASE_URL ?? '').trim());
}

export function getMetaGraphApiVersion(): string {
  const raw = (process.env.META_GRAPH_API_VERSION ?? DEFAULT_GRAPH_VERSION).trim();
  return /^v\d+\.\d+$/.test(raw) ? raw : DEFAULT_GRAPH_VERSION;
}

export function getMetaMissingEnvVars(): string[] {
  const missing: string[] = [];
  if (!(process.env.META_APP_ID ?? '').trim()) missing.push('META_APP_ID');
  if (!(process.env.META_APP_SECRET ?? '').trim()) missing.push('META_APP_SECRET');
  return missing;
}

export function isMetaOAuthConfigured(): boolean {
  return getMetaMissingEnvVars().length === 0;
}

export function isMetaTokenEncryptionConfigured(): boolean {
  return Boolean((process.env.META_TOKEN_ENCRYPTION_KEY ?? '').trim());
}

function getEncryptionKey(): Buffer {
  const rawKey = (process.env.META_TOKEN_ENCRYPTION_KEY ?? '').trim();
  if (rawKey) {
    return crypto.createHash('sha256').update(rawKey, 'utf8').digest();
  }
  if (!g.__frameforgeMetaEphemeralKey) {
    g.__frameforgeMetaEphemeralKey = crypto.randomBytes(32);
  }
  return g.__frameforgeMetaEphemeralKey;
}

export function encryptToken(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${authTag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

export function decryptToken(encrypted: string): string {
  const parts = encrypted.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Stored token payload has an invalid format.');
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

export function getAppUrl(): string {
  const raw = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  return raw || 'http://localhost:3000';
}

export function getFacebookRedirectUri(): string {
  return `${getAppUrl()}${META_OAUTH_CALLBACK_PATH}`;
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

export function createMetaOAuthState(ownerUserId: string): {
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

export function consumeMetaOAuthState(
  state: string | undefined,
  nonceCookie: string | undefined,
): { ok: true; ownerUserId: string } | { ok: false; error: string } {
  pruneExpiredStates();
  if (!state || !nonceCookie) {
    return { ok: false, error: 'Missing OAuth state or browser verification cookie.' };
  }
  const states = getPendingStates();
  const record = states.get(state);
  // Always delete on first check so state is strictly single-use.
  states.delete(state);

  if (!record) {
    return { ok: false, error: 'Invalid or already-used OAuth state.' };
  }
  if (record.expiresAt <= Date.now()) {
    return { ok: false, error: 'OAuth authorization session expired. Please try again.' };
  }

  const incomingHash = sha256Hex(nonceCookie);
  if (!constantTimeHexEqual(record.nonceHash, incomingHash)) {
    return { ok: false, error: 'OAuth browser-bound verification failed.' };
  }

  return { ok: true, ownerUserId: record.ownerUserId };
}

export function buildFacebookStateCookieHeader(nonce: string): string {
  const isHttps = getAppUrl().startsWith('https://');
  const secureFlag = isHttps ? ' Secure;' : '';
  // Intentionally unpartitioned (no Partitioned attribute) so popup & iframe share the cookie jar.
  return `${META_OAUTH_STATE_COOKIE}=${encodeURIComponent(nonce)}; HttpOnly;${secureFlag} SameSite=${isHttps ? 'None' : 'Lax'}; Path=${META_OAUTH_CALLBACK_PATH}; Max-Age=600`;
}

export function clearFacebookStateCookieHeader(): string {
  const isHttps = getAppUrl().startsWith('https://');
  const secureFlag = isHttps ? ' Secure;' : '';
  return `${META_OAUTH_STATE_COOKIE}=; HttpOnly;${secureFlag} SameSite=${isHttps ? 'None' : 'Lax'}; Path=${META_OAUTH_CALLBACK_PATH}; Max-Age=0`;
}

export function buildFacebookAuthUrl(state: string): string {
  const appId = (process.env.META_APP_ID ?? '').trim();
  if (!appId) {
    throw new Error('META_APP_ID is not configured.');
  }
  const version = getMetaGraphApiVersion();
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: getFacebookRedirectUri(),
    state,
    scope: META_OAUTH_SCOPES.join(','),
    response_type: 'code',
    auth_type: 'rerequest',
  });
  return `https://www.facebook.com/${version}/dialog/oauth?${params.toString()}`;
}

export function canPagePublish(tasks: string[] | undefined): boolean {
  if (!Array.isArray(tasks) || tasks.length === 0) return false;
  return tasks.some((t) => PUBLISH_TASKS.has(String(t).toUpperCase()));
}

export function isConnectionExpired(conn: StoredFacebookConnection | null): boolean {
  if (!conn) return false;
  if (!conn.expiresAt) return false;
  const ts = Date.parse(conn.expiresAt);
  if (!Number.isFinite(ts)) return true;
  return ts <= Date.now();
}

interface MetaTokenResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  error?: { message?: string; code?: number; type?: string };
}

interface MetaAccountsResponse {
  data?: Array<{
    id?: string;
    name?: string;
    category?: string;
    access_token?: string;
    tasks?: string[];
  }>;
  error?: { message?: string; code?: number; type?: string };
}

export async function exchangeCodeForFacebookConnection(params: {
  code: string;
  ownerUserId: string;
  fetchImpl?: typeof fetch;
}): Promise<StoredFacebookConnection> {
  const appId = (process.env.META_APP_ID ?? '').trim();
  const appSecret = (process.env.META_APP_SECRET ?? '').trim();
  if (!appId || !appSecret) {
    throw new Error('Meta OAuth credentials (META_APP_ID / META_APP_SECRET) are not configured.');
  }

  const fetchFn = params.fetchImpl ?? fetch;
  const version = getMetaGraphApiVersion();
  const redirectUri = getFacebookRedirectUri();

  // 1. Exchange authorization code for short-lived user token.
  const tokenUrl = new URL(`https://graph.facebook.com/${version}/oauth/access_token`);
  tokenUrl.searchParams.set('client_id', appId);
  tokenUrl.searchParams.set('redirect_uri', redirectUri);
  tokenUrl.searchParams.set('client_secret', appSecret);
  tokenUrl.searchParams.set('code', params.code);

  const tokenRes = await fetchFn(tokenUrl.toString(), { method: 'GET' });
  const tokenBody = (await tokenRes.json().catch(() => ({}))) as MetaTokenResponse;
  if (!tokenRes.ok || !tokenBody.access_token) {
    throw new Error(tokenBody.error?.message ?? 'Failed to exchange Facebook authorization code.');
  }

  // 2. Exchange short-lived user token for long-lived user token (best effort).
  let userAccessToken = tokenBody.access_token;
  let expiresIn = typeof tokenBody.expires_in === 'number' ? tokenBody.expires_in : undefined;
  let tokenType = tokenBody.token_type ?? 'bearer';

  const longUrl = new URL(`https://graph.facebook.com/${version}/oauth/access_token`);
  longUrl.searchParams.set('grant_type', 'fb_exchange_token');
  longUrl.searchParams.set('client_id', appId);
  longUrl.searchParams.set('client_secret', appSecret);
  longUrl.searchParams.set('fb_exchange_token', tokenBody.access_token);

  const longRes = await fetchFn(longUrl.toString(), { method: 'GET' });
  if (longRes.ok) {
    const longBody = (await longRes.json().catch(() => ({}))) as MetaTokenResponse;
    if (longBody.access_token) {
      userAccessToken = longBody.access_token;
      tokenType = longBody.token_type ?? tokenType;
      if (typeof longBody.expires_in === 'number') {
        expiresIn = longBody.expires_in;
      }
    }
  }

  // 3. Fetch managed Facebook Pages ONLY (never personal profile feed publishing).
  const accountsUrl = new URL(`https://graph.facebook.com/${version}/me/accounts`);
  accountsUrl.searchParams.set('fields', 'id,name,category,access_token,tasks');
  accountsUrl.searchParams.set('access_token', userAccessToken);

  const accountsRes = await fetchFn(accountsUrl.toString(), { method: 'GET' });
  const accountsBody = (await accountsRes.json().catch(() => ({}))) as MetaAccountsResponse;
  if (!accountsRes.ok || accountsBody.error) {
    throw new Error(accountsBody.error?.message ?? 'Failed to fetch managed Facebook Pages.');
  }

  const rawPages = Array.isArray(accountsBody.data) ? accountsBody.data : [];
  const pages: StoredFacebookPage[] = rawPages
    .filter((p) => Boolean(p.id && p.name && p.access_token))
    .map((p) => {
      const tasks = Array.isArray(p.tasks) ? p.tasks.map((t) => String(t).toUpperCase()) : [];
      return {
        id: String(p.id),
        name: String(p.name),
        category: p.category ? String(p.category) : null,
        tasks,
        canPublish: canPagePublish(tasks),
        encryptedAccessToken: encryptToken(String(p.access_token)),
      };
    });

  const firstPublishable = pages.find((p) => p.canPublish) ?? pages[0] ?? null;
  const nowIso = new Date().toISOString();
  const expiresAt = typeof expiresIn === 'number' && expiresIn > 0
    ? new Date(Date.now() + expiresIn * 1000).toISOString()
    : null;

  return {
    ownerUserId: params.ownerUserId,
    encryptedUserAccessToken: encryptToken(userAccessToken),
    tokenType,
    expiresAt,
    selectedPageId: firstPublishable ? firstPublishable.id : null,
    pages,
    connectedAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function saveFacebookConnection(conn: StoredFacebookConnection): Promise<void> {
  getMemoryConnections().set(conn.ownerUserId, conn);

  if (isPostgresEnabled()) {
    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO facebook_connections (
           owner_user_id,
           encrypted_user_token,
           token_type,
           expires_at,
           selected_page_id,
           pages_json,
           connected_at,
           updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
         ON CONFLICT (owner_user_id) DO UPDATE SET
           encrypted_user_token = EXCLUDED.encrypted_user_token,
           token_type = EXCLUDED.token_type,
           expires_at = EXCLUDED.expires_at,
           selected_page_id = EXCLUDED.selected_page_id,
           pages_json = EXCLUDED.pages_json,
           updated_at = EXCLUDED.updated_at`,
        [
          conn.ownerUserId,
          conn.encryptedUserAccessToken,
          conn.tokenType,
          conn.expiresAt,
          conn.selectedPageId,
          JSON.stringify(conn.pages),
          conn.connectedAt,
          conn.updatedAt,
        ],
      );
    } catch {
      // Keep memory copy if migration 003 has not been applied yet.
    }
  }
}

export async function getFacebookConnection(ownerUserId: string): Promise<StoredFacebookConnection | null> {
  if (isPostgresEnabled()) {
    try {
      const pool = getPool();
      const res = await pool.query<{
        owner_user_id: string;
        encrypted_user_token: string;
        token_type: string;
        expires_at: string | Date | null;
        selected_page_id: string | null;
        pages_json: StoredFacebookPage[];
        connected_at: string | Date;
        updated_at: string | Date;
      }>(
        `SELECT owner_user_id, encrypted_user_token, token_type, expires_at,
                selected_page_id, pages_json, connected_at, updated_at
         FROM facebook_connections
         WHERE owner_user_id = $1`,
        [ownerUserId],
      );
      if (res.rows[0]) {
        const row = res.rows[0];
        const loaded: StoredFacebookConnection = {
          ownerUserId: row.owner_user_id,
          encryptedUserAccessToken: row.encrypted_user_token,
          tokenType: row.token_type,
          expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
          selectedPageId: row.selected_page_id,
          pages: Array.isArray(row.pages_json) ? row.pages_json : [],
          connectedAt: new Date(row.connected_at).toISOString(),
          updatedAt: new Date(row.updated_at).toISOString(),
        };
        getMemoryConnections().set(ownerUserId, loaded);
        return loaded;
      }
    } catch {
      // Fallback to in-memory cache if table is not migrated yet.
    }
  }

  return getMemoryConnections().get(ownerUserId) ?? null;
}

export async function selectFacebookPage(
  ownerUserId: string,
  pageId: string,
): Promise<{ ok: true; connection: StoredFacebookConnection } | { ok: false; error: string }> {
  const conn = await getFacebookConnection(ownerUserId);
  if (!conn) {
    return { ok: false, error: 'Facebook account is not connected.' };
  }
  const page = conn.pages.find((p) => p.id === pageId);
  if (!page) {
    return { ok: false, error: 'Selected Facebook Page was not found in authorized Pages.' };
  }
  if (!page.canPublish) {
    return {
      ok: false,
      error: `Selected Page "${page.name}" is missing CREATE_CONTENT or MANAGE publishing permissions.`,
    };
  }
  const updated: StoredFacebookConnection = {
    ...conn,
    selectedPageId: page.id,
    updatedAt: new Date().toISOString(),
  };
  await saveFacebookConnection(updated);
  return { ok: true, connection: updated };
}

export async function disconnectFacebookConnection(ownerUserId: string): Promise<void> {
  getMemoryConnections().delete(ownerUserId);
  if (isPostgresEnabled()) {
    try {
      const pool = getPool();
      await pool.query('DELETE FROM facebook_connections WHERE owner_user_id = $1', [ownerUserId]);
    } catch {
      // Ignore if migration 003 is not yet applied.
    }
  }
}

export function clearAllMetaStateForTests(): void {
  getPendingStates().clear();
  getMemoryConnections().clear();
}

export async function getSanitizedFacebookStatus(ownerUserId: string): Promise<SanitizedFacebookStatus> {
  const missingEnvVars = getMetaMissingEnvVars();
  const configured = missingEnvVars.length === 0;
  const encryptionConfigured = isMetaTokenEncryptionConfigured();
  const conn = await getFacebookConnection(ownerUserId);
  const expired = isConnectionExpired(conn);

  const expiresInSeconds = conn?.expiresAt
    ? Math.max(0, Math.floor((Date.parse(conn.expiresAt) - Date.now()) / 1000))
    : null;

  const pages: SanitizedFacebookPage[] = (conn?.pages ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    category: p.category,
    tasks: [...p.tasks],
    canPublish: p.canPublish,
  }));

  let note = 'Connect a Meta account with managed Facebook Page permissions to publish videos or Reels.';
  if (!configured) {
    note = `Meta OAuth is not configured. Missing: ${missingEnvVars.join(', ')}.`;
  } else if (conn && expired) {
    note = 'Facebook authorization token has expired. Please reconnect to reauthorize publishing.';
  } else if (conn && pages.length === 0) {
    note = 'Connected, but no managed Facebook Pages were returned. Personal profile publishing is not permitted.';
  } else if (conn) {
    note = encryptionConfigured
      ? 'Tokens are encrypted server-side with AES-256-GCM and never returned to the browser.'
      : 'Tokens are encrypted with an ephemeral runtime key. Set META_TOKEN_ENCRYPTION_KEY for persistent decryption across restarts.';
  }

  return {
    configured,
    connected: Boolean(conn),
    needsReauthorization: Boolean(conn && (expired || pages.every((p) => !p.canPublish))),
    expiresAt: conn?.expiresAt ?? null,
    expiresInSeconds,
    selectedPageId: conn?.selectedPageId ?? null,
    pages,
    missingEnvVars,
    requiredScopes: [...META_OAUTH_SCOPES],
    callbackPath: META_OAUTH_CALLBACK_PATH,
    encryptionConfigured,
    graphApiVersion: getMetaGraphApiVersion(),
    note,
  };
}

export function renderFacebookOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider: 'facebook' }
    : { type: 'OAUTH_AUTH_ERROR', provider: 'facebook', error: errorMessage ?? 'Facebook authorization failed.' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const heading = success ? 'Facebook Connected' : 'Authorization Failed';
  const body = success
    ? 'Your managed Facebook Pages were authorized. You can close this window.'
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
    .card { max-width: 380px; padding: 24px; border: 1px solid #202630; background: #12161B; border-radius: 10px; text-align: center; }
    h1 { margin: 0 0 8px; font-size: 16px; }
    p { margin: 0; font-size: 13px; color: #94A3B8; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${heading}</h1>
    <p>${escapedBody}</p>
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
