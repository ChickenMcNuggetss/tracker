import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Calendar } from './components/calendar/calendar';

@Component({
  selector: 'app-calendar-page',
  imports: [Calendar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './calendar-page.html',
  styleUrl: './calendar-page.scss',
})
export class CalendarPage {
  private readonly router = inject(Router);

  openJournal(): void {
    void this.router.navigate(['/home'], { info: 'journal' });
  }
}
