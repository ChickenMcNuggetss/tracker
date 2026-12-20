import { Injectable, inject } from '@angular/core';
import Dexie from 'dexie';
import { AccountApiError, AccountService } from '../account/account.service';
import type { components } from '../account/api-types';
import { db } from '../db/tracker-db';
import { ImportReconciliationService } from '../db/import-reconciliation.service';
import { withWorkspaceLock } from './workspace-lock';
import { withPeersStopped } from './peer-barrier';
import { canonicalHash, canonicalJson } from './canonical-json';
import type { LocalImportItemRecord, LocalImportRecord, ServerOutboxRecord } from '../db/tracker-db';
import { localRecord } from './conflict-resolution.service';
import { importReceiptBase } from '../db/import-receipt-base';
import { BackupService } from '../db/backup.service';
import { CyclePrediction } from '../services/cycle-prediction';
import { derivePeriodStarts } from '../../pages/calendar-page/utils/derive-period-starts';
import { appRecord, type PullItem, type PullPage } from '../db/server-pull.repository';
import { frozenBody } from './account-sync.service';

type Result = components['schemas']['MutationResult'];
export interface ImportRecoveryInspection {
  processed: number;
  expected: number;
  accepted: number;
  conflicts: number;
  rejected: number;
  excluded: number;
  originalSetValid: boolean;
}
export interface ImportRecoveryComparison {
  headRevision: string;
  sourceState: string;
  sessionId: string;
  rows: Array<{ kind: LocalImportItemRecord['kind']; entityId: string; local: unknown; localDeleted: boolean; hasSnapshot: boolean;
    candidate: unknown; candidateDeleted: boolean; excluded: boolean; decisionUnknown: boolean; resolvedBodyMissing: boolean; server: PullItem | null; laterEdits: number; laterChanges: Array<{ sequence: number; deleted: boolean; payload: unknown }> }>;
}
const revision = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d*$/.test(value) && BigInt(value) <= 9223372036854775807n;
const cursorRevision = (value: unknown): value is string => value === '0' || revision(value);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Only an item-specific final disposition proves that an old exclusion cannot be undone. */
async function recoveryDecision(item: LocalImportItemRecord | undefined, locallyExcluded: boolean, epoch: string, installationId: string): Promise<'excluded' | 'safe' | 'unknown'> {
  if (locallyExcluded) return 'excluded';
  if (!item) return 'safe';
  const receipt = item.recoveredReceipt;
  if (!receipt || receipt.mutationId !== item.mutationId) return 'unknown';
  if (receipt.outcome === 'applied' || receipt.outcome === 'noop') return revision(receipt.acceptedRevision) ? 'safe' : 'unknown';
  if (receipt.outcome === 'conflict' || receipt.outcome === 'rejected') {
    if (receipt.importDisposition === 'excluded') return 'excluded';
    if (receipt.importDisposition === 'accepted') {
      const attempt = item.reviewAttempts?.at(-1);
      if (!attempt || !importReceiptBase(item) || !receipt.resolvedByMutationId ||
        receipt.resolvedByMutationId !== attempt.mutation.mutationId) return 'unknown';
      try {
        if (await canonicalHash({ epoch, installationId, mutation: attempt.mutation }) !== attempt.requestHash) return 'unknown';
      } catch { return 'unknown'; }
      return 'safe';
    }
  }
  return 'unknown';
}

/** Processes frozen import bodies; scheduling remains the caller's responsibility. */
@Injectable({ providedIn: 'root' })
export class ImportExchangeService {
  private readonly account = inject(AccountService);
  private readonly reconciliation = inject(ImportReconciliationService);
  private readonly backups = inject(BackupService);
  private readonly prediction = inject(CyclePrediction);

