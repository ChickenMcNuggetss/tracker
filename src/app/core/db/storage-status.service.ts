import { Injectable, signal } from '@angular/core';
import { db } from './tracker-db';

@Injectable({ providedIn: 'root' })
export class StorageStatusService {
  readonly issue = signal<'blocked' | 'versionchange' | 'write' | null>(null);

  constructor() {
    db.on('blocked', () => this.issue.set('blocked'));
    db.on('ready', () => {
      this.issue.update((issue) => issue === 'blocked' ? null : issue);
    }, true);
    db.on('versionchange', () => {
      db.close();
      this.issue.set('versionchange');
      return false;
    });
  }

  reportWriteFailure(): void { this.issue.set('write'); }
}
