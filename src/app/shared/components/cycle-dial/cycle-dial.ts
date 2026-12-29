import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { addDays } from 'date-fns';
import type { CyclePosition } from '../../../core/services/cycle-timeline.service';
import { localKey } from '../../../core/services/day-selection.service';
import { fromDateKey } from '../../utils/fromDateKey';
import { contours, dayAt } from './contours';

let nextId = 0;

@Component({
  selector: 'app-cycle-dial',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './cycle-dial.html',
  styleUrl: './cycle-dial.scss',
})
export class CycleDial {
  readonly position = input<CyclePosition | null>(null);
  readonly marks = input<ReadonlySet<string>>(new Set<string>());
  readonly label = input('');
  readonly mini = input(false);
  readonly selected = output<string>();
  readonly gradient = 'silk-' + nextId++;
  readonly lines = contours;
  private readonly drag = signal<{ id: number; initial: CyclePosition } | null>(null);
  readonly display = computed(() => {
    const current = this.position();
    const drag = this.drag();
    return drag && current ? { ...drag.initial, day: current.day } : current;
  });
  readonly angle = computed(() => {
    const p = this.display();
    return p ? (p.day - 1) * 360 / p.span : 0;
  });
  readonly rotation = computed(() => {
    const p = this.display();
    return p ? 22 * Math.sin((p.day - 18) * 2 * Math.PI / p.span) : 0;
  });
  readonly ticks = computed(() => {
    const p = this.display();
    const span = p?.span ?? 28;
    const step = Math.ceil(span / 72);
    return Array.from({ length: Math.ceil(span / step) }, (_, i) => ({
      angle: i * step * 360 / span,
      day: i * step + 1,
      marked: p && this.marks().has(this.dateFor(p, i * step + 1)),
    }));
  });

  start(event: PointerEvent, slider: HTMLInputElement): void {
    const initial = this.position();
    if (!initial || !event.isPrimary || event.button !== 0 || !this.hit(event, initial)) return;
    slider.focus({ preventScroll: true });
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    this.drag.set({ id: event.pointerId, initial });
    this.move(event);
  }

  move(event: PointerEvent): void {
    const drag = this.drag();
    if (drag?.id !== event.pointerId) return;
    const day = this.hit(event, drag.initial);
    if (day) this.choose(day, drag.initial);
  }

  finish(event: PointerEvent, cancel = false): void {
    const drag = this.drag();
    if (drag?.id !== event.pointerId) return;
    const { initial } = drag;
    this.drag.set(null);
    if (cancel) this.selected.emit(this.dateFor(initial, initial.day));
  }

  moveWithKeyboard(slider: HTMLInputElement): void {
    this.choose(slider.valueAsNumber);
    // The date change may be rejected while there is an unsaved draft.
    slider.value = String(this.position()?.day ?? 1);
  }

  private choose(day: number, p = this.position()): void {
    if (p) this.selected.emit(this.dateFor(p, day));
  }

  private dateFor(p: CyclePosition, day: number): string {
    return localKey(addDays(fromDateKey(p.start), day - 1));
  }

  private hit(event: PointerEvent, p: CyclePosition): number | undefined {
    const box = (event.currentTarget as Element).getBoundingClientRect();
    const x = event.clientX - box.left - box.width / 2;
    const y = event.clientY - box.top - box.height / 2;
    const radius = Math.hypot(x, y) / box.width;
    return radius < .29 || radius > .56 ? undefined : dayAt(x, y, p.span);
  }
}
