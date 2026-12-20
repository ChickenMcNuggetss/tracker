import { TestBed } from '@angular/core/testing';
import { FormBuilder } from '@angular/forms';
import { AccountService, ExistingSessionRestoredError } from '../../core/account/account.service';
import { AccountPage } from './account-page';

describe('AccountPage password validation', () => {
  const account = { login: vi.fn(), register: vi.fn() };
  let page: AccountPage;

  beforeEach(() => {
    account.login.mockReset().mockResolvedValue(undefined);
    account.register.mockReset().mockResolvedValue(undefined);
    TestBed.configureTestingModule({ providers: [FormBuilder, { provide: AccountService, useValue: account }] });
    page = TestBed.runInInjectionContext(() => new AccountPage());
    page.form.controls.email.setValue('test@example.test');
  });
  afterEach(() => TestBed.resetTestingModule());

  it.each([
    ['', true], ['a'.repeat(14), true], ['a'.repeat(15), true], ['a'.repeat(128), true],
    ['a'.repeat(129), false], ['😀'.repeat(65), true], ['😀'.repeat(128), true],
    ['😀'.repeat(129), false],
  ])('checks login password with %s as server does', (password, valid) => {
    page.form.controls.password.setValue(password);
    expect(page.form.controls.password.valid).toBe(valid);
  });

  it.each([
    ['', false], ['a'.repeat(14), false], ['a'.repeat(15), true], ['a'.repeat(128), true],
    ['a'.repeat(129), false], ['😀'.repeat(14), false], ['😀'.repeat(15), true],
    ['😀'.repeat(65), true], ['😀'.repeat(128), true], ['😀'.repeat(129), false],
  ])('checks registration password with %s as server does', (password, valid) => {
    page.toggleMode();
    page.form.controls.password.setValue(password);
    expect(page.form.controls.password.valid).toBe(valid);
  });

  it('submits 65 emoji unchanged and rechecks when modes change', async () => {
    const password = '😀'.repeat(65);
    page.toggleMode();
    page.form.controls.password.setValue(password);
    await page.submit();
    expect(account.register).toHaveBeenCalledWith({ email: 'test@example.test', password });
    expect(page.registerMode()).toBe(false);
    page.form.controls.password.setValue('short');
    expect(page.form.valid).toBe(true);
    page.toggleMode();
    expect(page.form.valid).toBe(false);
    page.toggleMode();
    await page.submit();
    expect(account.login).toHaveBeenCalledWith({ email: 'test@example.test', password: 'short' });
  });

  it('explains that restored credentials were not checked and clears the password', async () => {
    account.login.mockRejectedValueOnce(new ExistingSessionRestoredError());
    page.form.controls.password.setValue('unverified');
    await page.submit();
    expect(page.message()).toBe('Account.ExistingSessionRestored');
    expect(page.form.controls.password.value).toBe('');
  });
});
