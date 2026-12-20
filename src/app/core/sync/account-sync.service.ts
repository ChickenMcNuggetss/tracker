import { DestroyRef, Injectable, effect, inject, signal } from '@angular/core';
import { liveQuery } from 'dexie';
import { AccountApiError, AccountService } from '../account/account.service';
import type { components } from '../account/api-types';
import { db, type AccountBindingRecord, type ServerOutboxRecord } from '../db/tracker-db';
import { isServerRevision } from '../db/import-receipt-base';
import { ServerPullRepository, type PullPage } from '../db/server-pull.repository';
import { withWorkspaceLock } from './workspace-lock';
import { withPeersStopped } from './peer-barrier';
import { hasOwnBootstrapData } from '../db/bootstrap-eligibility';

type Mutation = components['schemas']['Mutation'];
type Session = NonNullable<ReturnType<AccountService['session']>>;
type SyncStatus = 'local' | 'working' | 'synced' | 'waiting' | 'signin' | 'review' | 'error';

export function frozenBody(row: ServerOutboxRecord): Mutation {
  if (row.operation === 'delete' && row.expectedRevision === null) throw new Error('SYNC_REVIEW_REQUIRED');
  if (row.expectedRevision !== null && (row.baseDeleted === null || row.baseDeleted === undefined)) throw new Error('SYNC_REVIEW_REQUIRED');
  const operation = row.operation === 'delete' ? 'delete' : row.expectedRevision === null ? 'create' : row.baseDeleted ? 'restore' : 'update';
  let payload: Mutation['payload'] = null;
  if (operation !== 'delete') {
    if (!row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload)) throw new Error('SYNC_REVIEW_REQUIRED');
    const p = row.payload as Record<string, unknown>;
    if (row.kind === 'periodDay') payload = { dateKey: row.entityId, clientCreatedAt: p['createdAt'] as string, clientUpdatedAt: p['updatedAt'] as string };
    else if (row.kind === 'cycleSettings') payload = { id: 'default', cycleLength: p['cycleLength'] as number, periodLength: p['periodLength'] as number, clientUpdatedAt: p['updatedAt'] as string };
    else payload = { dateKey: row.entityId, flowIntensity: p['flowIntensity'] as 'none', symptoms: p['symptoms'] as [], mood: p['mood'] as 'calm', sexualActivity: p['sexualActivity'] as boolean, vaginalDischarge: p['vaginalDischarge'] as boolean, notes: p['notes'] as string, clientCreatedAt: p['createdAt'] as string, clientUpdatedAt: p['updatedAt'] as string };
  }
  return { mutationId: row.mutationId, kind: row.kind, entityId: row.entityId, operation, expectedRevision: row.expectedRevision, payload };
}

@Injectable({ providedIn: 'root' })
export class AccountSyncService {
  private readonly account = inject(AccountService);
  private readonly pull = inject(ServerPullRepository);
  private readonly destroy = inject(DestroyRef);
  readonly status = signal<SyncStatus>('local');
  private started = false;
  private running = false;
  private again = false;
  private retries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private paused = false;

  constructor() {
    effect(() => { const session = this.account.session(); if (session) { this.paused = false; this.schedule(); } else this.status.set('signin'); });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    const subscription = liveQuery(async () => ({ binding: await db.accountBinding.get('binding'), imports: await db.localImports.toArray(), outbox: await db.serverOutbox.toArray() })).subscribe({ next: () => this.schedule(), error: () => this.status.set('error') });
    const wake = () => { if (document.visibilityState === 'visible') this.schedule(); };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    const interval = setInterval(wake, 60_000);
    this.destroy.onDestroy(() => { subscription.unsubscribe(); window.removeEventListener('online', wake); document.removeEventListener('visibilitychange', wake); clearInterval(interval); clearTimeout(this.timer); });
    this.schedule();
  }

  retry(): void { this.retries = 0; this.paused = false; clearTimeout(this.timer); this.timer = undefined; this.schedule(); }

