import { Injectable, inject } from '@angular/core';
import { CyclePrediction } from '../services/cycle-prediction';
import { derivePeriodStarts } from '../../pages/calendar-page/utils/derive-period-starts';
import { hasValidLogFields, isDateKey, isOneOf, isTimestamp } from './domain-validation';
import { db, type CycleLogRecord, type CycleSettingsRecord, type PeriodDayRecord, type ServerEntityKind } from './tracker-db';

export interface PullItem {
  kind: ServerEntityKind; entityId: string; revision: string; deletedAt: string | null;
  serverCreatedAt: string; serverUpdatedAt: string; payload: unknown | null;
}
export interface PullPage {
  protocolVersion: 1; schemaVersion: 1; epoch: string; throughRevision: string;
  serverHeadRevision: string; items: PullItem[]; nextCursor: string; hasMore: boolean;
}
const revision = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) && BigInt(value) <= 9223372036854775807n;

export function appRecord(item: PullItem): PeriodDayRecord | CycleSettingsRecord | CycleLogRecord | null {
  if (!revision(item.revision) || item.revision === '0' || !isTimestamp(item.serverCreatedAt) || !isTimestamp(item.serverUpdatedAt) ||
    (item.deletedAt !== null && !isTimestamp(item.deletedAt)) ||
    (item.kind === 'cycleSettings' ? item.entityId !== 'default' : !isDateKey(item.entityId))) throw new Error('INVALID_PULL_ITEM');
  if (item.deletedAt !== null) {
    if (item.payload !== null) throw new Error('INVALID_PULL_ITEM');
    return null;
  }
  if (!item.payload || typeof item.payload !== 'object' || Array.isArray(item.payload)) throw new Error('INVALID_PULL_ITEM');
  const payload = item.payload as Record<string, unknown>;
  const createdAt = isTimestamp(payload['clientCreatedAt']) ? payload['clientCreatedAt'] : item.serverCreatedAt;
  const updatedAt = isTimestamp(payload['clientUpdatedAt']) ? payload['clientUpdatedAt'] : item.serverUpdatedAt;
  if (item.kind === 'periodDay' && payload['dateKey'] === item.entityId) return {
    dateKey: item.entityId, year: Number(item.entityId.slice(0, 4)), month: Number(item.entityId.slice(5, 7)) - 1, createdAt, updatedAt,
  };
  if (item.kind === 'cycleSettings' && payload['id'] === 'default' && Number.isInteger(payload['cycleLength']) &&
    Number(payload['cycleLength']) > 0 && Number(payload['cycleLength']) <= 2147483647 && Number.isInteger(payload['periodLength']) &&
    Number(payload['periodLength']) > 0 && Number(payload['periodLength']) <= 2147483647) return {
    id: 'default', cycleLength: payload['cycleLength'] as number, periodLength: payload['periodLength'] as number, updatedAt,
  };
  if (item.kind === 'logEntry' && payload['dateKey'] === item.entityId && hasValidLogFields(payload)) {
    return { dateKey: item.entityId, flowIntensity: payload.flowIntensity, symptoms: payload.symptoms, mood: payload.mood,
      sexualActivity: payload.sexualActivity, vaginalDischarge: payload.vaginalDischarge, notes: payload.notes, createdAt, updatedAt };
  }
  throw new Error('INVALID_PULL_ITEM');
}

@Injectable({ providedIn: 'root' })
export class ServerPullRepository {
  private readonly prediction = inject(CyclePrediction);

