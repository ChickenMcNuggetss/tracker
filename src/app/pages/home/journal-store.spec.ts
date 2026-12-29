import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { JournalStore } from './journal-store';
import { LogEntriesService, LogFormValue } from '../../core/services/log-entries.service';
import { validNote } from '../../core/db/domain-validation';

describe('Daily journal', () => {
  function create() {
    const saveEntry = vi.fn(async (_key: string, _value: LogFormValue) => {});
    const logs = { saveEntry, overlayState: () => null, entryForDate: () => null };
    TestBed.configureTestingModule({
      providers: [JournalStore, provideTranslateService(), { provide: LogEntriesService, useValue: logs }],
    });
    const store = TestBed.inject(JournalStore);
    store.selection.select('2026-12-25');
    return { store, saveEntry };
  }

  it('keeps symptoms and notes as a draft until a mood has been explicitly selected', async () => {
    const { store, saveEntry } = create();
    store.change({ symptoms: ['cramps'], notes: 'draft' });
    expect(saveEntry).not.toHaveBeenCalled();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(store.canChange()).toBe(false);
    confirm.mockRestore();
    store.change({ mood: 'happy' });
    await store.settled();
    expect(saveEntry).toHaveBeenCalledWith('2026-12-25', {
      symptoms: ['cramps'], mood: 'happy', notes: 'draft', flowIntensity: 'none',
      sexualActivity: false, vaginalDischarge: false,
    });
    expect(store.dirty()).toBe(false);
  });

  it('serializes taps while retaining the date, symptoms and notes across a day change', async () => {
    const { store, saveEntry } = create();
    let finish!: () => void;
    saveEntry.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    store.change({ mood: 'calm', notes: 'original', vaginalDischarge: true });
    store.change({ symptoms: ['cramps'] });
    store.change({ symptoms: [...store.value().symptoms, 'fatigue'] });
    const pending = store.settled();
    expect(saveEntry).toHaveBeenCalledTimes(1);
    store.selection.select('2026-12-24');
    expect(store.value().mood).toBeNull();
    store.change({ mood: 'low' });
    finish();
    await pending;
    expect(saveEntry).toHaveBeenLastCalledWith('2026-12-25', expect.objectContaining({
      mood: 'calm', notes: 'original', symptoms: ['cramps', 'fatigue'], vaginalDischarge: true,
    }));
  });

  it('keeps the input after a failed write and retries the same day', async () => {
    const { store, saveEntry } = create();
    saveEntry.mockRejectedValueOnce(new Error('storage'));
    store.change({ mood: 'sensitive', notes: 'keep' });
    await store.settled();
    expect(store.failedDay()).toBe('2026-12-25');
    expect(store.value().notes).toBe('keep');
    store.change({});
    await store.settled();
    expect(store.dirty()).toBe(false);
    expect(saveEntry.mock.calls[0]).toEqual(saveEntry.mock.calls[1]);
  });

  it('leaves the previous journal intact when an edit dialog submission fails', async () => {
    const { store, saveEntry } = create();
    store.change({ symptoms: ['acne'] });
    saveEntry.mockRejectedValueOnce(new Error('storage'));
    expect(await store.submit({ notes: 'unsaved', mood: 'calm' })).toBe(false);
    expect(store.value()).toMatchObject({ notes: '', mood: null, symptoms: ['acne'] });
  });

  it('counts UTF-8 bytes for the note limit', () => {
    expect(validNote('я'.repeat(8192))).toBe(true);
    expect(validNote('я'.repeat(8192) + 'x')).toBe(false);
  });
});
