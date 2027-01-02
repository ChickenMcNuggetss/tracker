import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import type { CyclePredictionType, PeriodDayRecord } from '../../../../core/db/tracker-db';
import { CyclePrediction } from '../../../../core/services/cycle-prediction';
import { CycleSettingsService } from '../../../../core/services/cycle-settings.service';
import { LogEntriesService } from '../../../../core/services/log-entries.service';
import { SyncStorageService } from '../../../../core/sync/sync-storage.service';
import { Calendar } from './calendar';

const { periodDays, getPeriodDay, listPeriodDays } = vi.hoisted(() => {
  const records: PeriodDayRecord[] = [];
  return {
    periodDays: records,
    getPeriodDay: vi.fn(async (dateKey: string) =>
      records.find((record) => record.dateKey === dateKey),
    ),
    listPeriodDays: vi.fn(async () =>
      [...records].sort((left, right) => left.dateKey.localeCompare(right.dateKey)),
    ),
  };
});

vi.mock('../../../../core/db/tracker-db', () => ({
  db: {
    periodDays: {
      get: getPeriodDay,
      orderBy: () => ({ toArray: listPeriodDays }),
    },
  },
}));

vi.mock('dexie', async () => {
  const actual = await vi.importActual<typeof import('dexie')>('dexie');
  return {
    ...actual,
    liveQuery: (querier: () => Promise<unknown>) =>
      new Observable((subscriber) => {
        void querier().then((value) => subscriber.next(value));
      }),
  };
});

