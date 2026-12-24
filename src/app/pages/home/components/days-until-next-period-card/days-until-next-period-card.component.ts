import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';

@Component({
  selector: 'app-days-until-next-period-card',
  imports: [TranslatePipe],
  templateUrl: './days-until-next-period-card.component.html',
  styleUrl: './days-until-next-period-card.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DaysUntilNextPeriodCardComponent {
  private readonly translate = inject(TranslateService);
  readonly daysUntilNextPeriod = input<number | null>(null);
  readonly cycleLength = input<number>(28);
  readonly daysLabelKey = computed(() => {
    const category = new Intl.PluralRules(this.translate.currentLang() || 'en').select(
      this.daysUntilNextPeriod() ?? 0,
    );
    return `ForecastDay.${category}`;
  });
}
