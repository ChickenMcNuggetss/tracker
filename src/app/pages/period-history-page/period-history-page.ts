import { DOCUMENT } from '@angular/common';
import { afterNextRender, ChangeDetectionStrategy, Component, computed, effect, inject, Injector, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { liveQuery } from 'dexie';
import { from } from 'rxjs';
import { db } from '../../core/db/tracker-db';
import { CyclePrediction } from '../../core/services/cycle-prediction';
import { SyncStorageService } from '../../core/sync/sync-storage.service';
import { PeriodRangePicker } from '../../shared/components/period-range-picker/period-range-picker';
import { rangesFromDays, type PeriodRange } from '../../shared/components/period-range-picker/period-ranges';
import { derivePeriodStarts } from '../calendar-page/utils/derive-period-starts';

@Component({
  selector: 'app-period-history-page',
  imports: [PeriodRangePicker, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './period-history-page.html',
  styleUrl: './period-history-page.scss',
})
export class PeriodHistoryPage {
  private readonly sync = inject(SyncStorageService);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly prediction = inject(CyclePrediction);
  private readonly router = inject(Router);
  private readonly history = toSignal(from(liveQuery(() => db.periodDays.toArray())));
  readonly snapshot = signal<string[] | null>(null);
  readonly saved = computed(() => rangesFromDays(this.snapshot() ?? []));
  readonly busy = signal(false);
  readonly committed = signal(false);
  readonly error = signal<'write' | 'changed' | 'prediction' | null>(null);
  private readonly capture = effect(() => {
    const history = this.history();
    if (history && this.snapshot() === null) {
      this.snapshot.set(history.map(day => day.dateKey).sort());
      afterNextRender(() => this.document.getElementById('period-history-title')?.focus(), { injector: this.injector });
    }
  });

  cancel(): void { void this.router.navigateByUrl('/profile'); }

  async complete(ranges: readonly PeriodRange[]): Promise<void> {
    const snapshot = this.snapshot();
    if (!snapshot || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      if (!this.committed()) {
        await this.sync.addPeriodHistory(ranges, snapshot);
        this.committed.set(true);
      }
      const periodStarts = derivePeriodStarts(await db.periodDays.toArray());
      if (!await this.prediction.calculatePredictions({ periodStarts })) {
        this.error.set('prediction');
        return;
      }
      await this.router.navigateByUrl('/home');
    } catch (error) {
      this.error.set(this.committed() ? 'prediction' : error instanceof Error && error.message === 'HISTORY_CHANGED' ? 'changed' : 'write');
    } finally { this.busy.set(false); }
  }
}
