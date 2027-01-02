import { expandPeriodRange, rangesFromDays, validatePeriodRange, type PeriodRange } from '../../shared/components/period-range-picker/period-ranges';
import { localKey } from '../services/day-selection.service';
import { fromDateKey } from '../../shared/utils/fromDateKey';
import { computed, inject, Service } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { liveQuery, type EntityTable } from 'dexie';
import { from } from 'rxjs';
import { LocalMutationRepository } from '../db/local-mutation.repository';
import { StorageStatusService } from '../db/storage-status.service';
import {
  db,
  type SyncChangeRecord,
  type SyncEntityRecord,
  type SyncMetadataRecord,
  type SyncTombstoneRecord,
  type SyncConflictRecord,
  type PeriodDayRecord,
  type CycleSettingsRecord,
  type CycleLogRecord,
  type ProfileSettingsType,
  type SyncEntityKind,
} from '../db/tracker-db';
import {
  type SyncChange,
  type SyncConflict,
  type SyncEntity,
  type SyncEntityMap,
  type SyncSnapshot,
  compareSyncChanges,
  createSnapshotMessage,
  getEntityId,
  type SyncMessage,
  type SyncResult,
} from './sync-protocol';

const DEVICE_ID_STORAGE_KEY = 'tracker-device-id';
const DEFAULT_DEVICE_ID_PREFIX = 'device';
const DEFAULT_METADATA: SyncMetadataRecord = {
  id: 'sync',
  deviceId: '',
  datasetVersion: 0,
  lastSyncedAt: null,
  protocolVersion: 3,
  updatedAt: new Date(0).toISOString(),
};

@Service()
export class SyncStorageService {
  private readonly mutations = inject(LocalMutationRepository);
  private readonly storageStatus = inject(StorageStatusService);
  private localWriteQueue: Promise<void> = Promise.resolve();

  readonly metadata = toSignal(from(liveQuery(() => this.readMetadata())), {
    initialValue: undefined as SyncMetadataRecord | undefined,
  });

  readonly pendingChanges = toSignal(from(liveQuery(() => this.readPendingChanges())), {
    initialValue: [] as SyncChangeRecord[],
  });

  readonly recentConflicts = toSignal(from(liveQuery(() => this.readRecentConflicts())), {
    initialValue: [] as SyncConflictRecord[],
  });

  readonly unresolvedConflicts = computed(() =>
    this.recentConflicts().filter((conflict) => conflict.resolution === 'unresolved'),
  );

  readonly deviceId = computed(() => this.metadata()?.deviceId ?? this.getOrCreateDeviceId());

  readonly lastSyncedAt = computed(() => this.metadata()?.lastSyncedAt ?? null);

  readonly datasetVersion = computed(() => this.metadata()?.datasetVersion ?? 0);

  private syncMetadataTable() {
    return this.canUseSyncTables()
      ? (db.table('syncMetadata') as EntityTable<SyncMetadataRecord, 'id'>)
      : null;
  }

  private syncEntitiesTable() {
    return this.canUseSyncTables()
      ? (db.table('syncEntities') as EntityTable<SyncEntityRecord, 'entityKey'>)
      : null;
  }

  private syncChangesTable() {
    return this.canUseSyncTables()
      ? (db.table('syncChanges') as EntityTable<SyncChangeRecord, 'changeId'>)
      : null;
  }

  private syncTombstonesTable() {
    return this.canUseSyncTables()
      ? (db.table('syncTombstones') as EntityTable<SyncTombstoneRecord, 'tombstoneId'>)
      : null;
  }

  private syncConflictsTable() {
    return this.canUseSyncTables()
      ? (db.table('syncConflicts') as EntityTable<SyncConflictRecord, 'conflictId'>)
      : null;
  }

  async ensureInitialized(): Promise<void> {
    try {
      await this.initialize();
    } catch (error) {
      this.storageStatus.reportWriteFailure();
      throw error;
    }
  }

  private async initialize(): Promise<void> {
    await this.backfillExistingData(await this.ensureMetadata());
  }

  private canUseSyncTables(): boolean {
    return typeof (db as { table?: unknown }).table === 'function';
  }

  private async readMetadata(): Promise<SyncMetadataRecord | undefined> {
    const table = this.syncMetadataTable();
    return table ? table.get('sync') : undefined;
  }

