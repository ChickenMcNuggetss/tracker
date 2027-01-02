import { DOCUMENT, NgOptimizedImage } from '@angular/common';
import { afterNextRender, ChangeDetectionStrategy, Component, inject, Injector, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { CycleSettingsService, type CycleSettingsValue } from '../../core/services/cycle-settings.service';
import { db } from '../../core/db/tracker-db';
import { CyclePrediction } from '../../core/services/cycle-prediction';
import { SyncStorageService } from '../../core/sync/sync-storage.service';
import { derivePeriodStarts } from '../calendar-page/utils/derive-period-starts';
import { PeriodRangePicker } from '../../shared/components/period-range-picker/period-range-picker';
import type { PeriodRange } from '../../shared/components/period-range-picker/period-ranges';
import { BootstrapPanel } from '../../shared/components/bootstrap-panel/bootstrap-panel';
import { CycleDial } from '../../shared/components/cycle-dial/cycle-dial';
import { RecoveryPanelComponent } from '../../shared/components/recovery-panel/recovery-panel.component';
import { OnboardingComponent } from './components/onboarding/onboarding';

@Component({
  selector: 'app-onboarding-page',
  imports: [OnboardingComponent, RecoveryPanelComponent, RouterLink, TranslatePipe, BootstrapPanel, CycleDial, NgOptimizedImage, PeriodRangePicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './onboarding-page.html',
  styleUrl: './onboarding-page.scss',
})
export class OnboardingPage {
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly settings = inject(CycleSettingsService);
  private readonly router = inject(Router);
  private readonly sync = inject(SyncStorageService);
  private readonly prediction = inject(CyclePrediction);
  private readonly draft = signal<CycleSettingsValue | null>(null);
  readonly busy = signal(false);
  readonly saveError = signal<'write' | 'changed' | 'prediction' | null>(null);
  readonly committed = signal(false);
  readonly step = signal<'welcome' | 'setup' | 'history' | 'recovery'>('welcome');

  show(step: 'welcome' | 'setup' | 'history' | 'recovery', focusId: string): void {
    this.step.set(step);
    afterNextRender(() => this.document.getElementById(focusId)?.focus(), { injector: this.injector });
  }

  openHistory(settings: CycleSettingsValue): void {
    this.draft.set(settings);
    this.show('history', 'period-history-title');
  }

  async complete(ranges: readonly PeriodRange[]): Promise<void> {
    const settings = this.draft();
    if (!settings || this.busy()) return;
    this.busy.set(true);
    this.saveError.set(null);
    try {
      if (!this.committed()) {
        await this.sync.saveInitialHistory(settings, ranges);
        this.committed.set(true);
      }
      const periodStarts = derivePeriodStarts(await db.periodDays.toArray());
      if (!await this.prediction.calculatePredictions({ periodStarts })) {
        this.saveError.set('prediction');
        return;
      }
      await this.router.navigateByUrl('/home');
    } catch (error) {
      this.saveError.set(this.committed() ? 'prediction' : error instanceof Error && error.message === 'HISTORY_CHANGED' ? 'changed' : 'write');
    } finally {
      this.busy.set(false);
    }
  }

  async recovered(): Promise<void> {
    if (await this.settings.hasSavedCycleSettings()) await this.router.navigateByUrl('/home');
  }
}