  /** The caller confirms that old-version tabs remain closed during binding. */
  async beginBootstrap(oldTabsClosed: boolean): Promise<void> {
    if (!oldTabsClosed) throw new Error('LEGACY_TABS_NOT_CONFIRMED');
    const session = this.account.session();
    if (!session) throw new Error('ACCOUNT_MISMATCH');
    const initial = await db.accountBinding.get('binding');
    if (!initial) throw new Error('ACCOUNT_MISMATCH');
    let acquired: boolean;
    try { acquired = await withWorkspaceLock(initial.workspaceId, () => withPeersStopped(initial.workspaceId,
      () => this.account.withVerifiedSyncSession(session.user.id, async () => {
        const response = await this.account.syncRead(session.user.id, 'sync/state');
        const value: unknown = await response.json();
        if (!value || typeof value !== 'object' || (value as Record<string, unknown>)['protocolVersion'] !== 1 ||
          (value as Record<string, unknown>)['schemaVersion'] !== 1 || typeof (value as Record<string, unknown>)['epoch'] !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test((value as { epoch: string }).epoch)) throw new Error('INVALID_SYNC_RESPONSE');
        const epoch = (value as { epoch: string }).epoch;
        await db.transaction('rw', db.tables, async () => {
          const binding = await db.accountBinding.get('binding');
          if (this.account.session() !== session || !binding || binding.pendingLogout || binding.userId !== null ||
            binding.workspaceId !== initial.workspaceId || binding.installationId !== session.session.installationId || binding.installationId !== initial.installationId) throw new Error('ACCOUNT_MISMATCH');
          if (await hasOwnBootstrapData()) throw new Error('BOOTSTRAP_LOCAL_DATA');
          await db.accountBinding.put({ ...binding, userId: session.user.id, transportMode: 'https' });
          await db.serverSyncState.put({ userId: session.user.id, epoch, cursor: '', targetRevision: null, lastSuccessfulSyncAt: null,
            bootstrapState: 'downloading', bootstrapOrigin: 'empty-device', workspaceId: binding.workspaceId, installationId: binding.installationId });
        });
      }, true))); }
    catch (error) {
      if (error instanceof AccountApiError && error.status === 401) { this.paused = true; this.account.expireSyncSession(session); this.status.set('signin'); }
      throw error;
    }
    if (!acquired) throw new Error('WORKSPACE_BUSY');
    this.retry();
  }
  private schedule(): void {
    if (!this.started || this.paused || this.timer) return;
    if (this.running) { this.again = true; return; }
    void this.run();
  }

