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
        [attr.aria-label]="('Rhythm.ChooseDate' | translate) + ' · ' + label()">
        {{ label() }}
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="1.5" aria-hidden="true">
          <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 2v6M17 2v6M3 10h18M7 14h2m2 0h2m2 0h2M7 17h2"/>
        </svg>
      </button>
    </h1>
    @if (opened()) {
      <app-date-picker (dismissed)="opened.set(false); trigger.focus()" />
    }`,
  styles: `
    h1 { position: relative; flex-wrap: wrap; }
    button { overflow-wrap: anywhere; min-width: 0; font: inherit; letter-spacing: inherit; text-align: left; min-height: 2.75rem; }
    svg { color: var(--color-accent); margin-inline-start: .2em; vertical-align: middle; }
  `,
})
export class DateHeading {
  readonly selection = inject(DaySelection);
  readonly month = input(false);
  readonly opened = signal(false);
  private readonly language = inject(TranslateService).currentLang;
  readonly label = computed(() => dateLabel(this.selection.date(), this.language() || 'en', this.month()));
}
