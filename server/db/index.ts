import type { PersistenceBackend } from './client.ts';
import { FileRepository } from './fileRepository.ts';
import { PostgresRepository } from './postgresRepository.ts';
import type { StateRepository } from './repository.ts';

export type { PersistenceBackend } from './client.ts';
export type { StateRepository } from './repository.ts';

let overrideRepository: StateRepository | null = null;
let cachedFileRepo: FileRepository | null = null;
let cachedPgRepo: PostgresRepository | null = null;

export function getPersistenceBackend(): PersistenceBackend {
  const raw = (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase();
  if (!raw || raw === 'file') return 'file';
  if (raw === 'postgres') return 'postgres';
  // Fail closed on unknown backend values rather than silently writing to JSON file.
  throw new Error(
    `Invalid PERSISTENCE_BACKEND value. Expected "file" or "postgres".`,
  );
}

export function setRepositoryOverride(repo: StateRepository | null): void {
  overrideRepository = repo;
}

export function getRepository(): StateRepository {
  if (overrideRepository) return overrideRepository;
  const backend = getPersistenceBackend();
  if (backend === 'postgres') {
    if (!cachedPgRepo) cachedPgRepo = new PostgresRepository();
    return cachedPgRepo;
  }
  if (!cachedFileRepo) cachedFileRepo = new FileRepository();
  return cachedFileRepo;
}
