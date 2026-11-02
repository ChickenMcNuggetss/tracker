import { Injectable, inject } from '@angular/core';
import { db, TRACKER_DB_VERSION, type AccountBindingRecord, type ServerEntityKind } from './tracker-db';
import { StorageStatusService } from './storage-status.service';

@Injectable({ providedIn: 'root' })
export class LocalMutationRepository {
  private readonly status = inject(StorageStatusService);
  async write<T>(kind: ServerEntityKind, entityId: string, operation: 'upsert' | 'delete', payload: unknown | null, writePeerAndApp: () => Promise<T>): Promise<T> {
    try {
      return await db.transaction('rw', db.tables, async () => {
      let binding = await db.accountBinding.get('binding');
      if (!binding) {
        binding = this.newBinding();
      }
      const shadow = binding.userId
        ? await db.serverEntities.get([binding.userId, kind, entityId]) : undefined;
      const predecessors = await db.serverOutbox.where('[kind+entityId]').equals([kind, entityId]).toArray();
      const predecessor = predecessors
        .filter((item) => item.workspaceId === binding!.workspaceId && item.status !== 'acknowledged')
        .sort((a, b) => b.localSequence - a.localSequence)[0];
      const localSequence = binding.localSequence + 1;
      const result = await writePeerAndApp();
      await db.serverOutbox.add({
        mutationId: crypto.randomUUID(), workspaceId: binding.workspaceId, userId: binding.userId,
        kind, entityId, operation, payload: structuredClone(payload), expectedRevision: shadow?.revision ?? null,
        predecessorMutationId: predecessor?.mutationId ?? null, localSequence,
        importId: null, itemId: null, status: predecessor ? 'draft' : 'pending', attempts: 0,
        nextAttemptAt: null, lastErrorCode: null, lastErrorFields: [], acknowledgedRevision: null,
      });
      await db.accountBinding.put({ ...binding, localSequence });
      return result;
      });
    } catch (error) {
      this.status.reportWriteFailure();
      throw error;
    }
  }

  newBinding(): AccountBindingRecord {
    return { id: 'binding', userId: null, installationId: crypto.randomUUID(), workspaceId: crypto.randomUUID(),
      transportMode: 'local', schemaVersion: TRACKER_DB_VERSION, pendingLogout: false, localSequence: 0 };
  }
}
