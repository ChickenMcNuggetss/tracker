import { webcrypto } from 'node:crypto';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { mockTransactionDb as db } from '../../../../test-support/mock-transaction-db';
import { AccountService } from '../account/account.service';
import { ServerPullRepository } from '../db/server-pull.repository';
import { AccountSyncService } from './account-sync.service';
import { ConflictResolutionService } from './conflict-resolution.service';
import { CyclePrediction } from '../services/cycle-prediction';
import { LocalMutationRepository } from '../db/local-mutation.repository';
import { StorageStatusService } from '../db/storage-status.service';
import type { ServerConflictRecord } from '../db/tracker-db';

vi.mock('../db/tracker-db', async () => ({ db: (await import('../../../../test-support/mock-transaction-db')).mockTransactionDb }));
const session = { user: { id: 'user', email: 'a@example.test' }, session: { id: 'session', installationId: 'installation' } };
const binding = { id: 'binding', userId: 'user', workspaceId: 'workspace', installationId: 'installation', transportMode: 'https', pendingLogout: false, localSequence: 2, schemaVersion: 5 };
const epoch = '44444444-4444-4444-8444-444444444444';
const row = { mutationId: 'one', workspaceId: 'workspace', userId: 'user', kind: 'cycleSettings', entityId: 'default', operation: 'upsert', payload: { id: 'default', cycleLength: 28, periodLength: 5, updatedAt: '2026-11-09T00:00:00Z' }, expectedRevision: '9', baseDeleted: false, predecessorMutationId: null, localSequence: 1, status: 'pending', attempts: 0, acknowledgedRevision: null, importId: null, itemId: null, nextAttemptAt: null, lastErrorCode: null, lastErrorFields: [] };
const json = (value: unknown) => new Response(JSON.stringify(value));

