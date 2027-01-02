import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { SelectComponent } from '../../../../shared/components/select/select.component';
import { SelectOption } from '../../../../shared/components/select-option/select-option';
import { ProfileSettings } from '../../../../core/services/profile-settings';
import { ThemeService } from '../../../../core/services/theme.service';
import { CycleSettingsService } from '../../../../core/services/cycle-settings.service';
import { RouterLink } from '@angular/router';
import { AccountConfirmationChangedError, AccountService } from '../../../../core/account/account.service';

import { CycleDial } from '../../../../shared/components/cycle-dial/cycle-dial';
import { FontPreference } from '../../../../core/services/font-preference.service';
import { CycleTimeline } from '../../../../core/services/cycle-timeline.service';

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;

@Component({
  selector: 'app-profile',
  imports: [CycleDial, ReactiveFormsModule, SelectComponent, TranslatePipe, SelectOption, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile.html',
  styleUrl: './profile.scss',
})
export class ProfileComponent {
  readonly fonts = inject(FontPreference);
  readonly timeline = inject(CycleTimeline);
  readonly fields = [
    { name: 'cycleLength', label: 'CycleLength' },
    { name: 'periodLength', label: 'PeriodLength' },
  ] as const;
  readonly feedback = signal('');
  readonly themeService = inject(ThemeService);
  private readonly formBuilder = inject(FormBuilder);
  private readonly cycleSettingsService = inject(CycleSettingsService);
  translationService = inject(TranslateService);
  private readonly profileSettingsService = inject(ProfileSettings);

  readonly selectedLanguage = computed(
    () => this.profileSettingsService.entry()?.language ?? this.translationService.currentLang(),
  );
  readonly selectedTheme = this.themeService.theme;
  readonly isSaving = signal(false);
  readonly account = inject(AccountService);
  readonly accountMessage = signal('');
  readonly deleting = signal(false);
  readonly accountBusy = signal(false);
  readonly deleteForm = this.formBuilder.nonNullable.group({ password: ['', Validators.required] });
  private confirmedDeleteSession: ReturnType<AccountService['session']> = null;

  toggleDelete(): void {
    this.deleting.update((value) => !value);
    this.confirmedDeleteSession = this.deleting() ? this.account.session() : null;
    this.deleteForm.reset();
  }

  async signOut(): Promise<void> {
    this.accountBusy.set(true);
    try { await this.account.logout(); this.accountMessage.set('Account.SignedOut'); }
    catch { this.accountMessage.set(this.account.pendingLogout() ? 'Account.LogoutPending' : 'Account.Error'); }
    finally { this.accountBusy.set(false); }
  }

  async deleteAccount(): Promise<void> {
    if (this.deleteForm.invalid || this.accountBusy()) { this.deleteForm.markAllAsTouched(); return; }
    if (!this.confirmedDeleteSession || this.confirmedDeleteSession !== this.account.session()) {
      this.deleteForm.reset(); this.deleting.set(false); this.accountMessage.set('Account.ConfirmationChanged');
      return;
    }
    this.accountBusy.set(true);
    try {
      await this.account.deleteAccount(this.deleteForm.getRawValue().password);
      this.deleteForm.reset(); this.deleting.set(false); this.accountMessage.set('Account.DeleteDone');
    } catch (error) {
      if (error instanceof AccountConfirmationChangedError) {
        this.deleteForm.reset(); this.deleting.set(false); this.accountMessage.set('Account.ConfirmationChanged');
      } else this.accountMessage.set('Account.Error');
    }
    finally { this.accountBusy.set(false); }
  }

  readonly form = this.formBuilder.group({
    cycleLength: this.formBuilder.nonNullable.control('', {
      validators: [Validators.required, Validators.pattern(POSITIVE_INTEGER_PATTERN)],
    }),
    periodLength: this.formBuilder.nonNullable.control('', {
      validators: [Validators.required, Validators.pattern(POSITIVE_INTEGER_PATTERN)],
    }),
  });

  private readonly syncFormWithSettings = effect(() => {
    const settings = this.cycleSettingsService.resolvedSettings();
    this.form.patchValue(
      {
        cycleLength: String(settings.cycleLength),
        periodLength: String(settings.periodLength),
      },
      { emitEvent: false },
    );
  });

  step(field: 'cycleLength' | 'periodLength', delta: number): void {
    const control = this.form.controls[field];
    const value = Number(control.value);
    control.setValue(String(Math.max(1, (Number.isInteger(value) ? value : 0) + delta)));
    control.markAsDirty();
    control.markAsTouched();
    this.feedback.set('');
  }

  async save(): Promise<void> {
    if (this.form.invalid || this.isSaving()) {
      this.form.markAllAsTouched();
      return;
    }

    const values = this.form.getRawValue();
    this.isSaving.set(true);

    try {
      await this.cycleSettingsService.saveCycleSettings({
        cycleLength: Number(values.cycleLength),
        periodLength: Number(values.periodLength),
      });
      this.form.markAsPristine();
      this.feedback.set('Rhythm.Saved');
    } catch {
      this.feedback.set('Rhythm.WriteError');
    } finally {
      this.isSaving.set(false);
    }
  }

  toggleTheme(): void {
    void this.themeService.toggle();
  }

  switchLanguage(lang: string) {
    this.translationService.use(lang);
    this.profileSettingsService.saveProfileSettings(lang, this.selectedTheme());
  }
}
