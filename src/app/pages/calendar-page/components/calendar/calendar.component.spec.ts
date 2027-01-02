import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { CyclePrediction } from '../../../../core/services/cycle-prediction';
import { CycleSettingsService } from '../../../../core/services/cycle-settings.service';
import { SyncStorageService } from '../../../../core/sync/sync-storage.service';

vi.mock('../../../../core/db/tracker-db', () => ({ db: { periodDays: { orderBy: () => ({ toArray: async () => [] }) } } }));
import { Calendar } from './calendar';
import { LogEntriesService } from '../../../../core/services/log-entries.service';

function createLogEntriesMock() {
  const overlayState = signal<{
    mode: 'quick' | 'edit';
    dateKey: string;
  } | null>(null);

  return {
    overlayState,
    latestEntry: signal(null),
    openEditLog: vi.fn((dateKey: string) => {
      overlayState.set({ mode: 'edit', dateKey });
    }),
    openQuickLog: vi.fn(),
    closeOverlay: vi.fn(),
    entryForDate: vi.fn((dateKey: string) =>
      dateKey === '2026-06-04'
        ? {
            dateKey: '2026-06-04',
            flowIntensity: 'medium',
            symptoms: ['cramps', 'headache'],
            mood: 'calm',
            sexualActivity: false,
            vaginalDischarge: true,
            notes: 'Sample entry.',
            createdAt: '2026-06-04T00:00:00.000Z',
            updatedAt: '2026-06-04T12:00:00.000Z',
          }
        : null,
    ),
  };
}

describe('Calendar', () => {
  it('renders day details for a selected date and requests the selected day in the journal', () => {
    const logEntriesMock = createLogEntriesMock();

    const fixture = TestBed.configureTestingModule({
      imports: [Calendar],
      providers: [provideTranslateService(), { provide: LogEntriesService, useValue: logEntriesMock },
        { provide: CyclePrediction, useValue: { cyclePredictions: signal(null) } },
        { provide: CycleSettingsService, useValue: { resolvedSettings: signal({ periodLength: 5 }) } },
        { provide: SyncStorageService, useValue: {} }],
    }).createComponent(Calendar);

    TestBed.inject(TranslateService).setTranslation('en', { Medium: 'Medium' });
    TestBed.inject(TranslateService).use('en');
    fixture.componentInstance.selectedDateKey.set('2026-06-04');
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.querySelectorAll('.day-details-card .actions button')).toHaveLength(2);
    expect(compiled.querySelector('.actions app-period-action button.quiet')).not.toBeNull();
    expect(compiled.querySelectorAll('.legend span')).toHaveLength(3);
    expect(compiled.querySelector('.ovulation-forecast')).toBeNull();
    expect(compiled.textContent).toContain('Thursday, June 4');
    expect(compiled.textContent).toContain('Medium');

    const edit = vi.fn();
    fixture.componentInstance.editRequested.subscribe(edit);
    compiled.querySelector('.day-details-edit')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(edit).toHaveBeenCalledOnce();
    expect(fixture.componentInstance.selectedDateKey()).toBe('2026-06-04');
  });
});