  private async readPendingChanges(): Promise<SyncChangeRecord[]> {
    const table = this.syncChangesTable();
    const changes = table ? await table.where('status').equals('pending').toArray() : [];
    return changes.filter((change) => this.isCalendarKind(change.kind));
  }

  private async readRecentConflicts(): Promise<SyncConflictRecord[]> {
    const table = this.syncConflictsTable();
    return table ? table.where('resolution').equals('unresolved').toArray() : [];
  }

  getOrCreateDeviceId(): string {
    const existing = globalThis.localStorage?.getItem(DEVICE_ID_STORAGE_KEY);

    if (existing) {
      return existing;
    }

    const generated = this.generateDeviceId();
    globalThis.localStorage?.setItem(DEVICE_ID_STORAGE_KEY, generated);

    return generated;
  }

  async exportSnapshot(): Promise<SyncSnapshot> {
    await this.ensureInitialized();
    const metadata = await this.ensureMetadata();
    const entitiesTable = this.syncEntitiesTable();
    const tombstonesTable = this.syncTombstonesTable();
    const entities = entitiesTable ? await entitiesTable.toArray() : [];
    const tombstones = tombstonesTable ? await tombstonesTable.toArray() : [];

    return {
      datasetVersion: metadata.datasetVersion,
      createdAt: new Date().toISOString(),
      deviceId: metadata.deviceId,
      entities: entities
        .filter((record) => !record.deletedAt && this.isCalendarKind(record.kind))
        .map((record) => this.toSyncEntity(record)),
      tombstones: tombstones
        .filter((record) => this.isCalendarKind(record.kind))
        .map((record) => ({
        kind: record.kind,
        entityId: record.entityId,
        deviceId: record.deviceId,
        entityVersion: record.entityVersion,
        deletedAt: record.deletedAt,
        updatedAt: record.updatedAt,
        })),
    };
  }

  async exportSnapshotMessages(params: {
    peerId: string;
    maxBytes?: number;
  }): Promise<SyncMessage[]> {
    const snapshot = await this.exportSnapshot();
    const message = createSnapshotMessage({
      deviceId: this.deviceId(),
      peerId: params.peerId,
      sessionId: this.createSessionId(),
      snapshot,
    });

    return [message];
  }

  async getPendingChanges(): Promise<SyncChange[]> {
    const table = this.syncChangesTable();

    if (!table) {
      return [];
    }

    const changes = (await table.where('status').equals('pending').sortBy('createdAt'))
      .filter((change) => this.isCalendarKind(change.kind));

    return changes.map((change) => this.toSyncChange(change));
  }

  async hasSeenChange(changeId: string): Promise<boolean> {
    const table = this.syncChangesTable();

    return table ? !!(await table.get(changeId)) : false;
  }

  async resolveConflict(conflictId: string, resolution: 'local' | 'remote'): Promise<SyncChange | null> {
    const table = this.syncConflictsTable();

    if (!table) {
      return null;
    }

    const record = await table.get(conflictId);

    if (!record || record.resolution !== 'unresolved') {
      return null;
    }

    const selectedChange = JSON.parse(
      resolution === 'local' ? record.localPayload : record.remotePayload,
    ) as SyncChange;
    const change = selectedChange.operation === 'delete'
      ? await this.recordLocalDelete(record.kind, record.entityId)
      : await this.recordLocalUpsert(record.kind, selectedChange.payload as SyncEntityMap[typeof record.kind]);

    await table.update(conflictId, {
      resolution,
      resolvedChangeId: change.changeId,
      resolvedAt: new Date().toISOString(),
    });

    return change;
  }

