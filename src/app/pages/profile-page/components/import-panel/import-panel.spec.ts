import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { FormBuilder } from '@angular/forms';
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

vi.mock('../../../../core/db/tracker-db', async () => ({ db: (await import('../../../../../../test-support/mock-transaction-db')).mockTransactionDb }));
vi.mock('dexie', async () => {
  const actual = await vi.importActual<typeof import('dexie')>('dexie');
  return { ...actual, liveQuery: (work: () => Promise<unknown>) => defer(() => from(work())) };
});
const session = { user: { id: 'a', email: 'a@example.test' }, session: { installationId: 'installation' } };
const binding = { id: 'binding', workspaceId: 'workspace', userId: null, installationId: 'installation' };
const backup = { exportedAt: '2026-11-09T00:00:00Z' };

describe('ImportPanel', () => {
  const account = { session: signal<typeof session | null>(session) };
  const freeze = vi.fn(); const resume = vi.fn(); const inspectMismatch = vi.fn(); const recoverKnownReceipts = vi.fn(); const freezeRecovery = vi.fn();
  beforeEach(async () => {
    db.reset(); await db['accountBinding'].put(binding);
    await db['periodDays'].put({ dateKey: '2026-01-01' });
    account.session.set(session); freeze.mockReset().mockResolvedValue('saved-import'); resume.mockReset().mockResolvedValue(undefined); inspectMismatch.mockReset(); recoverKnownReceipts.mockReset().mockResolvedValue(undefined); freezeRecovery.mockReset().mockResolvedValue('recovery');
    const NativeURL = URL;
    vi.stubGlobal('URL', class extends NativeURL { static override createObjectURL() { return 'blob:test'; } static override revokeObjectURL() {} });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    TestBed.configureTestingModule({ providers: [FormBuilder,
      { provide: AccountService, useValue: account },
      { provide: AccountBindingService, useValue: { getOrCreate: async () => binding } },
      { provide: BackupService, useValue: { export: async () => backup } },
      { provide: ImportSnapshotService, useValue: { freeze } },
      { provide: ImportExchangeService, useValue: { resume, inspectMismatch, recoverKnownReceipts, freezeRecovery } },
      { provide: ImportReviewService, useValue: { choose: vi.fn() } },
      { provide: AccountSyncService, useValue: { status: signal('local'), retry: vi.fn() } },
    ] });
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('does not upload on sign-in or without all explicit confirmations', async () => {
    const panel = TestBed.runInInjectionContext(() => new ImportPanel());
    await vi.waitFor(() => expect(panel.view()?.count).toBe(1));
    expect(freeze).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled();
    await panel.exportBackup();
    panel.consent.patchValue({ saved: true, upload: true, oldTabs: false });
    await panel.start();
    expect(freeze).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled();
    panel.consent.patchValue({ oldTabs: true });
    await panel.start();
    expect(freeze).toHaveBeenCalledWith('a', backup, true, 1);
    expect(resume).toHaveBeenCalledWith('a', 'saved-import');
  });

  it('offers the persisted import after a restart without taking a new snapshot', async () => {
    await db['accountBinding'].put({ ...binding, userId: 'a' });
    await db['localImports'].put({ importId: 'previous', workspaceId: 'workspace', userId: 'a', state: 'running', progress: 1, count: 2 });
    const panel = TestBed.runInInjectionContext(() => new ImportPanel());
    await vi.waitFor(() => expect(panel.view()?.item?.state).toBe('running'));
    await panel.resume();
    expect(resume).not.toHaveBeenCalled();
    panel.resumeOldTabs.setValue(true);
    await panel.resume();
    expect(freeze).not.toHaveBeenCalled();
    expect(resume).toHaveBeenCalledWith('a', 'previous');
  });

  it('does not send a workspace belonging to another account', async () => {
    await db['accountBinding'].put({ ...binding, userId: 'b' });
    const panel = TestBed.runInInjectionContext(() => new ImportPanel());
    await vi.waitFor(() => expect(panel.view()?.mismatch).toBe(true));
    await panel.start(); await panel.resume();
    expect(freeze).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled();
  });

  it('recognizes a bootstrap for this account, workspace and installation without starting an import', async () => {
    await db['accountBinding'].put({ ...binding, userId: 'a', installationId: 'installation' });
    await db['serverSyncState'].put({ userId: 'a', workspaceId: 'workspace', installationId: 'installation',
      bootstrapOrigin: 'empty-device', bootstrapState: 'completed' });
    const panel = TestBed.runInInjectionContext(() => new ImportPanel());
    await vi.waitFor(() => expect(panel.view()?.bootstrap).toBe('completed'));
    await panel.exportBackup();
    panel.consent.patchValue({ saved: true, upload: true, oldTabs: true });
    await panel.start();
    expect(freeze).not.toHaveBeenCalled();
  });

  it('does not identify a different installation as this bootstrap', async () => {
    await db['accountBinding'].put({ ...binding, userId: 'a', installationId: 'installation' });
    await db['serverSyncState'].put({ userId: 'a', workspaceId: 'workspace', installationId: 'other',
      bootstrapOrigin: 'empty-device', bootstrapState: 'completed' });
    const panel = TestBed.runInInjectionContext(() => new ImportPanel());
    await vi.waitFor(() => expect(panel.view()?.count).toBe(1));
    expect(panel.view()?.bootstrap).toBeUndefined();
  });

  it('displays the server inspection for a mismatched import without resuming it', async () => {
    await db['accountBinding'].put({ ...binding, userId: 'a' });
    await db['localImports'].put({ importId: 'partial', workspaceId: 'workspace', userId: 'a', state: 'manifest_mismatch', progress: 1, count: 2 });
    inspectMismatch.mockResolvedValue({ processed: 1, expected: 2, accepted: 1, conflicts: 0, rejected: 0, excluded: 0, originalSetValid: true });
    const panel = TestBed.runInInjectionContext(() => new ImportPanel());
    await vi.waitFor(() => expect(panel.view()?.item?.state).toBe('manifest_mismatch'));
    await panel.inspectMismatch();
    expect(panel.inspection()).toMatchObject({ processed: 1, expected: 2 });
    expect(inspectMismatch).toHaveBeenCalledWith('a', 'partial');
    expect(resume).not.toHaveBeenCalled();
  });

  it('only replays known receipts after checking full server progress and confirming closed tabs', async () => {
    await db['accountBinding'].put({ ...binding, userId: 'a' });
    await db['localImports'].put({ importId: 'partial', workspaceId: 'workspace', userId: 'a', state: 'manifest_mismatch', progress: 1, count: 1 });
    inspectMismatch.mockResolvedValue({ processed: 1, expected: 1, accepted: 1, conflicts: 0, rejected: 0, excluded: 0, originalSetValid: true });
    const panel = TestBed.runInInjectionContext(() => new ImportPanel());
    await vi.waitFor(() => expect(panel.view()?.item?.state).toBe('manifest_mismatch'));
    await panel.recoverReceipts();
    await panel.inspectMismatch();
    await panel.recoverReceipts();
    expect(recoverKnownReceipts).not.toHaveBeenCalled();
    panel.resumeOldTabs.setValue(true);
    await panel.recoverReceipts();
    expect(recoverKnownReceipts).toHaveBeenCalledWith('a', 'partial', true);
    expect(panel.message()).toBe('Import.ReceiptsRecovered');
    expect(resume).not.toHaveBeenCalled();
  });

  it('requires explicit confirmation before starting the reviewed recovery transfer', async () => {
    await db['accountBinding'].put({ ...binding, userId: 'a' });
    await db['localImports'].put({ importId: 'partial', workspaceId: 'workspace', userId: 'a', state: 'manifest_mismatch', progress: 1, count: 1 });
    const panel = TestBed.runInInjectionContext(() => new ImportPanel());
    await vi.waitFor(() => expect(panel.view()?.item?.state).toBe('manifest_mismatch'));
    const comparison = { headRevision: '0', sourceState: '{}', sessionId: 'session', rows: [] };
    panel.comparison.set(comparison); panel.resumeOldTabs.setValue(true);
    await panel.startRecovery();
    expect(freezeRecovery).not.toHaveBeenCalled();
    panel.transferConfirmed.setValue(true);
    await panel.startRecovery();
    expect(freezeRecovery).toHaveBeenCalledWith('a', 'partial', comparison, true);
    expect(resume).toHaveBeenCalledWith('a', 'recovery');
  });

  it('does not start a transfer while an item decision is unknown', async () => {
    await db['accountBinding'].put({ ...binding, userId: 'a' });
    await db['localImports'].put({ importId: 'partial', workspaceId: 'workspace', userId: 'a', state: 'manifest_mismatch', progress: 1, count: 1 });
    const panel = TestBed.runInInjectionContext(() => new ImportPanel());
    await vi.waitFor(() => expect(panel.view()?.item?.state).toBe('manifest_mismatch'));
    panel.comparison.set({ headRevision: '0', sourceState: '{}', sessionId: 'session', rows: [{ kind: 'periodDay', entityId: '2026-01-01',
      local: null, localDeleted: false, hasSnapshot: true, candidate: null, candidateDeleted: false, excluded: false,
      decisionUnknown: true, resolvedBodyMissing: false, server: null, laterEdits: 0, laterChanges: [] }] });
    panel.resumeOldTabs.setValue(true); panel.transferConfirmed.setValue(true);
    await panel.startRecovery();
    expect(panel.hasUnknownRecoveryDecisions()).toBe(true);
    expect(freezeRecovery).not.toHaveBeenCalled();
  });
});
