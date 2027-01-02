import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { addDays, startOfWeek } from 'date-fns';
import { isDateKey } from '../../core/db/domain-validation';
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
    const full = new Intl.DateTimeFormat(lang, { dateStyle: 'full' });
    const monday = startOfWeek(this.selection.date(), { weekStartsOn: 1 });
    return Array.from({ length: 7 }, (_, index) => {
      const date = addDays(monday, index);
      const key = localKey(date);
      return { key, label: full.format(date), short: short.format(date), day: date.getDate(), disabled: !isDateKey(key) };
    });
  });
  readonly forecast = computed(() => {
    const next = this.timeline.nextPeriod()?.start;
    if (!next) return '';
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
