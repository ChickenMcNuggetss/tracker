require('reflect-metadata');
const assert = require('node:assert/strict');
const { DatabaseService } = require('../dist/database/database.service');
const { validateEnvironment } = require('../dist/config/environment');

async function run() {
  const database = new DatabaseService(validateEnvironment({ NODE_ENV: 'test' }));
  const migrations = [
    { name: 'InitialSchema1761667200000' },
    { name: 'ImmutableImportAndReceipts1761667200001' },
    { name: 'StrengthenPayloadAndImportChecks1761667200002' },
  ];
  let applied = migrations.map(({ name }) => ({ name }));
  let unavailable = false;
  database.source = {
    isInitialized: true,
    migrations,
    async query() {
      if (unavailable) throw new Error('Database unavailable');
      return applied;
    },
  };

  assert.equal(await database.ready(), true);
  applied = applied.slice(0, 2);
  assert.equal(await database.ready(), false, 'the constraint migration is required');
  applied = migrations.map(({ name }) => ({ name }));
  migrations.push({ name: 'FutureMigration1761667200003' });
  assert.equal(await database.ready(), false, 'newly registered migrations are required');
  applied.push({ name: 'FutureMigration1761667200003' });
  assert.equal(await database.ready(), true);
  unavailable = true;
  assert.equal(await database.ready(), false, 'database errors fail readiness closed');
  process.stdout.write('Readiness migration and availability checks passed.\n');
}

void run();