  /** Replay immutable bodies only after all old import slots are occupied. */
  async recoverKnownReceipts(userId: string, importId: string, oldTabsClosed: boolean): Promise<void> {
    if (!oldTabsClosed) throw new Error('LEGACY_TABS_NOT_CONFIRMED');
    const saved = await db.localImports.get(importId);
    const session = this.account.session();
    if (!saved || !session || session.user.id !== userId || saved.userId !== userId) throw new Error('ACCOUNT_MISMATCH');
    const acquired = await withWorkspaceLock(saved.workspaceId, () => withPeersStopped(saved.workspaceId, () =>
      this.account.withVerifiedSyncSession(userId, async () => {
        const initial = await this.checkedImport(userId, importId, session);
        if (initial.state !== 'manifest_mismatch' || !initial.epoch || !initial.installationId) throw new Error('STALE_IMPORT');
        const items = (await db.localImportItems.toArray()).filter(item => item.importId === importId);
        await this.validateFrozenImport(initial, items);
        const raw: unknown = await (await this.account.syncRead(userId, `imports/${importId}`)).json();
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('INVALID_IMPORT_RESPONSE');
        const progress = raw as Record<string, unknown>;
        if (progress['id'] !== importId || progress['expectedItemCount'] !== initial.count ||
          progress['processedItemCount'] !== initial.count) throw new Error('IMPORT_RECOVERY_REVIEW_REQUIRED');
        for (const item of items) {
          const previous = item.recoveredReceipt;
          const needsDisposition = previous && (previous.outcome === 'conflict' || previous.outcome === 'rejected') &&
            previous.importDisposition !== 'excluded' && (previous.importDisposition !== 'accepted' || !previous.resolvedByMutationId);
          if ((item.receiptRecoveryChecked || previous) && !needsDisposition) {
            if (item.recoveredReceipt && (item.recoveredReceipt.mutationId !== item.mutationId ||
              !['applied', 'noop', 'conflict', 'rejected'].includes(item.recoveredReceipt.outcome) ||
              (['applied', 'noop'].includes(item.recoveredReceipt.outcome) && !revision(item.recoveredReceipt.acceptedRevision)))) throw new Error('INVALID_FROZEN_IMPORT');
            continue;
          }
          const requestId = crypto.randomUUID();
          let result: unknown;
          try {
            const body: unknown = await (await this.account.syncPost(userId, 'sync/push', { protocolVersion: 1, schemaVersion: 1,
              epoch: initial.epoch, installationId: initial.installationId, requestId, mutations: [item.frozenMutation] })).json();
            if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('INVALID_PUSH_RESPONSE');
            const envelope = body as Record<string, unknown>;
            if (envelope['requestId'] !== requestId || envelope['epoch'] !== initial.epoch ||
              !Array.isArray(envelope['results']) || envelope['results'].length !== 1) throw new Error('INVALID_PUSH_RESPONSE');
            result = envelope['results'][0];
          } catch (error) {
            // A full import cannot accept a missing original ID. Other errors must not be hidden.
            if (error instanceof AccountApiError && error.code === 'IMPORT_INCOMPLETE') {
              await db.transaction('rw', db.tables, async () => {
                const live = await this.checkedImport(userId, importId, session);
                const current = await db.localImportItems.get([importId, item.itemId]);
                if (JSON.stringify(live) !== JSON.stringify(initial) || !current || JSON.stringify(current) !== JSON.stringify(item)) throw new Error('STALE_IMPORT');
                await db.localImportItems.put({ ...current, receiptRecoveryChecked: true });
                if (this.account.session() !== session) throw new Error('ACCOUNT_MISMATCH');
              });
              continue;
            }
            throw error;
          }
          if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('INVALID_PUSH_RESPONSE');
          const receipt = result as Record<string, unknown>;
          if (receipt['mutationId'] !== item.mutationId || typeof receipt['outcome'] !== 'string' ||
            !['applied', 'noop', 'conflict', 'rejected'].includes(receipt['outcome']) ||
            (receipt['importDisposition'] !== undefined && !['accepted', 'excluded', 'unresolved'].includes(String(receipt['importDisposition']))) ||
            (receipt['importDisposition'] !== undefined && !['conflict', 'rejected'].includes(receipt['outcome'])) ||
            (receipt['resolvedByMutationId'] !== undefined && (receipt['importDisposition'] !== 'accepted' ||
              typeof receipt['resolvedByMutationId'] !== 'string' || !uuid.test(receipt['resolvedByMutationId']))) ||
            (['applied', 'noop'].includes(receipt['outcome']) && !revision(receipt['acceptedRevision']))) throw new Error('INVALID_PUSH_RESPONSE');
          await db.transaction('rw', db.tables, async () => {
            const live = await this.checkedImport(userId, importId, session);
            const current = await db.localImportItems.get([importId, item.itemId]);
            if (JSON.stringify(live) !== JSON.stringify(initial) || !current || JSON.stringify(current) !== JSON.stringify(item)) throw new Error('STALE_IMPORT');
            await db.localImportItems.put({ ...current, recoveredReceipt: result as Result, receiptRecoveryChecked: true });
            if (this.account.session() !== session) throw new Error('ACCOUNT_MISMATCH');
          });
        }
      })));
    if (!acquired) throw new Error('WORKSPACE_BUSY');
  }

