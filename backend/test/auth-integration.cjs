require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID, createHash, createHmac } = require('node:crypto');
const { spawn } = require('node:child_process');
const { SMTPServer } = require('smtp-server');
const { createDataSource } = require('../dist/database/data-source');
const { validateEnvironment } = require('../dist/config/environment');

async function run() {
  if (process.env.NODE_ENV !== 'test' || !process.env.DATABASE_URL) throw new Error('Dedicated test DATABASE_URL required');
  const source = createDataSource(validateEnvironment());
  await source.initialize();
  await source.runMigrations();
  const messages = [];
  let mailArrived;
  const mailSink = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onData(stream, session, callback) {
      let content = '';
      stream.setEncoding('utf8');
      stream.on('data', chunk => { content += chunk; });
      stream.on('end', () => {
        messages.push({ recipients: session.envelope.rcptTo.map(address => address.address), content });
        if (mailArrived) mailArrived();
        callback();
      });
    },
  });
  await new Promise((resolve, reject) => { mailSink.once('error', reject); mailSink.listen(0, '127.0.0.1', resolve); });
  const smtpPort = mailSink.server.address().port;
  const port = 34179;
  const secrets = { CSRF_HMAC_SECRET: randomBytes(32).toString('hex'), CURSOR_SIGNING_SECRET: randomBytes(32).toString('hex'), RATE_LIMIT_HMAC_SECRET: randomBytes(32).toString('hex') };
  const startServer = (transport = 'smtp') => spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, ...secrets, PORT: String(port), AUTH_ENABLED: 'true', APP_ORIGIN: 'https://example.test', PUBLIC_APP_URL: 'https://example.test', TRUSTED_PROXY_CIDRS: '127.0.0.1/32,::1/128', MAIL_TRANSPORT: transport, SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtpPort), SMTP_USER: '', SMTP_PASSWORD: '', MAIL_FROM: 'tracker@example.test' }, stdio: 'ignore' });
  let child = startServer();
  async function waitForServer() {
    for (let i = 0; i < 50; i++) {
      try { await fetch(base + '/health/live'); return; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    throw new Error('HTTP server did not start');
  }
  const origin = 'https://example.test';
  const base = `http://127.0.0.1:${port}/api/v1`;
  const emails = [`${randomUUID()}@example.test`, `${randomUUID()}@example.test`];
  const cookies = [];
  async function request(path, { method = 'GET', cookie, csrf, body, requestOrigin = origin, ip } = {}) {
    const response = await fetch(base + path, { method, headers: { origin: requestOrigin, ...(ip ? { 'x-forwarded-for': ip } : {}), ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie && setCookie.includes('Max-Age=')) cookies.push(setCookie.split(';')[0]);
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null, cookie: setCookie, retry: response.headers.get('retry-after') };
  }
  try {
    await waitForServer();
    const start = await request('/auth/csrf');
    assert.equal(start.status, 200);
    assert.match(start.cookie, /HttpOnly/); assert.match(start.cookie, /Secure/); assert.match(start.cookie, /SameSite=Lax/); assert.doesNotMatch(start.cookie, /Domain=/i);
    const pre = start.cookie.split(';')[0], csrf = start.data.csrfToken;
    const password = 'a valid lengthy password';
    const post = (path, body, cookie = pre, token = csrf) => request(path, { method: 'POST', body, cookie, csrf: token });
    assert.equal((await post('/auth/register', { email: emails[0], password })).status, 202);
    assert.equal((await post('/auth/register', { email: emails[0].toUpperCase(), password: 'another long password' })).status, 202);
    assert.equal((await post('/auth/register', { email: emails[1], password })).status, 202);
    const [stored] = await source.query('SELECT password_hash FROM users WHERE normalized_email=$1', [emails[0]]);
    assert.match(stored.password_hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    assert.equal((await request('/auth/login', { method: 'POST', cookie: pre, body: {} })).status, 403);
    const login = await post('/auth/login', { email: emails[0], password, installationId: randomUUID(), deviceLabel: 'Test' });
    assert.equal(login.status, 200);
    const session = login.cookie.split(';')[0];
    assert.equal((await request('/auth/me', { cookie: pre })).status, 401);
    const sessionCsrf = (await request('/auth/csrf', { cookie: session })).data.csrfToken;
    assert.equal((await post('/auth/session/renew', {}, session, csrf)).status, 403);
    assert.equal((await post('/auth/session/renew', {}, session, sessionCsrf)).status, 200);
    child.kill(); await new Promise(resolve => child.once('exit', resolve));
    child = startServer(); await waitForServer();
    assert.equal((await request('/auth/csrf', { cookie: session })).data.csrfToken, sessionCsrf);
    assert.equal((await post('/auth/session/renew', {}, session, sessionCsrf)).status, 200);
    const secondPreResponse = await request('/auth/csrf');
    const secondPre = secondPreResponse.cookie.split(';')[0], secondCsrf = secondPreResponse.data.csrfToken;
    const secondLogin = await post('/auth/login', { email: emails[1], password, installationId: randomUUID(), deviceLabel: 'Test B' }, secondPre, secondCsrf);
    assert.equal(secondLogin.status, 200);
    const secondSession = secondLogin.cookie.split(';')[0];
    const secondSessionCsrf = (await request('/auth/csrf', { cookie: secondSession })).data.csrfToken;
    assert.equal((await request(`/auth/sessions/${login.data.session.id}`, { method: 'DELETE', body: {}, cookie: secondSession, csrf: secondSessionCsrf })).status, 404);
    assert.equal((await request('/auth/sessions', { cookie: secondSession })).data.items.length, 1);
    const resetPreResponse = await request('/auth/csrf');
    const resetPre = resetPreResponse.cookie.split(';')[0], resetCsrf = resetPreResponse.data.csrfToken;
    const disabledToken = randomBytes(32).toString('base64url');
    const disabledTokenId = randomUUID();
    await source.query("INSERT INTO account_tokens(id,user_id,purpose,token_hash,expires_at) VALUES($1,$2,'reset',$3,now()+interval '1 hour')", [disabledTokenId, login.data.user.id, createHash('sha256').update(disabledToken).digest()]);
    child.kill(); await new Promise(resolve => child.once('exit', resolve));
    child = startServer('disabled'); await waitForServer();
    assert.equal((await post('/auth/password-reset/request', { email: emails[0] }, resetPre, resetCsrf)).status, 404);
    assert.equal((await post('/auth/password-reset/confirm', { token: disabledToken, newPassword: 'a replacement password' }, resetPre, resetCsrf)).status, 404);
    const tokenRows = await source.query("SELECT id, consumed_at FROM account_tokens WHERE user_id=$1 AND purpose='reset'", [login.data.user.id]);
    assert.equal(tokenRows.length, 1);
    assert.equal(tokenRows[0].id, disabledTokenId);
    assert.equal(tokenRows[0].consumed_at, null);
    assert.equal(messages.length, 0);
    child.kill(); await new Promise(resolve => child.once('exit', resolve));
    child = startServer(); await waitForServer();
    assert.equal((await post('/auth/password-reset/request', { email: emails[0] }, resetPre, resetCsrf)).status, 202);
    if (!messages.length) await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Reset email was not delivered to the test SMTP sink')), 5000);
      mailArrived = () => { clearTimeout(timer); resolve(); };
    });
    assert.deepEqual(messages[0].recipients, [emails[0]]);
    assert.match(messages[0].content, /Content-Transfer-Encoding: quoted-printable/i);
    const message = messages[0].content.replace(/=\r?\n/g, '')
      .replace(/=([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    const link = message.match(/https:\/\/example\.test\/reset-password#token=([A-Za-z0-9_-]{43})/);
    assert.ok(link, 'reset email must contain a token link for the configured public origin');
    const token = link[1];
    const results = await Promise.all([post('/auth/password-reset/confirm', { token, newPassword: 'a replacement password' }, resetPre, resetCsrf), post('/auth/password-reset/confirm', { token, newPassword: 'a replacement password' }, resetPre, resetCsrf)]);
    assert.deepEqual(results.map(r => r.status).sort(), [204,400]);
    assert.equal((await request('/auth/me', { cookie: session })).status, 401);
    const expiredToken = randomBytes(32).toString('base64url');
    await source.query("INSERT INTO account_tokens(id,user_id,purpose,token_hash,created_at,expires_at) VALUES($1,$2,'reset',$3,now()-interval '2 hours',now()-interval '1 hour')", [randomUUID(),login.data.user.id,createHash('sha256').update(expiredToken).digest()]);
    assert.equal((await post('/auth/password-reset/confirm', { token: expiredToken, newPassword: 'a replacement password' }, resetPre, resetCsrf)).status, 400);
    const unknown = `${randomUUID()}@example.test`;
    for (let i = 0; i < 3; i++) assert.equal((await post('/auth/password-reset/request', { email: unknown }, resetPre, resetCsrf)).status, 202);
    const limited = await post('/auth/password-reset/request', { email: unknown }, resetPre, resetCsrf);
    assert.equal(limited.status, 429); assert.ok(Number(limited.retry) > 0);
    assert.equal((await request('/auth/session/renew', { method: 'POST', body: {}, cookie: secondSession, csrf: secondSessionCsrf, requestOrigin: 'https://evil.example' })).status, 403);
    const extraPre = await request('/auth/csrf');
    const extraLogin = await post('/auth/login', { email: emails[1], password, installationId: randomUUID(), deviceLabel: 'Extra' }, extraPre.cookie.split(';')[0], extraPre.data.csrfToken);
    assert.equal(extraLogin.status, 200);
    const extraCookie = extraLogin.cookie.split(';')[0];
    const extraCsrf = (await request('/auth/csrf', { cookie: extraCookie })).data.csrfToken;
    const logout = await post('/auth/logout', {}, extraCookie, extraCsrf);
    assert.equal(logout.status, 204); assert.match(logout.cookie, /HttpOnly/); assert.match(logout.cookie, /Secure/);
    assert.equal((await request('/auth/me', { cookie: extraCookie })).status, 401);
    assert.equal((await request('/account', { method: 'DELETE', cookie: secondSession, csrf: secondSessionCsrf, body: { currentPassword: password, confirmation: 'DELETE' } })).status, 204);
    assert.equal((await request('/auth/me', { cookie: secondSession })).status, 401);
    const blockedIp = '192.0.2.123', victim = `${randomUUID()}@example.test`;
    const digest = value => createHmac('sha256', secrets.RATE_LIMIT_HMAC_SECRET).update(value).digest();
    for (const [scope, seconds, count] of [['login-ip', 900, 50], ['reset-ip', 3600, 10]]) {
      await source.query(`INSERT INTO rate_limit_buckets(scope,key_hash,window_start,count,expires_at)
        VALUES($1,$2,to_timestamp(floor(extract(epoch from now())/$3)*$3),$4,to_timestamp((floor(extract(epoch from now())/$3)+1)*$3))`, [scope,digest(blockedIp),seconds,count]);
    }
    const blockedLogin = await request('/auth/login', { method: 'POST', cookie: resetPre, csrf: resetCsrf, ip: blockedIp, body: { email: victim, password, installationId: randomUUID(), deviceLabel: 'Test' } });
    const blockedReset = await request('/auth/password-reset/request', { method: 'POST', cookie: resetPre, csrf: resetCsrf, ip: blockedIp, body: { email: victim } });
    assert.equal(blockedLogin.status, 429); assert.equal(blockedReset.status, 429);
    const victimBuckets = await source.query("SELECT scope FROM rate_limit_buckets WHERE key_hash=$1 AND scope IN ('login-email','reset-email')", [digest(victim)]);
    assert.equal(victimBuckets.length, 0);
    await source.query('DELETE FROM rate_limit_buckets WHERE key_hash=$1', [digest(blockedIp)]);
    process.stdout.write('Authentication PostgreSQL/HTTP integration checks passed.\n');
  } finally {
    child.kill();
    await source.query('DELETE FROM users WHERE normalized_email = ANY($1::text[])', [emails]);
    for (const cookie of cookies) { const id = cookie.split('=')[1].split('.')[0]; if (/^[0-9a-f-]{36}$/.test(id)) await source.query('DELETE FROM sessions WHERE id=$1 AND user_id IS NULL', [id]); }
    await source.destroy();
    await new Promise(resolve => mailSink.close(resolve));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
