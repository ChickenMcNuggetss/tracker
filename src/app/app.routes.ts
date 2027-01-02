import { Routes } from '@angular/router';
import {
  redirectIfCycleSettingsExistGuard,
  requireCycleSettingsGuard,
} from './core/guards/cycle-settings.guard';

export const routes: Routes = [
  {
    path: 'account',
    loadComponent: () => import('./pages/account-page/account-page').then((c) => c.AccountPage),
  },
  {
    path: 'onboarding',
    loadComponent: () =>
      import('./pages/onboarding-page/onboarding-page').then((component) => component.OnboardingPage),
    canActivate: [redirectIfCycleSettingsExistGuard],
  },
  {
    path: 'home',
    canDeactivate: [(page: import('./pages/home/home-page').HomePage) => page.canLeave()],
    loadComponent: () => import('./pages/home/home-page').then((c) => c.HomePage),
    canActivate: [requireCycleSettingsGuard],
  },
  {
    path: 'calendar',
    loadComponent: () => import('./pages/calendar-page/calendar-page').then((c) => c.CalendarPage),
    canActivate: [requireCycleSettingsGuard],
  },
  {
    path: 'profile/history',
    loadComponent: () => import('./pages/period-history-page/period-history-page').then((c) => c.PeriodHistoryPage),
    canActivate: [requireCycleSettingsGuard],
  },
  {
    path: 'profile',
    loadComponent: () => import('./pages/profile-page/profile-page').then((c) => c.ProfilePage),
    canActivate: [requireCycleSettingsGuard],
  },
  { path: '', redirectTo: 'home', pathMatch: 'full' },
];
