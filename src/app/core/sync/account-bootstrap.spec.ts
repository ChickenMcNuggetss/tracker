import { webcrypto } from 'node:crypto';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { mockTransactionDb as db } from '../../../../test-support/mock-transaction-db';
import { AccountApiError, AccountService } from '../account/account.service';
import { CyclePrediction } from '../services/cycle-prediction';
import { AccountSyncService } from './account-sync.service';

vi.mock('../db/tracker-db', async () => ({ db: (await import('../../../../test-support/mock-transaction-db')).mockTransactionDb }));
const epoch = '44444444-4444-4444-8444-444444444444';
const session = { user: { id: 'user' }, session: { id: 'session', installationId: 'installation' } };
const unbound = { id: 'binding', userId: null, workspaceId: 'workspace', installationId: 'installation', transportMode: 'local', pendingLogout: false, localSequence: 0 };
const bound = { ...unbound, userId: 'user', transportMode: 'https' };
const serverState = { protocolVersion: 1, schemaVersion: 1, epoch };
const json = (value: unknown) => new Response(JSON.stringify(value));
const time = '2026-11-01T00:00:00Z';
const day = { kind: 'periodDay', entityId: '2026-11-01', revision: '1', deletedAt: null, serverCreatedAt: time, serverUpdatedAt: time, payload: { dateKey: '2026-11-01' } };
const page = (items: unknown[], nextCursor: string, hasMore: boolean) => ({ protocolVersion: 1, schemaVersion: 1, epoch, throughRevision: '2', serverHeadRevision: '2', items, nextCursor, hasMore });

