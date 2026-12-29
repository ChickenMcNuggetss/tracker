import { Service } from '@angular/core';
import { BehaviorSubject, from } from 'rxjs';
import { PredictionEngine, type HistoryInput } from 'cyclia';
import { CyclePredictionType, db } from '../db/tracker-db';
import { liveQuery } from 'dexie';
import { toSignal } from '@angular/core/rxjs-interop';

@Service()
export class CyclePrediction {
  private engine = new PredictionEngine({ strategy: 'wma' });
  private loadingSubject = new BehaviorSubject<boolean>(false);

  readonly cyclePredictions = toSignal(from(liveQuery(() => db.cyclePredictions.get('default'))), {
    initialValue: undefined as CyclePredictionType | undefined,
  });

  loading$ = this.loadingSubject.asObservable();

  async calculatePredictions(history: HistoryInput): Promise<boolean> {
    if (history.periodStarts.length < 2) {
      await db.cyclePredictions.delete('default');
      return true;
    }

    this.loadingSubject.next(true);

    try {
      const predictions = {
        nextPeriod: this.engine.predictNextPeriod(history),
        ovulation: this.engine.predictOvulation(history),
        fertile: this.engine.predictFertileWindow(history),
        summary: this.engine.analyze(history),
      };

      const newPeriodPrediction: CyclePredictionType = {
        nextPeriod: predictions.nextPeriod,
        ovulation: predictions.ovulation,
        id: 'default',
        updatedAt: new Date().toISOString(),
      };
      await db.cyclePredictions.put(newPeriodPrediction);
      return true;
    } catch (error) {
      console.error('Error while calculating predictions:', error);
      return false;
    } finally {
      this.loadingSubject.next(false);
    }
  }
}
