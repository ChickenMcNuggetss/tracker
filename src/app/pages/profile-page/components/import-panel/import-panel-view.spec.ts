import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { defer, from } from 'rxjs';
import { mockTransactionDb as db } from '../../../../../../test-support/mock-transaction-db';
import { AccountService } from '../../../../core/account/account.service';
import { AccountBindingService } from '../../../../core/db/account-binding.service';
import { BackupService } from '../../../../core/db/backup.service';
import { ImportSnapshotService } from '../../../../core/db/import-snapshot.service';
import { AccountSyncService } from '../../../../core/sync/account-sync.service';
import { ImportExchangeService } from '../../../../core/sync/import-exchange.service';
import { ImportReviewService } from '../../../../core/sync/import-review.service';
import { ImportPanel } from './import-panel';
import { readFileSync } from 'node:fs';

vi.mock('../../../../core/db/tracker-db', async () => ({ db: (await import('../../../../../../test-support/mock-transaction-db')).mockTransactionDb }));
vi.mock('dexie', async () => ({ ...(await vi.importActual<typeof import('dexie')>('dexie')),
  liveQuery: (work: () => Promise<unknown>) => defer(() => from(work())) }));

describe('bootstrap in profile', () => {
  it('shows sync status and retry without an import form', async () => {
    db.reset();
    await db['accountBinding'].put({ id: 'binding', userId: 'user', workspaceId: 'workspace', installationId: 'install' });
    await db['serverSyncState'].put({ userId: 'user', workspaceId: 'workspace', installationId: 'install', bootstrapOrigin: 'empty-device', bootstrapState: 'completed' });
    await db['periodDays'].put({ dateKey: '2026-01-01' });
    const retry = vi.fn();
    TestBed.configureTestingModule({ imports: [ImportPanel], providers: [provideTranslateService({ lang: 'en', fallbackLang: 'en' }),
      { provide: AccountService, useValue: { session: signal({ user: { id: 'user', email: 'user@example.test' }, session: { installationId: 'install' } }) } },
      { provide: AccountSyncService, useValue: { status: signal('waiting'), retry } },
      { provide: AccountBindingService, useValue: {} }, { provide: BackupService, useValue: {} },
      { provide: ImportSnapshotService, useValue: {} }, { provide: ImportExchangeService, useValue: {} }, { provide: ImportReviewService, useValue: {} }] });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('en', { Bootstrap: { Complete: 'Account data ready' }, Import: { SyncStatus: { waiting: 'Waiting to sync' }, SyncRetry: 'Retry' } });
    await translate.use('en');
    const fixture = TestBed.createComponent(ImportPanel); fixture.detectChanges();
    await vi.waitFor(() => { fixture.detectChanges(); expect(fixture.nativeElement.textContent).toContain('Waiting to sync'); });
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    expect(button.textContent).toContain('Retry'); button.click(); expect(retry).toHaveBeenCalledOnce();
    fixture.destroy(); TestBed.resetTestingModule();
  });

  it.each(['en', 'ru'] as const)('shows both import candidates and returns focus to the result in %s', async language => {
    db.reset();
    await db['accountBinding'].put({ id: 'binding', userId: 'user', workspaceId: 'workspace', installationId: 'install' });
    await db['localImports'].put({ importId: 'import', workspaceId: 'workspace', userId: 'user', state: 'needs_review', progress: 1, count: 1 });
    await db['localImportItems'].put({ importId: 'import', itemId: 'item', mutationId: 'mutation', kind: 'cycleSettings', entityId: 'default', status: 'conflict',
      frozenMutation: { payload: { id: 'default', cycleLength: 28, periodLength: 5 } },
      serverResult: { mutationId: 'mutation', outcome: 'conflict', current: { kind: 'cycleSettings', entityId: 'default', revision: '2', deletedAt: null, payload: { id: 'default', cycleLength: 31, periodLength: 6 } } } });
    const choose = vi.fn().mockResolvedValue(undefined); const resume = vi.fn().mockResolvedValue(undefined);
    TestBed.configureTestingModule({ imports: [ImportPanel], providers: [provideTranslateService({ lang: language, fallbackLang: 'en' }),
      { provide: AccountService, useValue: { session: signal({ user: { id: 'user', email: 'user@example.test' }, session: { installationId: 'install' } }) } },
      { provide: AccountSyncService, useValue: { status: signal('review'), retry: vi.fn() } },
      { provide: AccountBindingService, useValue: {} }, { provide: BackupService, useValue: {} },
      { provide: ImportSnapshotService, useValue: {} }, { provide: ImportExchangeService, useValue: { resume } }, { provide: ImportReviewService, useValue: { choose } }] });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation(language, JSON.parse(readFileSync(`public/assets/i18n/${language}.json`, 'utf8')));
    await translate.use(language);
    const fixture = TestBed.createComponent(ImportPanel); document.body.appendChild(fixture.nativeElement); fixture.detectChanges();
    await vi.waitFor(() => { fixture.detectChanges(); expect(fixture.nativeElement.querySelectorAll('h4').length).toBe(2); });
    const root: HTMLElement = fixture.nativeElement;
    expect(root.textContent).toContain(language === 'en' ? 'Original local snapshot' : 'Исходный локальный снимок');
    expect(root.textContent).toContain('28'); expect(root.textContent).toContain('31');
    const checkbox = root.querySelector<HTMLInputElement>('input[type=checkbox]')!; checkbox.click(); fixture.detectChanges();
    const choice = Array.from(root.querySelectorAll('button')).find(button => button.textContent?.includes(language === 'en' ? "Keep this device's version" : 'Сохранить версию устройства'))!;
    expect(choice.disabled).toBe(false); choice.focus(); choice.click();
    await vi.waitFor(() => { fixture.detectChanges(); expect(resume).toHaveBeenCalledOnce(); });
    expect(choose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(root.querySelector('[role=status]'));
    fixture.destroy(); fixture.nativeElement.remove(); TestBed.resetTestingModule();
  });
});