  /** Atomically commit initial settings and the selected period days. */
  async saveInitialHistory(settings: { cycleLength: number; periodLength: number }, ranges: readonly PeriodRange[]): Promise<void> {
    if (!Number.isSafeInteger(settings.cycleLength) || !Number.isSafeInteger(settings.periodLength) ||
        settings.periodLength < 1 || settings.periodLength > settings.cycleLength) throw new Error('INVALID_SETTINGS');
    const drafts = ranges.map(range => ({ ...range }));
    await this.enqueueLocalWrite(async () => {
      try {
        await db.transaction('rw', db.tables, async () => {
          await this.initialize();
          if (await db.cycleSettings.get('default')) throw new Error('HISTORY_CHANGED');
          const existing = rangesFromDays((await db.periodDays.toArray()).map(day => day.dateKey));
          const checked = [...existing];
          const today = localKey(new Date());
          for (const range of drafts) {
            if (validatePeriodRange(range, checked, today)) throw new Error('HISTORY_CHANGED');
            checked.push(range);
          }
          if (drafts.length) await db.cyclePredictions.delete('default');
          const now = new Date().toISOString();
          const record: CycleSettingsRecord = { id: 'default', ...settings, updatedAt: now };
          await this.mutations.writeInTransaction('cycleSettings', 'default', 'upsert', record,
            () => this.recordLocalUpsertTransaction('cycleSettings', record));
          for (const range of drafts) {
            for (const dateKey of expandPeriodRange(range)) {
              const date = fromDateKey(dateKey);
              const day: PeriodDayRecord = { dateKey, year: date.getFullYear(), month: date.getMonth(), createdAt: now, updatedAt: now };
              await this.mutations.writeInTransaction('periodDay', dateKey, 'upsert', day,
                () => this.recordLocalUpsertTransaction('periodDay', day));
            }
          }
        });
        this.storageStatus.clearWriteFailure('initialHistory');
      } catch (error) {
        if (!(error instanceof Error && error.message === 'HISTORY_CHANGED')) this.storageStatus.reportWriteFailure('initialHistory');
        throw error;
      }
    });
  }

  /** Add draft periods only if the history shown to the user is still current. */
  async addPeriodHistory(ranges: readonly PeriodRange[], expectedDays: readonly string[]): Promise<void> {
    const drafts = ranges.map(range => ({ ...range }));
    const expected = [...expectedDays].sort();
    await this.enqueueLocalWrite(async () => {
      try {
        await db.transaction('rw', db.tables, async () => {
          await this.initialize();
          const actual = (await db.periodDays.toArray()).map(day => day.dateKey).sort();
          if (actual.length !== expected.length || actual.some((day, index) => day !== expected[index])) throw new Error('HISTORY_CHANGED');
          const checked = rangesFromDays(actual);
          const today = localKey(new Date());
          for (const range of drafts) {
            if (validatePeriodRange(range, checked, today)) throw new Error('HISTORY_CHANGED');
            checked.push(range);
          }
          if (drafts.length) await db.cyclePredictions.delete('default');
          const now = new Date().toISOString();
          for (const range of drafts) {
            for (const dateKey of expandPeriodRange(range)) {
              const date = fromDateKey(dateKey);
              const day: PeriodDayRecord = { dateKey, year: date.getFullYear(), month: date.getMonth(), createdAt: now, updatedAt: now };
              await this.mutations.writeInTransaction('periodDay', dateKey, 'upsert', day,
                () => this.recordLocalUpsertTransaction('periodDay', day));
            }
          }
        });
        this.storageStatus.clearWriteFailure('periodHistory');
      } catch (error) {
        if (!(error instanceof Error && error.message === 'HISTORY_CHANGED')) this.storageStatus.reportWriteFailure('periodHistory');
        throw error;
      }
    });
  }

  async recordLocalUpsert<K extends SyncEntityKind>(
    kind: K,
    payload: SyncEntityMap[K],
  ): Promise<SyncChange<K>> {
    return this.enqueueLocalWrite(() => this.recordLocalUpsertNow(kind, payload));
  }

  private async recordLocalUpsertNow<K extends SyncEntityKind>(
    kind: K,
    payload: SyncEntityMap[K],
  ): Promise<SyncChange<K>> {
    await this.ensureInitialized();
    if (this.isCalendarKind(kind)) {
      return this.mutations.write(kind as 'periodDay' | 'cycleSettings' | 'logEntry', getEntityId(kind, payload), 'upsert', payload,
        async () => {
          if (kind === 'periodDay') await db.cyclePredictions.delete('default');
          return this.recordLocalUpsertTransaction(kind, payload);
        });
    }
    return this.recordLocalUpsertTransaction(kind, payload);
  }

