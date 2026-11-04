import { Inject, Injectable } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { Request, Response } from 'express';
import { AuthService } from '../auth/auth.service';
import { ApiException } from '../common/error-filter';
import { ENVIRONMENT } from '../config/tokens';
import type { Environment } from '../config/environment';
import { PushEnvelopeDto } from '../contracts/push.dto';
import { MutationHandler, type HandlerResult } from './mutation-handler';
import { SyncQuotaService } from './sync-quota.service';
import { ImportService } from '../imports/import.service';

@Injectable()
export class SyncPushService {
  constructor(private readonly auth: AuthService, private readonly handler: MutationHandler, private readonly quota: SyncQuotaService, private readonly imports: ImportService,
    @Inject(ENVIRONMENT) private readonly env: Environment) {}

  async push(req: Request, res: Response): Promise<unknown> {
    // Authentication and CSRF are checked before interpreting account data or performing writes.
    return this.auth.withSyncSession(req, res, true, async (manager, principal) => {
      const body: unknown = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiException('VALIDATION_FAILED', 400);
      const envelope = body as PushEnvelopeDto;
      if (envelope.protocolVersion !== 1 || envelope.schemaVersion !== 1) throw new ApiException('CLIENT_UPGRADE_REQUIRED', 426);
      const validation = validateSync(plainToInstance(PushEnvelopeDto, body), { whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
      if (validation.length || envelope.mutations.length > this.env.syncMaxMutations) throw new ApiException('VALIDATION_FAILED', 400);
      if (envelope.installationId !== principal.installationId) throw new ApiException('FORBIDDEN', 403);
      if (envelope.epoch !== principal.epoch) throw new ApiException('SYNC_EPOCH_CHANGED', 409);
      this.quota.assertWritesEnabled(envelope.mutations.length > 0 && envelope.mutations.every(m => m.operation === 'delete' && m.importId === undefined && m.resolvesMutationId === undefined));
      const before = await this.quota.usage(manager, principal.userId);
      const results: HandlerResult[] = [];
      for (const mutation of envelope.mutations) {
        const replay = await this.imports.prepare(manager, principal, mutation);
        const result = await this.handler.apply(manager, principal, mutation, envelope.requestId);
        await this.imports.record(manager, principal, mutation, result, replay);
        results.push(result);
      }
      await this.quota.assertGrowth(manager, principal.userId, before, envelope.mutations.length > 0 && envelope.mutations.every(m => m.operation === 'delete' && m.importId === undefined && m.resolvesMutationId === undefined) && results.every(r => r.outcome === 'applied'));
      const states: { current_revision: string }[] = await manager.query('SELECT current_revision::text AS current_revision FROM account_sync_state WHERE user_id=$1', [principal.userId]);
      const response = { requestId: envelope.requestId, epoch: principal.epoch, currentRevision: states[0]!.current_revision, results };
      if (Buffer.byteLength(JSON.stringify(response), 'utf8') > this.env.syncMaxPushResponseBytes) throw new ApiException('PUSH_RESPONSE_TOO_LARGE', 413);
      return response;
    });
  }
}
