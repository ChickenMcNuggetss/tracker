import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { liveQuery } from 'dexie';
import { catchError, from, of } from 'rxjs';
import { AccountApiError, AccountService } from '../../../../core/account/account.service';
import { AccountBindingService } from '../../../../core/db/account-binding.service';
import { BackupService, type TrackerBackup } from '../../../../core/db/backup.service';
import { ImportSnapshotService } from '../../../../core/db/import-snapshot.service';
import { importReceiptBase } from '../../../../core/db/import-receipt-base';
import { db, type LocalImportItemRecord } from '../../../../core/db/tracker-db';
import { ImportExchangeService, type ImportRecoveryComparison, type ImportRecoveryInspection } from '../../../../core/sync/import-exchange.service';
import { AccountSyncService } from '../../../../core/sync/account-sync.service';
import { ImportReviewService } from '../../../../core/sync/import-review.service';
import { displayFields } from '../conflict-panel/conflict-panel';

@Component({
  selector: 'app-import-panel', imports: [ReactiveFormsModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './import-panel.html', styleUrl: './import-panel.scss',
})
export class ImportPanel {
  readonly account = inject(AccountService);
  readonly sync = inject(AccountSyncService);
  private readonly bindings = inject(AccountBindingService);
  private readonly backups = inject(BackupService);
  private readonly snapshots = inject(ImportSnapshotService);
  private readonly exchange = inject(ImportExchangeService);
  private readonly review = inject(ImportReviewService);
  private readonly forms = inject(FormBuilder);
  private backup: TrackerBackup | null = null;
  private backupSession: ReturnType<AccountService['session']> = null;
  private lastSession = this.account.session();
  readonly busy = signal(false);
  readonly exported = signal(false);
  readonly message = signal('');
  readonly inspection = signal<ImportRecoveryInspection | null>(null);
  readonly comparison = signal<ImportRecoveryComparison | null>(null);
  readonly comparisonRows = computed(() => this.comparison()?.rows.map(row => ({ ...row,
    localFields: displayFields(row.local), candidateFields: displayFields(row.candidate), serverFields: displayFields(row.server?.payload),
    changes: row.laterChanges.map(change => ({ ...change, fields: displayFields(change.payload) })) })) ?? []);
  readonly hasUnknownRecoveryDecisions = computed(() => this.comparison()?.rows.some(row => row.decisionUnknown) ?? false);
  readonly recoveryFile = signal<File | null>(null);
  readonly storageError = signal(false);
  private readonly statusMessage = viewChild<ElementRef<HTMLElement>>('importStatus');
  readonly consent = this.forms.nonNullable.group({
    saved: [false, Validators.requiredTrue],
    oldTabs: [false, Validators.requiredTrue],
    upload: [false, Validators.requiredTrue],
  });
  readonly resumeOldTabs = this.forms.nonNullable.control(false, Validators.requiredTrue);
  readonly recoveryConfirmed = this.forms.nonNullable.control(false, Validators.requiredTrue);
  readonly transferConfirmed = this.forms.nonNullable.control(false, Validators.requiredTrue);
  private readonly state = toSignal(from(liveQuery(async () => {
    const [binding, imports, days, logs, settings, tombstones, syncStates, importItems] = await Promise.all([
      db.accountBinding.get('binding'), db.localImports.toArray(), db.periodDays.toArray(),
      db.logEntries.toArray(), db.cycleSettings.toArray(), db.syncTombstones.toArray(), db.serverSyncState.toArray(), db.localImportItems.toArray(),
    ]);
    const keys = new Set([...days.map(row => `periodDay:${row.dateKey}`), ...logs.map(row => `logEntry:${row.dateKey}`),
      ...settings.map(row => `cycleSettings:${row.id}`)]);
    for (const row of tombstones) if (row.kind !== 'profileSettings') keys.add(`${row.kind}:${row.entityId}`);
    return { binding, imports, syncStates, importItems, count: keys.size };
  })).pipe(catchError(() => { this.storageError.set(true); return of(null); })), { initialValue: null });
  readonly view = computed(() => {
    const data = this.state();
    const session = this.account.session();
    if (!data || !session) return null;
    const mismatch = !!data.binding?.userId && (data.binding.userId !== session.user.id || data.binding.installationId !== session.session.installationId);
    const applicable = data.imports.filter(record => record.workspaceId === data.binding?.workspaceId && record.userId === session.user.id && record.state !== 'completed');
    const item = applicable.find(record => !!record.recoveryOf) ?? applicable[0];
    const bootstrap = data.binding?.userId === session.user.id && data.binding.installationId === session.session.installationId &&
      data.syncStates.find(state => state.userId === session.user.id && state.bootstrapOrigin === 'empty-device' &&
        state.workspaceId === data.binding?.workspaceId && state.installationId === data.binding?.installationId &&
        (state.bootstrapState === 'downloading' || state.bootstrapState === 'completed'))?.bootstrapState;
    const reviewItems = item?.state === 'needs_review' ? data.importItems.filter(row => row.importId === item.importId && (row.status === 'conflict' || row.status === 'rejected') && !row.exclusion?.confirmed && !importReceiptBase(row))
      .map(row => {
        const last = row.reviewAttempts?.at(-1);
        const current = last?.result ? last.result.current : row.serverResult?.current;
        return { row, current, local: displayFields(row.frozenMutation?.payload), server: displayFields(current?.payload), pending: !!last && !last.result,
          rejected: row.status === 'rejected' || last?.result?.outcome === 'rejected' };
      }) : [];
    const excluded = item ? !!item.recoveryExcluded?.length || data.importItems.some(row => row.importId === item.importId && row.exclusion?.confirmed) : false;
    return { count: data.count, mismatch, item, bootstrap, reviewItems, excluded };
  });
  private readonly resetOnSession = effect(() => {
    const session = this.account.session();
    if (this.lastSession !== session) {
      this.backup = null; this.backupSession = null; this.exported.set(false); this.consent.reset(); this.resumeOldTabs.reset();
      this.inspection.set(null); this.comparison.set(null); this.lastSession = session;
      this.recoveryFile.set(null); this.recoveryConfirmed.reset();
      this.transferConfirmed.reset();
    }
  });

  async inspectMismatch(): Promise<void> {
    const session = this.account.session(); const view = this.view();
    if (this.busy() || !session || !view || view.mismatch || view.item?.state !== 'manifest_mismatch') return;
    this.busy.set(true); this.message.set(''); this.inspection.set(null);
    try {
      const result = await this.exchange.inspectMismatch(session.user.id, view.item.importId);
      if (this.account.session() !== session) throw new Error('ACCOUNT_MISMATCH');
      this.inspection.set(result); this.message.set('Import.InspectionReady');
    } catch (error) { this.message.set(this.errorMessage(error)); }
    finally { this.busy.set(false); this.statusMessage()?.nativeElement.focus(); }
  }

  async compareMismatch(): Promise<void> {
    const session = this.account.session(); const view = this.view();
    if (this.busy() || !session || !view || view.mismatch || view.item?.state !== 'manifest_mismatch' || this.resumeOldTabs.invalid) return;
    this.busy.set(true); this.message.set(''); this.comparison.set(null); this.transferConfirmed.reset();
    try {
      const result = await this.exchange.compareMismatch(session.user.id, view.item.importId, this.resumeOldTabs.value);
      if (this.account.session() !== session) throw new Error('ACCOUNT_MISMATCH');
      this.comparison.set(result); this.message.set('Import.ComparisonReady');
    } catch (error) { this.message.set(this.errorMessage(error)); }
    finally { this.busy.set(false); this.statusMessage()?.nativeElement.focus(); }
  }

  async recoverReceipts(): Promise<void> {
    const session = this.account.session(); const view = this.view(); const inspection = this.inspection();
    if (this.busy() || !session || !view || view.mismatch || view.item?.state !== 'manifest_mismatch' ||
      !inspection || inspection.processed !== inspection.expected || this.resumeOldTabs.invalid) return;
    this.busy.set(true); this.message.set(''); this.comparison.set(null);
    try {
      await this.exchange.recoverKnownReceipts(session.user.id, view.item.importId, this.resumeOldTabs.value);
      if (this.account.session() !== session) throw new Error('ACCOUNT_MISMATCH');
      this.message.set('Import.ReceiptsRecovered');
    } catch (error) { this.message.set(this.errorMessage(error)); }
    finally { this.busy.set(false); this.statusMessage()?.nativeElement.focus(); }
  }

  async startRecovery(): Promise<void> {
    const session = this.account.session(); const view = this.view(); const comparison = this.comparison();
    if (this.busy() || !session || !view || view.mismatch || view.item?.state !== 'manifest_mismatch' || !comparison ||
      this.resumeOldTabs.invalid || this.transferConfirmed.invalid || this.hasUnknownRecoveryDecisions()) return;
    this.busy.set(true); this.message.set('');
    try {
      const id = await this.exchange.freezeRecovery(session.user.id, view.item.importId, comparison, this.resumeOldTabs.value);
      this.comparison.set(null); this.transferConfirmed.reset();
      await this.exchange.resume(session.user.id, id);
      this.sync.retry();
      this.message.set('Import.RecoveryStarted');
    } catch (error) {
      if (error instanceof Error && error.message === 'IMPORT_DATA_CHANGED') { this.comparison.set(null); this.transferConfirmed.reset(); }
      this.message.set(this.errorMessage(error));
    } finally { this.busy.set(false); this.statusMessage()?.nativeElement.focus(); }
  }

  selectRecoveryFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.recoveryFile.set(input.files?.item(0) ?? null);
    this.recoveryConfirmed.reset();
  }

  async restoreOriginal(): Promise<void> {
    const session = this.account.session(); const view = this.view(); const file = this.recoveryFile();
    if (this.busy() || !session || !view || view.mismatch || view.item?.state !== 'manifest_mismatch' || !file ||
      this.resumeOldTabs.invalid || this.recoveryConfirmed.invalid) return;
    this.busy.set(true); this.message.set('');
    try {
      const backup: unknown = JSON.parse(await file.text());
      await this.exchange.restoreOriginalSet(session.user.id, view.item.importId, backup, this.resumeOldTabs.value);
      this.recoveryFile.set(null); this.recoveryConfirmed.reset(); this.inspection.set(null); this.comparison.set(null);
      this.message.set('Import.OriginalRestored');
    } catch (error) { this.message.set(error instanceof Error && error.message === 'IMPORT_RECOVERY_REVIEW_REQUIRED' ? 'Import.FullyProcessedMismatch' : this.errorMessage(error)); }
    finally { this.busy.set(false); this.statusMessage()?.nativeElement.focus(); }
  }

  async exportBackup(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true); this.message.set('');
    try {
      const session = this.account.session();
      if (!session) throw new Error('ACCOUNT_MISMATCH');
      await this.bindings.getOrCreate();
      const backup = await this.backups.export();
      if (this.account.session() !== session) throw new Error('ACCOUNT_MISMATCH');
      const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
      try {
        const link = document.createElement('a'); link.href = url;
        link.download = `tracker-backup-${backup.exportedAt.slice(0, 10)}.json`; link.click();
      } finally { URL.revokeObjectURL(url); }
      this.backup = backup; this.backupSession = session; this.exported.set(true);
      this.consent.controls.saved.setValue(false);
      this.message.set('Import.BackupReady');
    } catch { this.message.set('Import.BackupError'); }
    finally { this.busy.set(false); this.statusMessage()?.nativeElement.focus(); }
  }

  async start(): Promise<void> {
    const session = this.account.session(); const view = this.view(); const backup = this.backup;
    if (this.busy() || !session || !view || view.mismatch || view.item || view.bootstrap || !backup ||
      this.backupSession !== session || this.consent.invalid || view.count === 0) {
      this.consent.markAllAsTouched(); return;
    }
    this.busy.set(true); this.message.set('Import.Working');
    try {
      const importId = await this.snapshots.freeze(session.user.id, backup, this.consent.controls.oldTabs.value, view.count);
      this.backup = null; this.exported.set(false); this.consent.reset();
      await this.exchange.resume(session.user.id, importId);
      this.message.set('Import.CheckResult');
    } catch (error) { this.message.set(this.errorMessage(error)); }
    finally { this.busy.set(false); this.statusMessage()?.nativeElement.focus(); }
  }

  async resume(): Promise<void> {
    const session = this.account.session(); const view = this.view();
    if (this.busy() || !session || !view || view.mismatch || !view.item ||
      !['frozen', 'running', 'server_completed', 'needs_review'].includes(view.item.state) || this.resumeOldTabs.invalid) return;
    this.busy.set(true); this.message.set('Import.Working');
    try { await this.exchange.resume(session.user.id, view.item.importId); this.message.set('Import.CheckResult'); }
    catch (error) { this.message.set(this.errorMessage(error)); }
    finally { this.busy.set(false); this.statusMessage()?.nativeElement.focus(); }
  }

  async chooseImport(item: LocalImportItemRecord, choice: 'local' | 'server'): Promise<void> {
    const session = this.account.session(); const view = this.view();
    if (this.busy() || !session || !view || view.mismatch || view.item?.importId !== item.importId || this.resumeOldTabs.invalid) return;
    this.busy.set(true); this.message.set('Import.Working');
    try { await this.review.choose(structuredClone(item), choice); await this.exchange.resume(session.user.id, item.importId); this.message.set('Import.CheckResult'); }
    catch (error) { this.message.set(this.errorMessage(error)); }
    finally { this.busy.set(false); this.statusMessage()?.nativeElement.focus(); }
  }

  async excludeImport(item: LocalImportItemRecord): Promise<void> {
    const session = this.account.session(); const view = this.view();
    if (this.busy() || !session || !view || view.mismatch || view.item?.importId !== item.importId || this.resumeOldTabs.invalid) return;
    this.busy.set(true); this.message.set('Import.Working');
    try { await this.review.exclude(structuredClone(item)); await this.exchange.resume(session.user.id, item.importId); this.message.set('Import.CheckResult'); }
    catch (error) { this.message.set(this.errorMessage(error)); }
    finally { this.busy.set(false); this.statusMessage()?.nativeElement.focus(); }
  }

  private errorMessage(error: unknown): string {
    if (error instanceof AccountApiError) {
      if (error.code === 'IMPORT_MANIFEST_MISMATCH') return 'Import.ManifestMismatch';
      if (error.code === 'SYNC_QUOTA_EXCEEDED') return 'Import.Quota';
      if (error.code === 'SYNC_EPOCH_CHANGED' || error.status === 426) return 'Import.ReviewRequired';
      if (error.status === 401) return 'Import.SignInAgain';
    }
    if (!(error instanceof Error)) return 'Import.Error';
    switch (error.message) {
      case 'PEER_STOP_UNAVAILABLE': case 'PEER_STOP_UNCONFIRMED': case 'WORKSPACE_LOCK_UNAVAILABLE':
      case 'PEER_STOP_IN_PROGRESS': return 'Import.PeerStopError';
      case 'IMPORT_DATA_CHANGED': return 'Import.ReviewChanged';
      case 'IMPORT_RECEIPTS_REQUIRED': return 'Import.RecoverReceiptsFirst';
      case 'IMPORT_DISPOSITION_UNKNOWN': return 'Import.RecoveryDispositionUnknown';
      case 'IMPORT_BACKUP_OUTDATED': return 'Import.BackupOutdated';
      case 'LEGACY_CONFLICTS_REQUIRE_REVIEW': return 'Import.LegacyConflict';
      case 'ACCOUNT_MISMATCH': return 'Import.AccountMismatch';
      case 'IMPORT_REVIEW_CHANGED': case 'STALE_IMPORT': return 'Import.ReviewChanged';
      case 'INVALID_FROZEN_IMPORT': return 'Import.ReviewRequired';
      case 'WORKSPACE_BUSY': return 'Import.Busy';
      default: return 'Import.Error';
    }
  }
}
