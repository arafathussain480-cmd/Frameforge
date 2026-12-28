import crypto from 'node:crypto';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

export type PersistenceBackend = 'file' | 'postgres';

let activePool: Pool | null = null;
let activePoolUrlHash: string | null = null;
let lastDbErrorCode: string | null = null;
let lastDbErrorMessage: string | null = null;
let lastDbErrorAt: string | null = null;
let lastDbOkAt: string | null = null;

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

export function redactDbSecrets(text: string): string {
  let out = String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
  const envUrl = (process.env.DATABASE_URL ?? '').trim();
  if (envUrl) {
    out = out.split(envUrl).join('[REDACTED_DATABASE_URL]');
  }
  out = out.replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, '[REDACTED_DB_URI]');
  out = out.replace(/\b(password|passwd|pwd|secret|token)\s*=\s*[^\s;,&]+/gi, '$1=[REDACTED]');
  out = out.replace(/\b(user|username)\s*=\s*[^\s;,&]+/gi, '$1=[REDACTED]');
  if (out.length > 240) out = `${out.slice(0, 237)}...`;
  return out;
}

export function extractSafeDbError(error: unknown): { code: string | null; message: string } {
  let code: string | null = null;
  let rawMessage = '';
  if (error && typeof error === 'object') {
    if ('code' in error) {
      const candidate = String((error as { code?: unknown }).code ?? '').trim();
      if (/^[A-Za-z0-9_]{2,40}$/.test(candidate)) code = candidate;
    }
    if (error instanceof Error && error.message) {
      rawMessage = error.message;
    } else if ('message' in error && typeof (error as { message?: unknown }).message === 'string') {
      rawMessage = (error as { message: string }).message;
    }
  } else if (typeof error === 'string') {
    rawMessage = error;
  }
  const message = redactDbSecrets(rawMessage || 'Unknown database error.');
  return { code, message };
}

export function recordDbError(error: unknown): { code: string | null; message: string } {
  const safe = extractSafeDbError(error);
  lastDbErrorCode = safe.code;
  lastDbErrorMessage = safe.message;
  lastDbErrorAt = new Date().toISOString();
  return safe;
}

export function recordDbSuccess(): void {
  lastDbOkAt = new Date().toISOString();
}

export function getLastDbErrorStatus(): {
  lastDbErrorCode: string | null;
  lastDbErrorMessage: string | null;
  lastDbErrorAt: string | null;
  lastDbOkAt: string | null;
} {
  return {
    lastDbErrorCode,
    lastDbErrorMessage,
    lastDbErrorAt,
    lastDbOkAt,
  };
}

export function getDbConfigSummary(): {
  databaseConfigured: boolean;
  databaseUrlValid: boolean;
  databaseSslEnabled: boolean | null;
  databaseUrlError: string | null;
} {
  const rawUrl = (process.env.DATABASE_URL ?? '').trim();
  if (!rawUrl) {
    return {
      databaseConfigured: false,
      databaseUrlValid: false,
      databaseSslEnabled: null,
      databaseUrlError: 'DATABASE_URL is not set.',
    };
  }
  try {
    const inspected = validateAndInspectDatabaseUrl(rawUrl);
    return {
      databaseConfigured: true,
      databaseUrlValid: true,
      databaseSslEnabled: inspected.useSsl,
      databaseUrlError: null,
    };
  } catch (err) {
    return {
      databaseConfigured: true,
      databaseUrlValid: false,
      databaseSslEnabled: null,
      databaseUrlError: extractSafeDbError(err).message,
    };
  }
}

