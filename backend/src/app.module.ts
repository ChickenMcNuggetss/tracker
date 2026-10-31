import { Module } from '@nestjs/common';
import { ENVIRONMENT } from './config/tokens';
import { validateEnvironment } from './config/environment';
import { DatabaseService } from './database/database.service';
import { ScopedRepositories } from './database/scoped-repositories';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { HealthController } from './health/health.controller';

@Module({
  controllers: [HealthController, AuthController],
  providers: [
    { provide: ENVIRONMENT, useFactory: validateEnvironment },
    DatabaseService,
    AuthService,
    ScopedRepositories,
  ],
})
export class AppModule {}
