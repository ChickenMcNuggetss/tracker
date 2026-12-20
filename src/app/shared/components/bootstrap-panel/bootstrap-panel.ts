import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { liveQuery } from 'dexie';
import { from, catchError, of } from 'rxjs';
import { AccountService } from '../../../core/account/account.service';
import { db } from '../../../core/db/tracker-db';
import { hasOwnBootstrapData } from '../../../core/db/bootstrap-eligibility';
import { AccountSyncService } from '../../../core/sync/account-sync.service';

@Component({
  selector: 'app-bootstrap-panel',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    section { display: grid; gap: .75rem; margin: 1rem 0; padding: 1.5rem; border: 1px solid var(--color-border-card); border-radius: var(--radius-xl); background: var(--color-surface-card); color: var(--color-text-primary); }
    h2, p { margin: 0; } label { display: flex; align-items: start; gap: .5rem; }
    input, button { font: inherit; color: var(--color-text-primary); }
    button { min-height: 2.75rem; padding: .7rem 1rem; border: 1px solid var(--color-border-control); border-radius: var(--radius-pill); background: var(--color-surface-control); cursor: pointer; }
    button:disabled { opacity: .65; cursor: not-allowed; }
    button:focus-visible, input:focus-visible, a:focus-visible { outline: 3px solid var(--color-accent); outline-offset: 3px; }
  `],
  template: `
    @if (view(); as data) {
      <section aria-labelledby="bootstrap-title">
        <h2 id="bootstrap-title">{{ 'Bootstrap.Title' | translate }}</h2>
        @if (data.mode === 'available') {
          <p>{{ 'Bootstrap.Explanation' | translate }}</p>
          <label><input type="checkbox" [formControl]="oldTabs" /> {{ 'Import.OldTabs' | translate }}</label>
          <button type="button" [disabled]="oldTabs.invalid || busy()" (click)="begin()">{{ 'Bootstrap.Start' | translate }}</button>
        } @else if (data.mode === 'local-data') {
          <p>{{ 'Bootstrap.LocalData' | translate }}</p>
        } @else if (data.mode === 'downloading') {
          <p>{{ 'Bootstrap.Progress' | translate }}</p>
          <p role="status" aria-live="polite">{{ 'Import.SyncStatus.' + sync.status() | translate }}</p>
          @if (sync.status() === 'waiting' || sync.status() === 'error' || sync.status() === 'review') {
            <button type="button" (click)="sync.retry()">{{ 'Import.SyncRetry' | translate }}</button>
          }
        } @else if (data.mode === 'completed') {
          <p>{{ 'Bootstrap.Complete' | translate }}</p>
          <a routerLink="/home">{{ 'Bootstrap.Continue' | translate }}</a>
        } @else {
          <p>{{ 'Bootstrap.OtherAccount' | translate }}</p>
        }
        <p role="status" aria-live="polite">{{ message() | translate }}</p>
      </section>
    }
  `,
})
export class BootstrapPanel {
  private readonly account = inject(AccountService);
  readonly sync = inject(AccountSyncService);
  private readonly router = inject(Router);
  readonly oldTabs = new FormControl(false, { nonNullable: true, validators: Validators.requiredTrue });
  readonly busy = signal(false);
  readonly message = signal('');
  private previousSession = this.account.session();
  private readonly resetConfirmation = effect(() => {
    const session = this.account.session();
    if (session !== this.previousSession) { this.oldTabs.reset(); this.message.set(''); this.previousSession = session; }
  });
  private readonly data = toSignal(from(liveQuery(async () => ({
    binding: await db.accountBinding.get('binding'), states: await db.serverSyncState.toArray(), own: await hasOwnBootstrapData(),
  }))).pipe(catchError(() => of(null))), { initialValue: null });
  readonly view = computed(() => {
    const session = this.account.session(); const data = this.data();
    if (!session || !data?.binding) return null;
    const binding = data.binding;
    if (binding.userId && binding.userId !== session.user.id) return { mode: 'other-account' };
    if (binding.userId === session.user.id) {
      const state = data.states.find(item => item.userId === session.user.id && item.bootstrapOrigin === 'empty-device' && item.workspaceId === binding.workspaceId && item.installationId === binding.installationId);
      if (state?.bootstrapState === 'downloading' || state?.bootstrapState === 'completed') return { mode: state.bootstrapState };
      return null;
    }
    return { mode: data.own ? 'local-data' : 'available' };
  });
  private previousMode: string | undefined;
  private readonly navigateAfterDownload = effect(() => {
    const mode = this.view()?.mode;
    if (this.previousMode === 'downloading' && mode === 'completed') void this.router.navigateByUrl('/home');
    this.previousMode = mode;
  });
  async begin(): Promise<void> {
    if (this.busy() || this.oldTabs.invalid) return;
    this.busy.set(true); this.message.set('');
    try { await this.sync.beginBootstrap(this.oldTabs.value); }
    catch (error) {
      const code = error instanceof Error ? error.message : '';
      this.message.set(code === 'BOOTSTRAP_LOCAL_DATA' ? 'Bootstrap.LocalData' : code === 'ACCOUNT_MISMATCH' ? 'Bootstrap.OtherAccount' : 'Bootstrap.Error');
    } finally { this.busy.set(false); }
  }
}
