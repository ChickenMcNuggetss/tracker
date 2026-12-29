import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FontPreference } from './core/services/font-preference.service';
import { RouterOutlet } from '@angular/router';
import { AppNavigation } from './shared/components/navigation/navigation.component';
import { TranslatePipe } from '@ngx-translate/core';
import { AppUpdateService } from './core/services/app-update.service';
import { StorageStatusService } from './core/db/storage-status.service';
import { ThemeService } from './core/services/theme.service';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, AppNavigation, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  readonly fontPreference = inject(FontPreference);
  readonly themeService = inject(ThemeService);
  private readonly appUpdate = inject(AppUpdateService);
  readonly updateAvailable = this.appUpdate.updateAvailable;
  readonly storageIssue = inject(StorageStatusService).issue;

  reloadToUpdate(): void {
    void this.appUpdate.reloadToUpdate();
  }
}
