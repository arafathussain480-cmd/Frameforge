import { CustomHttpWorkerAdapter } from './customHttpAdapter.ts';
import { GitHubActionsWorkerAdapter } from './githubActionsAdapter.ts';
import type { RemoteWorkerAdapter } from './types.ts';

const githubAdapter = new GitHubActionsWorkerAdapter();
const customHttpAdapter = new CustomHttpWorkerAdapter();

export function getActiveWorkerAdapter(): RemoteWorkerAdapter {
  const requested = (process.env.WORKER_PROVIDER ?? 'github-actions').trim().toLowerCase();
  if (requested === 'custom-http') {
    return customHttpAdapter;
  }
  return githubAdapter;
}

export function listWorkerAdapters(): RemoteWorkerAdapter[] {
  return [githubAdapter, customHttpAdapter];
}
