import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { mockTransactionDb as db } from '../../../../../../test-support/mock-transaction-db';
import { AccountService } from '../../../../core/account/account.service';
import { ConflictResolutionService } from '../../../../core/sync/conflict-resolution.service';
import { ConflictPanel } from './conflict-panel';

vi.mock('../../../../core/db/tracker-db', async () => ({ db: (await import('../../../../../../test-support/mock-transaction-db')).mockTransactionDb }));
vi.mock('dexie', async () => {
  const actual = await vi.importActual<typeof import('dexie')>('dexie');
  const { merge, of, fromEvent, from, switchMap } = await import('rxjs');
  return { ...actual, liveQuery: (work: () => Promise<unknown>) => merge(of(null), fromEvent(window, 'test-db-change')).pipe(switchMap(() => from(work()))) };
});

describe('conflict panel focus', () => {
  const resolve = vi.fn();
  beforeEach(async () => {
    db.reset(); resolve.mockReset();
    await db['accountBinding'].put({ id: 'binding', userId: 'user', workspaceId: 'workspace', installationId: 'install', transportMode: 'https', pendingLogout: false });
    for (const id of ['2026-01-01', '2026-01-02']) {
      await db['serverOutbox'].put({ mutationId: id, importId: null });
      await db['serverConflicts'].put({ conflictId: id, userId: 'user', workspaceId: 'workspace', mutationId: id, kind: 'periodDay', entityId: id,
        status: 'unresolved', serverRevision: '1', localCandidate: { dateKey: id }, serverCandidate: null, serverDeletedAt: '2026-01-01T00:00:00Z' });
    }
    resolve.mockImplementation(async (conflict: { conflictId: string }) => {
      const current = await db['serverConflicts'].get(conflict.conflictId);
      await db['serverConflicts'].put({ ...current, status: 'resolved' });
      window.dispatchEvent(new Event('test-db-change'));
    });
    TestBed.configureTestingModule({ imports: [ConflictPanel], providers: [provideTranslateService({ lang: 'en', fallbackLang: 'en' }),
      { provide: AccountService, useValue: { session: signal({ user: { id: 'user' }, session: { installationId: 'install' } }) } },
      { provide: ConflictResolutionService, useValue: { resolve } }] });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('en', { Conflict: { Title: 'Conflicts', Local: 'Device', Server: 'Account', Deleted: 'Deleted',
      UseLocal: 'Keep device', UseServer: 'Keep account', Saved: 'Choice saved', Kind: { periodDay: 'Period day' } }, Date: 'Date' });
    await translate.use('en');
  });
  afterEach(() => TestBed.resetTestingModule());

  it('moves focus to the next conflict and then the persistent result after both choices', async () => {
    const fixture = TestBed.createComponent(ConflictPanel);
    document.body.appendChild(fixture.nativeElement);
    fixture.autoDetectChanges();
    await vi.waitFor(() => expect(fixture.nativeElement.querySelectorAll('article').length).toBe(2));
    const first: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    first.focus(); expect(document.activeElement).toBe(first); first.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('article').length).toBe(1);
      expect(document.activeElement).toBe(fixture.nativeElement.querySelector('article h3'));
    });
    const last: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    last.focus(); last.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('article').length).toBe(0);
      expect(document.activeElement).toBe(fixture.nativeElement.querySelector('[role=status]'));
      expect(fixture.nativeElement.querySelector('[role=status]').textContent).toContain('Choice saved');
    });
    expect(resolve).toHaveBeenCalledTimes(2);
    fixture.destroy(); fixture.nativeElement.remove();
  });
});
