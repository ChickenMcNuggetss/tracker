import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ProfileComponent } from "./components/profile/profile";
import { SyncPanelComponent } from '../../shared/components/sync-panel/sync-panel.component';
import { RecoveryPanelComponent } from '../../shared/components/recovery-panel/recovery-panel.component';

@Component({
  selector: 'app-profile-page',
  imports: [ProfileComponent, SyncPanelComponent, RecoveryPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile-page.html',
})
export class ProfilePage {
}
