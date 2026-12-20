import { Injectable, inject } from '@angular/core';
import { AccountService } from '../account/account.service';
import { hasValidLogFields, isDateKey, isTimestamp } from '../db/domain-validation';
import { isServerRevision } from '../db/import-receipt-base';
import { db, type ServerConflictRecord, type ServerEntityKind } from '../db/tracker-db';
import { CyclePrediction } from '../services/cycle-prediction';
import { derivePeriodStarts } from '../../pages/calendar-page/utils/derive-period-starts';
import { AccountSyncService } from './account-sync.service';
import { withWorkspaceLock } from './workspace-lock';

/** Convert the server representation into the local representation used by the outbox. */
export function localRecord(kind: ServerEntityKind, id: string, value: unknown): Record<string, unknown> | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_CONFLICT');
  const row = value as Record<string, unknown>;
  const now = new Date().toISOString();
  const updatedAt = isTimestamp(row['updatedAt']) ? row['updatedAt'] : isTimestamp(row['clientUpdatedAt']) ? row['clientUpdatedAt'] : now;
  const createdAt = isTimestamp(row['createdAt']) ? row['createdAt'] : isTimestamp(row['clientCreatedAt']) ? row['clientCreatedAt'] : updatedAt;
  if (kind === 'cycleSettings' && id === 'default' && row['id'] === id && Number.isInteger(row['cycleLength']) &&
    Number(row['cycleLength']) > 0 && Number(row['cycleLength']) <= 2147483647 && Number.isInteger(row['periodLength']) &&
    Number(row['periodLength']) > 0 && Number(row['periodLength']) <= 2147483647) {
    return { id, cycleLength: row['cycleLength'], periodLength: row['periodLength'], updatedAt };
  }
  if (!isDateKey(id) || row['dateKey'] !== id) throw new Error('INVALID_CONFLICT');
  if (kind === 'periodDay') return { dateKey: id, year: Number(id.slice(0, 4)), month: Number(id.slice(5, 7)) - 1, createdAt, updatedAt };
  if (kind === 'logEntry' && hasValidLogFields(row)) return { dateKey: id, flowIntensity: row.flowIntensity,
    symptoms: row.symptoms, mood: row.mood, sexualActivity: row.sexualActivity,
    vaginalDischarge: row.vaginalDischarge, notes: row.notes, createdAt, updatedAt };
  throw new Error('INVALID_CONFLICT');
}

@Injectable({ providedIn: 'root' })
export class ConflictResolutionService {
  private readonly account = inject(AccountService);
  private readonly sync = inject(AccountSyncService);
  private readonly prediction = inject(CyclePrediction);

