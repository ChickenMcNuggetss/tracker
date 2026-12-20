import { Injectable, inject } from '@angular/core';
import Dexie from 'dexie';
import { AccountService } from '../account/account.service';
import { db, type ServerOutboxRecord } from './tracker-db';
import { importReceiptBase, isServerRevision } from './import-receipt-base';
import { canonicalHash } from '../sync/canonical-json';

/** Reconcile only after all original import items have server receipts. */
@Injectable({ providedIn: 'root' })
export class ImportReconciliationService {
  private readonly account = inject(AccountService);

  async reconcile(userId: string, importId: string): Promise<void> {
    const session = this.account.session();
    if (!session || session.user.id !== userId) throw new Error('ACCOUNT_MISMATCH');
    await db.transaction('rw', db.tables, async () => {
      const [binding, record, allItems, allChanges] = await Promise.all([
        db.accountBinding.get('binding'), db.localImports.get(importId),
        db.localImportItems.toArray(), db.serverOutbox.toArray(),
      ]);
      if (this.account.session() !== session || !binding || binding.pendingLogout || binding.userId !== userId ||
        binding.installationId !== session.session.installationId || binding.transportMode !== 'https' ||
        !record || record.userId !== userId || record.workspaceId !== binding.workspaceId ||
        record.installationId !== binding.installationId) throw new Error('ACCOUNT_MISMATCH');
      if (record.state === 'queue_reconciled') return;
      if (record.state !== 'server_completed' || !record.epoch || !Number.isSafeInteger(record.localSequenceBoundary) ||
        Number(record.localSequenceBoundary) < 0) throw new Error('IMPORT_NOT_READY');
      const boundary = record.localSequenceBoundary!;
      const items = allItems.filter(item => item.importId === importId);
      const isExcluded = (item: typeof items[number]) => (item.status === 'rejected' || item.status === 'conflict') && item.exclusion?.confirmed === true &&
        item.exclusion.reasonCode === 'USER_EXCLUDED' && item.serverResult?.outcome === item.status && item.serverResult.mutationId === item.mutationId;
      if (items.length !== record.count || record.progress !== record.count || items.some(item => !importReceiptBase(item) && !isExcluded(item))) {
        throw new Error('IMPORT_NOT_READY');
      }
      for (const item of items) {
        const attempt = item.reviewAttempts?.at(-1);
        if (attempt && importReceiptBase(item) && await Dexie.waitFor(canonicalHash({ epoch: record.epoch,
          installationId: record.installationId, mutation: attempt.mutation })) !== attempt.requestHash) throw new Error('IMPORT_NOT_READY');
      }
      const key = (kind: string, entityId: string) => JSON.stringify([kind, entityId]);
      const byEntity = new Map(items.map(item => [key(item.kind, item.entityId), item]));
      if (byEntity.size !== items.length) throw new Error('INVALID_FROZEN_IMPORT');
      const bases = new Map((record.recoveryBases ?? []).map(base => [key(base.kind, base.entityId), base]));
      const retained = new Map((record.recoveryExcluded ?? []).map(item => [key(item.kind, item.entityId), item]));
      if ((!record.recoveryOf && bases.size) || bases.size !== (record.recoveryBases ?? []).length ||
        (!record.recoveryOf && retained.size) || retained.size !== (record.recoveryExcluded ?? []).length ||
        [...retained.keys()].some(id => byEntity.has(id) || bases.has(id)) ||
        [...bases.entries()].some(([id, base]) => byEntity.has(id) || (base.revision !== null && !isServerRevision(base.revision)))) throw new Error('INVALID_FROZEN_IMPORT');
      const baseFor = (id: string) => {
        const item = byEntity.get(id);
        if (item) return importReceiptBase(item);
        const base = bases.get(id);
        return base?.revision ? { revision: base.revision, deleted: base.deleted } : null;
      };
      const changes = allChanges.filter(change => change.workspaceId === binding.workspaceId);
      if (changes.some(change => change.userId !== null && change.userId !== userId)) throw new Error('ACCOUNT_MISMATCH');
      const covered = changes.filter(change => change.localSequence <= boundary && change.status !== 'acknowledged' && change.status !== 'superseded' && change.status !== 'excluded');
      if (covered.some(change => (!byEntity.has(key(change.kind, change.entityId)) && !bases.has(key(change.kind, change.entityId)) && !retained.has(key(change.kind, change.entityId))) ||
        !['pending', 'draft'].includes(change.status) || change.attempts !== 0)) throw new Error('IMPORT_QUEUE_REVIEW_REQUIRED');
      const coveredIds = new Set(covered.map(change => change.mutationId));
      const updates: ServerOutboxRecord[] = covered.map(change => {
        const id = key(change.kind, change.entityId); const item = byEntity.get(id);
        return (item && isExcluded(item)) || retained.has(id) ? { ...change, userId, status: 'excluded', predecessorMutationId: null } :
          { ...change, userId, status: 'acknowledged', acknowledgedRevision: baseFor(id)?.revision ?? null };
      });
      for (const change of changes.filter(item => item.localSequence > boundary && item.status !== 'acknowledged' && item.status !== 'superseded' && item.status !== 'excluded')) {
        const imported = byEntity.get(key(change.kind, change.entityId));
        const recoveredBase = bases.get(key(change.kind, change.entityId));
        const keepLocal = retained.has(key(change.kind, change.entityId));
        const dependsOnCovered = change.predecessorMutationId !== null && coveredIds.has(change.predecessorMutationId);
        if (dependsOnCovered && !imported && !recoveredBase && !keepLocal) throw new Error('IMPORT_QUEUE_REVIEW_REQUIRED');
        if ((imported && isExcluded(imported)) || keepLocal) {
          if (!['pending', 'draft'].includes(change.status) || change.attempts !== 0) throw new Error('IMPORT_QUEUE_REVIEW_REQUIRED');
          updates.push({ ...change, userId, predecessorMutationId: null, status: 'excluded' });
          continue;
        }
        if ((imported || recoveredBase) && (dependsOnCovered || change.predecessorMutationId === null)) {
          if (!['pending', 'draft'].includes(change.status) || change.attempts !== 0) throw new Error('IMPORT_QUEUE_REVIEW_REQUIRED');
          const base = baseFor(key(change.kind, change.entityId));
          updates.push({ ...change, userId, predecessorMutationId: null, expectedRevision: base?.revision ?? null,
            baseDeleted: base?.deleted ?? null, status: 'pending' });
        }
      }
      for (const change of updates) await db.serverOutbox.put(change);
      let sequence = binding.localSequence;
      for (const item of items.filter(isExcluded)) {
        if (updates.some(change => change.kind === item.kind && change.entityId === item.entityId && change.status === 'excluded') ||
          changes.some(change => change.kind === item.kind && change.entityId === item.entityId && change.status === 'excluded')) continue;
        if (!Number.isSafeInteger(sequence) || sequence < 0 || !Number.isSafeInteger(sequence + 1)) throw new Error('IMPORT_QUEUE_REVIEW_REQUIRED');
        await db.serverOutbox.add({ mutationId: crypto.randomUUID(), userId, workspaceId: binding.workspaceId,
          kind: item.kind, entityId: item.entityId, operation: item.operation, payload: item.payload,
          expectedRevision: null, baseDeleted: null, predecessorMutationId: null, localSequence: ++sequence,
          importId: null, itemId: null, status: 'excluded', attempts: 0, nextAttemptAt: null,
          lastErrorCode: null, lastErrorFields: [], acknowledgedRevision: null });
      }
      for (const item of retained.values()) {
        if (updates.some(change => change.kind === item.kind && change.entityId === item.entityId && change.status === 'excluded') ||
          changes.some(change => change.kind === item.kind && change.entityId === item.entityId && change.status === 'excluded')) continue;
        if (!Number.isSafeInteger(sequence) || sequence < 0 || !Number.isSafeInteger(sequence + 1)) throw new Error('IMPORT_QUEUE_REVIEW_REQUIRED');
        await db.serverOutbox.add({ mutationId: crypto.randomUUID(), userId, workspaceId: binding.workspaceId,
          kind: item.kind, entityId: item.entityId, operation: item.operation, payload: item.payload,
          expectedRevision: null, baseDeleted: null, predecessorMutationId: null, localSequence: ++sequence,
          importId: null, itemId: null, status: 'excluded', attempts: 0, nextAttemptAt: null,
          lastErrorCode: null, lastErrorFields: [], acknowledgedRevision: null });
      }
      if (sequence !== binding.localSequence) await db.accountBinding.put({ ...binding, localSequence: sequence });
      await db.localImports.put({ ...record, state: 'queue_reconciled' });
    });
  }
}
