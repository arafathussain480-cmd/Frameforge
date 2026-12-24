import fs from 'node:fs';
import path from 'node:path';
import type { CostProtectionSettings, PlatformState } from './types.ts';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const ARTIFACTS_DIR = path.resolve(DATA_DIR, 'artifacts');
const STATE_FILE = path.resolve(DATA_DIR, 'state.json');

export const DEFAULT_COST_SETTINGS: CostProtectionSettings = {
  freeFirstOnly: true,
  paidApiCallsEnabled: false,
  autoUpgradeBlocked: true,
  adminApprovalRequiredForPaid: true,
  stopOnQuotaExhaustion: true,
  singleAccountPolicyEnforced: true,
  monthlyPaidBudgetCapUsd: 0,
  artifactRetentionDays: 7,
};

function createEmptyState(): PlatformState {
  return {
    version: 1,
    jobs: [],
    artifacts: [],
    providers: [],
    users: [],
    sessions: [],
    jobRetries: [],
    auditLogs: [],
    lastTestReport: null,
    settings: { ...DEFAULT_COST_SETTINGS },
    updatedAt: new Date().toISOString(),
  };
}

function ensureDirectories(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
}

export function loadState(): PlatformState {
  ensureDirectories();
  if (!fs.existsSync(STATE_FILE)) {
    const initial = createEmptyState();
    saveState(initial);
    return initial;
  }

  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PlatformState>;
    return {
      version: 1,
      jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
      artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
      providers: Array.isArray(parsed.providers) ? parsed.providers : [],
      users: Array.isArray(parsed.users) ? parsed.users : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      jobRetries: Array.isArray(parsed.jobRetries) ? parsed.jobRetries : [],
      auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
      lastTestReport: parsed.lastTestReport ?? null,
      settings: {
        ...DEFAULT_COST_SETTINGS,
        ...(parsed.settings ?? {}),
      },
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    const backupPath = `${STATE_FILE}.corrupt.${Date.now()}`;
    try {
      fs.renameSync(STATE_FILE, backupPath);
    } catch {
      // Ignore rename error if file cannot be moved.
    }
    const fresh = createEmptyState();
    saveState(fresh);
    return fresh;
  }
}

export function saveState(state: PlatformState): void {
  ensureDirectories();
  const next: PlatformState = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  const tmpFile = `${STATE_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(next, null, 2), 'utf-8');
  fs.renameSync(tmpFile, STATE_FILE);
}

export function updateState<T>(mutator: (state: PlatformState) => T): T {
  const current = loadState();
  const result = mutator(current);
  saveState(current);
  return result;
}
