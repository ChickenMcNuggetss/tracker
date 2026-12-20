import { TestBed } from '@angular/core/testing';
import { webcrypto } from 'node:crypto';
import { signal } from '@angular/core';
import { mockTransactionDb as db } from '../../../../test-support/mock-transaction-db';
import { AccountService } from '../account/account.service';
import { ImportReconciliationService } from './import-reconciliation.service';
import { LocalMutationRepository } from './local-mutation.repository';
import { StorageStatusService } from './storage-status.service';

vi.mock('./tracker-db', async () => ({ db: (await import('../../../../test-support/mock-transaction-db')).mockTransactionDb, TRACKER_DB_VERSION: 5 }));
// Node structuredClone in the database double produces values outside the jsdom realm.
vi.mock('../sync/canonical-json', async () => {
  const actual = await vi.importActual<typeof import('../sync/canonical-json')>('../sync/canonical-json');
  return { ...actual, canonicalHash: (value: unknown) => actual.canonicalHash(JSON.parse(JSON.stringify(value))) };
});
const session = { user: { id: 'account-a' }, session: { installationId: 'installation' } };
const binding = { id: 'binding', userId: 'account-a', workspaceId: 'workspace', installationId: 'installation', transportMode: 'https', pendingLogout: false, localSequence: 2 };
const frozen = { importId: 'import', userId: 'account-a', workspaceId: 'workspace', installationId: 'installation', epoch: 'epoch-a', state: 'server_completed', localSequenceBoundary: 2, count: 1, progress: 1 };
const importedMutation = { mutationId: 'import-mutation', kind: 'logEntry', entityId: '2026-01-01', operation: 'create', expectedRevision: null, payload: { notes: 'snapshot' }, importId: 'import', importItemId: 'item' };
const item = { importId: 'import', itemId: 'item', mutationId: 'import-mutation', kind: 'logEntry', entityId: '2026-01-01', operation: 'upsert', status: 'applied', acknowledgedRevision: '9', frozenMutation: importedMutation, serverResult: { mutationId: 'import-mutation', outcome: 'applied', acceptedRevision: '9' } };
const change = { mutationId: 'old', workspaceId: 'workspace', userId: null, kind: 'logEntry', entityId: '2026-01-01', operation: 'upsert', payload: { notes: 'old' }, expectedRevision: null, predecessorMutationId: null, localSequence: 2, status: 'pending', attempts: 0 };