describe('empty device bootstrap', () => {
  const account = { session: signal<typeof session | null>(session), withVerifiedSyncSession: vi.fn(), syncRead: vi.fn(), syncPost: vi.fn(), renewSyncSession: vi.fn(), expireSyncSession: vi.fn() };
  const predict = vi.fn();
  beforeEach(async () => {
    db.reset(); await db['accountBinding'].put(unbound); account.session.set(session);
    account.syncRead.mockReset(); account.syncPost.mockReset(); account.renewSyncSession.mockReset(); account.expireSyncSession.mockReset(); predict.mockReset();
    account.withVerifiedSyncSession.mockReset().mockImplementation((_id, work) => work());
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('BroadcastChannel', class { postMessage() {} close() {} });
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, work: (lock: object) => Promise<unknown>) => work({}) } });
    TestBed.configureTestingModule({ providers: [{ provide: AccountService, useValue: account }, { provide: CyclePrediction, useValue: { calculatePredictions: predict } }] });
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.unstubAllGlobals(); });
  const service = () => TestBed.inject(AccountSyncService);
  const exchange = (instance: AccountSyncService) => (instance as unknown as { exchange: (binding: unknown, session: unknown) => Promise<void> }).exchange(bound, session);
  const start = async () => { account.syncRead.mockResolvedValueOnce(json(serverState)); await service().beginBootstrap(true); };

  it('downloads multiple pages before permitting ordinary sync without an import', async () => {
    await db['profileSettings'].put({ id: 'default', language: 'ru', theme: 'dark' });
    await start();
    expect(await db['accountBinding'].get('binding')).toMatchObject({ userId: 'user', transportMode: 'https' });
    account.syncRead.mockResolvedValueOnce(json(serverState)).mockResolvedValueOnce(json(page([day], 'cursor-1', true)))
      .mockResolvedValueOnce(json(page([], 'cursor-2', false)));
    await exchange(service());
    expect((await db['serverSyncState'].get('user'))).toMatchObject({ cursor: 'cursor-2', bootstrapState: 'completed', bootstrapOrigin: 'empty-device' });
    expect(await db['periodDays'].get('2026-11-01')).toMatchObject({ dateKey: '2026-11-01' });
    expect(await db['serverOutbox'].count()).toBe(0); expect(account.syncPost).not.toHaveBeenCalled();
    expect(predict).toHaveBeenCalledOnce();
    account.syncRead.mockResolvedValueOnce(json(serverState)).mockResolvedValueOnce(json(page([], 'cursor-3', false)));
    await exchange(service());
    expect(account.syncRead.mock.calls.at(-1)?.[1]).toBe('sync/pull?cursor=cursor-2');
  });

  it('completes an empty account without creating settings or outgoing changes', async () => {
    await start(); account.syncRead.mockResolvedValueOnce(json(serverState)).mockResolvedValueOnce(json(page([], 'cursor-1', false)));
    await exchange(service());
    expect((await db['serverSyncState'].get('user'))?.['bootstrapState']).toBe('completed');
    expect(await db['cycleSettings'].count()).toBe(0); expect(await db['serverOutbox'].count()).toBe(0);
  });

  it('refuses saved default-valued settings, pending records, and unconfirmed old tabs', async () => {
    await expect(service().beginBootstrap(false)).rejects.toThrow('LEGACY_TABS_NOT_CONFIRMED');
    await db['cycleSettings'].put({ id: 'default', cycleLength: 28, periodLength: 5 });
    account.syncRead.mockResolvedValueOnce(json(serverState));
    await expect(service().beginBootstrap(true)).rejects.toThrow('BOOTSTRAP_LOCAL_DATA');
    expect(await db['accountBinding'].get('binding')).toMatchObject({ userId: null });
  });

  it('rechecks local writes from another tab before binding', async () => {
    account.syncRead.mockImplementationOnce(async () => { await db['periodDays'].put({ dateKey: '2026-01-01' }); return json(serverState); });
    await expect(service().beginBootstrap(true)).rejects.toThrow('BOOTSTRAP_LOCAL_DATA');
    expect(await db['periodDays'].count()).toBe(1); expect((await db['accountBinding'].get('binding'))?.['userId']).toBe(null);
  });

  it('does not let two tabs bind the same empty workspace concurrently', async () => {
    let held = false;
    vi.stubGlobal('navigator', { locks: { request: async (name: string, _options: unknown, work: (lock: object | null) => Promise<unknown>) => {
      if (!name.startsWith('tracker-sync:')) return work({});
      if (held) return work(null);
      held = true;
      try { return await work({}); } finally { held = false; }
    } } });
    let release!: () => void; let entered!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const inside = new Promise<void>(resolve => { entered = resolve; });
    account.withVerifiedSyncSession.mockImplementationOnce(async (_id, work) => { entered(); await wait; return work(); });
    account.syncRead.mockResolvedValueOnce(json(serverState));
    const first = service().beginBootstrap(true);
    await inside;
    const second = TestBed.runInInjectionContext(() => new AccountSyncService());
    await expect(second.beginBootstrap(true)).rejects.toThrow('WORKSPACE_BUSY');
    release(); await first;
    expect(await db['accountBinding'].get('binding')).toMatchObject({ userId: 'user' });
    expect(await db['serverSyncState'].count()).toBe(1);
  });

  it('rolls back the binding when creating bootstrap state fails', async () => {
    account.syncRead.mockImplementationOnce(async () => { db.failNextWrite('serverSyncState'); return json(serverState); });
    await expect(service().beginBootstrap(true)).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await db['accountBinding'].get('binding')).toMatchObject({ userId: null, transportMode: 'local' });
    expect(await db['serverSyncState'].count()).toBe(0);
  });

  it('resumes from the committed cursor after interruption', async () => {
    await start(); account.syncRead.mockResolvedValueOnce(json(serverState)).mockResolvedValueOnce(json(page([day], 'cursor-1', true))).mockRejectedValueOnce(new TypeError('offline'));
    await expect(exchange(service())).rejects.toThrow('offline');
    expect(await db['serverSyncState'].get('user')).toMatchObject({ cursor: 'cursor-1', bootstrapState: 'downloading' });
    const restarted = TestBed.runInInjectionContext(() => new AccountSyncService());
    account.syncRead.mockResolvedValueOnce(json(serverState)).mockResolvedValueOnce(json(page([], 'cursor-2', false)));
    await exchange(restarted);
    expect(account.syncRead.mock.calls.at(-1)?.[1]).toBe('sync/pull?cursor=cursor-1');
    expect(await db['serverSyncState'].get('user')).toMatchObject({ cursor: 'cursor-2', bootstrapState: 'completed' });
  });

  it('keeps the saved cursor after the server rejects it', async () => {
    await start(); account.syncRead.mockResolvedValueOnce(json(serverState)).mockResolvedValueOnce(json(page([day], 'cursor-1', true)))
      .mockRejectedValueOnce(new AccountApiError(400, 'CURSOR_INVALID'));
    await expect(exchange(service())).rejects.toMatchObject({ code: 'CURSOR_INVALID' });
    expect(await db['serverSyncState'].get('user')).toMatchObject({ cursor: 'cursor-1', bootstrapState: 'downloading' });
    expect(await db['periodDays'].count()).toBe(1);
  });

  it('does not bind when cross-tab P2P shutdown cannot be confirmed', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    await expect(service().beginBootstrap(true)).rejects.toThrow('PEER_STOP_UNAVAILABLE');
    expect((await db['accountBinding'].get('binding'))?.['userId']).toBe(null);
    expect(await db['serverSyncState'].count()).toBe(0);
  });

  it('expires the session if bootstrap initiation gets HTTP 401', async () => {
    account.syncRead.mockRejectedValueOnce(new AccountApiError(401));
    await expect(service().beginBootstrap(true)).rejects.toMatchObject({ status: 401 });
    expect(account.expireSyncSession).toHaveBeenCalledWith(session);
    expect((await db['accountBinding'].get('binding'))?.['userId']).toBe(null);
  });

  it('rolls back the final page and cursor together on a write failure', async () => {
    await start(); account.syncRead.mockResolvedValueOnce(json(serverState)).mockImplementationOnce(async () => { db.failNextWrite('serverSyncState'); return json(page([day], 'cursor-1', false)); });
    await expect(exchange(service())).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await db['periodDays'].count()).toBe(0); expect(await db['serverEntities'].count()).toBe(0);
    expect(await db['serverSyncState'].get('user')).toMatchObject({ cursor: '', bootstrapState: 'downloading' });
  });

  it('retains both candidates for a local edit made while downloading', async () => {
    await start();
    await db['periodDays'].put({ dateKey: '2026-11-01', createdAt: time, updatedAt: time, year: 2026, month: 10 });
    await db['serverOutbox'].put({ mutationId: 'local', userId: 'user', workspaceId: 'workspace', kind: 'periodDay', entityId: '2026-11-01', operation: 'upsert', payload: { dateKey: '2026-11-01' }, status: 'pending', attempts: 0, predecessorMutationId: null, expectedRevision: null, localSequence: 1 });
    account.syncRead.mockResolvedValueOnce(json(serverState)).mockResolvedValueOnce(json(page([day], 'cursor-1', false)));
    await expect(exchange(service())).rejects.toThrow('SYNC_REVIEW_REQUIRED');
    expect(await db['periodDays'].get('2026-11-01')).toMatchObject({ dateKey: '2026-11-01' });
    expect((await db['serverConflicts'].toArray())[0]).toMatchObject({ mutationId: 'local', serverRevision: '1' });
    expect(account.syncPost).not.toHaveBeenCalled();
  });

  it('sends a non-conflicting local edit only after the last bootstrap page', async () => {
    await start();
    await db['serverOutbox'].put({ mutationId: 'local', userId: 'user', workspaceId: 'workspace', kind: 'periodDay', entityId: '2026-11-03', operation: 'upsert', payload: { dateKey: '2026-11-03', createdAt: time, updatedAt: time }, status: 'pending', attempts: 0, predecessorMutationId: null, expectedRevision: null, baseDeleted: null, localSequence: 1 });
    account.syncRead.mockResolvedValueOnce(json(serverState)).mockResolvedValueOnce(json(page([day], 'cursor-1', false)));
    await exchange(service());
    expect(account.syncPost).not.toHaveBeenCalled();
    account.syncPost.mockImplementationOnce(async (_user, _path, body) => json({ requestId: body.requestId, epoch, results: [{ mutationId: 'local', outcome: 'applied', acceptedRevision: '3' }] }));
    account.syncRead.mockResolvedValueOnce(json(serverState)).mockResolvedValueOnce(json(page([], 'cursor-2', false)));
    await exchange(service());
    expect(account.syncPost).toHaveBeenCalledOnce();
    expect(await db['serverOutbox'].get('local')).toMatchObject({ status: 'acknowledged', acknowledgedRevision: '3' });
  });

  it('does not apply a page when the session changes or the epoch changes', async () => {
    await start(); account.syncRead.mockResolvedValueOnce(json(serverState)).mockImplementationOnce(async () => { account.session.set(null); return json(page([day], 'cursor-1', false)); });
    await expect(exchange(service())).rejects.toThrow('ACCOUNT_MISMATCH');
    expect(await db['periodDays'].count()).toBe(0);
    account.session.set(session); account.syncRead.mockResolvedValueOnce(json({ ...serverState, epoch: '55555555-5555-4555-8555-555555555555' }));
    await expect(exchange(service())).rejects.toThrow('SYNC_REVIEW_REQUIRED');
    expect(await db['serverSyncState'].get('user')).toMatchObject({ cursor: '', epoch, bootstrapState: 'downloading' });
  });

  it('clears the retry timer before scheduling a manual retry', () => {
    const instance = service();
    const internals = instance as unknown as { timer: ReturnType<typeof setTimeout> | undefined; schedule: () => void };
    internals.timer = setTimeout(() => undefined, 60_000);
    const schedule = vi.spyOn(internals, 'schedule');
    instance.retry();
    expect(internals.timer).toBeUndefined(); expect(schedule).toHaveBeenCalledOnce();
  });
});
