import { ChangeDetectionStrategy, Component } from '@angular/core';
import { OnboardingComponent } from './components/onboarding/onboarding';
import { RecoveryPanelComponent } from '../../shared/components/recovery-panel/recovery-panel.component';

@Component({
  selector: 'app-onboarding-page',
  imports: [OnboardingComponent, RecoveryPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './onboarding-page.html',
})
export class OnboardingPage {}