  /** Read an account snapshot without changing the saved import, application rows or cursor. */
  async compareMismatch(userId: string, importId: string, oldTabsClosed: boolean): Promise<ImportRecoveryComparison> {
    if (!oldTabsClosed) throw new Error('LEGACY_TABS_NOT_CONFIRMED');
    const saved = await db.localImports.get(importId);
    const session = this.account.session();
    if (!saved || !session || session.user.id !== userId || saved.userId !== userId) throw new Error('ACCOUNT_MISMATCH');
    let comparison: ImportRecoveryComparison | undefined;
    const acquired = await withWorkspaceLock(saved.workspaceId, () => withPeersStopped(saved.workspaceId, () =>
      this.account.withVerifiedSyncSession(userId, async () => {
        const initial = await this.checkedImport(userId, importId, session);
        if (initial.state !== 'manifest_mismatch' || !initial.epoch || !initial.installationId || !Number.isSafeInteger(initial.localSequenceBoundary)) throw new Error('STALE_IMPORT');
        const items = (await db.localImportItems.toArray()).filter(item => item.importId === importId);
        const outbox = (await db.serverOutbox.toArray()).filter(row => row.workspaceId === initial.workspaceId);
        await this.validateFrozenImport(initial, items);
        const key = (kind: string, id: string) => JSON.stringify([kind, id]);
        const needed = new Set(items.map(item => key(item.kind, item.entityId)));
        if (needed.size !== items.length || outbox.some(row => row.userId !== null && row.userId !== userId)) throw new Error('IMPORT_RECOVERY_REVIEW_REQUIRED');
        const later = outbox.filter(row => row.localSequence > Number(initial.localSequenceBoundary));
        for (const row of later) needed.add(key(row.kind, row.entityId));
        const serverRows = new Map<string, PullItem>();
        let cursor = ''; let head = ''; let settled = false;
        for (let pages = 0; pages < 1000; pages++) {
          const path = cursor ? `sync/pull?cursor=${encodeURIComponent(cursor)}` : 'sync/pull';
          const raw: unknown = await (await this.account.syncRead(userId, path)).json();
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('INVALID_PULL_PAGE');
          const page = raw as PullPage;
          if (page.protocolVersion !== 1 || page.schemaVersion !== 1 || page.epoch !== initial.epoch ||
            !cursorRevision(page.throughRevision) || !cursorRevision(page.serverHeadRevision) ||
            BigInt(page.throughRevision) > BigInt(page.serverHeadRevision) || typeof page.hasMore !== 'boolean' ||
            typeof page.nextCursor !== 'string' || !page.nextCursor || (page.hasMore && page.nextCursor === cursor) ||
            !Array.isArray(page.items) || page.items.length > 200) throw new Error('INVALID_PULL_PAGE');
          for (const item of page.items) {
            if (!item || !['periodDay', 'cycleSettings', 'logEntry'].includes(item.kind) || !revision(item.revision) ||
              BigInt(item.revision) > BigInt(page.throughRevision)) throw new Error('INVALID_PULL_ITEM');
            appRecord(item);
            const id = key(item.kind, item.entityId); const previous = serverRows.get(id);
            if (needed.has(id) && (!previous || BigInt(item.revision) > BigInt(previous.revision))) serverRows.set(id, item);
          }
          cursor = page.nextCursor;
          if (!page.hasMore && page.throughRevision === page.serverHeadRevision) {
            const state: unknown = await (await this.account.syncRead(userId, 'sync/state')).json();
            if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('INVALID_SYNC_RESPONSE');
            const value = state as Record<string, unknown>;
            if (value['protocolVersion'] !== 1 || value['schemaVersion'] !== 1 || value['epoch'] !== initial.epoch ||
              !cursorRevision(value['currentRevision'])) throw new Error('INVALID_SYNC_RESPONSE');
            if (value['currentRevision'] === page.throughRevision) { head = page.throughRevision; settled = true; break; }
          }
        }
        if (!settled) throw new Error('IMPORT_RECOVERY_REVIEW_REQUIRED');
        await db.transaction('r', db.tables, async () => {
          const live = await this.checkedImport(userId, importId, session);
          const latestItems = (await db.localImportItems.toArray()).filter(item => item.importId === importId);
          const latestOutbox = (await db.serverOutbox.toArray()).filter(row => row.workspaceId === initial.workspaceId);
          if (JSON.stringify(live) !== JSON.stringify(initial) || JSON.stringify(latestItems) !== JSON.stringify(items) ||
            JSON.stringify(latestOutbox) !== JSON.stringify(outbox)) throw new Error('STALE_IMPORT');
        });
        const candidates = new Map<string, { kind: LocalImportItemRecord['kind']; entityId: string; local: unknown; localDeleted: boolean; hasSnapshot: boolean }>(items.map(item =>
          [key(item.kind, item.entityId), { kind: item.kind, entityId: item.entityId,
            local: item.frozenMutation?.payload ?? null, localDeleted: item.operation === 'delete', hasSnapshot: true }] as const));
        for (const row of later) {
          const id = key(row.kind, row.entityId);
          if (!candidates.has(id)) candidates.set(id, { kind: row.kind, entityId: row.entityId, local: null, localDeleted: false, hasSnapshot: false });
        }
        const rows = await Promise.all([...candidates.values()].map(async item => {
          const changes = later.filter(row => row.kind === item.kind && row.entityId === item.entityId)
            .sort((a, b) => a.localSequence - b.localSequence)
            .map(row => ({ sequence: row.localSequence, deleted: row.operation === 'delete', payload: row.operation === 'delete' ? null : row.payload }));
          const last = later.filter(row => row.kind === item.kind && row.entityId === item.entityId && ['pending', 'draft', 'excluded'].includes(row.status))
            .sort((a, b) => a.localSequence - b.localSequence).at(-1);
          const original = items.find(row => row.kind === item.kind && row.entityId === item.entityId);
          const attempt = original?.reviewAttempts?.at(-1);
          const chosen = attempt?.result && ['applied', 'noop'].includes(attempt.result.outcome) ? attempt.mutation : original?.frozenMutation;
          const localExclusion = original?.exclusion?.confirmed === true || outbox.some(row => row.kind === item.kind && row.entityId === item.entityId && row.status === 'excluded');
          const decision = await recoveryDecision(original, localExclusion, initial.epoch!, initial.installationId!);
          const candidateDeleted = decision !== 'unknown' && (last ? last.operation === 'delete' : chosen?.operation === 'delete');
          const candidate = decision === 'unknown' || candidateDeleted ? null : last?.payload ?? chosen?.payload ?? null;
          return { ...item, candidate, candidateDeleted, excluded: decision === 'excluded', decisionUnknown: decision === 'unknown',
            resolvedBodyMissing: decision === 'unknown' && original?.recoveredReceipt?.importDisposition === 'accepted', server: serverRows.get(key(item.kind, item.entityId)) ?? null,
            laterEdits: changes.length, laterChanges: changes };
        }));
        comparison = { headRevision: head, sourceState: JSON.stringify({ initial, items, outbox }), sessionId: session.session.id, rows };
      })));
    if (!acquired) throw new Error('WORKSPACE_BUSY');
    if (!comparison) throw new Error('INVALID_SYNC_RESPONSE');
    return comparison;
  }

