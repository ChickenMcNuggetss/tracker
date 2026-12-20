import { withWorkspaceLock } from './workspace-lock';

describe('workspace lock', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('does not run a second coordinator while the lock is held', async () => {
    let held = false;
    const locks = { request: async (_name: string, _options: unknown, callback: (lock: object | null) => Promise<boolean>) => {
      if (held) return callback(null);
      held = true;
      try { return await callback({}); } finally { held = false; }
    } };
    vi.stubGlobal('navigator', { locks });
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const first = withWorkspaceLock('workspace', () => wait);
    const secondWork = vi.fn(async () => {});
    expect(await withWorkspaceLock('workspace', secondWork)).toBe(false);
    expect(secondWork).not.toHaveBeenCalled();
    release(); expect(await first).toBe(true);
    expect(await withWorkspaceLock('workspace', secondWork)).toBe(true);
  });
  it('fails closed if the browser cannot coordinate tabs', async () => {
    vi.stubGlobal('navigator', {});
    await expect(withWorkspaceLock('workspace', async () => {})).rejects.toThrow('WORKSPACE_LOCK_UNAVAILABLE');
  });
});
