import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { DaySelection } from '../../core/services/day-selection.service';
import { DatePicker } from './date-picker';

describe('DatePicker', () => {
  function create(key: string) {
    TestBed.configureTestingModule({ providers: [provideTranslateService()] });
    const selection = TestBed.inject(DaySelection);
    selection.select(key);
    const fixture = TestBed.createComponent(DatePicker);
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
});
