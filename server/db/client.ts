import crypto from 'node:crypto';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

export type PersistenceBackend = 'file' | 'postgres';

let activePool: Pool | null = null;
let activePoolUrlHash: string | null = null;

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1';
}

function validateAndInspectDatabaseUrl(rawUrl: string): {
  connectionString: string;
  useSsl: boolean;
  isLoopback: boolean;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('DATABASE_URL is required when PERSISTENCE_BACKEND=postgres.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('DATABASE_URL is not a valid PostgreSQL connection URI.');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use postgres:// or postgresql:// protocol.');
  }

  const isLoopback = isLoopbackHost(parsed.hostname);
  const sslMode = (parsed.searchParams.get('sslmode') ?? '').toLowerCase();
  const explicitDisable = sslMode === 'disable' && isLoopback;
  const useSsl = !explicitDisable;

  return {
    connectionString: trimmed,
    useSsl,
    isLoopback,
  };
}

export function sanitizeDbError(error: unknown, fallback = 'Database operation failed.'): string {
  // Never echo DATABASE_URL, credentials, query text, or raw driver messages to logs/clients.
  if (error && typeof error === 'object' && 'code' in error) {
    const code = String((error as { code?: unknown }).code ?? '');
    if (code === '23505') return 'A record with that unique identifier already exists.';
    if (code === '23503') return 'Referenced database record does not exist.';
    if (code === '22P02') return 'Invalid identifier format.';
    if (code === '57014') return 'Database query timed out.';
    if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'ENOTFOUND' || code === '57P01') {
      return 'Database service is temporarily unavailable.';
    }
  }
  return fallback;
}

export function getPool(connectionUrlOverride?: string): Pool {
  const rawUrl = connectionUrlOverride ?? process.env.DATABASE_URL ?? '';
  const { connectionString, useSsl, isLoopback } = validateAndInspectDatabaseUrl(rawUrl);

  const cacheKey = crypto
    .createHash('sha256')
    .update(`${connectionString}\0${useSsl}\0${isLoopback}`, 'utf-8')
    .digest('hex');

  if (activePool && activePoolUrlHash === cacheKey) {
    return activePool;
  }

  const rawMax = Number(process.env.PG_POOL_MAX ?? 5);
  const max = Number.isFinite(rawMax) ? Math.min(20, Math.max(1, Math.round(rawMax))) : 5;

  const pool = new Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    query_timeout: 15_000,
    ssl: useSsl
      ? isLoopback
        ? { rejectUnauthorized: false }
        : { rejectUnauthorized: true }
      : false,
  });

  // Prevent unhandled pool-level errors from crashing the Node process; never log raw error details.
  pool.on('error', () => {
    console.error('[db] Idle PostgreSQL client error detected.');
  });

  activePool = pool;
  activePoolUrlHash = cacheKey;
  return pool;
}

export async function queryDb<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
  poolOverride?: Pool,
): Promise<QueryResult<T>> {
  const pool = poolOverride ?? getPool();
  return pool.query<T>(text, params);
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  poolOverride?: Pool,
): Promise<T> {
  const pool = poolOverride ?? getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors if connection was dropped.
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function checkDbHealth(poolOverride?: Pool): Promise<{
  ok: boolean;
  ssl: boolean;
  latencyMs: number;
  schemaVersion: string | null;
  tableCounts: Record<string, number> | null;
  error: string | null;
}> {
  const start = Date.now();
  let useSsl = false;
  try {
    const rawUrl = process.env.DATABASE_URL ?? '';
    if (!poolOverride) {
      useSsl = validateAndInspectDatabaseUrl(rawUrl).useSsl;
    } else {
      useSsl = Boolean(poolOverride.options.ssl);
    }
    const pool = poolOverride ?? getPool();
    await pool.query('SELECT 1 AS ok');
    const latencyMs = Date.now() - start;

    let schemaVersion: string | null = null;
    let tableCounts: Record<string, number> | null = null;
    try {
      const mig = await pool.query<{ version: string | null }>(
        'SELECT MAX(version) AS version FROM schema_migrations',
      );
      schemaVersion = mig.rows[0]?.version ?? null;
      const counts = await pool.query<{
        users: string;
        sessions: string;
        jobs: string;
        artifacts: string;
        providers: string;
        audit_logs: string;
      }>(
        `SELECT
          (SELECT COUNT(*)::text FROM users) AS users,
          (SELECT COUNT(*)::text FROM sessions) AS sessions,
          (SELECT COUNT(*)::text FROM jobs) AS jobs,
          (SELECT COUNT(*)::text FROM artifacts) AS artifacts,
          (SELECT COUNT(*)::text FROM providers) AS providers,
          (SELECT COUNT(*)::text FROM audit_logs) AS audit_logs`,
      );
      const row = counts.rows[0];
      if (row) {
        tableCounts = {
          users: Number(row.users),
          sessions: Number(row.sessions),
          jobs: Number(row.jobs),
          artifacts: Number(row.artifacts),
          providers: Number(row.providers),
          audit_logs: Number(row.audit_logs),
        };
      }
    } catch {
      // Schema not migrated yet — connectivity itself succeeded.
      schemaVersion = null;
      tableCounts = null;
    }

    return { ok: true, ssl: useSsl, latencyMs, schemaVersion, tableCounts, error: null };
  } catch (err) {
    return {
      ok: false,
      ssl: useSsl,
      latencyMs: Date.now() - start,
      schemaVersion: null,
      tableCounts: null,
      error: sanitizeDbError(err, 'Failed to connect to PostgreSQL.'),
    };
  }
}

export async function closeDb(): Promise<void> {
  if (activePool) {
    const pool = activePool;
    activePool = null;
    activePoolUrlHash = null;
    await pool.end();
  }
}
