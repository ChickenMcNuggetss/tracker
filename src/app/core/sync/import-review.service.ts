import { Injectable, inject } from '@angular/core';
import Dexie from 'dexie';
import { AccountService } from '../account/account.service';
import type { components } from '../account/api-types';
import { isServerRevision } from '../db/import-receipt-base';
import { db, type LocalImportItemRecord } from '../db/tracker-db';
import { withPeersStopped } from './peer-barrier';
import { withWorkspaceLock } from './workspace-lock';
import { canonicalHash } from './canonical-json';

type SyncItem = components['schemas']['SyncItem'];
type Mutation = components['schemas']['Mutation'];

/** Freeze a new review operation without modifying the original import mutation. */
@Injectable({ providedIn: 'root' })
export class ImportReviewService {
  private readonly account = inject(AccountService);

  async exclude(snapshot: LocalImportItemRecord): Promise<void> {
    const session = this.account.session();
    if (!session) throw new Error('ACCOUNT_MISMATCH');
    const saved = await db.localImports.get(snapshot.importId);
    if (!saved || saved.userId !== session.user.id) throw new Error('ACCOUNT_MISMATCH');
    const acquired = await withWorkspaceLock(saved.workspaceId, () => withPeersStopped(saved.workspaceId, () =>
      this.account.withVerifiedSyncSession(session.user.id, async () => {
        const state: unknown = await (await this.account.syncRead(session.user.id, 'sync/state')).json();
        if (!state || typeof state !== 'object' || !('epoch' in state) || state.epoch !== saved.epoch) throw new Error('SYNC_REVIEW_REQUIRED');
        await db.transaction('rw', db.tables, async () => {
          const binding = await db.accountBinding.get('binding');
          const record = await db.localImports.get(snapshot.importId);
          const item = await db.localImportItems.get([snapshot.importId, snapshot.itemId]);
          if (this.account.session() !== session || !binding || binding.pendingLogout || binding.transportMode !== 'https' ||
            binding.userId !== session.user.id || binding.installationId !== session.session.installationId ||
            !record || record.userId !== session.user.id || record.installationId !== binding.installationId ||
            record.workspaceId !== binding.workspaceId || record.epoch !== saved.epoch) throw new Error('ACCOUNT_MISMATCH');
          const canExclude = item && (item.status === 'rejected' || (item.status === 'conflict' && item.reviewAttempts?.at(-1)?.result?.outcome === 'rejected'));
          if (record.state !== 'needs_review' || !item || !canExclude || item.serverResult?.outcome !== item.status ||
            item.serverResult.mutationId !== item.mutationId || item.exclusion || JSON.stringify(item) !== JSON.stringify(snapshot)) throw new Error('IMPORT_REVIEW_CHANGED');
          await db.localImportItems.put({ ...item, exclusion: { reasonCode: 'USER_EXCLUDED', confirmed: false } });
          if (this.account.session() !== session) throw new Error('ACCOUNT_MISMATCH');
        });
      })));
    if (!acquired) throw new Error('WORKSPACE_BUSY');
  }

  async choose(snapshot: LocalImportItemRecord, choice: 'local' | 'server'): Promise<void> {
    const session = this.account.session();
    if (!session) throw new Error('ACCOUNT_MISMATCH');
    const saved = await db.localImports.get(snapshot.importId);
    if (!saved || saved.userId !== session.user.id) throw new Error('ACCOUNT_MISMATCH');
    const acquired = await withWorkspaceLock(saved.workspaceId, () => withPeersStopped(saved.workspaceId, () =>
      this.account.withVerifiedSyncSession(session.user.id, async () => {
        const state: unknown = await (await this.account.syncRead(session.user.id, 'sync/state')).json();
        if (!state || typeof state !== 'object' || !('epoch' in state) || state.epoch !== saved.epoch) throw new Error('SYNC_REVIEW_REQUIRED');
        await db.transaction('rw', db.tables, async () => {
          const binding = await db.accountBinding.get('binding');
          const record = await db.localImports.get(snapshot.importId);
          const item = await db.localImportItems.get([snapshot.importId, snapshot.itemId]);
          if (this.account.session() !== session || !binding || binding.pendingLogout || binding.transportMode !== 'https' ||
            binding.userId !== session.user.id || binding.installationId !== session.session.installationId ||
            !record || record.userId !== session.user.id || record.installationId !== binding.installationId ||
            record.workspaceId !== binding.workspaceId || record.epoch !== saved.epoch) throw new Error('ACCOUNT_MISMATCH');
          if (record.state !== 'needs_review' || !item || item.status !== 'conflict' || item.serverResult?.outcome !== 'conflict' ||
            item.serverResult.mutationId !== item.mutationId || !item.frozenMutation || item.frozenMutation.mutationId !== item.mutationId ||
            item.frozenMutation.importId !== item.importId || item.frozenMutation.importItemId !== item.itemId ||
            JSON.stringify(item) !== JSON.stringify(snapshot)) throw new Error('IMPORT_REVIEW_CHANGED');
          const attempts = item.reviewAttempts ?? [];
          const last = attempts.at(-1);
          if (last && (!last.result || last.result.outcome === 'applied' || last.result.outcome === 'noop')) throw new Error('IMPORT_REVIEW_CHANGED');
          const current: SyncItem | undefined = last?.result ? last.result.current : item.serverResult?.current;
          if (!current || current.kind !== item.kind || current.entityId !== item.entityId || !isServerRevision(current.revision) ||
            !(current.deletedAt === null || typeof current.deletedAt === 'string') ||
            (current.deletedAt !== null) !== (current.payload === null)) throw new Error('INVALID_IMPORT_RESPONSE');
          const payload = choice === 'local' ? item.frozenMutation?.payload : current.payload;
          if (payload === undefined || (payload !== null && (typeof payload !== 'object' || Array.isArray(payload)))) throw new Error('INVALID_FROZEN_IMPORT');
          const mutation: Mutation = { mutationId: crypto.randomUUID(), kind: item.kind, entityId: item.entityId,
            operation: payload === null ? 'delete' : current.deletedAt === null ? 'update' : 'restore',
            expectedRevision: current.revision, payload, resolvesMutationId: item.mutationId };
          const requestHash = await Dexie.waitFor(canonicalHash({ epoch: record.epoch, installationId: binding.installationId, mutation }));
          await db.localImportItems.put({ ...item, reviewAttempts: [...attempts, { choice, mutation, requestHash }] });
          if (this.account.session() !== session) throw new Error('ACCOUNT_MISMATCH');
        });
      })));
    if (!acquired) throw new Error('WORKSPACE_BUSY');
  }
}