  /** Persist a reviewed recovery import before registering or sending any new mutation. */
  async freezeRecovery(userId: string, importId: string, reviewed: ImportRecoveryComparison, oldTabsClosed: boolean): Promise<string> {
    if (!oldTabsClosed) throw new Error('LEGACY_TABS_NOT_CONFIRMED');
    const fresh = await this.compareMismatch(userId, importId, true);
    if (JSON.stringify(fresh) !== JSON.stringify(reviewed)) throw new Error('IMPORT_DATA_CHANGED');
    const saved = await db.localImports.get(importId);
    const session = this.account.session();
    if (!saved || !session || session.user.id !== userId || saved.userId !== userId) throw new Error('ACCOUNT_MISMATCH');
    let result = '';
    const acquired = await withWorkspaceLock(saved.workspaceId, () => withPeersStopped(saved.workspaceId, () =>
      this.account.withVerifiedSyncSession(userId, async () => {
        const state: unknown = await (await this.account.syncRead(userId, 'sync/state')).json();
        if (!state || typeof state !== 'object' || Array.isArray(state) || (state as Record<string, unknown>)['protocolVersion'] !== 1 ||
          (state as Record<string, unknown>)['schemaVersion'] !== 1 || (state as Record<string, unknown>)['epoch'] !== saved.epoch ||
          (state as Record<string, unknown>)['currentRevision'] !== fresh.headRevision) throw new Error('IMPORT_DATA_CHANGED');
        result = await db.transaction('rw', db.tables, async () => {
          const initial = await this.checkedImport(userId, importId, session);
          const [allImports, allItems, allOutbox, binding] = await Promise.all([
            db.localImports.toArray(), db.localImportItems.toArray(), db.serverOutbox.toArray(), db.accountBinding.get('binding'),
          ]);
          const existing = allImports.find(row => row.recoveryOf === importId && row.workspaceId === initial.workspaceId && row.userId === userId);
          if (existing) return existing.importId;
          const items = allItems.filter(row => row.importId === importId);
          const outbox = allOutbox.filter(row => row.workspaceId === initial.workspaceId);
          if (items.some(item => !item.receiptRecoveryChecked && !item.recoveredReceipt)) throw new Error('IMPORT_RECEIPTS_REQUIRED');
          if (!binding || initial.state !== 'manifest_mismatch' || !initial.epoch || !initial.installationId ||
            JSON.stringify({ initial, items, outbox }) !== fresh.sourceState ||
            outbox.some(row => row.userId !== null && row.userId !== userId) ||
            outbox.some(row => !['pending', 'draft', 'acknowledged', 'superseded', 'excluded'].includes(row.status))) throw new Error('IMPORT_DATA_CHANGED');
          for (const item of items) {
            const localExclusion = item.exclusion?.confirmed === true || outbox.some(row => row.kind === item.kind &&
              row.entityId === item.entityId && row.status === 'excluded');
            if (await Dexie.waitFor(recoveryDecision(item, localExclusion, initial.epoch, initial.installationId)) === 'unknown') throw new Error('IMPORT_DISPOSITION_UNKNOWN');
          }
          const id = crypto.randomUUID();
          const key = (kind: string, entityId: string) => JSON.stringify([kind, entityId]);
          const original = new Map(items.map(item => [key(item.kind, item.entityId), item]));
          const newItems: LocalImportItemRecord[] = [];
          const bases: NonNullable<LocalImportRecord['recoveryBases']> = [];
          const excluded: NonNullable<LocalImportRecord['recoveryExcluded']> = [];
          const normalize = (value: unknown) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
            const { clientCreatedAt: _created, clientUpdatedAt: _updated, createdAt: _localCreated, updatedAt: _localUpdated, year: _year, month: _month, ...content } = value as Record<string, unknown>;
            if (Array.isArray(content['symptoms'])) content['symptoms'] = [...content['symptoms']].sort();
            return content;
          };
          for (const row of fresh.rows) {
            const item = original.get(key(row.kind, row.entityId));
            if (row.excluded) {
              excluded.push({ kind: row.kind, entityId: row.entityId, operation: row.candidateDeleted ? 'delete' : 'upsert', payload: row.candidate });
              continue;
            }
            const changes = outbox.filter(change => change.kind === row.kind && change.entityId === row.entityId &&
              change.localSequence > Number(initial.localSequenceBoundary) && ['pending', 'draft'].includes(change.status))
              .sort((a, b) => a.localSequence - b.localSequence);
            const latest = changes.at(-1);
            const resolved = item?.reviewAttempts?.at(-1);
            if (resolved?.result && ['applied', 'noop'].includes(resolved.result.outcome) &&
              (!item || !importReceiptBase(item) || await Dexie.waitFor(canonicalHash({ epoch: initial.epoch,
                installationId: initial.installationId, mutation: resolved.mutation })) !== resolved.requestHash)) throw new Error('INVALID_FROZEN_IMPORT');
            const selected = resolved?.result && ['applied', 'noop'].includes(resolved.result.outcome) ? resolved.mutation : item?.frozenMutation;
            if (!latest && !selected) throw new Error('IMPORT_DATA_CHANGED');
            const deleted = latest ? latest.operation === 'delete' : selected!.operation === 'delete';
            let payload = deleted ? null : selected?.payload ?? null;
            if (latest && !deleted) payload = frozenBody({ ...latest, expectedRevision: row.server?.revision ?? null,
              baseDeleted: row.server ? row.server.deletedAt !== null : null } as ServerOutboxRecord).payload;
            const same = deleted ? !!row.server && row.server.deletedAt !== null : !!row.server && row.server.deletedAt === null &&
              canonicalJson(JSON.parse(JSON.stringify(normalize(payload)))) === canonicalJson(JSON.parse(JSON.stringify(normalize(row.server.payload))));
            if (same) {
              bases.push({ kind: row.kind, entityId: row.entityId, revision: row.server?.revision ?? null, deleted });
              continue;
            }
            const itemId = crypto.randomUUID(); const mutationId = crypto.randomUUID();
            const operation = deleted ? 'delete' : !row.server ? 'create' : row.server.deletedAt !== null ? 'restore' : 'update';
            const frozenMutation: components['schemas']['Mutation'] = { mutationId, kind: row.kind, entityId: row.entityId,
              operation, expectedRevision: row.server?.revision ?? null, payload, importId: id, importItemId: itemId };
            newItems.push({ importId: id, itemId, kind: row.kind, entityId: row.entityId, operation: deleted ? 'delete' : 'upsert',
              payload, validation: 'pending', mutationId, status: 'pending', acknowledgedRevision: null, frozenMutation });
          }
          const manifest = await Dexie.waitFor(Promise.all(newItems.map(async item => ({ itemId: item.itemId, mutationId: item.mutationId,
            requestHash: await canonicalHash({ epoch: initial.epoch, installationId: initial.installationId, mutation: item.frozenMutation }) }))));
          manifest.sort((a, b) => a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
          const manifestHash = await Dexie.waitFor(canonicalHash(manifest));
          await db.localImports.add({ importId: id, workspaceId: initial.workspaceId, userId, manifestHash, count: newItems.length,
            state: 'frozen', progress: 0, sourceVersion: initial.sourceVersion, exportedBackupAt: initial.exportedBackupAt, completedAt: null,
            epoch: initial.epoch, installationId: initial.installationId, localSequenceBoundary: binding.localSequence, manifest,
            recoveryOf: importId, recoveryBases: bases, recoveryExcluded: excluded });
          for (const item of newItems) await db.localImportItems.add(item);
          if (this.account.session() !== session) throw new Error('ACCOUNT_MISMATCH');
          return id;
        });
      })));
    if (!acquired) throw new Error('WORKSPACE_BUSY');
    return result;
  }