  private async recordLocalUpsertTransaction<K extends SyncEntityKind>(
    kind: K, payload: SyncEntityMap[K],
  ): Promise<SyncChange<K>> {
    const entityId = getEntityId(kind, payload);
    const entityKey = this.entityKey(kind, entityId);
    const now = new Date().toISOString();
    const metadata = await this.ensureMetadata();
    const entitiesTable = this.syncEntitiesTable();
    const previous = entitiesTable ? await entitiesTable.get(entityKey) : undefined;
    const entityVersion = (previous?.entityVersion ?? 0) + 1;
    const datasetVersion = metadata.datasetVersion + 1;
    const change = this.createChange(kind, entityId, 'upsert', payload, entityVersion, datasetVersion, now);

    await this.persistAppEntity(kind, payload);
    if (this.canUseSyncTables()) {
      await this.persistChange(change);
      await this.persistEntity(
        entityKey,
        kind,
        entityId,
        payload,
        entityVersion,
        datasetVersion,
        now,
        null,
      );
      await this.persistMetadata({
        ...metadata,
        datasetVersion,
        lastSyncedAt: metadata.lastSyncedAt,
        updatedAt: now,
      });
      await this.removeTombstone(kind, entityId);
    }

    return change;
  }

  async recordLocalDelete<K extends SyncEntityKind>(
    kind: K,
    entityId: string,
  ): Promise<SyncChange<K>> {
    return this.enqueueLocalWrite(() => this.recordLocalDeleteNow(kind, entityId));
  }

  private async recordLocalDeleteNow<K extends SyncEntityKind>(
    kind: K,
    entityId: string,
  ): Promise<SyncChange<K>> {
    await this.ensureInitialized();
    if (this.isCalendarKind(kind)) {
      return this.mutations.write(kind as 'periodDay' | 'cycleSettings' | 'logEntry', entityId, 'delete', null,
        async () => {
          if (kind === 'periodDay') await db.cyclePredictions.delete('default');
          return this.recordLocalDeleteTransaction(kind, entityId);
        });
    }
    return this.recordLocalDeleteTransaction(kind, entityId);
  }

  private async recordLocalDeleteTransaction<K extends SyncEntityKind>(kind: K, entityId: string): Promise<SyncChange<K>> {
    const entityKey = this.entityKey(kind, entityId);
    const now = new Date().toISOString();
    const metadata = await this.ensureMetadata();
    const entitiesTable = this.syncEntitiesTable();
    const previous = entitiesTable ? await entitiesTable.get(entityKey) : undefined;
    const entityVersion = (previous?.entityVersion ?? 0) + 1;
    const datasetVersion = metadata.datasetVersion + 1;
    const change = this.createChange(kind, entityId, 'delete', null, entityVersion, datasetVersion, now);

    await this.deleteAppEntity(kind, entityId);
    if (this.canUseSyncTables()) {
      await this.persistChange(change);
      await this.persistEntity(
        entityKey,
        kind,
        entityId,
        previous ? (JSON.parse(previous.payload) as SyncEntityMap[K]) : null,
        entityVersion,
        datasetVersion,
        now,
        now,
      );
      await this.persistTombstone({
        tombstoneId: this.tombstoneId(kind, entityId),
        kind,
        entityId,
        deviceId: this.deviceId(),
        entityVersion,
        deletedAt: now,
        updatedAt: now,
      });
      await this.persistMetadata({
        ...metadata,
        datasetVersion,
        lastSyncedAt: metadata.lastSyncedAt,
        updatedAt: now,
      });
    }

    return change;
  }

  async applyRemoteChange<K extends SyncEntityKind>(
    change: SyncChange<K>,
  ): Promise<{ applied: boolean; conflict: SyncConflict<SyncEntityKind> | null }> {
    return db.transaction('rw', db.tables, async () => {
      await this.assertPeerWriteAllowed();
      return this.applyRemoteChangeInTransaction(change);
    });
  }

  private async assertPeerWriteAllowed(): Promise<void> {
    const binding = await db.accountBinding.get('binding');
    if (binding?.userId || binding?.transportMode === 'https') throw new Error('PEER_TRANSPORT_DISABLED');
  }

