import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { closeDb, getPool, sanitizeDbError, withTransaction } from './client.ts';

const MIGRATIONS_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'migrations');

export async function runMigrations(poolOverride?: Pool): Promise<{
  applied: string[];
  skipped: string[];
}> {
  const pool = poolOverride ?? getPool();
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied: string[] = [];
  const skipped: string[] = [];

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const existingRes = await pool.query<{ version: string }>('SELECT version FROM schema_migrations');
  const existing = new Set(existingRes.rows.map((r) => r.version));

  for (const file of files) {
    const version = path.basename(file, '.sql');
    if (existing.has(version)) {
      skipped.push(version);
      continue;
    }

    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8');
    await withTransaction(async (client) => {
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING',
        [version],
      );
    }, pool);
    applied.push(version);
  }

  return { applied, skipped };
}

async function main() {
  try {
    const result = await runMigrations();
    console.log(
      JSON.stringify({
        ok: true,
        applied: result.applied,
        skipped: result.skipped,
      }),
    );
  } catch (err) {
    console.error(
      JSON.stringify({
        ok: false,
        error: sanitizeDbError(err, 'Migration failed. Confirm DATABASE_URL is valid and reachable.'),
      }),
    );
    process.exitCode = 1;
  } finally {
    await closeDb().catch(() => {});
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  void main();
}
