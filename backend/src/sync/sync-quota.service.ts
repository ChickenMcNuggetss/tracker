import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { ApiException } from '../common/error-filter';
import type { Environment } from '../config/environment';
import { ENVIRONMENT } from '../config/tokens';

@Injectable()
export class SyncQuotaService {
  constructor(@Inject(ENVIRONMENT) private readonly env: Environment) {}
  assertWritesEnabled(deletionOnly = false): void {
    if (this.env.syncWritesPaused && !deletionOnly) throw new ApiException('SYNC_WRITES_PAUSED', 503);
  }
  /** Count serialized owned domain rows and durable sync metadata under the account lock. */
  async usage(manager: EntityManager, userId: string): Promise<bigint> {
    const tables = ['account_sync_state', 'period_days', 'log_entries', 'cycle_settings', 'mutation_receipts', 'imports'];
    let total = 0n;
    for (const table of tables) {
      const rows: { size: string }[] = await manager.query(`SELECT COALESCE(SUM(octet_length(row_to_json(t)::text)),0)::text AS size FROM ${table} t WHERE user_id=$1`, [userId]);
      total += BigInt(rows[0]!.size);
    }
    return total;
  }
  async assertGrowth(manager: EntityManager, userId: string, before: bigint, deletionOnly = false): Promise<void> {
    const after = await this.usage(manager, userId);
    if (!deletionOnly && after > before && after > BigInt(this.env.syncAccountBytesLimit)) throw new ApiException('SYNC_QUOTA_EXCEEDED', 409);
  }
}