  /** Restore only the original immutable set; server-applied items are never undone. */
  async restoreOriginalSet(userId: string, importId: string, backupValue: unknown, oldTabsClosed: boolean): Promise<void> {
    if (!oldTabsClosed) throw new Error('LEGACY_TABS_NOT_CONFIRMED');
    const backup = await this.backups.validate(backupValue);
    const saved = await db.localImports.get(importId);
    const session = this.account.session();
    if (!saved || !session || session.user.id !== userId || saved.userId !== userId) throw new Error('ACCOUNT_MISMATCH');
    const copy = backup.tables.localImports.find(row => row['importId'] === importId) as unknown as LocalImportRecord | undefined;
    const backupBinding = backup.tables.accountBinding.find(row => row['id'] === 'binding');
    const sourceItems = backup.tables.localImportItems.filter(row => row['importId'] === importId) as unknown as LocalImportItemRecord[];
    if (!copy || !backupBinding || copy.userId !== userId || copy.workspaceId !== saved.workspaceId || copy.installationId !== saved.installationId ||
      copy.epoch !== saved.epoch || copy.manifestHash !== saved.manifestHash || copy.count !== saved.count || copy.sourceVersion !== saved.sourceVersion ||
      copy.localSequenceBoundary !== saved.localSequenceBoundary ||
      backupBinding['userId'] !== userId || backupBinding['workspaceId'] !== saved.workspaceId || backupBinding['installationId'] !== saved.installationId) throw new Error('IMPORT_BACKUP_OUTDATED');
    await this.validateFrozenImport(copy, sourceItems);
    const acquired = await withWorkspaceLock(saved.workspaceId, () => withPeersStopped(saved.workspaceId, () =>
      this.account.withVerifiedSyncSession(userId, async () => {
        const initial = await this.checkedImport(userId, importId, session);
        if (initial.state !== 'manifest_mismatch' || initial.manifestHash !== copy.manifestHash || initial.epoch !== copy.epoch) throw new Error('STALE_IMPORT');
        const raw: unknown = await (await this.account.syncRead(userId, `imports/${importId}`)).json();
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('INVALID_IMPORT_RESPONSE');
        const server = raw as Record<string, unknown>;
        if (server['id'] !== importId || server['expectedItemCount'] !== initial.count || !Number.isSafeInteger(server['processedItemCount']) ||
          Number(server['processedItemCount']) < 0 || Number(server['processedItemCount']) > initial.count) throw new Error('INVALID_IMPORT_RESPONSE');
        const existing = (await db.localImportItems.toArray()).filter(item => item.importId === importId);
        if (existing.some(item => !sourceItems.some(source => source.itemId === item.itemId && source.mutationId === item.mutationId))) throw new Error('IMPORT_BACKUP_OUTDATED');
        const allProcessed = Number(server['processedItemCount']) === initial.count;
        const sameOriginal = existing.length === sourceItems.length && JSON.stringify(initial.manifest) === JSON.stringify(copy.manifest) &&
          existing.every(item => {
            const source = sourceItems.find(value => value.itemId === item.itemId);
            return !!source && item.kind === source.kind && item.entityId === source.entityId && item.operation === source.operation &&
              JSON.stringify(item.payload) === JSON.stringify(source.payload) && JSON.stringify(item.frozenMutation) === JSON.stringify(source.frozenMutation);
          });
        let mergedDecision = false;
        const restored: LocalImportItemRecord[] = [];
        for (const source of sourceItems) {
          const previous = existing.find(item => item.itemId === source.itemId);
          if (!previous) { restored.push(source); continue; }
          let nextItem: LocalImportItemRecord = { ...previous, kind: source.kind, entityId: source.entityId, operation: source.operation,
            payload: source.payload, frozenMutation: source.frozenMutation };
          const proof = previous.recoveredReceipt;
          const candidate = source.reviewAttempts?.at(-1);
          const currentAttempt = previous.reviewAttempts?.at(-1);
          const currentConfirmed = currentAttempt?.result && ['applied', 'noop'].includes(currentAttempt.result.outcome);
          if (!previous.exclusion?.confirmed && proof?.importDisposition === 'accepted' && proof.resolvedByMutationId && !currentConfirmed && candidate &&
            candidate.mutation.mutationId === proof.resolvedByMutationId) {
            if (!initial.epoch || !initial.installationId || !importReceiptBase(source) ||
              proof.mutationId !== source.mutationId || proof.outcome !== source.serverResult?.outcome ||
              !['pending', 'conflict'].includes(previous.status) ||
              await canonicalHash({ epoch: initial.epoch, installationId: initial.installationId, mutation: candidate.mutation }) !== candidate.requestHash ||
              (previous.serverResult && (previous.serverResult.mutationId !== source.serverResult?.mutationId || previous.serverResult.outcome !== source.serverResult?.outcome))) throw new Error('IMPORT_BACKUP_OUTDATED');
            const attempts = previous.reviewAttempts ?? [];
            const duplicate = attempts.findIndex(attempt => attempt.mutation.mutationId === candidate.mutation.mutationId);
            if (duplicate >= 0 && (duplicate !== attempts.length - 1 || JSON.stringify(attempts[duplicate].mutation) !== JSON.stringify(candidate.mutation) ||
              attempts[duplicate].requestHash !== candidate.requestHash || attempts[duplicate].choice !== candidate.choice || attempts[duplicate].result)) throw new Error('IMPORT_BACKUP_OUTDATED');
            const requestId = crypto.randomUUID();
            const response: unknown = await (await this.account.syncPost(userId, 'sync/push', { protocolVersion: 1, schemaVersion: 1,
              epoch: initial.epoch, installationId: initial.installationId, requestId, mutations: [candidate.mutation] })).json();
            if (!response || typeof response !== 'object' || Array.isArray(response)) throw new Error('INVALID_PUSH_RESPONSE');
            const envelope = response as Record<string, unknown>;
            if (envelope['requestId'] !== requestId || envelope['epoch'] !== initial.epoch || !Array.isArray(envelope['results']) || envelope['results'].length !== 1) throw new Error('INVALID_PUSH_RESPONSE');
            const checked: unknown = envelope['results'][0];
            if (!checked || typeof checked !== 'object' || Array.isArray(checked)) throw new Error('INVALID_PUSH_RESPONSE');
            const receipt = checked as Record<string, unknown>;
            if (receipt['mutationId'] !== candidate.mutation.mutationId || receipt['outcome'] !== candidate.result?.outcome ||
              receipt['acceptedRevision'] !== candidate.result?.acceptedRevision || !revision(receipt['acceptedRevision'])) throw new Error('IMPORT_BACKUP_OUTDATED');
            const verified = { ...candidate, result: checked as Result };
            nextItem = { ...nextItem, status: source.status, serverResult: previous.serverResult ?? source.serverResult,
              reviewAttempts: duplicate < 0 ? [...attempts, verified] : [...attempts.slice(0, -1), verified] };
            mergedDecision = true;
          }
          restored.push(nextItem);
        }
        if (allProcessed && sameOriginal && !mergedDecision) throw new Error('IMPORT_RECOVERY_REVIEW_REQUIRED');
        const next = { ...initial, manifest: copy.manifest, progress: restored.filter(item => item.status !== 'pending').length,
          state: allProcessed ? 'manifest_mismatch' : 'frozen' };
        if (next.progress > Number(server['processedItemCount'])) throw new Error('IMPORT_RECOVERY_REVIEW_REQUIRED');
        await this.validateFrozenImport(next, restored);
        await db.transaction('rw', db.tables, async () => {
          const live = await this.checkedImport(userId, importId, session);
          const liveItems = (await db.localImportItems.toArray()).filter(item => item.importId === importId);
          if (JSON.stringify(live) !== JSON.stringify(initial) || JSON.stringify(liveItems) !== JSON.stringify(existing)) throw new Error('STALE_IMPORT');
          for (const item of restored) await db.localImportItems.put(item);
          await db.localImports.put(next);
          if (this.account.session() !== session) throw new Error('ACCOUNT_MISMATCH');
        });
      })));
    if (!acquired) throw new Error('WORKSPACE_BUSY');
  }

