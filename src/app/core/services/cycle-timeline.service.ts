import { computed, inject, Injectable, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { differenceInCalendarDays } from 'date-fns';
import { liveQuery } from 'dexie';
import { from } from 'rxjs';
import { db } from '../db/tracker-db';
import { SyncStorageService } from '../sync/sync-storage.service';
import { CyclePrediction, matchesPeriodStarts } from './cycle-prediction';
import { CycleSettingsService } from './cycle-settings.service';
import { DaySelection } from './day-selection.service';
import { fromDateKey } from '../../shared/utils/fromDateKey';
import { predictedPeriodRange } from '../../shared/utils/predicted-period-range';
import { derivePeriodStarts } from '../../pages/calendar-page/utils/derive-period-starts';
import { hasForecastHistory, missingPeriodStarts } from './forecast-availability';

export interface CyclePosition {
  start: string;
  nextStart?: string;
  day: number;
  span: number;
}

export function positionAt(
  key: string, starts: readonly string[], length: number,
): CyclePosition | null {
  const following = starts.findIndex(start => start > key);
  const start = starts[(following < 0 ? starts.length : following) - 1];
  if (!start) return null;
  const nextStart = following < 0 ? undefined : starts[following];
  const first = fromDateKey(start);
  const day = differenceInCalendarDays(fromDateKey(key), first) + 1;
  const span = nextStart
    ? differenceInCalendarDays(fromDateKey(nextStart), first)
    : Math.max(day, length);
  return { start, nextStart, day, span };
}

const readDays = () => db.periodDays.orderBy('dateKey').toArray();

@Injectable({ providedIn: 'root' })
export class CycleTimeline {
  private readonly selection = inject(DaySelection);
  private readonly sync = inject(SyncStorageService);
  private readonly prediction = inject(CyclePrediction);
  private readonly settings = inject(CycleSettingsService).resolvedSettings;
  private readonly records = toSignal(from(liveQuery(readDays)));
  readonly ready = computed(() => this.records() !== undefined);
  readonly days = computed(() => new Set(this.records()?.map(day => day.dateKey)));
  readonly starts = computed(() => derivePeriodStarts(this.records() ?? []).map(item => item.date));
  readonly current = computed(() =>
    positionAt(this.selection.key(), this.starts(), this.settings().cycleLength),
  );
  readonly marked = computed(() => this.days().has(this.selection.key()));
  readonly saving = signal(false);
  private predictionRefreshPending = false;
  private readonly failedWrite = signal<{ dateKey: string; mark: boolean } | null>(null);
  readonly failedDay = computed(() => this.failedWrite()?.dateKey ?? null);
  readonly error = signal<'write' | 'prediction' | null>(null);
  readonly missingPeriods = computed(() => missingPeriodStarts(this.starts().length));
  private readonly forecast = computed(() => {
    const cached = this.prediction.cyclePredictions();
    const starts = this.starts();
    return hasForecastHistory(starts.length) && matchesPeriodStarts(cached?.periodStarts, starts) ? cached : undefined;
  });
  readonly forecastPending = computed(() => hasForecastHistory(this.starts().length) && !this.forecast());
  readonly nextPeriod = computed(() =>
    predictedPeriodRange(this.forecast()?.nextPeriod, this.settings().periodLength));
  readonly ovulation = computed(() => this.forecast()?.ovulation.window ?? null);

  async toggle(): Promise<void> {
    await this.writePeriodDay(this.selection.key());
  }

  async retryWrite(): Promise<void> {
    const failed = this.failedWrite();
    if (failed) await this.writePeriodDay(failed.dateKey, failed.mark);
  }

  private async writePeriodDay(dateKey: string, requestedMark?: boolean): Promise<void> {
    if (this.saving() || dateKey > this.selection.today()) return;
    let mark = requestedMark ?? !this.days().has(dateKey);
    this.saving.set(true);
    this.error.set(null);
    this.failedWrite.set(null);

    try {
      const exists = !!await db.periodDays.get(dateKey);
      mark = requestedMark ?? !exists;
      if (mark && !exists) {
        const date = fromDateKey(dateKey);
        const now = new Date().toISOString();
        await this.sync.recordLocalUpsert('periodDay', {
          dateKey, year: date.getFullYear(), month: date.getMonth(), createdAt: now, updatedAt: now,
        });
      } else if (!mark && exists) {
        await this.sync.recordLocalDelete('periodDay', dateKey);
      }
      await this.refreshPrediction();
    } catch {
      this.failedWrite.set({ dateKey, mark });
      this.error.set('write');
    } finally {
      this.saving.set(false);
      this.runPendingPredictionRefresh();
    }
  }

  async retryPrediction(): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    try {
      await this.refreshPrediction();
    } finally {
      this.saving.set(false);
      this.runPendingPredictionRefresh();
    }
  }

  async refreshAfterSync(): Promise<void> {
    if (this.saving()) {
      this.predictionRefreshPending = true;
      return;
    }
    await this.retryPrediction();
  }

  private runPendingPredictionRefresh(): void {
    if (!this.predictionRefreshPending) return;
    this.predictionRefreshPending = false;
    void this.retryPrediction();
  }

  private async refreshPrediction(): Promise<void> {
    try {
      const periodStarts = derivePeriodStarts(await readDays());
      const success = await this.prediction.calculatePredictions({ periodStarts });
      if (!this.failedWrite()) this.error.set(success === false ? 'prediction' : null);
    } catch {
      // The period change has already been committed. Never repeat the toggle here.
      if (!this.failedWrite()) this.error.set('prediction');
    }
  }
}
