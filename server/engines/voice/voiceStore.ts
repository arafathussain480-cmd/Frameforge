import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getPool } from '../../db/client.ts';
import type {
  SpeechifyLanguageCode,
  SpeechifyModelId,
  VoiceAutomationSettings,
  VoiceEvaluationStatus,
  VoiceJobRecord,
  VoiceProviderId,
  VoiceQualityBenchmarkSummary,
  VoiceQualitySampleRecord,
  VoiceUsageEvent,
} from './types.ts';

const VALID_SPEECHIFY_MODELS = new Set<SpeechifyModelId>([
  'simba-3.5',
  'simba-english',
  'simba-multilingual',
]);
const VALID_SPEECHIFY_LANGUAGES = new Set<SpeechifyLanguageCode>(['bn-BD', 'bn']);

function sanitizeSpeechifyModel(raw: unknown): SpeechifyModelId {
  const s = String(raw ?? '').trim() as SpeechifyModelId;
  return VALID_SPEECHIFY_MODELS.has(s) ? s : 'simba-3.5';
}

function sanitizeSpeechifyLanguage(raw: unknown): SpeechifyLanguageCode {
  const s = String(raw ?? '').trim() as SpeechifyLanguageCode;
  return VALID_SPEECHIFY_LANGUAGES.has(s) ? s : 'bn-BD';
}

