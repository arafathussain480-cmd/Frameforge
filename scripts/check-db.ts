import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkDbHealth, closeDb, type DbHealthResult } from '../server/db/client.ts';
import { getPersistenceBackend } from '../server/db/index.ts';

export const TARGET_MIGRATION_VERSIONS = [
  '005_character_references_and_images',
  '005_youtube_oauth',
  '006_youtube_oauth',
] as const;

export type TargetMigrationVersion = (typeof TARGET_MIGRATION_VERSIONS)[number];

export function getTargetMigrationPresence(
  appliedMigrations: readonly string[],
): Record<TargetMigrationVersion, boolean> {
  const appliedSet = new Set(appliedMigrations);
  return {
    '005_character_references_and_images': appliedSet.has('005_character_references_and_images'),
    '005_youtube_oauth': appliedSet.has('005_youtube_oauth'),
    '006_youtube_oauth': appliedSet.has('006_youtube_oauth'),
  };
}

export function buildMigrationStatusReport(
  health: Pick<
    DbHealthResult,
    'ok' | 'schemaMigrationsTableExists' | 'appliedMigrations' | 'schemaVersion' | 'error'
  >,
): string {
  const lines: string[] = ['=== Read-Only Neon Migration Status Report ==='];

  if (!health.ok) {
    lines.push('Database connectivity: FAILED');
    lines.push(`Error: ${health.error ?? 'Connection failed.'}`);
    lines.push('schema_migrations table: UNKNOWN (database unreachable)');
    return lines.join('\n');
  }

  lines.push('Database connectivity: OK (read-only check)');

  if (!health.schemaMigrationsTableExists) {
    lines.push('schema_migrations table: DOES NOT EXIST');
    lines.push('Applied migration versions (0): none — schema_migrations table does not exist.');
  } else {
    lines.push('schema_migrations table: EXISTS');
    lines.push(`Latest schemaVersion: ${health.schemaVersion ?? 'none'}`);
    lines.push(`Applied migration versions (${health.appliedMigrations.length}):`);
    if (health.appliedMigrations.length === 0) {
      lines.push('  (none)');
    } else {
      for (const version of health.appliedMigrations) {
        lines.push(`  - ${version}`);
      }
    }
  }

  const targets = getTargetMigrationPresence(health.appliedMigrations);
  lines.push('Target migration checks:');
  for (const version of TARGET_MIGRATION_VERSIONS) {
    const present = health.schemaMigrationsTableExists && targets[version];
    lines.push(`  - ${version}: ${present ? 'YES (applied)' : 'NO (not recorded in schema_migrations)'}`);
  }

  return lines.join('\n');
}

export function buildGitHubStepSummary(
  health: Pick<
    DbHealthResult,
    'ok' | 'ssl' | 'latencyMs' | 'schemaMigrationsTableExists' | 'appliedMigrations' | 'schemaVersion' | 'error'
  >,
  backend: string,
): string {
  const lines: string[] = [
    '### Neon Read-Only Migration Status Report',
    '',
    `- **Connectivity:** ${health.ok ? 'OK' : 'FAILED'} (SSL: \`${String(health.ssl)}\`, Latency: \`${health.latencyMs}ms\`, Backend: \`${backend}\`)`,
  ];

  if (!health.ok) {
    lines.push(`- **Error:** ${health.error ?? 'Connection failed.'}`);
    lines.push('');
    return lines.join('\n');
  }

  lines.push(
    `- **\`schema_migrations\` table:** ${health.schemaMigrationsTableExists ? 'EXISTS' : 'DOES NOT EXIST'}`,
  );

  if (health.schemaMigrationsTableExists) {
    lines.push(`- **Applied versions (${health.appliedMigrations.length}):**`);
    if (health.appliedMigrations.length === 0) {
      lines.push('  - `(none)`');
    } else {
      for (const version of health.appliedMigrations) {
        lines.push(`  - \`${version}\``);
      }
    }
  } else {
    lines.push('- **Applied versions:** None (`schema_migrations` table does not exist)');
  }

  const targets = getTargetMigrationPresence(health.appliedMigrations);
  lines.push('', '| Target Migration Version | Recorded in `schema_migrations` |', '| --- | --- |');
  for (const version of TARGET_MIGRATION_VERSIONS) {
    const present = health.schemaMigrationsTableExists && targets[version];
    lines.push(`| \`${version}\` | ${present ? 'YES' : 'NO'} |`);
  }
  lines.push('');

  return lines.join('\n');
}

async function main() {
  let backend: string;
  try {
    backend = getPersistenceBackend();
  } catch (err) {
    console.error(
      JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid persistence backend configuration.',
      }),
    );
    process.exitCode = 1;
    return;
  }

  const hasDatabaseUrl = Boolean((process.env.DATABASE_URL ?? '').trim());
  if (!hasDatabaseUrl) {
    console.log(
      JSON.stringify({
        ok: false,
        backend,
        databaseUrlConfigured: false,
        message: 'DATABASE_URL is not set in this environment.',
      }),
    );
    process.exitCode = 1;
    return;
  }

  try {
    const health = await checkDbHealth();
    const targetMigrations = getTargetMigrationPresence(health.appliedMigrations);
    // Never print DATABASE_URL, host credentials, or raw driver error messages.
    console.log(
      JSON.stringify({
        ok: health.ok,
        backend,
        databaseUrlConfigured: true,
        ssl: health.ssl,
        latencyMs: health.latencyMs,
        schemaMigrationsTableExists: health.schemaMigrationsTableExists,
        schemaVersion: health.schemaVersion,
        appliedMigrations: health.appliedMigrations,
        targetMigrations,
        migration001Recorded: health.migration001Recorded,
        schemaComplete: health.schemaComplete,
        existingTables: health.existingTables,
        missingTables: health.missingTables,
        tableCounts: health.tableCounts,
        error: health.error,
      }),
    );
    console.log('');
    console.log(buildMigrationStatusReport(health));

    const summaryPath = (process.env.GITHUB_STEP_SUMMARY ?? '').trim();
    if (summaryPath) {
      try {
        fs.appendFileSync(summaryPath, `${buildGitHubStepSummary(health, backend)}\n`, 'utf-8');
      } catch {
        // Never fail the DB check if GitHub summary path is unwritable.
      }
    }

    if (!health.ok) process.exitCode = 1;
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
