import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { StorageStatusService } from '../db/storage-status.service';
import { ProfileSettings } from './profile-settings';
import { ThemeService } from './theme.service';

describe('ThemeService', () => {
  const save = vi.fn();
  const reportWriteFailure = vi.fn();

  beforeEach(() => {
    save.mockReset();
    reportWriteFailure.mockReset();
    TestBed.configureTestingModule({ providers: [
      provideTranslateService(),
      { provide: ProfileSettings, useValue: { saveProfileSettings: save } },
      { provide: StorageStatusService, useValue: { reportWriteFailure } },
    ] });
  });

  it('keeps a user choice when the stored preference arrives late', async () => {
    save.mockResolvedValue(undefined);
    const theme = TestBed.inject(ThemeService);
    theme.apply('dark');
    await theme.toggle();
    theme.applyStored('dark');
    expect(theme.theme()).toBe('light');
    expect(document.body.dataset['theme']).toBe('light');
    expect(save).toHaveBeenCalledWith('en', 'light');
  });

  it('restores the previous theme and reports a failed save', async () => {
    save.mockRejectedValue(new Error('storage error'));
    const theme = TestBed.inject(ThemeService);
    theme.apply('dark');
    await theme.toggle();
    expect(theme.theme()).toBe('dark');
    expect(document.body.classList.contains('theme-dark')).toBe(true);
    expect(reportWriteFailure).toHaveBeenCalled();
    expect(theme.saving()).toBe(false);
  });
});