  /** expectedCursor is the cursor used to request this page, preventing stale page commits. */
  async applyPage(userId: string, expectedCursor: string, page: PullPage, verifySession: () => boolean = () => true, installationId?: string): Promise<void> {
    if (!userId || !page || page.protocolVersion !== 1 || page.schemaVersion !== 1 || !page.epoch ||
      !revision(page.throughRevision) || !revision(page.serverHeadRevision) || BigInt(page.throughRevision) > BigInt(page.serverHeadRevision) ||
      typeof page.nextCursor !== 'string' || !page.nextCursor || typeof page.hasMore !== 'boolean' || !Array.isArray(page.items) || page.items.length > 200) throw new Error('INVALID_PULL_PAGE');
    const seen = new Set<string>();
    const records = page.items.map((item) => {
      if (!item || !isOneOf(item.kind, ['periodDay', 'cycleSettings', 'logEntry']) || !revision(item.revision) || BigInt(item.revision) > BigInt(page.throughRevision)) throw new Error('INVALID_PULL_ITEM');
      const key = JSON.stringify([item.kind, item.entityId]);
      if (seen.has(key)) throw new Error('DUPLICATE_PULL_ITEM');
      seen.add(key);
      return appRecord(item);
    });
    const periodChanged = await db.transaction('rw', db.tables, async () => {
      const binding = await db.accountBinding.get('binding');
      if (!verifySession() || !binding || binding.pendingLogout || binding.userId !== userId || binding.transportMode !== 'https' ||
        (installationId !== undefined && binding.installationId !== installationId)) throw new Error('ACCOUNT_MISMATCH');
      const state = await db.serverSyncState.get(userId);
      if (!state || state.cursor !== expectedCursor || (state.epoch !== null && state.epoch !== page.epoch)) throw new Error('STALE_PULL_PAGE');
      if (state.bootstrapOrigin === 'empty-device' && (state.workspaceId !== binding.workspaceId || state.installationId !== binding.installationId)) throw new Error('ACCOUNT_MISMATCH');
      let periodChanged = false;
      for (const [index, item] of page.items.entries()) {
        const key: [string, ServerEntityKind, string] = [userId, item.kind, item.entityId];
        const old = await db.serverEntities.get(key);
        if (old && BigInt(old.revision) >= BigInt(item.revision)) continue;
        const pending = (await db.serverOutbox.where('[kind+entityId]').equals([item.kind, item.entityId]).toArray())
          .filter((entry) => entry.workspaceId === binding.workspaceId && entry.status !== 'acknowledged' && entry.status !== 'superseded')
          .sort((a, b) => a.localSequence - b.localSequence);
        await db.serverEntities.put({ userId, kind: item.kind, entityId: item.entityId, revision: item.revision, deletedAt: item.deletedAt, payload: item.payload });
        if (pending.length) {
          const first = pending[0];
          // A submitted mutation may itself have produced this revision. Only an
          // unsent mutation proves that a changed base came from elsewhere.
          if (first.status === 'pending' && first.attempts === 0 && !first.predecessorMutationId &&
            (first.expectedRevision === null || BigInt(item.revision) > BigInt(first.expectedRevision))) {
            const existing = await db.serverConflicts.where('[userId+status]').equals([userId, 'unresolved']).toArray();
            if (!existing.some((conflict) => conflict.mutationId === first.mutationId && conflict.serverRevision === item.revision)) {
              await db.serverConflicts.add({ conflictId: crypto.randomUUID(), userId, workspaceId: binding.workspaceId,
                mutationId: first.mutationId, kind: item.kind, entityId: item.entityId, baseRevision: first.expectedRevision,
                basePayload: old?.payload ?? null, localCandidate: pending[pending.length - 1].operation === 'delete' ? null : pending[pending.length - 1].payload, serverCandidate: item.payload,
                serverRevision: item.revision, serverDeletedAt: item.deletedAt, status: 'unresolved',
                createdAt: new Date().toISOString(), resolvedAt: null, resolutionMutationId: null });
            }
          }
          continue;
        }
        // Before import completes, existing local data is a recovery candidate, not a clean server row.
        if (state.bootstrapState !== 'completed' && !(state.bootstrapState === 'downloading' && state.bootstrapOrigin === 'empty-device' &&
          state.workspaceId === binding.workspaceId && state.installationId === binding.installationId)) continue;
        const table = db.table(item.kind === 'periodDay' ? 'periodDays' : item.kind === 'cycleSettings' ? 'cycleSettings' : 'logEntries');
        const record = records[index];
        if (record === null) await table.delete(item.entityId);
        else await table.put(record);
        if (item.kind === 'periodDay') periodChanged = true;
      }
      if (periodChanged) await db.cyclePredictions.delete('default');
      await db.serverSyncState.put({ ...state, epoch: page.epoch, cursor: page.nextCursor, targetRevision: page.throughRevision,
        bootstrapState: state.bootstrapState === 'downloading' && state.bootstrapOrigin === 'empty-device' && !page.hasMore ? 'completed' : state.bootstrapState });
      return periodChanged;
    });
    if (periodChanged) {
      const periodDays = await db.periodDays.toArray();
      await this.prediction.calculatePredictions({ periodStarts: derivePeriodStarts(periodDays) });
    }
  }
}
