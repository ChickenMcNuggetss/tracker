import { webcrypto } from 'node:crypto';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { mockTransactionDb as db } from '../../../../test-support/mock-transaction-db';
import { AccountService } from '../account/account.service';
import { AccountBindingService } from './account-binding.service';
import { BackupService } from './backup.service';
import { ImportSnapshotService } from './import-snapshot.service';
import { canonicalHash } from '../sync/canonical-json';

vi.mock('./tracker-db', async () => ({ db: (await import('../../../../test-support/mock-transaction-db')).mockTransactionDb, TRACKER_DB_VERSION: 5 }));
const initial = { id: 'binding', userId: null, workspaceId: 'workspace', installationId: '55555555-5555-4555-8555-555555555555', transportMode: 'local', schemaVersion: 5, pendingLogout: false, localSequence: 12 };
const epoch = '44444444-4444-4444-8444-444444444444';
const backup = { exportedAt: '2026-11-07T00:00:00Z' };
const currentBackup = async () => ({ ...backup, tables: Object.fromEntries(await Promise.all(
  ['accountBinding', 'periodDays', 'cycleSettings', 'logEntries', 'syncTombstones', 'syncConflicts', 'serverOutbox'].map(async name => [name, await db[name].toArray()]),
)) });

describe('ImportSnapshotService', () => {
  beforeEach(async () => {
    db.reset(); await db['accountBinding'].put(initial);
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('BroadcastChannel', class { postMessage() {} close() {} });
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, work: (lock: object) => Promise<unknown>) => work({}) } });
    TestBed.configureTestingModule({ providers: [
      { provide: AccountBindingService, useValue: { getOrCreate: () => db['accountBinding'].get('binding') } },
      { provide: AccountService, useValue: { session: signal({ user: { id: 'account-a' }, session: { installationId: initial.installationId } }),
        withVerifiedSyncSession: (_id: string, work: () => Promise<unknown>) => work(),
        syncRead: () => Promise.resolve(new Response(JSON.stringify({ protocolVersion: 1, schemaVersion: 1, epoch }))) } },
      { provide: BackupService, useValue: { validate: async (value: unknown) => value } },
    ] });
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.unstubAllGlobals(); });

  it('freezes records, deletions, hashes and journal boundary in one transaction', async () => {
    await db['periodDays'].put({ dateKey: '2026-11-01', year: 2026, month: 10, createdAt: backup.exportedAt, updatedAt: backup.exportedAt });
    await db['syncTombstones'].put({ tombstoneId: 'logEntry:2026-11-02', kind: 'logEntry', entityId: '2026-11-02', deviceId: 'd', entityVersion: 1, deletedAt: backup.exportedAt, updatedAt: backup.exportedAt });
    const id = await TestBed.inject(ImportSnapshotService).freeze('account-a', await currentBackup() as never, true, 2);
    const frozen = await db['localImports'].get(id);
    const items = await db['localImportItems'].toArray();
    expect(items).toHaveLength(2);
    expect(frozen?.['localSequenceBoundary']).toBe(12);
    expect((await db['accountBinding'].get('binding'))?.['userId']).toBe('account-a');
    // The Node structuredClone used by the test double returns objects from a different realm.
    const entries = JSON.parse(JSON.stringify(frozen?.['manifest'])) as Array<{ itemId: string; mutationId: string; requestHash: string }>;
    expect(frozen?.['manifestHash']).toBe(await canonicalHash(entries));
    for (const item of items) {
      const mutation: unknown = JSON.parse(JSON.stringify(item['frozenMutation']));
      expect(entries.find(entry => entry.itemId === item['itemId'])?.requestHash).toBe(await canonicalHash({ epoch, installationId: initial.installationId, mutation }));
    }
    expect(items.find(item => item['operation'] === 'delete')?.['frozenMutation']).toMatchObject({ operation: 'delete', expectedRevision: null, payload: null });
  });

  it('rolls back binding and snapshot if an item cannot be stored', async () => {
    await db['periodDays'].put({ dateKey: '2026-11-01', year: 2026, month: 10, createdAt: backup.exportedAt, updatedAt: backup.exportedAt });
    db.failNextWrite('localImportItems');
    await expect(TestBed.inject(ImportSnapshotService).freeze('account-a', await currentBackup() as never, true, 1)).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await db['accountBinding'].get('binding')).toEqual(initial);
    expect(await db['localImports'].count()).toBe(0);
    expect(await db['localImportItems'].count()).toBe(0);
  });

  it('does not bind or freeze an already owned workspace for another account', async () => {
    await db['accountBinding'].put({ ...initial, userId: 'account-b', transportMode: 'https' });
    await expect(TestBed.inject(ImportSnapshotService).freeze('account-a', await currentBackup() as never, true, 0)).rejects.toThrow('ACCOUNT_MISMATCH');
    expect(await db['localImports'].count()).toBe(0);
    expect((await db['accountBinding'].get('binding'))?.['userId']).toBe('account-b');
  });

  it('preserves legacy conflict candidates and refuses to silently import them', async () => {
    const conflict = { conflictId: 'old-conflict', resolution: 'unresolved', localPayload: 'local', remotePayload: 'remote' };
    await db['syncConflicts'].put(conflict);
    await expect(TestBed.inject(ImportSnapshotService).freeze('account-a', await currentBackup() as never, true, 0)).rejects.toThrow('LEGACY_CONFLICTS_REQUIRE_REVIEW');
    expect(await db['syncConflicts'].get('old-conflict')).toEqual(conflict);
    expect(await db['accountBinding'].get('binding')).toEqual(initial);
  });

  it('does not bind without explicit confirmation about older tabs', async () => {
    await expect(TestBed.inject(ImportSnapshotService).freeze('account-a', await currentBackup() as never, false, 0))
      .rejects.toThrow('LEGACY_TABS_NOT_CONFIRMED');
    expect(await db['accountBinding'].get('binding')).toEqual(initial);
    expect(await db['localImports'].count()).toBe(0);
  });

  it('refuses to bind if records changed after the backup was prepared', async () => {
    const saved = await currentBackup();
    await db['periodDays'].put({ dateKey: '2026-11-01', year: 2026, month: 10, createdAt: backup.exportedAt, updatedAt: backup.exportedAt });
    await expect(TestBed.inject(ImportSnapshotService).freeze('account-a', saved as never, true, 1))
      .rejects.toThrow('IMPORT_BACKUP_OUTDATED');
    expect(await db['accountBinding'].get('binding')).toEqual(initial);
    expect(await db['localImports'].count()).toBe(0);
    expect(await db['periodDays'].count()).toBe(1);
  });

  it('refuses to bind if the displayed record count became stale', async () => {
    await db['periodDays'].put({ dateKey: '2026-11-01', year: 2026, month: 10, createdAt: backup.exportedAt, updatedAt: backup.exportedAt });
    await expect(TestBed.inject(ImportSnapshotService).freeze('account-a', await currentBackup() as never, true, 0))
      .rejects.toThrow('IMPORT_DATA_CHANGED');
    expect(await db['accountBinding'].get('binding')).toEqual(initial);
    expect(await db['localImports'].count()).toBe(0);
  });
});
