import { Injectable } from '@angular/core';
import { db, TRACKER_DB_NAME, TRACKER_DB_VERSION } from './tracker-db';
import { hasValidLogFields, isDateKey, isOneOf, isTimestamp } from './domain-validation';

const KEYS = {
  periodDays: ['dateKey'], cyclePredictions: ['id'], cycleSettings: ['id'], logEntries: ['dateKey'],
  profileSettings: ['id'], syncMetadata: ['id'], syncEntities: ['entityKey'], syncChanges: ['changeId'],
  syncTombstones: ['tombstoneId'], syncConflicts: ['conflictId'], accountBinding: ['id'],
  serverSyncState: ['userId'], serverEntities: ['userId', 'kind', 'entityId'], serverOutbox: ['mutationId'],
  serverConflicts: ['conflictId'], localImports: ['importId'], localImportItems: ['importId', 'itemId'],
} as const;
type TableName = keyof typeof KEYS;
type Row = Record<string, unknown>;
type BackupTables = Record<TableName, Row[]>;
const TABLES = Object.keys(KEYS) as TableName[];
export interface TrackerBackup {
  format: 'tracker-backup'; version: 1; database: string; schemaVersion: number;
  exportedAt: string; tables: BackupTables; checksum: string;
}
export interface RecoveryPreview {
  counts: Record<string, number>;
  existingCounts: Record<string, number>;
  additions: Record<string, number>;
  identical: Record<string, number>;
  conflicts: Array<{ table: string; key: string }>;
  canRestore: boolean;
  canMerge: boolean;
}

function keyOf(table: TableName, row: Row): string | string[] {
  const parts = KEYS[table].map((name) => row[name]);
  if (parts.some((part) => typeof part !== 'string' || !part)) throw new Error(`INVALID_BACKUP_KEY:${table}`);
  return parts.length === 1 ? parts[0] as string : parts as string[];
}
function validDomain(table: TableName, row: Row): boolean {
  const timestamp = isTimestamp;
  const str = (key: string) => typeof row[key] === 'string';
  const nullableString = (key: string) => row[key] === null || str(key);
  const number = (key: string) => Number.isSafeInteger(row[key]) && Number(row[key]) >= 0;
  const kind = () => isOneOf(row['kind'], ['periodDay', 'cycleSettings', 'logEntry', 'profileSettings']);
  if (table === 'periodDays') return isDateKey(row['dateKey']) && row['year'] === Number(row['dateKey'].slice(0, 4)) &&
    row['month'] === Number(row['dateKey'].slice(5, 7)) - 1 && timestamp(row['createdAt']) && timestamp(row['updatedAt']);
  if (table === 'cycleSettings') return row['id'] === 'default' && Number.isSafeInteger(row['cycleLength']) && Number(row['cycleLength']) > 0 &&
    Number.isSafeInteger(row['periodLength']) && Number(row['periodLength']) > 0 && timestamp(row['updatedAt']);
  if (table === 'logEntries') return isDateKey(row['dateKey']) && hasValidLogFields(row) && timestamp(row['createdAt']) && timestamp(row['updatedAt']);
  if (table === 'profileSettings') return row['id'] === 'default' && typeof row['language'] === 'string' &&
    (row['theme'] === undefined || row['theme'] === 'dark' || row['theme'] === 'light') && timestamp(row['updatedAt']);
  switch (table) {
    case 'cyclePredictions': return row['id'] === 'default' && !!row['nextPeriod'] && !!row['ovulation'] && timestamp(row['updatedAt']);
    case 'syncMetadata': return row['id'] === 'sync' && str('deviceId') && number('datasetVersion') && number('protocolVersion') && nullableString('lastSyncedAt') && str('updatedAt');
    case 'syncEntities': return kind() && str('entityId') && str('deviceId') && number('entityVersion') && number('datasetVersion') && str('updatedAt') && nullableString('deletedAt') && str('payload');
    case 'syncChanges': return kind() && str('entityId') && str('deviceId') && number('entityVersion') && number('datasetVersion') && str('createdAt') && str('updatedAt') && str('payload') && isOneOf(row['operation'], ['upsert', 'delete']) && isOneOf(row['status'], ['pending', 'sent', 'acked', 'failed']) && number('attempts') && nullableString('lastAttemptAt') && nullableString('acknowledgedAt');
    case 'syncTombstones': return kind() && str('entityId') && str('deviceId') && number('entityVersion') && str('deletedAt') && str('updatedAt');
    case 'syncConflicts': return kind() && str('entityId') && str('localChangeId') && str('remoteChangeId') && str('localPayload') && str('remotePayload') && isOneOf(row['resolution'], ['unresolved', 'local', 'remote']) && nullableString('resolvedChangeId') && str('reason') && str('resolvedAt');
    case 'accountBinding': return row['id'] === 'binding' && nullableString('userId') && str('installationId') && str('workspaceId') && isOneOf(row['transportMode'], ['local', 'peer', 'https']) && number('schemaVersion') && number('localSequence') && typeof row['pendingLogout'] === 'boolean';
    case 'serverSyncState': return nullableString('epoch') && str('cursor') && nullableString('targetRevision') && nullableString('lastSuccessfulSyncAt') && str('bootstrapState');
    case 'serverEntities': return kind() && row['kind'] !== 'profileSettings' && str('revision') && nullableString('deletedAt') && Object.hasOwn(row, 'payload');
    case 'serverOutbox': return kind() && row['kind'] !== 'profileSettings' && str('workspaceId') && nullableString('userId') && str('entityId') && isOneOf(row['operation'], ['upsert', 'delete']) && nullableString('expectedRevision') && (row['baseDeleted'] === undefined || row['baseDeleted'] === null || typeof row['baseDeleted'] === 'boolean') && Object.hasOwn(row, 'payload') && nullableString('predecessorMutationId') && number('localSequence') && nullableString('importId') && nullableString('itemId') && isOneOf(row['status'], ['draft', 'pending', 'sending', 'acknowledged', 'conflict', 'rejected', 'superseded', 'excluded']) && number('attempts') && nullableString('nextAttemptAt') && nullableString('lastErrorCode') && Array.isArray(row['lastErrorFields']) && row['lastErrorFields'].every((value: unknown) => typeof value === 'string') && nullableString('acknowledgedRevision');
    case 'serverConflicts': return kind() && str('userId') && str('workspaceId') && str('mutationId') && str('entityId') && nullableString('baseRevision') && Object.hasOwn(row, 'basePayload') && Object.hasOwn(row, 'localCandidate') && Object.hasOwn(row, 'serverCandidate') && str('serverRevision') && nullableString('serverDeletedAt') && isOneOf(row['status'], ['unresolved', 'resolved']) && str('createdAt') && nullableString('resolvedAt') && nullableString('resolutionMutationId');
    case 'localImports': return str('workspaceId') && nullableString('userId') && str('manifestHash') && number('count') && str('state') && number('progress') && number('sourceVersion') && nullableString('exportedBackupAt') && nullableString('completedAt');
    case 'localImportItems': return kind() && str('entityId') && isOneOf(row['operation'], ['upsert', 'delete']) && Object.hasOwn(row, 'payload') && str('validation') && str('mutationId') && str('status') && nullableString('acknowledgedRevision');
  }
}

