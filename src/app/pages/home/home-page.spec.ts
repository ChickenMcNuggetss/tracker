import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { CycleTimeline } from '../../core/services/cycle-timeline.service';
import { DaySelection } from '../../core/services/day-selection.service';
import { LogEntriesService } from '../../core/services/log-entries.service';
import { CycleDial } from '../../shared/components/cycle-dial/cycle-dial';
import { PeriodAction } from '../../shared/components/period-action';
import { HomePage } from './home-page';
import { Journal } from './journal';
import { JournalStore } from './journal-store';

describe('HomePage week', () => {
  function create() {
    TestBed.configureTestingModule({
      providers: [
        provideTranslateService({ lang: 'en' }),
        { provide: LogEntriesService, useValue: { overlayState: signal(null), closeOverlay: vi.fn(), entryForDate: () => null } },
        { provide: CycleTimeline, useValue: {
          current: signal(null), days: signal(new Set()), ready: signal(false),
          marked: signal(false), missingPeriods: signal(0), nextPeriod: signal(null),
        } },
      ],
    }).overrideComponent(HomePage, {
      remove: { imports: [CycleDial, PeriodAction, Journal] },
      add: { schemas: [NO_ERRORS_SCHEMA] },
    });

    return TestBed.createComponent(HomePage);
  }

  it.each(['en', 'ru'])('keeps a Monday–Sunday week across New Year in %s', async lang => {
    const fixture = create();
    const { selection, week } = fixture.componentInstance;
    TestBed.inject(TranslateService).use(lang);
    selection.select('2027-01-02');
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const trigger = root.querySelector('app-date-heading button');
    expect(trigger?.textContent?.trim()).toBe(lang === 'ru' ? '2 января' : 'January 2');
    expect(trigger?.getAttribute('aria-label')).toContain('2027');
    const keys = week().map(date => date.key);
    expect(keys).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
    root.querySelectorAll<HTMLButtonElement>('.week button')[2].click();
    fixture.detectChanges();
    expect(selection.key()).toBe('2026-12-30');
    expect(week().map(date => date.key)).toEqual(keys);
    expect(root.querySelector('.week [aria-pressed="true"] strong')?.textContent).toBe('30');

    selection.select('2027-01-02');
    fixture.componentInstance.shift(1);
    expect(selection.key()).toBe('2027-01-09');
    expect(week()[0].key).toBe('2027-01-04');
  });

  it('preserves the date, strip, and draft when the journal rejects a transition', () => {
    const fixture = create();
    const page = fixture.componentInstance;
    const store = fixture.debugElement.injector.get(JournalStore);
    page.selection.select('2027-01-02');
    store.change({ notes: 'Draft for Saturday' });
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    page.shift(1);

    expect(page.selection.key()).toBe('2027-01-02');
    expect(page.week()[0].key).toBe('2026-12-28');
    expect(store.value().notes).toBe('Draft for Saturday');
  });

  it.each([
    ['following today', '2027-01-03', false, '2027-01-04'],
    ['viewing history', '2027-01-02', false, '2027-01-02'],
    ['editing today', '2027-01-03', true, '2027-01-03'],
  ])('handles Monday at midnight while %s', (_scenario, key, editing, expected) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2027, 0, 3, 23, 59));
      const fixture = create();
      const page = fixture.componentInstance;
      page.selection.select(key);
      if (editing) fixture.debugElement.injector.get(JournalStore).change({ notes: 'Draft' });

      vi.setSystemTime(new Date(2027, 0, 4));
      window.dispatchEvent(new Event('focus'));

      expect(page.selection.today()).toBe('2027-01-04');
      expect(page.selection.key()).toBe(expected);
      expect(page.week()[0].key).toBe(expected === '2027-01-04' ? '2027-01-04' : '2026-12-28');
    } finally {
      vi.useRealTimers();
    }
  });
});
