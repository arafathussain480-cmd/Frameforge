import type { RenderJob } from '../types.ts';
import { CloudflareWorkerAdapter } from './cloudflareAdapter.ts';
import { CustomHttpWorkerAdapter } from './customHttpAdapter.ts';
import { GitHubActionsWorkerAdapter } from './githubActionsAdapter.ts';
import type { RemoteWorkerAdapter } from './types.ts';

export const cloudflareAdapter = new CloudflareWorkerAdapter();
export const githubAdapter = new GitHubActionsWorkerAdapter();
export const customHttpAdapter = new CustomHttpWorkerAdapter();

export function getRequestedWorkerProvider(): 'cloudflare' | 'github-actions' | 'custom-http' | 'auto' {
  const requested = (process.env.WORKER_PROVIDER ?? '').trim().toLowerCase();
  if (requested === 'cloudflare') return 'cloudflare';
  if (requested === 'github-actions') return 'github-actions';
  if (requested === 'custom-http') return 'custom-http';
  return 'auto';
}

export function getActiveWorkerAdapter(): RemoteWorkerAdapter {
  const requested = getRequestedWorkerProvider();
  if (requested === 'cloudflare') {
    return cloudflareAdapter;
  }
  if (requested === 'custom-http') {
    return customHttpAdapter;
  }
  if (requested === 'github-actions') {
    return githubAdapter;
  }

  // When WORKER_PROVIDER is unset, select Cloudflare if configured; only fall back
  // to GitHub Actions when GitHub credentials are explicitly configured on the server.
  if (cloudflareAdapter.getConfiguration().configured) {
    return cloudflareAdapter;
  }
  if (githubAdapter.getConfiguration().configured) {
    return githubAdapter;
  }
  if (customHttpAdapter.getConfiguration().configured) {
    return customHttpAdapter;
  }
  // Default unconfigured target points to Cloudflare Worker coordinator (Phase 2).
  return cloudflareAdapter;
}

export function getAdapterForJob(job: Pick<RenderJob, 'workerProvider'>): RemoteWorkerAdapter {
  if (job.workerProvider === 'cloudflare') {
    return cloudflareAdapter;
  }
  if (job.workerProvider === 'github-actions') {
    return githubAdapter;
  }
  if (job.workerProvider === 'custom-http') {
    return customHttpAdapter;
  }
  return getActiveWorkerAdapter();
}

export function listWorkerAdapters(): RemoteWorkerAdapter[] {
  return [cloudflareAdapter, githubAdapter, customHttpAdapter];
}
