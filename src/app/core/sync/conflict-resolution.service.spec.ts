import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { mockTransactionDb as db } from '../../../../test-support/mock-transaction-db';
import { AccountService } from '../account/account.service';
import type { ServerConflictRecord } from '../db/tracker-db';
import { CyclePrediction } from '../services/cycle-prediction';
import { AccountSyncService } from './account-sync.service';
import { ConflictResolutionService } from './conflict-resolution.service';

vi.mock('../db/tracker-db', async () => ({ db: (await import('../../../../test-support/mock-transaction-db')).mockTransactionDb }));
vi.mock('./workspace-lock', () => ({ withWorkspaceLock: async (_id: string, work: () => Promise<void>) => { await work(); return true; } }));
const session = { user: { id: 'user' }, session: { installationId: 'install' } };
const binding = { id: 'binding', userId: 'user', workspaceId: 'workspace', installationId: 'install', transportMode: 'https', pendingLogout: false, localSequence: 2 };
const local = { id: 'default', cycleLength: 28, periodLength: 5, updatedAt: '2026-01-01T00:00:00Z' };
const remote = { id: 'default', cycleLength: 30, periodLength: 4, clientUpdatedAt: '2026-01-02T00:00:00Z' };
const row = { mutationId: 'old', workspaceId: 'workspace', userId: 'user', kind: 'cycleSettings', entityId: 'default', operation: 'upsert', payload: local,
  expectedRevision: '1', predecessorMutationId: null, localSequence: 1, status: 'conflict', attempts: 1, importId: null, itemId: null,
  frozenMutation: { mutationId: 'old', operation: 'update' } };
const conflict = { conflictId: 'conflict', userId: 'user', workspaceId: 'workspace', mutationId: 'old', kind: 'cycleSettings', entityId: 'default',
  baseRevision: '1', basePayload: null, localCandidate: local, serverCandidate: remote, serverRevision: '2', serverDeletedAt: null,
  status: 'unresolved', createdAt: '2026-01-01T00:00:00Z', resolvedAt: null, resolutionMutationId: null } as ServerConflictRecord;

describe('ordinary conflict resolution', () => {
  const account = { session: signal<typeof session | null>(session), syncRead: vi.fn(), withVerifiedSyncSession: vi.fn() };
  const retry = vi.fn();
  beforeEach(async () => {
    db.reset(); account.session.set(session); retry.mockReset();
    account.syncRead.mockReset().mockImplementation(async () => new Response(JSON.stringify({ epoch: 'epoch' })));
    account.withVerifiedSyncSession.mockReset().mockImplementation(async (_id, work) => work());
    await db['accountBinding'].put(binding); await db['serverSyncState'].put({ userId: 'user', epoch: 'epoch', bootstrapState: 'completed' });
    await db['serverOutbox'].put(row); await db['serverConflicts'].put(conflict);
    TestBed.configureTestingModule({ providers: [{ provide: AccountService, useValue: account }, { provide: AccountSyncService, useValue: { retry } },
      { provide: CyclePrediction, useValue: { calculatePredictions: vi.fn() } }] });
  });
  afterEach(() => TestBed.resetTestingModule());
  const service = () => TestBed.inject(ConflictResolutionService);

  it.each(['local', 'server'] as const)('saves the %s choice with a new operation and preserves the frozen request', async choice => {
    await service().resolve(conflict, choice);
    const saved = await db['serverConflicts'].get('conflict');
    const resolution = await db['serverOutbox'].get(saved?.['resolutionMutationId']);
    expect(saved).toMatchObject({ status: 'resolved' });
    expect(resolution).toMatchObject({ expectedRevision: '2', baseDeleted: false, status: 'pending', payload: { cycleLength: choice === 'local' ? 28 : 30 } });
    expect(resolution?.['mutationId']).not.toBe('old');
    expect(await db['serverOutbox'].get('old')).toMatchObject({ status: 'superseded', frozenMutation: row.frozenMutation });
    expect(retry).toHaveBeenCalledOnce();
    await expect(service().resolve(conflict, choice)).rejects.toThrow('CONFLICT_CHANGED');
    expect(await db['serverOutbox'].count()).toBe(2);
  });

  it('creates a restore based on the server tombstone', async () => {
    const deleted = { ...conflict, serverCandidate: null, serverDeletedAt: '2026-01-03T00:00:00Z' };
    await db['serverConflicts'].put(deleted); await service().resolve(deleted, 'local');
    const saved = await db['serverConflicts'].get('conflict');
    expect(await db['serverOutbox'].get(saved?.['resolutionMutationId'])).toMatchObject({ operation: 'upsert', baseDeleted: true, expectedRevision: '2' });
  });

  it('keeps a selected deletion as a new delete operation', async () => {
    await db['serverOutbox'].put({ ...row, operation: 'delete', payload: null });
    const deleted = { ...conflict, localCandidate: null };
    await db['serverConflicts'].put(deleted); await service().resolve(deleted, 'local');
    const saved = await db['serverConflicts'].get('conflict');
    expect(await db['serverOutbox'].get(saved?.['resolutionMutationId'])).toMatchObject({ operation: 'delete', payload: null, expectedRevision: '2' });
  });

  it('rejects a stale choice after a local edit', async () => {
    await db['serverConflicts'].put({ ...conflict, localCandidate: { ...local, cycleLength: 32 } });
    await expect(service().resolve(conflict, 'server')).rejects.toThrow('CONFLICT_CHANGED');
    expect(await db['serverOutbox'].count()).toBe(1);
  });

  it('rolls back all changes when persisting the choice fails', async () => {
    db.failNextWrite('serverConflicts');
    await expect(service().resolve(conflict, 'local')).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await db['serverOutbox'].get('old')).toMatchObject({ status: 'conflict' });
    expect(await db['serverOutbox'].count()).toBe(1);
    expect((await db['serverConflicts'].get('conflict'))?.['status']).toBe('unresolved');
    expect(retry).not.toHaveBeenCalled();
  });

  it('refuses a session changed while waiting for verification', async () => {
    account.withVerifiedSyncSession.mockImplementationOnce(async (_id, work) => { account.session.set(null); return work(); });
    await expect(service().resolve(conflict, 'local')).rejects.toThrow('ACCOUNT_MISMATCH');
    expect(await db['serverOutbox'].count()).toBe(1);
  });
});
