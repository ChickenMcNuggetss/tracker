import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { CycleTimeline } from '../../core/services/cycle-timeline.service';
import { DaySelection } from '../../core/services/day-selection.service';

@Component({
  selector: 'app-period-action',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <button type="button" class="primary" [class.quiet]="quiet()" [disabled]="timeline.saving() || !timeline.ready()"
      (click)="selection.future() ? selection.goToday() : timeline.toggle()">
      @if (!selection.future()) {
        <svg aria-hidden="true" width="18" height="20" viewBox="0 0 20 24" fill="none" stroke="currentColor" stroke-width="1.8">
          <path d="M10 2Q3 11 3 15a7 7 0 0 0 14 0Q17 11 10 2Z"/>
        </svg>
      }
      {{ (timeline.saving() ? 'CalendarSaving' : label()) | translate }}
    </button>
    @if (timeline.error() === 'write') {
      <p role="alert">
        {{ 'Rhythm.WriteError' | translate }}
        @if (timeline.failedDay(); as day) {
          <button type="button" [disabled]="timeline.saving()" (click)="timeline.retryWrite()">
            {{ 'Rhythm.Retry' | translate }} ({{ day }})
          </button>
        }
      </p>
    }
    @if (timeline.forecastPending()) {
      <p role="status">
        {{ (timeline.error() === 'prediction' ? 'Rhythm.ForecastError' : 'Rhythm.ForecastPending') | translate }}
        <button type="button" [disabled]="timeline.saving()" (click)="timeline.retryPrediction()">{{ 'PeriodHistory.RetryPrediction' | translate }}</button>
      </p>
    }`,
  styles: `
    :host { display: block; min-width: 0; overflow-wrap: anywhere; }
    button.quiet {
      color: var(--color-accent-strong); background: transparent;
      border: 1px solid color-mix(in srgb, currentColor 75%, transparent);
      font-size: var(--action-size); gap: .35rem; padding: .5rem .35rem; min-height: 2.875rem;
    }
    .quiet svg { display: var(--action-icon, block); flex: none; }
    p button { min-height: 2.75rem; text-decoration: underline; }
  `,
})
export class PeriodAction {
  readonly quiet = input(false);
  readonly selection = inject(DaySelection);
  readonly timeline = inject(CycleTimeline);
  readonly label = computed(() => {
    if (this.selection.future()) return 'Rhythm.Back';
    if (this.timeline.marked()) return 'Rhythm.Unmark';
    return this.selection.key() === this.selection.today() ? 'Rhythm.Start' : 'Rhythm.Mark';
  });
}
