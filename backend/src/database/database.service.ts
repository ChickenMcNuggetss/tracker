import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { ENVIRONMENT } from '../config/tokens';
import type { Environment } from '../config/environment';
import { createDataSource } from './data-source';

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly source: DataSource;
  private connecting: Promise<DataSource> | undefined;

  constructor(@Inject(ENVIRONMENT) environment: Environment) {
    this.source = createDataSource(environment);
  }

  async connection(): Promise<DataSource> {
    if (this.source.isInitialized) return this.source;
    this.connecting ??= this.source.initialize().finally(() => { this.connecting = undefined; });
    return this.connecting;
  }

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    const source = await this.connection();
    return source.transaction(work);
  }

  async ready(): Promise<boolean> {
    try {
      const source = await this.connection();
      const rows: { name: string }[] = await source.query('SELECT name FROM migrations');
      const applied = new Set(rows.map((row) => row.name));
      const required = source.migrations.map((migration) => migration.name ?? migration.constructor.name);
      return required.length > 0 && required.every((name) => applied.has(name));
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.source.isInitialized) await this.source.destroy();
  }
}
