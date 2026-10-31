import { Module } from '@nestjs/common';
import { ENVIRONMENT } from './config/tokens';
import { validateEnvironment } from './config/environment';
import { DatabaseService } from './database/database.service';
import { ScopedRepositories } from './database/scoped-repositories';
import { HealthController } from './health/health.controller';

@Module({
  controllers: [HealthController],
  providers: [
    { provide: ENVIRONMENT, useFactory: validateEnvironment },
    DatabaseService,
    ScopedRepositories,
  ],
})
export class AppModule {}
