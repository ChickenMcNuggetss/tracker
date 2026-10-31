import { DataSource, type DataSourceOptions } from 'typeorm';
import { validateEnvironment, type Environment } from '../config/environment';
import { InitialSchema1761667200000 } from './migrations/1761667200000-InitialSchema';
import { StrengthenPayloadAndImportChecks1761667200002 } from './migrations/1761667200002-StrengthenPayloadAndImportChecks';
import { ImmutableImportAndReceipts1761667200001 } from './migrations/1761667200001-ImmutableImportAndReceipts';

export function createDataSource(environment: Environment): DataSource {
  const options: DataSourceOptions = {
    type: 'postgres',
    url: environment.databaseUrl,
    poolSize: environment.databasePoolMax,
    extra: { connectionTimeoutMillis: 2000, statement_timeout: 2000 },
    ssl: environment.nodeEnv === 'production' ? { rejectUnauthorized: true } : false,
    entities: [],
    migrations: [InitialSchema1761667200000, ImmutableImportAndReceipts1761667200001, StrengthenPayloadAndImportChecks1761667200002],
    migrationsTableName: 'migrations',
    migrationsRun: false,
    synchronize: false,
    logging: false,
  };
  return new DataSource(options);
}

// TypeORM CLI entry point. Validation occurs before opening a connection.
export default createDataSource(validateEnvironment());
