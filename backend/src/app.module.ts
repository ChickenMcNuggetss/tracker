import { Module } from '@nestjs/common';
import { ENVIRONMENT } from './config/tokens';
import { validateEnvironment } from './config/environment';
import { DatabaseService } from './database/database.service';
import { ScopedRepositories } from './database/scoped-repositories';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { HealthController } from './health/health.controller';
import { SyncController } from './sync/sync.controller';
import { SyncReadService } from './sync/sync-read.service';
import { SyncPushService } from './sync/sync-push.service';
import { MutationHandler } from './sync/mutation-handler';
import { SyncQuotaService } from './sync/sync-quota.service';
import { ImportService } from './imports/import.service';
import { ImportController } from './imports/import.controller';
import { SyncMetrics } from './sync/sync-metrics';

@Module({
  controllers: [HealthController, AuthController, SyncController, ImportController],
  providers: [
    { provide: ENVIRONMENT, useFactory: validateEnvironment },
    DatabaseService,
    AuthService,
    ScopedRepositories,
    SyncReadService,
    SyncPushService,
    MutationHandler,
    SyncQuotaService,
    ImportService,
    SyncMetrics,
  ],
})
export class AppModule {}
