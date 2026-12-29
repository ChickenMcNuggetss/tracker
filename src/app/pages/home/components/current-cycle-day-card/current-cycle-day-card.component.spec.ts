import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { CurrentCycleDayCardComponent } from './current-cycle-day-card.component';

describe('CurrentCycleDayCardComponent', () => {
  it('renders the cycle day value', async () => {
    const fixture = TestBed.configureTestingModule({
      providers: [provideTranslateService()],
      imports: [CurrentCycleDayCardComponent],
    }).createComponent(CurrentCycleDayCardComponent);

    fixture.componentRef.setInput('cycleDay', 7);
    fixture.componentRef.setInput('cycleLength', 28);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.textContent).toContain('7');
  });

  it('renders an empty state when no value is available', async () => {
    const fixture = TestBed.configureTestingModule({
      providers: [provideTranslateService()],
      imports: [CurrentCycleDayCardComponent],
    }).createComponent(CurrentCycleDayCardComponent);

    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.textContent).toContain('--');
    expect(compiled.textContent).toContain('AddPeriodDayCurrentCycle');
  });
});
