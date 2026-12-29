import { DestroyRef, Directive, ElementRef, inject, output } from '@angular/core';

@Directive({
  selector: '[appSwipe]',
  host: {
    '[style.touch-action]': '"pan-y pinch-zoom"',
    '(pointerdown)': 'begin($event)',
    '(pointerup)': 'end($event)',
    '(pointercancel)': 'origin = undefined',
  },
})
export class Swipe {
  readonly appSwipe = output<number>();
  origin?: PointerEvent;
  constructor() {
    const host = inject(ElementRef<HTMLElement>).nativeElement;
    const suppress = (event: MouseEvent) => {
      if (this.moved && event.detail) {
        event.preventDefault();
        event.stopPropagation();
      }
      this.moved = false;
    };
    host.addEventListener('click', suppress, true);
    inject(DestroyRef).onDestroy(() => host.removeEventListener('click', suppress, true));
  }
  private moved = false;

  begin(event: PointerEvent): void {
    this.origin = event.isPrimary ? event : undefined;
    this.moved = false;
  }

  end(event: PointerEvent): void {
    const start = this.origin;
    this.origin = undefined;
    if (!start || start.pointerId !== event.pointerId) return;
    const dx = start.clientX - event.clientX;
    if (Math.abs(dx) < 38 || Math.abs(dx) < Math.abs(start.clientY - event.clientY)) return;
    this.moved = true;
    this.appSwipe.emit(Math.sign(dx));
  }
}