  private async run(): Promise<void> {
    this.running = true;
    const attempted = this.account.session();
    try {
      const session = attempted;
      const binding = await db.accountBinding.get('binding');
      if (!session || !binding || binding.userId !== session.user.id || binding.pendingLogout || binding.transportMode !== 'https') { this.status.set('local'); return; }
      const imports = await db.localImports.toArray();
      if (imports.some(item => item.recoveryOf && item.workspaceId === binding.workspaceId && item.userId === binding.userId &&
        item.state !== 'queue_reconciled' && item.state !== 'completed')) { this.status.set('review'); return; }
      const syncState = await db.serverSyncState.get(session.user.id);
      const bootstrap = syncState?.bootstrapOrigin === 'empty-device' && syncState.workspaceId === binding.workspaceId &&
        syncState.installationId === binding.installationId && ['downloading', 'completed'].includes(syncState.bootstrapState);
      if (!bootstrap && !imports.some(item => item.workspaceId === binding.workspaceId && item.userId === binding.userId && item.installationId === binding.installationId && item.state === 'queue_reconciled')) { this.status.set('local'); return; }
      this.status.set('working');
      const acquired = await withWorkspaceLock(binding.workspaceId, () => this.account.withVerifiedSyncSession(session.user.id, () => this.exchange(binding, session)));
      if (!acquired) { this.status.set('waiting'); return; }
      this.retries = 0; this.status.set('synced');
    } catch (error) {
      if (error instanceof AccountApiError && error.status === 401) { this.paused = true; if (attempted) this.account.expireSyncSession(attempted); this.status.set('signin'); }
      else if (error instanceof AccountApiError && (error.status === 426 || error.code === 'SYNC_EPOCH_CHANGED' || error.code === 'SYNC_QUOTA_EXCEEDED')) { this.paused = true; this.status.set('review'); }
      else if (error instanceof Error && ['ACCOUNT_MISMATCH', 'SYNC_REVIEW_REQUIRED', 'INVALID_SYNC_RESPONSE'].includes(error.message)) { this.paused = true; this.status.set('review'); }
      else if (error instanceof AccountApiError && error.status !== 429 && error.status < 500) { this.paused = true; this.status.set('error'); }
      else {
        this.status.set('waiting');
        if (++this.retries <= 5) {
          const header = error instanceof AccountApiError ? error.retryAfter : null;
          const parsed = header ? (/^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()) : 0;
          const delay = Math.max(Number.isFinite(parsed) ? parsed : 0, Math.min(60_000, 1000 * 2 ** (this.retries - 1)) * (0.75 + Math.random() * 0.5));
          this.timer = setTimeout(() => { this.timer = undefined; this.schedule(); }, Math.min(delay, 2_147_483_647));
        } else { this.paused = true; this.status.set('error'); }
      }
    } finally {
      this.running = false;
      if (this.again) { this.again = false; this.schedule(); }
    }
  }

  private async checked(binding: AccountBindingRecord, session: Session): Promise<void> {
    const current = await db.accountBinding.get('binding');
    if (this.account.session() !== session || !current || current.pendingLogout || current.userId !== session.user.id || current.workspaceId !== binding.workspaceId || current.installationId !== session.session.installationId || current.transportMode !== 'https') throw new Error('ACCOUNT_MISMATCH');
  }

