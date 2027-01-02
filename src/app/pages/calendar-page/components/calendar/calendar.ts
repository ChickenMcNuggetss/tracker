import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, inject, output, viewChild } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { addDays, addMonths, eachDayOfInterval, endOfMonth, endOfWeek, isSameMonth, startOfMonth, startOfQuarter, startOfWeek } from 'date-fns';
import { isDateKey } from '../../../../core/db/domain-validation';
import { LogEntriesService } from '../../../../core/services/log-entries.service';
import { CycleTimeline } from '../../../../core/services/cycle-timeline.service';
import { DaySelection, localKey } from '../../../../core/services/day-selection.service';
import { DateHeading, dateLabel } from '../../../../shared/components/date-heading';
import { PeriodAction } from '../../../../shared/components/period-action';
import { Swipe } from '../../../../shared/components/swipe';
import { fromDateKey } from '../../../../shared/utils/fromDateKey';
import { isDateInRange } from '../../../../shared/utils/isDateInRange';
import { DayDetailsComponent } from '../day-details/day-details.component';

const dayOffsets: Readonly<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -7,
  ArrowDown: 7,
};

@Component({
  selector: 'app-calendar',
  imports: [DateHeading, PeriodAction, DayDetailsComponent, Swipe, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './calendar.html',
  styleUrl: './calendar.scss',
})
export class Calendar {
  private readonly injector = inject(Injector);
  private readonly dayButtons = viewChild<ElementRef<HTMLDivElement>>('dayButtons');
  private readonly logs = inject(LogEntriesService);
  private readonly translate = inject(TranslateService);
  private readonly lang = computed(() => this.translate.currentLang() || 'en');
  readonly selection = inject(DaySelection);
  readonly timeline = inject(CycleTimeline);
  readonly selectedDateKey = this.selection.key;
  readonly editRequested = output<void>();
  readonly isSavingPeriodDay = this.timeline.saving;
  readonly nextPeriodRange = this.timeline.nextPeriod;
  readonly ovulationForecast = computed(() => {
    const window = this.timeline.ovulation();
    if (!window) return null;
    const start = fromDateKey(window.start);
    const end = fromDateKey(window.end);
    const month = this.displayedMonth();
    const format = (year?: 'numeric') => new Intl.DateTimeFormat(this.lang(), {
      day: 'numeric', month: 'long', year,
    }).formatRange(start, end);
    const full = format('numeric');
    return { full, short: isSameMonth(start, month) && isSameMonth(end, month) ? format() : full };
  });
  readonly displayedMonth = computed(() => startOfMonth(this.selection.date()));
  readonly selectedEntry = computed(() => this.logs.entryForDate(this.selectedDateKey()));
  readonly selectedOvulation = computed(() => isDateInRange(this.selectedDateKey(), this.timeline.ovulation()));
  readonly selectedPrediction = computed(() => !this.timeline.marked() && isDateInRange(this.selectedDateKey(), this.nextPeriodRange()));
  private readonly weekStart = computed(() => this.lang().startsWith('ru') ? 1 as const : 0 as const);
  readonly months = computed(() => {
    const current = this.displayedMonth();
    const quarter = startOfQuarter(current);
    const formatter = new Intl.DateTimeFormat(this.lang(), { month: 'short' });
    return Array.from({ length: 3 }, (_, index) => {
      const date = addMonths(quarter, index);
      return {
        index,
        offset: date.getMonth() - current.getMonth(),
        text: formatter.format(date).replace(/\.$/, ''),
        label: dateLabel(date, this.lang(), true),
      };
    });
  });
  readonly canMoveQuarterBack = computed(() => isDateKey(localKey(addMonths(this.selection.date(), -3))));
  readonly canMoveQuarterForward = computed(() => isDateKey(localKey(addMonths(this.selection.date(), 3))));
  readonly weekdays = computed(() => {
    const first = startOfWeek(this.displayedMonth(), { weekStartsOn: this.weekStart() });
    const formatter = new Intl.DateTimeFormat(this.lang(), { weekday: 'short' });
    return Array.from({ length: 7 }, (_, i) => formatter.format(addDays(first, i)));
  });
  readonly calendarDays = computed(() => {
    const month = this.displayedMonth();
    const options = { weekStartsOn: this.weekStart() };
    const dates = eachDayOfInterval({
      start: startOfWeek(month, options),
      end: endOfWeek(endOfMonth(month), options),
    });
    const formatter = new Intl.DateTimeFormat(this.lang(), { dateStyle: 'full' });
    return dates.map(date => {
      const dateKey = localKey(date);
      const marked = this.timeline.days().has(dateKey);
      const predicted = !marked && isDateInRange(dateKey, this.nextPeriodRange());
      const ovulation = isDateInRange(dateKey, this.timeline.ovulation());
      const entry = !!this.logs.entryForDate(dateKey);
      const today = this.selection.today() === dateKey;
      const label = [
        formatter.format(date), today && this.translate.instant('CalendarToday'),
        marked && this.translate.instant('Rhythm.Marked'),
        predicted && this.translate.instant('DayDetailsExpectedPeriodDay'),
        ovulation && this.translate.instant('DayDetailsOvulationDay'),
        entry && this.translate.instant('Rhythm.Entry'),
      ].filter(Boolean).join(', ');
      return { dateKey, label, today, marked, predicted, ovulation, entry, disabled: !isDateKey(dateKey),
        day: date.getDate(), outside: !isSameMonth(date, month) };
    });
  });

  selectDate(day: { dateKey: string; outside?: boolean }): void {
    if (this.selection.select(day.dateKey) && day.outside) this.focusSelectedDay();
  }

  moveDay(event: KeyboardEvent, key: string): void {
    const offset = dayOffsets[event.key];
    if (!offset || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const next = localKey(addDays(fromDateKey(key), offset));
    if (this.selection.select(next)) this.focusSelectedDay();
  }

  private focusSelectedDay(): void {
    afterNextRender(() => {
      this.dayButtons()?.nativeElement.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus();
    }, { injector: this.injector });
  }

  shift(direction: number): void {
    this.selection.select(localKey(addMonths(this.selection.date(), direction)));
  }

  shiftQuarter(direction: number): void {
    this.shift(direction * 3);
  }

  toggleSelectedPeriodDay(): Promise<void> {
    return this.timeline.toggle();
  }
}
