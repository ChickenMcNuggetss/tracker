import { DOCUMENT } from '@angular/common';
import { A11yModule } from '@angular/cdk/a11y';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, untracked } from '@angular/core';
import { ReactiveFormsModule, FormBuilder } from '@angular/forms';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { FlowIntensity } from '../../../core/db/tracker-db';
import { validNote } from '../../../core/db/domain-validation';
import { JournalValue, LogEntriesService } from '../../../core/services/log-entries.service';
import { fromDateKey } from '../../utils/fromDateKey';
import { dateLabel } from '../date-heading';

@Component({
  selector: 'app-log-overlay',
  imports: [A11yModule, ReactiveFormsModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './log-overlay.component.html',
  styleUrl: './log-overlay.component.scss',
  host: { '(document:keydown.escape)': 'close()' },
})
export class LogOverlayComponent {
  private readonly logs = inject(LogEntriesService);
  private readonly fb = inject(FormBuilder).nonNullable;
  private readonly language = inject(TranslateService).currentLang;
  readonly draft = input<JournalValue>();
  readonly saving = input(false);
  readonly failed = input(false);
  readonly noteOnly = input(false);
  readonly submitted = output<Partial<JournalValue>>();
  readonly overlayState = this.logs.overlayState;
  readonly date = computed(() => {
    const state = this.overlayState();
    return state ? dateLabel(fromDateKey(state.dateKey), this.language() || 'en') : '';
  });
  readonly form = this.fb.group({
    flowIntensity: this.fb.control<FlowIntensity>('none'),
    sexualActivity: false,
    vaginalDischarge: false,
    notes: this.fb.control('', control => validNote(control.value) ? null : { tooLong: true }),
  });

  constructor() {
    const body = inject(DOCUMENT).body;
    effect(cleanup => {
      const state = this.overlayState();
      if (!state) return;
      const previous = body.style.overflow;
      body.style.overflow = 'hidden';
      cleanup(() => { body.style.overflow = previous; });
      const entry = untracked(() => this.draft() ?? this.logs.entryForDate(state.dateKey));
      this.form.reset({
        flowIntensity: entry?.flowIntensity ?? 'none',
        sexualActivity: entry?.sexualActivity ?? false,
        vaginalDischarge: entry?.vaginalDischarge ?? false,
        notes: entry?.notes ?? '',
      });
    });
  }

  close(): void {
    if (this.overlayState() && !this.saving()) this.logs.closeOverlay();
  }

  save(): void {
    if (this.form.invalid || this.saving()) return;
    const value = this.form.getRawValue();
    this.submitted.emit(this.noteOnly() ? { notes: value.notes } : value);
  }
}
