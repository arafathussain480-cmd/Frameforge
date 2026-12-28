import type { JobCheckpoint, RenderJob } from '../types.ts';

export interface QueueSnapshot {
  maxConcurrent: number;
  runningCount: number;
  queuedCount: number;
  activeJobIds: string[];
  totalProcessed: number;
  totalFailed: number;
}

export interface RetryBackoffDecision {
  shouldRetry: boolean;
  nextAttempt: number;
  delayMs: number;
  reason: string;
}

/**
 * Computes exponential backoff retry eligibility while honoring job maxRetries
 * and never retrying permanent configuration/authorization failures.
 */
export function evaluateRetryPolicy(
  job: Pick<RenderJob, 'retryCount' | 'maxRetries' | 'status' | 'errorMessage'>,
): RetryBackoffDecision {
  const nextAttempt = job.retryCount + 1;
  if (job.status === 'completed' || job.status === 'cancelled') {
    return { shouldRetry: false, nextAttempt, delayMs: 0, reason: `Job is already ${job.status}.` };
  }
  if (job.retryCount >= job.maxRetries) {
    return { shouldRetry: false, nextAttempt, delayMs: 0, reason: `Retry limit reached (${job.maxRetries}/${job.maxRetries}).` };
  }
  const msg = (job.errorMessage ?? '').toLowerCase();
  if (msg.includes('paid') && msg.includes('approval')) {
    return { shouldRetry: false, nextAttempt, delayMs: 0, reason: 'Blocked by cost-protection approval policy.' };
  }
  const delayMs = Math.min(300_000, 5_000 * 2 ** job.retryCount);
  return { shouldRetry: true, nextAttempt, delayMs, reason: `Eligible for retry #${nextAttempt} after ${delayMs}ms backoff.` };
}

/**
 * Returns the first incomplete checkpoint so long-running episodes resume cleanly
 * from the exact stage that stopped instead of re-rendering finished scenes.
 */
export function getResumeCheckpoint(checkpoints: JobCheckpoint[]): {
  completedCount: number;
  remainingCount: number;
  nextCheckpoint: JobCheckpoint | null;
} {
  const completedCount = checkpoints.filter((c) => c.status === 'completed').length;
  const nextCheckpoint = checkpoints.find((c) => c.status !== 'completed' && c.status !== 'skipped') ?? null;
  return {
    completedCount,
    remainingCount: checkpoints.length - completedCount,
    nextCheckpoint,
  };
}

/**
 * Concurrency-bounded in-process orchestration queue protecting backend CPU/RAM
 * and free-tier worker quotas from thundering herds.
 */
export class OrchestrationQueue {
  private readonly maxConcurrent: number;
  private readonly pending: Array<{ jobId: string; run: () => Promise<void> }> = [];
  private readonly active = new Set<string>();
  private totalProcessed = 0;
  private totalFailed = 0;

  constructor(maxConcurrent = 2) {
    this.maxConcurrent = Math.max(1, Math.min(8, Math.floor(maxConcurrent)));
  }

  public enqueue(jobId: string, run: () => Promise<void>): { accepted: boolean; position: number } {
    if (this.active.has(jobId) || this.pending.some((p) => p.jobId === jobId)) {
      return { accepted: false, position: -1 };
    }
    this.pending.push({ jobId, run });
    const position = this.pending.length;
    this.drain();
    return { accepted: true, position };
  }

  public cancelQueued(jobId: string): boolean {
    const idx = this.pending.findIndex((p) => p.jobId === jobId);
    if (idx < 0) return false;
    this.pending.splice(idx, 1);
    return true;
  }

  public has(jobId: string): boolean {
    return this.active.has(jobId) || this.pending.some((p) => p.jobId === jobId);
  }

  private drain(): void {
    while (this.active.size < this.maxConcurrent && this.pending.length > 0) {
      const next = this.pending.shift()!;
      this.active.add(next.jobId);
      void next
        .run()
        .then(() => {
          this.totalProcessed += 1;
        })
        .catch(() => {
          this.totalFailed += 1;
        })
        .finally(() => {
          this.active.delete(next.jobId);
          this.drain();
        });
    }
  }

  public getSnapshot(): QueueSnapshot {
    return {
      maxConcurrent: this.maxConcurrent,
      runningCount: this.active.size,
      queuedCount: this.pending.length,
      activeJobIds: Array.from(this.active),
      totalProcessed: this.totalProcessed,
      totalFailed: this.totalFailed,
    };
  }
}

export const defaultOrchestrationQueue = new OrchestrationQueue(
  Number(process.env.MAX_CONCURRENT_JOBS ?? 2),
);
