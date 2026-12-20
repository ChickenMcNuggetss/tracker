import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { AccountService } from '../../core/account/account.service';
import { BootstrapPanel } from '../../shared/components/bootstrap-panel/bootstrap-panel';
import { AccountPage } from './account-page';

@Component({ selector: 'app-bootstrap-panel', template: '' })
class BootstrapStub {}

describe('account validation messages', () => {
  beforeEach(async () => {
    TestBed.configureTestingModule({ imports: [AccountPage], providers: [provideRouter([]), provideTranslateService({ lang: 'en', fallbackLang: 'en' }),
      { provide: AccountService, useValue: { login: vi.fn(), register: vi.fn(), session: signal(null) } }] });
    TestBed.overrideComponent(AccountPage, { remove: { imports: [BootstrapPanel] }, add: { imports: [BootstrapStub] } });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('en', { Account: { EmailRequired: 'Enter your email address.', EmailInvalid: 'Enter a valid email address.',
      RegisterPasswordInvalid: 'Invalid registration password.', LoginPasswordInvalid: 'Invalid login password.' } });
    await translate.use('en');
  });
  afterEach(() => TestBed.resetTestingModule());

  it('links visible field errors to each invalid control after submit', async () => {
    const fixture = TestBed.createComponent(AccountPage);
    fixture.componentInstance.toggleMode();
    await fixture.componentInstance.submit(); fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const email = root.querySelector<HTMLInputElement>('#account-email')!;
    const password = root.querySelector<HTMLInputElement>('#account-password')!;
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(email.getAttribute('aria-describedby')).toBe('account-email-error');
    expect(root.querySelector('#account-email-error')?.textContent).toContain('Enter your email address.');
    expect(password.getAttribute('aria-describedby')).toBe('password-help account-password-error');
    expect(root.querySelector('#account-password-error')?.textContent).toContain('Invalid registration password.');
    email.value = 'bad'; email.dispatchEvent(new Event('input', { bubbles: true })); fixture.detectChanges();
    expect(root.querySelector('#account-email-error')?.textContent).toContain('Enter a valid email address.');
    email.value = 'a@example.test'; email.dispatchEvent(new Event('input', { bubbles: true }));
    password.value = '😀'.repeat(65); password.dispatchEvent(new Event('input', { bubbles: true })); fixture.detectChanges();
    expect(root.querySelector('#account-email-error')).toBeNull();
    expect(root.querySelector('#account-password-error')).toBeNull();
    expect(password.getAttribute('aria-describedby')).toBe('password-help');
  });
});
