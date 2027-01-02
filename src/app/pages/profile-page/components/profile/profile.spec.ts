import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import {
  TranslateLoader,
  provideTranslateLoader,
  provideTranslateService,
} from '@ngx-translate/core';
import { ProfileSettings } from '../../../../core/services/profile-settings';
import { CycleSettingsService } from '../../../../core/services/cycle-settings.service';
import { CycleTimeline } from '../../../../core/services/cycle-timeline.service';
import { ProfileComponent } from './profile';
import { AccountConfirmationChangedError, AccountService } from '../../../../core/account/account.service';

class TestTranslateLoader extends TranslateLoader {
  override getTranslation() {
    return of({
      Profile: 'Profile',
      LanguageSettings: 'Language settings',
      ThemeSettings: 'Theme settings',
      CycleSettings: 'Cycle settings',
      CycleSettingsDescription: 'Set your cycle length and period length',
      CycleLength: 'Cycle length',
      PeriodLength: 'Period length',
      CycleLengthHelp: 'Whole number of days in your cycle',
      PeriodLengthHelp: 'Whole number of days you expect your period to last',
      SaveSettings: 'Save settings',
    });
  }
}

describe('ProfileComponent', () => {
  const entry = signal({
    id: 'default' as const,
    language: 'en',
    theme: 'dark' as const,
    updatedAt: '2026-10-17T00:00:00.000Z',
  });
  const saveProfileSettings = vi.fn().mockResolvedValue(undefined);
  const saveCycleSettings = vi.fn().mockResolvedValue(undefined);
  const resolvedSettings = signal({ cycleLength: 30, periodLength: 6 });
  const accountSession = signal<{ user: { id: string; email: string } } | null>(null);
  const deleteAccount = vi.fn();
  const missingPeriods = signal(2);

  beforeEach(async () => {
    saveProfileSettings.mockClear();
    saveCycleSettings.mockClear();
    accountSession.set(null);
    missingPeriods.set(2);
    deleteAccount.mockReset();
    await TestBed.configureTestingModule({
      imports: [ProfileComponent],
      providers: [
        provideRouter([]),
        { provide: CycleTimeline, useValue: { ready: signal(true), missingPeriods } },
        { provide: AccountService, useValue: { session: accountSession, deleteAccount } },
        provideTranslateService({
          loader: provideTranslateLoader(() => new TestTranslateLoader()),
          fallbackLang: 'en',
          lang: 'en',
        }),
        { provide: ProfileSettings, useValue: { entry, saveProfileSettings } },
        {
          provide: CycleSettingsService,
          useValue: { resolvedSettings, saveCycleSettings },
        },
      ],
    }).compileComponents();
  });

  it('renders cycle, language, and theme settings', () => {
    const fixture = TestBed.createComponent(ProfileComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('#profile-title')?.textContent).toContain('Profile');
    expect(element.textContent).toContain('Language settings');
    expect(element.textContent).toContain('Theme settings');
    expect(element.textContent).toContain('Cycle length');
    expect(element.textContent).toContain('Period length');
  });

  it('offers history entry only while fewer than three periods are recorded', () => {
    const fixture = TestBed.createComponent(ProfileComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('a[href="/profile/history"]')).not.toBeNull();
    missingPeriods.set(0);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('a[href="/profile/history"]')).toBeNull();
  });

  it('allows more than 99 days and persists only on submit', async () => {
    const fixture = TestBed.createComponent(ProfileComponent);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component.form.controls.cycleLength.setValue('99');
    component.step('cycleLength', 1);
    expect(component.form.controls.cycleLength.value).toBe('100');
    expect(saveCycleSettings).not.toHaveBeenCalled();
    await component.save();
    expect(saveCycleSettings).toHaveBeenCalledWith({ cycleLength: 100, periodLength: 6 });
  });

  it('loads and saves cycle settings', async () => {
    const fixture = TestBed.createComponent(ProfileComponent);
    fixture.detectChanges();
    const inputs = fixture.debugElement.queryAll(By.css('input'));

    expect(inputs[0].nativeElement.value).toBe('30');
    expect(inputs[1].nativeElement.value).toBe('6');

    for (const [input, value] of [[inputs[0], '32'], [inputs[1], '7']] as const) {
      input.nativeElement.value = value;
      input.nativeElement.dispatchEvent(new Event('input'));
    }

    await fixture.componentInstance.save();

    expect(saveCycleSettings).toHaveBeenCalledWith({ cycleLength: 32, periodLength: 7 });
  });

  it('persists a theme change as a local profile preference', () => {
    const fixture = TestBed.createComponent(ProfileComponent);
    fixture.detectChanges();

    fixture.componentInstance.toggleTheme();

    expect(saveProfileSettings).toHaveBeenCalledWith('en', 'light');
  });

  it('requires new confirmation when the displayed session changes after opening deletion', async () => {
    const fixture = TestBed.createComponent(ProfileComponent);
    accountSession.set({ user: { id: 'account-a', email: 'a@example.test' } });
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component.toggleDelete();
    component.deleteForm.controls.password.setValue('same password');
    accountSession.set({ user: { id: 'account-b', email: 'b@example.test' } });
    await component.deleteAccount();
    expect(deleteAccount).not.toHaveBeenCalled();
    expect(component.deleting()).toBe(false);
    expect(component.deleteForm.controls.password.value).toBe('');
    expect(component.accountMessage()).toBe('Account.ConfirmationChanged');
  });

  it('clears the password and closes deletion when the service detects a changed account', async () => {
    const fixture = TestBed.createComponent(ProfileComponent);
    accountSession.set({ user: { id: 'account-a', email: 'a@example.test' } });
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component.toggleDelete();
    component.deleteForm.controls.password.setValue('same password');
    deleteAccount.mockRejectedValueOnce(new AccountConfirmationChangedError());
    await component.deleteAccount();
    expect(component.deleting()).toBe(false);
    expect(component.deleteForm.controls.password.value).toBe('');
    expect(component.accountMessage()).toBe('Account.ConfirmationChanged');
  });
});
