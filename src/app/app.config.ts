import {
  ApplicationConfig,
  provideBrowserGlobalErrorListeners,
  provideZoneChangeDetection,
  isDevMode,
  provideAppInitializer,
  inject,
} from '@angular/core';
import { provideRouter } from '@angular/router';

import { routes } from './app.routes';
import { provideServiceWorker } from '@angular/service-worker';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { provideTranslateHttpLoader } from '@ngx-translate/http-loader';
import { db, type ThemeMode } from './core/db/tracker-db';
import { AppUpdateService } from './core/services/app-update.service';
import { StorageStatusService } from './core/db/storage-status.service';
import { AccountService } from './core/account/account.service';
import { AccountSyncService } from './core/sync/account-sync.service';
import { DOCUMENT } from '@angular/common';

const applyThemePreference = (theme: ThemeMode): void => {
  const body = document.body;
  const nextTheme = theme === 'dark' ? 'dark' : 'light';

  body.dataset['theme'] = nextTheme;
  body.classList.toggle('theme-dark', nextTheme === 'dark');
  body.classList.toggle('theme-light', nextTheme === 'light');
};

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes),
    provideServiceWorker('ngsw-worker.js', {
      enabled: !isDevMode(),
      registrationStrategy: 'registerImmediately',
    }),
    provideTranslateService({
      loader: provideTranslateHttpLoader({
        prefix: '/assets/i18n/',
        suffix: '.json',
      }),
      fallbackLang: 'en',
      lang: 'en',
    }),
    provideAppInitializer(() => {
      inject(StorageStatusService);
      inject(AppUpdateService).start();
      const account = inject(AccountService);
      inject(AccountSyncService).start();
      void account.restore();
      window.addEventListener('online', () => { if (account.pendingLogout()) void account.restore(); });
    }),
    provideAppInitializer(() => {
      const translate = inject(TranslateService);
      const document = inject(DOCUMENT);
      const storageStatus = inject(StorageStatusService);

      document.documentElement.lang = translate.currentLang() || 'en';
      translate.onLangChange.subscribe(({ lang }) => { document.documentElement.lang = lang; });

      // Do not block the shell while another tab prevents an IndexedDB upgrade:
      // the shell must render the storage notice while the open request waits.
      void db.profileSettings.get('default').then((settings) => {
        const lang = settings?.language ?? 'en';
        const theme = settings?.theme ?? 'dark';

        translate.use(lang);
        applyThemePreference(theme);
      }).catch(() => storageStatus.reportWriteFailure());
    }),
  ],
};
