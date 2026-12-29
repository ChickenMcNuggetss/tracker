import { DOCUMENT } from '@angular/common';
import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { lightFormat, startOfTomorrow } from 'date-fns';
import { isDateKey } from '../db/domain-validation';
import { fromDateKey } from '../../shared/utils/fromDateKey';

export const localKey = (date: Date) => date.getFullYear() > 0 ? lightFormat(date, 'yyyy-MM-dd') : '';

@Injectable({ providedIn: 'root' })
export class DaySelection {
  private readonly document = inject(DOCUMENT);
  readonly today = signal(localKey(new Date()));
  readonly key = signal(this.today());
  readonly date = computed(() => fromDateKey(this.key()));
  readonly future = computed(() => this.key() > this.today());

  // A page can protect an unfinished edit even when "Today" targets the current URL.
  beforeChange?: () => boolean;
  editing?: () => boolean;

  constructor() {
    const view = this.document.defaultView;
    if (!view) return;
    let timer: number;
    const refresh = () => {
      const wasToday = this.key() === this.today();
      this.today.set(localKey(new Date()));
      if (wasToday && !this.editing?.()) this.key.set(this.today());
      view.clearTimeout(timer);
      timer = view.setTimeout(refresh, startOfTomorrow().getTime() - Date.now() + 100);
    };
    refresh();
    view.addEventListener('focus', refresh);
    inject(DestroyRef).onDestroy(() => {
      view.clearTimeout(timer);
      view.removeEventListener('focus', refresh);
    });
  }

  select(key: string): boolean {
    if (!isDateKey(key)) return false;
    if (key === this.key()) return true;
    if (this.beforeChange && !this.beforeChange()) return false;
    this.key.set(key);
    return true;
  }

  goToday(): void {
    this.today.set(localKey(new Date()));
    this.select(this.today());
  }
}
