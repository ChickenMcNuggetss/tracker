import 'dotenv/config';
import { isIP } from 'node:net';

export interface Environment {
  nodeEnv: 'development' | 'test' | 'production';
  authEnabled: boolean;
  syncApiEnabled: boolean;
  registrationPaused: boolean;
  syncWritesPaused: boolean;
  accountLimit: number;
  syncAccountBytesLimit: number;
  port: number;
  apiPrefix: '/api/v1';
  databaseUrl: string;
  databasePoolMax: number;
  appOrigin: string;
  publicAppUrl: string;
  trustedProxyCidrs: string[];
  csrfHmacSecret: string;
  cursorSigningSecret: string;
  rateLimitHmacSecret: string;
  sessionIdleSeconds: number;
  sessionAbsoluteSeconds: number;
  resetTokenTtlSeconds: number;
  verifyTokenTtlSeconds: number;
  argon2MemoryKib: number;
  argon2Iterations: number;
  argon2Parallelism: number;
  syncMaxMutations: number;
  syncMaxRequestBytes: number;
  syncMaxPageItems: number;
  syncMaxPullResponseBytes: number;
  syncMaxPushResponseBytes: number;
  mailTransport: 'smtp' | 'disabled';
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPassword: string;
  mailFrom: string;
  emailVerificationEnabled: boolean;
  logLevel: 'error' | 'warn' | 'info' | 'debug';
}

