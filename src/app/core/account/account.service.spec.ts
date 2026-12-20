import { TestBed } from '@angular/core/testing';
import { mockTransactionDb as db } from '../../../../test-support/mock-transaction-db';
import { AccountBindingService } from '../db/account-binding.service';
import { AccountService } from './account.service';

vi.mock('../db/tracker-db', async () => ({ db: (await import('../../../../test-support/mock-transaction-db')).mockTransactionDb }));
const binding = { id: 'binding', userId: 'owner', installationId: '55555555-5555-4555-8555-555555555555', workspaceId: 'workspace', transportMode: 'https', schemaVersion: 5, pendingLogout: false, localSequence: 3 };
const session = { user: { id: '11111111-1111-4111-8111-111111111111', email: 'test@example.test', emailVerifiedAt: null }, session: { id: '22222222-2222-4222-8222-222222222222', installationId: binding.installationId, idleExpiresAt: '2026-11-05T00:00:00Z', absoluteExpiresAt: '2026-12-01T00:00:00Z' } };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

describe('AccountService', () => {
  beforeEach(async () => {
    db.reset(); await db['accountBinding'].put(binding);
    TestBed.configureTestingModule({ providers: [{ provide: AccountBindingService, useValue: { getOrCreate: () => db['accountBinding'].get('binding') } }] });
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.unstubAllGlobals(); });

  it('gets a fresh CSRF token after login without binding or uploading local data', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ csrfToken: 'before' })).mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ csrfToken: 'after' })).mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const service = TestBed.inject(AccountService);
    await service.login({ email: 'test@example.test', password: 'a sufficiently long password' });
    expect(service.session()?.user.email).toBe('test@example.test');
    expect(await db['accountBinding'].get('binding')).toEqual(binding);
    await service.logout();
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/api/v1/auth/csrf','/api/v1/auth/login','/api/v1/auth/csrf','/api/v1/auth/logout']);
    expect(fetchMock.mock.calls[1][1].headers['X-CSRF-Token']).toBe('before');
    expect(fetchMock.mock.calls[3][1].headers['X-CSRF-Token']).toBe('after');
    expect((await db['accountBinding'].get('binding'))?.['userId']).toBe('owner');
  });

  it('persists offline logout and finishes it before any session restore', async () => {
    const service = TestBed.inject(AccountService);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await expect(service.logout()).rejects.toThrow('offline');
    expect((await db['accountBinding'].get('binding'))?.['pendingLogout']).toBe(true);
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ csrfToken: 'token' })).mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await service.restore();
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/api/v1/auth/csrf','/api/v1/auth/logout']);
    expect((await db['accountBinding'].get('binding'))?.['pendingLogout']).toBe(false);
    expect(service.session()).toBeNull();
  });

  it('refreshes CSRF only on the next manual login after failed credentials and session expiry', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ csrfToken: 'first' }))
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'expired-session-token' }))
      .mockResolvedValueOnce(json({}, 403))
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ csrfToken: 'fresh' }))
      .mockResolvedValueOnce(json(session));
    vi.stubGlobal('fetch', fetchMock);
    const service = TestBed.inject(AccountService);
    const credentials = { email: 'test@example.test', password: 'a sufficiently long password' };
    await expect(service.login(credentials)).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expect(service.login(credentials)).rejects.toMatchObject({ status: 403 });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    await service.login(credentials);
    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      '/api/v1/auth/csrf', '/api/v1/auth/login', '/api/v1/auth/csrf',
      '/api/v1/auth/login', '/api/v1/auth/me', '/api/v1/auth/csrf', '/api/v1/auth/login',
    ]);
    expect(fetchMock.mock.calls.filter(call => call[0] === '/api/v1/auth/login').map(call => call[1].headers['X-CSRF-Token']))
      .toEqual(['first', 'expired-session-token', 'fresh']);
    expect(service.session()).toEqual(session);
  });

  it('restores a valid existing session after a forbidden login without claiming the supplied credentials succeeded', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ csrfToken: 'token' }))
      .mockResolvedValueOnce(json({}, 403)).mockResolvedValueOnce(json(session));
    vi.stubGlobal('fetch', fetchMock);
    const service = TestBed.inject(AccountService);
    await expect(service.login({ email: 'another@example.test', password: 'unverified' })).rejects.toThrow('EXISTING_SESSION_RESTORED');
    expect(service.session()).toEqual(session);
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/api/v1/auth/csrf', '/api/v1/auth/login', '/api/v1/auth/me']);
    expect(await db['accountBinding'].get('binding')).toEqual(binding);
  });

  it('does not restore a session from a different installation after a forbidden login', async () => {
    const other = { ...session, session: { ...session.session, installationId: '66666666-6666-4666-8666-666666666666' } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json({ csrfToken: 'token' }))
      .mockResolvedValueOnce(json({}, 403)).mockResolvedValueOnce(json(other)));
    const service = TestBed.inject(AccountService);
    await expect(service.login({ email: 'test@example.test', password: 'unverified' })).rejects.toMatchObject({ status: 403 });
    expect(service.session()).toBeNull();
  });

  it('does not automatically retry registration after a CSRF failure', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ csrfToken: 'old' })).mockResolvedValueOnce(json({}, 403))
      .mockResolvedValueOnce(json({ csrfToken: 'new' })).mockResolvedValueOnce(json({ message: 'ok' }, 202));
    vi.stubGlobal('fetch', fetchMock);
    const service = TestBed.inject(AccountService);
    const credentials = { email: 'test@example.test', password: 'a sufficiently long password' };
    await expect(service.register(credentials)).rejects.toMatchObject({ status: 403 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await service.register(credentials);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[3][1].headers['X-CSRF-Token']).toBe('new');
  });

  it('refuses sync requests for a different workspace owner', async () => {
    const service = TestBed.inject(AccountService);
    service.session.set(session);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(service.syncRead(session.user.id, 'sync/state')).rejects.toThrow('ACCOUNT_MISMATCH');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses sync requests while a logout is pending in another tab', async () => {
    await db['accountBinding'].put({ ...binding, userId: session.user.id, pendingLogout: true });
    const service = TestBed.inject(AccountService);
    service.session.set(session);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(service.syncRead(session.user.id, 'sync/state')).rejects.toThrow('ACCOUNT_MISMATCH');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('discards a response when the session changes while it is in flight', async () => {
    await db['accountBinding'].put({ ...binding, userId: session.user.id });
    const service = TestBed.inject(AccountService);
    service.session.set(session);
    let respond!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { respond = resolve; });
    const fetchMock = vi.fn().mockReturnValue(response);
    vi.stubGlobal('fetch', fetchMock);
    const pending = service.syncRead(session.user.id, 'sync/state');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    service.session.set(null);
    respond(json({}));
    await expect(pending).rejects.toThrow('ACCOUNT_MISMATCH');
  });

  it('holds the session lock across verified sync work and queues logout', async () => {
    let tail: Promise<unknown> = Promise.resolve();
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, work: () => Promise<unknown>) => {
      const next = tail.then(work);
      tail = next.catch(() => undefined);
      return next;
    } } });
    await db['accountBinding'].put({ ...binding, userId: session.user.id });
    const service = TestBed.inject(AccountService);
    service.session.set(session);
    const fetchMock = vi.fn().mockResolvedValueOnce(json(session)).mockResolvedValueOnce(json({ csrfToken: 'token' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    let finish!: () => void;
    const pause = new Promise<void>(resolve => { finish = resolve; });
    const work = vi.fn(() => pause);
    const sync = service.withVerifiedSyncSession(session.user.id, work);
    await vi.waitFor(() => expect(work).toHaveBeenCalledOnce());
    const logout = service.logout();
    expect(service.session()).toEqual(session);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    finish();
    await sync;
    await logout;
    expect(service.session()).toBeNull();
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/api/v1/auth/me', '/api/v1/auth/csrf', '/api/v1/auth/logout']);
  });

  it('does not run sync work if the server session belongs to another account', async () => {
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, work: () => Promise<unknown>) => work() } });
    await db['accountBinding'].put({ ...binding, userId: session.user.id });
    const service = TestBed.inject(AccountService);
    service.session.set(session);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ ...session, user: { ...session.user, id: '33333333-3333-4333-8333-333333333333' } })));
    const work = vi.fn();
    await expect(service.withVerifiedSyncSession(session.user.id, work)).rejects.toThrow('ACCOUNT_MISMATCH');
    expect(work).not.toHaveBeenCalled();
  });

  it('refuses deletion after another tab switches to an account with the same password', async () => {
    let tail: Promise<unknown> = Promise.resolve();
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, work: () => Promise<unknown>) => {
      const next = tail.then(work);
      tail = next.catch(() => undefined);
      return next;
    } } });
    const service = TestBed.inject(AccountService);
    service.session.set(session);
    const accountB = { ...session, user: { ...session.user, id: '33333333-3333-4333-8333-333333333333', email: 'b@example.test' },
      session: { ...session.session, id: '44444444-4444-4444-8444-444444444444' } };
    const fetchMock = vi.fn().mockResolvedValueOnce(json(accountB));
    vi.stubGlobal('fetch', fetchMock);
    await expect(service.deleteAccount('same password for both accounts')).rejects.toThrow('ACCOUNT_CONFIRMATION_CHANGED');
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/api/v1/auth/me']);
    expect(service.session()).toEqual(accountB);
  });

  it('does not delete B after a second tab logs out A and logs in B with the same password', async () => {
    let tail: Promise<unknown> = Promise.resolve();
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, work: () => Promise<unknown>) => {
      const next = tail.then(work);
      tail = next.catch(() => undefined);
      return next;
    } } });
    const accountB = { ...session, user: { ...session.user, id: '33333333-3333-4333-8333-333333333333', email: 'b@example.test' },
      session: { ...session.session, id: '44444444-4444-4444-8444-444444444444' } };
    let cookieSession: typeof session | null = session;
    const samePassword = 'same password for both accounts';
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/auth/csrf') return json({ csrfToken: 'csrf' });
      if (url === '/api/v1/auth/logout') { cookieSession = null; return new Response(null, { status: 204 }); }
      if (url === '/api/v1/auth/login') {
        expect(JSON.parse(String(init?.body))).toMatchObject({ email: 'b@example.test', password: samePassword });
        cookieSession = accountB;
        return json(accountB);
      }
      if (url === '/api/v1/auth/me') return json(cookieSession);
      throw new Error(`Unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const firstTab = TestBed.inject(AccountService);
    const secondTab = TestBed.runInInjectionContext(() => new AccountService());
    firstTab.session.set(session); secondTab.session.set(session);
    await secondTab.logout();
    await secondTab.login({ email: 'b@example.test', password: samePassword });
    await expect(firstTab.deleteAccount(samePassword)).rejects.toThrow('ACCOUNT_CONFIRMATION_CHANGED');
    expect(firstTab.session()).toEqual(accountB);
    expect(fetchMock.mock.calls.some(call => call[0] === '/api/v1/account')).toBe(false);
  });

  it('requires a new confirmation if the same account has a different server session', async () => {
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, work: () => Promise<unknown>) => work() } });
    const service = TestBed.inject(AccountService);
    service.session.set(session);
    const renewedSession = { ...session, session: { ...session.session, id: '44444444-4444-4444-8444-444444444444' } };
    const fetchMock = vi.fn().mockResolvedValueOnce(json(renewedSession));
    vi.stubGlobal('fetch', fetchMock);
    await expect(service.deleteAccount('same password for both accounts')).rejects.toThrow('ACCOUNT_CONFIRMATION_CHANGED');
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/api/v1/auth/me']);
    expect(service.session()).toEqual(renewedSession);
  });

  it.each(['different account', 'new session for same account'])('rejects %s while awaiting the lock', async (change) => {
    let release!: () => void;
    const locked = new Promise<void>(resolve => { release = resolve; });
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, work: () => Promise<unknown>) => {
      await locked;
      return work();
    } } });
    const service = TestBed.inject(AccountService);
    service.session.set(session);
    const changed = { ...session,
      user: change === 'different account' ? { ...session.user, id: '33333333-3333-4333-8333-333333333333' } : session.user,
      session: { ...session.session, id: '44444444-4444-4444-8444-444444444444' } };
    const fetchMock = vi.fn().mockResolvedValue(json(changed));
    vi.stubGlobal('fetch', fetchMock);
    const pending = service.deleteAccount('same password for both accounts');
    service.session.set(changed);
    release();
    await expect(pending).rejects.toThrow('ACCOUNT_CONFIRMATION_CHANGED');
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/api/v1/auth/me']);
    expect(service.session()).toEqual(changed);
  });

  it('deletes the confirmed account with fresh CSRF before local binding', async () => {
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, work: () => Promise<unknown>) => work() } });
    await db['accountBinding'].put({ ...binding, userId: null, transportMode: 'local' });
    const service = TestBed.inject(AccountService);
    service.session.set(session);
    const fetchMock = vi.fn().mockResolvedValueOnce(json(session)).mockResolvedValueOnce(json({ csrfToken: 'fresh' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await service.deleteAccount('same password for both accounts');
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/api/v1/auth/me', '/api/v1/auth/csrf', '/api/v1/account']);
    expect(fetchMock.mock.calls[2][1]).toMatchObject({ method: 'DELETE', headers: { 'X-CSRF-Token': 'fresh' },
      body: JSON.stringify({ currentPassword: 'same password for both accounts', confirmation: 'DELETE' }) });
    expect(service.session()).toBeNull();
    expect((await db['accountBinding'].get('binding'))?.['userId']).toBeNull();
  });

  it('fails closed without the shared lock', async () => {
    vi.stubGlobal('navigator', {});
    const service = TestBed.inject(AccountService);
    service.session.set(session);
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    await expect(service.deleteAccount('same password for both accounts')).rejects.toThrow('SESSION_LOCK_UNAVAILABLE');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('clears the displayed session when the server session has expired', async () => {
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, work: () => Promise<unknown>) => work() } });
    const service = TestBed.inject(AccountService);
    service.session.set(session);
    const fetchMock = vi.fn().mockResolvedValue(json({}, 401)); vi.stubGlobal('fetch', fetchMock);
    await expect(service.deleteAccount('same password for both accounts')).rejects.toThrow('ACCOUNT_CONFIRMATION_CHANGED');
    expect(service.session()).toBeNull();
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/api/v1/auth/me']);
  });
});
