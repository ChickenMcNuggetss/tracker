import { TestBed } from '@angular/core/testing';
import { webcrypto } from 'node:crypto';
import { NEVER } from 'rxjs';
import { mockTransactionDb as db } from '../../../../test-support/mock-transaction-db';
import { StorageStatusService } from '../db/storage-status.service';
import { SyncStorageService } from './sync-storage.service';

vi.mock('../db/tracker-db', async () => ({ db: (await import('../../../../test-support/mock-transaction-db')).mockTransactionDb, TRACKER_DB_VERSION: 5 }));
vi.mock('dexie', async () => ({ ...(await vi.importActual<typeof import('dexie')>('dexie')), liveQuery: () => NEVER }));

describe('initial history transaction', () => {
  const ranges = [
    { start: '2025-10-06', end: '2025-10-10' },
    { start: '2025-11-03', end: '2025-11-07' },
    { start: '2025-12-01', end: '2025-12-05' },
  ];
  beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
    db.reset();
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [SyncStorageService, { provide: StorageStatusService, useValue: { reportWriteFailure: vi.fn(), clearWriteFailure: vi.fn() } }] });
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.unstubAllGlobals(); });

  it('writes settings, all period days and matching sync and outbox changes', async () => {
    await TestBed.inject(SyncStorageService).saveInitialHistory({ cycleLength: 28, periodLength: 5 }, ranges);
    expect(await db['periodDays'].count()).toBe(15);
    expect(await db['cycleSettings'].get('default')).toMatchObject({ cycleLength: 28, periodLength: 5 });
    expect(await db['syncChanges'].count()).toBe(16);
    expect(await db['serverOutbox'].count()).toBe(16);
    expect(await db['syncMetadata'].get('sync')).toMatchObject({ datasetVersion: 16 });
  });

  it('rolls back settings and changes when a period write fails, and permits retry', async () => {
    const service = TestBed.inject(SyncStorageService);
    db.failWriteAfter('periodDays', 2);
    await expect(service.saveInitialHistory({ cycleLength: 28, periodLength: 5 }, ranges)).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await db['cycleSettings'].count()).toBe(0);
    expect(await db['periodDays'].count()).toBe(0);
    expect(await db['syncChanges'].count()).toBe(0);
    expect(await db['serverOutbox'].count()).toBe(0);
    const status = TestBed.inject(StorageStatusService);
    expect(status.reportWriteFailure).toHaveBeenCalledWith('initialHistory');
    expect(status.clearWriteFailure).not.toHaveBeenCalled();
    await service.saveInitialHistory({ cycleLength: 28, periodLength: 5 }, ranges);
    expect(await db['periodDays'].count()).toBe(15);
    expect(status.clearWriteFailure).toHaveBeenCalledWith('initialHistory');
  });

  it('adds only new period days to an unchanged history and rolls back a failed batch', async () => {
    const service = TestBed.inject(SyncStorageService);
    await service.saveInitialHistory({ cycleLength: 28, periodLength: 5 }, [ranges[0]]);
    const expected = (await db['periodDays'].toArray()).map(day => String(day['dateKey']));
    await db['cyclePredictions'].put({ id: 'default' });
    db.failWriteAfter('periodDays', 2);
    await expect(service.addPeriodHistory([ranges[1]], expected)).rejects.toThrow('SIMULATED_WRITE_FAILURE');
    expect(await db['periodDays'].count()).toBe(5);
    expect(await db['serverOutbox'].count()).toBe(6);
    expect(await db['cyclePredictions'].get('default')).toBeDefined();
    await service.addPeriodHistory([ranges[1]], expected);
    expect(await db['periodDays'].count()).toBe(10);
    expect(await db['serverOutbox'].count()).toBe(11);
    expect(await db['cyclePredictions'].get('default')).toBeUndefined();
    expect(await db['cycleSettings'].count()).toBe(1);
  });

  it('rejects adding to history changed since the picker opened', async () => {
    const service = TestBed.inject(SyncStorageService);
    await service.saveInitialHistory({ cycleLength: 28, periodLength: 5 }, [ranges[0]]);
    await expect(service.addPeriodHistory([ranges[1]], [])).rejects.toThrow('HISTORY_CHANGED');
    expect(await db['periodDays'].count()).toBe(5);
  });

  it('rejects a range that became adjacent to another tab’s saved history', async () => {
    await db['periodDays'].put({ dateKey: '2025-10-05', year: 2025, month: 9, createdAt: '', updatedAt: '' });
    await expect(TestBed.inject(SyncStorageService).saveInitialHistory({ cycleLength: 28, periodLength: 5 }, ranges)).rejects.toThrow('HISTORY_CHANGED');
    expect(await db['cycleSettings'].count()).toBe(0);
    expect(await db['periodDays'].count()).toBe(1);
  });
});