  /** Inspect a mismatched import without changing its manifest or sending mutations. */
  async inspectMismatch(userId: string, importId: string): Promise<ImportRecoveryInspection> {
    const saved = await db.localImports.get(importId);
    if (!saved || saved.userId !== userId) throw new Error('ACCOUNT_MISMATCH');
    let inspection: ImportRecoveryInspection | undefined;
    const acquired = await withWorkspaceLock(saved.workspaceId, () => this.account.withVerifiedSyncSession(userId, async () => {
      const session = this.account.session();
      if (!session || session.user.id !== userId) throw new Error('ACCOUNT_MISMATCH');
      const initial = await this.checkedImport(userId, importId, session);
      if (initial.state !== 'manifest_mismatch') throw new Error('STALE_IMPORT');
      const raw: unknown = await (await this.account.syncRead(userId, `imports/${importId}`)).json();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('INVALID_IMPORT_RESPONSE');
      const value = raw as Record<string, unknown>;
      const fields = ['expectedItemCount', 'processedItemCount', 'acceptedItemCount', 'conflictItemCount', 'rejectedItemCount', 'excludedItemCount'] as const;
      if (value['id'] !== importId || fields.some(field => !Number.isSafeInteger(value[field]) || Number(value[field]) < 0) ||
        value['expectedItemCount'] !== initial.count || Number(value['processedItemCount']) > initial.count ||
        Number(value['acceptedItemCount']) + Number(value['conflictItemCount']) + Number(value['rejectedItemCount']) + Number(value['excludedItemCount']) !== Number(value['processedItemCount'])) throw new Error('INVALID_IMPORT_RESPONSE');
      const items = (await db.localImportItems.toArray()).filter(item => item.importId === importId);
      let originalSetValid = true;
      try { await this.validateFrozenImport(initial, items); } catch { originalSetValid = false; }
      await db.transaction('r', db.tables, async () => {
        const current = await this.checkedImport(userId, importId, session);
        const latestItems = (await db.localImportItems.toArray()).filter(item => item.importId === importId);
        if (JSON.stringify(current) !== JSON.stringify(initial) || JSON.stringify(latestItems) !== JSON.stringify(items)) throw new Error('STALE_IMPORT');
      });
      inspection = { expected: Number(value['expectedItemCount']), processed: Number(value['processedItemCount']),
        accepted: Number(value['acceptedItemCount']), conflicts: Number(value['conflictItemCount']),
        rejected: Number(value['rejectedItemCount']), excluded: Number(value['excludedItemCount']), originalSetValid };
    }));
    if (!acquired) throw new Error('WORKSPACE_BUSY');
    if (!inspection) throw new Error('INVALID_IMPORT_RESPONSE');
    return inspection;
  }

