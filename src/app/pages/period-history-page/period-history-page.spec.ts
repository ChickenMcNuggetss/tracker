import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Observable } from 'rxjs';
import { CyclePrediction } from '../../core/services/cycle-prediction';
import { SyncStorageService } from '../../core/sync/sync-storage.service';
import { PeriodHistoryPage } from './period-history-page';

vi.mock('../../core/db/tracker-db', () => ({ db: { periodDays: { toArray: async () => [
  { dateKey: '2025-10-06' }, { dateKey: '2025-10-07' },
] } } }));
vi.mock('dexie', async () => ({ ...(await vi.importActual<typeof import('dexie')>('dexie')),
  liveQuery: (query: () => Promise<unknown>) => new Observable(subscriber => { void query().then(value => subscriber.next(value)); }),
}));

describe('PeriodHistoryPage', () => {
  const save = vi.fn();
  const predict = vi.fn();
  const navigate = vi.fn();
  beforeEach(async () => {
    save.mockReset().mockResolvedValue(undefined);
    predict.mockReset().mockResolvedValue(true);
    navigate.mockReset().mockResolvedValue(true);
    await TestBed.configureTestingModule({ imports: [PeriodHistoryPage], providers: [
      { provide: SyncStorageService, useValue: { addPeriodHistory: save } },
      { provide: CyclePrediction, useValue: { calculatePredictions: predict } },
      { provide: Router, useValue: { navigateByUrl: navigate } },
    ] }).overrideComponent(PeriodHistoryPage, { set: { template: '', imports: [] } }).compileComponents();
  });

  it('shows saved periods and commits only newly selected ranges', async () => {
    const fixture = TestBed.createComponent(PeriodHistoryPage);
    fixture.detectChanges();
    await vi.waitFor(() => { fixture.detectChanges(); expect(fixture.componentInstance.snapshot()).not.toBeNull(); });
    const page = fixture.componentInstance;
    expect(page.saved()).toEqual([{ start: '2025-10-06', end: '2025-10-07' }]);
    const ranges = [{ start: '2025-11-03', end: '2025-11-07' }];
    await page.complete(ranges);
    expect(save).toHaveBeenCalledWith(ranges, ['2025-10-06', '2025-10-07']);
    expect(navigate).toHaveBeenCalledWith('/home');
  });

  it('does not save when cancelled and returns to profile', () => {
    const page = TestBed.createComponent(PeriodHistoryPage).componentInstance;
    page.cancel();
    expect(navigate).toHaveBeenCalledWith('/profile');
    expect(save).not.toHaveBeenCalled();
  });
});
