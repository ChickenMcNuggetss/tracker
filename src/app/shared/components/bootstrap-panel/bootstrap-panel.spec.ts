import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { defer, from } from 'rxjs';
import { mockTransactionDb as db } from '../../../../../test-support/mock-transaction-db';
import { AccountService } from '../../../core/account/account.service';
import { AccountSyncService } from '../../../core/sync/account-sync.service';
import { BootstrapPanel } from './bootstrap-panel';

vi.mock('../../../core/db/tracker-db', async () => ({ db: (await import('../../../../../test-support/mock-transaction-db')).mockTransactionDb }));
vi.mock('dexie', async () => {
  const actual = await vi.importActual<typeof import('dexie')>('dexie');
  return { ...actual, liveQuery: (work: () => Promise<unknown>) => defer(() => from(work())) };
});
const session = { user: { id: 'user' }, session: { installationId: 'installation' } };
describe('bootstrap panel', () => {
  const account = { session: signal<typeof session | null>(session) };
  const sync = { status: signal('local'), beginBootstrap: vi.fn(), retry: vi.fn() };
  beforeEach(async () => {
    db.reset(); await db['accountBinding'].put({ id: 'binding', userId: null, workspaceId: 'workspace', installationId: 'installation' });
    account.session.set(session); sync.beginBootstrap.mockReset().mockResolvedValue(undefined);
    TestBed.configureTestingModule({ providers: [{ provide: AccountService, useValue: account }, { provide: AccountSyncService, useValue: sync }, { provide: Router, useValue: { navigateByUrl: vi.fn() } }] });
  });
  afterEach(() => TestBed.resetTestingModule());
  it('requires confirmation that old tabs are closed before starting', async () => {
    const panel = TestBed.runInInjectionContext(() => new BootstrapPanel());
    await vi.waitFor(() => expect(panel.view()?.mode).toBe('available'));
    await panel.begin(); expect(sync.beginBootstrap).not.toHaveBeenCalled();
    panel.oldTabs.setValue(true); await panel.begin(); expect(sync.beginBootstrap).toHaveBeenCalledWith(true);
  });
  it('shows existing local records instead of offering bootstrap', async () => {
    await db['cycleSettings'].put({ id: 'default', cycleLength: 28, periodLength: 5 });
    const panel = TestBed.runInInjectionContext(() => new BootstrapPanel());
    await vi.waitFor(() => expect(panel.view()?.mode).toBe('local-data'));
    expect(sync.beginBootstrap).not.toHaveBeenCalled();
  });
});
