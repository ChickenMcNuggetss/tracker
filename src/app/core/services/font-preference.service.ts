import { DOCUMENT } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class FontPreference {
  private readonly document = inject(DOCUMENT);
  readonly sans = signal(false);

  constructor() {
    try {
      this.apply(this.document.defaultView?.localStorage.getItem('tracker.font') === 'manrope');
    } catch {
      this.apply(false);
    }
  }

  toggle(): void {
    this.apply(!this.sans());
    try {
      this.document.defaultView?.localStorage.setItem('tracker.font', this.sans() ? 'manrope' : 'default');
    } catch {
      // The preference remains usable in this tab when storage is disabled.
    }
  }

  private apply(sans: boolean): void {
    this.sans.set(sans);
    this.document.body.classList.toggle('manrope-only', sans);
  }
}
