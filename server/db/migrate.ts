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

export interface MigrationRunResult {
  applied: string[];
  skipped: string[];
}

export function buildMigrationRunReport(result: MigrationRunResult): string {
  const lines: string[] = ['=== Neon Database Migration Report ==='];
  lines.push(`Applied in this run (${result.applied.length}):`);
  if (result.applied.length === 0) {
    lines.push('  (none)');
  } else {
    for (const v of result.applied) {
      lines.push(`  - ${v}`);
    }
  }
  lines.push(`Already applied / skipped (${result.skipped.length}):`);
  if (result.skipped.length === 0) {
    lines.push('  (none)');
  } else {
    for (const v of result.skipped) {
      lines.push(`  - ${v}`);
    }
  }
  return lines.join('\n');
}

export function buildMigrationRunStepSummary(result: MigrationRunResult): string {
  const lines: string[] = [
    '### Neon Database Schema Migration Report',
    '',
    `- **Applied in this run (${result.applied.length}):** ${result.applied.length ? result.applied.map((v) => `\`${v}\``).join(', ') : 'None'}`,
    `- **Already applied / skipped (${result.skipped.length}):** ${result.skipped.length ? result.skipped.map((v) => `\`${v}\``).join(', ') : 'None'}`,
    '',
  ];
  return lines.join('\n');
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
    console.log('');
    console.log(buildMigrationRunReport(result));

    const summaryPath = (process.env.GITHUB_STEP_SUMMARY ?? '').trim();
    if (summaryPath) {
      try {
        fs.appendFileSync(summaryPath, `${buildMigrationRunStepSummary(result)}\n`, 'utf-8');
      } catch {
        // Never fail migration reporting if GitHub summary path is unwritable.
      }
    }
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
