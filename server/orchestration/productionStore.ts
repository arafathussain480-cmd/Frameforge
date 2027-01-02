import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { getPool } from '../db/client.ts';
import type {
  FinalCompletionReport,
  PipelineAssetsState,
  PipelineLogEntry,
  PipelinePublishConfig,
  PipelineStageState,
  PipelineStageStatus,
  ProductionRun,
  ProductionStoryboard,
} from './types.ts';
import type { CinematicProviderId } from '../engines/cinematic/types.ts';
import type { PublishPlatform } from '../publishing/service.ts';
import type { ProductionMode } from '../types.ts';

function isPostgresEnabled(): boolean {
  return (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres'
    && Boolean((process.env.DATABASE_URL ?? '').trim());
}

function getRunsFilePath(): string {
  return path.resolve(process.cwd(), 'data', 'production-runs.json');
}

export interface ProductionRunEvent {
  type: 'snapshot' | 'stage_update' | 'log' | 'run_update';
  runId: string;
  timestamp: string;
  run: ProductionRun;
}

class ProductionEventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  public emit(run: ProductionRun, type: ProductionRunEvent['type'] = 'run_update'): void {
    const evt: ProductionRunEvent = {
      type,
      runId: run.id,
      timestamp: new Date().toISOString(),
      run: structuredClone(run),
    };
    this.emitter.emit(`run:${run.id}`, evt);
    this.emitter.emit('all', evt);
  }

  public subscribe(runId: string, listener: (evt: ProductionRunEvent) => void): () => void {
    const channel = `run:${runId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }
}

export const productionEventBus = new ProductionEventBus();

function readFileRuns(filePathOverride?: string): ProductionRun[] {
  const filePath = filePathOverride ?? getRunsFilePath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as { runs?: ProductionRun[] };
    return Array.isArray(parsed.runs) ? parsed.runs : [];
  } catch {
    return [];
  }
}

function writeFileRuns(runs: ProductionRun[], filePathOverride?: string): void {
  const filePath = filePathOverride ?? getRunsFilePath();
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify({ version: 1, runs }, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

interface PgProductionRow {
  id: string;
  idempotency_key: string;
  owner_user_id: string;
  title: string;
  prompt: string;
  mode: ProductionMode;
  cinematic_provider_id: CinematicProviderId | null;
  duration_seconds: number;
  aspect_ratio: '16:9' | '9:16';
  resolution: string;
  fps: number;
  status: PipelineStageStatus;
  current_stage_id: string | null;
  linked_job_id: string | null;
  publish_job_id: string | null;
  destinations_json: PublishPlatform[];
  publish_config_json: PipelinePublishConfig;
  storyboard_json: ProductionStoryboard | null;
  stages_json: PipelineStageState[];
  assets_json: PipelineAssetsState;
  logs_json: PipelineLogEntry[];
  final_report_json: FinalCompletionReport | null;
  blocker_reason: string | null;
  error_message: string | null;
  estimated_cost_usd: string | number;
  created_at: string | Date;
  updated_at: string | Date;
  started_at: string | Date | null;
  completed_at: string | Date | null;
}

function mapPgRow(row: PgProductionRow): ProductionRun {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    ownerUserId: row.owner_user_id,
    title: row.title,
    prompt: row.prompt,
    mode: row.mode,
    cinematicProviderId: row.cinematic_provider_id,
    durationSeconds: Number(row.duration_seconds),
    aspectRatio: row.aspect_ratio === '9:16' ? '9:16' : '16:9',
    resolution: row.resolution,
    fps: Number(row.fps),
    status: row.status,
    currentStageId: row.current_stage_id as ProductionRun['currentStageId'],
    linkedJobId: row.linked_job_id,
    publishJobId: row.publish_job_id,
    destinations: Array.isArray(row.destinations_json) ? row.destinations_json : [],
    publishConfig: row.publish_config_json,
    storyboard: row.storyboard_json ?? null,
    stages: Array.isArray(row.stages_json) ? row.stages_json : [],
    assets: row.assets_json ?? {},
    logs: Array.isArray(row.logs_json) ? row.logs_json : [],
    finalReport: row.final_report_json ?? null,
    blockerReason: row.blocker_reason,
    errorMessage: row.error_message,
    estimatedCostUsd:
      row.assets_json?.hybridReport?.cost?.costKnown === false
        ? null
        : Number(row.estimated_cost_usd ?? 0),
    actualCostUsd: row.assets_json?.hybridReport?.cost?.actualTotalUsd ?? null,
    costKnown: row.assets_json?.hybridReport?.cost?.costKnown ?? undefined,
    maxCostPerRunUsd: row.assets_json?.hybridReport?.cost?.maxCostPerRunUsd ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    startedAt: row.started_at ? new Date(row.started_at).toISOString() : null,
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
  };
}

export class ProductionRunStore {
  private readonly locks = new Map<string, Promise<void>>();
  private readonly filePath?: string;
  private readonly usePostgresOverride?: boolean;

  constructor(options: { filePath?: string; usePostgres?: boolean } = {}) {
    this.filePath = options.filePath;
    this.usePostgresOverride = options.usePostgres;
  }

  private get pgActive(): boolean {
    return this.usePostgresOverride !== undefined ? this.usePostgresOverride : isPostgresEnabled();
  }

  private withRunLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(runId) ?? Promise.resolve();
    const runTask = prev.then(fn, fn);
    const tail = runTask.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(runId, tail);
    tail.finally(() => {
      if (this.locks.get(runId) === tail) {
        this.locks.delete(runId);
      }
    });
    return runTask;
  }

  public async mutate(
    runId: string,
    mutator: (run: ProductionRun) => void | Promise<void>,
    emitType: ProductionRunEvent['type'] = 'stage_update',
  ): Promise<ProductionRun | null> {
    return this.withRunLock(runId, async () => {
      const latest = await this.getById(runId);
      if (!latest) return null;
      await mutator(latest);
      return this.saveUnlocked(latest, emitType);
    });
  }

  public async save(run: ProductionRun, emitType: ProductionRunEvent['type'] = 'run_update'): Promise<ProductionRun> {
    return this.withRunLock(run.id, () => this.saveUnlocked(run, emitType));
  }

  private async saveUnlocked(run: ProductionRun, emitType: ProductionRunEvent['type'] = 'run_update'): Promise<ProductionRun> {
    const clone = structuredClone(run);
    if (clone.logs.length > 400) {
      clone.logs = clone.logs.slice(-400);
    }

    if (this.pgActive) {
      try {
        const pool = getPool();
        await pool.query(
          `INSERT INTO production_runs (
             id, idempotency_key, owner_user_id, title, prompt, mode, cinematic_provider_id,
             duration_seconds, aspect_ratio, resolution, fps, status, current_stage_id,
             linked_job_id, publish_job_id, destinations_json, publish_config_json, storyboard_json,
             stages_json, assets_json, logs_json, final_report_json, blocker_reason, error_message,
             estimated_cost_usd, created_at, updated_at, started_at, completed_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11, $12, $13,
             $14, $15, $16::jsonb, $17::jsonb, $18::jsonb,
             $19::jsonb, $20::jsonb, $21::jsonb, $22::jsonb, $23, $24,
             $25, $26, $27, $28, $29
           )
           ON CONFLICT (id) DO UPDATE SET
             title = EXCLUDED.title,
             status = EXCLUDED.status,
             current_stage_id = EXCLUDED.current_stage_id,
             linked_job_id = EXCLUDED.linked_job_id,
             publish_job_id = EXCLUDED.publish_job_id,
             storyboard_json = EXCLUDED.storyboard_json,
             stages_json = EXCLUDED.stages_json,
             assets_json = EXCLUDED.assets_json,
             logs_json = EXCLUDED.logs_json,
             final_report_json = EXCLUDED.final_report_json,
             blocker_reason = EXCLUDED.blocker_reason,
             error_message = EXCLUDED.error_message,
             estimated_cost_usd = EXCLUDED.estimated_cost_usd,
             updated_at = EXCLUDED.updated_at,
             started_at = EXCLUDED.started_at,
             completed_at = EXCLUDED.completed_at`,
          [
            clone.id,
            clone.idempotencyKey,
            clone.ownerUserId,
            clone.title,
            clone.prompt,
            clone.mode,
            clone.cinematicProviderId,
            clone.durationSeconds,
            clone.aspectRatio,
            clone.resolution,
            clone.fps,
            clone.status,
            clone.currentStageId,
            clone.linkedJobId,
            clone.publishJobId,
            JSON.stringify(clone.destinations),
            JSON.stringify(clone.publishConfig),
            clone.storyboard ? JSON.stringify(clone.storyboard) : null,
            JSON.stringify(clone.stages),
            JSON.stringify(clone.assets),
            JSON.stringify(clone.logs),
            clone.finalReport ? JSON.stringify(clone.finalReport) : null,
            clone.blockerReason,
            clone.errorMessage,
            clone.estimatedCostUsd ?? 0,
            clone.createdAt,
            clone.updatedAt,
            clone.startedAt,
            clone.completedAt,
          ],
        );
      } catch {
        // Fallback to local file storage if migration 004 has not yet been applied in Neon.
        this.saveToFile(clone);
      }
    } else {
      this.saveToFile(clone);
    }

    productionEventBus.emit(clone, emitType);
    return clone;
  }

  private saveToFile(run: ProductionRun): void {
    const runs = readFileRuns(this.filePath);
    const idx = runs.findIndex((r) => r.id === run.id);
    if (idx >= 0) {
      runs[idx] = run;
    } else {
      runs.unshift(run);
    }
    writeFileRuns(runs.slice(0, 200), this.filePath);
  }

  public async getById(id: string): Promise<ProductionRun | null> {
    if (this.pgActive) {
      try {
        const pool = getPool();
        const res = await pool.query<PgProductionRow>(
          'SELECT * FROM production_runs WHERE id = $1 LIMIT 1',
          [id],
        );
        if (res.rows[0]) return mapPgRow(res.rows[0]);
      } catch {
        // Fallback to file
      }
    }
    return readFileRuns(this.filePath).find((r) => r.id === id) ?? null;
  }

  public async findByIdempotencyKey(key: string): Promise<ProductionRun | null> {
    if (this.pgActive) {
      try {
        const pool = getPool();
        const res = await pool.query<PgProductionRow>(
          'SELECT * FROM production_runs WHERE idempotency_key = $1 LIMIT 1',
          [key],
        );
        if (res.rows[0]) return mapPgRow(res.rows[0]);
      } catch {
        // Fallback to file
      }
    }
    return readFileRuns(this.filePath).find((r) => r.idempotencyKey === key) ?? null;
  }

  public async list(filter?: {
    ownerUserId?: string;
    status?: string;
    mode?: string;
  }): Promise<ProductionRun[]> {
    let rows: ProductionRun[] = [];
    if (this.pgActive) {
      try {
        const pool = getPool();
        const res = filter?.ownerUserId
          ? await pool.query<PgProductionRow>(
              'SELECT * FROM production_runs WHERE owner_user_id = $1 ORDER BY created_at DESC LIMIT 100',
              [filter.ownerUserId],
            )
          : await pool.query<PgProductionRow>(
              'SELECT * FROM production_runs ORDER BY created_at DESC LIMIT 100',
            );
        rows = res.rows.map(mapPgRow);
      } catch {
        rows = readFileRuns(this.filePath);
      }
    } else {
      rows = readFileRuns(this.filePath);
    }

    return rows
      .filter((r) => {
        if (filter?.ownerUserId && r.ownerUserId !== filter.ownerUserId) return false;
        if (filter?.status && filter.status !== 'all' && r.status !== filter.status) return false;
        if (filter?.mode && filter.mode !== 'all' && r.mode !== filter.mode) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }
}

export const defaultProductionStore = new ProductionRunStore();