  async resume(userId: string, importId: string): Promise<void> {
    const saved = await db.localImports.get(importId);
    if (!saved || saved.userId !== userId) throw new Error('ACCOUNT_MISMATCH');
    const acquired = await withWorkspaceLock(saved.workspaceId, () => withPeersStopped(saved.workspaceId, () => this.account.withVerifiedSyncSession(userId, async () => {
      const session = this.account.session();
      if (!session || session.user.id !== userId) throw new Error('ACCOUNT_MISMATCH');
      let current = await this.checkedImport(userId, importId, session);
      if (current.state === 'manifest_mismatch' || current.state === 'queue_reconciled') return;
      if (current.state === 'server_completed') {
        await this.reconciliation.reconcile(userId, importId);
        return;
      }
      if (!current.epoch || !current.installationId || !current.manifest || current.count !== current.manifest.length) throw new Error('INVALID_FROZEN_IMPORT');
      let items = (await db.localImportItems.toArray()).filter(item => item.importId === importId);
      try { await this.validateFrozenImport(current, items); }
      catch { throw new Error('INVALID_FROZEN_IMPORT'); }
      if (current.state === 'needs_review') {
        const exclusions = items.filter(item => (item.status === 'rejected' || item.status === 'conflict') && item.exclusion && !item.exclusion.confirmed);
        if (exclusions.length > 1) throw new Error('STALE_IMPORT');
        if (exclusions.length === 1) {
          const item = exclusions[0];
          let raw: unknown;
          try {
            raw = await (await this.account.syncPost(userId, `imports/${importId}/complete`,
              { exclusions: [{ mutationId: item.mutationId, reasonCode: item.exclusion!.reasonCode }] })).json();
          } catch (error) {
            if (error instanceof AccountApiError && error.code === 'IMPORT_MANIFEST_MISMATCH') await this.setState(userId, importId, 'manifest_mismatch', session);
            throw error;
          }
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('INVALID_IMPORT_RESPONSE');
          const result = raw as Record<string, unknown>;
          const countFields = ['processedItemCount', 'acceptedItemCount', 'conflictItemCount', 'rejectedItemCount', 'excludedItemCount'] as const;
          if (result['id'] !== importId || !['running', 'needs_review', 'completed'].includes(String(result['status'])) ||
            result['expectedItemCount'] !== current.count || countFields.some(field => !Number.isSafeInteger(result[field]) || Number(result[field]) < 0) ||
            Number(result['excludedItemCount']) < 1 || Number(result['processedItemCount']) > current.count ||
            Number(result['acceptedItemCount']) + Number(result['conflictItemCount']) + Number(result['rejectedItemCount']) + Number(result['excludedItemCount']) !== Number(result['processedItemCount']) ||
            (result['status'] === 'completed' && (result['processedItemCount'] !== current.count || result['conflictItemCount'] !== 0 || result['rejectedItemCount'] !== 0))) throw new Error('INVALID_IMPORT_RESPONSE');
          await db.transaction('rw', db.tables, async () => {
            const live = await this.checkedImport(userId, importId, session);
            const stored = await db.localImportItems.get([importId, item.itemId]);
            if (live.state !== 'needs_review' || !stored || JSON.stringify(stored) !== JSON.stringify(item)) throw new Error('STALE_IMPORT');
            await db.localImportItems.put({ ...stored, exclusion: { reasonCode: 'USER_EXCLUDED', confirmed: true } });
            await db.localImports.put({ ...live, state: result['status'] === 'completed' ? 'server_completed' : result['status'] === 'needs_review' ? 'needs_review' : 'running' });
          });
          current = await this.checkedImport(userId, importId, session);
          if (current.state === 'server_completed') { await this.reconciliation.reconcile(userId, importId); return; }
          if (current.state === 'needs_review') return;
          items = (await db.localImportItems.toArray()).filter(item => item.importId === importId);
        }
      }
      if (current.state === 'needs_review') {
        const pending = items.filter(item => item.reviewAttempts?.at(-1) && !item.reviewAttempts.at(-1)?.result);
        if (pending.length !== 1) return;
        const item = pending[0];
        const attempt = item.reviewAttempts!.at(-1)!;
        const mutation = attempt.mutation;
        if (item.status !== 'conflict' || mutation.resolvesMutationId !== item.mutationId || mutation.kind !== item.kind ||
          mutation.entityId !== item.entityId || !revision(mutation.expectedRevision) || mutation.importId || mutation.importItemId ||
          await canonicalHash({ epoch: current.epoch, installationId: current.installationId, mutation }) !== attempt.requestHash) throw new Error('INVALID_FROZEN_IMPORT');
        const requestId = crypto.randomUUID();
        const response = await this.account.syncPost(userId, 'sync/push', { protocolVersion: 1, schemaVersion: 1,
          epoch: current.epoch, installationId: current.installationId, requestId, mutations: [mutation] });
        const body: unknown = await response.json();
        if (!body || typeof body !== 'object') throw new Error('INVALID_PUSH_RESPONSE');
        const envelope = body as Record<string, unknown>;
        if (envelope['requestId'] !== requestId || envelope['epoch'] !== current.epoch || !Array.isArray(envelope['results']) || envelope['results'].length !== 1) throw new Error('INVALID_PUSH_RESPONSE');
        const result: unknown = envelope['results'][0];
        if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('INVALID_PUSH_RESPONSE');
        const outcome = result as Record<string, unknown>;
        if (outcome['mutationId'] !== mutation.mutationId || typeof outcome['outcome'] !== 'string' ||
          !['applied', 'noop', 'conflict', 'rejected'].includes(outcome['outcome']) ||
          (['applied', 'noop'].includes(outcome['outcome']) && !revision(outcome['acceptedRevision']))) throw new Error('INVALID_PUSH_RESPONSE');
        await db.transaction('rw', db.tables, async () => {
          const live = await this.checkedImport(userId, importId, session);
          const stored = await db.localImportItems.get([importId, item.itemId]);
          if (live.state !== 'needs_review' || live.epoch !== current.epoch || !stored || JSON.stringify(stored) !== JSON.stringify(item)) throw new Error('STALE_IMPORT');
          const attempts = stored.reviewAttempts!;
          const updated = { ...stored, reviewAttempts: [...attempts.slice(0, -1), { ...attempt, result: result as Result }] };
          if (attempt.choice === 'server' && (outcome['outcome'] === 'applied' || outcome['outcome'] === 'noop')) {
            if (!Number.isSafeInteger(live.localSequenceBoundary) || Number(live.localSequenceBoundary) < 0) throw new Error('INVALID_FROZEN_IMPORT');
            const later = (await db.serverOutbox.where('[kind+entityId]').equals([item.kind, item.entityId]).toArray())
              .some(row => row.workspaceId === live.workspaceId && row.localSequence > Number(live.localSequenceBoundary));
            if (!later) {
              const selected = localRecord(item.kind, item.entityId, mutation.payload);
              const table = db.table(item.kind === 'periodDay' ? 'periodDays' : item.kind === 'cycleSettings' ? 'cycleSettings' : 'logEntries');
              if (selected === null) await table.delete(item.entityId); else await table.put(selected);
              if (item.kind === 'periodDay') await db.cyclePredictions.delete('default');
            }
          }
          await db.localImportItems.put(updated);
          const others = (await db.localImportItems.toArray()).filter(other => other.importId === importId && other.itemId !== item.itemId);
          const needsReview = !importReceiptBase(updated) || others.some(other => (other.status === 'conflict' || other.status === 'rejected') && !importReceiptBase(other) && !other.exclusion?.confirmed);
          await db.localImports.put({ ...live, state: needsReview ? 'needs_review' : 'running' });
        });
        if (attempt.choice === 'server' && item.kind === 'periodDay' && (outcome['outcome'] === 'applied' || outcome['outcome'] === 'noop')) {
          const days = await db.periodDays.toArray();
          await this.prediction.calculatePredictions({ periodStarts: derivePeriodStarts(days) });
        }
        current = await this.checkedImport(userId, importId, session);
        if (current.state === 'needs_review') return;
        items = (await db.localImportItems.toArray()).filter(item => item.importId === importId);
      }
      const registered = await this.account.syncPost(userId, 'imports', { importId, manifestHash: current.manifestHash,
        sourceSchemaVersion: current.sourceVersion, expectedItemCount: current.count });
      const registration: unknown = await registered.json();
      if (!registration || typeof registration !== 'object' || (registration as Record<string, unknown>)['id'] !== importId ||
        (registration as Record<string, unknown>)['expectedItemCount'] !== current.count) throw new Error('INVALID_IMPORT_RESPONSE');
      for (const item of items) {
        if (item.status !== 'pending') continue;
        if (!item.frozenMutation || item.frozenMutation.mutationId !== item.mutationId ||
          item.frozenMutation.importId !== importId || item.frozenMutation.importItemId !== item.itemId) throw new Error('INVALID_FROZEN_IMPORT');
        const requestId = crypto.randomUUID();
        const response = await this.account.syncPost(userId, 'sync/push', { protocolVersion: 1, schemaVersion: 1,
          epoch: current.epoch, installationId: current.installationId, requestId, mutations: [item.frozenMutation] });
        const body: unknown = await response.json();
        if (!body || typeof body !== 'object') throw new Error('INVALID_PUSH_RESPONSE');
        const resultBody = body as Record<string, unknown>;
        if (resultBody['requestId'] !== requestId || resultBody['epoch'] !== current.epoch ||
          !Array.isArray(resultBody['results']) || resultBody['results'].length !== 1) throw new Error('INVALID_PUSH_RESPONSE');
        const result: unknown = resultBody['results'][0];
        if (!result || typeof result !== 'object') throw new Error('INVALID_PUSH_RESPONSE');
        const record = result as Record<string, unknown>;
        if (record['mutationId'] !== item.mutationId || typeof record['outcome'] !== 'string' ||
          !['applied', 'noop', 'conflict', 'rejected'].includes(record['outcome']) ||
          ((record['outcome'] === 'applied' || record['outcome'] === 'noop') && !revision(record['acceptedRevision']))) throw new Error('INVALID_PUSH_RESPONSE');
        await db.transaction('rw', db.tables, async () => {
          const live = await this.checkedImport(userId, importId, session);
          const stored = await db.localImportItems.get([importId, item.itemId]);
          if (!stored || stored.status !== 'pending' || stored.mutationId !== item.mutationId || live.epoch !== current.epoch) throw new Error('STALE_IMPORT');
          const outcome = record['outcome'] as Result['outcome'];
          await db.localImportItems.put({ ...stored, status: outcome, serverResult: result as Result,
            acknowledgedRevision: revision(record['acceptedRevision']) ? record['acceptedRevision'] : null });
          await db.localImports.put({ ...live, progress: live.progress + 1,
            state: outcome === 'conflict' || outcome === 'rejected' ? 'needs_review' : 'running' });
        });
        current = await this.checkedImport(userId, importId, session);
        if (current.state === 'needs_review') return;
      }
      try {
        const response = await this.account.syncPost(userId, `imports/${importId}/complete`, { exclusions: [] });
        const result: unknown = await response.json();
        if (!result || typeof result !== 'object' || (result as Record<string, unknown>)['id'] !== importId ||
          (result as Record<string, unknown>)['status'] !== 'completed') throw new Error('INVALID_IMPORT_RESPONSE');
        await this.setState(userId, importId, 'server_completed', session);
        await this.reconciliation.reconcile(userId, importId);
      } catch (error) {
        if (error instanceof AccountApiError && error.code === 'IMPORT_MANIFEST_MISMATCH') await this.setState(userId, importId, 'manifest_mismatch', session);
        throw error;
      }
    })));
    if (!acquired) throw new Error('WORKSPACE_BUSY');
  }

