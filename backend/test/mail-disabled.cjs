require('reflect-metadata');
const assert = require('node:assert/strict');
const { AuthService } = require('../dist/auth/auth.service');
const { validateEnvironment } = require('../dist/config/environment');

async function run() {
  const environment = validateEnvironment({ NODE_ENV: 'test', MAIL_TRANSPORT: 'disabled' });
  const database = {
    connection() { throw new Error('Disabled reset accessed the database'); },
    transaction() { throw new Error('Disabled reset started a transaction'); },
  };
  const auth = new AuthService(environment, database);
  for (const operation of [auth.requestReset.bind(auth), auth.confirmReset.bind(auth)]) {
    await assert.rejects(operation({}, {}), error => error.getStatus() === 404 && error.code === 'NOT_FOUND');
  }
  process.stdout.write('Disabled password reset rejects before database access.\n');
}

void run();
