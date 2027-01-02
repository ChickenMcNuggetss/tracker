import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { DaySelection } from '../../../core/services/day-selection.service';
import { PeriodRangePicker } from './period-range-picker';

describe('PeriodRangePicker', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PeriodRangePicker],
      providers: [provideTranslateService({ lang: 'en' }), { provide: DaySelection, useValue: { today: signal('2026-12-25') } }],
    }).compileComponents();
  });

  it('keeps an unfinished selection across months, then accepts reverse selection', () => {
    const fixture = TestBed.createComponent(PeriodRangePicker);
    fixture.detectChanges();
    const picker = fixture.componentInstance;
    picker.choose('2026-12-02');
    picker.moveMonth(-1);
    expect(picker.month()).toBe('2026-11');
    expect(picker.first()).toBe('2026-12-02');
    picker.choose('2026-11-29');
    expect(picker.ranges()).toEqual([{ start: '2026-11-29', end: '2026-12-02' }]);
    expect(picker.first()).toBeNull();
  });

  it('retains the selection after a collision and blocks confirmation until reset', () => {
    const fixture = TestBed.createComponent(PeriodRangePicker);
    fixture.componentRef.setInput('saved', [{ start: '2026-11-03', end: '2026-11-07' }]);
    fixture.detectChanges();
    const picker = fixture.componentInstance;
    const confirm = vi.fn();
    picker.confirmed.subscribe(confirm);
    picker.choose('2026-11-08');
    picker.choose('2026-11-10');
    expect(picker.error()).toBe('overlap');
    expect(picker.first()).toBe('2026-11-08');
    picker.confirm();
    expect(confirm).not.toHaveBeenCalled();
    picker.resetStart();
    picker.confirm();
    expect(confirm).toHaveBeenCalledWith([]);
  });

  it('hides skip during an unfinished first selection and restores the appropriate action', () => {
    const fixture = TestBed.createComponent(PeriodRangePicker);
    fixture.detectChanges();
    const picker = fixture.componentInstance;
    const confirmButton = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.confirm');
    const skip = () => (fixture.nativeElement as HTMLElement).querySelector('.skip');
    expect(skip()).not.toBeNull();
    picker.choose('2026-12-01');
    fixture.detectChanges();
    expect(skip()).toBeNull();
    expect(confirmButton()?.disabled).toBe(true);
    picker.resetStart();
    fixture.detectChanges();
    expect(skip()).not.toBeNull();
    picker.choose('2026-12-01');
    picker.choose('2026-12-05');
    fixture.detectChanges();
    expect(confirmButton()?.disabled).toBe(false);
    expect(picker.ranges()).toEqual([{ start: '2026-12-01', end: '2026-12-05' }]);
  });

  it('rejects occupied first dates and still accepts a free single-day period', () => {
    const fixture = TestBed.createComponent(PeriodRangePicker);
    fixture.componentRef.setInput('saved', [{ start: '2026-11-03', end: '2026-11-07' }]);
    fixture.detectChanges();
    const picker = fixture.componentInstance;

    picker.choose('2026-11-04');
    expect(picker.first()).toBeNull();
    expect(picker.error()).toBe('overlap');
    picker.choose('2026-12-01');
    picker.choose('2026-12-01');
    picker.choose('2026-12-01');
    expect(picker.first()).toBeNull();
    expect(picker.error()).toBe('overlap');
    expect(picker.ranges()).toEqual([{ start: '2026-12-01', end: '2026-12-01' }]);
  });

  it('prevents moving beyond the current month or before January 1900', () => {
    const fixture = TestBed.createComponent(PeriodRangePicker);
    fixture.detectChanges();
    const picker = fixture.componentInstance;
    picker.moveMonth(1);
    expect(picker.month()).toBe('2026-12');
    picker.month.set('1900-01');
    picker.moveMonth(-1);
    expect(picker.month()).toBe('1900-01');
  });
});
