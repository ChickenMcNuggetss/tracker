import { webcrypto } from 'node:crypto';
import { TestBed } from '@angular/core/testing';
import { mockTransactionDb as db } from '../../../../test-support/mock-transaction-db';
import { BackupService } from './backup.service';
import { ServerPullRepository, type PullPage } from './server-pull.repository';
import { CyclePrediction } from '../services/cycle-prediction';

vi.mock('./tracker-db', async () => ({
  db: (await import('../../../../test-support/mock-transaction-db')).mockTransactionDb,
  TRACKER_DB_NAME: 'TrackerApp', TRACKER_DB_VERSION: 5,
}));

const day = { dateKey: '2026-10-01', year: 2026, month: 9, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' };
const binding = { id: 'binding', userId: 'user-1', installationId: 'install', workspaceId: 'workspace', transportMode: 'https', schemaVersion: 5, pendingLogout: false, localSequence: 1 };
const state = { userId: 'user-1', epoch: 'epoch', cursor: 'cursor-1', targetRevision: null, lastSuccessfulSyncAt: null, bootstrapState: 'completed' };
const outbox = { mutationId: 'mutation-1', workspaceId: 'workspace', userId: 'user-1', kind: 'periodDay', entityId: day.dateKey, operation: 'delete', expectedRevision: '1', payload: null, predecessorMutationId: null, localSequence: 1, importId: null, itemId: null, status: 'pending', attempts: 0, nextAttemptAt: null, lastErrorCode: null, lastErrorFields: [], acknowledgedRevision: null };
const page: PullPage = { protocolVersion: 1, schemaVersion: 1, epoch: 'epoch', throughRevision: '2', serverHeadRevision: '2', nextCursor: 'cursor-2', hasMore: false,
  items: [{ kind: 'periodDay', entityId: day.dateKey, revision: '2', deletedAt: null, serverCreatedAt: day.createdAt, serverUpdatedAt: day.updatedAt, payload: { dateKey: day.dateKey } }] };

describe('recovery and pull transactions', () => {
  const calculatePredictions = vi.fn().mockResolvedValue(undefined);
  beforeEach(() => {
    db.reset();
    vi.stubGlobal('crypto', webcrypto);
    calculatePredictions.mockClear();
    TestBed.configureTestingModule({ providers: [{ provide: CyclePrediction, useValue: { calculatePredictions } }] });
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.unstubAllGlobals(); });

  it('exports, previews and restores all records including legacy recovery candidates', async () => {
    const service = TestBed.inject(BackupService);
    await db['periodDays'].put(day);
    await db['syncTombstones'].put({ tombstoneId: 'logEntry:2026-10-01', kind: 'logEntry', entityId: day.dateKey, deviceId: 'device', entityVersion: 1, deletedAt: day.updatedAt, updatedAt: day.updatedAt });
    const backup = await service.export();
    db.reset();
    const preview = await service.preview(backup);
    expect(preview.canRestore).toBe(true);
    expect(preview.additions['syncTombstones']).toBe(1);
    await service.restore(backup, 'restore');
    expect(await db['periodDays'].get(day.dateKey)).toEqual(day);
    expect(await db['syncTombstones'].count()).toBe(1);
  });

  it('rejects tampering and refuses conflicting merges without modifying local records', async () => {
    const service = TestBed.inject(BackupService);
    await db['periodDays'].put(day);
    const backup = await service.export();
    const altered = structuredClone(backup);
    altered.tables.periodDays[0]['month'] = 0;
    await expect(service.validate(altered)).rejects.toThrow('BACKUP_CHECKSUM_MISMATCH');
    await db['periodDays'].put({ ...day, updatedAt: '2026-10-02T00:00:00Z' });
    const preview = await service.preview(backup);
    expect(preview.canMerge).toBe(false);
    await expect(service.restore(backup, 'merge')).rejects.toThrow('RECOVERY_CONFLICT');
    expect((await db['periodDays'].get(day.dateKey))?.['updatedAt']).toBe('2026-10-02T00:00:00Z');
  });

  it('rejects a correctly checksummed backup containing an invalid domain row', async () => {
    const service = TestBed.inject(BackupService);
    await db['periodDays'].put({ ...day, month: 2 });
    const backup = await service.export();
    db.reset();
    await expect(service.restore(backup, 'restore')).rejects.toThrow('INVALID_BACKUP_ROW:periodDays');
    expect(await db['periodDays'].count()).toBe(0);
  });

  it.each(['flowIntensity', 'mood'] as const)('rejects array values for backup log %s', async (field) => {
    const service = TestBed.inject(BackupService);
    const log = { dateKey: day.dateKey, flowIntensity: 'light', symptoms: [], mood: 'calm', sexualActivity: false,
      vaginalDischarge: false, notes: '', createdAt: day.createdAt, updatedAt: day.updatedAt };
    await db['logEntries'].put({ ...log, [field]: [log[field]] });
    const backup = await service.export();
    await expect(service.validate(backup)).rejects.toThrow('INVALID_BACKUP_ROW:logEntries');
  });

  it('rejects an array masquerading as a backup status', async () => {
    await db['serverOutbox'].put({ ...outbox, status: ['pending'] });
    const service = TestBed.inject(BackupService);
    await expect(service.validate(await service.export())).rejects.toThrow('INVALID_BACKUP_ROW:serverOutbox');
  });

  it('preserves a confirmed deletion base in backup and rejects an invalid base type', async () => {
    const service = TestBed.inject(BackupService);
    await db['serverOutbox'].put({ ...outbox, baseDeleted: true });
    const backup = await service.export();
    await service.validate(backup);
    db.reset();
    await service.restore(backup, 'restore');
    expect((await db['serverOutbox'].get('mutation-1'))?.['baseDeleted']).toBe(true);
    await db['serverOutbox'].put({ ...outbox, baseDeleted: ['true'] });
    await expect(service.validate(await service.export())).rejects.toThrow('INVALID_BACKUP_ROW:serverOutbox');
  });

  it.each(['superseded', 'excluded'] as const)('exports and restores %s operations with their frozen requests', async status => {
    const service = TestBed.inject(BackupService);
    const archived = { ...outbox, status, frozenMutation: { mutationId: outbox.mutationId, operation: 'delete' }, frozenEpoch: 'epoch' };
    await db['serverOutbox'].put(archived);
    const backup = await service.export();
    db.reset();
    await service.restore(backup, 'restore');
    expect(await db['serverOutbox'].get(outbox.mutationId)).toEqual(archived);
  });

  it.each(['flowIntensity', 'mood'] as const)('rejects array values for pulled log %s', async (field) => {
    await db['accountBinding'].put(binding);
    await db['serverSyncState'].put(state);
    const log = { dateKey: day.dateKey, flowIntensity: 'light', symptoms: [], mood: 'calm', sexualActivity: false,
      vaginalDischarge: false, notes: '' };
    const invalid = { ...page, items: [{ ...page.items[0], kind: 'logEntry' as const, payload: { ...log, [field]: [log[field]] } }] };
    await expect(TestBed.inject(ServerPullRepository).applyPage('user-1', 'cursor-1', invalid)).rejects.toThrow('INVALID_PULL_ITEM');
    expect((await db['serverSyncState'].get('user-1'))?.['cursor']).toBe('cursor-1');
    expect(await db['serverEntities'].count()).toBe(0);
  });

  it('rolls back a restore when a later write fails', async () => {
    const service = TestBed.inject(BackupService);
    await db['periodDays'].put(day);
    await db['cycleSettings'].put({ id: 'default', cycleLength: 28, periodLength: 5, updatedAt: day.updatedAt });
    const backup = await service.export();
    db.reset();
    db.failNextWrite('cycleSettings');
    await expect(service.restore(backup, 'restore')).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await db['periodDays'].count()).toBe(0);
    expect(await db['cycleSettings'].count()).toBe(0);
  });

  it('merges distinct local records and leaves existing records intact', async () => {
    const service = TestBed.inject(BackupService);
    const localBinding = { ...binding, userId: null, transportMode: 'local' };
    await db['accountBinding'].put(localBinding);
    await db['periodDays'].put(day);
    const backup = await service.export();
    db.reset();
    const other = { ...day, dateKey: '2026-10-02' };
    await db['accountBinding'].put(localBinding);
    await db['periodDays'].put(other);
    expect((await service.preview(backup)).canMerge).toBe(true);
    await service.restore(backup, 'merge');
    expect(await db['periodDays'].count()).toBe(2);
    expect(await db['periodDays'].get(other.dateKey)).toEqual(other);
  });

  it('requires the same workspace identity for a merge', async () => {
    const service = TestBed.inject(BackupService);
    await db['periodDays'].put(day);
    const backup = await service.export();
    db.reset();
    await db['periodDays'].put({ ...day, dateKey: '2026-10-02' });
    expect((await service.preview(backup)).canMerge).toBe(false);
    await expect(service.restore(backup, 'merge')).rejects.toThrow('RECOVERY_CONFLICT');
  });

  it('updates a clean row and cursor together without adding an outbox entry', async () => {
    await db['accountBinding'].put(binding);
    await db['serverSyncState'].put(state);
    await TestBed.inject(ServerPullRepository).applyPage('user-1', 'cursor-1', page);
    expect(await db['periodDays'].get(day.dateKey)).toEqual(day);
    expect((await db['serverSyncState'].get('user-1'))?.['cursor']).toBe('cursor-2');
    expect(await db['serverOutbox'].count()).toBe(0);
    expect(calculatePredictions).toHaveBeenCalledOnce();
  });

  it('does not commit a page after the session or installation changed', async () => {
    await db['accountBinding'].put(binding);
    await db['serverSyncState'].put(state);
    await expect(TestBed.inject(ServerPullRepository).applyPage('user-1', 'cursor-1', page, () => false, 'install')).rejects.toThrow('ACCOUNT_MISMATCH');
    await expect(TestBed.inject(ServerPullRepository).applyPage('user-1', 'cursor-1', page, () => true, 'different')).rejects.toThrow('ACCOUNT_MISMATCH');
    expect(await db['periodDays'].count()).toBe(0);
    expect((await db['serverSyncState'].get('user-1'))?.['cursor']).toBe('cursor-1');
  });

  it('preserves pending local deletion and records both conflict candidates', async () => {
    await db['accountBinding'].put(binding);
    await db['serverSyncState'].put(state);
    await db['serverOutbox'].put(outbox);
    await db['serverEntities'].put({ userId: 'user-1', kind: 'periodDay', entityId: day.dateKey, revision: '1', deletedAt: null, payload: { dateKey: day.dateKey } });
    await TestBed.inject(ServerPullRepository).applyPage('user-1', 'cursor-1', page);
    expect(await db['periodDays'].get(day.dateKey)).toBeUndefined();
    expect(await db['serverOutbox'].get('mutation-1')).toEqual(outbox);
    expect((await db['serverEntities'].get(['user-1', 'periodDay', day.dateKey]))?.['revision']).toBe('2');
    expect(await db['serverConflicts'].count()).toBe(1);
    expect((await db['serverSyncState'].get('user-1'))?.['cursor']).toBe('cursor-2');
  });

  it('keeps an excluded local record when a server version arrives', async () => {
    await db['accountBinding'].put(binding);
    await db['serverSyncState'].put(state);
    await db['periodDays'].put(day);
    await db['serverOutbox'].put({ ...outbox, operation: 'upsert', payload: day, status: 'excluded' });
    await TestBed.inject(ServerPullRepository).applyPage('user-1', 'cursor-1', page);
    expect(await db['periodDays'].get(day.dateKey)).toEqual(day);
    expect((await db['serverEntities'].get(['user-1', 'periodDay', day.dateKey]))?.['revision']).toBe('2');
    expect(await db['serverConflicts'].count()).toBe(0);
  });

  it.each(['upsert', 'delete'] as const)('uses the latest dependent %s as the local conflict candidate', async (operation) => {
    await db['accountBinding'].put(binding);
    await db['serverSyncState'].put(state);
    const first = { ...outbox, operation: 'upsert', payload: { dateKey: day.dateKey, note: 'first' } };
    const latestPayload = operation === 'delete' ? null : { dateKey: day.dateKey, note: 'latest' };
    await db['serverOutbox'].put(first);
    await db['serverOutbox'].put({ ...first, mutationId: 'mutation-2', operation, payload: latestPayload,
      localSequence: 2, predecessorMutationId: first.mutationId, status: 'draft' });
    await TestBed.inject(ServerPullRepository).applyPage('user-1', 'cursor-1', page);
    expect((await db['serverConflicts'].toArray())[0]).toMatchObject({ mutationId: 'mutation-1', localCandidate: latestPayload, serverCandidate: page.items[0].payload });
    expect(await db['serverOutbox'].count()).toBe(2);
  });

  it('rolls back shadows and app rows if cursor persistence fails', async () => {
    await db['accountBinding'].put(binding);
    await db['serverSyncState'].put(state);
    db.failNextWrite('serverSyncState');
    await expect(TestBed.inject(ServerPullRepository).applyPage('user-1', 'cursor-1', page)).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await db['periodDays'].count()).toBe(0);
    expect(await db['serverEntities'].count()).toBe(0);
    expect((await db['serverSyncState'].get('user-1'))?.['cursor']).toBe('cursor-1');
  });

  it('stages pre-import rows without overwriting local data', async () => {
    await db['accountBinding'].put(binding);
    await db['serverSyncState'].put({ ...state, bootstrapState: 'importing' });
    await db['periodDays'].put(day);
    const deletion = { ...page, items: [{ ...page.items[0], deletedAt: day.updatedAt, payload: null }] };
    await TestBed.inject(ServerPullRepository).applyPage('user-1', 'cursor-1', deletion);
    expect(await db['periodDays'].get(day.dateKey)).toEqual(day);
    expect((await db['serverEntities'].get(['user-1', 'periodDay', day.dateKey]))?.['deletedAt']).toBe(day.updatedAt);
  });

  it('rejects a stale cursor without applying the page', async () => {
    await db['accountBinding'].put(binding);
    await db['serverSyncState'].put(state);
    await expect(TestBed.inject(ServerPullRepository).applyPage('user-1', 'old-cursor', page)).rejects.toThrow('STALE_PULL_PAGE');
    expect(await db['serverEntities'].count()).toBe(0);
    expect((await db['serverSyncState'].get('user-1'))?.['cursor']).toBe('cursor-1');
  });
});
