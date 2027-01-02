import crypto from 'node:crypto';

export const USER_SAFE_VOICE_ERROR = 'Voice generation failed. Please retry.';
export const MITHI_HEALTH_CHECK_TIMEOUT_MS = 5_000;

export interface VoiceFallbackDiagnosticEntry {
  id: string;
  timestamp: string;
  source: 'pipeline' | 'voice_manager' | 'tts_route' | 'auto_resume';
  episodeId: string | null;
  voiceJobId: string | null;
  segmentId: string | null;
  characterId: string | null;
  characterName: string | null;
  language: string;
  primaryProvider: string;
  fallbackProvider: string;
  reason: string;
  mithiHealthy: boolean;
  mithiLatencyMs: number | null;
  speechifySucceeded: boolean;
  speechifyError: string | null;
}

const MAX_DIAGNOSTIC_ENTRIES = 100;
const diagnosticLog: VoiceFallbackDiagnosticEntry[] = [];

function redactSecrets(input: string): string {
  return String(input ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/sk-[A-Za-z0-9._-]{10,}/gi, '[REDACTED]')
    .slice(0, 320);
}

/**
 * Records a Mithi -> Speechify silent fallback event strictly in server logs
 * and the admin-only diagnostics ring buffer. Never exposed to end-user UI.
 */
export function recordVoiceFallbackDiagnostic(
  input: Omit<VoiceFallbackDiagnosticEntry, 'id' | 'timestamp'>,
): VoiceFallbackDiagnosticEntry {
  const entry: VoiceFallbackDiagnosticEntry = {
    id: `vfdiag_${crypto.randomBytes(5).toString('hex')}`,
    timestamp: new Date().toISOString(),
    source: input.source,
    episodeId: input.episodeId ?? null,
    voiceJobId: input.voiceJobId ?? null,
    segmentId: input.segmentId ?? null,
    characterId: input.characterId ?? null,
    characterName: input.characterName ?? null,
    language: input.language,
    primaryProvider: input.primaryProvider,
    fallbackProvider: input.fallbackProvider,
    reason: redactSecrets(input.reason),
    mithiHealthy: input.mithiHealthy,
    mithiLatencyMs: typeof input.mithiLatencyMs === 'number' ? Math.max(0, Math.round(input.mithiLatencyMs)) : null,
    speechifySucceeded: input.speechifySucceeded,
    speechifyError: input.speechifyError ? redactSecrets(input.speechifyError) : null,
  };

  diagnosticLog.unshift(entry);
  if (diagnosticLog.length > MAX_DIAGNOSTIC_ENTRIES) {
    diagnosticLog.length = MAX_DIAGNOSTIC_ENTRIES;
  }

  console.warn(
    `[voice-fallback] source=${entry.source} lang=${entry.language} primary=${entry.primaryProvider} fallback=${entry.fallbackProvider} mithiHealthy=${entry.mithiHealthy} speechifyOk=${entry.speechifySucceeded} ep=${entry.episodeId ?? '-'} seg=${entry.segmentId ?? '-'} reason=${entry.reason}${entry.speechifyError ? ` speechifyErr=${entry.speechifyError}` : ''}`,
  );

  return entry;
}

export function getVoiceFallbackDiagnostics(limit = 50): VoiceFallbackDiagnosticEntry[] {
  const safeLimit = Math.max(1, Math.min(MAX_DIAGNOSTIC_ENTRIES, Math.floor(limit)));
  return diagnosticLog.slice(0, safeLimit);
}

export function clearVoiceFallbackDiagnostics(): void {
  diagnosticLog.length = 0;
}
