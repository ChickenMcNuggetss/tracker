import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  inject,
  Injector,
  input,
  output,
  signal,
  contentChildren,
} from '@angular/core';
import { FormControl } from '@angular/forms';
import { SelectOption } from '../select-option/select-option';

@Component({
  selector: 'app-select',
  templateUrl: './select.component.html',
  styleUrl: './select.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:click)': 'handleDocumentClick($event)',
    '(document:keydown.escape)': 'handleEscape()',
    '(keydown)': 'handleKeydown($event)',
  },
})
export class SelectComponent {
  label = input<string>('');
  name = input<string>('');
  value = input<string>('');
  disabled = input<boolean>(false);
  control = input<FormControl<string | null> | null>(null);

  valueChange = output<string>();

  options = contentChildren(SelectOption);

  isOpen = signal(false);

  private readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  get selectedOption(): SelectOption | undefined {
    return this.options().find((option) => option.value() === this.value());
  }

  toggle(): void {
    if (this.disabled()) {
      return;
    }

    this.isOpen.update((open) => !open);
  }

  selectOption(option: SelectOption): void {
    if (this.disabled()) {
      return;
    }

    const value = option.value();

    this.control()?.setValue(value);
    this.valueChange.emit(value);

    this.isOpen.set(false);
    this.elementRef.nativeElement.querySelector<HTMLButtonElement>('.select__control')?.focus();
  }

  handleKeydown(event: KeyboardEvent): void {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || this.disabled()) return;
    event.preventDefault();
    if (!this.isOpen()) {
      this.isOpen.set(true);
      afterNextRender(() => this.focusOption(event.key), { injector: this.injector });
      return;
    }
    this.focusOption(event.key);
  }

  private focusOption(key: string): void {
    const buttons = Array.from(this.elementRef.nativeElement.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    if (!buttons.length) return;
    const current = buttons.findIndex((button) => button === this.elementRef.nativeElement.ownerDocument.activeElement);
    let index: number;
    if (key === 'Home') index = 0;
    else if (key === 'End') index = buttons.length - 1;
    else if (current < 0) index = key === 'ArrowUp' ? buttons.length - 1 : 0;
    else index = (current + (key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[index].focus();
  }


  handleDocumentClick(event: MouseEvent): void {
    const target = event.target as Node;

    if (!this.elementRef.nativeElement.contains(target)) {
      this.isOpen.set(false);
    }
  }

  handleEscape(): void {
    if (!this.isOpen()) return;
    this.isOpen.set(false);
    this.elementRef.nativeElement.querySelector<HTMLButtonElement>('.select__control')?.focus();
  }
}