  private async exchange(binding: AccountBindingRecord, session: Session): Promise<void> {
    const userId = session.user.id;
    await this.account.renewSyncSession(userId);
    const response = await this.account.syncRead(userId, 'sync/state');
    const value: unknown = await response.json();
    if (!value || typeof value !== 'object') throw new Error('INVALID_SYNC_RESPONSE');
    const state = value as Record<string, unknown>;
    if (state['protocolVersion'] !== 1 || state['schemaVersion'] !== 1 || typeof state['epoch'] !== 'string' || !/^[0-9a-f-]{36}$/i.test(state['epoch'])) throw new Error('INVALID_SYNC_RESPONSE');
    const epoch = state['epoch'];
    await db.transaction('rw', db.tables, async () => {
      await this.checked(binding, session);
      const previous = await db.serverSyncState.get(userId);
      if (previous?.epoch && previous.epoch !== epoch) throw new Error('SYNC_REVIEW_REQUIRED');
      const imports = await db.localImports.toArray();
      if (imports.some(item => item.recoveryOf && item.workspaceId === binding.workspaceId && item.userId === userId &&
        item.state !== 'queue_reconciled' && item.state !== 'completed')) throw new Error('SYNC_REVIEW_REQUIRED');
      const bootstrap = previous?.bootstrapOrigin === 'empty-device' && previous.workspaceId === binding.workspaceId &&
        previous.installationId === binding.installationId && ['downloading', 'completed'].includes(previous.bootstrapState);
      if (!bootstrap && !imports.some(item => item.userId === userId && item.workspaceId === binding.workspaceId && item.state === 'queue_reconciled' && item.epoch === epoch)) throw new Error('SYNC_REVIEW_REQUIRED');
      if (!previous) await db.serverSyncState.put({ userId, epoch, cursor: '', targetRevision: null, lastSuccessfulSyncAt: null, bootstrapState: 'completed' });
      else if (!bootstrap && (!previous.epoch || previous.bootstrapState !== 'completed')) await db.serverSyncState.put({ ...previous, epoch, bootstrapState: 'completed' });
    });
    const wasDownloading = (await db.serverSyncState.get(userId))?.bootstrapState === 'downloading';
    while ((await db.serverSyncState.get(userId))?.bootstrapState === 'completed') {
      const conflicts = await db.serverConflicts.where('[userId+status]').equals([userId, 'unresolved']).toArray();
      if (conflicts.some(conflict => conflict.workspaceId === binding.workspaceId)) throw new Error('SYNC_REVIEW_REQUIRED');
      const rows = (await db.serverOutbox.toArray()).filter(row => row.workspaceId === binding.workspaceId && row.status !== 'acknowledged' && row.status !== 'superseded' && row.status !== 'excluded').sort((a, b) => a.localSequence - b.localSequence);
      if (rows.some(row => row.userId !== userId)) throw new Error('SYNC_REVIEW_REQUIRED');
      if (rows.some(row => row.status === 'conflict' || row.status === 'rejected')) throw new Error('SYNC_REVIEW_REQUIRED');
      const row = rows.find(item => (item.status === 'pending' || item.status === 'sending') && !item.predecessorMutationId);
      if (!row) { if (rows.length) throw new Error('SYNC_REVIEW_REQUIRED'); break; }
      await this.push(binding, session, epoch, row);
    }
    let more: boolean;
    do {
      const syncState = await db.serverSyncState.get(userId);
      if (!syncState || syncState.epoch !== epoch) throw new Error('SYNC_REVIEW_REQUIRED');
      const path = syncState.cursor ? `sync/pull?cursor=${encodeURIComponent(syncState.cursor)}` : 'sync/pull';
      const page = await (await this.account.syncRead(userId, path)).json() as PullPage;
      await this.checked(binding, session);
      await this.pull.applyPage(userId, syncState.cursor, page, () => this.account.session() === session, session.session.installationId);
      const conflicts = await db.serverConflicts.where('[userId+status]').equals([userId, 'unresolved']).toArray();
      if (!page.hasMore && conflicts.some(conflict => conflict.workspaceId === binding.workspaceId)) throw new Error('SYNC_REVIEW_REQUIRED');
      more = page.hasMore;
    } while (more);
    if (wasDownloading) this.again = true;
    await db.transaction('rw', db.tables, async () => {
      await this.checked(binding, session);
      const current = await db.serverSyncState.get(userId);
      if (current?.epoch === epoch) await db.serverSyncState.put({ ...current, lastSuccessfulSyncAt: new Date().toISOString() });
    });
  }