  private async applyRemoteChangeInTransaction<K extends SyncEntityKind>(
    change: SyncChange<K>,
  ): Promise<{ applied: boolean; conflict: SyncConflict<SyncEntityKind> | null }> {
    if (!this.isCalendarKind(change.kind)) {
      return { applied: false, conflict: null };
    }

    const changesTable = this.syncChangesTable();

    if (!changesTable) {
      if (change.operation === 'delete') {
        await this.deleteAppEntity(change.kind, change.entityId);
        if (change.kind === 'periodDay') await db.cyclePredictions.delete('default');
      } else if (change.payload) {
        await this.persistAppEntity(change.kind, change.payload);
        if (change.kind === 'periodDay') await db.cyclePredictions.delete('default');
      }

      return { applied: true, conflict: null };
    }

    const existing = await changesTable.get(change.changeId);

    if (existing) {
      return { applied: false, conflict: null };
    }

    const entitiesTable = this.syncEntitiesTable();
    const localEntity = entitiesTable ? await entitiesTable.get(this.entityKey(change.kind, change.entityId)) : undefined;
    const localChange = localEntity
      ? this.entityRecordToChange(localEntity)
      : null;
    const metadata = await this.ensureMetadata();
    const datasetVersion = Math.max(metadata.datasetVersion, change.datasetVersion);

    const localPending = (await changesTable.where('entityId').equals(change.entityId).toArray())
      .some((record) => record.kind === change.kind && record.status !== 'acked');

    if (!localEntity || (!localPending && this.isRemoteNewer(localChange, change))) {
      await this.persistChange(change, {
        status: 'acked',
        attempts: 1,
        lastAttemptAt: new Date().toISOString(),
        acknowledgedAt: new Date().toISOString(),
      });

      if (change.operation === 'delete') {
        await this.deleteAppEntity(change.kind, change.entityId);
        if (change.kind === 'periodDay') await db.cyclePredictions.delete('default');
        await this.persistTombstone({
          tombstoneId: this.tombstoneId(change.kind, change.entityId),
          kind: change.kind,
          entityId: change.entityId,
          deviceId: change.deviceId,
          entityVersion: change.entityVersion,
          deletedAt: change.updatedAt,
          updatedAt: change.updatedAt,
        });
        await this.persistEntity(
          this.entityKey(change.kind, change.entityId),
          change.kind,
          change.entityId,
          localEntity ? (JSON.parse(localEntity.payload) as SyncEntityMap[K]) : null,
          change.entityVersion,
          datasetVersion,
          change.updatedAt,
          change.updatedAt,
          change.deviceId,
        );
      } else if (change.payload) {
        await this.persistAppEntity(change.kind, change.payload);
        if (change.kind === 'periodDay') await db.cyclePredictions.delete('default');
        await this.persistEntity(
          this.entityKey(change.kind, change.entityId),
          change.kind,
          change.entityId,
          change.payload,
          change.entityVersion,
          datasetVersion,
          change.updatedAt,
          null,
          change.deviceId,
        );
        await this.removeTombstone(change.kind, change.entityId);
      }

      await this.persistMetadata({
        ...metadata,
        datasetVersion,
        lastSyncedAt: metadata.lastSyncedAt,
        updatedAt: new Date().toISOString(),
      });

      return { applied: true, conflict: null };
    }

    if (!localChange) {
      return { applied: false, conflict: null };
    }

    const conflict: SyncConflict<SyncEntityKind> = {
      kind: change.kind,
      entityId: change.entityId,
      localChange: localChange as SyncChange<SyncEntityKind>,
      remoteChange: change,
      resolvedChange: null,
      resolution: 'unresolved',
      reason: 'manual-review-required',
      resolvedAt: new Date().toISOString(),
    };
    await this.persistConflict(conflict);
    await this.persistChange(change, {
      status: 'acked',
      attempts: 1,
      lastAttemptAt: new Date().toISOString(),
      acknowledgedAt: new Date().toISOString(),
    });

    return { applied: false, conflict };
  }

  async applySnapshot(snapshot: SyncSnapshot): Promise<{ applied: number; conflicts: number }> {
    return db.transaction('rw', db.tables, async () => {
      await this.assertPeerWriteAllowed();
      return this.applySnapshotInTransaction(snapshot);
    });
  }

  private async applySnapshotInTransaction(snapshot: SyncSnapshot): Promise<{ applied: number; conflicts: number }> {
    let applied = 0;
    let conflicts = 0;

    for (const entity of snapshot.entities) {
      const remoteChange = this.entityToChange(entity);
      const result = await this.applyRemoteChangeInTransaction(remoteChange);

      if (result.applied) {
        applied += 1;
      } else if (result.conflict) {
        conflicts += 1;
      }
    }

    for (const tombstone of snapshot.tombstones) {
      const remoteChange = this.tombstoneToChange(tombstone);
      const result = await this.applyRemoteChangeInTransaction(remoteChange);

      if (result.applied) {
        applied += 1;
      } else if (result.conflict) {
        conflicts += 1;
      }
    }

    return { applied, conflicts };
  }

