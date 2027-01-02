import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, output } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors } from '@angular/forms';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { CycleSettingsService, type CycleSettingsValue } from '../../../../core/services/cycle-settings.service';

function positiveSafeInteger(control: AbstractControl): ValidationErrors | null {
  const value = Number(control.value);
  return Number.isSafeInteger(value) && value > 0 ? null : { positiveSafeInteger: true };
}

function periodWithinCycle(control: AbstractControl): ValidationErrors | null {
  const cycle = control.get('cycleLength');
  const period = control.get('periodLength');
  if (!cycle || !period || cycle.invalid || period.invalid) return null;
  return Number(period.value) > Number(cycle.value) ? { periodExceedsCycle: true } : null;
}

@Component({
  selector: 'app-onboarding',
  imports: [ReactiveFormsModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './onboarding.html',
  styleUrl: './onboarding.scss',
})
export class OnboardingComponent {
  private readonly document = inject(DOCUMENT);
  private readonly cycleSettings = inject(CycleSettingsService);
  private readonly formBuilder = inject(FormBuilder);
  private readonly translate = inject(TranslateService);
  private readonly initial = this.cycleSettings.resolvedSettings();
  readonly back = output<void>();
  readonly continued = output<CycleSettingsValue>();
  readonly form = this.formBuilder.group({
    cycleLength: this.formBuilder.nonNullable.control(String(this.initial.cycleLength), {
      validators: [positiveSafeInteger],
    }),
    periodLength: this.formBuilder.nonNullable.control(String(this.initial.periodLength), {
      validators: [positiveSafeInteger],
    }),
  }, { validators: periodWithinCycle });
  readonly values = toSignal(this.form.valueChanges, { initialValue: this.form.getRawValue() });

  dayLabel(value: string | undefined): string {
    const category = new Intl.PluralRules(this.translate.currentLang() || 'en').select(Number(value) || 0);
    return `ForecastDay.${category}`;
  }

  adjust(field: 'cycleLength' | 'periodLength', delta: number): void {
    const control = this.form.controls[field];
    const current = Number(control.value);
    control.setValue(String(Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, (Number.isSafeInteger(current) && current > 0 ? current : 1) + delta))));
    control.markAsTouched();
  }

  focusNext(event: Event, isCycle: boolean): void {
    if (!isCycle) return;
    event.preventDefault();
    this.document.getElementById('periodLength')?.focus();
  }

  continue(): void {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const values = this.form.getRawValue();
    this.continued.emit({ cycleLength: Number(values.cycleLength), periodLength: Number(values.periodLength) });
  }
}