export function sanitizeDbError(error: unknown, fallback = 'Database operation failed.'): string {
  // Never echo DATABASE_URL, credentials, query text, or raw driver messages to clients.
  if (error && typeof error === 'object' && 'code' in error) {
    const code = String((error as { code?: unknown }).code ?? '');
    if (code === '23505') return 'A record with that unique identifier already exists.';
    if (code === '23503') return 'Referenced database record does not exist.';
    if (code === '22P02') return 'Invalid identifier format.';
    if (code === '57014') return 'Database query timed out.';
    if (code === '28P01') return 'Database authentication failed.';
    if (code === '3D000') return 'Configured database does not exist.';
    if (code === '42P01') return 'Database schema is not migrated (missing required table).';
    if (
      code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
      code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
      code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
      code === 'ERR_TLS_CERT_ALTNAME_INVALID'
    ) {
      return 'Database TLS certificate verification failed.';
    }
    if (
      code === 'ECONNREFUSED' ||
      code === 'ETIMEDOUT' ||
      code === 'ENOTFOUND' ||
      code === 'ECONNRESET' ||
      code === 'EAI_AGAIN' ||
      code === '57P01' ||
      code === '08000' ||
      code === '08001' ||
      code === '08003' ||
      code === '08006' ||
      code === '08P01'
    ) {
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

  // Prevent unhandled pool-level errors from crashing the Node process; log safe code + redacted message only.
  pool.on('error', (err) => {
    const safe = recordDbError(err);
    console.error(
      `[db] Idle PostgreSQL client error detected${safe.code ? ` [code=${safe.code}]` : ''}: ${safe.message}`,
    );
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
  try {
    const res = await pool.query<T>(text, params);
    recordDbSuccess();
    return res;
  } catch (err) {
    recordDbError(err);
    throw err;
  }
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

export const EXPECTED_SCHEMA_TABLES = [
  'schema_migrations',
  'users',
  'sessions',
  'jobs',
  'job_checkpoints',
  'job_logs',
  'job_retries',
  'artifacts',
  'providers',
  'platform_settings',
  'audit_logs',
] as const;

const COUNT_QUERIES: Record<(typeof EXPECTED_SCHEMA_TABLES)[number], string> = {
  schema_migrations: 'SELECT COUNT(*)::text AS cnt FROM schema_migrations',
  users: 'SELECT COUNT(*)::text AS cnt FROM users',
  sessions: 'SELECT COUNT(*)::text AS cnt FROM sessions',
  jobs: 'SELECT COUNT(*)::text AS cnt FROM jobs',
  job_checkpoints: 'SELECT COUNT(*)::text AS cnt FROM job_checkpoints',
  job_logs: 'SELECT COUNT(*)::text AS cnt FROM job_logs',
  job_retries: 'SELECT COUNT(*)::text AS cnt FROM job_retries',
  artifacts: 'SELECT COUNT(*)::text AS cnt FROM artifacts',
  providers: 'SELECT COUNT(*)::text AS cnt FROM providers',
  platform_settings: 'SELECT COUNT(*)::text AS cnt FROM platform_settings',
  audit_logs: 'SELECT COUNT(*)::text AS cnt FROM audit_logs',
};

export interface DbHealthResult {
  ok: boolean;
  ssl: boolean;
  latencyMs: number;
  schemaMigrationsTableExists: boolean;
  schemaVersion: string | null;
  appliedMigrations: string[];
  migration001Recorded: boolean;
  expectedTables: string[];
  existingTables: string[];
  missingTables: string[];
  schemaComplete: boolean;
  tableCounts: Record<string, number> | null;
  error: string | null;
}

export async function checkDbHealth(poolOverride?: Pool): Promise<DbHealthResult> {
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
    recordDbSuccess();
    const latencyMs = Date.now() - start;

    let schemaMigrationsTableExists = false;
    let schemaVersion: string | null = null;
    let appliedMigrations: string[] = [];
    let migration001Recorded = false;
    let existingTables: string[] = [];
    let missingTables: string[] = [...EXPECTED_SCHEMA_TABLES];
    let tableCounts: Record<string, number> | null = null;

    let foundSet = new Set<string>();
    try {
      const tableRes = await pool.query<{ table_name: string }>(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = current_schema()
           AND table_type = 'BASE TABLE'
           AND table_name = ANY($1::text[])`,
        [[...EXPECTED_SCHEMA_TABLES]],
      );
      foundSet = new Set(tableRes.rows.map((r) => String(r.table_name)));
      existingTables = EXPECTED_SCHEMA_TABLES.filter((t) => foundSet.has(t));
      missingTables = EXPECTED_SCHEMA_TABLES.filter((t) => !foundSet.has(t));
      schemaMigrationsTableExists = foundSet.has('schema_migrations');
    } catch {
      // Schema inspection failed — connectivity itself succeeded.
      schemaMigrationsTableExists = false;
      existingTables = [];
      missingTables = [...EXPECTED_SCHEMA_TABLES];
    }

    if (schemaMigrationsTableExists) {
      try {
        const migRes = await pool.query<{ version: string }>(
          'SELECT version FROM schema_migrations ORDER BY version ASC',
        );
        appliedMigrations = migRes.rows.map((r) => String(r.version));
        schemaVersion = appliedMigrations.at(-1) ?? null;
        migration001Recorded = appliedMigrations.some(
          (v) => v === '001_initial' || v === '001' || v.startsWith('001_'),
        );
      } catch {
        schemaVersion = null;
        appliedMigrations = [];
        migration001Recorded = false;
      }
    }

    if (existingTables.length > 0) {
      try {
        const countsMap: Record<string, number> = {};
        for (const table of EXPECTED_SCHEMA_TABLES) {
          if (!foundSet.has(table)) continue;
          const cntRes = await pool.query<{ cnt: string }>(COUNT_QUERIES[table]);
          countsMap[table] = Number(cntRes.rows[0]?.cnt ?? 0);
        }
        tableCounts = countsMap;
      } catch {
        tableCounts = null;
      }
    }

    const schemaComplete = missingTables.length === 0 && migration001Recorded;

    return {
      ok: true,
      ssl: useSsl,
      latencyMs,
      schemaMigrationsTableExists,
      schemaVersion,
      appliedMigrations,
      migration001Recorded,
      expectedTables: [...EXPECTED_SCHEMA_TABLES],
      existingTables,
      missingTables,
      schemaComplete,
      tableCounts,
      error: null,
    };
  } catch (err) {
    recordDbError(err);
    return {
      ok: false,
      ssl: useSsl,
      latencyMs: Date.now() - start,
      schemaMigrationsTableExists: false,
      schemaVersion: null,
      appliedMigrations: [],
      migration001Recorded: false,
      expectedTables: [...EXPECTED_SCHEMA_TABLES],
      existingTables: [],
      missingTables: [...EXPECTED_SCHEMA_TABLES],
      schemaComplete: false,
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