  async markSyncCompleted(result: SyncResult): Promise<void> {
    const metadata = await this.ensureMetadata();
    await this.persistMetadata({
      ...metadata,
      datasetVersion: Math.max(metadata.datasetVersion, this.datasetVersion()),
      lastSyncedAt: result.completedAt,
      updatedAt: result.completedAt,
    });
  }

  async acknowledgeChanges(changeIds: string[], datasetVersion: number): Promise<void> {
    const now = new Date().toISOString();
    const table = this.syncChangesTable();

    if (!table) {
      return;
    }

    const records = await table.where('changeId').anyOf(changeIds).toArray();

    await Promise.all(
      records.map((record) =>
        table.update(record.changeId, {
          status: 'acked',
          acknowledgedAt: now,
          updatedAt: now,
          lastAttemptAt: now,
          attempts: record.attempts + 1,
        }),
      ),
    );

    const metadata = await this.ensureMetadata();
    await this.persistMetadata({
      ...metadata,
      datasetVersion: Math.max(metadata.datasetVersion, datasetVersion),
      lastSyncedAt: metadata.lastSyncedAt,
      updatedAt: now,
    });
  }

  async markChangeFailed(changeId: string, errorMessage: string): Promise<void> {
    const table = this.syncChangesTable();

    if (!table) {
      return;
    }

    const existing = await table.get(changeId);
    const now = new Date().toISOString();

    await table.update(changeId, {
      status: 'failed',
      updatedAt: now,
      lastAttemptAt: now,
      attempts: (existing?.attempts ?? 0) + 1,
      lastError: errorMessage,
    });
  }

  private isRemoteNewer<K extends SyncEntityKind>(
    localChange: SyncChange<K> | null,
    remoteChange: SyncChange<K>,
  ): boolean {
    if (!localChange) {
      return true;
    }

    return compareSyncChanges(localChange, remoteChange) < 0;
  }

  private async ensureMetadata(): Promise<SyncMetadataRecord> {
    const table = this.syncMetadataTable();

    if (!table) {
      return {
        ...DEFAULT_METADATA,
        deviceId: this.getOrCreateDeviceId(),
        updatedAt: new Date().toISOString(),
      };
    }

    const existing = await table.get('sync');

    if (existing) {
      if (existing.protocolVersion !== DEFAULT_METADATA.protocolVersion) {
        const updated = {
          ...existing,
          protocolVersion: DEFAULT_METADATA.protocolVersion,
          updatedAt: new Date().toISOString(),
        };
        await table.put(updated);
        return updated;
      }
      return existing;
    }

    const now = new Date().toISOString();
    const metadata: SyncMetadataRecord = {
      ...DEFAULT_METADATA,
      deviceId: this.getOrCreateDeviceId(),
      updatedAt: now,
    };

    await table.put(metadata);

    return metadata;
  }

  private async backfillExistingData(metadata: SyncMetadataRecord): Promise<void> {
    const entitiesTable = this.syncEntitiesTable();

    if (!entitiesTable || metadata.datasetVersion !== 0 || (await entitiesTable.count()) > 0) {
      return;
    }

    const [periodDays, cycleSettings, logEntries] = await Promise.all([
      db.periodDays.toArray(),
      db.cycleSettings.toArray(),
      db.logEntries.toArray(),
    ]);
    const records: Array<{ kind: SyncEntityKind; payload: SyncEntityMap[SyncEntityKind] }> = [
      ...periodDays.map((payload) => ({ kind: 'periodDay' as const, payload })),
      ...cycleSettings.map((payload) => ({ kind: 'cycleSettings' as const, payload })),
      ...logEntries.map((payload) => ({ kind: 'logEntry' as const, payload })),
    ];

    if (!records.length) {
      return;
    }

    let datasetVersion = metadata.datasetVersion;

    for (const { kind, payload } of records) {
      datasetVersion += 1;
      const entityId = getEntityId(kind, payload);
      await this.persistEntity(
        this.entityKey(kind, entityId),
        kind,
        entityId,
        payload,
        1,
        datasetVersion,
        payload.updatedAt,
        null,
      );
    }

    await this.persistMetadata({
      ...metadata,
      datasetVersion,
      updatedAt: new Date().toISOString(),
    });
  }

