import { effect, Service } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { PredictionEngine, type HistoryInput } from 'cyclia';
import { liveQuery } from 'dexie';
import { from } from 'rxjs';
import { derivePeriodStarts } from '../../pages/calendar-page/utils/derive-period-starts';
import { db, type CyclePredictionType } from '../db/tracker-db';
import { hasForecastHistory } from './forecast-availability';

export function matchesPeriodStarts(cached: readonly string[] | undefined, current: readonly string[]): boolean {
  return Array.isArray(cached) && cached.length === current.length &&
    current.every((date, index) => cached[index] === date);
}

@Service()
export class CyclePrediction {
  private readonly engine = new PredictionEngine({ strategy: 'wma' });

  readonly cyclePredictions = toSignal(from(liveQuery(() => db.cyclePredictions.get('default'))));

  constructor() {
    effect(() => {
      const cached = this.cyclePredictions();
      if (cached && !Array.isArray(cached.periodStarts)) {
        // Older installations did not record the inputs. Rebuild from current local history.
        void this.rebuildLegacyPrediction();
      }
    });
  }

  async calculatePredictions(history: HistoryInput): Promise<boolean> {
    try {
      const periodStarts = history.periodStarts.map(item => item.date);
      const forecast: CyclePredictionType | undefined = hasForecastHistory(periodStarts.length)
        ? {
            id: 'default',
            nextPeriod: this.engine.predictNextPeriod(history),
            ovulation: this.engine.predictOvulation(history),
            periodStarts,
            updatedAt: new Date().toISOString(),
          }
        : undefined;

      return await db.transaction('rw', [db.periodDays, db.cyclePredictions], async () => {
        const current = derivePeriodStarts(await db.periodDays.toArray()).map(item => item.date);
        if (!matchesPeriodStarts(periodStarts, current)) return false;
        if (forecast) await db.cyclePredictions.put(forecast);
        else await db.cyclePredictions.delete('default');
        return true;
      });
    } catch (error) {
      console.error('Error while calculating predictions:', error);
      return false;
    }
  }

  private async rebuildLegacyPrediction(): Promise<void> {
    try {
      await this.calculatePredictions({ periodStarts: derivePeriodStarts(await db.periodDays.toArray()) });
    } catch (error) {
      console.error('Error while reading period history:', error);
    }
  }
}
