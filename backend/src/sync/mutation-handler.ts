import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { MutationDto } from '../contracts/push.dto';
import type { SyncItem, SyncKind } from '../contracts/sync';
import { ApiException } from '../common/error-filter';
import { canonicalHash } from './canonical-json';
import { decideMutation } from './mutation-decision';

export interface MutationContext { userId: string; installationId: string; epoch: string }
interface Row { entity_id: string; revision: string; deleted_at: Date | null; server_created_at: Date; server_updated_at: Date; payload: SyncItem['payload'] }
interface Receipt { request_hash: Buffer; outcome: 'applied' | 'noop' | 'conflict' | 'rejected'; result_revision: string | null; error_code: string | null; disposition: 'accepted' | 'excluded' | null; resolved_by_mutation_id: string | null }
export interface HandlerResult { mutationId: string; outcome: Receipt['outcome']; acceptedRevision?: string; error?: { code: string; message: string; requestId: string; retryable: false }; current?: SyncItem; importDisposition?: 'accepted' | 'excluded' | 'unresolved'; resolvedByMutationId?: string }

/** Caller holds the user and sync-state locks for the surrounding batch transaction. */
@Injectable()
export class MutationHandler {
  async apply(manager: EntityManager, context: MutationContext, mutation: MutationDto, requestId: string): Promise<HandlerResult> {
    const hash = canonicalHash({ epoch: context.epoch, installationId: context.installationId, mutation });
    const receipts: Receipt[] = await manager.query('SELECT request_hash,outcome,result_revision::text AS result_revision,error_code,disposition,resolved_by_mutation_id FROM mutation_receipts WHERE user_id=$1 AND mutation_id=$2', [context.userId, mutation.mutationId]);
    const old = receipts[0];
    if (old) {
      if (!old.request_hash.equals(hash)) throw new ApiException('IDEMPOTENCY_KEY_REUSED', 409);
      const replay = await this.result(manager, context, mutation, requestId, old.outcome, old.result_revision, old.error_code);
      if (mutation.importId && (old.outcome === 'conflict' || old.outcome === 'rejected')) {
        replay.importDisposition = old.disposition ?? 'unresolved';
        if (old.disposition === 'accepted' && old.resolved_by_mutation_id) replay.resolvedByMutationId = old.resolved_by_mutation_id;
      }
      return replay;
    }
    const current = await this.current(manager, context.userId, mutation.kind, mutation.entityId);
    const decision = decideMutation(mutation, current, mutation.importId !== undefined);
    let outcome: Receipt['outcome'];
    let revision: string | null = null;
    let code: string | null = null;
    if (decision.outcome === 'apply') {
      const [rows]: [{ current_revision: string }[], number] = await manager.query('UPDATE account_sync_state SET current_revision=current_revision+1,updated_at=now() WHERE user_id=$1 RETURNING current_revision::text AS current_revision', [context.userId]);
      revision = rows[0]!.current_revision;
      await this.write(manager, context, mutation, revision);
      outcome = 'applied';
    } else if (decision.outcome === 'noop') { outcome = 'noop'; revision = decision.revision; }
    else { outcome = decision.outcome; code = decision.code; revision = current?.revision ?? null; }
    await manager.query(`INSERT INTO mutation_receipts(user_id,mutation_id,installation_id,request_hash,kind,entity_id,operation,outcome,result_revision,error_code,import_id,import_item_id,resolves_mutation_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [context.userId,mutation.mutationId,context.installationId,hash,mutation.kind,mutation.entityId,mutation.operation,outcome,revision,code,mutation.importId ?? null,mutation.importItemId ?? null,mutation.resolvesMutationId ?? null]);
    return this.result(manager, context, mutation, requestId, outcome, revision, code);
  }

  private async result(manager: EntityManager, context: MutationContext, mutation: MutationDto, requestId: string,
    outcome: Receipt['outcome'], revision: string | null, code: string | null): Promise<HandlerResult> {
    const result: HandlerResult = { mutationId: mutation.mutationId, outcome };
    if ((outcome === 'applied' || outcome === 'noop') && revision) result.acceptedRevision = revision;
    if (code) result.error = { code, message: 'The change requires review.', requestId, retryable: false };
    if (outcome === 'conflict') {
      const current = await this.current(manager, context.userId, mutation.kind, mutation.entityId);
      if (current) result.current = current;
    }
    return result;
  }

  private async current(manager: EntityManager, userId: string, kind: SyncKind, entityId: string): Promise<SyncItem | null> {
    const select = kind === 'periodDay'
      ? `SELECT to_char(date_key,'YYYY-MM-DD') entity_id,revision::text,deleted_at,server_created_at,server_updated_at, CASE WHEN deleted_at IS NULL THEN jsonb_build_object('dateKey',to_char(date_key,'YYYY-MM-DD'),'clientCreatedAt',client_created_at,'clientUpdatedAt',client_updated_at) END payload FROM period_days WHERE user_id=$1 AND date_key=$2`
      : kind === 'logEntry'
      ? `SELECT to_char(date_key,'YYYY-MM-DD') entity_id,revision::text,deleted_at,server_created_at,server_updated_at, CASE WHEN deleted_at IS NULL THEN jsonb_build_object('dateKey',to_char(date_key,'YYYY-MM-DD'),'flowIntensity',flow_intensity,'symptoms',symptoms,'mood',mood,'sexualActivity',sexual_activity,'vaginalDischarge',vaginal_discharge,'notes',notes,'clientCreatedAt',client_created_at,'clientUpdatedAt',client_updated_at) END payload FROM log_entries WHERE user_id=$1 AND date_key=$2`
      : `SELECT entity_id,revision::text,deleted_at,server_created_at,server_updated_at, CASE WHEN deleted_at IS NULL THEN jsonb_build_object('id',entity_id,'cycleLength',cycle_length,'periodLength',period_length,'clientUpdatedAt',client_updated_at) END payload FROM cycle_settings WHERE user_id=$1 AND entity_id=$2`;
    const rows: Row[] = await manager.query(select, [userId, entityId]);
    const row = rows[0];
    if (!row) return null;
    return { kind, entityId: row.entity_id, revision: row.revision, deletedAt: row.deleted_at?.toISOString() ?? null,
      serverCreatedAt: row.server_created_at.toISOString(), serverUpdatedAt: row.server_updated_at.toISOString(), payload: row.payload } as SyncItem;
  }

  private async write(manager: EntityManager, c: MutationContext, m: MutationDto, revision: string): Promise<void> {
    const deleted = m.operation === 'delete';
    const p = (m.payload ?? {}) as Record<string, unknown>;
    if (m.kind === 'periodDay') {
      await manager.query(`INSERT INTO period_days(user_id,date_key,revision,last_device_id,deleted_at,client_created_at,client_updated_at)
        VALUES($1,$2,$3,$4,CASE WHEN $5 THEN now() ELSE NULL END,$6,$7)
        ON CONFLICT(user_id,date_key) DO UPDATE SET revision=$3,last_device_id=$4,deleted_at=EXCLUDED.deleted_at,client_created_at=$6,client_updated_at=$7,server_updated_at=now()`,
        [c.userId,m.entityId,revision,c.installationId,deleted,deleted ? null : p.clientCreatedAt ?? null,deleted ? null : p.clientUpdatedAt ?? null]);
    } else if (m.kind === 'cycleSettings') {
      await manager.query(`INSERT INTO cycle_settings(user_id,entity_id,revision,last_device_id,deleted_at,cycle_length,period_length,client_updated_at)
        VALUES($1,$2,$3,$4,CASE WHEN $5 THEN now() ELSE NULL END,$6,$7,$8)
        ON CONFLICT(user_id) DO UPDATE SET revision=$3,last_device_id=$4,deleted_at=EXCLUDED.deleted_at,cycle_length=$6,period_length=$7,client_updated_at=$8,server_updated_at=now()`,
        [c.userId,m.entityId,revision,c.installationId,deleted,deleted ? null : p.cycleLength,deleted ? null : p.periodLength,deleted ? null : p.clientUpdatedAt ?? null]);
    } else {
      await manager.query(`INSERT INTO log_entries(user_id,date_key,revision,last_device_id,deleted_at,flow_intensity,symptoms,mood,sexual_activity,vaginal_discharge,notes,client_created_at,client_updated_at)
        VALUES($1,$2,$3,$4,CASE WHEN $5 THEN now() ELSE NULL END,$6,$7,$8,$9,$10,$11,$12,$13)
        ON CONFLICT(user_id,date_key) DO UPDATE SET revision=$3,last_device_id=$4,deleted_at=EXCLUDED.deleted_at,flow_intensity=$6,symptoms=$7,mood=$8,sexual_activity=$9,vaginal_discharge=$10,notes=$11,client_created_at=$12,client_updated_at=$13,server_updated_at=now()`,
        [c.userId,m.entityId,revision,c.installationId,deleted,deleted ? null : p.flowIntensity,deleted ? null : p.symptoms,deleted ? null : p.mood,deleted ? null : p.sexualActivity,deleted ? null : p.vaginalDischarge,deleted ? null : p.notes,deleted ? null : p.clientCreatedAt ?? null,deleted ? null : p.clientUpdatedAt ?? null]);
    }
  }
}
