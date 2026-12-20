import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { SelectComponent } from '../../../../shared/components/select/select.component';
import { SelectOption } from '../../../../shared/components/select-option/select-option';
import { ProfileSettings } from '../../../../core/services/profile-settings';
import type { ThemeMode } from '../../../../core/db/tracker-db';
import { CycleSettingsService } from '../../../../core/services/cycle-settings.service';
import { RouterLink } from '@angular/router';
import { AccountConfirmationChangedError, AccountService } from '../../../../core/account/account.service';

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;

@Component({
  selector: 'app-profile',
  imports: [ReactiveFormsModule, SelectComponent, TranslatePipe, SelectOption, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile.html',
  styleUrl: './profile.scss',
})
export class ProfileComponent {
  private readonly document = inject(DOCUMENT);
  private readonly formBuilder = inject(FormBuilder);
  private readonly cycleSettingsService = inject(CycleSettingsService);
  translationService = inject(TranslateService);
  private readonly profileSettingsService = inject(ProfileSettings);

  readonly selectedLanguage = computed(
    () => this.profileSettingsService.entry()?.language ?? this.translationService.currentLang(),
  );
  readonly selectedTheme = computed(() => this.profileSettingsService.entry()?.theme ?? 'dark');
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
    } finally {
      this.isSaving.set(false);
    }
  }

  private applyTheme(theme: ThemeMode): void {
    this.document.body.dataset['theme'] = theme;
    this.document.body.classList.toggle('theme-dark', theme === 'dark');
    this.document.body.classList.toggle('theme-light', theme === 'light');
  }

  toggleTheme(): void {
    const nextTheme: ThemeMode = this.selectedTheme() === 'dark' ? 'light' : 'dark';

    this.applyTheme(nextTheme);
    this.profileSettingsService.saveProfileSettings(
      this.translationService.currentLang() ?? 'en',
      nextTheme,
    );
  }

  switchLanguage(lang: string) {
    this.translationService.use(lang);
    this.profileSettingsService.saveProfileSettings(lang, this.selectedTheme());
  }
}
