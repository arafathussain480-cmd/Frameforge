import 'dotenv/config';
import { checkDbHealth, closeDb } from '../server/db/client.ts';
import { getPersistenceBackend } from '../server/db/index.ts';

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
    // Never print DATABASE_URL, host credentials, or raw driver error messages.
    console.log(
      JSON.stringify({
        ok: health.ok,
        backend,
        databaseUrlConfigured: true,
        ssl: health.ssl,
        latencyMs: health.latencyMs,
        schemaVersion: health.schemaVersion,
        appliedMigrations: health.appliedMigrations,
        migration001Recorded: health.migration001Recorded,
        schemaComplete: health.schemaComplete,
        existingTables: health.existingTables,
        missingTables: health.missingTables,
        tableCounts: health.tableCounts,
        error: health.error,
      }),
    );
    if (!health.ok) process.exitCode = 1;
  } finally {
    await closeDb().catch(() => {});
  }
}

void main();
