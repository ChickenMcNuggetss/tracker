import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import * as argon2 from 'argon2';
import nodemailer from 'nodemailer';
import type { Request, Response } from 'express';
import type { EntityManager } from 'typeorm';
import { ENVIRONMENT } from '../config/tokens';
import type { Environment } from '../config/environment';
import { DatabaseService } from '../database/database.service';
import { ApiException } from '../common/error-filter';

const cookieName = '__Host-tracker-session';
const genericMessage = { message: 'If this request can be processed, follow the next account steps.' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash = (value: string) => createHash('sha256').update(value).digest();
const random = () => randomBytes(32).toString('base64url');
const fail = (code = 'VALIDATION_FAILED', status = 400): never => { throw new ApiException(code, status); };
interface Session { id: string; user_id: string | null; installation_id: string | null; verifier_hash: Buffer; csrf_nonce: Buffer; csrf_token_hash: Buffer; idle_expires_at: Date; absolute_expires_at: Date; }
interface User { id: string; email: string; password_hash: string; email_verified_at: Date | null; disabled_at: Date | null; }

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly csrfKey: string;
  private readonly rateKey: string;
  private readonly dummyHash: Promise<string>;
  constructor(@Inject(ENVIRONMENT) private readonly env: Environment, private readonly db: DatabaseService) {
    this.csrfKey = env.csrfHmacSecret;
    this.rateKey = env.rateLimitHmacSecret;
    this.dummyHash = this.passwordHash(random());
  }
  private passwordHash(value: string): Promise<string> {
    return argon2.hash(value, { type: argon2.argon2id, memoryCost: this.env.argon2MemoryKib, timeCost: this.env.argon2Iterations, parallelism: this.env.argon2Parallelism });
  }
  private email(value: unknown): string {
    if (typeof value !== 'string') return fail();
    const email = value.trim().toLowerCase();
    if (email.length > 254 || !/^[\x21-\x7e]+@[\x21-\x7e]+\.[\x21-\x7e]+$/.test(email) || (email.match(/@/g) ?? []).length !== 1) return fail();
    return email;
  }
  private password(value: unknown): string {
    if (typeof value !== 'string' || [...value].length < 15 || [...value].length > 128 || Buffer.byteLength(value) > 512) return fail();
    return value;
  }
  private enteredPassword(value: unknown): string {
    if (typeof value !== 'string' || Buffer.byteLength(value) > 512 || [...value].length > 128) return fail();
    return value;
  }
  private object(value: unknown, keys: string[]): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) return fail();
    return value as Record<string, unknown>;
  }
  private csrf(session: Session): string { return createHmac('sha256', this.csrfKey).update(session.id).update(session.csrf_nonce).digest('base64url'); }
  private equal(a: Buffer, b: Buffer): boolean { return a.length === b.length && timingSafeEqual(a, b); }
  private cookie(req: Request): string | undefined {
    const matches = (req.headers.cookie ?? '').split(';').map(v => v.trim()).filter(v => v.startsWith(`${cookieName}=`));
    return matches.length === 1 ? matches[0]?.slice(cookieName.length + 1) : undefined;
  }
  private setCookie(res: Response, value: string, seconds: number): void {
    res.cookie(cookieName, value, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: seconds * 1000 });
  }
  private clearCookie(res: Response): void { res.clearCookie(cookieName, { httpOnly: true, secure: true, sameSite: 'lax', path: '/' }); }
  private async session(req: Request, manager?: EntityManager, lock = false): Promise<Session | null> {
    const credential = this.cookie(req); const parts = credential?.split('.');
    if (!parts || parts.length !== 2 || !uuid.test(parts[0] ?? '') || !/^[\w-]{43}$/.test(parts[1] ?? '')) return null;
    const source = manager ?? await this.db.connection();
    const rows: Session[] = await source.query(`SELECT s.* FROM sessions s LEFT JOIN users u ON u.id=s.user_id LEFT JOIN devices d ON d.user_id=s.user_id AND d.installation_id=s.installation_id WHERE s.id=$1 AND s.revoked_at IS NULL AND s.idle_expires_at > now() AND s.absolute_expires_at > now() AND (s.user_id IS NULL OR (u.disabled_at IS NULL AND u.id IS NOT NULL AND d.revoked_at IS NULL AND d.user_id IS NOT NULL)) ${lock ? 'FOR UPDATE OF s' : ''}`, [parts[0]]);
    const row = rows[0];
    return row && this.equal(row.verifier_hash, hash(parts[1]!)) ? row : null;
  }
  private async createSession(manager: EntityManager, userId: string | null, installationId: string | null, label: string): Promise<{ credential: string; session: Session }> {
    const id = randomUUID(), verifier = random(), nonce = randomBytes(32);
    const token = createHmac('sha256', this.csrfKey).update(id).update(nonce).digest('base64url');
    const absolute = userId ? this.env.sessionAbsoluteSeconds : 600;
    const idle = userId ? this.env.sessionIdleSeconds : 600;
    const rows: Session[] = await manager.query(`INSERT INTO sessions (id,user_id,installation_id,verifier_hash,csrf_nonce,csrf_token_hash,idle_expires_at,absolute_expires_at,device_label)
      VALUES ($1,$2,$3,$4,$5,$6,now()+$7*interval '1 second',now()+$8*interval '1 second',$9) RETURNING *`,
      [id,userId,installationId,hash(verifier),nonce,hash(token),idle,absolute,label]);
    return { credential: `${id}.${verifier}`, session: rows[0]! };
  }
  private origin(req: Request, unsafe: boolean): void {
    const origin = req.header('origin'); const site = req.header('sec-fetch-site');
    if ((unsafe && origin !== this.env.appOrigin) || (origin && origin !== this.env.appOrigin) || (site && !['same-origin','same-site','none'].includes(site))) fail('FORBIDDEN', 403);
    if (unsafe && !req.is('application/json')) fail('FORBIDDEN', 403);
  }
  private async checked(req: Request, unsafe: boolean, authenticated = false): Promise<Session> {
    this.origin(req, unsafe);
    const session = await this.session(req);
    if (!session || (authenticated && !session.user_id)) return fail('AUTH_REQUIRED', 401);
    if (unsafe) {
      const token = req.header('x-csrf-token');
      if (!token || !this.equal(hash(token), session.csrf_token_hash)) return fail('FORBIDDEN', 403);
    }
    return session;
  }
  private async limit(scope: string, key: string, maximum: number, seconds: number, res: Response): Promise<void> {
    const digest = createHmac('sha256', this.rateKey).update(key).digest();
    const db = await this.db.connection();
    const rows: { count: number; retry: number }[] = await db.query(`INSERT INTO rate_limit_buckets(scope,key_hash,window_start,count,expires_at)
      VALUES ($1,$2,to_timestamp(floor(extract(epoch from now())/$3)*$3),1,to_timestamp((floor(extract(epoch from now())/$3)+1)*$3))
      ON CONFLICT (scope,key_hash,window_start) DO UPDATE SET count=rate_limit_buckets.count+1
      RETURNING count, GREATEST(1,ceil(extract(epoch from (expires_at-now()))))::int AS retry`, [scope,digest,seconds]);
    if (rows[0]!.count > maximum) { res.setHeader('Retry-After', rows[0]!.retry); this.logger.warn(`Rate limit exceeded: ${scope}`); fail('RATE_LIMITED', 429); }
  }
  private ip(req: Request): string { return req.ip ?? req.socket.remoteAddress ?? 'unknown'; }
  /** Lock in the same order as account deletion and recheck credentials before accessing sync data. */
  async withSyncSession<T>(req: Request, res: Response, unsafe: boolean,
    work: (manager: EntityManager, principal: { userId: string; installationId: string; epoch: string; currentRevision: string }) => Promise<T>): Promise<T> {
    const session = await this.checked(req, unsafe, true);
    if (!session.user_id || !session.installation_id) return fail('AUTH_REQUIRED', 401);
    await this.limit('sync-ip', this.ip(req), 600, 900, res);
    return this.db.transaction(async manager => {
      const users: { id: string }[] = await manager.query('SELECT id FROM users WHERE id=$1 AND disabled_at IS NULL FOR UPDATE', [session.user_id]);
      if (!users[0]) return fail('AUTH_REQUIRED', 401);
      const states: { epoch: string; current_revision: string }[] = await manager.query('SELECT epoch,current_revision::text AS current_revision FROM account_sync_state WHERE user_id=$1 FOR UPDATE', [session.user_id]);
      if (!states[0]) throw new Error('Account sync state is missing');
      const current = await this.session(req, manager, true);
      if (!current || current.id !== session.id || current.user_id !== session.user_id || current.installation_id !== session.installation_id) return fail('AUTH_REQUIRED', 401);
      return work(manager, { userId: session.user_id!, installationId: session.installation_id!, epoch: states[0].epoch, currentRevision: states[0].current_revision });
    });
  }
  async getCsrf(req: Request, res: Response): Promise<unknown> {
    this.origin(req, false); await this.limit('csrf-ip', this.ip(req), 120, 3600, res);
    let session = await this.session(req);
    if (!session) { const created = await this.db.transaction(m => this.createSession(m, null, null, 'Pre-authentication')); this.setCookie(res, created.credential, 600); session = created.session; }
    return { csrfToken: this.csrf(session) };
  }
  async register(req: Request, res: Response): Promise<unknown> {
    const pre = await this.checked(req, true); if (pre.user_id) return fail('FORBIDDEN', 403);
    if (this.env.registrationPaused) return fail('REGISTRATION_PAUSED', 503);
    const body = this.object(req.body, ['email','password']);
    const email = this.email(body.email), password = this.password(body.password);
    await this.limit('register-ip', this.ip(req), 5, 3600, res);
    const passwordHash = await this.passwordHash(password);
    await this.db.transaction(async m => {
      // Serialize capacity checks across all application instances.
      await m.query("SELECT pg_advisory_xact_lock(hashtext('tracker-account-capacity-v1'))");
      const counts: { count: string }[] = await m.query('SELECT count(*)::text AS count FROM users');
      if (Number(counts[0]!.count) >= this.env.accountLimit) return fail('ACCOUNT_CAPACITY_REACHED', 409);
      const id = randomUUID();
      const rows: { id: string }[] = await m.query('INSERT INTO users(id,email,normalized_email,password_hash) VALUES($1,$2,$2,$3) ON CONFLICT(normalized_email) DO NOTHING RETURNING id', [id,email,passwordHash]);
      if (rows.length) await m.query('INSERT INTO account_sync_state(user_id,epoch) VALUES($1,$2)', [id,randomUUID()]);
    });
    return genericMessage;
  }
  async login(req: Request, res: Response): Promise<unknown> {
    const pre = await this.checked(req, true); if (pre.user_id) fail('FORBIDDEN', 403);
    const body = this.object(req.body, ['email','password','installationId','deviceLabel']);
    const email = this.email(body.email), password = this.enteredPassword(body.password);
    if (typeof body.installationId !== 'string' || !uuid.test(body.installationId) || typeof body.deviceLabel !== 'string' || !body.deviceLabel.trim() || body.deviceLabel.length > 80) return fail();
    const installationId = body.installationId, label = body.deviceLabel.trim();
    await this.limit('login-ip', this.ip(req), 50, 900, res); await this.limit('login-email', email, 10, 900, res);
    const db = await this.db.connection(); const users: User[] = await db.query('SELECT * FROM users WHERE normalized_email=$1', [email]); const user = users[0];
    const valid = await argon2.verify(user?.password_hash ?? await this.dummyHash, password).catch(() => false);
    if (!user || !valid || user.disabled_at) { this.logger.warn('Authentication failed'); return fail('INVALID_CREDENTIALS', 401); }
    const replacementHash = argon2.needsRehash(user.password_hash, { memoryCost: this.env.argon2MemoryKib, timeCost: this.env.argon2Iterations, parallelism: this.env.argon2Parallelism }) ? await this.passwordHash(password) : null;
    const created = await this.db.transaction(async m => {
      const locked: User[] = await m.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [user.id]);
      if (!locked[0] || locked[0].disabled_at || locked[0].password_hash !== user.password_hash) return fail('INVALID_CREDENTIALS', 401);
      const current = await this.session(req, m, true); if (!current || current.id !== pre.id || current.user_id) return fail('AUTH_REQUIRED', 401);
      if (replacementHash) await m.query('UPDATE users SET password_hash=$2,updated_at=now() WHERE id=$1', [user.id,replacementHash]);
      await m.query(`INSERT INTO devices(user_id,installation_id,label) VALUES($1,$2,$3) ON CONFLICT(user_id,installation_id) DO UPDATE SET label=$3,last_seen_at=now(),revoked_at=NULL`, [user.id,installationId,label]);
      await m.query('UPDATE sessions SET revoked_at=now() WHERE id=$1', [pre.id]);
      return this.createSession(m,user.id,installationId,label);
    });
    this.setCookie(res,created.credential,this.env.sessionAbsoluteSeconds);
    return this.metadata(user,created.session);
  }
  private metadata(user: User, s: Session): unknown { return { user: { id:user.id,email:user.email,emailVerifiedAt:user.email_verified_at }, session: { id:s.id,installationId:s.installation_id,idleExpiresAt:s.idle_expires_at,absoluteExpiresAt:s.absolute_expires_at } }; }
  async me(req: Request): Promise<unknown> {
    const s = await this.checked(req,false,true); const db = await this.db.connection();
    const users: User[] = await db.query('SELECT * FROM users WHERE id=$1 AND disabled_at IS NULL', [s.user_id]);
    if (!users[0]) return fail('AUTH_REQUIRED',401); return this.metadata(users[0],s);
  }
  async renew(req: Request): Promise<unknown> {
    const s = await this.checked(req,true,true);
    return this.db.transaction(async m => {
      const current = await this.session(req,m,true); if (!current || current.id !== s.id || !current.user_id) return fail('AUTH_REQUIRED',401);
      const rows: { idle_expires_at: Date; absolute_expires_at: Date }[] = await m.query(`UPDATE sessions SET last_seen_at=now(),idle_expires_at=LEAST(absolute_expires_at,now()+$2*interval '1 second') WHERE id=$1 RETURNING idle_expires_at,absolute_expires_at`, [s.id,this.env.sessionIdleSeconds]).then((result: [ { idle_expires_at: Date; absolute_expires_at: Date }[], number ]) => result[0]);
      return { idleExpiresAt: rows[0]!.idle_expires_at, absoluteExpiresAt: rows[0]!.absolute_expires_at };
    });
  }
  async logout(req: Request,res: Response): Promise<void> {
    this.origin(req,true); const s = await this.session(req);
    if (s) { await this.checked(req,true); const db = await this.db.connection(); await db.query('UPDATE sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1',[s.id]); }
    this.clearCookie(res);
  }
  async sessions(req: Request): Promise<unknown> {
    const s = await this.checked(req,false,true); const raw = req.query.cursor;
    let cursor: string | null = null;
    if (raw !== undefined) {
      if (typeof raw !== 'string') return fail();
      const parts = raw.split('.'); const expected = createHmac('sha256',this.env.cursorSigningSecret).update(`${s.user_id}:${parts[0]}`).digest('base64url');
      if (parts.length !== 2 || !this.equal(Buffer.from(parts[1] ?? ''),Buffer.from(expected))) return fail();
      cursor = Buffer.from(parts[0]!, 'base64url').toString(); if (!uuid.test(cursor)) return fail();
    }
    const db = await this.db.connection();
    const rows: { id:string; device_label:string; created_at:Date; last_seen_at:Date; idle_expires_at:Date; absolute_expires_at:Date; revoked_at:Date|null }[] = await db.query('SELECT id,device_label,created_at,last_seen_at,idle_expires_at,absolute_expires_at,revoked_at FROM sessions WHERE user_id=$1 AND ($2::uuid IS NULL OR id > $2::uuid) ORDER BY id LIMIT 51',[s.user_id,cursor]);
    const items = rows.slice(0,50).map(r => ({ id:r.id,deviceLabel:r.device_label,current:r.id===s.id,createdAt:r.created_at,lastSeenAt:r.last_seen_at,idleExpiresAt:r.idle_expires_at,absoluteExpiresAt:r.absolute_expires_at,revokedAt:r.revoked_at }));
    const last = items.at(-1); const encoded = last && Buffer.from(last.id).toString('base64url');
    return { items, nextCursor: rows.length > 50 && encoded ? `${encoded}.${createHmac('sha256',this.env.cursorSigningSecret).update(`${s.user_id}:${encoded}`).digest('base64url')}` : null };
  }
  async revoke(req: Request,res: Response,id: string): Promise<void> {
    const s = await this.checked(req,true,true); if (!uuid.test(id)) return fail();
    const db = await this.db.connection(); const [rows]: [{ id:string }[],number] = await db.query('UPDATE sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id',[id,s.user_id]);
    if (!rows.length) return fail('NOT_FOUND',404); if (id===s.id) this.clearCookie(res);
  }
  async requestReset(req: Request,res: Response): Promise<unknown> {
    if (this.env.mailTransport === 'disabled') return fail('NOT_FOUND',404);
    const pre = await this.checked(req,true); if (pre.user_id) return fail('FORBIDDEN',403);
    const body = this.object(req.body,['email']); const email = this.email(body.email);
    await this.limit('reset-ip',this.ip(req),10,3600,res); await this.limit('reset-email',email,3,3600,res);
    const token = random();
    const target = await this.db.transaction(async m => {
      const users: User[] = await m.query('SELECT * FROM users WHERE normalized_email=$1 AND disabled_at IS NULL FOR UPDATE',[email]); const user = users[0];
      if (!user) return null;
      await m.query("UPDATE account_tokens SET consumed_at=now() WHERE user_id=$1 AND purpose='reset' AND consumed_at IS NULL",[user.id]);
      await m.query("INSERT INTO account_tokens(id,user_id,purpose,token_hash,expires_at) VALUES($1,$2,'reset',$3,now()+$4*interval '1 second')",[randomUUID(),user.id,hash(token),this.env.resetTokenTtlSeconds]); return user.email;
    });
    if (target) void this.sendReset(target, token);
    return genericMessage;
  }
  private async sendReset(target: string, token: string): Promise<void> {
    try {
      const transporter = nodemailer.createTransport({ host:this.env.smtpHost,port:this.env.smtpPort,secure:this.env.smtpPort===465,requireTLS:this.env.nodeEnv === 'production' && this.env.smtpPort !== 465,...(this.env.smtpUser ? { auth:{ user:this.env.smtpUser,pass:this.env.smtpPassword } } : {}) });
      const link = `${this.env.publicAppUrl}/reset-password#token=${encodeURIComponent(token)}`;
      await transporter.sendMail({ from:this.env.mailFrom,to:target,subject:'Reset your password',text:`Reset your password: ${link}\nThis link expires in ${Math.floor(this.env.resetTokenTtlSeconds / 60)} minutes.` });
    } catch { this.logger.error('Password reset delivery failed'); }
  }
  async confirmReset(req: Request,res: Response): Promise<void> {
    if (this.env.mailTransport === 'disabled') return fail('NOT_FOUND',404);
    const pre = await this.checked(req,true); if (pre.user_id) return fail('FORBIDDEN',403);
    await this.limit('reset-consume-ip',this.ip(req),10,900,res);
    const body = this.object(req.body,['token','newPassword']);
    if (typeof body.token !== 'string' || !/^[\w-]{43}$/.test(body.token)) return fail('INVALID_RESET_TOKEN',400);
    const password = this.password(body.newPassword);
    const passwordHash = await this.passwordHash(password), tokenHash = hash(body.token);
    await this.db.transaction(async m => {
      const candidates: { user_id:string }[] = await m.query("SELECT user_id FROM account_tokens WHERE token_hash=$1 AND purpose='reset'",[tokenHash]);
      if (!candidates[0]) return fail('INVALID_RESET_TOKEN',400);
      const users: User[] = await m.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[candidates[0].user_id]);
      const tokens: { id:string }[] = await m.query("SELECT id FROM account_tokens WHERE token_hash=$1 AND purpose='reset' AND consumed_at IS NULL AND expires_at>now() FOR UPDATE",[tokenHash]);
      if (!users[0] || users[0].disabled_at || !tokens[0]) return fail('INVALID_RESET_TOKEN',400);
      await m.query('UPDATE account_tokens SET consumed_at=now() WHERE id=$1',[tokens[0].id]);
      await m.query('UPDATE users SET password_hash=$2,updated_at=now() WHERE id=$1',[users[0].id,passwordHash]);
      await m.query('UPDATE sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1',[users[0].id]);
    });
  }
  async deleteAccount(req: Request,res: Response): Promise<void> {
    const s = await this.checked(req,true,true); const body = this.object(req.body,['currentPassword','confirmation']);
    const password = this.enteredPassword(body.currentPassword); if (body.confirmation !== 'DELETE') return fail();
    await this.limit('delete-ip',this.ip(req),10,900,res);
    const db = await this.db.connection(); const users: User[] = await db.query('SELECT * FROM users WHERE id=$1',[s.user_id]);
    if (!users[0] || !await argon2.verify(users[0].password_hash,password).catch(() => false)) return fail('INVALID_CREDENTIALS',401);
    await this.db.transaction(async m => {
      const locked: User[] = await m.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[s.user_id]);
      if (!locked[0] || locked[0].disabled_at || locked[0].password_hash !== users[0]!.password_hash) return fail('INVALID_CREDENTIALS',401);
      await m.query('SELECT user_id FROM account_sync_state WHERE user_id=$1 FOR UPDATE',[s.user_id]);
      const current = await this.session(req,m,true); if (!current || current.id !== s.id) return fail('AUTH_REQUIRED',401);
      await m.query('DELETE FROM users WHERE id=$1',[s.user_id]);
    }); this.clearCookie(res);
  }
}