  private async persistMetadata(metadata: SyncMetadataRecord): Promise<void> {
    const table = this.syncMetadataTable();

    if (!table) {
      return;
    }

    await table.put(metadata);
  }

  private async persistChange<K extends SyncEntityKind>(
    change: SyncChange<K>,
    options: {
      status?: SyncChangeRecord['status'];
      attempts?: number;
      lastAttemptAt?: string | null;
      acknowledgedAt?: string | null;
    } = {},
  ): Promise<void> {
    const table = this.syncChangesTable();

    if (!table) {
      return;
    }

    await table.put({
      changeId: change.changeId,
      kind: change.kind,
      entityId: change.entityId,
      operation: change.operation,
      deviceId: change.deviceId,
      entityVersion: change.entityVersion,
      datasetVersion: change.datasetVersion,
      createdAt: change.createdAt,
      updatedAt: change.updatedAt,
      payload: JSON.stringify(change.payload),
      status: options.status ?? 'pending',
      attempts: options.attempts ?? 0,
      lastAttemptAt: options.lastAttemptAt ?? null,
      acknowledgedAt: options.acknowledgedAt ?? null,
    });
  }

  private async persistEntity<K extends SyncEntityKind>(
    entityKey: string,
    kind: K,
    entityId: string,
    payload: SyncEntityMap[K] | null,
    entityVersion: number,
    datasetVersion: number,
    updatedAt: string,
    deletedAt: string | null,
    deviceId = this.deviceId(),
  ): Promise<void> {
    const entity: SyncEntityRecord = {
      entityKey,
      entityId,
      kind,
      deviceId,
      entityVersion,
      datasetVersion,
      updatedAt,
      deletedAt,
      payload: JSON.stringify(payload),
    };

    const table = this.syncEntitiesTable();

    if (!table) {
      return;
    }

    await table.put(entity);
  }

  private async persistTombstone(record: SyncTombstoneRecord): Promise<void> {
    const table = this.syncTombstonesTable();

    if (!table) {
      return;
    }

    await table.put(record);
  }

  private async removeTombstone(kind: SyncEntityKind, entityId: string): Promise<void> {
    const table = this.syncTombstonesTable();

    if (!table) {
      return;
    }

    await table.delete(this.tombstoneId(kind, entityId));
  }

  private async persistConflict<K extends SyncEntityKind>(conflict: SyncConflict<K>): Promise<void> {
    const table = this.syncConflictsTable();

    if (!table) {
      return;
    }

    await table.put({
      conflictId: `${conflict.kind}:${conflict.entityId}:${conflict.resolvedAt}`,
      kind: conflict.kind,
      entityId: conflict.entityId,
      localChangeId: conflict.localChange.changeId,
      remoteChangeId: conflict.remoteChange.changeId,
      localPayload: JSON.stringify(conflict.localChange),
      remotePayload: JSON.stringify(conflict.remoteChange),
      resolution: conflict.resolution,
      resolvedChangeId: conflict.resolvedChange?.changeId ?? null,
      reason: conflict.reason,
      resolvedAt: conflict.resolvedAt,
    });
  }

  private async persistAppEntity<K extends SyncEntityKind>(
    kind: K,
    payload: SyncEntityMap[K],
  ): Promise<void> {
    switch (kind) {
      case 'periodDay':
        await db.periodDays.put(payload as PeriodDayRecord);
        return;
      case 'cycleSettings':
        await db.cycleSettings.put(payload as CycleSettingsRecord);
        return;
      case 'logEntry':
        await db.logEntries.put(payload as CycleLogRecord);
        return;
      case 'profileSettings':
        await db.profileSettings.put(payload as ProfileSettingsType);
        return;
    }
  }

  private async deleteAppEntity(kind: SyncEntityKind, entityId: string): Promise<void> {
    switch (kind) {
      case 'periodDay':
        await db.periodDays.delete(entityId);
        return;
      case 'cycleSettings':
        await db.cycleSettings.delete(entityId as CycleSettingsRecord['id']);
        return;
      case 'logEntry':
        await db.logEntries.delete(entityId);
        return;
      case 'profileSettings':
        await db.profileSettings.delete(entityId as ProfileSettingsType['id']);
        return;
    }
  }

