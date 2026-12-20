import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, viewChild, viewChildren } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslatePipe } from '@ngx-translate/core';
import { liveQuery } from 'dexie';
import { catchError, from, of } from 'rxjs';
import { AccountService } from '../../../../core/account/account.service';
import { db, type ServerConflictRecord } from '../../../../core/db/tracker-db';
import { ConflictResolutionService } from '../../../../core/sync/conflict-resolution.service';

type Field = { label: string; values: string[]; translate: boolean };
export function displayFields(value: unknown): Field[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const row = value as Record<string, unknown>;
  const fields: Array<[string, string, boolean]> = [['dateKey', 'Date', false], ['cycleLength', 'CycleLength', false],
    ['periodLength', 'PeriodLength', false], ['flowIntensity', 'FlowIntensity', true], ['symptoms', 'Symptoms', true],
    ['mood', 'Mood', true], ['sexualActivity', 'SexualActivity', true], ['vaginalDischarge', 'VaginalDischarge', true], ['notes', 'Notes', false]];
  return fields.filter(([key]) => Object.hasOwn(row, key)).map(([key, label, translate]) => {
    const raw = row[key];
    const values = Array.isArray(raw) ? raw : [raw];
    return { label, translate, values: values.map(item => typeof item === 'boolean' ? (item ? 'Yes' : 'No') :
      translate && typeof item === 'string' ? item.charAt(0).toUpperCase() + item.slice(1) : String(item ?? '')) };
  });
}

@Component({
  selector: 'app-conflict-panel', imports: [TranslatePipe], changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './conflict-panel.html', styleUrl: './conflict-panel.scss',
})
export class ConflictPanel {
  private readonly account = inject(AccountService);
  private readonly resolution = inject(ConflictResolutionService);
  private readonly injector = inject(Injector);
  private readonly headings = viewChildren<ElementRef<HTMLElement>>('conflictHeading');
  private readonly status = viewChild<ElementRef<HTMLElement>>('conflictStatus');
  private readonly focusAfterResolution = signal<{ id: string; index: number } | null>(null);
  readonly busy = signal(false);
  readonly message = signal('');
  private readonly data = toSignal(from(liveQuery(async () => ({ binding: await db.accountBinding.get('binding'),
    conflicts: await db.serverConflicts.toArray(), outbox: await db.serverOutbox.toArray() })))
    .pipe(catchError(() => { this.message.set('Conflict.StorageError'); return of(null); })), { initialValue: null });
  readonly conflicts = computed(() => {
    const data = this.data(); const session = this.account.session();
    if (!data || !session || !data.binding || data.binding.userId !== session.user.id || data.binding.pendingLogout ||
      data.binding.installationId !== session.session.installationId || data.binding.transportMode !== 'https') return [];
    const conflicts = data.conflicts.filter(conflict => conflict.userId === session.user.id && conflict.workspaceId === data.binding!.workspaceId &&
      conflict.status === 'unresolved' && data.outbox.some(row => row.mutationId === conflict.mutationId && row.importId === null))
      .filter(conflict => !data.conflicts.some(other => other.userId === conflict.userId && other.workspaceId === conflict.workspaceId &&
        other.kind === conflict.kind && other.entityId === conflict.entityId && other.status === 'unresolved' &&
        /^\d+$/.test(other.serverRevision) && /^\d+$/.test(conflict.serverRevision) && BigInt(other.serverRevision) > BigInt(conflict.serverRevision)));
    return conflicts
      .map(conflict => ({ conflict, local: displayFields(conflict.localCandidate), server: displayFields(conflict.serverCandidate) }));
  });
  private readonly restoreFocus = effect(() => {
    const target = this.focusAfterResolution();
    if (!target || this.conflicts().some(item => item.conflict.conflictId === target.id)) return;
    this.focusAfterResolution.set(null);
    afterNextRender(() => {
      const headings = this.headings();
      (headings[Math.min(target.index, headings.length - 1)]?.nativeElement ?? this.status()?.nativeElement)?.focus();
    }, { injector: this.injector });
  });
  async choose(conflict: ServerConflictRecord, choice: 'local' | 'server'): Promise<void> {
    if (this.busy()) return;
    const index = this.conflicts().findIndex(item => item.conflict.conflictId === conflict.conflictId);
    this.busy.set(true); this.message.set('');
    try { await this.resolution.resolve(structuredClone(conflict), choice); this.message.set('Conflict.Saved'); this.focusAfterResolution.set({ id: conflict.conflictId, index: Math.max(0, index) }); }
    catch (error) { this.message.set(error instanceof Error && error.message === 'CONFLICT_CHANGED' ? 'Conflict.Changed' : 'Conflict.Error'); }
    finally { this.busy.set(false); }
  }
}
