import { Component, input } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { SelectComponent } from './select.component';
import { SelectOption } from '../select-option/select-option';

@Component({
  template: `
    <app-select label="Category" [disabled]="disabled()" [control]="control()" (valueChange)="onValueChange($event)">
      <app-select-option value="alpha" label="Alpha" />
      <app-select-option value="beta" label="Beta" />
    </app-select>
  `,
  imports: [SelectComponent, SelectOption, ReactiveFormsModule],
})
class SelectHostComponent {
  disabled = input<boolean>(false);
  control = input<FormControl<string | null> | null>(null);
  lastValue: string | null = null;

  onValueChange(value: string): void {
    this.lastValue = value;
  }
}

describe('SelectComponent', () => {
  let fixture: ComponentFixture<SelectHostComponent>;
  let host: SelectHostComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SelectHostComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(SelectHostComponent);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should render the label and projected options', () => {
    const label = fixture.nativeElement.querySelector('.select__label');
    fixture.nativeElement.querySelector('.select__control').click();
    fixture.detectChanges();
    const options = fixture.nativeElement.querySelectorAll('[role=option]');

    expect(label?.textContent).toContain('Category');
    expect(options.length).toBe(2);
    expect(options[0].textContent).toContain('Alpha');
  });

  it('should emit the selected value when the user changes the selection', () => {
    fixture.nativeElement.querySelector('.select__control').click();
    fixture.detectChanges();
    fixture.nativeElement.querySelectorAll('[role=option]')[1].click();

    expect(host.lastValue).toBe('beta');
  });

  it('should write the selected value into a passed form control', () => {
    const control = new FormControl('alpha');
    fixture.componentRef.setInput('control', control);
    fixture.detectChanges();

    fixture.nativeElement.querySelector('.select__control').click();
    fixture.detectChanges();
    fixture.nativeElement.querySelectorAll('[role=option]')[1].click();

    expect(control.value).toBe('beta');
  });

  it('moves focus between options with arrow keys and restores focus on Escape', () => {
    const trigger = fixture.nativeElement.querySelector('.select__control') as HTMLButtonElement;
    trigger.click();
    fixture.detectChanges();
    const options = fixture.nativeElement.querySelectorAll('[role=option]') as NodeListOf<HTMLButtonElement>;
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(options[0]);
    options[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(options[1]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.activeElement).toBe(trigger);
  });

  it('should disable the control when disabled input is true', () => {
    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();

    const select = fixture.nativeElement.querySelector('.select__control');
    expect(select.disabled).toBe(true);
  });
});