  private createChange<K extends SyncEntityKind>(
    kind: K,
    entityId: string,
    operation: SyncChange['operation'],
    payload: SyncEntityMap[K] | null,
    entityVersion: number,
    datasetVersion: number,
    now: string,
  ): SyncChange<K> {
    return {
      changeId: `${this.deviceId()}:${kind}:${entityId}:${now}`,
      kind,
      entityId,
      operation,
      deviceId: this.deviceId(),
      entityVersion,
      datasetVersion,
      createdAt: now,
      updatedAt: now,
      payload,
    };
  }

  private entityToChange<K extends SyncEntityKind>(entity: SyncEntity<K>): SyncChange<K> {
    return {
      changeId: `${entity.deviceId}:${entity.kind}:${entity.entityId}:${entity.updatedAt}`,
      kind: entity.kind,
      entityId: entity.entityId,
      operation: entity.deletedAt ? 'delete' : 'upsert',
      deviceId: entity.deviceId,
      entityVersion: entity.entityVersion,
      datasetVersion: entity.datasetVersion,
      createdAt: entity.updatedAt,
      updatedAt: entity.updatedAt,
      payload: entity.deletedAt ? null : entity.payload,
    };
  }

  private tombstoneToChange<K extends SyncEntityKind>(record: {
    kind: K;
    entityId: string;
    deviceId: string;
    entityVersion: number;
    deletedAt: string;
    updatedAt: string;
  }): SyncChange<K> {
    return {
      changeId: `${record.deviceId}:${record.kind}:${record.entityId}:${record.deletedAt}`,
      kind: record.kind,
      entityId: record.entityId,
      operation: 'delete',
      deviceId: record.deviceId,
      entityVersion: record.entityVersion,
      datasetVersion: this.datasetVersion(),
      createdAt: record.deletedAt,
      updatedAt: record.updatedAt,
      payload: null,
    };
  }

  private entityRecordToChange<K extends SyncEntityKind>(entity: SyncEntityRecord): SyncChange<K> {
    return {
      changeId: `${entity.deviceId}:${entity.kind}:${entity.entityId}:${entity.updatedAt}`,
      kind: entity.kind as K,
      entityId: entity.entityId,
      operation: entity.deletedAt ? 'delete' : 'upsert',
      deviceId: entity.deviceId,
      entityVersion: entity.entityVersion,
      datasetVersion: entity.datasetVersion,
      createdAt: entity.updatedAt,
      updatedAt: entity.updatedAt,
      payload: entity.deletedAt
        ? null
        : entity.payload === 'null'
          ? null
          : (JSON.parse(entity.payload) as SyncEntityMap[K]),
    };
  }

  private toSyncEntity(record: SyncEntityRecord): SyncEntity {
    return {
      kind: record.kind,
      entityId: record.entityId,
      payload: (record.payload === 'null' ? null : JSON.parse(record.payload)) as never,
      deviceId: record.deviceId,
      entityVersion: record.entityVersion,
      datasetVersion: record.datasetVersion,
      updatedAt: record.updatedAt,
      deletedAt: record.deletedAt,
    } as SyncEntity;
  }

  private toSyncChange(record: SyncChangeRecord): SyncChange {
    return {
      changeId: record.changeId,
      kind: record.kind,
      entityId: record.entityId,
      operation: record.operation,
      deviceId: record.deviceId,
      entityVersion: record.entityVersion,
      datasetVersion: record.datasetVersion,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      payload: (record.payload === 'null' ? null : JSON.parse(record.payload)) as never,
    };
  }

  private tombstoneId(kind: SyncEntityKind, entityId: string): string {
    return `${kind}:${entityId}`;
  }

  private entityKey(kind: SyncEntityKind, entityId: string): string {
    return `${kind}:${entityId}`;
  }

  private generateDeviceId(): string {
    const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;

    return `${DEFAULT_DEVICE_ID_PREFIX}-${random}`;
  }

  private createSessionId(): string {
    const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    return `${this.deviceId()}:${random}`;
  }

  private isCalendarKind(kind: SyncEntityKind): boolean {
    return kind === 'periodDay' || kind === 'cycleSettings' || kind === 'logEntry';
  }

  private enqueueLocalWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.localWriteQueue.then(operation, operation);
    this.localWriteQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