  private async push(binding: AccountBindingRecord, session: Session, epoch: string, row: ServerOutboxRecord): Promise<void> {
    const userId = session.user.id;
    const mutation = await db.transaction('rw', db.tables, async () => {
      await this.checked(binding, session);
      const current = await db.serverOutbox.get(row.mutationId);
      if (!current || current.userId !== userId || current.workspaceId !== binding.workspaceId || current.predecessorMutationId || !['pending', 'sending'].includes(current.status)) throw new Error('SYNC_REVIEW_REQUIRED');
      if (current.frozenMutation && current.frozenEpoch !== epoch) throw new Error('SYNC_REVIEW_REQUIRED');
      if (current.frozenMutation && JSON.stringify(current.frozenMutation) !== JSON.stringify(frozenBody(current))) throw new Error('SYNC_REVIEW_REQUIRED');
      const frozen = current.frozenMutation ?? frozenBody(current);
      await db.serverOutbox.put({ ...current, frozenMutation: frozen, frozenEpoch: epoch, status: 'sending', attempts: current.attempts + 1 });
      return frozen;
    });
    const requestId = crypto.randomUUID();
    const response = await this.account.syncPost(userId, 'sync/push', { protocolVersion: 1, schemaVersion: 1, epoch, installationId: binding.installationId, requestId, mutations: [mutation] });
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object') throw new Error('INVALID_SYNC_RESPONSE');
    const data = body as Record<string, unknown>;
    if (data['requestId'] !== requestId || data['epoch'] !== epoch || !Array.isArray(data['results']) || data['results'].length !== 1) throw new Error('INVALID_SYNC_RESPONSE');
    const result: unknown = data['results'][0];
    if (!result || typeof result !== 'object') throw new Error('INVALID_SYNC_RESPONSE');
    const value = result as Record<string, unknown>;
    if (value['mutationId'] !== mutation.mutationId || typeof value['outcome'] !== 'string' || !['applied', 'noop', 'conflict', 'rejected'].includes(value['outcome']) ||
      (['applied', 'noop'].includes(value['outcome']) && !isServerRevision(value['acceptedRevision']))) throw new Error('INVALID_SYNC_RESPONSE');
    await db.transaction('rw', db.tables, async () => {
      await this.checked(binding, session);
      const current = await db.serverOutbox.get(row.mutationId);
      if (!current || current.status !== 'sending' || current.frozenEpoch !== epoch || JSON.stringify(current.frozenMutation) !== JSON.stringify(mutation)) throw new Error('SYNC_REVIEW_REQUIRED');
      const outcome = value['outcome'];
      if (outcome === 'applied' || outcome === 'noop') {
        const accepted = value['acceptedRevision'] as string;
        await db.serverOutbox.put({ ...current, status: 'acknowledged', acknowledgedRevision: accepted, serverResult: result as components['schemas']['MutationResult'] });
        const successors = (await db.serverOutbox.toArray()).filter(item => item.workspaceId === binding.workspaceId && item.predecessorMutationId === current.mutationId && item.status === 'draft');
        if (successors.length > 1) throw new Error('SYNC_REVIEW_REQUIRED');
        for (const next of successors) await db.serverOutbox.put({ ...next, userId, predecessorMutationId: null, expectedRevision: accepted, baseDeleted: mutation.operation === 'delete', status: 'pending' });
      } else {
        await db.serverOutbox.put({ ...current, status: outcome === 'conflict' ? 'conflict' : 'rejected', lastErrorCode: outcome === 'conflict' ? 'conflict' : 'rejected', serverResult: result as components['schemas']['MutationResult'] });
        const server = value['current'];
        if (outcome === 'conflict' && server && typeof server === 'object') {
          const candidate = server as Record<string, unknown>;
          if (candidate['kind'] !== current.kind || candidate['entityId'] !== current.entityId || !isServerRevision(candidate['revision']) || !(candidate['deletedAt'] === null || typeof candidate['deletedAt'] === 'string') || !Object.hasOwn(candidate, 'payload')) throw new Error('INVALID_SYNC_RESPONSE');
          const old = await db.serverEntities.get([userId, current.kind, current.entityId]);
          const related = (await db.serverOutbox.where('[kind+entityId]').equals([current.kind, current.entityId]).toArray())
            .filter(item => item.workspaceId === binding.workspaceId && item.status !== 'acknowledged' && item.status !== 'superseded')
            .sort((a, b) => a.localSequence - b.localSequence);
          const latest = related[related.length - 1] ?? current;
          await db.serverConflicts.add({ conflictId: crypto.randomUUID(), userId, workspaceId: binding.workspaceId, mutationId: current.mutationId, kind: current.kind, entityId: current.entityId, baseRevision: current.expectedRevision, basePayload: old?.payload ?? null, localCandidate: latest.operation === 'delete' ? null : latest.payload, serverCandidate: candidate['payload'], serverRevision: candidate['revision'], serverDeletedAt: candidate['deletedAt'] as string | null, status: 'unresolved', createdAt: new Date().toISOString(), resolvedAt: null, resolutionMutationId: null });
        }
      }
    });
    if (value['outcome'] === 'conflict' || value['outcome'] === 'rejected') throw new Error('SYNC_REVIEW_REQUIRED');
  }
}