function isPostgresEnabled(): boolean {
  return (
    (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres' &&
    Boolean((process.env.DATABASE_URL ?? '').trim())
  );
}

function getDefaultStorePath(): string {
  return path.resolve(process.cwd(), 'data', 'voice-automation.json');
}

export function getDefaultVoiceAutomationSettings(): VoiceAutomationSettings {
  return {
    preferredProvider: 'auto',
    speechifyModel: 'simba-3.5',
    speechifyLanguage: 'bn-BD',
    defaultCartoonLanguage: 'bn-BD',
    defaultCinematicLanguage: 'en-US',
    defaultVoices: {
      female: 'charvi',
      male: 'satvik',
      narrator: 'siddhant',
    },
    gpuPolicy: 'prefer_cpu_for_mithi',
    pauseWhenCapacityUnavailable: true,
    allowCrossModelMithiFallback: true,
    allowGeminiOptionalFallback: false,
    dailyFreeMinuteCap: 15,
    monthlyFreeMinuteCap: 300,
    updatedAt: new Date().toISOString(),
    updatedBy: null,
  };
}

interface PersistedVoiceState {
  version: 1;
  settings: VoiceAutomationSettings;
  providerEvaluations: Record<string, VoiceEvaluationStatus>;
  jobs: VoiceJobRecord[];
  usageEvents: VoiceUsageEvent[];
  benchmarkSamples: VoiceQualitySampleRecord[];
}

function utcDayKey(iso: string): string {
  return iso.slice(0, 10);
}

function utcMonthKey(iso: string): string {
  return iso.slice(0, 7);
}

export class VoiceAutomationStore {
  private readonly filePath: string;
  private readonly usePostgresOverride?: boolean;
  private mutexChain: Promise<unknown> = Promise.resolve();

  constructor(options: { filePath?: string; usePostgres?: boolean } = {}) {
    this.filePath = options.filePath ?? getDefaultStorePath();
    this.usePostgresOverride = options.usePostgres;
  }

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutexChain.then(fn, fn);
    this.mutexChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private isPg(): boolean {
    return this.usePostgresOverride ?? isPostgresEnabled();
  }

  private loadState(): PersistedVoiceState {
    if (!fs.existsSync(this.filePath)) {
      return {
        version: 1,
        settings: getDefaultVoiceAutomationSettings(),
        providerEvaluations: {
          'mithi-v2-flash': 'not_evaluated',
          'mithi-tiny': 'not_evaluated',
        },
        jobs: [],
        usageEvents: [],
        benchmarkSamples: [],
      };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<PersistedVoiceState>;
      const defaults = getDefaultVoiceAutomationSettings();
      const loadedPreferred = parsed.settings?.preferredProvider;
      const sanitizedPreferred =
        loadedPreferred === 'gemini-tts' || !loadedPreferred ? 'auto' : loadedPreferred;
      const { ['gemini-tts']: _ignoredGeminiEval, ...restEvals } = parsed.providerEvaluations ?? {};
      return {
        version: 1,
        settings: {
          ...defaults,
          ...(parsed.settings ?? {}),
          preferredProvider: sanitizedPreferred,
          speechifyModel: sanitizeSpeechifyModel(parsed.settings?.speechifyModel),
          speechifyLanguage: sanitizeSpeechifyLanguage(parsed.settings?.speechifyLanguage),
          allowGeminiOptionalFallback: false,
          defaultVoices: {
            ...defaults.defaultVoices,
            ...(parsed.settings?.defaultVoices ?? {}),
          },
        },
        providerEvaluations: {
          'mithi-v2-flash': 'not_evaluated',
          'mithi-tiny': 'not_evaluated',
          ...restEvals,
        },
        jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
        usageEvents: Array.isArray(parsed.usageEvents) ? parsed.usageEvents : [],
        benchmarkSamples: Array.isArray(parsed.benchmarkSamples) ? parsed.benchmarkSamples : [],
      };
    } catch {
      return {
        version: 1,
        settings: getDefaultVoiceAutomationSettings(),
        providerEvaluations: {
          'mithi-v2-flash': 'not_evaluated',
          'mithi-tiny': 'not_evaluated',
        },
        jobs: [],
        usageEvents: [],
        benchmarkSamples: [],
      };
    }
  }

  private saveState(state: PersistedVoiceState): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }

  public async getSettings(): Promise<VoiceAutomationSettings> {
    const base = this.loadState().settings;
    if (this.isPg()) {
      try {
        const pool = getPool();
        const res = await pool.query<{
          voice_preferred_provider?: string | null;
          speechify_model?: string | null;
          speechify_language?: string | null;
        }>(
          'SELECT voice_preferred_provider, speechify_model, speechify_language FROM platform_settings WHERE id = 1',
        );
        const row = res.rows[0];
        if (row) {
          return {
            ...base,
            preferredProvider:
              row.voice_preferred_provider && row.voice_preferred_provider !== 'gemini-tts'
                ? (row.voice_preferred_provider as VoiceAutomationSettings['preferredProvider'])
                : base.preferredProvider,
            speechifyModel: sanitizeSpeechifyModel(row.speechify_model ?? base.speechifyModel),
            speechifyLanguage: sanitizeSpeechifyLanguage(row.speechify_language ?? base.speechifyLanguage),
          };
        }
      } catch {
        // Fallback cleanly to file-backed settings if migration 013 is not applied yet
      }
    }
    return base;
  }

  public async updateSettings(
    patch: Partial<Omit<VoiceAutomationSettings, 'updatedAt' | 'updatedBy'>>,
    actorUserId: string,
  ): Promise<VoiceAutomationSettings> {
    return this.withMutex(async () => {
      const state = this.loadState();
      const cur = state.settings;
      const nextPreferred =
        patch.preferredProvider !== undefined
          ? patch.preferredProvider === 'gemini-tts'
            ? 'auto'
            : patch.preferredProvider
          : cur.preferredProvider === 'gemini-tts'
            ? 'auto'
            : cur.preferredProvider;
      const nextSpeechifyModel =
        patch.speechifyModel !== undefined
          ? sanitizeSpeechifyModel(patch.speechifyModel)
          : sanitizeSpeechifyModel(cur.speechifyModel);
      const nextSpeechifyLanguage =
        patch.speechifyLanguage !== undefined
          ? sanitizeSpeechifyLanguage(patch.speechifyLanguage)
          : sanitizeSpeechifyLanguage(cur.speechifyLanguage);
      const next: VoiceAutomationSettings = {
        ...cur,
        preferredProvider: nextPreferred,
        speechifyModel: nextSpeechifyModel,
        speechifyLanguage: nextSpeechifyLanguage,
        ...(patch.defaultCartoonLanguage ? { defaultCartoonLanguage: patch.defaultCartoonLanguage } : {}),
        ...(patch.defaultCinematicLanguage ? { defaultCinematicLanguage: patch.defaultCinematicLanguage } : {}),
        ...(patch.defaultVoices
          ? {
              defaultVoices: {
                ...cur.defaultVoices,
                ...patch.defaultVoices,
              },
            }
          : {}),
        ...(patch.gpuPolicy ? { gpuPolicy: patch.gpuPolicy } : {}),
        ...(typeof patch.pauseWhenCapacityUnavailable === 'boolean'
          ? { pauseWhenCapacityUnavailable: patch.pauseWhenCapacityUnavailable }
          : {}),
        ...(typeof patch.allowCrossModelMithiFallback === 'boolean'
          ? { allowCrossModelMithiFallback: patch.allowCrossModelMithiFallback }
          : {}),
        allowGeminiOptionalFallback: false,
        ...(typeof patch.dailyFreeMinuteCap === 'number' && Number.isFinite(patch.dailyFreeMinuteCap)
          ? { dailyFreeMinuteCap: Math.max(0, Math.min(240, Number(patch.dailyFreeMinuteCap.toFixed(2)))) }
          : {}),
        ...(typeof patch.monthlyFreeMinuteCap === 'number' && Number.isFinite(patch.monthlyFreeMinuteCap)
          ? { monthlyFreeMinuteCap: Math.max(0, Math.min(3000, Number(patch.monthlyFreeMinuteCap.toFixed(2)))) }
          : {}),
        updatedAt: new Date().toISOString(),
        updatedBy: actorUserId,
      };
      state.settings = next;
      this.saveState(state);

      if (this.isPg()) {
        try {
          const pool = getPool();
          const pgProvider = ['auto', 'mithi-v2-flash', 'mithi-tiny', 'speechify'].includes(nextPreferred)
            ? nextPreferred
            : 'auto';
          await pool.query(
            `UPDATE platform_settings
             SET voice_preferred_provider = $1,
                 speechify_model = $2,
                 speechify_language = $3,
                 updated_at = now()
             WHERE id = 1`,
            [pgProvider, nextSpeechifyModel, nextSpeechifyLanguage],
          );
        } catch {
          // Non-fatal if Postgres migration 013 hasn't been executed yet
        }
      }

      return next;
    });
  }

  public async getEvaluationStatus(providerId: VoiceProviderId): Promise<VoiceEvaluationStatus> {
    const state = this.loadState();
    return state.providerEvaluations[providerId] ?? 'not_evaluated';
  }

  public async setEvaluationStatus(providerId: VoiceProviderId, status: VoiceEvaluationStatus): Promise<void> {
    await this.withMutex(async () => {
      const state = this.loadState();
      state.providerEvaluations[providerId] = status;
      this.saveState(state);
    });
  }

  public async recordBenchmarkSample(sample: VoiceQualitySampleRecord): Promise<void> {
    await this.withMutex(async () => {
      const state = this.loadState();
      state.benchmarkSamples.unshift(sample);
      if (state.benchmarkSamples.length > 200) {
        state.benchmarkSamples = state.benchmarkSamples.slice(0, 200);
      }
      if (sample.humanListeningVerified && sample.rmsAmplitude >= 0.002) {
        state.providerEvaluations[sample.providerId] = 'ready';
      } else if (state.providerEvaluations[sample.providerId] === 'not_evaluated') {
        state.providerEvaluations[sample.providerId] = 'benchmark_pending';
      }
      this.saveState(state);
    });
  }

  public async getQualityBenchmarkSummary(providerId: VoiceProviderId): Promise<VoiceQualityBenchmarkSummary> {
    const state = this.loadState();
    const samples = state.benchmarkSamples.filter((s) => s.providerId === providerId);
    if (samples.length === 0) {
      return {
        sampleCount: 0,
        lastEvaluatedAt: null,
        avgRealtimeFactor: null,
        avgLatencyMs: null,
        banglaSampleCount: 0,
        englishSampleCount: 0,
        humanListeningVerified: false,
        notes: 'No live synthesis benchmark recorded yet. Generate and inspect real Bangla and English samples before marking production ready.',
      };
    }

    const rtfAvg = samples.reduce((sum, s) => sum + s.realtimeFactor, 0) / samples.length;
    const latAvg = samples.reduce((sum, s) => sum + s.generationMs, 0) / samples.length;
    const humanVerified = samples.some((s) => s.humanListeningVerified);
    return {
      sampleCount: samples.length,
      lastEvaluatedAt: samples[0].createdAt,
      avgRealtimeFactor: Number(rtfAvg.toFixed(3)),
      avgLatencyMs: Math.round(latAvg),
      banglaSampleCount: samples.filter((s) => s.language === 'bn-BD').length,
      englishSampleCount: samples.filter((s) => s.language === 'en-US').length,
      humanListeningVerified: humanVerified,
      notes: humanVerified
        ? 'Human listening verified and live benchmark metrics recorded.'
        : 'Automated latency recorded; human listening verification for naturalness/pronunciation still pending.',
    };
  }

  public async findJobByIdempotencyKey(idempotencyKey: string): Promise<VoiceJobRecord | null> {
    const state = this.loadState();
    return state.jobs.find((j) => j.idempotencyKey === idempotencyKey) ?? null;
  }

  public async getJobById(voiceJobId: string): Promise<VoiceJobRecord | null> {
    const state = this.loadState();
    return state.jobs.find((j) => j.voiceJobId === voiceJobId) ?? null;
  }

  public async listJobs(limit = 30): Promise<VoiceJobRecord[]> {
    const state = this.loadState();
    return [...state.jobs]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, limit);
  }

  public async saveJob(job: VoiceJobRecord): Promise<VoiceJobRecord> {
    return this.withMutex(async () => {
      const state = this.loadState();
      const copy = structuredClone(job);
      const idx = state.jobs.findIndex((j) => j.voiceJobId === copy.voiceJobId);
      if (idx >= 0) {
        state.jobs[idx] = copy;
      } else {
        state.jobs.unshift(copy);
        if (state.jobs.length > 200) {
          state.jobs = state.jobs.slice(0, 200);
        }
      }
      this.saveState(state);
      return copy;
    });
  }

  public async recordUsageEvent(event: VoiceUsageEvent): Promise<void> {
    await this.withMutex(async () => {
      const state = this.loadState();
      state.usageEvents.unshift(event);
      if (state.usageEvents.length > 2000) {
        state.usageEvents = state.usageEvents.slice(0, 2000);
      }
      this.saveState(state);
    });

    if (this.isPg() && event.status === 'succeeded' && !event.cached) {
      try {
        const pool = getPool();
        await pool.query(
          `INSERT INTO usage_ledger (
            pipeline_mode, provider, operation, units, unit_type,
            estimated_cost_usd, is_free_tier, metadata_json, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz)`,
          [
            '2d_cartoon',
            event.providerId,
            'voice_synthesis',
            Number((event.audioDurationSeconds / 60).toFixed(4)),
            'minutes',
            0,
            true,
            JSON.stringify({
              voiceJobId: event.voiceJobId,
              episodeId: event.episodeId,
              segmentId: event.segmentId,
              executionDevice: event.executionDevice,
              workerId: event.workerId,
              language: event.language,
              generationMs: event.generationMs,
            }),
            event.createdAt,
          ],
        );
      } catch {
        // Non-fatal: file ledger remains authoritative if Postgres usage logging is temporarily unavailable.
      }
    }
  }

  public async getUsageSummary(providerFilter?: VoiceProviderId): Promise<{
    dayUtc: string;
    monthUtc: string;
    dailyMinutesUsed: number;
    monthlyMinutesUsed: number;
    dailyRequestsUsed: number;
    monthlyRequestsUsed: number;
    avgGenerationMsPerSegment: number | null;
    avgAudioDurationSecondsPerSegment: number | null;
    avgRealtimeFactor: number | null;
  }> {
    const now = new Date().toISOString();
    const dayUtc = utcDayKey(now);
    const monthUtc = utcMonthKey(now);
    const state = this.loadState();

    const billableEvents = state.usageEvents.filter(
      (e) =>
        e.status === 'succeeded' &&
        !e.cached &&
        (!providerFilter || e.providerId === providerFilter),
    );

    const monthEvents = billableEvents.filter((e) => utcMonthKey(e.createdAt) === monthUtc);
    const dayEvents = monthEvents.filter((e) => utcDayKey(e.createdAt) === dayUtc);

    const dailySecs = dayEvents.reduce((s, e) => s + e.audioDurationSeconds, 0);
    const monthlySecs = monthEvents.reduce((s, e) => s + e.audioDurationSeconds, 0);

    const avgGenMs =
      monthEvents.length > 0
        ? Math.round(monthEvents.reduce((s, e) => s + e.generationMs, 0) / monthEvents.length)
        : null;
    const avgDurSec =
      monthEvents.length > 0
        ? Number((monthlySecs / monthEvents.length).toFixed(2))
        : null;
    const avgRtf =
      monthEvents.length > 0 && monthlySecs > 0
        ? Number(((monthEvents.reduce((s, e) => s + e.generationMs, 0) / 1000) / monthlySecs).toFixed(3))
        : null;

    return {
      dayUtc,
      monthUtc,
      dailyMinutesUsed: Number((dailySecs / 60).toFixed(3)),
      monthlyMinutesUsed: Number((monthlySecs / 60).toFixed(3)),
      dailyRequestsUsed: dayEvents.length,
      monthlyRequestsUsed: monthEvents.length,
      avgGenerationMsPerSegment: avgGenMs,
      avgAudioDurationSecondsPerSegment: avgDurSec,
      avgRealtimeFactor: avgRtf,
    };
  }
}

export const defaultVoiceStore = new VoiceAutomationStore();
