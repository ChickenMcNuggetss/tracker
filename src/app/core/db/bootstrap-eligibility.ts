import { db } from './tracker-db';

/** Call inside the same IndexedDB transaction that establishes the binding. */
export async function hasOwnBootstrapData(): Promise<boolean> {
  const [days, logs, settings, tombstones, changes, entities, conflicts, outbox, imports, serverEntities, serverConflicts, states] = await Promise.all([
    db.periodDays.toArray(), db.logEntries.toArray(), db.cycleSettings.toArray(), db.syncTombstones.toArray(),
    db.syncChanges.toArray(), db.syncEntities.toArray(), db.syncConflicts.toArray(), db.serverOutbox.toArray(),
    db.localImports.toArray(), db.serverEntities.toArray(), db.serverConflicts.toArray(), db.serverSyncState.toArray(),
  ]);
  return !!(days.length || logs.length || settings.length || outbox.length || imports.length || serverEntities.length ||
    serverConflicts.length || states.length || tombstones.some(row => row.kind !== 'profileSettings') ||
    changes.some(row => row.kind !== 'profileSettings') || entities.some(row => row.kind !== 'profileSettings') ||
    conflicts.some(row => row.kind !== 'profileSettings'));
}