describe('ordinary account exchange', () => {
  const account = { session: signal<typeof session | null>(session), syncPost: vi.fn(), syncRead: vi.fn(), renewSyncSession: vi.fn(), withVerifiedSyncSession: vi.fn() };
  const applyPage = vi.fn();
  beforeEach(async () => {
    db.reset(); account.session.set(session); account.syncPost.mockReset(); account.syncRead.mockReset(); account.renewSyncSession.mockReset(); account.withVerifiedSyncSession.mockReset(); applyPage.mockReset();
    vi.stubGlobal('crypto', webcrypto);
    await db['accountBinding'].put(binding);
    await db['localImports'].put({ importId: 'import', workspaceId: 'workspace', userId: 'user', installationId: 'installation', epoch, state: 'queue_reconciled' });
    TestBed.configureTestingModule({ providers: [{ provide: AccountService, useValue: account }, { provide: ServerPullRepository, useValue: { applyPage } },
      { provide: CyclePrediction, useValue: { calculatePredictions: vi.fn() } }, { provide: StorageStatusService, useValue: { reportWriteFailure: vi.fn() } }] });
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.unstubAllGlobals(); });
  const service = () => TestBed.inject(AccountSyncService) as unknown as { push: (binding: unknown, session: unknown, epoch: string, row: unknown) => Promise<void>; exchange: (binding: unknown, session: unknown) => Promise<void> };
  const ok = (_user: unknown, _path: unknown, body: { requestId: string; mutations: Array<{ mutationId: string }> }) => Promise.resolve(json({ requestId: body.requestId, epoch, results: [{ mutationId: body.mutations[0].mutationId, outcome: 'applied', acceptedRevision: '10' }] }));

  it('replays the same frozen mutation after a lost response and restart', async () => {
    await db['serverOutbox'].put(row);
    account.syncPost.mockRejectedValueOnce(new TypeError('lost')).mockImplementationOnce(ok);
    await expect(service().push(binding, session, epoch, row)).rejects.toThrow('lost');
    const frozen = await db['serverOutbox'].get('one');
    expect(frozen?.['status']).toBe('sending');
    const restarted = TestBed.runInInjectionContext(() => new AccountSyncService()) as unknown as ReturnType<typeof service>;
    await restarted.push(binding, session, epoch, frozen);
    expect(account.syncPost.mock.calls[0][2].mutations).toEqual(account.syncPost.mock.calls[1][2].mutations);
    expect((await db['serverOutbox'].get('one'))?.['acknowledgedRevision']).toBe('10');
  });

  it('preserves a later edit and releases its dependency with the accepted revision', async () => {
    await db['serverOutbox'].put(row);
    await db['serverOutbox'].put({ ...row, mutationId: 'two', localSequence: 2, status: 'draft', predecessorMutationId: 'one', payload: { ...row.payload, cycleLength: 30 } });
    account.syncPost.mockImplementation(ok);
    await service().push(binding, session, epoch, row);
    expect(await db['serverOutbox'].get('two')).toMatchObject({ status: 'pending', predecessorMutationId: null, expectedRevision: '10', baseDeleted: false, payload: { cycleLength: 30 } });
  });

  it('preserves a dependent edit if saving the acknowledgement fails', async () => {
    await db['serverOutbox'].put(row);
    await db['serverOutbox'].put({ ...row, mutationId: 'two', localSequence: 2, status: 'draft', predecessorMutationId: 'one' });
    account.syncPost.mockImplementation(async (...args) => { db.failNextWrite('serverOutbox'); return ok(args[0], args[1], args[2]); });
    await expect(service().push(binding, session, epoch, row)).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect((await db['serverOutbox'].get('one'))?.['status']).toBe('sending');
    expect((await db['serverOutbox'].get('two'))?.['predecessorMutationId']).toBe('one');
  });

  it('uses restore after a confirmed deletion', async () => {
    const restored = { ...row, baseDeleted: true };
    await db['serverOutbox'].put(restored); account.syncPost.mockImplementation(ok);
    await service().push(binding, session, epoch, restored);
    expect(account.syncPost.mock.calls[0][2].mutations[0].operation).toBe('restore');
  });

  it('keeps the local and server versions when a push conflicts', async () => {
    await db['serverOutbox'].put(row);
    account.syncPost.mockImplementation(async (_user, _path, body) => json({ requestId: body.requestId, epoch,
      results: [{ mutationId: 'one', outcome: 'conflict', current: { kind: 'cycleSettings', entityId: 'default', revision: '11', deletedAt: null, payload: { id: 'default', cycleLength: 31, periodLength: 5 } } }] }));
    await expect(service().push(binding, session, epoch, row)).rejects.toThrow('SYNC_REVIEW_REQUIRED');
    expect(await db['serverOutbox'].get('one')).toMatchObject({ status: 'conflict', payload: { cycleLength: 28 }, serverResult: { outcome: 'conflict' } });
    expect((await db['serverConflicts'].toArray())[0]).toMatchObject({ localCandidate: { cycleLength: 28 }, serverCandidate: { cycleLength: 31 }, serverRevision: '11' });
  });

  it('uses the latest dependent deletion when a push conflicts', async () => {
    await db['serverOutbox'].put(row);
    await db['serverOutbox'].put({ ...row, mutationId: 'two', operation: 'delete', payload: null, status: 'draft', predecessorMutationId: 'one', localSequence: 2 });
    account.syncPost.mockImplementation(async (_user, _path, body) => json({ requestId: body.requestId, epoch,
      results: [{ mutationId: 'one', outcome: 'conflict', current: { kind: 'cycleSettings', entityId: 'default', revision: '11', deletedAt: null, payload: { id: 'default', cycleLength: 31, periodLength: 5 } } }] }));
    await expect(service().push(binding, session, epoch, row)).rejects.toThrow('SYNC_REVIEW_REQUIRED');
    expect((await db['serverConflicts'].toArray())[0]).toMatchObject({ mutationId: 'one', localCandidate: null, serverCandidate: { cycleLength: 31 } });
  });

  it('does not apply a response after a different account signs in', async () => {
    await db['serverOutbox'].put(row);
    account.syncPost.mockImplementation(async (...args) => { account.session.set(null); return ok(args[0], args[1], args[2]); });
    await expect(service().push(binding, session, epoch, row)).rejects.toThrow('ACCOUNT_MISMATCH');
    expect((await db['serverOutbox'].get('one'))?.['status']).toBe('sending');
  });

  it('initializes state only for the reconciled import and pulls without a cursor', async () => {
    account.syncRead.mockResolvedValueOnce(json({ protocolVersion: 1, schemaVersion: 1, epoch }));
    account.syncRead.mockResolvedValueOnce(json({ hasMore: false }));
    await service().exchange(binding, session);
    expect(account.syncRead.mock.calls[1][1]).toBe('sync/pull');
    expect((await db['serverSyncState'].get('user'))?.['bootstrapState']).toBe('completed');
    expect(applyPage).toHaveBeenCalledOnce();
  });

  it('stops when the workspace contains another owner’s pending operation', async () => {
    await db['serverOutbox'].put({ ...row, userId: 'different-account' });
    account.syncRead.mockResolvedValueOnce(json({ protocolVersion: 1, schemaVersion: 1, epoch }));
    await expect(service().exchange(binding, session)).rejects.toThrow('SYNC_REVIEW_REQUIRED');
    expect(account.syncPost).not.toHaveBeenCalled();
    expect((await db['serverOutbox'].get('one'))?.['status']).toBe('pending');
  });

  it('pauses ordinary exchange until a recovery import is reconciled', async () => {
    await db['localImports'].put({ importId: 'recovery', recoveryOf: 'old', workspaceId: 'workspace', userId: 'user',
      installationId: 'installation', epoch, state: 'running' });
    await db['serverOutbox'].put(row);
    account.syncRead.mockResolvedValueOnce(json({ protocolVersion: 1, schemaVersion: 1, epoch }));
    await expect(service().exchange(binding, session)).rejects.toThrow('SYNC_REVIEW_REQUIRED');
    expect(account.syncPost).not.toHaveBeenCalled();
    expect(await db['serverOutbox'].get('one')).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('allows only one exchange for the workspace across two coordinators', async () => {
    let held = false;
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, work: (lock: object | null) => Promise<unknown>) => {
      if (held) return work(null);
      held = true;
      try { return await work({}); } finally { held = false; }
    } } });
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const inside = new Promise<void>(resolve => { entered = resolve; });
    account.withVerifiedSyncSession.mockImplementation(async () => { entered(); await waiting; });
    const first = TestBed.runInInjectionContext(() => new AccountSyncService());
    const second = TestBed.runInInjectionContext(() => new AccountSyncService());
    const invoke = (value: AccountSyncService) => (value as unknown as { run: () => Promise<void> }).run();
    const running = invoke(first);
    await inside;
    await invoke(second);
    expect(account.withVerifiedSyncSession).toHaveBeenCalledOnce();
    expect(second.status()).toBe('waiting');
    release();
    await running;
  });

  it('resolves, retries the new mutation after a lost response and syncs a later edit', async () => {
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, work: (lock: object) => Promise<unknown>) => work({}) } });
    account.withVerifiedSyncSession.mockImplementation(async (_id, work) => work());
    account.syncRead.mockImplementation(async (_user, path) => json(path === 'sync/state' ? { protocolVersion: 1, schemaVersion: 1, epoch } : { hasMore: false }));
    await db['serverSyncState'].put({ userId: 'user', epoch, cursor: '', bootstrapState: 'completed' });
    const old = { ...row, status: 'conflict', frozenMutation: { mutationId: 'one', operation: 'update' }, frozenEpoch: epoch };
    const conflict = { conflictId: 'conflict', userId: 'user', workspaceId: 'workspace', mutationId: 'one', kind: 'cycleSettings', entityId: 'default',
      baseRevision: '9', basePayload: null, localCandidate: row.payload, serverCandidate: { id: 'default', cycleLength: 31, periodLength: 5 },
      serverRevision: '11', serverDeletedAt: null, status: 'unresolved', createdAt: '2026-01-01T00:00:00Z', resolvedAt: null, resolutionMutationId: null } as ServerConflictRecord;
    await db['serverOutbox'].put(old); await db['serverConflicts'].put(conflict);
    await TestBed.inject(ConflictResolutionService).resolve(conflict, 'local');
    const saved = await db['serverConflicts'].get('conflict');
    const resolutionId = saved?.['resolutionMutationId'];
    const later = { ...row.payload, cycleLength: 32 };
    await TestBed.inject(LocalMutationRepository).write('cycleSettings', 'default', 'upsert', later, () => db['cycleSettings'].put(later));
    let acceptedRevision = 11;
    account.syncPost.mockRejectedValueOnce(new TypeError('lost response')).mockImplementation(async (_user, _path, body) =>
      json({ requestId: body.requestId, epoch, results: [{ mutationId: body.mutations[0].mutationId, outcome: 'applied', acceptedRevision: String(++acceptedRevision) }] }));
    await expect(service().exchange(binding, session)).rejects.toThrow('lost response');
    const restarted = TestBed.runInInjectionContext(() => new AccountSyncService()) as unknown as ReturnType<typeof service>;
    await restarted.exchange(binding, session);
    expect(account.syncPost.mock.calls[0][2].mutations).toEqual(account.syncPost.mock.calls[1][2].mutations);
    expect(account.syncPost.mock.calls[0][2].mutations[0].mutationId).toBe(resolutionId);
    expect((await db['serverOutbox'].get(resolutionId))?.['status']).toBe('acknowledged');
    expect((await db['serverOutbox'].get('one'))?.['frozenMutation']).toEqual(old.frozenMutation);
    expect(await db['cycleSettings'].get('default')).toEqual(later);
    expect(account.syncPost).toHaveBeenCalledTimes(3);
    expect(account.syncPost.mock.calls[2][2].mutations[0].expectedRevision).toBe('12');
    expect(applyPage).toHaveBeenCalledOnce();
  });

  it('requires a new choice when the resolution itself conflicts', async () => {
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, work: (lock: object) => Promise<unknown>) => work({}) } });
    account.withVerifiedSyncSession.mockImplementation(async (_id, work) => work());
    account.syncRead.mockImplementation(async () => json({ protocolVersion: 1, schemaVersion: 1, epoch }));
    await db['serverSyncState'].put({ userId: 'user', epoch, cursor: '', bootstrapState: 'completed' });
    await db['serverOutbox'].put({ ...row, status: 'conflict' });
    const conflict = { conflictId: 'first', userId: 'user', workspaceId: 'workspace', mutationId: 'one', kind: 'cycleSettings', entityId: 'default',
      baseRevision: '9', basePayload: null, localCandidate: row.payload, serverCandidate: { id: 'default', cycleLength: 31, periodLength: 5 },
      serverRevision: '11', serverDeletedAt: null, status: 'unresolved', createdAt: '2026-01-01T00:00:00Z', resolvedAt: null, resolutionMutationId: null } as ServerConflictRecord;
    await db['serverConflicts'].put(conflict);
    await TestBed.inject(ConflictResolutionService).resolve(conflict, 'local');
    const resolutionId = (await db['serverConflicts'].get('first'))?.['resolutionMutationId'];
    account.syncPost.mockImplementation(async (_user, _path, body) => json({ requestId: body.requestId, epoch,
      results: [{ mutationId: resolutionId, outcome: 'conflict', current: { kind: 'cycleSettings', entityId: 'default', revision: '12', deletedAt: null,
        payload: { id: 'default', cycleLength: 33, periodLength: 5 } } }] }));
    await expect(service().exchange(binding, session)).rejects.toThrow('SYNC_REVIEW_REQUIRED');
    expect(await db['serverConflicts'].get('first')).toMatchObject({ status: 'resolved', resolutionMutationId: resolutionId });
    expect((await db['serverConflicts'].where('[userId+status]').equals(['user', 'unresolved']).toArray())[0])
      .toMatchObject({ mutationId: resolutionId, serverRevision: '12', serverCandidate: { cycleLength: 33 } });
    expect((await db['serverOutbox'].get(resolutionId))?.['status']).toBe('conflict');
  });
});
