import { Inject, Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { EntityManager } from 'typeorm';
import { AuthService } from '../auth/auth.service';
import { ApiException } from '../common/error-filter';
import type { Environment } from '../config/environment';
import { ENVIRONMENT } from '../config/tokens';
import { CursorEpochError, CursorInvalidError, CursorSigner } from './cursor';

interface Row { kind: string; entity_id: string; revision: string; deleted_at: Date | null; server_created_at: Date; server_updated_at: Date; payload: unknown }
interface Principal { userId: string; installationId: string; epoch: string; currentRevision: string }

@Injectable()
export class SyncReadService {
  private readonly signer: CursorSigner;
  constructor(private readonly auth: AuthService, @Inject(ENVIRONMENT) private readonly env: Environment) {
    // The service is constructed even when routes are disabled; signing is available only when enabled.
    this.signer = new CursorSigner(env.syncApiEnabled ? env.cursorSigningSecret : 'disabled-sync-placeholder-key-0000');
  }
  state(req: Request, res: Response): Promise<unknown> {
    return this.auth.withSyncSession(req, res, false, async (_manager, principal) => ({
      protocolVersion: 1, schemaVersion: 1, epoch: principal.epoch, currentRevision: principal.currentRevision,
      limits: { maxMutations: this.env.syncMaxMutations, maxRequestBytes: this.env.syncMaxRequestBytes,
        maxPageItems: this.env.syncMaxPageItems, maxPullResponseBytes: this.env.syncMaxPullResponseBytes,
        maxPushResponseBytes: this.env.syncMaxPushResponseBytes },
    }));
  }
  pull(req: Request, res: Response): Promise<unknown> {
    if (req.header('x-sync-protocol-version') !== '1' || req.header('x-sync-schema-version') !== '1') {
      throw new ApiException('CLIENT_UPGRADE_REQUIRED', 426);
    }
    if (Object.keys(req.query).some(key => key !== 'cursor' && key !== 'limit')) throw new ApiException('VALIDATION_FAILED', 400);
    const { cursor, limit: rawLimit } = req.query;
    if ((cursor !== undefined && typeof cursor !== 'string') ||
      (rawLimit !== undefined && (typeof rawLimit !== 'string' || !/^[1-9]\d{0,2}$/.test(rawLimit) || Number(rawLimit) > this.env.syncMaxPageItems))) {
      throw new ApiException('CURSOR_INVALID', 400);
    }
    const limit = rawLimit === undefined ? this.env.syncMaxPageItems : Number(rawLimit);
    return this.auth.withSyncSession(req, res, false, (manager, principal) => this.page(manager, principal, cursor as string | undefined, limit));
  }
  private async page(manager: EntityManager, p: Principal, token: string | undefined, limit: number): Promise<unknown> {
    let after = '0', through = p.currentRevision;
    if (token !== undefined) {
      try {
        const cursor = this.signer.verify(token, p.userId, p.epoch, p.currentRevision);
        after = cursor.after; through = cursor.complete ? p.currentRevision : cursor.through;
      } catch (error) {
        if (error instanceof CursorEpochError) throw new ApiException('SYNC_EPOCH_CHANGED', 409);
        if (error instanceof CursorInvalidError) throw new ApiException('CURSOR_INVALID', 400);
        throw error;
      }
    }
    const rows: Row[] = await manager.query(`
      SELECT * FROM (
        SELECT 'periodDay' AS kind,to_char(date_key,'YYYY-MM-DD') AS entity_id,revision,deleted_at,server_created_at,server_updated_at,
          CASE WHEN deleted_at IS NOT NULL THEN NULL ELSE jsonb_build_object('dateKey',to_char(date_key,'YYYY-MM-DD'),'clientCreatedAt',client_created_at,'clientUpdatedAt',client_updated_at) END AS payload FROM period_days WHERE user_id=$1
        UNION ALL
        SELECT 'logEntry',to_char(date_key,'YYYY-MM-DD'),revision,deleted_at,server_created_at,server_updated_at,
          CASE WHEN deleted_at IS NOT NULL THEN NULL ELSE jsonb_build_object('dateKey',to_char(date_key,'YYYY-MM-DD'),'flowIntensity',flow_intensity,'symptoms',symptoms,'mood',mood,'sexualActivity',sexual_activity,'vaginalDischarge',vaginal_discharge,'notes',notes,'clientCreatedAt',client_created_at,'clientUpdatedAt',client_updated_at) END FROM log_entries WHERE user_id=$1
        UNION ALL
        SELECT 'cycleSettings',entity_id,revision,deleted_at,server_created_at,server_updated_at,
          CASE WHEN deleted_at IS NOT NULL THEN NULL ELSE jsonb_build_object('id',entity_id,'cycleLength',cycle_length,'periodLength',period_length,'clientUpdatedAt',client_updated_at) END FROM cycle_settings WHERE user_id=$1
      ) AS items WHERE revision > $2::bigint AND revision <= $3::bigint ORDER BY revision ASC LIMIT $4`, [p.userId, after, through, limit + 1]);
    const items: Array<Record<string, unknown>> = [];
    const response = (afterRevision: string, hasMore: boolean) => ({
      protocolVersion: 1, schemaVersion: 1, epoch: p.epoch, throughRevision: through,
      serverHeadRevision: p.currentRevision, items,
      nextCursor: this.signer.sign({ version: 1, userId: p.userId, epoch: p.epoch, after: afterRevision, through, complete: !hasMore }), hasMore,
    });
    for (const row of rows.slice(0, limit)) {
      const item = { kind: row.kind, entityId: row.entity_id, revision: String(row.revision), deletedAt: row.deleted_at,
        serverCreatedAt: row.server_created_at, serverUpdatedAt: row.server_updated_at, payload: row.payload };
      items.push(item);
      const hasMore = rows.length > items.length;
      const nextAfter = hasMore ? String(item.revision) : through;
      if (Buffer.byteLength(JSON.stringify(response(nextAfter, hasMore)), 'utf8') > this.env.syncMaxPullResponseBytes) {
        items.pop();
        if (!items.length) throw new Error('A sync item exceeds the pull response limit');
        break;
      }
    }
    const hasMore = rows.length > items.length;
    const nextAfter = hasMore ? String(items.at(-1)!.revision) : through;
    return response(nextAfter, hasMore);
  }
}
