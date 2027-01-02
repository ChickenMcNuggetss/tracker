import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { CycleSettingsService } from '../../core/services/cycle-settings.service';
import { CyclePrediction } from '../../core/services/cycle-prediction';
import { SyncStorageService } from '../../core/sync/sync-storage.service';
import { OnboardingPage } from './onboarding-page';

vi.mock('../../core/db/tracker-db', () => ({ db: { periodDays: { toArray: async () => [] } } }));

describe('OnboardingPage completion', () => {
  const save = vi.fn();
  const predict = vi.fn();
  const navigate = vi.fn();
  beforeEach(async () => {
    save.mockReset().mockResolvedValue(undefined);
    predict.mockReset().mockResolvedValue(true);
    navigate.mockReset().mockResolvedValue(true);
    await TestBed.configureTestingModule({
      imports: [OnboardingPage],
      providers: [
        { provide: CycleSettingsService, useValue: {} },
        { provide: SyncStorageService, useValue: { saveInitialHistory: save } },
        { provide: CyclePrediction, useValue: { calculatePredictions: predict } },
        { provide: Router, useValue: { navigateByUrl: navigate } },
      ],
    }).overrideComponent(OnboardingPage, { set: { template: '', imports: [] } }).compileComponents();
  });

  it('keeps settings as a draft until confirmation, then saves and navigates', async () => {
    const page = TestBed.createComponent(OnboardingPage).componentInstance;
    page.openHistory({ cycleLength: 30, periodLength: 5 });
    expect(save).not.toHaveBeenCalled();
    const ranges = [{ start: '2025-11-03', end: '2025-11-07' }];
    await page.complete(ranges);
    expect(save).toHaveBeenCalledWith({ cycleLength: 30, periodLength: 5 }, ranges);
    expect(predict).toHaveBeenCalledWith({ periodStarts: [] });
    expect(navigate).toHaveBeenCalledWith('/home');
  });

  it('retries only prediction after a committed save', async () => {
    const page = TestBed.createComponent(OnboardingPage).componentInstance;
    page.openHistory({ cycleLength: 28, periodLength: 5 });
    predict.mockResolvedValueOnce(false);
    await page.complete([]);
    expect(page.saveError()).toBe('prediction');
    expect(navigate).not.toHaveBeenCalled();
    await page.complete([]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(predict).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledWith('/home');
  });

  it('leaves the draft available after a write error', async () => {
    const page = TestBed.createComponent(OnboardingPage).componentInstance;
    page.openHistory({ cycleLength: 28, periodLength: 5 });
    save.mockRejectedValueOnce(new Error('disk'));
    await page.complete([]);
    expect(page.saveError()).toBe('write');
    expect(page.committed()).toBe(false);
    await page.complete([]);
    expect(save).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledWith('/home');
  });
});
