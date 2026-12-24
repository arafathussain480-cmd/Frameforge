import { CloudflareWorkerAdapter } from './cloudflareAdapter.ts';
import { CustomHttpWorkerAdapter } from './customHttpAdapter.ts';
import { GitHubActionsWorkerAdapter } from './githubActionsAdapter.ts';
import type { RemoteWorkerAdapter } from './types.ts';

export const cloudflareAdapter = new CloudflareWorkerAdapter();
export const githubAdapter = new GitHubActionsWorkerAdapter();
export const customHttpAdapter = new CustomHttpWorkerAdapter();

export function getActiveWorkerAdapter(): RemoteWorkerAdapter {
  const requested = (process.env.WORKER_PROVIDER ?? 'github-actions').trim().toLowerCase();
  if (requested === 'cloudflare') {
    return cloudflareAdapter;
  }
  if (requested === 'custom-http') {
    return customHttpAdapter;
  }
  return githubAdapter;
}

export function listWorkerAdapters(): RemoteWorkerAdapter[] {
  return [cloudflareAdapter, githubAdapter, customHttpAdapter];
}
