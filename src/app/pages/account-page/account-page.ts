import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators, type AbstractControl, type ValidationErrors } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { AccountService, ExistingSessionRestoredError } from '../../core/account/account.service';
import { BootstrapPanel } from '../../shared/components/bootstrap-panel/bootstrap-panel';

function passwordLimits(register: boolean) {
  return (control: AbstractControl): ValidationErrors | null => {
    const value: unknown = control.value;
    if (typeof value !== 'string') return { passwordLimits: true };
    const length = [...value].length;
    return length > 128 || (register && length < 15) || new TextEncoder().encode(value).length > 512
      ? { passwordLimits: true } : null;
  };
}

@Component({
  selector: 'app-account-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, BootstrapPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './account-page.html',
  styleUrl: './account-page.scss',
})
export class AccountPage {
  private readonly forms = inject(FormBuilder);
  private readonly account = inject(AccountService);
  readonly registerMode = signal(false);
  readonly busy = signal(false);
  readonly message = signal('');
  readonly form = this.forms.nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', passwordLimits(false)],
  });

  toggleMode(): void {
    this.registerMode.update((mode) => !mode);
    this.form.controls.password.setValidators(passwordLimits(this.registerMode()));
    this.form.controls.password.updateValueAndValidity();
    this.message.set('');
  }
  async submit(): Promise<void> {
    if (this.busy() || this.form.invalid) { this.form.markAllAsTouched(); return; }
    this.busy.set(true); this.message.set('');
    try {
      if (this.registerMode()) {
        await this.account.register(this.form.getRawValue());
        this.toggleMode(); this.message.set('Account.Registered');
      } else {
        await this.account.login(this.form.getRawValue());
        this.message.set('Account.SignedIn');
      }
      this.form.controls.password.reset();
    } catch (error) {
      if (error instanceof ExistingSessionRestoredError) {
        this.form.controls.password.reset();
        this.message.set('Account.ExistingSessionRestored');
      } else this.message.set('Account.Error');
    }
    finally { this.busy.set(false); }
  }
}
