import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { DatePicker } from './date-picker';
import { dateLabel } from '../utils/date-label';
import { DaySelection } from '../../core/services/day-selection.service';

export { dateLabel } from '../utils/date-label';

@Component({
  selector: 'app-date-heading',
  imports: [TranslatePipe, DatePicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>
      <button #trigger type="button" aria-haspopup="dialog" (click)="opened.set(true)"
        [attr.aria-label]="(action() | translate) + ' · ' + accessibleDate()">
        <span>{{ label() }}</span>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6"/>
        </svg>
      </button>
    </h1>
    @if (opened()) {
      <app-date-picker [monthOnly]="month()" (dismissed)="opened.set(false); trigger.focus()" />
    }`,
  styles: `
    :host { display: block; min-width: 0; }
    button {
      display: inline-flex; align-items: center; gap: .35em; min-width: 0;
      min-height: 2.75rem; font: inherit; letter-spacing: inherit; text-align: start;
    }
    span { overflow-wrap: anywhere; }
    svg { flex: none; color: var(--color-accent-strong); }
    @media (max-width: 768px) { :host h1 { padding-inline-end: calc(44px + .5rem); } }
  `,
})
export class DateHeading {
  readonly selection = inject(DaySelection);
  readonly month = input(false);
  readonly opened = signal(false);
  private readonly language = inject(TranslateService).currentLang;
  private readonly lang = computed(() => this.language() || 'en');
  readonly action = computed(() => this.month() ? 'Rhythm.ChooseMonth' : 'Rhythm.ChooseDate');
  readonly label = computed(() => this.month()
    ? dateLabel(this.selection.date(), this.lang(), true)
    : new Intl.DateTimeFormat(this.lang(), { day: 'numeric', month: 'long' }).format(this.selection.date()));
  readonly accessibleDate = computed(() => this.month() ? this.label()
    : new Intl.DateTimeFormat(this.lang(), { dateStyle: 'full' }).format(this.selection.date()));
}
