import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import type { CycleLogRecord, FlowIntensity, MoodKey } from '../../../../core/db/tracker-db';
import type { CyclePosition } from '../../../../core/services/cycle-timeline.service';
import { fromDateKey } from '../../../../shared/utils/fromDateKey';
import { CycleDial } from '../../../../shared/components/cycle-dial/cycle-dial';
import { dateLabel } from '../../../../shared/components/date-heading';

@Component({
  selector: 'app-day-details',
  imports: [TranslatePipe, CycleDial],
  templateUrl: './day-details.component.html',
  styleUrl: './day-details.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DayDetailsComponent {
  private readonly language = inject(TranslateService).currentLang;
  readonly dateKey = input.required<string>();
  readonly position = input<CyclePosition | null>(null);
  readonly entry = input<CycleLogRecord | null>(null);
  readonly isPeriod = input(false);
  readonly isOvulation = input(false);
  readonly predicted = input(false);
  readonly editRequested = output<void>();
  readonly date = computed(() => dateLabel(fromDateKey(this.dateKey()), this.language() || 'en'));
  readonly flow: Record<FlowIntensity, string> = { none: 'None', light: 'Light', medium: 'Medium', heavy: 'Heavy' };
  readonly mood: Record<MoodKey, string> = {
    happy: 'Happy', calm: 'CalmFocused', sensitive: 'Sensitive', low: 'LowEnergy', irritated: 'Irritated',
  };
  readonly symptoms = computed(() => this.entry()?.symptoms.map(key => key.charAt(0).toUpperCase() + key.slice(1)));
}