describe('Calendar', () => {
  const currentLang = signal('en');
  const calculatePredictions = vi.fn().mockResolvedValue(undefined);
  const cyclePredictions = signal<CyclePredictionType | undefined>(undefined);
  const resolvedSettings = signal({ cycleLength: 28, periodLength: 5 });
  const recordLocalDelete = vi.fn(async (_kind: string, dateKey: string) => {
    const index = periodDays.findIndex((record) => record.dateKey === dateKey);
    if (index >= 0) {
      periodDays.splice(index, 1);
    }
  });
  const recordLocalUpsert = vi.fn(async (_kind: string, record: PeriodDayRecord) => {
    periodDays.push(record);
    return record;
  });

  beforeEach(() => {
    currentLang.set('en');
    periodDays.splice(0, periodDays.length);
    getPeriodDay.mockClear();
    listPeriodDays.mockClear();
    calculatePredictions.mockClear();
    recordLocalDelete.mockClear();
    recordLocalUpsert.mockClear();
    cyclePredictions.set(undefined);
    resolvedSettings.set({ cycleLength: 28, periodLength: 5 });

    TestBed.configureTestingModule({
      imports: [Calendar],
      providers: [
        {
          provide: TranslateService,
          useValue: {
            currentLang,
            instant: (key: string) => key,
            translate: (key: string) => signal(key).asReadonly(),
          },
        },
        {
          provide: LogEntriesService,
          useValue: { entryForDate: () => null, openEditLog: vi.fn() },
        },
        {
          provide: CyclePrediction,
          useValue: { cyclePredictions, calculatePredictions },
        },
        {
          provide: CycleSettingsService,
          useValue: { resolvedSettings },
        },
        {
          provide: SyncStorageService,
          useValue: { recordLocalUpsert, recordLocalDelete },
        },
      ],
    });
  });

  it('captures the selected date and ignores another toggle while saving', async () => {
    let finishWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    recordLocalUpsert.mockImplementationOnce(async (_kind: string, record: PeriodDayRecord) => {
      await writeGate;
      periodDays.push(record);
      return record;
    });
    const component = TestBed.createComponent(Calendar).componentInstance;
    component.selection.select('2020-01-01');
    const [firstDay, secondDay] = component.calendarDays();
    component.selectDate(firstDay);

    const firstToggle = component.toggleSelectedPeriodDay();
    component.selectDate(secondDay);
    const secondToggle = component.toggleSelectedPeriodDay();
    await Promise.resolve();

    expect(component.isSavingPeriodDay()).toBe(true);
    expect(recordLocalUpsert).toHaveBeenCalledTimes(1);
    expect(recordLocalUpsert).toHaveBeenCalledWith(
      'periodDay',
      expect.objectContaining({ dateKey: firstDay.dateKey }),
    );

    finishWrite();
    await Promise.all([firstToggle, secondToggle]);

    expect(component.isSavingPeriodDay()).toBe(false);
    expect(calculatePredictions).toHaveBeenCalledWith({
      periodStarts: [{ date: firstDay.dateKey }],
    });
  });

  it('recalculates from fresh sorted records after additions and deletions', async () => {
    const component = TestBed.createComponent(Calendar).componentInstance;
    component.selection.select('2020-01-01');
    const selectedDay = component.calendarDays()[7];
    component.selectDate(selectedDay);

    await component.toggleSelectedPeriodDay();
    await component.toggleSelectedPeriodDay();

    expect(recordLocalUpsert).toHaveBeenCalledTimes(1);
    expect(recordLocalDelete).toHaveBeenCalledWith('periodDay', selectedDay.dateKey);
    expect(calculatePredictions).toHaveBeenNthCalledWith(1, {
      periodStarts: [{ date: selectedDay.dateKey }],
    });
    expect(calculatePredictions).toHaveBeenNthCalledWith(2, { periodStarts: [] });
  });

  const forecastStarts = ['2026-08-11', '2026-09-08', '2026-10-06'];

  function seedHistory(): void {
    for (const month of [7, 8, 9]) {
      const dateKey = month === 7 ? '2026-08-11' : month === 8 ? '2026-09-08' : '2026-10-06';
      const timestamp = dateKey + 'T00:00:00Z';
      periodDays.push({ dateKey, year: 2026, month, createdAt: timestamp, updatedAt: timestamp });
    }
  }

  it('hides an old forecast when the history has only two distinct periods', async () => {
    seedHistory();
    periodDays.shift();
    cyclePredictions.set({ id: 'default', updatedAt: '2026-11-01T00:00:00.000Z',
      nextPeriod: { likely: '2026-11-03', window: null, confidence: 0.5, notes: [] },
      ovulation: { likely: '2026-11-03', window: { start: '2026-11-02', end: '2026-11-04' }, confidence: 0.5, notes: [] } });
    const component = TestBed.createComponent(Calendar).componentInstance;
    await vi.waitFor(() => expect(component.timeline.ready()).toBe(true));
    expect(component.nextPeriodRange()).toBeNull();
    expect(component.timeline.ovulation()).toBeNull();
    expect(component.timeline.missingPeriods()).toBe(1);
  });

  it('uses the saved period length for the predicted period range', async () => {
    seedHistory();
    cyclePredictions.set({
      id: 'default',
      updatedAt: '2026-10-18T00:00:00.000Z',
      periodStarts: forecastStarts,
      nextPeriod: {
        likely: '2026-11-03',
        window: { start: '2026-10-29', end: '2026-11-08' },
        confidence: 0.4,
        notes: [],
      },
      ovulation: { likely: null, window: null, confidence: 0, notes: [] },
    });
    resolvedSettings.set({ cycleLength: 28, periodLength: 7 });
    const component = TestBed.createComponent(Calendar).componentInstance;

    await vi.waitFor(() => expect(component.timeline.ready()).toBe(true));
    expect(component.nextPeriodRange()).toEqual({
      start: '2026-11-03',
      end: '2026-11-09',
    });

    resolvedSettings.set({ cycleLength: 28, periodLength: 4 });
    expect(component.nextPeriodRange()).toEqual({
      start: '2026-11-03',
      end: '2026-11-06',
    });
  });

  it('shows the ovulation window in the calendar and selected day details', async () => {
    seedHistory();
    TestBed.configureTestingModule({ providers: [provideTranslateService({ lang: 'en', fallbackLang: 'en' })] });
    TestBed.inject(TranslateService).setTranslation('en', {
      DayDetailsOvulationDay: 'Ovulation Day',
      Rhythm: { OvulationForecast: 'Estimated ovulation' },
    });
    cyclePredictions.set({ id: 'default', periodStarts: forecastStarts, updatedAt: '2026-11-01T00:00:00.000Z',
      nextPeriod: { likely: null, window: null, confidence: 0, notes: [] },
      ovulation: { likely: '2026-11-03', window: { start: '2026-11-02', end: '2026-11-04' }, confidence: 0.5, notes: [] } });
    const fixture = TestBed.createComponent(Calendar);
    await vi.waitFor(() => expect(fixture.componentInstance.timeline.ready()).toBe(true));
    fixture.componentInstance.selection.select('2026-11-01');
    const day = fixture.componentInstance.calendarDays().find(item => item.dateKey === '2026-11-03')!;
    fixture.componentInstance.selectDate(day);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelectorAll('.day-cell.ovulation')).toHaveLength(3);
    expect(root.querySelector('.calendar-details .detail-pill.ovulation')?.textContent).toContain('Ovulation Day');
    const forecast = root.querySelector('.ovulation-forecast')!;
    expect(forecast.querySelector('strong')?.textContent).toMatch(/^November 2.*4$/);
    expect(forecast.querySelector('.full-range')?.textContent).toMatch(/November 2.*4, 2026/);
    const cached = cyclePredictions()!;
    for (const [start, end, expected] of [
      ['2026-11-30', '2026-12-02', /November 30.*December 2, 2026/],
      ['2026-12-31', '2027-01-02', /December 31, 2026.*January 2, 2027/],
    ] as const) {
      cyclePredictions.set({ ...cached, ovulation: { ...cached.ovulation, window: { start, end } } });
      fixture.detectChanges();
      expect(forecast.querySelector('strong')?.textContent).toMatch(expected);
    }
    const outdated = cyclePredictions();
    cyclePredictions.set(outdated && { ...outdated, periodStarts: ['2026-08-12', ...forecastStarts.slice(1)] });
    fixture.detectChanges();
    expect(root.querySelector('.ovulation-forecast')).toBeNull();
    expect(fixture.componentInstance.timeline.forecastPending()).toBe(true);
    cyclePredictions.set(undefined);
    fixture.detectChanges();
    expect(root.querySelector('.ovulation-forecast')).toBeNull();
  });
  it('clamps a long month and uses the first day of the localized week', () => {
    const component = TestBed.createComponent(Calendar).componentInstance;
    component.selection.select('2027-01-31');
    component.shift(1);
    expect(component.selectedDateKey()).toBe('2027-02-28');
    expect(component.calendarDays()[0].dateKey).toBe('2027-01-31');
    currentLang.set('ru');
    expect(component.calendarDays()[0].dateKey).toBe('2027-02-01');
    expect(component.weekdays()[0]).toBe('пн');
    component.selection.select('2026-12-31');
    component.shift(1);
    expect(component.selectedDateKey()).toBe('2027-01-31');
    expect(component.calendarDays()).toHaveLength(35);
    component.selection.select('2026-08-01');
    expect(component.calendarDays()).toHaveLength(42);
  });

  it.each([
    ['2027-02-15', '2027-05-15', ['April 2027', 'May 2027', 'June 2027']],
    ['2026-11-30', '2027-02-28', ['January 2027', 'February 2027', 'March 2027']],
    ['2027-11-30', '2028-02-29', ['January 2028', 'February 2028', 'March 2028']],
    ['2027-01-31', '2027-04-30', ['April 2027', 'May 2027', 'June 2027']],
  ])('moves %s by a full quarter in one step', (from, to, labels) => {
    const component = TestBed.createComponent(Calendar).componentInstance;
    component.selection.select(from);
    component.shiftQuarter(1);
    expect(component.selectedDateKey()).toBe(to);
    expect(component.months().map(month => month.label)).toEqual(labels);
  });

  it('keeps the quarter in place inside it and updates the grid and heading across quarters', () => {
    const component = TestBed.createComponent(Calendar).componentInstance;
    component.selection.select('2027-01-31');
    const quarter = component.months().map(month => month.label);
    component.shift(component.months()[1].offset);
    expect(component.selectedDateKey()).toBe('2027-02-28');
    expect(component.months().map(month => month.label)).toEqual(quarter);

    component.selection.select('2027-03-31');
    component.selection.beforeChange = () => false;
    component.shift(1);
    expect(component.selectedDateKey()).toBe('2027-03-31');
    expect(component.months().map(month => month.label)).toEqual(quarter);
    component.selection.beforeChange = undefined;
    component.shift(1);
    expect(component.selectedDateKey()).toBe('2027-04-30');
    expect(component.months()[0].label).toBe('April 2027');
    const may = component.calendarDays().find(day => day.dateKey === '2027-05-01')!;
    component.selectDate(may);
    expect(component.selectedDateKey()).toBe('2027-05-01');
    expect(component.months()[1].offset).toBe(0);
  });

  it('suppresses the click following a quarter swipe on a month button', () => {
    const fixture = TestBed.createComponent(Calendar);
    const component = fixture.componentInstance;
    component.selection.select('2027-02-15');
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const month = root.querySelectorAll<HTMLButtonElement>('.months .month')[0];

    for (const [type, clientX] of [['pointerdown', 94], ['pointerup', 40]] as const) {
      month.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX }), {
        isPrimary: true, pointerId: 1,
      }));
    }
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
    month.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(component.selectedDateKey()).toBe('2027-05-15');
  });

  it('refreshes after a remote edit that arrives while a local period write is in progress', async () => {
    const component = TestBed.createComponent(Calendar).componentInstance;
    component.selection.select('2020-06-05');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    recordLocalUpsert.mockImplementationOnce(async (_kind, record) => { await gate; periodDays.push(record); return record; });
    const writing = component.timeline.toggle();
    await vi.waitFor(() => expect(recordLocalUpsert).toHaveBeenCalledOnce());
    await component.timeline.refreshAfterSync();
    release();
    await writing;
    await vi.waitFor(() => expect(calculatePredictions).toHaveBeenCalledTimes(2));
    expect(component.timeline.error()).toBeNull();
  });

  it('keeps the write error visible when a deferred sync refresh follows a failed local write', async () => {
    const component = TestBed.createComponent(Calendar).componentInstance;
    component.selection.select('2020-06-05');
    let reject!: (error: Error) => void;
    const gate = new Promise<PeriodDayRecord>((_resolve, fail) => { reject = fail; });
    recordLocalUpsert.mockReturnValueOnce(gate);
    const writing = component.timeline.toggle();
    await vi.waitFor(() => expect(recordLocalUpsert).toHaveBeenCalledOnce());
    await component.timeline.refreshAfterSync();
    reject(new Error('storage'));
    await writing;
    await vi.waitFor(() => expect(calculatePredictions).toHaveBeenCalledOnce());
    expect(component.timeline.error()).toBe('write');
    expect(component.timeline.failedDay()).toBe('2020-06-05');
  });

  it('does not repeat a committed toggle when only the forecast failed', async () => {
    const component = TestBed.createComponent(Calendar).componentInstance;
    component.selection.select('2020-06-05');
    calculatePredictions.mockResolvedValueOnce(false);
    await component.timeline.toggle();
    expect(component.timeline.error()).toBe('prediction');
    await component.timeline.retryPrediction();
    expect(component.timeline.error()).toBeNull();
    expect(recordLocalUpsert).toHaveBeenCalledOnce();
    expect(recordLocalDelete).not.toHaveBeenCalled();
  });

  it('retries the intended mark on the original date even after changing selection', async () => {
    const component = TestBed.createComponent(Calendar).componentInstance;
    component.selection.select('2020-06-05');
    recordLocalUpsert.mockRejectedValueOnce(new Error('storage'));
    await component.timeline.toggle();
    expect(component.timeline.failedDay()).toBe('2020-06-05');

    component.selection.select('2020-06-06');
    await component.timeline.retryWrite();

    expect(periodDays.map(day => day.dateKey)).toEqual(['2020-06-05']);
    expect(component.selectedDateKey()).toBe('2020-06-06');
    expect(component.timeline.failedDay()).toBeNull();
  });

  it('rejects future marks and permits a retry after a storage error', async () => {
    const component = TestBed.createComponent(Calendar).componentInstance;
    component.selection.select('2099-12-31');
    await component.timeline.toggle();
    expect(recordLocalUpsert).not.toHaveBeenCalled();
    component.selection.select('2020-01-01');
    recordLocalUpsert.mockRejectedValueOnce(new Error('storage'));
    await component.timeline.toggle();
    expect(component.timeline.error()).toBe('write');
    expect(calculatePredictions).not.toHaveBeenCalled();
    await component.timeline.toggle();
    expect(component.timeline.error()).toBeNull();
    expect(periodDays[0].month).toBe(0);
  });
});
