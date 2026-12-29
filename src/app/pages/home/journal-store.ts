import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, signal } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { DaySelection } from '../../core/services/day-selection.service';
import { JournalValue, LogEntriesService } from '../../core/services/log-entries.service';

const empty: JournalValue = {
  mood: null, symptoms: [], notes: '', flowIntensity: 'none',
  sexualActivity: false, vaginalDischarge: false,
};

interface Draft {
  value: JournalValue;
  failed: boolean;
}

@Injectable()
export class JournalStore {
  readonly logs = inject(LogEntriesService);
  readonly selection = inject(DaySelection);
  private readonly translate = inject(TranslateService);
  private readonly view = inject(DOCUMENT).defaultView;
  private readonly drafts = signal(new Map<string, Draft>());
  private readonly writes = new Map<string, Promise<void>>();
  readonly current = computed(() => this.drafts().get(this.selection.key()));
  readonly value = computed(() => this.current()?.value ?? this.logs.entryForDate(this.selection.key()) ?? empty);
  readonly failedDay = computed(() => Array.from(this.drafts()).find(([, draft]) => draft.failed)?.[0]);
  readonly dirty = computed(() => this.drafts().size > 0);

  change(patch: Partial<JournalValue>): void {
    const key = this.selection.key();
    const value = { ...this.value(), ...patch };
    this.drafts.update(old => new Map(old).set(key, { value, failed: false }));
    if (value.mood && !this.writes.has(key)) this.writes.set(key, this.flush(key));
  }

  discard(key = this.selection.key()): void {
    this.drafts.update(old => {
      const next = new Map(old);
      next.delete(key);
      return next;
    });
  }

  async submit(patch: Partial<JournalValue>): Promise<boolean> {
    const key = this.selection.key();
    await this.settled();
    const previous = this.current();
    this.change(patch);
    await this.settled();
    if (!this.current()?.failed) return true;
    // The form retains failed edits. Cancel should restore the pre-dialog journal.
    if (previous) this.drafts.update(old => new Map(old).set(key, previous));
    else this.discard(key);
    return false;
  }

  canChange(): boolean {
    if (this.logs.overlayState()) return false;
    const current = this.current();
    if (!current || (current.value.mood && !current.failed)) return true;
    if (!this.view?.confirm(this.translate.instant('Rhythm.DiscardPrompt'))) return false;
    this.discard();
    return true;
  }

  async settled(): Promise<void> {
    await this.writes.get(this.selection.key());
  }

  async canLeave(): Promise<boolean> {
    await Promise.all(this.writes.values());
    return (!this.dirty() && !this.logs.overlayState()) || !!this.view?.confirm(this.translate.instant('Rhythm.DiscardPrompt'));
  }

  // While a snapshot is being written, further taps update the next full snapshot.
  private async flush(key: string): Promise<void> {
    try {
      while (true) {
        const draft = this.drafts().get(key);
        if (!draft?.value.mood) return;
        try {
          await this.logs.saveEntry(key, { ...draft.value, mood: draft.value.mood });
        } catch {
          const latest = this.drafts().get(key);
          if (latest) this.drafts.update(old => new Map(old).set(key, { ...latest, failed: true }));
          return;
        }
        if (this.drafts().get(key) === draft) {
          this.discard(key);
          return;
        }
      }
    } finally {
      this.writes.delete(key);
    }
  }
}
