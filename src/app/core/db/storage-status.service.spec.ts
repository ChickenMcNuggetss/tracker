import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RouterOutlet } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { App } from '../../app';
import { AppNavigation } from '../../shared/components/navigation/navigation.component';
import { AppUpdateService } from '../services/app-update.service';
import { mockDbEvents } from '../../../../test-support/mock-db-events';
import { StorageStatusService } from './storage-status.service';

vi.mock('./tracker-db', async () => ({
  db: (await import('../../../../test-support/mock-db-events')).mockDbEvents,
}));

describe('storage status notices', () => {
  beforeEach(async () => {
    mockDbEvents.clear();
    mockDbEvents.close.mockClear();
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideTranslateService(), {
        provide: AppUpdateService,
        useValue: { updateAvailable: signal(false), reloadToUpdate: vi.fn() },
      }],
    }).overrideComponent(App, {
      remove: { imports: [RouterOutlet, AppNavigation] },
      add: { schemas: [NO_ERRORS_SCHEMA] },
    }).compileComponents();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    mockDbEvents.clear();
    mockDbEvents.close.mockClear();
  });

  it('announces a blocked database upgrade', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();

    mockDbEvents.emit('blocked');
    fixture.detectChanges();

    expect(TestBed.inject(StorageStatusService).issue()).toBe('blocked');
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('StorageIssue.blocked');
    expect(mockDbEvents.close).not.toHaveBeenCalled();
  });

  it('closes the old connection and announces a version change', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    mockDbEvents.emit('versionchange');
    fixture.detectChanges();

    expect(mockDbEvents.close).toHaveBeenCalledOnce();
    expect(TestBed.inject(StorageStatusService).issue()).toBe('versionchange');
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('StorageIssue.versionchange');
  });

  it('clears the blocked notice when the database becomes ready', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    mockDbEvents.emit('blocked');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).not.toBeNull();

    mockDbEvents.emit('ready');
    fixture.detectChanges();

    expect(TestBed.inject(StorageStatusService).issue()).toBeNull();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps a write failure when the database becomes ready', () => {
    const status = TestBed.inject(StorageStatusService);
    mockDbEvents.emit('blocked');
    status.reportWriteFailure();
    mockDbEvents.emit('ready');

    expect(status.issue()).toBe('write');
  });

  it('clears only the write operation that succeeded on retry', () => {
    const status = TestBed.inject(StorageStatusService);
    status.reportWriteFailure('initialHistory');
    status.reportWriteFailure('periodHistory');
    status.clearWriteFailure('initialHistory');
    expect(status.issue()).toBe('write');
    status.clearWriteFailure('periodHistory');
    expect(status.issue()).toBeNull();
  });

  it('announces a storage write failure', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    TestBed.inject(StorageStatusService).reportWriteFailure();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('StorageIssue.write');
  });

  it('supports removing event listeners', () => {
    const listener = vi.fn();
    mockDbEvents.on('blocked', listener);
    mockDbEvents.on('blocked').unsubscribe(listener);
    mockDbEvents.emit('blocked');
    expect(listener).not.toHaveBeenCalled();
  });
});
