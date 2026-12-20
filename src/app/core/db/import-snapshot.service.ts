import { Injectable, inject } from '@angular/core';
import Dexie from 'dexie';
import { AccountService } from '../account/account.service';
import type { components } from '../account/api-types';
import { canonicalHash } from '../sync/canonical-json';
import { withWorkspaceLock } from '../sync/workspace-lock';
import { withPeersStopped } from '../sync/peer-barrier';
import { BackupService, type TrackerBackup } from './backup.service';
import { AccountBindingService } from './account-binding.service';
import { db, TRACKER_DB_VERSION, type LocalImportItemRecord, type ServerEntityKind } from './tracker-db';

type Mutation = components['schemas']['Mutation'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Freeze original import requests before any import registration or push. */
@Injectable({ providedIn: 'root' })
export class ImportSnapshotService {
  private readonly account = inject(AccountService);
  private readonly binding = inject(AccountBindingService);
  private readonly backups = inject(BackupService);

  async freeze(userId: string, backup: TrackerBackup, legacyTabsClosed: boolean, expectedCount: number): Promise<string> {
    if (!legacyTabsClosed) throw new Error('LEGACY_TABS_NOT_CONFIRMED');
    await this.backups.validate(backup);
    const session = this.account.session();
    if (!session || session.user.id !== userId) throw new Error('ACCOUNT_MISMATCH');
    const initial = await this.binding.getOrCreate();
    let importId = '';
    const acquired = await withWorkspaceLock(initial.workspaceId, async () => {
      await withPeersStopped(initial.workspaceId, () => this.account.withVerifiedSyncSession(userId, async () => {
        const response = await this.account.syncRead(userId, 'sync/state');
        const state: unknown = await response.json();
        if (!state || typeof state !== 'object' || (state as Record<string, unknown>)['protocolVersion'] !== 1 ||
          (state as Record<string, unknown>)['schemaVersion'] !== 1 || typeof (state as Record<string, unknown>)['epoch'] !== 'string' ||
          !uuid.test((state as { epoch: string }).epoch)) throw new Error('INVALID_SYNC_STATE');
        const epoch = (state as { epoch: string }).epoch;
        importId = await db.transaction('rw', db.tables, async () => {
          const current = await db.accountBinding.get('binding');
          if (this.account.session() !== session || !current || current.workspaceId !== initial.workspaceId || current.installationId !== initial.installationId ||
            current.installationId !== session.session.installationId ||
            current.pendingLogout || (current.userId !== null && current.userId !== userId)) throw new Error('ACCOUNT_MISMATCH');
          const backupBinding = backup.tables?.accountBinding?.find(row => row['id'] === 'binding');
          if (!backupBinding || backupBinding['workspaceId'] !== current.workspaceId ||
            backupBinding['installationId'] !== current.installationId || backupBinding['userId'] !== current.userId) {
            throw new Error('IMPORT_BACKUP_OUTDATED');
          }
          if ((await db.localImports.toArray()).some(item => item.workspaceId === current.workspaceId && item.state !== 'completed')) throw new Error('IMPORT_ALREADY_EXISTS');
          if ((await db.syncConflicts.toArray()).some(item => item.resolution === 'unresolved')) throw new Error('LEGACY_CONFLICTS_REQUIRE_REVIEW');
          const [days, settings, logs, tombstones] = await Promise.all([
            db.periodDays.toArray(), db.cycleSettings.toArray(), db.logEntries.toArray(), db.syncTombstones.toArray(),
          ]);
          const id = crypto.randomUUID();
          const candidates: Array<{ kind: ServerEntityKind; entityId: string; operation: 'upsert' | 'delete'; payload: Mutation['payload'] }> = [
            ...days.map(day => ({ kind: 'periodDay' as const, entityId: day.dateKey, operation: 'upsert' as const,
              payload: { dateKey: day.dateKey, clientCreatedAt: day.createdAt, clientUpdatedAt: day.updatedAt } })),
            ...settings.map(setting => ({ kind: 'cycleSettings' as const, entityId: 'default', operation: 'upsert' as const,
              payload: { id: 'default' as const, cycleLength: setting.cycleLength, periodLength: setting.periodLength, clientUpdatedAt: setting.updatedAt } })),
            ...logs.map(log => ({ kind: 'logEntry' as const, entityId: log.dateKey, operation: 'upsert' as const,
              payload: { dateKey: log.dateKey, flowIntensity: log.flowIntensity, symptoms: log.symptoms, mood: log.mood,
                sexualActivity: log.sexualActivity, vaginalDischarge: log.vaginalDischarge, notes: log.notes,
                clientCreatedAt: log.createdAt, clientUpdatedAt: log.updatedAt } })),
          ];
          const active = new Set(candidates.map(item => `${item.kind}:${item.entityId}`));
          for (const tombstone of tombstones) {
            if ((tombstone.kind === 'periodDay' || tombstone.kind === 'cycleSettings' || tombstone.kind === 'logEntry') &&
              !active.has(`${tombstone.kind}:${tombstone.entityId}`)) {
              candidates.push({ kind: tombstone.kind, entityId: tombstone.entityId, operation: 'delete', payload: null });
            }
          }
          if (!Number.isSafeInteger(expectedCount) || candidates.length !== expectedCount) throw new Error('IMPORT_DATA_CHANGED');
          const sameRows = (left: unknown[], right: unknown[]) =>
            JSON.stringify(left.map(value => JSON.stringify(value)).sort()) === JSON.stringify(right.map(value => JSON.stringify(value)).sort());
          if (!backup.tables || !sameRows(days, backup.tables.periodDays) || !sameRows(settings, backup.tables.cycleSettings) ||
            !sameRows(logs, backup.tables.logEntries) || !sameRows(tombstones, backup.tables.syncTombstones) ||
            !sameRows(await db.syncConflicts.toArray(), backup.tables.syncConflicts) ||
            !sameRows(await db.serverOutbox.toArray(), backup.tables.serverOutbox)) throw new Error('IMPORT_BACKUP_OUTDATED');
          const items: LocalImportItemRecord[] = candidates.map(candidate => {
            const itemId = crypto.randomUUID();
            const mutationId = crypto.randomUUID();
            const frozenMutation: Mutation = { mutationId, kind: candidate.kind, entityId: candidate.entityId,
              operation: candidate.operation === 'delete' ? 'delete' : 'create', expectedRevision: null,
              payload: candidate.payload, importId: id, importItemId: itemId };
            return { importId: id, itemId, kind: candidate.kind, entityId: candidate.entityId, operation: candidate.operation,
              payload: candidate.payload, validation: 'pending', mutationId, status: 'pending', acknowledgedRevision: null, frozenMutation };
          });
          const manifest = await Dexie.waitFor(Promise.all(items.map(async item => ({ itemId: item.itemId, mutationId: item.mutationId,
            requestHash: await canonicalHash({ epoch, installationId: current.installationId, mutation: item.frozenMutation }) }))));
          manifest.sort((a, b) => a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
          const manifestHash = await Dexie.waitFor(canonicalHash(manifest));
          await db.accountBinding.put({ ...current, userId, transportMode: 'https' });
          await db.localImports.add({ importId: id, workspaceId: current.workspaceId, userId, manifestHash,
            count: items.length, state: 'frozen', progress: 0, sourceVersion: TRACKER_DB_VERSION,
            exportedBackupAt: backup.exportedAt, completedAt: null, epoch, installationId: current.installationId,
            localSequenceBoundary: current.localSequence, manifest });
          for (const item of items) await db.localImportItems.add(item);
          return id;
        });
      }, true));
    });
    if (!acquired) throw new Error('WORKSPACE_BUSY');
    return importId;
  }
}
