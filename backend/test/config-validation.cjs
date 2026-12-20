const assert = require('node:assert/strict');
const { validateEnvironment } = require('../dist/config/environment');

const valid = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://user:password@db.example.test:5432/tracker',
  APP_ORIGIN: 'https://tracker.example.test',
  PUBLIC_APP_URL: 'https://tracker.example.test',
  TRUSTED_PROXY_CIDRS: '10.0.0.0/8',
  CSRF_HMAC_SECRET: 'a'.repeat(32),
  CURSOR_SIGNING_SECRET: 'b'.repeat(32),
  RATE_LIMIT_HMAC_SECRET: 'c'.repeat(32),
  MAIL_TRANSPORT: 'smtp',
  SMTP_HOST: 'mail.example.test',
  SMTP_USER: 'user',
  SMTP_PASSWORD: 'test-secret',
  MAIL_FROM: 'tracker@example.test',
};

assert.equal(validateEnvironment(valid).nodeEnv, 'production');
assert.equal(validateEnvironment(valid).syncApiEnabled, false);
assert.equal(validateEnvironment({ ...valid, MAIL_TRANSPORT: 'disabled', SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD: '', MAIL_FROM: '' }).mailTransport, 'disabled');
const productionSync = { ...valid, AUTH_ENABLED: 'true', SYNC_API_ENABLED: 'true', MAIL_TRANSPORT: 'disabled',
  SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD: '', MAIL_FROM: '' };
assert.equal(validateEnvironment(productionSync).syncApiEnabled, true);
assert.throws(() => validateEnvironment({ ...productionSync, AUTH_ENABLED: 'false' }), /requires AUTH_ENABLED/);
assert.throws(() => validateEnvironment({ ...productionSync, DATABASE_URL: '' }), /Missing DATABASE_URL/);
for (const [name, changes] of Object.entries({
  missingDb: { DATABASE_URL: '' },
  disabledTls: { DATABASE_URL: valid.DATABASE_URL + '?sslmode=disable' },
  noVerification: { DATABASE_URL: valid.DATABASE_URL + '?sslmode=no-verify' },
  sslOverride: { DATABASE_URL: valid.DATABASE_URL + '?ssl=0' },
  encodedTlsOption: { DATABASE_URL: valid.DATABASE_URL + '?%73slmode=disable' },
  insecureOrigin: { APP_ORIGIN: 'http://tracker.example.test' },
  broadProxy: { TRUSTED_PROXY_CIDRS: '0.0.0.0/0' },
  missingSmtpHost: { SMTP_HOST: '' },
  missingSmtpUser: { SMTP_USER: '' },
  missingSmtpPassword: { SMTP_PASSWORD: '' },
  missingMailFrom: { MAIL_FROM: '' },
  invalidMailFrom: { MAIL_FROM: 'invalid' },
  weakSecret: { CSRF_HMAC_SECRET: 'short' },
  reusedSecret: { RATE_LIMIT_HMAC_SECRET: 'b'.repeat(32) },
  invalidLimit: { SYNC_MAX_MUTATIONS: '101' },
  invalidLease: { SESSION_IDLE_SECONDS: '2592001' },
  excessiveAccounts: { ACCOUNT_LIMIT: '101' },
  excessiveAccountBytes: { SYNC_ACCOUNT_BYTES_LIMIT: '104857601' },
  invalidPause: { SYNC_WRITES_PAUSED: 'perhaps' },
})) {
  assert.throws(() => validateEnvironment({ ...valid, ...changes }), undefined, name);
}
assert.throws(() => validateEnvironment({ NODE_ENV: 'development', AUTH_ENABLED: 'true' }), /CSRF_HMAC_SECRET/);
assert.throws(() => validateEnvironment({ NODE_ENV: 'test', SYNC_API_ENABLED: 'true' }), /requires AUTH_ENABLED/);
assert.throws(() => validateEnvironment({ NODE_ENV: 'test', AUTH_ENABLED: 'true', CSRF_HMAC_SECRET: 'a'.repeat(32), CURSOR_SIGNING_SECRET: 'b'.repeat(32), RATE_LIMIT_HMAC_SECRET: 'a'.repeat(32) }), /distinct/);
assert.equal(validateEnvironment({ NODE_ENV: 'development', AUTH_ENABLED: 'true', CSRF_HMAC_SECRET: 'a'.repeat(32), CURSOR_SIGNING_SECRET: 'b'.repeat(32), RATE_LIMIT_HMAC_SECRET: 'c'.repeat(32) }).authEnabled, true);
process.stdout.write('Production configuration fail-closed checks passed.\n');
