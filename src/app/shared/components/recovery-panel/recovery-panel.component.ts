import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, output, signal, viewChild } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { BackupService, type RecoveryPreview } from '../../../core/db/backup.service';
import { StorageStatusService } from '../../../core/db/storage-status.service';
import { db } from '../../../core/db/tracker-db';
import { CyclePrediction } from '../../../core/services/cycle-prediction';
import { derivePeriodStarts } from '../../../pages/calendar-page/utils/derive-period-starts';

@Component({
  selector: 'app-recovery-panel',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './recovery-panel.component.html',
  styleUrl: './recovery-panel.component.scss',
})
export class RecoveryPanelComponent {
  private readonly backups = inject(BackupService);
  private readonly storageStatus = inject(StorageStatusService);
  private readonly prediction = inject(CyclePrediction);
  private selectedBackup: unknown = null;
  private selectionVersion = 0;
  private readonly statusMessage = viewChild<ElementRef<HTMLElement>>('statusMessage');
  readonly recovered = output<void>();
  readonly preview = signal<RecoveryPreview | null>(null);
  readonly busy = signal(false);
  readonly predictionPending = signal(false);
  readonly message = signal('');
  readonly error = signal('');
  readonly fileName = signal('');
  readonly rows = computed(() => {
    const preview = this.preview();
    if (!preview) return [];
    return ['periodDays', 'logEntries', 'cycleSettings', 'profileSettings', 'cyclePredictions', 'syncTombstones', 'syncConflicts', 'serverOutbox', 'serverConflicts']
      .map((key) => ({ key, count: preview.counts[key] ?? 0, additions: preview.additions[key] ?? 0 }));
  });

  async exportBackup(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true); this.message.set(''); this.error.set('');
    try {
      const backup = await this.backups.export();
      const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = `tracker-backup-${backup.exportedAt.slice(0, 10)}.json`;
        link.click();
      } finally { URL.revokeObjectURL(url); }
      this.message.set('Recovery.Exported');
    } catch {
      this.error.set('Recovery.ExportError');
    } finally { this.busy.set(false); }
  }

  async selectFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    this.fileName.set(file?.name ?? '');
    const version = ++this.selectionVersion;
    this.selectedBackup = null; this.preview.set(null); this.message.set(''); this.error.set('');
    if (!file) return;
    this.busy.set(true);
    try {
      if (file.size > 50 * 1024 * 1024) throw new Error('FILE_TOO_LARGE');
      const value: unknown = JSON.parse(await file.text());
      const preview = await this.backups.preview(value);
      if (version !== this.selectionVersion) return;
      this.selectedBackup = value;
      this.preview.set(preview);
    } catch {
      if (version === this.selectionVersion) this.error.set('Recovery.InvalidFile');
    } finally {
      if (version === this.selectionVersion) this.busy.set(false);
      input.value = '';
    }
  }

  async apply(mode: 'restore' | 'merge'): Promise<void> {
    if (this.busy() || !this.selectedBackup || !(mode === 'restore' ? this.preview()?.canRestore : this.preview()?.canMerge)) return;
    this.busy.set(true); this.message.set(''); this.error.set('');
    try {
      await this.backups.restore(this.selectedBackup, mode);
      this.preview.set(null); this.selectedBackup = null;
      this.fileName.set('');
      this.message.set('Recovery.Completed');
      this.predictionPending.set(true);
      await this.refreshPrediction();
      this.statusMessage()?.nativeElement.focus();
    } catch (error) {
      if (error instanceof Error && error.message === 'RECOVERY_CONFLICT') {
        this.error.set('Recovery.Changed');
      } else {
        this.storageStatus.reportWriteFailure();
        this.error.set('Recovery.ApplyError');
      }
    } finally { this.busy.set(false); }
  }

  async retryPrediction(): Promise<void> {
    if (this.busy() || !this.predictionPending()) return;
    this.busy.set(true);
    try { await this.refreshPrediction(); }
    finally { this.busy.set(false); }
  }

  private async refreshPrediction(): Promise<void> {
    try {
      const periodStarts = derivePeriodStarts(await db.periodDays.toArray());
      if (!await this.prediction.calculatePredictions({ periodStarts })) throw new Error('PREDICTION_FAILED');
      this.predictionPending.set(false);
      this.error.set('');
      this.recovered.emit();
    } catch {
      this.error.set('Recovery.ForecastError');
    }
  }
}
