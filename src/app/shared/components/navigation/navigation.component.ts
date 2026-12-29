import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { DaySelection } from '../../../core/services/day-selection.service';

interface NavItem {
  readonly label: string;
  readonly path: string;
  readonly exact: boolean;
}

@Component({
  selector: 'app-navigation',
  imports: [RouterLink, RouterLinkActive, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './navigation.component.html',
  styleUrl: './navigation.component.scss',
})
export class AppNavigation {
  readonly selection = inject(DaySelection);
  readonly navItems: NavItem[] = [
    {
      label: 'CalendarToday',
      path: '/home',
      exact: true,
    },
    {
      label: 'Calendar',
      path: '/calendar',
      exact: true,
    },
    {
      label: 'Profile',
      path: '/profile',
      exact: true,
    },
  ];
}
