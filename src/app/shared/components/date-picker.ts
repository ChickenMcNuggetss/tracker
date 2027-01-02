import {
  ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender,
  computed, inject, input, output, signal, viewChild,
} from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { addDays, addMonths, startOfMonth, startOfWeek } from 'date-fns';
import { DaySelection, localKey } from '../../core/services/day-selection.service';
import { dateLabel } from '../utils/date-label';
import { Swipe } from './swipe';

const offsets: Readonly<Record<string, number>> = {
  ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
};

@Component({
  selector: 'app-date-picker',
  imports: [TranslatePipe, Swipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './date-picker.html',
  styleUrl: './date-picker.scss',
})
export class DatePicker {
  readonly monthOnly = input(false);
  readonly dismissed = output<void>();
  readonly selection = inject(DaySelection);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly injector = inject(Injector);
  private readonly language = inject(TranslateService).currentLang;
  private readonly lang = computed(() => this.language() || 'en');
  readonly cursor = signal(this.selection.date());
  readonly viewYear = signal(this.selection.date().getFullYear());
  readonly active = computed(() => localKey(this.cursor()));
  readonly title = computed(() => new Intl.DateTimeFormat(this.lang(), { month: 'long' }).format(this.cursor()));
  readonly months = computed(() => {
    const format = new Intl.DateTimeFormat(this.lang(), { month: 'short' });
    return [-2, -1, 0, 1, 2].map(offset => {
      const date = addMonths(this.cursor(), offset);
      return { offset, text: format.format(date).replace(/\.$/, '').slice(0, 3),
        label: dateLabel(date, this.lang(), true), disabled: !this.inRange(date) };
    });
  });
  readonly yearMonths = computed(() => {
    const selected = this.selection.date();
    const year = this.viewYear();
    const formatter = new Intl.DateTimeFormat(this.lang(), { month: 'short' });
    return Array.from({ length: 12 }, (_, index) => {
      const date = addMonths(selected, (year - selected.getFullYear()) * 12 + index - selected.getMonth());
      return {
        key: localKey(date),
        text: formatter.format(date).replace(/\.$/, ''),
        label: dateLabel(date, this.lang(), true),
        selected: year === selected.getFullYear() && index === selected.getMonth(),
      };
    });
  });
  private readonly start = computed(() => startOfWeek(startOfMonth(this.cursor()), {
    weekStartsOn: this.lang().startsWith('ru') ? 1 : 0,
  }));
  readonly weekdays = computed(() => {
    const format = new Intl.DateTimeFormat(this.lang(), { weekday: 'short' });
    return Array.from({ length: 7 }, (_, i) => format.format(addDays(this.start(), i)));
  });
  readonly days = computed(() => {
    const format = new Intl.DateTimeFormat(this.lang(), { dateStyle: 'full' });
    return Array.from({ length: 42 }, (_, i) => {
      const date = addDays(this.start(), i);
      return { key: localKey(date), day: date.getDate(), label: format.format(date),
        outside: date.getMonth() !== this.cursor().getMonth(), disabled: !this.inRange(date) };
    });
  });

  constructor() {
    afterNextRender(() => {
      this.dialog().nativeElement.showModal();
      if (this.monthOnly()) {
        this.dialog().nativeElement.querySelector<HTMLButtonElement>('.year-months [aria-pressed="true"]')?.focus();
      } else {
        this.focusDay();
      }
    });
  }

  choose(key: string): void {
    if (this.selection.select(key)) this.dialog().nativeElement.close();
  }

  shift(offset: number): void {
    this.move(addMonths(this.cursor(), offset));
  }

  browseYear(direction: number): void {
    const year = this.viewYear() + direction;
    if (year < 1 || year > 9999) return;
    this.viewYear.set(year);
    if (year === 1 || year === 9999) {
      afterNextRender(() => this.dialog().nativeElement.querySelector<HTMLElement>('.year-label')?.focus(), {
        injector: this.injector,
      });
    }
  }

  changeYear(field: HTMLInputElement): void {
    const year = Number(field.value);
    if (Number.isInteger(year) && year >= 1 && year <= 9999) {
      this.shift((year - this.cursor().getFullYear()) * 12);
    }
    field.value = String(this.cursor().getFullYear());
  }

  confirmYear(event: Event, field: HTMLInputElement): void {
    event.preventDefault();
    field.blur();
    this.focusAfterRender();
  }

  navigate(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const offset = offsets[event.key];
    if (offset) this.move(addDays(this.cursor(), offset));
    else if (event.key === 'PageDown' || event.key === 'PageUp') {
      this.shift((event.key === 'PageDown' ? 1 : -1) * (event.shiftKey ? 12 : 1));
    } else return;
    event.preventDefault();
    this.focusAfterRender();
  }

  private focusAfterRender(): void {
    afterNextRender(() => this.focusDay(), { injector: this.injector });
  }

  private move(date: Date): void {
    if (this.inRange(date)) this.cursor.set(date);
  }

  private inRange(date: Date): boolean {
    return date.getFullYear() >= 1 && date.getFullYear() <= 9999;
  }

  private focusDay(): void {
    this.dialog().nativeElement.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus();
  }
}
