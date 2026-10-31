import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AccountScope } from './account-scope';

export interface AccountSyncStateRow {
  user_id: string;
  epoch: string;
  current_revision: string; // pg bigint must remain a decimal string.
}

@Injectable()
export class ScopedRepositories {
  async lockSyncState(manager: EntityManager, scope: AccountScope): Promise<AccountSyncStateRow> {
    const rows: AccountSyncStateRow[] = await manager.query(
      'SELECT user_id, epoch, current_revision::text AS current_revision FROM account_sync_state WHERE user_id = $1 FOR UPDATE',
      [scope.userId],
    );
    if (!rows[0]) throw new Error('Account sync state is missing');
    return rows[0];
  }

  async allocateRevision(manager: EntityManager, scope: AccountScope): Promise<string> {
    // Caller holds this row lock for the whole mutation/receipt transaction.
    const [rows]: [{ current_revision: string }[], number] = await manager.query(
      `UPDATE account_sync_state SET current_revision = current_revision + 1,
       updated_at = now() WHERE user_id = $1 RETURNING current_revision::text AS current_revision`,
      [scope.userId],
    );
    if (!rows[0]) throw new Error('Account sync state is missing');
    return rows[0].current_revision;
  }

  async findPeriodDay(manager: EntityManager, scope: AccountScope, dateKey: string): Promise<Record<string, unknown> | null> {
    const rows: Record<string, unknown>[] = await manager.query(
      'SELECT * FROM period_days WHERE user_id = $1 AND date_key = $2', [scope.userId, dateKey],
    );
    return rows[0] ?? null;
  }

  async findLogEntry(manager: EntityManager, scope: AccountScope, dateKey: string): Promise<Record<string, unknown> | null> {
    const rows: Record<string, unknown>[] = await manager.query(
      'SELECT * FROM log_entries WHERE user_id = $1 AND date_key = $2', [scope.userId, dateKey],
    );
    return rows[0] ?? null;
  }

  async findCycleSettings(manager: EntityManager, scope: AccountScope): Promise<Record<string, unknown> | null> {
    const rows: Record<string, unknown>[] = await manager.query(
      'SELECT * FROM cycle_settings WHERE user_id = $1', [scope.userId],
    );
    return rows[0] ?? null;
  }

  async findReceipt(manager: EntityManager, scope: AccountScope, mutationId: string): Promise<Record<string, unknown> | null> {
    const rows: Record<string, unknown>[] = await manager.query(
      'SELECT * FROM mutation_receipts WHERE user_id = $1 AND mutation_id = $2', [scope.userId, mutationId],
    );
    return rows[0] ?? null;
  }

  async findImport(manager: EntityManager, scope: AccountScope, importId: string): Promise<Record<string, unknown> | null> {
    const rows: Record<string, unknown>[] = await manager.query(
      'SELECT * FROM imports WHERE user_id = $1 AND id = $2', [scope.userId, importId],
    );
    return rows[0] ?? null;
  }
}
