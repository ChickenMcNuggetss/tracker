import { Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { EntityManager } from 'typeorm';
import { AuthService } from '../auth/auth.service';
import { ApiException } from '../common/error-filter';
import { SyncQuotaService } from '../sync/sync-quota.service';
import type { MutationDto } from '../contracts/push.dto';
import type { HandlerResult, MutationContext } from '../sync/mutation-handler';
import { canonicalHash } from '../sync/canonical-json';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
interface ImportRow {
  id: string; installation_id: string; manifest_hash: Buffer; source_schema_version: number;
  expected_item_count: number; processed_item_count: number; accepted_item_count: number;
  conflict_item_count: number; rejected_item_count: number; excluded_item_count: number;
  status: string; completed_at: Date | null;
}
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) throw new ApiException('VALIDATION_FAILED',400);
  return value as Record<string, unknown>;
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) throw new ApiException('VALIDATION_FAILED',400);
  return value;
}
function status(row: ImportRow): unknown {
  return { id:row.id,status:row.status,expectedItemCount:row.expected_item_count,processedItemCount:row.processed_item_count,
    acceptedItemCount:row.accepted_item_count,conflictItemCount:row.conflict_item_count,rejectedItemCount:row.rejected_item_count,
    excludedItemCount:row.excluded_item_count,completedAt:row.completed_at };
}
@Injectable()
export class ImportService {
  constructor(private readonly auth: AuthService, private readonly quota: SyncQuotaService) {}
  async find(manager: EntityManager, userId: string, importId: string): Promise<ImportRow | null> {
    const rows: ImportRow[] = await manager.query('SELECT * FROM imports WHERE user_id=$1 AND id=$2', [userId,importId]);
    return rows[0] ?? null;
  }
  async prepare(manager: EntityManager, p: MutationContext, mutation: MutationDto): Promise<boolean> {
    const existing: { mutation_id: string }[] = await manager.query('SELECT mutation_id FROM mutation_receipts WHERE user_id=$1 AND mutation_id=$2', [p.userId,mutation.mutationId]);
    if (existing.length) return true;
    if (mutation.importId && mutation.resolvesMutationId) throw new ApiException('VALIDATION_FAILED',400);
    if (mutation.importId) {
      const row = await this.find(manager,p.userId,mutation.importId);
      if (!row || row.installation_id !== p.installationId) throw new ApiException('NOT_FOUND',404);
      if (row.status === 'completed' || row.processed_item_count >= row.expected_item_count) throw new ApiException('IMPORT_INCOMPLETE',409);
      const item: { mutation_id: string }[] = await manager.query('SELECT mutation_id FROM mutation_receipts WHERE user_id=$1 AND import_id=$2 AND import_item_id=$3', [p.userId,mutation.importId,mutation.importItemId]);
      if (item.length) throw new ApiException('IMPORT_ITEM_REUSED',409);
    }
    if (mutation.resolvesMutationId) {
      const rows: { import_id: string | null; kind: string; entity_id: string; outcome: string; disposition: string | null }[] = await manager.query('SELECT import_id,kind,entity_id,outcome,disposition FROM mutation_receipts WHERE user_id=$1 AND mutation_id=$2', [p.userId,mutation.resolvesMutationId]);
      const original = rows[0];
      if (!original?.import_id) throw new ApiException('NOT_FOUND',404);
      const row = await this.find(manager,p.userId,original.import_id);
      if (!row || row.installation_id !== p.installationId) throw new ApiException('NOT_FOUND',404);
      if (row.status === 'completed' || original.disposition !== null || !['conflict','rejected'].includes(original.outcome) || original.kind !== mutation.kind || original.entity_id !== mutation.entityId) throw new ApiException('INVALID_IMPORT_DISPOSITION',409);
    }
    return false;
  }
  async record(manager: EntityManager, p: MutationContext, mutation: MutationDto, result: HandlerResult, replay: boolean): Promise<void> {
    if (replay) return;
    if (mutation.importId) {
      const column = result.outcome === 'conflict' ? 'conflict_item_count' : result.outcome === 'rejected' ? 'rejected_item_count' : 'accepted_item_count';
      await manager.query(`UPDATE imports SET processed_item_count=processed_item_count+1,${column}=${column}+1,status=CASE WHEN $3 IN ('conflict','rejected') THEN 'needs_review' ELSE CASE WHEN conflict_item_count+rejected_item_count>0 THEN 'needs_review' ELSE 'running' END END,updated_at=now() WHERE user_id=$1 AND id=$2`,[p.userId,mutation.importId,result.outcome]);
    } else if (mutation.resolvesMutationId && ['applied','noop'].includes(result.outcome)) {
      const rows: { import_id: string; outcome: string }[] = await manager.query('SELECT import_id,outcome FROM mutation_receipts WHERE user_id=$1 AND mutation_id=$2', [p.userId,mutation.resolvesMutationId]);
      const original = rows[0]!;
      await manager.query("UPDATE mutation_receipts SET disposition='accepted',resolved_by_mutation_id=$3,disposed_at=now() WHERE user_id=$1 AND mutation_id=$2", [p.userId,mutation.resolvesMutationId,mutation.mutationId]);
      const column = original.outcome === 'conflict' ? 'conflict_item_count' : 'rejected_item_count';
      await manager.query(`UPDATE imports SET ${column}=${column}-1,accepted_item_count=accepted_item_count+1,status=CASE WHEN conflict_item_count+rejected_item_count=1 THEN 'running' ELSE 'needs_review' END,updated_at=now() WHERE user_id=$1 AND id=$2`,[p.userId,original.import_id]);
    }
  }
  async create(req: Request, res: Response): Promise<unknown> {
    return this.auth.withSyncSession(req,res,true,async (manager,p) => {
      const body = object(req.body,['importId','manifestHash','sourceSchemaVersion','expectedItemCount']);
      const importId = id(body.importId);
      if (typeof body.manifestHash !== 'string' || !/^[0-9a-f]{64}$/.test(body.manifestHash) ||
          !Number.isSafeInteger(body.sourceSchemaVersion) || Number(body.sourceSchemaVersion) < 1 || Number(body.sourceSchemaVersion) > 2147483647 ||
          !Number.isSafeInteger(body.expectedItemCount) || Number(body.expectedItemCount) < 0 || Number(body.expectedItemCount) > 100000) throw new ApiException('VALIDATION_FAILED',400);
      this.quota.assertWritesEnabled();
      const old = await this.find(manager,p.userId,importId);
      if (old) {
        if (old.installation_id !== p.installationId || old.manifest_hash.toString('hex') !== body.manifestHash || old.source_schema_version !== body.sourceSchemaVersion || old.expected_item_count !== body.expectedItemCount) throw new ApiException('IMPORT_ID_REUSED',409);
        return status(old);
      }
      const before = await this.quota.usage(manager,p.userId);
      const rows: ImportRow[] = await manager.query('INSERT INTO imports(user_id,id,installation_id,manifest_hash,source_schema_version,expected_item_count) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',
        [p.userId,importId,p.installationId,Buffer.from(body.manifestHash,'hex'),body.sourceSchemaVersion,body.expectedItemCount]);
      await this.quota.assertGrowth(manager,p.userId,before);
      return status(rows[0]!);
    });
  }
  async get(req: Request,res: Response,rawId: string): Promise<unknown> {
    const importId = id(rawId);
    return this.auth.withSyncSession(req,res,false,async (manager,p) => {
      const row = await this.find(manager,p.userId,importId);
      if (!row || row.installation_id !== p.installationId) throw new ApiException('NOT_FOUND',404);
      return status(row);
    });
  }
  async complete(req: Request,res: Response,rawId: string): Promise<unknown> {
    const importId = id(rawId);
    return this.auth.withSyncSession(req,res,true,async (manager,p) => {
      const body = object(req.body,['exclusions']);
      if (!Array.isArray(body.exclusions) || body.exclusions.length > 100) throw new ApiException('VALIDATION_FAILED',400);
      const exclusions = body.exclusions.map(value => {
        const item = object(value,['mutationId','reasonCode']);
        const mutationId = id(item.mutationId);
        if (typeof item.reasonCode !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(item.reasonCode)) throw new ApiException('VALIDATION_FAILED',400);
        return { mutationId, reasonCode:item.reasonCode };
      });
      if (new Set(exclusions.map(x=>x.mutationId)).size !== exclusions.length) throw new ApiException('VALIDATION_FAILED',400);
      this.quota.assertWritesEnabled();
      let row = await this.find(manager,p.userId,importId);
      if (!row || row.installation_id !== p.installationId) throw new ApiException('NOT_FOUND',404);
      const before = await this.quota.usage(manager,p.userId);
      for (const exclusion of exclusions) {
        const records: { outcome: string; disposition: string | null; disposition_reason: string | null }[] = await manager.query('SELECT outcome,disposition,disposition_reason FROM mutation_receipts WHERE user_id=$1 AND import_id=$2 AND mutation_id=$3', [p.userId,importId,exclusion.mutationId]);
        const record = records[0];
        if (!record || !['conflict','rejected'].includes(record.outcome)) throw new ApiException('INVALID_IMPORT_DISPOSITION',409);
        if (record.disposition === 'excluded' && record.disposition_reason === exclusion.reasonCode) continue;
        if (record.disposition !== null || row.status === 'completed') throw new ApiException('INVALID_IMPORT_DISPOSITION',409);
        await manager.query("UPDATE mutation_receipts SET disposition='excluded',disposition_reason=$3,disposed_at=now() WHERE user_id=$1 AND mutation_id=$2",[p.userId,exclusion.mutationId,exclusion.reasonCode]);
        const column = record.outcome === 'conflict' ? 'conflict_item_count' : 'rejected_item_count';
        await manager.query(`UPDATE imports SET ${column}=${column}-1,excluded_item_count=excluded_item_count+1,status=CASE WHEN conflict_item_count+rejected_item_count=1 THEN 'running' ELSE 'needs_review' END,updated_at=now() WHERE user_id=$1 AND id=$2`,[p.userId,importId]);
      }
      row = await this.find(manager,p.userId,importId);
      if (!row) throw new Error('Import missing');
      if (row.status !== 'completed' && row.processed_item_count === row.expected_item_count && row.conflict_item_count === 0 && row.rejected_item_count === 0) {
        const entries: { item_id: string; mutation_id: string; request_hash: Buffer }[] = await manager.query('SELECT import_item_id::text AS item_id,mutation_id::text,request_hash FROM mutation_receipts WHERE user_id=$1 AND import_id=$2 ORDER BY import_item_id', [p.userId,importId]);
        const manifest = entries.map(entry => ({ itemId:entry.item_id, mutationId:entry.mutation_id, requestHash:entry.request_hash.toString('hex') }));
        if (entries.length !== row.expected_item_count || !canonicalHash(manifest).equals(row.manifest_hash)) throw new ApiException('IMPORT_MANIFEST_MISMATCH',409);
        await manager.query("UPDATE imports SET status='completed',completed_at=now(),updated_at=now() WHERE user_id=$1 AND id=$2",[p.userId,importId]);
      } else if (row.status !== 'completed' && exclusions.length === 0) {
        throw new ApiException('IMPORT_INCOMPLETE',409);
      }
      await this.quota.assertGrowth(manager,p.userId,before);
      row = await this.find(manager,p.userId,importId);
      return status(row!);
    });
  }
}