function integer(source: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = source[key];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${key}`);
  }
  return value;
}

function choice<T extends string>(source: NodeJS.ProcessEnv, key: string, allowed: readonly T[], fallback: T): T {
  const raw = source[key] ?? fallback;
  if (!allowed.includes(raw as T)) throw new Error(`Invalid ${key}`);
  return raw as T;
}

function origin(source: NodeJS.ProcessEnv, key: string, fallback: string, production: boolean): string {
  const raw = source[key] || fallback;
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`Invalid ${key}`); }
  if (url.origin !== raw || url.username || url.password || (production && url.protocol !== 'https:')) {
    throw new Error(`Invalid ${key}`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`Invalid ${key}`);
  return raw;
}

function secret(source: NodeJS.ProcessEnv, key: string, production: boolean): string {
  const value = source[key] ?? '';
  if (production && Buffer.byteLength(value, 'utf8') < 32) throw new Error(`Missing or weak ${key}`);
  return value;
}

function proxyCidrs(raw: string, production: boolean): string[] {
  const values = raw.split(',').map((value) => value.trim()).filter(Boolean);
  for (const value of values) {
    const [address, prefix, extra] = value.split('/');
    const family = isIP(address ?? '');
    if (!family || extra !== undefined || (prefix !== undefined &&
      (!/^\d+$/.test(prefix) || Number(prefix) > (family === 4 ? 32 : 128))) ||
      (production && (value === '0.0.0.0/0' || value === '::/0'))) {
      throw new Error('Invalid TRUSTED_PROXY_CIDRS');
    }
  }
  return values;
}

export function validateEnvironment(source: NodeJS.ProcessEnv = process.env): Environment {
  const nodeEnv = choice(source, 'NODE_ENV', ['development', 'test', 'production'] as const, 'development');
  const production = nodeEnv === 'production';
  const authEnabled = choice(source, 'AUTH_ENABLED', ['true', 'false'] as const, 'false') === 'true';
  const syncApiEnabled = choice(source, 'SYNC_API_ENABLED', ['true', 'false'] as const, 'false') === 'true';
  const registrationPaused = choice(source, 'REGISTRATION_PAUSED', ['true', 'false'] as const, 'false') === 'true';
  const syncWritesPaused = choice(source, 'SYNC_WRITES_PAUSED', ['true', 'false'] as const, 'false') === 'true';
  if (syncApiEnabled && !authEnabled) throw new Error('SYNC_API_ENABLED requires AUTH_ENABLED');
  if (syncApiEnabled && production) throw new Error('Sync API is not ready for production');
  const databaseUrl = source.DATABASE_URL ?? '';
  if (production && !databaseUrl) throw new Error('Missing DATABASE_URL');
  if (databaseUrl) {
    let url: URL;
    try { url = new URL(databaseUrl); } catch { throw new Error('Invalid DATABASE_URL'); }
    if (production && [...url.searchParams.keys()].some((key) =>
      ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'sslnegotiation', 'uselibpqcompat'].includes(key.toLowerCase()))) {
      throw new Error('DATABASE_URL must not override production TLS settings');
    }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.pathname.slice(1)) {
      throw new Error('Invalid DATABASE_URL');
    }
  }
  const appOrigin = origin(source, 'APP_ORIGIN', 'http://localhost:4200', production);
  const publicAppUrl = origin(source, 'PUBLIC_APP_URL', appOrigin, production);
  if (production && publicAppUrl !== appOrigin) throw new Error('PUBLIC_APP_URL must match APP_ORIGIN');
  const mailTransport = choice(source, 'MAIL_TRANSPORT', ['smtp', 'disabled'] as const, 'disabled');
  const smtpHost = source.SMTP_HOST ?? '';
  const smtpUser = source.SMTP_USER ?? '';
  const smtpPassword = source.SMTP_PASSWORD ?? '';
  const mailFrom = source.MAIL_FROM ?? '';
  if (production && mailTransport === 'smtp' && (!smtpHost || !smtpUser || !smtpPassword || !mailFrom)) {
    throw new Error('Production transactional mail configuration is required');
  }
  if (production && mailTransport === 'smtp' && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mailFrom) || /[\r\n]/.test(smtpHost + smtpUser + smtpPassword))) {
    throw new Error('Invalid production mail configuration');
  }
  const apiPrefix = choice(source, 'API_PREFIX', ['/api/v1'] as const, '/api/v1');
  const trustedProxyCidrs = proxyCidrs(source.TRUSTED_PROXY_CIDRS ?? '', production);
  if (production && trustedProxyCidrs.length === 0) throw new Error('Production TRUSTED_PROXY_CIDRS is required');
  const csrfHmacSecret = secret(source, 'CSRF_HMAC_SECRET', production || authEnabled);
  const cursorSigningSecret = secret(source, 'CURSOR_SIGNING_SECRET', production || authEnabled);
  const rateLimitHmacSecret = secret(source, 'RATE_LIMIT_HMAC_SECRET', production || authEnabled);
  if ((production || authEnabled) && new Set([csrfHmacSecret, cursorSigningSecret, rateLimitHmacSecret]).size !== 3) {
    throw new Error('HMAC secrets must be distinct');
  }
  const emailVerificationEnabled = choice(source, 'EMAIL_VERIFICATION_ENABLED', ['true', 'false'] as const, 'false') === 'true';
  if (emailVerificationEnabled) throw new Error('Email verification is not yet available');
  const sessionIdleSeconds = integer(source, 'SESSION_IDLE_SECONDS', 1800, 60, 86400);
  const sessionAbsoluteSeconds = integer(source, 'SESSION_ABSOLUTE_SECONDS', 2592000, 3600, 2592000);
  if (sessionIdleSeconds > sessionAbsoluteSeconds) throw new Error('SESSION_IDLE_SECONDS exceeds absolute lifetime');
  return {
    nodeEnv,
    authEnabled,
    syncApiEnabled,
    registrationPaused,
    syncWritesPaused,
    accountLimit: integer(source, 'ACCOUNT_LIMIT', 100, 1, 100),
    syncAccountBytesLimit: integer(source, 'SYNC_ACCOUNT_BYTES_LIMIT', 104857600, 1, 104857600),
    port: integer(source, 'PORT', 3000, 1, 65535),
    apiPrefix,
    databaseUrl,
    databasePoolMax: integer(source, 'DATABASE_POOL_MAX', 10, 1, 100),
    appOrigin,
    publicAppUrl,
    trustedProxyCidrs,
    csrfHmacSecret,
    cursorSigningSecret,
    rateLimitHmacSecret,
    sessionIdleSeconds,
    sessionAbsoluteSeconds,
    resetTokenTtlSeconds: integer(source, 'RESET_TOKEN_TTL_SECONDS', 1800, 60, 3600),
    verifyTokenTtlSeconds: integer(source, 'VERIFY_TOKEN_TTL_SECONDS', 86400, 60, 604800),
    argon2MemoryKib: integer(source, 'ARGON2_MEMORY_KIB', 19456, 19456, 1048576),
    argon2Iterations: integer(source, 'ARGON2_ITERATIONS', 2, 2, 10),
    argon2Parallelism: integer(source, 'ARGON2_PARALLELISM', 1, 1, 16),
    syncMaxMutations: integer(source, 'SYNC_MAX_MUTATIONS', 100, 1, 100),
    syncMaxRequestBytes: integer(source, 'SYNC_MAX_REQUEST_BYTES', 262144, 1024, 262144),
    syncMaxPageItems: integer(source, 'SYNC_MAX_PAGE_ITEMS', 200, 1, 200),
    syncMaxPullResponseBytes: integer(source, 'SYNC_MAX_PULL_RESPONSE_BYTES', 524288, 1024, 524288),
    syncMaxPushResponseBytes: integer(source, 'SYNC_MAX_PUSH_RESPONSE_BYTES', 3145728, 1024, 3145728),
    mailTransport,
    smtpHost,
    smtpPort: integer(source, 'SMTP_PORT', 587, 1, 65535),
    smtpUser,
    smtpPassword,
    mailFrom,
    emailVerificationEnabled,
    logLevel: choice(source, 'LOG_LEVEL', ['error', 'warn', 'info', 'debug'] as const, 'info'),
  };
}