@Injectable({ providedIn: 'root' })
export class BackupService {
  async export(): Promise<TrackerBackup> {
    const tables = await db.transaction('r', db.tables, async () => {
      const entries = await Promise.all(TABLES.map(async (name) => [name, await db.table(name).toArray()] as const));
      return Object.fromEntries(entries) as BackupTables;
    });
    const body = { format: 'tracker-backup' as const, version: 1 as const, database: TRACKER_DB_NAME,
      schemaVersion: TRACKER_DB_VERSION, exportedAt: new Date().toISOString(), tables };
    return { ...body, checksum: await this.checksum(body) };
  }

  async validate(value: unknown): Promise<TrackerBackup> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_BACKUP');
    const backup = value as Partial<TrackerBackup>;
    if (backup.format !== 'tracker-backup' || backup.version !== 1 || backup.database !== TRACKER_DB_NAME ||
      backup.schemaVersion !== TRACKER_DB_VERSION || typeof backup.exportedAt !== 'string' || !Number.isFinite(Date.parse(backup.exportedAt)) ||
      typeof backup.checksum !== 'string' || !backup.tables || typeof backup.tables !== 'object' ||
      Object.keys(backup.tables).length !== TABLES.length || Object.keys(backup).some((key) =>
        !['format', 'version', 'database', 'schemaVersion', 'exportedAt', 'tables', 'checksum'].includes(key)) ||
      TABLES.some((name) => !Array.isArray(backup.tables?.[name]))) throw new Error('INVALID_BACKUP');
    const { checksum, ...body } = backup;
    if (await this.checksum(body) !== checksum) throw new Error('BACKUP_CHECKSUM_MISMATCH');
    for (const table of TABLES) {
      const seen = new Set<string>();
      for (const row of backup.tables[table]) {
        if (!row || typeof row !== 'object' || Array.isArray(row) || !validDomain(table, row)) throw new Error(`INVALID_BACKUP_ROW:${table}`);
        const key = JSON.stringify(keyOf(table, row));
        if (seen.has(key)) throw new Error(`DUPLICATE_BACKUP_KEY:${table}`);
        seen.add(key);
      }
    }
    return backup as TrackerBackup;
  }

  async preview(value: unknown): Promise<RecoveryPreview> {
    const backup = await this.validate(value);
    return db.transaction('r', db.tables, () => this.previewInTransaction(backup));
  }

  /** Restore only into an empty workspace. Merge never overwrites a different record. */
  async restore(value: unknown, mode: 'restore' | 'merge'): Promise<RecoveryPreview> {
    const backup = await this.validate(value);
    if (mode !== 'restore' && mode !== 'merge') throw new Error('INVALID_RECOVERY_MODE');
    return db.transaction('rw', db.tables, async () => {
      const preview = await this.previewInTransaction(backup);
      if (mode === 'restore' ? !preview.canRestore : !preview.canMerge) throw new Error('RECOVERY_CONFLICT');
      for (const table of TABLES) {
        for (const row of backup.tables[table]) {
          const key = keyOf(table, row);
          const existing = await db.table(table).get(key);
          if (existing === undefined) await db.table(table).add(row);
          else if (mode === 'restore' && (table === 'accountBinding' || table === 'syncMetadata')) await db.table(table).put(row);
        }
      }
      return preview;
    });
  }

  private async previewInTransaction(backup: TrackerBackup): Promise<RecoveryPreview> {
    const counts: Record<string, number> = {}, existingCounts: Record<string, number> = {};
    const additions: Record<string, number> = {}, identical: Record<string, number> = {};
    const conflicts: RecoveryPreview['conflicts'] = [];
    for (const table of TABLES) {
      counts[table] = backup.tables[table].length;
      existingCounts[table] = await db.table(table).count();
      additions[table] = 0; identical[table] = 0;
      for (const row of backup.tables[table]) {
        const key = keyOf(table, row);
        const existing: unknown = await db.table(table).get(key);
        if (existing === undefined) additions[table]++;
        else if (JSON.stringify(existing) === JSON.stringify(row)) identical[table]++;
        else conflicts.push({ table, key: JSON.stringify(key) });
      }
    }
    const currentBinding = await db.accountBinding.get('binding');
    const incomingBinding = backup.tables.accountBinding[0];
    if (!currentBinding || !incomingBinding) {
      conflicts.push({ table: 'accountBinding', key: 'workspace-identity-required' });
    }
    if ((currentBinding?.userId && !incomingBinding && TABLES.some((table) => counts[table] > 0)) ||
      (incomingBinding?.['userId'] && !currentBinding && TABLES.some((table) => existingCounts[table] > 0))) {
      conflicts.push({ table: 'accountBinding', key: 'unbound-workspace' });
    }
    if (currentBinding && incomingBinding && (currentBinding.workspaceId !== incomingBinding['workspaceId'] || currentBinding.userId !== incomingBinding['userId'])) {
      conflicts.push({ table: 'accountBinding', key: 'workspace' });
    }
    if (currentBinding?.userId && ['periodDays', 'logEntries', 'cycleSettings'].some((table) => additions[table] > 0)) {
      // Account import must stage and review incoming domain rows before sync.
      conflicts.push({ table: 'accountBinding', key: 'account-import-required' });
    }
    // An active row and a legacy deletion are competing recovery candidates.
    for (const tombstone of backup.tables.syncTombstones) {
      const table = tombstone['kind'] === 'periodDay' ? 'periodDays' : tombstone['kind'] === 'logEntry' ? 'logEntries' : tombstone['kind'] === 'cycleSettings' ? 'cycleSettings' : null;
      if (table && typeof tombstone['entityId'] === 'string' && await db.table(table).get(tombstone['entityId'])) {
        conflicts.push({ table: 'syncTombstones', key: String(tombstone['tombstoneId']) });
      }
      if (table && backup.tables[table].some((row) => keyOf(table, row) === tombstone['entityId'])) {
        conflicts.push({ table: 'syncTombstones', key: String(tombstone['tombstoneId']) });
      }
    }
    for (const [table, kind] of [['periodDays', 'periodDay'], ['logEntries', 'logEntry'], ['cycleSettings', 'cycleSettings']] as const) {
      for (const row of backup.tables[table]) {
        const key = keyOf(table, row) as string;
        if (await db.syncTombstones.get(`${kind}:${key}`)) conflicts.push({ table, key });
      }
    }
    const metadata = await db.syncMetadata.get('sync');
    const pristineBinding = !currentBinding || (currentBinding.userId === null && currentBinding.transportMode === 'local' &&
      currentBinding.localSequence === 0 && !currentBinding.pendingLogout);
    const pristineMetadata = !metadata || (metadata.datasetVersion === 0 && metadata.lastSyncedAt === null);
    const otherwiseEmpty = TABLES.every((table) => table === 'accountBinding' || table === 'syncMetadata' || existingCounts[table] === 0);
    return { counts, existingCounts, additions, identical, conflicts,
      canRestore: otherwiseEmpty && pristineBinding && pristineMetadata, canMerge: conflicts.length === 0 };
  }

  private async checksum(value: unknown): Promise<string> {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
}
