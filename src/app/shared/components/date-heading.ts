import { ChangeDetectionStrategy, Component, Injector, afterNextRender, computed, inject, input, signal } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { DaySelection } from '../../core/services/day-selection.service';

export function dateLabel(date: Date, lang: string, monthOnly = false): string {
  const value = new Intl.DateTimeFormat(lang, monthOnly
    ? { month: 'long', year: 'numeric' }
    : { weekday: 'long', month: 'long', day: 'numeric' }).format(date).replace(/ г\.$/, '');
  return value.charAt(0).toUpperCase() + value.slice(1);
}

@Component({
  selector: 'app-date-heading',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>
      <button #trigger type="button" (click)="open(date)"
        [attr.aria-label]="('Rhythm.ChooseDate' | translate) + ' · ' + label()">
        {{ label() }}
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="1.5" aria-hidden="true">
          <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 2v6M17 2v6M3 10h18M7 14h2m2 0h2m2 0h2M7 17h2"/>
        </svg>
      </button>
      <input #date type="date" [value]="selection.key()" min="0001-01-01" max="9999-12-31"
        [attr.aria-label]="'Rhythm.ChooseDate' | translate"
        [class.fallback]="fallback()" [tabIndex]="fallback() ? 0 : -1"
        (change)="select(date, trigger)" (keydown.escape)="closeFallback(trigger)"/>
    </h1>`,
  styles: `
    h1 { position: relative; flex-wrap: wrap; }
    button { overflow-wrap: anywhere; min-width: 0; font: inherit; letter-spacing: inherit; text-align: left; min-height: 2.75rem; }
    svg { color: var(--color-accent); margin-inline-start: .2em; vertical-align: middle; }
    input { position: absolute; width: 1px; opacity: 0; pointer-events: none; }
    input.fallback { position: static; opacity: 1; width: 100%; pointer-events: auto; }

  `,
})
export class DateHeading {
  readonly selection = inject(DaySelection);
  readonly month = input(false);
  readonly fallback = signal(false);
  private readonly injector = inject(Injector);
  private readonly language = inject(TranslateService).currentLang;
  readonly label = computed(() => dateLabel(this.selection.date(), this.language() || 'en', this.month()));

  open(field: HTMLInputElement): void {
    try {
      field.showPicker();
    } catch {
      this.fallback.set(true);
      afterNextRender(() => field.focus(), { injector: this.injector });
    }
  }

  select(field: HTMLInputElement, trigger: HTMLButtonElement): void {
    if (!this.selection.select(field.value)) {
      field.value = this.selection.key();
      return;
    }
    this.closeFallback(trigger);
  }

  closeFallback(trigger: HTMLButtonElement): void {
    if (!this.fallback()) return;
    this.fallback.set(false);
    trigger.focus();
  }
}
