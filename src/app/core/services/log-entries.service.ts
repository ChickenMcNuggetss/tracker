import { Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { liveQuery } from 'dexie';
import { from } from 'rxjs';
import {
  db,
  type CycleLogRecord,
  type FlowIntensity,
  type MoodKey,
  type SymptomKey,
} from '../db/tracker-db';
import { SyncStorageService } from '../sync/sync-storage.service';

export interface LogFormValue {
  flowIntensity: FlowIntensity;
  symptoms: SymptomKey[];
  mood: MoodKey;
  sexualActivity: boolean;
  vaginalDischarge: boolean;
  notes: string;
}

export type JournalValue = Omit<LogFormValue, 'mood'> & { mood: MoodKey | null };

export interface LogOverlayState {
  mode: 'quick' | 'edit';
  dateKey: string;
  isPeriod?: boolean;
  isOvulation?: boolean;
}

@Injectable({
  providedIn: 'root',
})
export class LogEntriesService {
  private readonly syncStorage = inject(SyncStorageService);

  private lastWrite = 0;
  private readonly records = toSignal(
    from(liveQuery(() => db.logEntries.orderBy('updatedAt').reverse().toArray())),
  );
  readonly ready = computed(() => this.records() !== undefined);
  // Keep the committed record visible until Dexie publishes the write.
  private readonly recent = linkedSignal<CycleLogRecord[] | undefined, Map<string, CycleLogRecord>>({
    source: this.records,
    computation: (rows, previous) => {
      const result = new Map(previous?.value);
      for (const row of rows ?? []) {
        const pending = result.get(row.dateKey);
        if (pending && row.updatedAt >= pending.updatedAt) result.delete(row.dateKey);
      }
      return result;
    },
  });
  readonly entries = computed(() => this.records() ?? []);
  readonly overlayState = signal<LogOverlayState | null>(null);

  readonly latestEntry = computed(() => this.entries()[0] ?? null);

  openEditLog(dateKey: string, isPeriod?: boolean, isOvulation?: boolean): void {
    this.overlayState.set({ mode: 'edit', dateKey, isPeriod, isOvulation });
  }

  closeOverlay(): void {
    this.overlayState.set(null);
  }

  entryForDate(dateKey: string): CycleLogRecord | null {
    return this.recent().get(dateKey) ?? this.entries().find((entry) => entry.dateKey === dateKey) ?? null;
  }

  async saveEntry(dateKey: string, value: LogFormValue): Promise<void> {
    const existing = this.entryForDate(dateKey);
    // Keep consecutive local snapshots distinguishable until the live query catches up.
    this.lastWrite = Math.max(Date.now(), this.lastWrite + 1);
    const timestamp = new Date(this.lastWrite).toISOString();

    const record: CycleLogRecord = {
      ...value,
      dateKey,
      symptoms: [...value.symptoms],
      notes: value.notes.trim(),
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    await this.syncStorage.recordLocalUpsert('logEntry', record);
    const published = this.entries().find(row => row.dateKey === dateKey);
    if (!published || published.updatedAt < timestamp) {
      this.recent.update(current => new Map(current).set(dateKey, record));
    }
  }
}