  async resolve(snapshot: ServerConflictRecord, choice: 'local' | 'server'): Promise<void> {
    const session = this.account.session();
    if (!session || session.user.id !== snapshot.userId) throw new Error('ACCOUNT_MISMATCH');
    const acquired = await withWorkspaceLock(snapshot.workspaceId, () => this.account.withVerifiedSyncSession(session.user.id, async () => {
      const stateResponse: unknown = await (await this.account.syncRead(session.user.id, 'sync/state')).json();
      if (!stateResponse || typeof stateResponse !== 'object' || !('epoch' in stateResponse) ||
        typeof stateResponse.epoch !== 'string') throw new Error('INVALID_SYNC_RESPONSE');
      await db.transaction('rw', db.tables, async () => {
        const binding = await db.accountBinding.get('binding');
        const conflict = await db.serverConflicts.get(snapshot.conflictId);
        if (this.account.session() !== session || !binding || binding.userId !== session.user.id || binding.pendingLogout ||
          binding.transportMode !== 'https' || binding.workspaceId !== snapshot.workspaceId || binding.installationId !== session.session.installationId) throw new Error('ACCOUNT_MISMATCH');
        if (!conflict || conflict.status !== 'unresolved' || JSON.stringify(conflict) !== JSON.stringify(snapshot) ||
          !isServerRevision(conflict.serverRevision)) throw new Error('CONFLICT_CHANGED');
        const syncState = await db.serverSyncState.get(session.user.id);
        if (!syncState?.epoch || syncState.epoch !== stateResponse.epoch || syncState.bootstrapState !== 'completed') throw new Error('CONFLICT_CHANGED');
        const relatedConflicts = (await db.serverConflicts.where('[userId+status]').equals([session.user.id, 'unresolved']).toArray())
          .filter(row => row.workspaceId === binding.workspaceId && row.kind === conflict.kind && row.entityId === conflict.entityId);
        if (relatedConflicts.some(row => row.mutationId !== conflict.mutationId || !isServerRevision(row.serverRevision) ||
          BigInt(row.serverRevision) > BigInt(conflict.serverRevision) || JSON.stringify(row.localCandidate) !== JSON.stringify(conflict.localCandidate))) throw new Error('CONFLICT_CHANGED');
        const rows = (await db.serverOutbox.where('[kind+entityId]').equals([conflict.kind, conflict.entityId]).toArray())
          .filter(row => row.workspaceId === binding.workspaceId && row.status !== 'acknowledged' && row.status !== 'superseded')
          .sort((a, b) => a.localSequence - b.localSequence);
        if (!rows.some(row => row.mutationId === conflict.mutationId) || rows.some(row => row.userId !== session.user.id ||
          row.importId !== null || row.status === 'sending' || row.status === 'rejected')) throw new Error('CONFLICT_CHANGED');
        const latest = rows[rows.length - 1];
        if (JSON.stringify(latest.operation === 'delete' ? null : latest.payload) !== JSON.stringify(conflict.localCandidate)) throw new Error('CONFLICT_CHANGED');
        const shadow = await db.serverEntities.get([session.user.id, conflict.kind, conflict.entityId]);
        if (shadow && BigInt(shadow.revision) > BigInt(conflict.serverRevision)) throw new Error('CONFLICT_CHANGED');
        if ((conflict.serverDeletedAt !== null) !== (conflict.serverCandidate === null)) throw new Error('INVALID_CONFLICT');
        const selected = localRecord(conflict.kind, conflict.entityId, choice === 'local' ? conflict.localCandidate : conflict.serverCandidate);
        const id = crypto.randomUUID();
        const sequence = binding.localSequence + 1;
        for (const row of rows) await db.serverOutbox.put({ ...row, status: 'superseded' });
        await db.serverOutbox.add({ mutationId: id, userId: session.user.id, workspaceId: binding.workspaceId,
          kind: conflict.kind, entityId: conflict.entityId, operation: selected === null ? 'delete' : 'upsert', payload: selected,
          expectedRevision: conflict.serverRevision, baseDeleted: conflict.serverDeletedAt !== null, predecessorMutationId: null,
          localSequence: sequence, importId: null, itemId: null, status: 'pending', attempts: 0, nextAttemptAt: null,
          lastErrorCode: null, lastErrorFields: [], acknowledgedRevision: null });
        const table = db.table(conflict.kind === 'periodDay' ? 'periodDays' : conflict.kind === 'cycleSettings' ? 'cycleSettings' : 'logEntries');
        if (selected === null) await table.delete(conflict.entityId); else await table.put(selected);
        if (conflict.kind === 'periodDay') await db.cyclePredictions.delete('default');
        await db.serverEntities.put({ userId: session.user.id, kind: conflict.kind, entityId: conflict.entityId,
          revision: conflict.serverRevision, deletedAt: conflict.serverDeletedAt, payload: conflict.serverCandidate });
        const resolvedAt = new Date().toISOString();
        for (const related of relatedConflicts) await db.serverConflicts.put({ ...related, status: 'resolved', resolvedAt, resolutionMutationId: id });
        await db.accountBinding.put({ ...binding, localSequence: sequence });
        if (this.account.session() !== session) throw new Error('ACCOUNT_MISMATCH');
      });
    }));
    if (!acquired) throw new Error('WORKSPACE_BUSY');
    this.sync.retry();
    if (snapshot.kind === 'periodDay') {
      void db.periodDays.toArray().then(days => this.prediction.calculatePredictions({ periodStarts: derivePeriodStarts(days) })).catch(() => undefined);
    }
  }
}
