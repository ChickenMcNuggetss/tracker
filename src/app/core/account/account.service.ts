import { Injectable, inject, signal } from '@angular/core';
import { AccountBindingService } from '../db/account-binding.service';
import { db } from '../db/tracker-db';
import type { operations } from './api-types';

type Session = operations['AuthController_me']['responses'][200]['content']['application/json'];
type Credentials = operations['AuthController_register']['requestBody']['content']['application/json'];

export class AccountApiError extends Error {
  constructor(readonly status: number, readonly code?: string, readonly retryAfter?: string | null) { super(`ACCOUNT_API_${status}`); }
}

export class AccountConfirmationChangedError extends Error {
  constructor() { super('ACCOUNT_CONFIRMATION_CHANGED'); }
}

export class ExistingSessionRestoredError extends Error {
  constructor() { super('EXISTING_SESSION_RESTORED'); }
}

function isSession(value: unknown): value is Session {
  if (!value || typeof value !== 'object') return false;
  const data = value as Record<string, unknown>;
  if (!data['user'] || typeof data['user'] !== 'object' || !data['session'] || typeof data['session'] !== 'object') return false;
  const user = data['user'] as Record<string, unknown>;
  const session = data['session'] as Record<string, unknown>;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return typeof user['id'] === 'string' && uuid.test(user['id']) && typeof user['email'] === 'string' &&
    (user['emailVerifiedAt'] === null || typeof user['emailVerifiedAt'] === 'string') &&
    typeof session['id'] === 'string' && uuid.test(session['id']) &&
    typeof session['installationId'] === 'string' && uuid.test(session['installationId']) &&
    typeof session['idleExpiresAt'] === 'string' && Number.isFinite(Date.parse(session['idleExpiresAt'])) &&
    typeof session['absoluteExpiresAt'] === 'string' && Number.isFinite(Date.parse(session['absoluteExpiresAt']));
}

@Injectable({ providedIn: 'root' })
export class AccountService {
  private readonly binding = inject(AccountBindingService);
  readonly session = signal<Session | null>(null);
  readonly pendingLogout = signal(false);
  private csrf: string | null = null;
  private generation = 0;
  private verifiedSyncUser: string | null = null;

  async restore(): Promise<void> {
    return this.withAuthLock(async () => {
      const generation = ++this.generation;
      try {
        const binding = await this.binding.getOrCreate();
        if (binding.pendingLogout) {
          this.pendingLogout.set(true);
          await this.finishLogout();
          return;
        }
        const response = await this.request('auth/me');
        const value: unknown = await response.json();
        if (!isSession(value) || value.session.installationId !== binding.installationId) throw new Error('INVALID_SESSION');
        if (generation === this.generation) this.session.set(value);
      } catch { if (generation === this.generation) this.session.set(null); }
    });
  }

  async register(credentials: Credentials): Promise<void> {
    await this.withAuthLock(async () => {
      await this.finishPendingLogout();
      await this.unsafe('auth/register', 'POST', credentials);
    });
  }

  async login(credentials: Credentials): Promise<void> {
    return this.withAuthLock(async () => {
      await this.finishPendingLogout();
      const binding = await this.binding.getOrCreate();
      let response: Response;
      try {
        response = await this.unsafe('auth/login', 'POST', { ...credentials, installationId: binding.installationId, deviceLabel: 'Tracker' });
      } catch (error) {
        if (!(error instanceof AccountApiError) || error.status !== 403) throw error;
        let current: unknown;
        try { current = await (await this.request('auth/me')).json(); }
        catch { throw error; }
        if (!isSession(current) || current.session.installationId !== binding.installationId) throw error;
        ++this.generation;
        this.session.set(current);
        throw new ExistingSessionRestoredError();
      }
      const value: unknown = await response.json();
      this.csrf = null;
      if (!isSession(value) || value.session.installationId !== binding.installationId) throw new Error('INVALID_SESSION');
      ++this.generation;
      this.session.set(value);
    });
  }

  async logout(): Promise<void> {
    return this.withAuthLock(async () => {
      ++this.generation;
      this.session.set(null);
      this.csrf = null;
      await db.transaction('rw', db.accountBinding, async () => {
        const binding = await db.accountBinding.get('binding');
        if (!binding) throw new Error('MISSING_BINDING');
        await db.accountBinding.put({ ...binding, pendingLogout: true });
      });
      this.pendingLogout.set(true);
      await this.finishLogout();
    });
  }

  async deleteAccount(password: string): Promise<void> {
    const confirmed = this.session();
    if (!confirmed) throw new AccountConfirmationChangedError();
    // Without the shared lock another tab can replace the cookie after auth/me.
    if (!globalThis.navigator?.locks) throw new Error('SESSION_LOCK_UNAVAILABLE');
    return this.withAuthLock(async () => {
      let response: Response;
      try { response = await this.request('auth/me'); }
      catch (error) {
        if (error instanceof AccountApiError && (error.status === 401 || error.status === 403)) {
          ++this.generation;
          this.session.set(null);
          throw new AccountConfirmationChangedError();
        }
        throw error;
      }
      const actual: unknown = await response.json();
      if (!isSession(actual) || this.session() !== confirmed ||
        actual.user.id !== confirmed.user.id || actual.session.id !== confirmed.session.id ||
        actual.session.installationId !== confirmed.session.installationId) {
        ++this.generation;
        this.csrf = null;
        this.session.set(isSession(actual) ? actual : null);
        throw new AccountConfirmationChangedError();
      }
      // The cookie may have changed since the cached token was acquired.
      this.csrf = null;
      await this.unsafe('account', 'DELETE', { currentPassword: password, confirmation: 'DELETE' });
      ++this.generation;
      this.session.set(null);
      this.csrf = null;
    });
  }

