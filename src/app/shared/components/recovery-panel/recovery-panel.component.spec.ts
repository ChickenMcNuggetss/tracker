import { TestBed } from '@angular/core/testing';
import { BackupService } from '../../../core/db/backup.service';
import { StorageStatusService } from '../../../core/db/storage-status.service';
import { CyclePrediction } from '../../../core/services/cycle-prediction';
import { RecoveryPanelComponent } from './recovery-panel.component';

vi.mock('../../../core/db/tracker-db', () => ({ db: { periodDays: { toArray: async () => [
  { dateKey: '2025-11-03' }, { dateKey: '2025-11-04' },
] } } }));

describe('RecoveryPanelComponent forecast refresh', () => {
  it('retries the forecast without restoring the backup twice', async () => {
    const restore = vi.fn().mockResolvedValue(undefined);
    const predict = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await TestBed.configureTestingModule({ imports: [RecoveryPanelComponent], providers: [
      { provide: BackupService, useValue: { preview: vi.fn().mockResolvedValue({ canRestore: true, counts: {}, additions: {} }), restore } },
      { provide: CyclePrediction, useValue: { calculatePredictions: predict } },
      { provide: StorageStatusService, useValue: { reportWriteFailure: vi.fn() } },
    ] }).overrideComponent(RecoveryPanelComponent, { set: { template: '', imports: [] } }).compileComponents();
    const panel = TestBed.createComponent(RecoveryPanelComponent).componentInstance;
    const recovered = vi.fn();
    panel.recovered.subscribe(recovered);
    await panel.selectFile({ target: { files: [{ name: 'backup.json', size: 2, text: async () => '{}' }], value: '' } } as unknown as Event);
    await panel.apply('restore');
    expect(panel.predictionPending()).toBe(true);
    expect(panel.error()).toBe('Recovery.ForecastError');
    expect(recovered).not.toHaveBeenCalled();
    await panel.retryPrediction();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(predict).toHaveBeenCalledWith({ periodStarts: [{ date: '2025-11-03' }] });
    expect(recovered).toHaveBeenCalledTimes(1);
    expect(panel.predictionPending()).toBe(false);
  });
});
