import { webcrypto } from 'node:crypto';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { mockTransactionDb as db } from '../../../../test-support/mock-transaction-db';
import { AccountApiError, AccountService } from '../account/account.service';
import { ImportExchangeService } from './import-exchange.service';
import { canonicalHash } from './canonical-json';
import { ImportReviewService } from './import-review.service';
import type { LocalImportItemRecord } from '../db/tracker-db';
import { BackupService } from '../db/backup.service';
import { CyclePrediction } from '../services/cycle-prediction';

vi.mock('../db/tracker-db', async () => ({ db: (await import('../../../../test-support/mock-transaction-db')).mockTransactionDb,
  TRACKER_DB_NAME: 'TrackerApp', TRACKER_DB_VERSION: 5 }));
// The mock database uses Node structuredClone, which returns objects from another realm.
vi.mock('./canonical-json', async () => {
  const actual = await vi.importActual<typeof import('./canonical-json')>('./canonical-json');
  return { ...actual, canonicalHash: (value: unknown) => actual.canonicalHash(JSON.parse(JSON.stringify(value))) };
});
const importId = '22222222-2222-4222-8222-222222222222';
const itemId = '33333333-3333-4333-8333-333333333333';
const mutationId = '11111111-1111-4111-8111-111111111111';
const epoch = '44444444-4444-4444-8444-444444444444';
const installationId = '55555555-5555-4555-8555-555555555555';
const mutation = { mutationId, kind: 'periodDay', entityId: '2026-11-01', operation: 'create', expectedRevision: null,
  payload: { dateKey: '2026-11-01' }, importId, importItemId: itemId };
const json = (data: unknown) => new Response(JSON.stringify(data));

