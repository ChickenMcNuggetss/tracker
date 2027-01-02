import { afterNextRender, ChangeDetectionStrategy, Component, computed, ElementRef, inject, Injector, input, output, signal } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { DaySelection, localKey } from '../../../core/services/day-selection.service';
import { fromDateKey } from '../../utils/fromDateKey';
import { EARLIEST_PERIOD_DAY, MAX_PERIOD_RANGES, orderedRange, sortPeriodRanges, validatePeriodRange, type PeriodRange, type RangeError } from './period-ranges';

@Component({
  selector: 'app-period-range-picker',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './period-range-picker.html',
  styleUrl: './period-range-picker.scss',
})
export class PeriodRangePicker {
  private readonly selection = inject(DaySelection);
  private readonly translate = inject(TranslateService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  readonly saved = input<readonly PeriodRange[]>([]);
  readonly mode = input<'onboarding' | 'profile'>('onboarding');
  readonly busy = input(false);
  readonly back = output<void>();
  readonly confirmed = output<readonly PeriodRange[]>();
  readonly ranges = signal<PeriodRange[]>([]);
  readonly first = signal<string | null>(null);
  readonly error = signal<RangeError | null>(null);
  readonly month = signal(this.selection.today().slice(0, 7));
  readonly today = this.selection.today;
  readonly count = computed(() => this.saved().length + this.ranges().length);
  readonly displayedRanges = computed(() => [
    ...this.saved().map(range => ({ range, saved: true })),
    ...this.ranges().map(range => ({ range, saved: false })),
  ].sort((a, b) => b.range.start.localeCompare(a.range.start)));
  readonly missing = computed(() => Math.max(0, MAX_PERIOD_RANGES - this.count()));
  readonly emptySlots = computed(() => Array.from({ length: this.missing() }));
  readonly canGoBack = computed(() => this.month() > EARLIEST_PERIOD_DAY.slice(0, 7));
  readonly canGoForward = computed(() => this.month() < this.today().slice(0, 7));
  readonly monthLabel = computed(() => {
    const month = new Intl.DateTimeFormat(this.locale(), { month: 'long' }).format(fromDateKey(`${this.month()}-01`));
    return `${month} ${this.month().slice(0, 4)}`;
  });
  readonly weekdays = computed(() => {
    const format = new Intl.DateTimeFormat(this.locale(), { weekday: 'short' });
    return Array.from({ length: 7 }, (_, index) => format.format(new Date(2024, 0, index + 1)));
  });
  readonly cells = computed(() => {
    const [year, month] = this.month().split('-').map(Number);
    const first = new Date(year, month - 1, 1);
    const offset = (first.getDay() + 6) % 7;
    const days = new Date(year, month, 0).getDate();
    return [ ...Array.from({ length: offset }, () => null),
      ...Array.from({ length: days }, (_, index) => localKey(new Date(year, month - 1, index + 1))) ];
  });

  private locale(): string { return this.translate.currentLang() || 'en'; }
  dateLabel(key: string): string {
    return new Intl.DateTimeFormat(this.locale(), { dateStyle: 'full' }).format(fromDateKey(key));
  }
  rangeLabel(range: PeriodRange): string {
    const format = new Intl.DateTimeFormat(this.locale(), { day: 'numeric', month: 'short', year: 'numeric' });
    return format.formatRange(fromDateKey(range.start), fromDateKey(range.end));
  }
  shortRangeLabel(range: PeriodRange): string {
    const format = new Intl.DateTimeFormat(this.locale(), {
      day: 'numeric', month: 'short',
      ...(range.start.slice(0, 4) === range.end.slice(0, 4) ? {} : { year: '2-digit' }),
    });
    return format.formatRange(fromDateKey(range.start), fromDateKey(range.end));
  }
  isEdge(key: string): boolean {
    return this.first() === key || this.displayedRanges().some(({ range }) => range.start === key || range.end === key);
  }
  isSaved(key: string): boolean { return this.saved().some(range => range.start <= key && key <= range.end); }
  isSelected(key: string): boolean { return this.first() === key || this.ranges().some(range => range.start <= key && key <= range.end); }
  moveMonth(delta: number): void {
    if ((delta < 0 && !this.canGoBack()) || (delta > 0 && !this.canGoForward())) return;
    const [year, month] = this.month().split('-').map(Number);
    this.month.set(localKey(new Date(year, month - 1 + delta, 1)).slice(0, 7));
    if ((delta < 0 && !this.canGoBack()) || (delta > 0 && !this.canGoForward())) this.focusMonthOrDay();
  }
  choose(key: string): void {
    if (this.busy() || key > this.today() || key < EARLIEST_PERIOD_DAY) return;
    this.error.set(null);
    if (this.displayedRanges().some(({ range }) => range.start <= key && key <= range.end)) {
      this.error.set('overlap');
      return;
    }
    const first = this.first();
    if (!first) {
      if (this.count() >= MAX_PERIOD_RANGES) { this.error.set('limit'); return; }
      this.first.set(key);
      return;
    }
    const range = orderedRange(first, key);
    const error = validatePeriodRange(range, [...this.saved(), ...this.ranges()], this.today());
    if (error) { this.error.set(error); return; }
    this.ranges.update(ranges => sortPeriodRanges([...ranges, range]));
    this.first.set(null);
  }
  resetStart(): void {
    const date = this.first();
    this.first.set(null);
    this.error.set(null);
    this.focusMonthOrDay(date);
  }
  remove(range: PeriodRange): void {
    this.ranges.update(ranges => ranges.filter(item => item !== range));
    this.error.set(null);
    this.month.set(range.start.slice(0, 7));
    this.focusMonthOrDay(range.start);
  }
  private focusMonthOrDay(date?: string | null): void {
    afterNextRender(() => {
      const host = this.host.nativeElement;
      const day = date ? host.querySelector<HTMLElement>(`[data-date="${date}"]`) : null;
      (day ?? host.querySelector<HTMLElement>('.month-label'))?.focus({ preventScroll: true });
    }, { injector: this.injector });
  }
  confirm(): void {
    if (!this.busy() && !this.first()) this.confirmed.emit(this.ranges());
  }
}