describe('ImportReconciliationService', () => {
  beforeEach(async () => {
    vi.stubGlobal('crypto', webcrypto);
    db.reset();
    await db['accountBinding'].put(binding); await db['localImports'].put(frozen);
    await db['localImportItems'].put(item); await db['serverOutbox'].put(change);
    TestBed.configureTestingModule({ providers: [{ provide: AccountService, useValue: { session: signal(session) } },
      { provide: StorageStatusService, useValue: { reportWriteFailure: vi.fn() } }] });
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.unstubAllGlobals(); });

  it('covers old changes but retains later edits with the imported revision and dependency chain', async () => {
    await db['serverOutbox'].put({ ...change, mutationId: 'later', userId: 'account-a', localSequence: 3,
      predecessorMutationId: 'old', status: 'draft', payload: { notes: 'new' } });
    await db['serverOutbox'].put({ ...change, mutationId: 'latest', userId: 'account-a', localSequence: 4,
      predecessorMutationId: 'later', status: 'draft', payload: { notes: 'newest' } });
    const service = TestBed.inject(ImportReconciliationService);
    await service.reconcile('account-a', 'import');
    expect(await db['serverOutbox'].get('old')).toMatchObject({ status: 'acknowledged', acknowledgedRevision: '9', userId: 'account-a' });
    expect(await db['serverOutbox'].get('later')).toMatchObject({ status: 'pending', expectedRevision: '9', predecessorMutationId: null, payload: { notes: 'new' } });
    expect(await db['serverOutbox'].get('latest')).toMatchObject({ status: 'draft', predecessorMutationId: 'later', payload: { notes: 'newest' } });
    expect((await db['localImports'].get('import'))?.['state']).toBe('queue_reconciled');
    await service.reconcile('account-a', 'import');
    expect((await db['serverOutbox'].get('later'))?.['payload']).toEqual({ notes: 'new' });
  });

  it('uses a matching reviewed server base without resending the candidate or losing later edits', async () => {
    await db['localImportItems'].delete(['import', 'item']);
    await db['localImports'].put({ ...frozen, count: 0, progress: 0, recoveryOf: 'old-import',
      recoveryBases: [{ kind: 'logEntry', entityId: '2026-01-01', revision: '11', deleted: false }] });
    await db['serverOutbox'].put({ ...change, mutationId: 'later', userId: 'account-a', localSequence: 3,
      predecessorMutationId: 'old', status: 'draft', payload: { notes: 'new' } });
    await TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import');
    expect(await db['serverOutbox'].get('old')).toMatchObject({ status: 'acknowledged', acknowledgedRevision: '11' });
    expect(await db['serverOutbox'].get('later')).toMatchObject({ status: 'pending', expectedRevision: '11', predecessorMutationId: null, payload: { notes: 'new' } });
    await db['serverOutbox'].put({ ...(await db['serverOutbox'].get('later')), status: 'acknowledged' });
    await TestBed.inject(LocalMutationRepository).write('logEntry', '2026-01-01', 'upsert', { notes: 'after' }, async () => undefined);
    const newRow = (await db['serverOutbox'].toArray()).find(row => row['mutationId'] !== 'old' && row['mutationId'] !== 'later');
    expect(newRow).toMatchObject({ expectedRevision: '11', baseDeleted: false, status: 'pending' });
  });

  it('keeps previously excluded records and later edits local during recovery', async () => {
    await db['localImportItems'].delete(['import', 'item']);
    await db['localImports'].put({ ...frozen, count: 0, progress: 0, recoveryOf: 'old-import', recoveryBases: [],
      recoveryExcluded: [{ kind: 'logEntry', entityId: '2026-01-01', operation: 'upsert', payload: { notes: 'local' } }] });
    await db['serverOutbox'].put({ ...change, mutationId: 'later', userId: 'account-a', localSequence: 3,
      predecessorMutationId: 'old', status: 'draft', payload: { notes: 'new' } });
    await TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import');
    expect(await db['serverOutbox'].get('old')).toMatchObject({ status: 'excluded', payload: { notes: 'old' } });
    expect(await db['serverOutbox'].get('later')).toMatchObject({ status: 'excluded', predecessorMutationId: null, payload: { notes: 'new' } });
  });

  it('rolls back all queue changes if writing the import state fails', async () => {
    db.failNextWrite('localImports');
    await expect(TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import')).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await db['serverOutbox'].get('old')).toEqual(change);
    expect((await db['localImports'].get('import'))?.['state']).toBe('server_completed');
  });

  it('refuses a queue item absent from the frozen snapshot', async () => {
    await db['serverOutbox'].put({ ...change, mutationId: 'unknown', entityId: '2026-01-02' });
    await expect(TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import')).rejects.toThrow('IMPORT_QUEUE_REVIEW_REQUIRED');
    expect(await db['serverOutbox'].get('old')).toEqual(change);
  });

  it('refuses to reconcile another account or a conflict', async () => {
    await expect(TestBed.inject(ImportReconciliationService).reconcile('account-b', 'import')).rejects.toThrow('ACCOUNT_MISMATCH');
    await db['localImportItems'].put({ ...item, status: 'conflict', acknowledgedRevision: null });
    await expect(TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import')).rejects.toThrow('IMPORT_NOT_READY');
    expect(await db['serverOutbox'].get('old')).toEqual(change);
  });

  it('uses the confirmed import revision for a new local edit without inventing server payload', async () => {
    await TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import');
    await TestBed.inject(LocalMutationRepository).write('logEntry', item.entityId, 'upsert', { notes: 'later edit' }, async () => undefined);
    const changes = await db['serverOutbox'].toArray();
    const next = changes.find(row => row['mutationId'] !== 'old');
    expect(next).toMatchObject({ expectedRevision: '9', baseDeleted: false, predecessorMutationId: null, status: 'pending', payload: { notes: 'later edit' } });
    expect(await db['serverEntities'].count()).toBe(0);
  });

  it.each([
    { choice: 'local', operation: 'update', deleted: false },
    { choice: 'server', operation: 'update', deleted: false },
    { choice: 'local', operation: 'delete', deleted: true },
    { choice: 'server', operation: 'delete', deleted: true },
    { choice: 'local', operation: 'restore', deleted: false },
    { choice: 'server', operation: 'restore', deleted: false },
  ] as const)('uses the confirmed $choice $operation decision for an edit before pull', async ({ choice, operation, deleted }) => {
    const decision = { mutationId: 'decision', kind: item.kind, entityId: item.entityId, operation,
      expectedRevision: '10', payload: operation === 'delete' ? null : { notes: 'chosen' }, resolvesMutationId: item.mutationId };
    await db['localImportItems'].put({ ...item, status: 'conflict', acknowledgedRevision: null,
      serverResult: { mutationId: item.mutationId, outcome: 'conflict' },
      reviewAttempts: [{ choice, mutation: decision, requestHash: await (await import('../sync/canonical-json')).canonicalHash({ epoch: 'epoch-a', installationId: 'installation', mutation: decision }),
        result: { mutationId: 'decision', outcome: 'applied', acceptedRevision: '11' } }] });
    await TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import');
    await TestBed.inject(LocalMutationRepository).write('logEntry', item.entityId, 'upsert', { notes: 'later' }, async () => undefined);
    const next = (await db['serverOutbox'].toArray()).find(row => row['mutationId'] !== 'old');
    expect(next).toMatchObject({ expectedRevision: '11', baseDeleted: deleted, predecessorMutationId: null, status: 'pending' });
    expect(await db['serverEntities'].count()).toBe(0);
  });

  it('does not use an unconfirmed decision as an import base', async () => {
    await db['localImports'].put({ ...frozen, state: 'queue_reconciled' });
    await db['serverOutbox'].put({ ...change, status: 'acknowledged', userId: 'account-a' });
    await db['localImportItems'].put({ ...item, status: 'conflict', acknowledgedRevision: null,
      serverResult: { mutationId: item.mutationId, outcome: 'conflict' },
      reviewAttempts: [{ choice: 'local', mutation: { mutationId: 'decision', kind: item.kind, entityId: item.entityId,
        operation: 'update', expectedRevision: '10', payload: { notes: 'chosen' }, resolvesMutationId: item.mutationId }, requestHash: 'unconfirmed' }] });
    await TestBed.inject(LocalMutationRepository).write('logEntry', item.entityId, 'upsert', { notes: 'later' }, async () => undefined);
    const next = (await db['serverOutbox'].toArray()).find(row => row['mutationId'] !== 'old');
    expect(next).toMatchObject({ expectedRevision: null, baseDeleted: null });
  });

  it('prefers a newer server shadow to a confirmed conflict decision', async () => {
    await db['localImports'].put({ ...frozen, state: 'queue_reconciled' });
    await db['serverOutbox'].put({ ...change, status: 'acknowledged', userId: 'account-a' });
    await db['localImportItems'].put({ ...item, status: 'conflict', acknowledgedRevision: null,
      serverResult: { mutationId: item.mutationId, outcome: 'conflict' },
      reviewAttempts: [{ choice: 'local', mutation: { mutationId: 'decision', kind: item.kind, entityId: item.entityId,
        operation: 'delete', expectedRevision: '10', payload: null, resolvesMutationId: item.mutationId }, requestHash: 'saved',
        result: { mutationId: 'decision', outcome: 'applied', acceptedRevision: '11' } }] });
    await db['serverEntities'].put({ userId: 'account-a', kind: item.kind, entityId: item.entityId, revision: '12', deletedAt: null, payload: { notes: 'server' } });
    await TestBed.inject(LocalMutationRepository).write('logEntry', item.entityId, 'upsert', { notes: 'later' }, async () => undefined);
    const next = (await db['serverOutbox'].toArray()).find(row => row['mutationId'] !== 'old');
    expect(next).toMatchObject({ expectedRevision: '12', baseDeleted: false });
  });

  it('retains the confirmed tombstone state when a deleted record is recreated', async () => {
    await db['localImportItems'].put({ ...item, operation: 'delete', frozenMutation: { ...importedMutation, operation: 'delete', payload: null } });
    await db['serverOutbox'].put({ ...change, operation: 'delete', payload: null });
    await TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import');
    await TestBed.inject(LocalMutationRepository).write('logEntry', item.entityId, 'upsert', { notes: 'recreated' }, async () => undefined);
    const next = (await db['serverOutbox'].toArray()).find(row => row['mutationId'] !== 'old');
    expect(next).toMatchObject({ expectedRevision: '9', baseDeleted: true, predecessorMutationId: null, payload: { notes: 'recreated' } });
    expect(await db['serverEntities'].count()).toBe(0);
  });

  it('uses a noop deletion receipt as a tombstone base', async () => {
    await db['localImportItems'].put({ ...item, operation: 'delete', status: 'noop',
      serverResult: { ...item.serverResult, outcome: 'noop' },
      frozenMutation: { ...importedMutation, operation: 'delete', payload: null } });
    await db['serverOutbox'].put({ ...change, operation: 'delete', payload: null });
    await TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import');
    await TestBed.inject(LocalMutationRepository).write('logEntry', item.entityId, 'upsert', { notes: 'restored' }, async () => undefined);
    const next = (await db['serverOutbox'].toArray()).find(row => row['mutationId'] !== 'old');
    expect(next).toMatchObject({ expectedRevision: '9', baseDeleted: true });
  });

  it('preserves a newer server shadow and uses its revision for a new edit', async () => {
    const shadow = { userId: 'account-a', kind: 'logEntry', entityId: item.entityId, revision: '10', deletedAt: null, payload: { notes: 'server value' } };
    await db['serverEntities'].put(shadow);
    await TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import');
    await TestBed.inject(LocalMutationRepository).write('logEntry', item.entityId, 'upsert', { notes: 'new edit' }, async () => undefined);
    const next = (await db['serverOutbox'].toArray()).find(row => row['mutationId'] !== 'old');
    expect(next).toMatchObject({ expectedRevision: '10', baseDeleted: false });
    expect(await db['serverEntities'].get(['account-a', 'logEntry', item.entityId])).toEqual(shadow);
  });

  it('uses a verified ordinary receipt as the base for a later local edit', async () => {
    await TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import');
    await db['serverSyncState'].put({ userId: 'account-a', epoch: 'epoch-a' });
    await db['serverOutbox'].put({ ...change, mutationId: 'ordinary', userId: 'account-a', localSequence: 3,
      status: 'acknowledged', acknowledgedRevision: '10', frozenEpoch: 'epoch-a',
      frozenMutation: { ...importedMutation, mutationId: 'ordinary', operation: 'delete' },
      serverResult: { mutationId: 'ordinary', outcome: 'applied', acceptedRevision: '10' } });
    await TestBed.inject(LocalMutationRepository).write('logEntry', item.entityId, 'upsert', { notes: 'recreated' }, async () => undefined);
    const next = (await db['serverOutbox'].toArray()).find(row => row['mutationId'] !== 'old' && row['mutationId'] !== 'ordinary');
    expect(next).toMatchObject({ expectedRevision: '10', baseDeleted: true, predecessorMutationId: null });
  });

  it('updates an unresolved local candidate when the user edits and deletes it', async () => {
    await db['serverConflicts'].put({ conflictId: 'conflict', userId: 'account-a', workspaceId: 'workspace', kind: 'logEntry', entityId: item.entityId,
      status: 'unresolved', localCandidate: { notes: 'old' }, serverCandidate: { notes: 'remote' } });
    const repository = TestBed.inject(LocalMutationRepository);
    await repository.write('logEntry', item.entityId, 'upsert', { notes: 'latest' }, async () => undefined);
    expect(await db['serverConflicts'].get('conflict')).toMatchObject({ localCandidate: { notes: 'latest' }, serverCandidate: { notes: 'remote' } });
    await repository.write('logEntry', item.entityId, 'delete', null, async () => undefined);
    expect(await db['serverConflicts'].get('conflict')).toMatchObject({ localCandidate: null, serverCandidate: { notes: 'remote' } });
  });

  it('keeps later edits to an excluded record local only', async () => {
    await db['serverOutbox'].put({ ...change, userId: 'account-a', status: 'excluded' });
    await TestBed.inject(LocalMutationRepository).write('logEntry', item.entityId, 'upsert', { notes: 'local only' }, async () => undefined);
    const later = (await db['serverOutbox'].toArray()).find(row => row['mutationId'] !== 'old');
    expect(later).toMatchObject({ status: 'excluded', predecessorMutationId: null, payload: { notes: 'local only' } });
  });

  it('retains both original and later edits when an import item is explicitly excluded', async () => {
    await db['localImportItems'].put({ ...item, status: 'rejected', acknowledgedRevision: null,
      serverResult: { mutationId: item.mutationId, outcome: 'rejected' }, exclusion: { reasonCode: 'USER_EXCLUDED', confirmed: true } });
    await db['serverOutbox'].put({ ...change, mutationId: 'later', userId: 'account-a', localSequence: 3,
      predecessorMutationId: 'old', status: 'draft', payload: { notes: 'later edit' } });
    await TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import');
    expect(await db['serverOutbox'].get('old')).toMatchObject({ status: 'excluded', payload: change.payload });
    expect(await db['serverOutbox'].get('later')).toMatchObject({ status: 'excluded', predecessorMutationId: null, payload: { notes: 'later edit' } });
    expect((await db['localImports'].get('import'))?.['state']).toBe('queue_reconciled');
  });

  it('rolls back every affected table when reconciliation cannot persist its result', async () => {
    await db['serverOutbox'].put({ ...change, mutationId: 'later', userId: 'account-a', localSequence: 3,
      predecessorMutationId: 'old', status: 'draft', payload: { notes: 'new' } });
    const snapshot = async () => Promise.all(db.tables.map(async table => [table.name, await table.toArray()]));
    const before = await snapshot();
    db.failNextWrite('localImports');
    await expect(TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import')).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await snapshot()).toEqual(before);
  });

  it('retains tombstone information for a recreation already queued during import', async () => {
    await db['localImportItems'].put({ ...item, operation: 'delete', frozenMutation: { ...importedMutation, operation: 'delete', payload: null } });
    await db['serverOutbox'].put({ ...change, operation: 'delete', payload: null });
    await db['serverOutbox'].put({ ...change, mutationId: 'later', userId: 'account-a', localSequence: 3,
      predecessorMutationId: 'old', status: 'draft', payload: { notes: 'recreated' } });
    await TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import');
    expect(await db['serverOutbox'].get('later')).toMatchObject({ expectedRevision: '9', baseDeleted: true, predecessorMutationId: null, status: 'pending' });
  });

  it('does not acknowledge the queue when the saved receipt does not match its frozen mutation', async () => {
    await db['localImportItems'].put({ ...item, serverResult: { ...item.serverResult, mutationId: 'different' } });
    await expect(TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import')).rejects.toThrow('IMPORT_NOT_READY');
    expect(await db['serverOutbox'].get('old')).toEqual(change);
    expect((await db['localImports'].get('import'))?.['state']).toBe('server_completed');
  });

  it('does not use a receipt from a different sync epoch', async () => {
    await TestBed.inject(ImportReconciliationService).reconcile('account-a', 'import');
    await db['serverSyncState'].put({ userId: 'account-a', epoch: 'epoch-b' });
    await TestBed.inject(LocalMutationRepository).write('logEntry', item.entityId, 'upsert', { notes: 'later' }, async () => undefined);
    const next = (await db['serverOutbox'].toArray()).find(row => row['mutationId'] !== 'old');
    expect(next).toMatchObject({ expectedRevision: null, baseDeleted: null });
  });
});
