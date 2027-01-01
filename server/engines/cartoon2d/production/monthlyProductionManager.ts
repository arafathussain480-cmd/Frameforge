import fs from 'node:fs';
import path from 'node:path';
import {
  defaultSogniSparkBudget,
  daysLeftInUtcMonth,
  type SogniSparkBudget,
} from '../artwork/sogniSparkBudget.ts';
import { loadLocalLibraryStore } from '../artwork/cartoonArtworkLibrary.ts';
import type { MonthlyProductionPacingStatus } from '../artwork/artworkFactoryTypes.ts';

export interface ProductionEpisodeRecord {
  episodeId: string;
  durationSeconds: number;
  reusePercentage: number;
  completedAt: string;
  dayUtc: string;
  monthUtc: string;
}

export interface ProductionTrackerFileState {
  version: 1;
  episodes: ProductionEpisodeRecord[];
}

function defaultTrackerFilePath(): string {
  return path.resolve(process.cwd(), 'data', 'monthly-production-tracker.json');
}

export class MonthlyProductionManager {
  private readonly filePath: string;
  private readonly sparkBudget: SogniSparkBudget;
  private readonly nowFn: () => Date;

  constructor(options: {
    filePath?: string;
    sparkBudget?: SogniSparkBudget;
    nowFn?: () => Date;
  } = {}) {
    this.filePath = options.filePath ?? defaultTrackerFilePath();
    this.sparkBudget = options.sparkBudget ?? defaultSogniSparkBudget;
    this.nowFn = options.nowFn ?? (() => new Date());
  }

  private loadState(): ProductionTrackerFileState {
    if (!fs.existsSync(this.filePath)) {
      return { version: 1, episodes: [] };
    }
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      return {
        version: 1,
        episodes: Array.isArray(parsed.episodes) ? parsed.episodes : [],
      };
    } catch {
      return { version: 1, episodes: [] };
    }
  }

  private saveState(state: ProductionTrackerFileState): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmp, filePathSafe(tmp, this.filePath));
  }

  public async recordCompletedEpisode(
    episodeId: string,
    durationSeconds: number,
    reusePercentage: number,
  ): Promise<MonthlyProductionPacingStatus> {
    const state = this.loadState();
    const now = this.nowFn();
    const nowIso = now.toISOString();
    const dayUtc = nowIso.slice(0, 10);
    const monthUtc = nowIso.slice(0, 7);

    state.episodes.push({
      episodeId,
      durationSeconds: Math.max(0, durationSeconds),
      reusePercentage: Math.min(100, Math.max(0, reusePercentage)),
      completedAt: nowIso,
      dayUtc,
      monthUtc,
    });

    this.saveState(state);
    return this.getProductionStatus();
  }

  public async getProductionStatus(): Promise<MonthlyProductionPacingStatus> {
    const state = this.loadState();
    const now = this.nowFn();
    const nowIso = now.toISOString();
    const curMonth = nowIso.slice(0, 7);

    const monthEpisodes = state.episodes.filter((e) => e.monthUtc === curMonth);
    const totalSeconds = monthEpisodes.reduce((acc, e) => acc + e.durationSeconds, 0);
    const completedMinutes = Math.round((totalSeconds / 60) * 10) / 10;

    const daysRemaining = daysLeftInUtcMonth(now);
    const curDay = now.getUTCDate();
    const daysPassed = Math.max(1, curDay);

    const targetDailyMinutes = 10;
    const targetMonthlyMinutes = 300; // 30 days * 10 min/day
    const expectedMinutesSoFar = daysPassed * targetDailyMinutes;
    const pacingPercentage =
      expectedMinutesSoFar > 0
        ? Math.min(100, Math.round((completedMinutes / expectedMinutesSoFar) * 100))
        : 0;

    const averageDailyMinutes = Math.round((completedMinutes / daysPassed) * 10) / 10;
    const projectedMinutes = Math.round((completedMinutes + averageDailyMinutes * daysRemaining) * 10) / 10;

    // Library metrics
    const libraryAssets = loadLocalLibraryStore();
    const avgReuse =
      monthEpisodes.length > 0
        ? Math.round(
            monthEpisodes.reduce((acc, e) => acc + e.reusePercentage, 0) / monthEpisodes.length,
          )
        : 0;

    // Spark budget metrics
    const sparkStatus = await this.sparkBudget.getMonthlyStatus();

    const realisticCapacityNote =
      avgReuse >= 75
        ? `High asset reuse (${avgReuse}%) enables sustainable video rendering within free provider limits.`
        : `Asset reuse rate is ${avgReuse}%. Achieving 10 min/day target requires increasing reuse rate to >75% or pre-seeding character packs to stay within the 400 free Spark/mo and 10,000 daily neuron quotas.`;

    return {
      targetMonthlyMinutes,
      targetDailyMinutes,
      currentCompletedMinutes: completedMinutes,
      currentCompletedSeconds: totalSeconds,
      daysPassedInMonth: daysPassed,
      daysRemainingInMonth: daysRemaining,
      pacingPercentage,
      averageDailyMinutesProduced: averageDailyMinutes,
      sustainableProjectedMinutes: projectedMinutes,
      realisticCapacityNote,
      libraryAssetCount: libraryAssets.length,
      libraryReuseRatePercentage: avgReuse,
      sparkBudgetStatus: {
        freeRemainingSpark: sparkStatus.remainingMonthlySpark,
        reservedSpark: sparkStatus.reservePolicy.reservedSpark,
        spendableSpark: sparkStatus.reservePolicy.spendableSpark,
        sustainableDailyAllowance: sparkStatus.reservePolicy.sustainableDailyAllowance,
      },
      cloudflareStatus: {
        dailyLimitNeuron: 10000,
        dailyUsedNeuron: 0,
      },
    };
  }
}

function filePathSafe(_tmp: string, target: string): string {
  return target;
}

export const defaultMonthlyProductionManager = new MonthlyProductionManager();
