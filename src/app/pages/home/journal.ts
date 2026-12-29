import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, inject, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { MoodKey, SymptomKey } from '../../core/db/tracker-db';
import { JournalValue } from '../../core/services/log-entries.service';
import { LogOverlayComponent } from '../../shared/components/log-overlay/log-overlay.component';
import { JournalStore } from './journal-store';

@Component({
  selector: 'app-journal',
  imports: [TranslatePipe, LogOverlayComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './journal.html',
  styleUrl: './journal.scss',
})
export class Journal {
  readonly store = inject(JournalStore);
  readonly value = this.store.value;
  readonly noteOnly = signal(false);
  readonly submitting = signal(false);
  readonly saveError = signal(false);
  readonly moods: MoodKey[] = ['happy', 'calm', 'sensitive', 'low', 'irritated'];
  readonly symptoms: SymptomKey[] = ['cramps', 'headache', 'fatigue', 'bloating', 'acne', 'tender'];

  private readonly heading = viewChild<ElementRef<HTMLHeadingElement>>('heading');

  constructor() {
    if (inject(Router).currentNavigation()?.extras.info !== 'journal') return;
    const focus = afterRenderEffect(() => {
      const heading = this.heading();
      if (!heading) return;
      heading.nativeElement.focus();
      focus.destroy();
    });
  }

  toggle(key: SymptomKey): void {
    const symptoms = this.value().symptoms;
    this.store.change({ symptoms: symptoms.includes(key) ? symptoms.filter(s => s !== key) : [...symptoms, key] });
  }

  open(note: boolean): void {
    this.noteOnly.set(note);
    this.saveError.set(false);
    this.store.logs.openEditLog(this.store.selection.key());
  }

  async submit(patch: Partial<JournalValue>): Promise<void> {
    if (this.submitting() || this.store.logs.overlayState()?.dateKey !== this.store.selection.key()) return;
    this.submitting.set(true);
    this.saveError.set(false);
    const success = await this.store.submit(patch);
    this.submitting.set(false);
    if (!success) this.saveError.set(true);
    else this.store.logs.closeOverlay();
  }
}
