import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { DaySelection } from '../../core/services/day-selection.service';
import { DatePicker } from './date-picker';

describe('DatePicker', () => {
  function create(key: string, monthOnly = false) {
    TestBed.configureTestingModule({ providers: [provideTranslateService()] });
    const selection = TestBed.inject(DaySelection);
    selection.select(key);
    const fixture = TestBed.createComponent(DatePicker);
    fixture.componentRef.setInput('monthOnly', monthOnly);
    const dialog: HTMLDialogElement = fixture.nativeElement.querySelector('dialog');
    dialog.showModal = vi.fn();
    dialog.close = vi.fn();
    fixture.detectChanges();
    return { picker: fixture.componentInstance, selection, dialog, fixture };
  }

  it('previews a new year without submitting a day and clamps leap days', () => {
    const { picker, selection, dialog, fixture } = create('2028-02-29');
    const year = dialog.querySelector('input')!;
    year.value = '2029';
    year.dispatchEvent(new Event('change'));
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    year.dispatchEvent(enter);
    fixture.detectChanges();
    expect(enter.defaultPrevented).toBe(true);
    expect(picker.active()).toBe('2029-02-28');
    expect(selection.key()).toBe('2028-02-29');
    expect(dialog.close).not.toHaveBeenCalled();
  });

  it('honors the journal guard and closes only after an accepted date', () => {
    const { picker, selection, dialog } = create('2026-12-31');
    picker.navigate(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(picker.active()).toBe('2027-01-01');
    selection.beforeChange = () => false;
    picker.choose(picker.active());
    expect(dialog.close).not.toHaveBeenCalled();
    expect(selection.key()).toBe('2026-12-31');
    selection.beforeChange = () => true;
    picker.choose(picker.active());
    expect(selection.key()).toBe('2027-01-01');
    expect(dialog.close).toHaveBeenCalledOnce();
  });
  it('browses twelve months without changing the date and clamps from the original day', () => {
    const { picker, selection, dialog, fixture } = create('2027-01-31', true);
    expect(dialog.querySelectorAll('.year-months button')).toHaveLength(12);
    expect(dialog.querySelector('.year-months [aria-pressed="true"]')?.getAttribute('aria-label')).toBe('January 2027');

    picker.browseYear(1);
    fixture.detectChanges();
    expect(picker.viewYear()).toBe(2028);
    expect(dialog.querySelector('.year-months [aria-pressed="true"]')).toBeNull();
    expect(selection.key()).toBe('2027-01-31');
    dialog.querySelector<HTMLButtonElement>('.year-months button:nth-child(2)')?.click();
    expect(selection.key()).toBe('2028-02-29');
    expect(dialog.close).toHaveBeenCalledOnce();
  });

  it('keeps the month picker open for a rejected choice and leaves the date on dismissal', () => {
    const { picker, selection, dialog } = create('2027-03-31', true);
    picker.browseYear(-1);
    selection.beforeChange = () => false;
    picker.choose(picker.yearMonths()[10].key);
    expect(dialog.close).not.toHaveBeenCalled();
    dialog.querySelector<HTMLButtonElement>('.close')?.click();
    expect(dialog.close).toHaveBeenCalledOnce();
    expect(selection.key()).toBe('2027-03-31');
  });

  it.each([
    ['0001-01-31', -1, 1, '0001-02-28'],
    ['9999-12-31', 1, 9999, '9999-02-28'],
  ])('stops at the supported year for %s', (key, direction, year, february) => {
    const { picker } = create(key, true);
    picker.browseYear(direction);
    expect(picker.viewYear()).toBe(year);
    expect(picker.yearMonths()[1].key).toBe(february);
  });

});
