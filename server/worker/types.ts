import type { JobActionType, RenderJob } from '../types.ts';

export interface WorkerConfigurationSummary {
  provider: 'cloudflare' | 'github-actions' | 'custom-http' | 'unconfigured';
  configured: boolean;
  displayName: string;
  isTemporaryCandidate: boolean;
  missingEnvVars: string[];
  targetLabel: string | null;
  callbackConfigured: boolean;
  notes: string;
}

export type DiagnosticOverallStatus =
  | 'not_configured'
  | 'configuration_incomplete'
  | 'connected'
  | 'workflow_unavailable'
  | 'running'
  | 'completed'
  | 'failed';

export interface DiagnosticCheckItem {
  id:
    | 'config'
    | 'auth'
    | 'repository'
    | 'workflow'
    | 'dispatch_permission'
    | 'execution'
    | 'artifacts';
  label: string;
  status: 'passed' | 'warning' | 'failed' | 'not_configured' | 'not_tested';
  detail: string;
  resolution?: string | null;
}

export interface WorkerDiagnosticsReport {
  overallStatus: DiagnosticOverallStatus;
  statusLabel: string;
  message: string;
  checkedAt: string;
  checks: DiagnosticCheckItem[];
  rateLimit: {
    remaining: number | null;
    limit: number | null;
    resetAt: string | null;
  };
  usage: {
    available: boolean;
    totalMinutesUsed: number | null;
    includedMinutes: number | null;
    note: string;
  };
  latestRun: {
    id: string | null;
    status: string | null;
    conclusion: string | null;
    url: string | null;
    artifactCount: number;
  } | null;
  troubleshooting: string | null;
}

export interface WorkerAvailabilityResult {
  configured: boolean;
  reachable: boolean;
  status: 'ready' | 'worker_not_configured' | 'unreachable' | 'auth_error';
  message: string;
  checkedAt: string;
  details: {
    repository?: string;
    workflowFile?: string;
    workflowState?: string;
    latestRunId?: string | null;
    latestRunStatus?: string | null;
    latestRunConclusion?: string | null;
    latestRunUrl?: string | null;
  };
}

export interface WorkerDispatchResult {
  accepted: boolean;
  externalRunId: string | null;
  externalRunUrl: string | null;
  message: string;
  errorCode?:
    | 'worker_not_configured'
    | 'dispatch_failed'
    | 'unsupported_action'
    | 'invalid_token'
    | 'missing_repository'
    | 'missing_workflow'
    | 'insufficient_permissions'
    | 'rate_limited';
  troubleshooting?: string | null;
}

export interface WorkerArtifactInfo {
  id: string;
  name: string;
  sizeBytes: number;
  expired: boolean;
  url: string | null;
  downloadUrl: string | null;
}

export interface WorkerRunStatusResult {
  found: boolean;
  externalRunId: string | null;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown';
  conclusion: string | null;
  externalRunUrl: string | null;
  message: string;
  artifacts: WorkerArtifactInfo[];
}

export interface RemoteWorkerAdapter {
  readonly providerId: 'cloudflare' | 'github-actions' | 'custom-http' | 'unconfigured';
  getConfiguration(): WorkerConfigurationSummary;
  checkAvailability(): Promise<WorkerAvailabilityResult>;
  runDiagnostics(): Promise<WorkerDiagnosticsReport>;
  dispatchEngineTest(
    job: RenderJob,
    action: Exclude<JobActionType, 'provider-capability-audit'>,
  ): Promise<WorkerDispatchResult>;
  fetchJobStatus(job: RenderJob): Promise<WorkerRunStatusResult>;
  fetchJobLogs?(runId: string): Promise<{ ok: boolean; logs: string; message: string }>;
  downloadArtifactArchive?(
    artifactId: string,
  ): Promise<{ ok: boolean; data?: Buffer; message: string }>;
  cancelJob(job: RenderJob): Promise<{ cancelled: boolean; message: string }>;
}