describe('ImportExchangeService', () => {
  const post = vi.fn();
  const read = vi.fn();
  const accountSession = signal<{ user: { id: string }; session: { id: string; installationId: string } } | null>(null);
  beforeEach(async () => {
    db.reset(); post.mockReset(); read.mockReset();
    accountSession.set({ user: { id: 'account-a' }, session: { id: 'session-a', installationId } });
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, work: (lock: object) => Promise<unknown>) => work({}) } });
    vi.stubGlobal('BroadcastChannel', class { postMessage() {} close() {} });
    const requestHash = await canonicalHash({ epoch, installationId, mutation });
    const manifest = [{ itemId, mutationId, requestHash }];
    const manifestHash = await canonicalHash(manifest);
    await db['accountBinding'].put({ id: 'binding', userId: 'account-a', workspaceId: 'workspace', installationId, transportMode: 'https', pendingLogout: false, schemaVersion: 5, localSequence: 0 });
    await db['localImports'].put({ importId, workspaceId: 'workspace', userId: 'account-a', manifestHash, count: 1, state: 'frozen', progress: 0, sourceVersion: 5, exportedBackupAt: '2026-11-07', completedAt: null, epoch, installationId, localSequenceBoundary: 0, manifest });
    await db['localImportItems'].put({ importId, itemId, kind: 'periodDay', entityId: mutation.entityId, operation: 'upsert', payload: mutation.payload, validation: 'pending', mutationId, status: 'pending', acknowledgedRevision: null, frozenMutation: mutation });
    TestBed.configureTestingModule({ providers: [{ provide: AccountService, useValue: { withVerifiedSyncSession: (_id: string, work: () => Promise<unknown>) => work(), syncPost: post, syncRead: read,
      session: accountSession } }, { provide: CyclePrediction, useValue: { calculatePredictions: vi.fn().mockResolvedValue(undefined) } }] });
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.unstubAllGlobals(); });
  const registered = () => json({ id: importId, expectedItemCount: 1 });
  const pushResult = (body: { requestId: string }, outcome = 'applied') => json({ requestId: body.requestId, epoch,
    results: [{ mutationId, outcome, ...(outcome === 'applied' ? { acceptedRevision: '1' } : {}) }] });

  it('compares a mismatched snapshot against the server without changing or sending it', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    const before = await db['localImports'].get(importId);
    const itemBefore = await db['localImportItems'].get([importId, itemId]);
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '2' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '2', serverHeadRevision: '2',
        nextCursor: 'cursor', hasMore: false, items: [{ kind: 'periodDay', entityId: mutation.entityId, revision: '2',
          deletedAt: null, serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: mutation.payload }] }));
    const result = await TestBed.inject(ImportExchangeService).compareMismatch('account-a', importId, true);
    expect(result).toMatchObject({ headRevision: '2', rows: [{ entityId: mutation.entityId, local: mutation.payload,
      localDeleted: false, server: { revision: '2' }, laterEdits: 0 }] });
    expect(await db['localImports'].get(importId)).toEqual(before);
    expect(await db['localImportItems'].get([importId, itemId])).toEqual(itemBefore);
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses to compare a mismatched import when the account changes during the read', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    read.mockImplementation(async (_user: string, path: string) => {
      if (path === 'sync/state') {
        accountSession.set({ user: { id: 'account-b' }, session: { id: 'session-b', installationId } });
        return json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '0' });
      }
      return json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '0', serverHeadRevision: '0',
        nextCursor: 'cursor', hasMore: false, items: [] });
    });
    await expect(TestBed.inject(ImportExchangeService).compareMismatch('account-a', importId, true)).rejects.toThrow('ACCOUNT_MISMATCH');
    expect(post).not.toHaveBeenCalled();
  });

  it('shows later edits and deletions, including new entities, alongside their server versions', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    const later = { workspaceId: 'workspace', userId: 'account-a', kind: 'periodDay', expectedRevision: null,
      predecessorMutationId: null, status: 'draft', attempts: 0 };
    await db['serverOutbox'].put({ ...later, mutationId: 'edit', entityId: mutation.entityId, operation: 'upsert',
      payload: { dateKey: mutation.entityId, updatedAt: '2026-02-01T00:00:00Z' }, localSequence: 1 });
    await db['serverOutbox'].put({ ...later, mutationId: 'delete', entityId: mutation.entityId, operation: 'delete', payload: null, localSequence: 2 });
    await db['serverOutbox'].put({ ...later, mutationId: 'new', entityId: '2026-11-02', operation: 'upsert',
      payload: { dateKey: '2026-11-02' }, localSequence: 3 });
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '2' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '2', serverHeadRevision: '2', nextCursor: 'cursor',
        hasMore: false, items: [{ kind: 'periodDay', entityId: '2026-11-02', revision: '2', deletedAt: null,
          serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: { dateKey: '2026-11-02' } }] }));
    const result = await TestBed.inject(ImportExchangeService).compareMismatch('account-a', importId, true);
    expect(result.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ entityId: mutation.entityId, hasSnapshot: true, server: null,
        laterChanges: [{ sequence: 1, deleted: false, payload: expect.objectContaining({ dateKey: mutation.entityId }) },
          { sequence: 2, deleted: true, payload: null }] }),
      expect.objectContaining({ entityId: '2026-11-02', hasSnapshot: false, server: expect.objectContaining({ revision: '2' }),
        laterChanges: [{ sequence: 3, deleted: false, payload: { dateKey: '2026-11-02' } }] }),
    ]));
    expect(post).not.toHaveBeenCalled();
  });

  it('discards a comparison if a local edit arrives while reading the server', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    read.mockImplementation(async (_user: string, path: string) => {
      if (path === 'sync/state') {
        await db['serverOutbox'].put({ mutationId: 'concurrent', workspaceId: 'workspace', userId: 'account-a',
          kind: 'periodDay', entityId: mutation.entityId, operation: 'delete', payload: null, localSequence: 1 });
        return json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '0' });
      }
      return json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '0', serverHeadRevision: '0',
        nextCursor: 'cursor', hasMore: false, items: [] });
    });
    await expect(TestBed.inject(ImportExchangeService).compareMismatch('account-a', importId, true)).rejects.toThrow('STALE_IMPORT');
    expect(await db['serverOutbox'].get('concurrent')).toMatchObject({ operation: 'delete' });
    expect(post).not.toHaveBeenCalled();
  });

  it('replays a full mismatched import with the original mutation after a lost response and keeps its history', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    const before = await db['localImportItems'].get([importId, itemId]);
    read.mockImplementation(async () => json({ id: importId, expectedItemCount: 1, processedItemCount: 1 }));
    post.mockRejectedValueOnce(new TypeError('response lost'))
      .mockImplementationOnce((_user, _path, body) => Promise.resolve(pushResult(body)));
    const service = TestBed.inject(ImportExchangeService);
    await expect(service.recoverKnownReceipts('account-a', importId, true)).rejects.toThrow('response lost');
    expect(await db['localImportItems'].get([importId, itemId])).toEqual(before);
    await service.recoverKnownReceipts('account-a', importId, true);
    expect(post.mock.calls[0][2].mutations).toEqual(post.mock.calls[1][2].mutations);
    expect(post.mock.calls[1][2].mutations).toEqual([mutation]);
    expect(await db['localImportItems'].get([importId, itemId])).toMatchObject({ ...before,
      recoveredReceipt: { mutationId, outcome: 'applied', acceptedRevision: '1' } });
    expect(await db['localImports'].get(importId)).toMatchObject({ state: 'manifest_mismatch', progress: 0 });
    await service.recoverKnownReceipts('account-a', importId, true);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('does not replay old import bodies while server slots remain unprocessed', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    read.mockImplementation(async () => json({ id: importId, expectedItemCount: 1, processedItemCount: 0 }));
    await expect(TestBed.inject(ImportExchangeService).recoverKnownReceipts('account-a', importId, true))
      .rejects.toThrow('IMPORT_RECOVERY_REVIEW_REQUIRED');
    expect(post).not.toHaveBeenCalled();
  });

  it('leaves an unknown original receipt unresolved when all server slots are occupied', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    const before = await db['localImportItems'].get([importId, itemId]);
    read.mockImplementation(async () => json({ id: importId, expectedItemCount: 1, processedItemCount: 1 }));
    post.mockRejectedValueOnce(new AccountApiError(409, 'IMPORT_INCOMPLETE'));
    await TestBed.inject(ImportExchangeService).recoverKnownReceipts('account-a', importId, true);
    expect(await db['localImportItems'].get([importId, itemId])).toEqual({ ...before, receiptRecoveryChecked: true });
    expect((await db['localImports'].get(importId))?.['state']).toBe('manifest_mismatch');
  });

  it('replays the same original body after a recovered-receipt transaction rolls back', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    read.mockImplementation(async () => json({ id: importId, expectedItemCount: 1, processedItemCount: 1 }));
    post.mockImplementationOnce((_user, _path, body) => { db.failNextWrite('localImportItems'); return Promise.resolve(pushResult(body)); })
      .mockImplementationOnce((_user, _path, body) => Promise.resolve(pushResult(body)));
    const service = TestBed.inject(ImportExchangeService);
    await expect(service.recoverKnownReceipts('account-a', importId, true)).rejects.toThrow();
    expect((await db['localImportItems'].get([importId, itemId]))?.['recoveredReceipt']).toBeUndefined();
    await service.recoverKnownReceipts('account-a', importId, true);
    expect(post.mock.calls[0][2].mutations).toEqual(post.mock.calls[1][2].mutations);
    expect((await db['localImportItems'].get([importId, itemId]))?.['recoveredReceipt']).toMatchObject({ mutationId, outcome: 'applied' });
  });

  it('does not save a recovered receipt after the active account changes', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    read.mockImplementation(async () => json({ id: importId, expectedItemCount: 1, processedItemCount: 1 }));
    post.mockImplementationOnce((_user, _path, body) => {
      accountSession.set({ user: { id: 'account-b' }, session: { id: 'session-b', installationId } });
      return Promise.resolve(pushResult(body));
    });
    await expect(TestBed.inject(ImportExchangeService).recoverKnownReceipts('account-a', importId, true)).rejects.toThrow('ACCOUNT_MISMATCH');
    expect((await db['localImportItems'].get([importId, itemId]))?.['recoveredReceipt']).toBeUndefined();
  });

  it('freezes a fresh recovery import and retries the same restore after a lost response', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].put({ ...(await db['localImportItems'].get([importId, itemId])), receiptRecoveryChecked: true, recoveredReceipt: { mutationId, outcome: 'applied', acceptedRevision: '1' } });
    const old = await db['localImports'].get(importId);
    const original = await db['localImportItems'].get([importId, itemId]);
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '2' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '2', serverHeadRevision: '2', nextCursor: 'cursor',
        hasMore: false, items: [{ kind: 'periodDay', entityId: mutation.entityId, revision: '2', deletedAt: '2026-01-02T00:00:00Z',
          serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-02T00:00:00Z', payload: null }] }));
    const service = TestBed.inject(ImportExchangeService);
    const comparison = await service.compareMismatch('account-a', importId, true);
    const id = await service.freezeRecovery('account-a', importId, comparison, true);
    const saved = await db['localImports'].get(id);
    const created = (await db['localImportItems'].toArray()).find(row => row['importId'] === id)!;
    expect(id).not.toBe(importId);
    expect(created['frozenMutation']).toMatchObject({ operation: 'restore', expectedRevision: '2', importId: id });
    expect(created['mutationId']).not.toBe(mutationId);
    expect(await db['localImports'].get(importId)).toEqual(old);
    expect(await db['localImportItems'].get([importId, itemId])).toEqual(original);
    expect(await service.freezeRecovery('account-a', importId, comparison, true)).toBe(id);
    post.mockImplementationOnce(() => Promise.resolve(json({ id, expectedItemCount: 1 })))
      .mockRejectedValueOnce(new TypeError('response lost'))
      .mockImplementationOnce(() => Promise.resolve(json({ id, expectedItemCount: 1 })))
      .mockImplementationOnce((_user, _path, body) => Promise.resolve(json({ requestId: body.requestId, epoch,
        results: [{ mutationId: created['mutationId'], outcome: 'applied', acceptedRevision: '3' }] })))
      .mockImplementationOnce(() => Promise.resolve(json({ id, status: 'completed' })));
    await expect(service.resume('account-a', id)).rejects.toThrow('response lost');
    await service.resume('account-a', id);
    expect(post.mock.calls[1][2].mutations).toEqual(post.mock.calls[3][2].mutations);
    expect((await db['localImports'].get(id))).toMatchObject({ state: 'queue_reconciled', recoveryOf: importId, manifestHash: saved?.['manifestHash'] });
    expect(await db['localImportItems'].get([importId, itemId])).toEqual(original);
  });

  it('does not resend a candidate already matching the reviewed server record', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].put({ ...(await db['localImportItems'].get([importId, itemId])), receiptRecoveryChecked: true, recoveredReceipt: { mutationId, outcome: 'applied', acceptedRevision: '1' } });
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '2' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '2', serverHeadRevision: '2', nextCursor: 'cursor',
        hasMore: false, items: [{ kind: 'periodDay', entityId: mutation.entityId, revision: '2', deletedAt: null,
          serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: mutation.payload }] }));
    const service = TestBed.inject(ImportExchangeService);
    const comparison = await service.compareMismatch('account-a', importId, true);
    const id = await service.freezeRecovery('account-a', importId, comparison, true);
    expect(await db['localImports'].get(id)).toMatchObject({ count: 0, recoveryBases: [{ entityId: mutation.entityId, revision: '2', deleted: false }] });
    expect((await db['localImportItems'].toArray()).filter(row => row['importId'] === id)).toHaveLength(0);
    expect(post).not.toHaveBeenCalled();
  });

  it('requires a new comparison when a local candidate changes after review', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].put({ ...(await db['localImportItems'].get([importId, itemId])), receiptRecoveryChecked: true, recoveredReceipt: { mutationId, outcome: 'applied', acceptedRevision: '1' } });
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '0' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '0', serverHeadRevision: '0', nextCursor: 'cursor', hasMore: false, items: [] }));
    const service = TestBed.inject(ImportExchangeService);
    const comparison = await service.compareMismatch('account-a', importId, true);
    await db['serverOutbox'].put({ mutationId: 'later', workspaceId: 'workspace', userId: 'account-a', kind: 'periodDay', entityId: mutation.entityId,
      operation: 'delete', payload: null, localSequence: 1, status: 'pending', attempts: 0 });
    await expect(service.freezeRecovery('account-a', importId, comparison, true)).rejects.toThrow('IMPORT_DATA_CHANGED');
    expect(await db['localImports'].count()).toBe(1);
    expect(post).not.toHaveBeenCalled();
  });

  it('requires a new review after the same account signs in with a new session', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].put({ ...(await db['localImportItems'].get([importId, itemId])), receiptRecoveryChecked: true, recoveredReceipt: { mutationId, outcome: 'applied', acceptedRevision: '1' } });
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '0' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '0', serverHeadRevision: '0', nextCursor: 'cursor', hasMore: false, items: [] }));
    const service = TestBed.inject(ImportExchangeService);
    const comparison = await service.compareMismatch('account-a', importId, true);
    accountSession.set({ user: { id: 'account-a' }, session: { id: 'session-new', installationId } });
    await expect(service.freezeRecovery('account-a', importId, comparison, true)).rejects.toThrow('IMPORT_DATA_CHANGED');
    expect(await db['localImports'].count()).toBe(1);
  });

  it('rolls back the new import if a frozen item cannot be stored', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].put({ ...(await db['localImportItems'].get([importId, itemId])), receiptRecoveryChecked: true, recoveredReceipt: { mutationId, outcome: 'applied', acceptedRevision: '1' } });
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '0' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '0', serverHeadRevision: '0', nextCursor: 'cursor', hasMore: false, items: [] }));
    const service = TestBed.inject(ImportExchangeService);
    const comparison = await service.compareMismatch('account-a', importId, true);
    db.failNextWrite('localImportItems');
    await expect(service.freezeRecovery('account-a', importId, comparison, true)).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await db['localImports'].count()).toBe(1);
    expect((await db['localImportItems'].toArray())).toHaveLength(1);
    expect(post).not.toHaveBeenCalled();
  });

  it('rebases an edit made after freezing the recovery import on its acknowledged revision', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].put({ ...(await db['localImportItems'].get([importId, itemId])), receiptRecoveryChecked: true, recoveredReceipt: { mutationId, outcome: 'applied', acceptedRevision: '1' } });
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '0' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '0', serverHeadRevision: '0', nextCursor: 'cursor', hasMore: false, items: [] }));
    const service = TestBed.inject(ImportExchangeService);
    const comparison = await service.compareMismatch('account-a', importId, true);
    const id = await service.freezeRecovery('account-a', importId, comparison, true);
    const created = (await db['localImportItems'].toArray()).find(row => row['importId'] === id)!;
    const later = { mutationId: 'later', workspaceId: 'workspace', userId: 'account-a', kind: 'periodDay', entityId: mutation.entityId,
      operation: 'delete', payload: null, localSequence: 1, status: 'pending', attempts: 0, predecessorMutationId: null };
    await db['serverOutbox'].put(later);
    post.mockImplementationOnce(() => Promise.resolve(json({ id, expectedItemCount: 1 })))
      .mockImplementationOnce((_user, _path, body) => Promise.resolve(json({ requestId: body.requestId, epoch,
        results: [{ mutationId: created['mutationId'], outcome: 'applied', acceptedRevision: '1' }] })))
      .mockImplementationOnce(() => Promise.resolve(json({ id, status: 'completed' })));
    await service.resume('account-a', id);
    expect(await db['serverOutbox'].get('later')).toMatchObject({ status: 'pending', expectedRevision: '1', baseDeleted: false, operation: 'delete' });
  });

  it('requires a new choice if the server changes after recovery was reviewed', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].put({ ...(await db['localImportItems'].get([importId, itemId])), receiptRecoveryChecked: true, recoveredReceipt: { mutationId, outcome: 'applied', acceptedRevision: '1' } });
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '0' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '0', serverHeadRevision: '0', nextCursor: 'cursor', hasMore: false, items: [] }));
    const service = TestBed.inject(ImportExchangeService);
    const comparison = await service.compareMismatch('account-a', importId, true);
    const id = await service.freezeRecovery('account-a', importId, comparison, true);
    const created = (await db['localImportItems'].toArray()).find(row => row['importId'] === id)!;
    const current = { kind: 'periodDay', entityId: mutation.entityId, revision: '2', deletedAt: null,
      serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: mutation.payload };
    post.mockImplementationOnce(() => Promise.resolve(json({ id, expectedItemCount: 1 })))
      .mockImplementationOnce((_user, _path, body) => Promise.resolve(json({ requestId: body.requestId, epoch,
        results: [{ mutationId: created['mutationId'], outcome: 'conflict', current }] })));
    await service.resume('account-a', id);
    const conflicted = await db['localImportItems'].get([id, created['itemId']]);
    expect(await db['localImports'].get(id)).toMatchObject({ state: 'needs_review', progress: 1 });
    expect(conflicted).toMatchObject({ frozenMutation: created['frozenMutation'], serverResult: { outcome: 'conflict' } });
    await TestBed.inject(ImportReviewService).choose(conflicted as unknown as LocalImportItemRecord, 'server');
    expect((await db['localImportItems'].get([id, created['itemId']]))?.['reviewAttempts']).toMatchObject([
      { choice: 'server', mutation: { resolvesMutationId: created['mutationId'], expectedRevision: '2' } },
    ]);
  });

  it('replays the same mutation after losing a committed response and stores the result', async () => {
    post.mockResolvedValueOnce(registered()).mockRejectedValueOnce(new TypeError('response lost'))
      .mockResolvedValueOnce(registered()).mockImplementationOnce((_user, _path, body) => Promise.resolve(pushResult(body)))
      .mockResolvedValueOnce(json({ id: importId, status: 'completed' }));
    const service = TestBed.inject(ImportExchangeService);
    await expect(service.resume('account-a', importId)).rejects.toThrow('response lost');
    expect((await db['localImportItems'].get([importId, itemId]))?.['status']).toBe('pending');
    await service.resume('account-a', importId);
    expect(post.mock.calls[1][2].mutations).toEqual(post.mock.calls[3][2].mutations);
    expect((await db['localImports'].get(importId))?.['progress']).toBe(1);
    expect((await db['localImports'].get(importId))?.['state']).toBe('queue_reconciled');
    expect((await db['localImportItems'].get([importId, itemId]))?.['acknowledgedRevision']).toBe('1');
  });

  it('stops for a conflict and retains the local candidate and result', async () => {
    post.mockResolvedValueOnce(registered()).mockImplementationOnce((_user, _path, body) => Promise.resolve(pushResult(body, 'conflict')));
    await TestBed.inject(ImportExchangeService).resume('account-a', importId);
    expect(post).toHaveBeenCalledTimes(2);
    expect((await db['localImports'].get(importId))?.['state']).toBe('needs_review');
    expect((await db['localImportItems'].get([importId, itemId]))?.['payload']).toEqual(mutation.payload);
    expect((await db['localImportItems'].get([importId, itemId]))?.['serverResult']).toMatchObject({ outcome: 'conflict' });
  });

  it('replays a frozen conflict decision after a lost response and preserves original progress', async () => {
    const current = { kind: 'periodDay', entityId: mutation.entityId, revision: '1', deletedAt: null,
      serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: { dateKey: mutation.entityId } };
    const item = { ...(await db['localImportItems'].get([importId, itemId])), status: 'conflict', serverResult: { mutationId, outcome: 'conflict', current } };
    await db['localImportItems'].put(item);
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'needs_review', progress: 1 });
    read.mockImplementation(async () => json({ epoch }));
    await TestBed.inject(ImportReviewService).choose(item as unknown as LocalImportItemRecord, 'local');
    const frozen = (await db['localImportItems'].get([importId, itemId]))?.['reviewAttempts'] as Array<{ mutation: { mutationId: string; resolvesMutationId: string } }>;
    expect(frozen[0].mutation.resolvesMutationId).toBe(mutationId);
    expect(frozen[0].mutation.mutationId).not.toBe(mutationId);
    post.mockRejectedValueOnce(new TypeError('lost response')).mockImplementationOnce((_user, _path, body) => Promise.resolve(json({ requestId: body.requestId, epoch,
      results: [{ mutationId: frozen[0].mutation.mutationId, outcome: 'applied', acceptedRevision: '2' }] })))
      .mockResolvedValueOnce(registered()).mockResolvedValueOnce(json({ id: importId, status: 'completed' }));
    const service = TestBed.inject(ImportExchangeService);
    await expect(service.resume('account-a', importId)).rejects.toThrow('lost response');
    await service.resume('account-a', importId);
    expect(post.mock.calls[0][2].mutations).toEqual(post.mock.calls[1][2].mutations);
    expect((await db['localImports'].get(importId))).toMatchObject({ progress: 1, state: 'queue_reconciled' });
    expect((await db['localImportItems'].get([importId, itemId]))?.['frozenMutation']).toEqual(mutation);
  });

  it('keeps later local edits when the server version is chosen and rebases them on the receipt', async () => {
    const current = { kind: 'periodDay', entityId: mutation.entityId, revision: '1', deletedAt: null,
      serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: { dateKey: mutation.entityId } };
    const item = { ...(await db['localImportItems'].get([importId, itemId])), status: 'conflict', serverResult: { mutationId, outcome: 'conflict', current } };
    await db['localImportItems'].put(item);
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'needs_review', progress: 1 });
    const local = { dateKey: mutation.entityId, year: 2026, month: 10, createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z' };
    await db['periodDays'].put(local);
    await db['serverOutbox'].put({ mutationId: 'later', workspaceId: 'workspace', userId: 'account-a', kind: 'periodDay', entityId: mutation.entityId,
      operation: 'upsert', payload: local, expectedRevision: null, predecessorMutationId: null, localSequence: 1, status: 'pending', attempts: 0 });
    read.mockImplementation(async () => json({ epoch }));
    await TestBed.inject(ImportReviewService).choose(item as unknown as LocalImportItemRecord, 'server');
    post.mockImplementationOnce((_user, _path, body) => Promise.resolve(json({ requestId: body.requestId, epoch,
      results: [{ mutationId: body.mutations[0].mutationId, outcome: 'noop', acceptedRevision: '1' }] })))
      .mockResolvedValueOnce(registered()).mockResolvedValueOnce(json({ id: importId, status: 'completed' }));
    await TestBed.inject(ImportExchangeService).resume('account-a', importId);
    expect(await db['periodDays'].get(mutation.entityId)).toEqual(local);
    expect(await db['serverOutbox'].get('later')).toMatchObject({ status: 'pending', expectedRevision: '1', payload: local });
  });

  it('replays an explicit rejected-item exclusion and keeps the record local only', async () => {
    await db['accountBinding'].put({ ...(await db['accountBinding'].get('binding')), localSequence: 0 });
    const item = { ...(await db['localImportItems'].get([importId, itemId])), status: 'rejected', serverResult: { mutationId, outcome: 'rejected' } };
    await db['localImportItems'].put(item);
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'needs_review', progress: 1 });
    const local = { dateKey: mutation.entityId, year: 2026, month: 10, createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z' };
    await db['periodDays'].put(local);
    read.mockImplementation(async () => json({ epoch }));
    await TestBed.inject(ImportReviewService).exclude(item as unknown as LocalImportItemRecord);
    post.mockRejectedValueOnce(new TypeError('lost response')).mockImplementationOnce(() => Promise.resolve(json({ id: importId,
      status: 'completed', expectedItemCount: 1, processedItemCount: 1, acceptedItemCount: 0, conflictItemCount: 0, rejectedItemCount: 0, excludedItemCount: 1 })));
    const service = TestBed.inject(ImportExchangeService);
    await expect(service.resume('account-a', importId)).rejects.toThrow('lost response');
    await service.resume('account-a', importId);
    expect(post.mock.calls[0][2]).toEqual(post.mock.calls[1][2]);
    expect((await db['localImports'].get(importId))).toMatchObject({ progress: 1, state: 'queue_reconciled' });
    expect((await db['localImportItems'].get([importId, itemId]))).toMatchObject({ exclusion: { confirmed: true }, frozenMutation: mutation });
    expect((await db['serverOutbox'].toArray())[0]).toMatchObject({ status: 'excluded', entityId: mutation.entityId });
    expect(await db['periodDays'].get(mutation.entityId)).toEqual(local);
  });

  it('creates a new decision when the first resolution conflicts again, including a server deletion', async () => {
    const current = { kind: 'periodDay', entityId: mutation.entityId, revision: '1', deletedAt: null,
      serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: { dateKey: mutation.entityId } };
    const item = { ...(await db['localImportItems'].get([importId, itemId])), status: 'conflict', serverResult: { mutationId, outcome: 'conflict', current } };
    await db['localImportItems'].put(item);
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'needs_review', progress: 1 });
    read.mockImplementation(async () => json({ epoch }));
    const review = TestBed.inject(ImportReviewService);
    await review.choose(item as unknown as LocalImportItemRecord, 'local');
    post.mockImplementationOnce((_user, _path, body) => Promise.resolve(json({ requestId: body.requestId, epoch,
      results: [{ mutationId: body.mutations[0].mutationId, outcome: 'conflict', current: { ...current, revision: '2', deletedAt: '2026-02-01T00:00:00Z', payload: null } }] })));
    await TestBed.inject(ImportExchangeService).resume('account-a', importId);
    const updated = await db['localImportItems'].get([importId, itemId]);
    expect((await db['localImports'].get(importId))?.['state']).toBe('needs_review');
    await review.choose(updated as unknown as LocalImportItemRecord, 'server');
    const attempts = (await db['localImportItems'].get([importId, itemId]))?.['reviewAttempts'] as Array<{ mutation: { mutationId: string; operation: string; expectedRevision: string } }>;
    expect(attempts).toHaveLength(2);
    expect(attempts[1].mutation).toMatchObject({ operation: 'delete', expectedRevision: '2' });
    expect(attempts[1].mutation.mutationId).not.toBe(attempts[0].mutation.mutationId);
  });

  it('refuses to send a review operation modified after it was frozen', async () => {
    const current = { kind: 'periodDay', entityId: mutation.entityId, revision: '1', deletedAt: null,
      serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: { dateKey: mutation.entityId } };
    const item = { ...(await db['localImportItems'].get([importId, itemId])), status: 'conflict', serverResult: { mutationId, outcome: 'conflict', current } };
    await db['localImportItems'].put(item);
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'needs_review', progress: 1 });
    read.mockImplementation(async () => json({ epoch }));
    await TestBed.inject(ImportReviewService).choose(item as unknown as LocalImportItemRecord, 'local');
    const frozen = await db['localImportItems'].get([importId, itemId]);
    const attempts = frozen?.['reviewAttempts'] as Array<{ mutation: Record<string, unknown> }>;
    attempts[0].mutation['expectedRevision'] = '2';
    await db['localImportItems'].put({ ...frozen, reviewAttempts: attempts });
    await expect(TestBed.inject(ImportExchangeService).resume('account-a', importId)).rejects.toThrow('INVALID_FROZEN_IMPORT');
    expect(post).not.toHaveBeenCalled();
  });

  it('does not save a review receipt after the account changes in flight', async () => {
    const current = { kind: 'periodDay', entityId: mutation.entityId, revision: '1', deletedAt: null,
      serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: { dateKey: mutation.entityId } };
    const item = { ...(await db['localImportItems'].get([importId, itemId])), status: 'conflict', serverResult: { mutationId, outcome: 'conflict', current } };
    await db['localImportItems'].put(item);
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'needs_review', progress: 1 });
    read.mockImplementation(async () => json({ epoch }));
    await TestBed.inject(ImportReviewService).choose(item as unknown as LocalImportItemRecord, 'local');
    post.mockImplementationOnce((_user, _path, body) => {
      accountSession.set(null);
      return Promise.resolve(json({ requestId: body.requestId, epoch, results: [{ mutationId: body.mutations[0].mutationId, outcome: 'applied', acceptedRevision: '2' }] }));
    });
    await expect(TestBed.inject(ImportExchangeService).resume('account-a', importId)).rejects.toThrow('ACCOUNT_MISMATCH');
    const attempts = (await db['localImportItems'].get([importId, itemId]))?.['reviewAttempts'] as Array<{ result?: unknown }>;
    expect(attempts[0].result).toBeUndefined();
    expect((await db['localImports'].get(importId))).toMatchObject({ state: 'needs_review', progress: 1 });
  });

  it('rolls back a review receipt and replays its frozen operation after a local write failure', async () => {
    const current = { kind: 'periodDay', entityId: mutation.entityId, revision: '1', deletedAt: null,
      serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: { dateKey: mutation.entityId } };
    const item = { ...(await db['localImportItems'].get([importId, itemId])), status: 'conflict', serverResult: { mutationId, outcome: 'conflict', current } };
    await db['localImportItems'].put(item);
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'needs_review', progress: 1 });
    read.mockImplementation(async () => json({ epoch }));
    await TestBed.inject(ImportReviewService).choose(item as unknown as LocalImportItemRecord, 'local');
    const result = (body: { requestId: string; mutations: Array<{ mutationId: string }> }) => json({ requestId: body.requestId, epoch,
      results: [{ mutationId: body.mutations[0].mutationId, outcome: 'applied', acceptedRevision: '2' }] });
    post.mockImplementationOnce((_user, _path, body) => { db.failNextWrite('localImports'); return Promise.resolve(result(body)); })
      .mockImplementationOnce((_user, _path, body) => Promise.resolve(result(body)))
      .mockResolvedValueOnce(registered()).mockResolvedValueOnce(json({ id: importId, status: 'completed' }));
    const service = TestBed.inject(ImportExchangeService);
    await expect(service.resume('account-a', importId)).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    const attempts = (await db['localImportItems'].get([importId, itemId]))?.['reviewAttempts'] as Array<{ result?: unknown }>;
    expect(attempts[0].result).toBeUndefined();
    await service.resume('account-a', importId);
    expect(post.mock.calls[0][2].mutations).toEqual(post.mock.calls[1][2].mutations);
    expect((await db['localImports'].get(importId))).toMatchObject({ state: 'queue_reconciled', progress: 1 });
  });

  it('stops repeated completion after a manifest mismatch', async () => {
    post.mockResolvedValueOnce(registered()).mockImplementationOnce((_user, _path, body) => Promise.resolve(pushResult(body)))
      .mockRejectedValueOnce(new AccountApiError(409, 'IMPORT_MANIFEST_MISMATCH'));
    const service = TestBed.inject(ImportExchangeService);
    await expect(service.resume('account-a', importId)).rejects.toMatchObject({ code: 'IMPORT_MANIFEST_MISMATCH' });
    expect((await db['localImports'].get(importId))?.['state']).toBe('manifest_mismatch');
    await service.resume('account-a', importId);
    expect(post).toHaveBeenCalledTimes(3);
    expect((await db['localImportItems'].get([importId, itemId]))?.['frozenMutation']).toEqual(mutation);
  });

  it('inspects server progress after a mismatch without changing or sending the frozen set', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    const snapshot = async () => Promise.all(db.tables.map(async table => [table.name, await table.toArray()]));
    const before = await snapshot();
    read.mockImplementation(async () => json({ id: importId, expectedItemCount: 1, processedItemCount: 1,
      acceptedItemCount: 1, conflictItemCount: 0, rejectedItemCount: 0, excludedItemCount: 0, status: 'running' }));
    const result = await TestBed.inject(ImportExchangeService).inspectMismatch('account-a', importId);
    expect(result).toMatchObject({ expected: 1, processed: 1, accepted: 1, originalSetValid: true });
    expect(read).toHaveBeenCalledWith('account-a', `imports/${importId}`);
    expect(post).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
  });

  it('refuses to show recovery progress if the account changes during inspection', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    read.mockImplementation(async () => {
      accountSession.set(null);
      return json({ id: importId, expectedItemCount: 1, processedItemCount: 1,
        acceptedItemCount: 1, conflictItemCount: 0, rejectedItemCount: 0, excludedItemCount: 0 });
    });
    await expect(TestBed.inject(ImportExchangeService).inspectMismatch('account-a', importId)).rejects.toThrow('ACCOUNT_MISMATCH');
    expect((await db['localImports'].get(importId))?.['state']).toBe('manifest_mismatch');
    expect(post).not.toHaveBeenCalled();
  });

  it('restores a damaged original set from a verified backup only while server slots remain', async () => {
    const backup = await TestBed.inject(BackupService).export();
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].put({ ...(await db['localImportItems'].get([importId, itemId])), frozenMutation: { ...mutation, payload: { dateKey: '2026-01-01' } } });
    read.mockImplementation(async () => json({ id: importId, expectedItemCount: 1, processedItemCount: 0 }));
    await TestBed.inject(ImportExchangeService).restoreOriginalSet('account-a', importId, backup, true);
    expect(await db['localImportItems'].get([importId, itemId])).toMatchObject({ frozenMutation: mutation, status: 'pending' });
    expect(await db['localImports'].get(importId)).toMatchObject({ state: 'frozen', progress: 0 });
    expect(post).not.toHaveBeenCalled();
  });

  it('does not retry or replace the original set when all server slots were committed', async () => {
    const backup = await TestBed.inject(BackupService).export();
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    const before = await db['localImportItems'].toArray();
    read.mockImplementation(async () => json({ id: importId, expectedItemCount: 1, processedItemCount: 1 }));
    await expect(TestBed.inject(ImportExchangeService).restoreOriginalSet('account-a', importId, backup, true)).rejects.toThrow('IMPORT_RECOVERY_REVIEW_REQUIRED');
    expect(await db['localImportItems'].toArray()).toEqual(before);
    expect((await db['localImports'].get(importId))?.['state']).toBe('manifest_mismatch');
    expect(post).not.toHaveBeenCalled();
  });

  it('recovers the specific server exclusion when an older backup lacks the local decision', async () => {
    const backup = await TestBed.inject(BackupService).export();
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].delete([importId, itemId]);
    read.mockImplementation(async (_user: string, path: string) => {
      if (path === `imports/${importId}`) return json({ id: importId, expectedItemCount: 1, processedItemCount: 1 });
      if (path === 'sync/state') return json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '0' });
      return json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '0', serverHeadRevision: '0', nextCursor: 'cursor', hasMore: false, items: [] });
    });
    const service = TestBed.inject(ImportExchangeService);
    await service.restoreOriginalSet('account-a', importId, backup, true);
    post.mockImplementationOnce((_user, _path, body) => Promise.resolve(json({ requestId: body.requestId, epoch,
      results: [{ mutationId, outcome: 'rejected', importDisposition: 'excluded' }] })));
    await service.recoverKnownReceipts('account-a', importId, true);
    const comparison = await service.compareMismatch('account-a', importId, true);
    expect(comparison.rows[0]).toMatchObject({ entityId: mutation.entityId, excluded: true, decisionUnknown: false });
    const recoveryId = await service.freezeRecovery('account-a', importId, comparison, true);
    expect(await db['localImports'].get(recoveryId)).toMatchObject({ count: 0,
      recoveryExcluded: [{ kind: 'periodDay', entityId: mutation.entityId }] });
    expect((await db['localImportItems'].toArray()).filter(item => item['importId'] === recoveryId)).toHaveLength(0);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not prepare the old 28-day version when an accepted 33-day choice is missing from the backup', async () => {
    const frozenMutation = { mutationId, kind: 'cycleSettings', entityId: 'default', operation: 'create', expectedRevision: null,
      payload: { id: 'default', cycleLength: 28, periodLength: 5 }, importId, importItemId: itemId };
    const manifest = [{ itemId, mutationId, requestHash: await canonicalHash({ epoch, installationId, mutation: frozenMutation }) }];
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), manifest, manifestHash: await canonicalHash(manifest) });
    await db['localImportItems'].put({ importId, itemId, kind: 'cycleSettings', entityId: 'default', operation: 'upsert', payload: frozenMutation.payload,
      validation: 'pending', mutationId, status: 'pending', acknowledgedRevision: null, frozenMutation });
    const backup = await TestBed.inject(BackupService).export();
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].delete([importId, itemId]);
    const late = { mutationId: 'late', workspaceId: 'workspace', userId: 'account-a', kind: 'cycleSettings', entityId: 'default', operation: 'upsert',
      payload: { id: 'default', cycleLength: 35, periodLength: 5, updatedAt: '2026-01-02T00:00:00Z' }, localSequence: 1, status: 'pending', attempts: 0 };
    await db['serverOutbox'].put(late);
    const server = { kind: 'cycleSettings', entityId: 'default', revision: '2', deletedAt: null,
      serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: { id: 'default', cycleLength: 33, periodLength: 5 } };
    read.mockImplementation(async (_user: string, path: string) => {
      if (path === `imports/${importId}`) return json({ id: importId, expectedItemCount: 1, processedItemCount: 1 });
      if (path === 'sync/state') return json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '2' });
      return json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '2', serverHeadRevision: '2', nextCursor: 'cursor', hasMore: false, items: [server] });
    });
    const service = TestBed.inject(ImportExchangeService);
    await service.restoreOriginalSet('account-a', importId, backup, true);
    post.mockImplementationOnce((_user, _path, body) => Promise.resolve(json({ requestId: body.requestId, epoch,
      results: [{ mutationId, outcome: 'conflict', importDisposition: 'accepted', resolvedByMutationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', current: server }] })));
    await service.recoverKnownReceipts('account-a', importId, true);
    const comparison = await service.compareMismatch('account-a', importId, true);
    expect(comparison.rows[0]).toMatchObject({ local: { cycleLength: 28 }, candidate: null, decisionUnknown: true,
      resolvedBodyMissing: true, server: { payload: { cycleLength: 33 } } });
    await expect(service.freezeRecovery('account-a', importId, comparison, true)).rejects.toThrow('IMPORT_DISPOSITION_UNKNOWN');
    expect(await db['serverOutbox'].get('late')).toEqual(late);
    expect(await db['localImports'].count()).toBe(1);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('restores a confirmed 33-day decision from a newer backup after blocking the old 28-day copy', async () => {
    const frozenMutation = { mutationId, kind: 'cycleSettings', entityId: 'default', operation: 'create', expectedRevision: null,
      payload: { id: 'default', cycleLength: 28, periodLength: 5 }, importId, importItemId: itemId };
    const manifest = [{ itemId, mutationId, requestHash: await canonicalHash({ epoch, installationId, mutation: frozenMutation }) }];
    const importRecord = { ...(await db['localImports'].get(importId)), manifest, manifestHash: await canonicalHash(manifest) };
    const originalItem = { importId, itemId, kind: 'cycleSettings', entityId: 'default', operation: 'upsert', payload: frozenMutation.payload,
      validation: 'pending', mutationId, status: 'pending', acknowledgedRevision: null, frozenMutation };
    await db['localImports'].put(importRecord); await db['localImportItems'].put(originalItem);
    const service = TestBed.inject(ImportExchangeService); const backupService = TestBed.inject(BackupService);
    const oldBackup = await backupService.export();
    const decisionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const selected = { mutationId: decisionId, kind: 'cycleSettings', entityId: 'default', operation: 'update', expectedRevision: '2',
      payload: { id: 'default', cycleLength: 33, periodLength: 5 }, resolvesMutationId: mutationId };
    const attempt = { choice: 'server', mutation: selected, requestHash: await canonicalHash({ epoch, installationId, mutation: selected }),
      result: { mutationId: decisionId, outcome: 'noop', acceptedRevision: '2' } };
    const originalConflict = { mutationId, outcome: 'conflict' };
    await db['localImports'].put({ ...importRecord, state: 'needs_review', progress: 1 });
    await db['localImportItems'].put({ ...originalItem, status: 'conflict', serverResult: originalConflict, reviewAttempts: [attempt] });
    const freshBackup = await backupService.export();
    await db['localImportItems'].put({ ...originalItem, status: 'conflict', serverResult: originalConflict,
      reviewAttempts: [{ ...attempt, requestHash: '0'.repeat(64) }] });
    const badHashBackup = await backupService.export();
    const otherDecisionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const otherSelected = { ...selected, mutationId: otherDecisionId };
    await db['localImportItems'].put({ ...originalItem, status: 'conflict', serverResult: originalConflict,
      reviewAttempts: [{ ...attempt, mutation: otherSelected, requestHash: await canonicalHash({ epoch, installationId, mutation: otherSelected }),
        result: { ...attempt.result, mutationId: otherDecisionId } }] });
    const wrongIdBackup = await backupService.export();
    await db['localImports'].put({ ...importRecord, state: 'manifest_mismatch' });
    await db['localImportItems'].delete([importId, itemId]);
    const server = { kind: 'cycleSettings', entityId: 'default', revision: '2', deletedAt: null,
      serverCreatedAt: '2026-01-01T00:00:00Z', serverUpdatedAt: '2026-01-01T00:00:00Z', payload: selected.payload };
    read.mockImplementation(async (_user: string, path: string) => {
      if (path === `imports/${importId}`) return json({ id: importId, expectedItemCount: 1, processedItemCount: 1 });
      if (path === 'sync/state') return json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '2' });
      return json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '2', serverHeadRevision: '2', nextCursor: 'cursor', hasMore: false, items: [server] });
    });
    await service.restoreOriginalSet('account-a', importId, oldBackup, true);
    post.mockImplementationOnce((_user, _path, body) => Promise.resolve(json({ requestId: body.requestId, epoch,
      results: [{ ...originalConflict, importDisposition: 'accepted', resolvedByMutationId: decisionId, current: server }] })));
    await service.recoverKnownReceipts('account-a', importId, true);
    const blocked = await service.compareMismatch('account-a', importId, true);
    expect(blocked.rows[0]).toMatchObject({ local: { cycleLength: 28 }, candidate: null, resolvedBodyMissing: true });
    await expect(service.freezeRecovery('account-a', importId, blocked, true)).rejects.toThrow('IMPORT_DISPOSITION_UNKNOWN');
    await expect(service.restoreOriginalSet('account-a', importId, wrongIdBackup, true)).rejects.toThrow('IMPORT_RECOVERY_REVIEW_REQUIRED');
    await expect(service.restoreOriginalSet('account-a', importId, badHashBackup, true)).rejects.toThrow('IMPORT_BACKUP_OUTDATED');
    expect(post).toHaveBeenCalledTimes(1);
    post.mockImplementationOnce((_user, _path, body) => Promise.resolve(json({ requestId: body.requestId, epoch,
      results: [{ mutationId: decisionId, outcome: 'noop', acceptedRevision: '3' }] })));
    await expect(service.restoreOriginalSet('account-a', importId, freshBackup, true)).rejects.toThrow('IMPORT_BACKUP_OUTDATED');
    expect((await db['localImportItems'].get([importId, itemId]))?.['reviewAttempts']).toBeUndefined();
    post.mockImplementationOnce((_user, _path, body) => Promise.resolve(json({ requestId: body.requestId, epoch,
      results: [{ mutationId: decisionId, outcome: 'noop', acceptedRevision: '2' }] })));
    await service.restoreOriginalSet('account-a', importId, freshBackup, true);
    expect(post.mock.calls[1][2].mutations).toEqual([selected]);
    expect(post.mock.calls[2][2].mutations).toEqual([selected]);
    expect((await db['localImportItems'].get([importId, itemId]))?.['reviewAttempts']).toMatchObject([attempt]);
    const reviewed = await service.compareMismatch('account-a', importId, true);
    expect(reviewed.rows[0]).toMatchObject({ decisionUnknown: false, candidate: { cycleLength: 33 } });
    const id = await service.freezeRecovery('account-a', importId, reviewed, true);
    expect(await db['localImports'].get(id)).toMatchObject({ count: 0, recoveryBases: [{ revision: '2' }] });
    expect((await db['localImportItems'].toArray()).filter(row => row['importId'] === id)).toHaveLength(0);
  });

  it('accepts a saved decision only when its verified body matches the server resolution ID', async () => {
    const chosenId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const chosen = { mutationId: chosenId, kind: mutation.kind, entityId: mutation.entityId, operation: 'update', expectedRevision: '1',
      payload: mutation.payload, resolvesMutationId: mutationId };
    const current = { ...(await db['localImportItems'].get([importId, itemId])), status: 'conflict',
      serverResult: { mutationId, outcome: 'conflict' }, recoveredReceipt: { mutationId, outcome: 'conflict', importDisposition: 'accepted', resolvedByMutationId: chosenId },
      receiptRecoveryChecked: true, reviewAttempts: [{ choice: 'server', mutation: chosen,
        requestHash: await canonicalHash({ epoch, installationId, mutation: chosen }), result: { mutationId: chosenId, outcome: 'noop', acceptedRevision: '1' } }] };
    await db['localImportItems'].put(current);
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch', progress: 1 });
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '0' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '0', serverHeadRevision: '0', nextCursor: 'cursor', hasMore: false, items: [] }));
    const service = TestBed.inject(ImportExchangeService);
    const comparison = await service.compareMismatch('account-a', importId, true);
    expect(comparison.rows[0]).toMatchObject({ decisionUnknown: false, candidate: mutation.payload });
    await db['localImportItems'].put({ ...current, recoveredReceipt: { ...current.recoveredReceipt, resolvedByMutationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' } });
    const changed = await service.compareMismatch('account-a', importId, true);
    expect(changed.rows[0]).toMatchObject({ decisionUnknown: true, resolvedBodyMissing: true, candidate: null });
    await db['localImportItems'].put({ ...current, reviewAttempts: [{ ...current.reviewAttempts[0], requestHash: '0'.repeat(64) }] });
    const alteredBody = await service.compareMismatch('account-a', importId, true);
    expect(alteredBody.rows[0]).toMatchObject({ decisionUnknown: true, resolvedBodyMissing: true, candidate: null });
  });

  it('refuses recovery without a matching backup or intact original set', async () => {
    const original = await db['localImports'].get(importId);
    await db['localImports'].delete(importId);
    await db['localImportItems'].delete([importId, itemId]);
    const unrelatedBackup = await TestBed.inject(BackupService).export();
    await db['localImports'].put({ ...original, state: 'manifest_mismatch' });
    const later = { mutationId: 'late', workspaceId: 'workspace', userId: 'account-a', kind: 'periodDay', entityId: mutation.entityId,
      operation: 'delete', payload: null, localSequence: 1, status: 'pending', attempts: 0 };
    await db['serverOutbox'].put(later);
    const service = TestBed.inject(ImportExchangeService);
    await expect(service.restoreOriginalSet('account-a', importId, unrelatedBackup, true)).rejects.toThrow('IMPORT_BACKUP_OUTDATED');
    await expect(service.compareMismatch('account-a', importId, true)).rejects.toThrow('INVALID_FROZEN_IMPORT');
    expect(await db['serverOutbox'].get('late')).toEqual(later);
    expect((await db['localImports'].get(importId))?.['state']).toBe('manifest_mismatch');
    expect(post).not.toHaveBeenCalled();
  });

  it.each([undefined, 'unresolved'])('blocks recovery when the prior item decision is %s', async disposition => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].put({ ...(await db['localImportItems'].get([importId, itemId])), receiptRecoveryChecked: true,
      recoveredReceipt: { mutationId, outcome: 'rejected', ...(disposition ? { importDisposition: disposition } : {}) } });
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '0' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '0', serverHeadRevision: '0', nextCursor: 'cursor', hasMore: false, items: [] }));
    const service = TestBed.inject(ImportExchangeService);
    const comparison = await service.compareMismatch('account-a', importId, true);
    expect(comparison.rows[0]).toMatchObject({ decisionUnknown: true });
    await expect(service.freezeRecovery('account-a', importId, comparison, true)).rejects.toThrow('IMPORT_DISPOSITION_UNKNOWN');
    expect(await db['localImports'].count()).toBe(1);
    expect(post).not.toHaveBeenCalled();
  });

  it('blocks recovery when the original mutation has no confirmed server receipt', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].put({ ...(await db['localImportItems'].get([importId, itemId])), receiptRecoveryChecked: true });
    read.mockImplementation(async (_user: string, path: string) => path === 'sync/state'
      ? json({ protocolVersion: 1, schemaVersion: 1, epoch, currentRevision: '0' })
      : json({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '0', serverHeadRevision: '0', nextCursor: 'cursor', hasMore: false, items: [] }));
    const service = TestBed.inject(ImportExchangeService);
    const comparison = await service.compareMismatch('account-a', importId, true);
    expect(comparison.rows[0]).toMatchObject({ decisionUnknown: true });
    await expect(service.freezeRecovery('account-a', importId, comparison, true)).rejects.toThrow('IMPORT_DISPOSITION_UNKNOWN');
    expect(post).not.toHaveBeenCalled();
  });

  it('restores a missing verified original from backup without retrying a fully processed import', async () => {
    const backup = await TestBed.inject(BackupService).export();
    const original = await db['localImports'].get(importId);
    await db['localImports'].put({ ...original, state: 'manifest_mismatch' });
    await db['localImportItems'].delete([importId, itemId]);
    read.mockImplementation(async () => json({ id: importId, expectedItemCount: 1, processedItemCount: 1 }));
    const service = TestBed.inject(ImportExchangeService);
    await service.restoreOriginalSet('account-a', importId, backup, true);
    expect(await db['localImports'].get(importId)).toMatchObject({ state: 'manifest_mismatch', manifestHash: original?.['manifestHash'] });
    expect(await db['localImportItems'].get([importId, itemId])).toMatchObject({ frozenMutation: mutation, status: 'pending' });
    expect(post).not.toHaveBeenCalled();
    post.mockImplementationOnce((_user, _path, body) => Promise.resolve(pushResult(body)));
    await service.recoverKnownReceipts('account-a', importId, true);
    expect(post.mock.calls[0][2].mutations).toEqual([mutation]);
    expect((await db['localImportItems'].get([importId, itemId]))?.['recoveredReceipt']).toMatchObject({ outcome: 'applied', acceptedRevision: '1' });
  });

  it('rolls back restoring a missing original if the import record cannot be saved', async () => {
    const backup = await TestBed.inject(BackupService).export();
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch' });
    await db['localImportItems'].delete([importId, itemId]);
    read.mockImplementation(async () => json({ id: importId, expectedItemCount: 1, processedItemCount: 1 }));
    db.failNextWrite('localImports');
    await expect(TestBed.inject(ImportExchangeService).restoreOriginalSet('account-a', importId, backup, true)).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await db['localImportItems'].get([importId, itemId])).toBeUndefined();
    expect((await db['localImports'].get(importId))?.['state']).toBe('manifest_mismatch');
    expect(post).not.toHaveBeenCalled();
  });

  it('retains existing receipts and later local edits while restoring a damaged full import', async () => {
    const backup = await TestBed.inject(BackupService).export();
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), state: 'manifest_mismatch', progress: 1 });
    const receipt = { mutationId, outcome: 'applied', acceptedRevision: '1' };
    await db['localImportItems'].put({ ...(await db['localImportItems'].get([importId, itemId])), status: 'applied', acknowledgedRevision: '1',
      serverResult: receipt, recoveredReceipt: receipt, receiptRecoveryChecked: true,
      frozenMutation: { ...mutation, payload: { dateKey: '2026-01-01' } } });
    const later = { mutationId: 'later', workspaceId: 'workspace', userId: 'account-a', kind: 'periodDay', entityId: mutation.entityId,
      operation: 'delete', payload: null, localSequence: 1, status: 'pending', attempts: 0 };
    await db['serverOutbox'].put(later);
    read.mockImplementation(async () => json({ id: importId, expectedItemCount: 1, processedItemCount: 1 }));
    await TestBed.inject(ImportExchangeService).restoreOriginalSet('account-a', importId, backup, true);
    expect(await db['localImportItems'].get([importId, itemId])).toMatchObject({ frozenMutation: mutation,
      serverResult: receipt, recoveredReceipt: receipt, receiptRecoveryChecked: true });
    expect(await db['serverOutbox'].get('later')).toEqual(later);
    expect((await db['localImports'].get(importId))?.['state']).toBe('manifest_mismatch');
    expect(post).not.toHaveBeenCalled();
  });

  it('rolls back the receipt when progress cannot be stored, then replays the same mutation', async () => {
    post.mockResolvedValueOnce(registered()).mockImplementationOnce((_user, _path, body) => {
      db.failNextWrite('localImports');
      return Promise.resolve(pushResult(body));
    }).mockResolvedValueOnce(registered()).mockImplementationOnce((_user, _path, body) => Promise.resolve(pushResult(body)))
      .mockResolvedValueOnce(json({ id: importId, status: 'completed' }));
    const service = TestBed.inject(ImportExchangeService);
    await expect(service.resume('account-a', importId)).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect((await db['localImportItems'].get([importId, itemId]))?.['status']).toBe('pending');
    expect((await db['localImports'].get(importId))?.['progress']).toBe(0);
    await service.resume('account-a', importId);
    expect(post.mock.calls[1][2].mutations).toEqual(post.mock.calls[3][2].mutations);
    expect((await db['localImports'].get(importId))?.['progress']).toBe(1);
  });

  it('does not send another account’s frozen import', async () => {
    await expect(TestBed.inject(ImportExchangeService).resume('account-b', importId)).rejects.toThrow('ACCOUNT_MISMATCH');
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses to register or send if a frozen mutation changed', async () => {
    const old = await db['localImportItems'].get([importId, itemId]);
    await db['localImportItems'].put({ ...old, frozenMutation: { ...mutation, payload: { dateKey: mutation.entityId, extra: 'changed' } } });
    const before = await db['localImportItems'].get([importId, itemId]);
    await expect(TestBed.inject(ImportExchangeService).resume('account-a', importId)).rejects.toThrow('INVALID_FROZEN_IMPORT');
    expect(post).not.toHaveBeenCalled();
    expect(await db['localImportItems'].get([importId, itemId])).toEqual(before);
    expect((await db['localImports'].get(importId))?.['progress']).toBe(0);
  });

  it('refuses to register or send if the frozen manifest changed', async () => {
    const old = await db['localImports'].get(importId);
    await db['localImports'].put({ ...old, manifestHash: '0'.repeat(64) });
    await expect(TestBed.inject(ImportExchangeService).resume('account-a', importId)).rejects.toThrow('INVALID_FROZEN_IMPORT');
    expect(post).not.toHaveBeenCalled();
    expect((await db['localImportItems'].get([importId, itemId]))?.['status']).toBe('pending');
  });

  it('restarts reconciliation without repeating server completion after a local write failure', async () => {
    await db['localImports'].put({ ...(await db['localImports'].get(importId)), localSequenceBoundary: 1 });
    await db['serverOutbox'].put({ mutationId: 'local-old', workspaceId: 'workspace', userId: null,
      kind: 'periodDay', entityId: mutation.entityId, operation: 'upsert', payload: mutation.payload,
      expectedRevision: null, predecessorMutationId: null, localSequence: 1, status: 'pending', attempts: 0 });
    post.mockResolvedValueOnce(registered()).mockImplementationOnce((_user, _path, body) => Promise.resolve(pushResult(body)))
      .mockImplementationOnce(() => { db.failNextWrite('serverOutbox'); return Promise.resolve(json({ id: importId, status: 'completed' })); });
    const service = TestBed.inject(ImportExchangeService);
    await expect(service.resume('account-a', importId)).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect((await db['localImports'].get(importId))?.['state']).toBe('server_completed');
    expect((await db['serverOutbox'].get('local-old'))?.['status']).toBe('pending');
    await service.resume('account-a', importId);
    expect(post).toHaveBeenCalledTimes(3);
    expect((await db['localImports'].get(importId))?.['state']).toBe('queue_reconciled');
    expect((await db['serverOutbox'].get('local-old'))?.['status']).toBe('acknowledged');
  });

  it('does not save a response after the session changes in flight', async () => {
    post.mockResolvedValueOnce(registered()).mockImplementationOnce((_user, _path, body) => {
      accountSession.set(null);
      return Promise.resolve(pushResult(body));
    });
    await expect(TestBed.inject(ImportExchangeService).resume('account-a', importId)).rejects.toThrow('ACCOUNT_MISMATCH');
    expect((await db['localImportItems'].get([importId, itemId]))?.['status']).toBe('pending');
    expect((await db['localImports'].get(importId))?.['progress']).toBe(0);
  });

  it('accepts a noop with the largest PostgreSQL revision', async () => {
    post.mockResolvedValueOnce(registered()).mockImplementationOnce((_user, _path, body) => Promise.resolve(json({
      requestId: body.requestId, epoch, results: [{ mutationId, outcome: 'noop', acceptedRevision: '9223372036854775807' }],
    }))).mockResolvedValueOnce(json({ id: importId, status: 'completed' }));
    await TestBed.inject(ImportExchangeService).resume('account-a', importId);
    expect((await db['localImportItems'].get([importId, itemId]))?.['acknowledgedRevision']).toBe('9223372036854775807');
  });

  it.each([
    { name: 'array outcome', result: { outcome: ['applied'] } },
    { name: 'array outcome with revision', result: { outcome: ['applied'], acceptedRevision: '1' } },
    { name: 'unknown outcome', result: { outcome: 'unknown', acceptedRevision: '1' } },
    { name: 'null outcome', result: { outcome: null } },
    { name: 'applied without revision', result: { outcome: 'applied' } },
    { name: 'noop without revision', result: { outcome: 'noop' } },
    { name: 'zero revision', result: { outcome: 'applied', acceptedRevision: '0' } },
    { name: 'leading zero revision', result: { outcome: 'noop', acceptedRevision: '01' } },
    { name: 'numeric revision', result: { outcome: 'applied', acceptedRevision: 1 } },
    { name: 'array revision', result: { outcome: 'noop', acceptedRevision: ['1'] } },
    { name: 'overflow revision', result: { outcome: 'applied', acceptedRevision: '9223372036854775808' } },
  ])('rejects $name without changing local data and replays the same mutation', async ({ result }) => {
    await db['periodDays'].put({ dateKey: '2026-11-01', notes: 'local candidate' });
    await db['serverOutbox'].put({ mutationId: 'local-later', payload: 'preserve local changes' });
    const snapshot = async () => Promise.all(db.tables.map(async table => [table.name, await table.toArray()]));
    const before = await snapshot();
    post.mockResolvedValueOnce(registered()).mockImplementationOnce((_user, _path, body) => Promise.resolve(json({
      requestId: body.requestId, epoch, results: [{ mutationId, ...result }],
    }))).mockResolvedValueOnce(registered())
      .mockImplementationOnce((_user, _path, body) => Promise.resolve(pushResult(body)))
      .mockResolvedValueOnce(json({ id: importId, status: 'completed' }));
    const service = TestBed.inject(ImportExchangeService);
    await expect(service.resume('account-a', importId)).rejects.toThrow('INVALID_PUSH_RESPONSE');
    expect(await snapshot()).toEqual(before);
    expect((await db['localImportItems'].get([importId, itemId]))?.['status']).toBe('pending');
    expect((await db['localImports'].get(importId))?.['progress']).toBe(0);
    await service.resume('account-a', importId);
    expect(post.mock.calls[1][2].mutations).toEqual(post.mock.calls[3][2].mutations);
    expect(post.mock.calls[3][2].mutations[0].mutationId).toBe(mutationId);
    expect((await db['localImportItems'].get([importId, itemId]))?.['acknowledgedRevision']).toBe('1');
    expect((await db['localImports'].get(importId))?.['progress']).toBe(1);
    expect(await db['periodDays'].get('2026-11-01')).toEqual({ dateKey: '2026-11-01', notes: 'local candidate' });
    expect(await db['serverOutbox'].get('local-later')).toEqual({ mutationId: 'local-later', payload: 'preserve local changes' });
  });
});
