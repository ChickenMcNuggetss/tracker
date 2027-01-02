import { Injectable, inject } from '@angular/core';
import { db, TRACKER_DB_VERSION, type AccountBindingRecord, type ServerEntityKind } from './tracker-db';
import { StorageStatusService } from './storage-status.service';
import { importReceiptBase, isServerRevision, type ImportRevisionBase } from './import-receipt-base';

@Injectable({ providedIn: 'root' })
export class LocalMutationRepository {
  private readonly status = inject(StorageStatusService);
  async write<T>(kind: ServerEntityKind, entityId: string, operation: 'upsert' | 'delete', payload: unknown | null, writePeerAndApp: () => Promise<T>): Promise<T> {
    try {
      return await db.transaction('rw', db.tables, () => this.writeInTransaction(kind, entityId, operation, payload, writePeerAndApp));
    } catch (error) {
      this.status.reportWriteFailure();
      throw error;
    }
  }

  /** Caller must hold a read-write transaction covering all database tables. */
  async writeInTransaction<T>(kind: ServerEntityKind, entityId: string, operation: 'upsert' | 'delete', payload: unknown | null, writePeerAndApp: () => Promise<T>): Promise<T> {
      let binding = await db.accountBinding.get('binding');
      if (!binding) {
        binding = this.newBinding();
      }
      const shadow = binding.userId
        ? await db.serverEntities.get([binding.userId, kind, entityId]) : undefined;
      const imported = binding.userId ? await this.importBase(binding, kind, entityId) : null;
      const shadowBase: ImportRevisionBase | null = shadow && isServerRevision(shadow.revision)
        ? { revision: shadow.revision, deleted: shadow.deletedAt !== null } : null;
      let base = imported && (!shadowBase || BigInt(imported.revision) > BigInt(shadowBase.revision))
        ? imported : shadowBase;
      const predecessors = await db.serverOutbox.where('[kind+entityId]').equals([kind, entityId]).toArray();
      const syncState = binding.userId ? await db.serverSyncState.get(binding.userId) : undefined;
      for (const item of predecessors) {
        if (item.workspaceId !== binding.workspaceId || item.userId !== binding.userId || item.status !== 'acknowledged' ||
          !syncState?.epoch || item.frozenEpoch !== syncState.epoch || !isServerRevision(item.acknowledgedRevision) ||
          !item.frozenMutation || item.frozenMutation.mutationId !== item.mutationId || !item.serverResult ||
          item.serverResult.mutationId !== item.mutationId || item.serverResult.acceptedRevision !== item.acknowledgedRevision ||
          (item.serverResult.outcome !== 'applied' && item.serverResult.outcome !== 'noop')) continue;
        if (!base || BigInt(item.acknowledgedRevision) > BigInt(base.revision)) {
          base = { revision: item.acknowledgedRevision, deleted: item.frozenMutation.operation === 'delete' };
        }
      }
      const predecessor = predecessors
        .filter((item) => item.workspaceId === binding!.workspaceId && item.status !== 'acknowledged' && item.status !== 'superseded')
        .sort((a, b) => b.localSequence - a.localSequence)[0];
      const excluded = predecessors.some(item => item.workspaceId === binding!.workspaceId && item.status === 'excluded');
      const localSequence = binding.localSequence + 1;
      const result = await writePeerAndApp();
      if (binding.userId) {
        const conflicts = await db.serverConflicts.where('[userId+status]').equals([binding.userId, 'unresolved']).toArray();
        for (const conflict of conflicts) {
          if (conflict.workspaceId === binding.workspaceId && conflict.kind === kind && conflict.entityId === entityId) {
            await db.serverConflicts.put({ ...conflict, localCandidate: operation === 'delete' ? null : structuredClone(payload) });
          }
        }
      }
      await db.serverOutbox.add({
        mutationId: crypto.randomUUID(), workspaceId: binding.workspaceId, userId: binding.userId,
        kind, entityId, operation, payload: structuredClone(payload), expectedRevision: base?.revision ?? null,
        baseDeleted: predecessor ? null : base?.deleted ?? null,
        predecessorMutationId: excluded ? null : predecessor?.mutationId ?? null, localSequence,
        importId: null, itemId: null, status: excluded ? 'excluded' : predecessor ? 'draft' : 'pending', attempts: 0,
        nextAttemptAt: null, lastErrorCode: null, lastErrorFields: [], acknowledgedRevision: null,
      });
      await db.accountBinding.put({ ...binding, localSequence });
      return result;
  }

  /** Receipts establish a revision and deletion state, but do not establish server payload. */
  private async importBase(binding: AccountBindingRecord, kind: ServerEntityKind, entityId: string): Promise<ImportRevisionBase | null> {
    const userId = binding.userId;
    if (!userId) return null;
    const [imports, state] = await Promise.all([
      db.localImports.toArray(), db.serverSyncState.get(userId),
    ]);
    const eligibleImports = imports.filter(record => record.state === 'queue_reconciled' &&
      record.userId === binding.userId && record.workspaceId === binding.workspaceId &&
      record.installationId === binding.installationId && !!record.epoch &&
      (!state?.epoch || state.epoch === record.epoch));
    // Revisions from different epochs are not comparable.
    if (!state?.epoch && new Set(eligibleImports.map(record => record.epoch)).size > 1) return null;
    const itemGroups = await Promise.all(eligibleImports.flatMap(record => (['applied', 'noop', 'conflict'] as const)
      .map(status => db.localImportItems.where('[importId+status]').equals([record.importId, status]).toArray())));
    let base: ImportRevisionBase | null = null;
    for (const record of eligibleImports) {
      if (!record.recoveryOf) continue;
      for (const candidate of record.recoveryBases ?? []) {
        if (candidate.kind === kind && candidate.entityId === entityId && isServerRevision(candidate.revision) &&
          (!base || BigInt(candidate.revision) > BigInt(base.revision))) base = { revision: candidate.revision, deleted: candidate.deleted };
      }
    }
    for (const item of itemGroups.flat()) {
      if (item.kind !== kind || item.entityId !== entityId) continue;
      const candidate = importReceiptBase(item);
      if (candidate && (!base || BigInt(candidate.revision) > BigInt(base.revision))) base = candidate;
    }
    return base;
  }

  newBinding(): AccountBindingRecord {
    return { id: 'binding', userId: null, installationId: crypto.randomUUID(), workspaceId: crypto.randomUUID(),
      transportMode: 'local', schemaVersion: TRACKER_DB_VERSION, pendingLogout: false, localSequence: 0 };
  }
}
