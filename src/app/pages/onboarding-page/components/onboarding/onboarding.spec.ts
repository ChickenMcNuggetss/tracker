import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  provideTranslateLoader,
  provideTranslateService,
  TranslateLoader,
} from '@ngx-translate/core';
import { of } from 'rxjs';
import { CycleSettingsService } from '../../../../core/services/cycle-settings.service';
import { OnboardingComponent } from './onboarding';

class TestTranslateLoader extends TranslateLoader {
  override getTranslation() {
    return of({
      OnboardingWelcome: 'Welcome',
      OnboardingTitle: "Let's set up your cycle",
      OnboardingDescription: 'Answer these two questions to personalize your dashboard',
      OnboardingCycleLengthQuestion: 'What is your average cycle length?',
      OnboardingPeriodLengthQuestion: 'What is your average period length?',
      OnboardingContinue: 'Continue',
      OnboardingFormError: 'Enter a whole number greater than zero',
    });
  }
}

describe('OnboardingComponent', () => {

  beforeEach(async () => {

    await TestBed.configureTestingModule({
      imports: [OnboardingComponent],
      providers: [
        provideTranslateService({
          loader: provideTranslateLoader(() => new TestTranslateLoader()),
          fallbackLang: 'en',
          lang: 'en',
        }),
        { provide: CycleSettingsService, useValue: { resolvedSettings: () => ({ cycleLength: 28, periodLength: 5 }) } },
      ],
    }).compileComponents();
  });

  it('collects cycle and period length', () => {
    const fixture = TestBed.createComponent(OnboardingComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('#cycleLength')).not.toBeNull();
    expect(element.querySelector('#periodLength')).not.toBeNull();
    expect(element.querySelectorAll('input')).toHaveLength(2);
  });

  it('prevents a period longer than the cycle and keeps the entered values', async () => {
    const fixture = TestBed.createComponent(OnboardingComponent);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component.form.controls.cycleLength.setValue('4');
    component.form.controls.cycleLength.markAsTouched();
    fixture.detectChanges();

    expect(component.form.hasError('periodExceedsCycle')).toBe(true);
    expect(fixture.nativeElement.querySelector('#periodLength-error')).not.toBeNull();
    const continued = vi.fn();
    component.continued.subscribe(continued);
    component.continue();
    expect(continued).not.toHaveBeenCalled();
    expect(component.form.getRawValue()).toEqual({ cycleLength: '4', periodLength: '5' });
  });

  it('applies the storage limit for safe integers', () => {
    const fixture = TestBed.createComponent(OnboardingComponent);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    const control = component.form.controls.cycleLength;
    control.setValue(String(Number.MAX_SAFE_INTEGER + 1));
    expect(control.hasError('positiveSafeInteger')).toBe(true);
    control.setValue(String(Number.MAX_SAFE_INTEGER));
    component.adjust('cycleLength', 1);
    expect(control.value).toBe(String(Number.MAX_SAFE_INTEGER));
    expect(control.valid).toBe(true);
  });

  it('passes valid settings to the next step without saving', () => {
    const fixture = TestBed.createComponent(OnboardingComponent);
    fixture.detectChanges();
    const inputs = fixture.debugElement.queryAll(By.css('input'));

    for (const [input, value] of [[inputs[0], '30'], [inputs[1], '6']] as const) {
      input.nativeElement.value = value;
      input.nativeElement.dispatchEvent(new Event('input'));
    }

    const continued = vi.fn();
    fixture.componentInstance.continued.subscribe(continued);
    fixture.componentInstance.continue();

    expect(continued).toHaveBeenCalledWith({ cycleLength: 30, periodLength: 6 });
  });
});
