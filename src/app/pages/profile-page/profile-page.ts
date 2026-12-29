import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ProfileComponent } from "./components/profile/profile";
import { ImportPanel } from './components/import-panel/import-panel';
import { RecoveryPanelComponent } from '../../shared/components/recovery-panel/recovery-panel.component';
import { ConflictPanel } from './components/conflict-panel/conflict-panel';

@Component({
  selector: 'app-profile-page',
  imports: [ProfileComponent, RecoveryPanelComponent, ImportPanel, ConflictPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile-page.html',
  styleUrl: './profile-page.scss',
})
export class ProfilePage {
}