  /** Keep account-changing actions in other tabs out of a sync transaction. */
  async withVerifiedSyncSession<T>(userId: string, work: () => Promise<T>, allowUnbound = false): Promise<T> {
    if (!globalThis.navigator?.locks) throw new Error('SESSION_LOCK_UNAVAILABLE');
    return this.withAuthLock(async () => {
      const session = this.session();
      const binding = await this.binding.getOrCreate();
      if (!session || session.user.id !== userId || binding.pendingLogout ||
        (binding.userId !== userId && !(allowUnbound && binding.userId === null)) ||
        binding.installationId !== session.session.installationId) throw new Error('ACCOUNT_MISMATCH');
      const response = await this.request('auth/me');
      const actual: unknown = await response.json();
      if (!isSession(actual) || actual.user.id !== userId || actual.session.id !== session.session.id ||
        actual.session.installationId !== binding.installationId || this.session() !== session) throw new Error('ACCOUNT_MISMATCH');
      this.verifiedSyncUser = userId;
      try { return await work(); } finally { this.verifiedSyncUser = null; }
    });
  }

  /** Only use within withVerifiedSyncSession; account-changing actions hold the same lock. */
  async syncPost(userId: string, path: string, body: unknown): Promise<Response> {
    if (this.verifiedSyncUser !== userId || this.session()?.user.id !== userId ||
      !/^(?:imports|sync\/push|imports\/[0-9a-f-]+\/complete)$/.test(path)) throw new Error('ACCOUNT_MISMATCH');
    return this.unsafe(path, 'POST', body);
  }

  async renewSyncSession(userId: string): Promise<void> {
    if (this.verifiedSyncUser !== userId || this.session()?.user.id !== userId) throw new Error('ACCOUNT_MISMATCH');
    await this.unsafe('auth/session/renew', 'POST', {});
  }

  expireSyncSession(session: Session): void {
    if (this.session() !== session) return;
    ++this.generation;
    this.csrf = null;
    this.session.set(null);
  }

  private async withAuthLock<T>(work: () => Promise<T>): Promise<T> {
    if (!globalThis.navigator?.locks) return work();
    return navigator.locks.request('tracker-account-session', { mode: 'exclusive' }, work);
  }

  /** Reject read requests and responses if the session or workspace owner changed. */
  async syncRead(userId: string, path: string): Promise<Response> {
    const session = this.session();
    if (!session || session.user.id !== userId) throw new Error('ACCOUNT_MISMATCH');
    const verify = async (): Promise<void> => {
      const binding = await this.binding.getOrCreate();
      if (this.session() !== session || binding.pendingLogout ||
        binding.installationId !== session.session.installationId ||
        (binding.userId !== null && binding.userId !== userId)) throw new Error('ACCOUNT_MISMATCH');
    };
    await verify();
    const response = await this.request(path, { headers: { 'X-Sync-Protocol-Version': '1', 'X-Sync-Schema-Version': '1' } });
    await verify();
    return response;
  }

  private async finishPendingLogout(): Promise<void> {
    const binding = await this.binding.getOrCreate();
    if (binding.pendingLogout) await this.finishLogout();
  }

  private async finishLogout(): Promise<void> {
    try { await this.unsafe('auth/logout', 'POST', {}); }
    catch (error) { if (!(error instanceof AccountApiError) || error.status !== 401) throw error; }
    this.csrf = null;
    await db.transaction('rw', db.accountBinding, async () => {
      const binding = await db.accountBinding.get('binding');
      if (binding) await db.accountBinding.put({ ...binding, pendingLogout: false });
    });
    this.pendingLogout.set(false);
  }

  private async unsafe(path: string, method: 'POST' | 'DELETE', body: unknown): Promise<Response> {
    if (!this.csrf) {
      const response = await this.request('auth/csrf');
      const value: unknown = await response.json();
      if (!value || typeof value !== 'object' || typeof (value as Record<string, unknown>)['csrfToken'] !== 'string' || !(value as Record<string, unknown>)['csrfToken']) throw new Error('INVALID_CSRF');
      this.csrf = (value as { csrfToken: string }).csrfToken;
    }
    return this.request(path, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': this.csrf }, body: JSON.stringify(body) });
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await fetch(`/api/v1/${path}`, { ...init, credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 401 || response.status === 403) this.csrf = null;
    if (!response.ok) {
      let code: string | undefined;
      try {
        const value: unknown = await response.clone().json();
        if (value && typeof value === 'object' && 'error' in value && value.error && typeof value.error === 'object' &&
          'code' in value.error && typeof value.error.code === 'string') code = value.error.code;
      } catch { /* Non-JSON failures still retain their HTTP status. */ }
      throw new AccountApiError(response.status, code, response.headers.get('Retry-After'));
    }
    return response;
  }
}
