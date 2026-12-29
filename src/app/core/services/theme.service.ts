import { DOCUMENT } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import type { ThemeMode } from '../db/tracker-db';
import { StorageStatusService } from '../db/storage-status.service';
import { ProfileSettings } from './profile-settings';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly settings = inject(ProfileSettings);
  private readonly translate = inject(TranslateService);
  private readonly storage = inject(StorageStatusService);
  readonly theme = signal<ThemeMode>('dark');
  readonly saving = signal(false);
  private changedByUser = false;

  applyStored(theme: ThemeMode): void {
    if (!this.changedByUser) this.apply(theme);
  }

  apply(theme: ThemeMode): void {
    this.theme.set(theme);
    this.document.body.dataset['theme'] = theme;
    this.document.body.classList.toggle('theme-dark', theme === 'dark');
    this.document.body.classList.toggle('theme-light', theme === 'light');
  }

  async toggle(): Promise<void> {
    if (this.saving()) return;
    this.changedByUser = true;
    this.saving.set(true);
    const previous = this.theme();
    const next = previous === 'dark' ? 'light' : 'dark';
    this.apply(next);
    try {
      await this.settings.saveProfileSettings(this.translate.currentLang() || 'en', next);
    } catch {
      this.apply(previous);
      this.storage.reportWriteFailure();
    } finally {
      this.saving.set(false);
    }
  }
}
