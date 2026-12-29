import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { addDays } from 'date-fns';
import { CycleTimeline } from '../../core/services/cycle-timeline.service';
import { DaySelection, localKey } from '../../core/services/day-selection.service';
import { CycleDial } from '../../shared/components/cycle-dial/cycle-dial';
import { DateHeading, dateLabel } from '../../shared/components/date-heading';
import { Swipe } from '../../shared/components/swipe';
import { PeriodAction } from '../../shared/components/period-action';
import { fromDateKey } from '../../shared/utils/fromDateKey';
import { Journal } from './journal';
import { JournalStore } from './journal-store';

@Component({
  selector: 'app-home-page',
  imports: [DateHeading, CycleDial, TranslatePipe, PeriodAction, Swipe, Journal],
  providers: [JournalStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './home-page.html',
  styleUrl: './home-page.scss',
  host: { '(window:beforeunload)': 'guardUnload($event)' },
})
export class HomePage {
  private readonly journal = inject(JournalStore);
  private readonly language = inject(TranslateService).currentLang;
  readonly selection = inject(DaySelection);
  readonly timeline = inject(CycleTimeline);
  readonly label = computed(() => dateLabel(this.selection.date(), this.language() || 'en'));
  readonly week = computed(() => {
    const lang = this.language() || 'en';
    const short = new Intl.DateTimeFormat(lang, { weekday: 'short' });
    return Array.from({ length: 7 }, (_, index) => {
      const date = addDays(this.selection.date(), index - 3);
      return { key: localKey(date), label: dateLabel(date, lang), short: short.format(date), day: date.getDate() };
    });
  });
  readonly forecast = computed(() => {
    const next = this.timeline.nextPeriod()?.start;
    if (!next || this.timeline.starts().length < 2) return '';
    return new Intl.DateTimeFormat(this.language() || 'en', {
      day: 'numeric', month: 'long',
    }).format(fromDateKey(next));
  });

  constructor() {
    this.selection.beforeChange = () => this.journal.canChange();
    this.selection.editing = () => this.journal.dirty() || !!this.journal.logs.overlayState();
    inject(DestroyRef).onDestroy(() => {
      this.selection.beforeChange = undefined;
      this.selection.editing = undefined;
      this.journal.logs.closeOverlay();
    });
  }

  shift(direction: number): void {
    this.selection.select(localKey(addDays(this.selection.date(), 7 * direction)));
  }

  guardUnload(event: Event): void {
    if (this.journal.dirty() || this.journal.logs.overlayState()) event.preventDefault();
  }

  canLeave(): Promise<boolean> {
    return this.journal.canLeave();
  }
}