  private async validateFrozenImport(record: LocalImportRecord, items: LocalImportItemRecord[]): Promise<void> {
    if (!record.epoch || !record.installationId || !record.manifest || items.length !== record.count ||
      record.manifest.length !== record.count ||
      record.manifest.some((entry, index) => !uuid.test(entry.itemId) || !uuid.test(entry.mutationId) ||
        !/^[0-9a-f]{64}$/.test(entry.requestHash) || (index > 0 && record.manifest![index - 1].itemId >= entry.itemId)) ||
      items.some(item => !['pending', 'applied', 'noop', 'conflict', 'rejected'].includes(item.status)) ||
      items.filter(item => item.status !== 'pending').length !== record.progress ||
      await canonicalHash(record.manifest) !== record.manifestHash) {
      throw new Error('INVALID_FROZEN_IMPORT');
    }
    const entries = new Map(record.manifest.map(entry => [entry.itemId, entry]));
    if (entries.size !== record.manifest.length || new Set(items.map(item => item.itemId)).size !== items.length ||
      new Set(items.map(item => item.mutationId)).size !== items.length) {
      throw new Error('INVALID_FROZEN_IMPORT');
    }
    for (const item of items) {
      const mutation = item.frozenMutation;
      const entry = entries.get(item.itemId);
      const validRecoveryMutation = !!record.recoveryOf && ((mutation?.operation === 'create' && mutation.expectedRevision === null && item.operation === 'upsert' && mutation.payload !== null) ||
        ((mutation?.operation === 'update' || mutation?.operation === 'restore') && revision(mutation.expectedRevision) && item.operation === 'upsert' && mutation.payload !== null) ||
        (mutation?.operation === 'delete' && (mutation.expectedRevision === null || revision(mutation.expectedRevision)) && item.operation === 'delete' && mutation.payload === null));
      const validOriginalMutation = mutation?.expectedRevision === null && ((item.operation === 'delete' && mutation.operation === 'delete' && mutation.payload === null) ||
        (item.operation === 'upsert' && mutation.operation === 'create' && mutation.payload !== null));
      if (!mutation || !entry || entry.mutationId !== item.mutationId || mutation.mutationId !== item.mutationId ||
        mutation.importId !== record.importId || mutation.importItemId !== item.itemId ||
        mutation.kind !== item.kind || mutation.entityId !== item.entityId || !(record.recoveryOf ? validRecoveryMutation : validOriginalMutation) ||
        await canonicalHash({ epoch: record.epoch, installationId: record.installationId, mutation }) !== entry.requestHash) {
        throw new Error('INVALID_FROZEN_IMPORT');
      }
    }
  }

  private async checkedImport(userId: string, importId: string, session: NonNullable<ReturnType<AccountService['session']>>) {
    const [binding, record] = await Promise.all([db.accountBinding.get('binding'), db.localImports.get(importId)]);
    if (this.account.session() !== session || session.user.id !== userId || !binding || binding.pendingLogout || binding.userId !== userId || binding.transportMode !== 'https' ||
      binding.installationId !== session.session.installationId ||
      !record || record.userId !== userId || record.workspaceId !== binding.workspaceId || record.installationId !== binding.installationId) throw new Error('ACCOUNT_MISMATCH');
    return record;
  }

  private async setState(userId: string, importId: string, state: string, session: NonNullable<ReturnType<AccountService['session']>>): Promise<void> {
    await db.transaction('rw', db.tables, async () => {
      const current = await this.checkedImport(userId, importId, session);
      await db.localImports.put({ ...current, state });
    });
  }
}
