import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { CycleSettingsService } from '../services/cycle-settings.service';
import { requireCycleSettingsGuard } from './cycle-settings.guard';

describe('navigation after bootstrap', () => {
  const settings = { hasSavedCycleSettings: vi.fn() };
  beforeEach(() => TestBed.configureTestingModule({ providers: [
    { provide: CycleSettingsService, useValue: settings },
    { provide: Router, useValue: { createUrlTree: (commands: string[]) => commands.join('/') } },
  ] }));
  afterEach(() => TestBed.resetTestingModule());
  it('opens cycle setup only when no saved settings were downloaded', async () => {
    settings.hasSavedCycleSettings.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const run = () => TestBed.runInInjectionContext(() => requireCycleSettingsGuard({} as never, {} as never));
    expect(await run()).toBe('/onboarding');
    expect(await run()).toBe(true);
  });
});
