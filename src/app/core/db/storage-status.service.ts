import { computed, Injectable, signal } from '@angular/core';
import { db } from './tracker-db';

@Injectable({ providedIn: 'root' })
export class StorageStatusService {
  private readonly connectionIssue = signal<'blocked' | 'versionchange' | null>(null);
  private readonly failedWrites = signal<ReadonlySet<string>>(new Set());
  readonly issue = computed(() => this.connectionIssue() ?? (this.failedWrites().size ? 'write' : null));

  constructor() {
    db.on('blocked', () => this.connectionIssue.set('blocked'));
    db.on('ready', () => {
      this.connectionIssue.update((issue) => issue === 'blocked' ? null : issue);
    }, true);
    db.on('versionchange', () => {
      db.close();
      this.connectionIssue.set('versionchange');
      return false;
    });
  }

  reportWriteFailure(operation = 'other'): void {
    this.failedWrites.update(failures => new Set(failures).add(operation));
  }

  clearWriteFailure(operation: string): void {
    this.failedWrites.update(failures => {
      const remaining = new Set(failures);
      remaining.delete(operation);
      return remaining;
    });
  }
}
