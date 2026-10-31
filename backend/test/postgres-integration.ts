import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createDataSource } from '../src/database/data-source';
import { validateEnvironment } from '../src/config/environment';
import { AccountScope } from '../src/database/account-scope';
import { ScopedRepositories } from '../src/database/scoped-repositories';

const environment = validateEnvironment();
if (environment.nodeEnv !== 'test' || !environment.databaseUrl) {
  throw new Error('A dedicated test DATABASE_URL and NODE_ENV=test are required');
}
const source = createDataSource(environment);
const repository = new ScopedRepositories();

async function expectSqlState(run: () => Promise<unknown>, state: string, query: (sql: string) => Promise<unknown>): Promise<void> {
  await query('SAVEPOINT expected_failure');
  try {
    await run();
    assert.fail(`Expected SQLSTATE ${state}`);
  } catch (error) {
    assert.equal((error as { driverError?: { code?: string } }).driverError?.code, state);
  } finally {
    await query('ROLLBACK TO SAVEPOINT expected_failure');
    await query('RELEASE SAVEPOINT expected_failure');
  }
}

async function run(): Promise<void> {
  assert.equal(source.options.synchronize, false);
  await source.initialize();
  try {
    await source.runMigrations();
    const runner = source.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    const userA = randomUUID();
    const userB = randomUUID();
    const deviceA = randomUUID();
    const deviceB = randomUUID();
    const dateKey = '2024-02-29';
    try {
      const query = (sql: string, parameters?: unknown[]) => runner.query(sql, parameters);
      await query('INSERT INTO users (id,email,normalized_email,password_hash) VALUES ($1,$2,$3,$4),($5,$6,$7,$8)',
        [userA, 'a@example.test', 'a@example.test', 'synthetic-hash', userB, 'b@example.test', 'b@example.test', 'synthetic-hash']);
      await query('INSERT INTO devices (user_id,installation_id,label) VALUES ($1,$2,$3),($4,$5,$6)',
        [userA, deviceA, 'Device A', userB, deviceB, 'Device B']);
      await query('INSERT INTO account_sync_state (user_id,epoch) VALUES ($1,$2),($3,$4)',
        [userA, randomUUID(), userB, randomUUID()]);
      const scopeA = AccountScope.fromAuthenticatedSession(userA);
      const scopeB = AccountScope.fromAuthenticatedSession(userB);
      await repository.lockSyncState(runner.manager, scopeA);
      const firstRevision = await repository.allocateRevision(runner.manager, scopeA);
      assert.equal(firstRevision, '1');
      await query('INSERT INTO period_days (user_id,date_key,revision,last_device_id) VALUES ($1,$2,$3,$4)',
        [userA, dateKey, firstRevision, deviceA]);
      assert.ok(await repository.findPeriodDay(runner.manager, scopeA, dateKey));
      assert.equal(await repository.findPeriodDay(runner.manager, scopeB, dateKey), null);
      await expectSqlState(() => query('INSERT INTO period_days (user_id,date_key,revision,last_device_id) VALUES ($1,$2,2,$3)',
        [userA, dateKey, deviceA]), '23505', query);
      await expectSqlState(() => query('INSERT INTO period_days (user_id,date_key,revision,last_device_id) VALUES ($1,$2,1,$3)',
        [userB, '2024-03-01', deviceA]), '23503', query);
      // Same calendar key is valid for another account.
      await query('INSERT INTO period_days (user_id,date_key,revision,last_device_id) VALUES ($1,$2,1,$3)',
        [userB, dateKey, deviceB]);
      const settingsRevision = await repository.allocateRevision(runner.manager, scopeA);
      await query('INSERT INTO cycle_settings (user_id,cycle_length,period_length,revision,last_device_id) VALUES ($1,28,5,$2,$3)',
        [userA, settingsRevision, deviceA]);
      await expectSqlState(() => query('INSERT INTO cycle_settings (user_id,cycle_length,period_length,revision,last_device_id) VALUES ($1,30,5,3,$2)',
        [userA, deviceA]), '23505', query);
      await expectSqlState(() => query('INSERT INTO log_entries (user_id,date_key,revision,last_device_id,flow_intensity,symptoms,mood,sexual_activity,vaginal_discharge,notes) VALUES ($1,$2,3,$3,$4,$5,$6,false,false,$7)',
        [userA, dateKey, deviceA, 'light', ['cramps', 'cramps'], 'calm', '']), '23514', query);
      for (const [flow, mood] of [[null, 'calm'], ['light', null]] as const) {
        await expectSqlState(() => query('INSERT INTO log_entries (user_id,date_key,revision,last_device_id,flow_intensity,symptoms,mood,sexual_activity,vaginal_discharge,notes) VALUES ($1,$2,3,$3,$4,$5,$6,false,false,$7)',
          [userA, dateKey, deviceA, flow, [], mood, '']), '23514', query);
      }
      const logRevision = await repository.allocateRevision(runner.manager, scopeA);
      await query('INSERT INTO log_entries (user_id,date_key,revision,last_device_id,flow_intensity,symptoms,mood,sexual_activity,vaginal_discharge,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,false,false,$8)',
        [userA, dateKey, logRevision, deviceA, 'light', ['cramps'], 'calm', '']);
      await expectSqlState(() => query('INSERT INTO log_entries (user_id,date_key,revision,last_device_id,flow_intensity,symptoms,mood,sexual_activity,vaginal_discharge,notes) VALUES ($1,$2,4,$3,$4,$5,$6,false,false,$7)',
        [userA, dateKey, deviceA, 'light', [], 'calm', '']), '23505', query);
      const secondRevision = await repository.allocateRevision(runner.manager, scopeA);
      assert.equal(secondRevision, '4');
      await query('UPDATE period_days SET revision = $1 WHERE user_id = $2 AND date_key = $3 AND revision = $4',
        [secondRevision, userA, dateKey, firstRevision]);
      const stale: [unknown[], number] = await query('UPDATE period_days SET revision = 99 WHERE user_id = $1 AND date_key = $2 AND revision = 1 RETURNING revision', [userA, dateKey]);
      assert.equal(stale[1], 0);
      const thirdRevision = await repository.allocateRevision(runner.manager, scopeA);
      await query('UPDATE period_days SET revision = $1, deleted_at = now(), client_created_at = NULL, client_updated_at = NULL WHERE user_id = $2 AND date_key = $3 AND revision = $4',
        [thirdRevision, userA, dateKey, secondRevision]);
      const staleRestore: [unknown[], number] = await query('UPDATE period_days SET deleted_at = NULL WHERE user_id = $1 AND date_key = $2 AND revision = $3 RETURNING revision',
        [userA, dateKey, secondRevision]);
      assert.equal(staleRestore[1], 0);
      await expectSqlState(() => query('INSERT INTO period_days (user_id,date_key,revision,last_device_id) VALUES ($1,$2,4,$3)',
        [userA, dateKey, deviceA]), '23505', query);

      const importId = randomUUID();
      const itemId = randomUUID();
      const originalMutation = randomUUID();
      const resolutionMutation = randomUUID();
      await query('INSERT INTO imports (user_id,id,installation_id,manifest_hash,source_schema_version,expected_item_count) VALUES ($1,$2,$3,$4,4,1)',
        [userA, importId, deviceA, randomBytes(32)]);
      await expectSqlState(() => query('UPDATE imports SET manifest_hash=$1 WHERE user_id=$2 AND id=$3',
        [randomBytes(32), userA, importId]), '23514', query);
      await query(`INSERT INTO mutation_receipts
        (user_id,mutation_id,installation_id,request_hash,kind,entity_id,operation,outcome,import_id,import_item_id)
        VALUES ($1,$2,$3,$4,'periodDay',$5,'create','conflict',$6,$7)`,
      [userA, originalMutation, deviceA, randomBytes(32), dateKey, importId, itemId]);
      await expectSqlState(() => query('UPDATE mutation_receipts SET request_hash=$1 WHERE user_id=$2 AND mutation_id=$3',
        [randomBytes(32), userA, originalMutation]), '23514', query);
      await expectSqlState(() => query(`INSERT INTO mutation_receipts
        (user_id,mutation_id,installation_id,request_hash,kind,entity_id,operation,outcome,import_id,import_item_id)
        VALUES ($1,$2,$3,$4,'periodDay',$5,'create','rejected',$6,$7)`,
      [userA, randomUUID(), deviceA, randomBytes(32), dateKey, importId, itemId]), '23505', query);
      await expectSqlState(() => query(`INSERT INTO mutation_receipts
        (user_id,mutation_id,installation_id,request_hash,kind,entity_id,operation,outcome,resolves_mutation_id)
        VALUES ($1,$2,$3,$4,'periodDay',$5,'restore','applied',$6)`,
      [userB, randomUUID(), deviceB, randomBytes(32), dateKey, originalMutation]), '23503', query);
      await query(`INSERT INTO mutation_receipts
        (user_id,mutation_id,installation_id,request_hash,kind,entity_id,operation,outcome,resolves_mutation_id)
        VALUES ($1,$2,$3,$4,'periodDay',$5,'restore','applied',$6)`,
      [userA, resolutionMutation, deviceA, randomBytes(32), dateKey, originalMutation]);
      await query('UPDATE mutation_receipts SET resolved_by_mutation_id=$1, disposition=$2, disposed_at=now() WHERE user_id=$3 AND mutation_id=$4',
        [resolutionMutation, 'accepted', userA, originalMutation]);
      await expectSqlState(() => query('UPDATE mutation_receipts SET disposition=$1 WHERE user_id=$2 AND mutation_id=$3',
        ['excluded', userA, originalMutation]), '23514', query);
      for (const field of ['conflict_item_count', 'rejected_item_count']) {
        await expectSqlState(() => query(`UPDATE imports SET processed_item_count=1, ${field}=1,
          status='completed', completed_at=now() WHERE user_id=$1 AND id=$2`, [userA, importId]), '23514', query);
      }
      await query(`UPDATE imports SET processed_item_count=1, accepted_item_count=1,
        status='completed', completed_at=now() WHERE user_id=$1 AND id=$2`, [userA, importId]);
      await expectSqlState(() => query(`UPDATE imports SET accepted_item_count=2 WHERE user_id=$1 AND id=$2`,
        [userA, importId]), '23514', query);
      assert.ok(await repository.findImport(runner.manager, scopeA, importId));
      assert.equal(await repository.findImport(runner.manager, scopeB, importId), null);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
    const remaining: { count: string }[] = await source.query('SELECT count(*)::text AS count FROM users WHERE id IN ($1,$2)', [userA, userB]);
    assert.equal(remaining[0]?.count, '0');
    process.stdout.write('PostgreSQL migration, account scope, key, revision, tombstone, import, and rollback checks passed.\n');
  } finally {
    await source.destroy();
  }
}

void run();
