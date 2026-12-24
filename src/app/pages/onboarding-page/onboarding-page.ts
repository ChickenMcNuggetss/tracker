import { ChangeDetectionStrategy, Component } from '@angular/core';
import { OnboardingComponent } from './components/onboarding/onboarding';
import { RecoveryPanelComponent } from '../../shared/components/recovery-panel/recovery-panel.component';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { BootstrapPanel } from '../../shared/components/bootstrap-panel/bootstrap-panel';

@Component({
  selector: 'app-onboarding-page',
  imports: [OnboardingComponent, RecoveryPanelComponent, RouterLink, TranslatePipe, BootstrapPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './onboarding-page.html',
  styleUrl: './onboarding-page.scss',
})
export class OnboardingPage {}
