import '@angular/compiler';
import { Injector } from '@angular/core';
import Dexie from 'dexie';
import { db } from '../../src/app/core/db/tracker-db';
import { BackupService } from '../../src/app/core/db/backup.service';
import { LocalMutationRepository } from '../../src/app/core/db/local-mutation.repository';
import { StorageStatusService } from '../../src/app/core/db/storage-status.service';
import { ServerPullRepository } from '../../src/app/core/db/server-pull.repository';
import { CyclePrediction } from '../../src/app/core/services/cycle-prediction';
import fixture2 from '../../backend/test/fixtures/indexeddb-v2.json';
import fixture3 from '../../backend/test/fixtures/indexeddb-v3.json';

const output = document.querySelector<HTMLPreElement>('#results')!;
const injector = Injector.create({ providers: [BackupService, LocalMutationRepository, StorageStatusService, ServerPullRepository,
  { provide: CyclePrediction, useValue: { calculatePredictions: async () => undefined } }] });
const status = injector.get(StorageStatusService);
const backup = injector.get(BackupService);
const assert = (condition: unknown, message: string): void => { if (!condition) throw new Error(message); };
const log = (message: string) => { output.textContent += `${message}\n`; };
async function reset(): Promise<void> { db.close(); await Dexie.delete('TrackerApp'); }
async function seed(fixture: typeof fixture2 | typeof fixture3): Promise<void> {
  await reset();
  const old = new Dexie('TrackerApp');
  old.version(fixture.version).stores(fixture.stores);
  await old.open();
  for (const [name, rows] of Object.entries(fixture.rows)) if (rows.length) await old.table(name).bulkPut(rows);
  if (fixture.version === 3) await old.table('syncTombstones').put({ tombstoneId: 'periodDay:2024-02-28', kind: 'periodDay', entityId: '2024-02-28', deviceId: 'synthetic', entityVersion: 1, deletedAt: '2024-03-01T00:00:00.000Z', updatedAt: '2024-03-01T00:00:00.000Z' });
  old.close();
  await db.open();
}
async function run(): Promise<void> {
  output.textContent = '';
  await seed(fixture2);
  assert((await db.periodDays.get('2024-02-29'))?.month === 1, 'v2 period day lost');
  assert((await db.logEntries.get('2024-02-29'))?.flowIntensity === 'light', 'v2 log lost');
  const exported = await backup.export();
  await backup.validate(exported);
  log('PASS: v2 upgrade preserves records and its legacy profile exports and validates');
  await seed(fixture3);
  assert((await db.syncConflicts.get('synthetic-conflict'))?.resolution === 'local', 'v3 conflict migration lost');
  assert(!!await db.syncTombstones.get('periodDay:2024-02-28'), 'v3 synthetic tombstone lost');
  log('PASS: v3 upgrade preserves conflict and synthetic tombstone');
  await seed(fixture2);
  const saved = await backup.export();
  await reset(); await db.open();
  const preview = await backup.preview(saved);
  assert(preview.canRestore && preview.additions['periodDays'] === 1, 'restore preview incorrect');
  await backup.restore(saved, 'restore');
  assert((await db.periodDays.get('2024-02-29'))?.month === 1, 'restore lost day');
  await db.accountBinding.put({ id: 'binding', userId: null, installationId: crypto.randomUUID(), workspaceId: crypto.randomUUID(), transportMode: 'local', schemaVersion: 5, pendingLogout: false, localSequence: 0 });
  const mergeBackup = await backup.export();
  sessionStorage.setItem('tracker-browser-test-backup', JSON.stringify(mergeBackup));
  log('PASS: export, preview and restore; reload to verify persistence');
  await reset(); await db.open();
  const binding = { id: 'binding' as const, userId: 'test-user', installationId: crypto.randomUUID(), workspaceId: crypto.randomUUID(), transportMode: 'https' as const, schemaVersion: 5, pendingLogout: false, localSequence: 0 };
  await db.accountBinding.put(binding);
  await db.serverSyncState.put({ userId: 'test-user', epoch: 'epoch', cursor: 'before', targetRevision: null, lastSuccessfulSyncAt: null, bootstrapState: 'completed' });
  const failCursor = () => { throw new DOMException('Simulated quota failure', 'QuotaExceededError'); };
  db.serverSyncState.hook('updating', failCursor);
  try {
    await injector.get(ServerPullRepository).applyPage('test-user', 'before', { protocolVersion: 1, schemaVersion: 1, epoch: 'epoch', throughRevision: '1', serverHeadRevision: '1', nextCursor: 'after', hasMore: false, items: [{ kind: 'periodDay', entityId: '2024-02-29', revision: '1', deletedAt: null, serverCreatedAt: '2024-02-29T12:00:00.000Z', serverUpdatedAt: '2024-02-29T12:00:00.000Z', payload: { dateKey: '2024-02-29' } }] });
    throw new Error('pull should have failed');
  } catch (error) { if (error instanceof Error && error.message === 'pull should have failed') throw error; }
  finally { db.serverSyncState.hook('updating').unsubscribe(failCursor); }
  assert(!(await db.periodDays.get('2024-02-29')) && (await db.serverSyncState.get('test-user'))?.cursor === 'before' && (await db.serverEntities.count()) === 0, 'pull rollback failed');
  log('PASS: simulated quota error aborts a real IndexedDB pull transaction and preserves cursor');
  const failOutbox = () => { throw new DOMException('Simulated quota failure', 'QuotaExceededError'); };
  db.serverOutbox.hook('creating', failOutbox);
  try {
    await injector.get(LocalMutationRepository).write('periodDay', '2024-02-29', 'upsert', { dateKey: '2024-02-29' }, async () => { await db.periodDays.put({ dateKey: '2024-02-29', year: 2024, month: 1, createdAt: '2024-02-29T12:00:00.000Z', updatedAt: '2024-02-29T12:00:00.000Z' }); });
    throw new Error('mutation should have failed');
  } catch (error) { if (error instanceof Error && error.message === 'mutation should have failed') throw error; }
  finally { db.serverOutbox.hook('creating').unsubscribe(failOutbox); }
  assert(status.issue() === 'write' && !(await db.periodDays.get('2024-02-29')), 'quota notice or rollback failed');
  log('PASS: simulated quota error aborts a real IndexedDB local write and raises the storage notice');
  await reset();
  const old = new Dexie('TrackerApp'); old.version(4).stores(fixture3.stores); await old.open(); old.close();
  const blocker = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open('TrackerApp'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  blocker.onversionchange = () => undefined;
  const opening = db.open();
  await new Promise<void>((resolve, reject) => { const timeout = setTimeout(() => reject(new Error('blocked notice not raised')), 3000); db.on('blocked', () => { clearTimeout(timeout); resolve(); }); });
  assert(status.issue() === 'blocked', 'blocked status missing');
  blocker.close(); await opening;
  log('PASS: blocked upgrade raises the notice and completes after the old connection closes');
  await reset(); await db.open(); await backup.restore(mergeBackup, 'restore');
  log('Ready: press Reload and verify recovery to confirm persistence after reload.');
}
(document.querySelector('#run') as HTMLButtonElement).onclick = () => { void run().catch((error: unknown) => log(`FAIL: ${error instanceof Error ? error.stack : String(error)}`)); };
(document.querySelector('#reload') as HTMLButtonElement).onclick = () => { sessionStorage.setItem('tracker-browser-test-reload', '1'); location.reload(); };
if (sessionStorage.getItem('tracker-browser-test-reload') === '1') {
  sessionStorage.removeItem('tracker-browser-test-reload');
  void (async () => { const day = await db.periodDays.get('2024-02-29'); assert(day?.month === 1 && !!await db.logEntries.get('2024-02-29'), 'restored data missing after reload'); const saved: unknown = JSON.parse(sessionStorage.getItem('tracker-browser-test-backup') ?? 'null'); const preview = await backup.preview(saved); assert(preview.identical['periodDays'] === 1, 'merge preview differs after reload'); await backup.restore(saved, 'merge'); assert(await db.periodDays.count() === 1, 'merge duplicated a record'); log('PASS: restored data survives reload; merge preview and merge preserve records'); })().catch((error: unknown) => log(`FAIL: ${String(error)}`));
}
