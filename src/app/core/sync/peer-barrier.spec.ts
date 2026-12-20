import { acquirePeerLease, listenForPeerStop, withPeersStopped } from './peer-barrier';

describe('peer barrier', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('requests stop and waits for the peer lease to drain before binding', async () => {
    const channels: Array<{ onmessage: ((event: { data: unknown }) => void) | null }> = [];
    class FakeChannel {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      constructor(_name: string) { channels.push(this); }
      postMessage(data: unknown) { for (const channel of channels) if (channel !== this) channel.onmessage?.({ data }); }
      close() { const index = channels.indexOf(this); if (index >= 0) channels.splice(index, 1); }
    }
    let releaseShared!: () => void;
    const sharedReleased = new Promise<void>(resolve => { releaseShared = resolve; });
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, options: { mode: string }, work: (lock: object) => Promise<unknown>) => {
      if (options.mode === 'exclusive') await sharedReleased;
      const result = await work({});
      if (options.mode === 'shared') releaseShared();
      return result;
    } } });
    let finishWrite!: () => void;
    const write = new Promise<void>(resolve => { finishWrite = resolve; });
    const release = await acquirePeerLease('workspace');
    const stop = vi.fn(async () => { await write; release(); });
    const close = listenForPeerStop(workspace => { if (workspace === 'workspace') void stop(); });
    const bind = vi.fn(async () => 'bound');
    const pending = withPeersStopped('workspace', bind);
    expect(stop).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(bind).not.toHaveBeenCalled();
    finishWrite();
    expect(await pending).toBe('bound');
    expect(bind).toHaveBeenCalledOnce();
    close();
  });

  it('fails closed when cross-tab coordination is unavailable', async () => {
    vi.stubGlobal('navigator', {});
    const bind = vi.fn();
    await expect(withPeersStopped('workspace', bind)).rejects.toThrow('PEER_STOP_UNAVAILABLE');
    expect(bind).not.toHaveBeenCalled();
  });

  it('does not bind if a peer cannot release its lock before the deadline', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('BroadcastChannel', class { postMessage() {} close() {} });
      vi.stubGlobal('navigator', { locks: { request: (_name: string, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')))) } });
      const bind = vi.fn();
      const pending = expect(withPeersStopped('workspace', bind)).rejects.toThrow('PEER_STOP_UNCONFIRMED');
      await vi.advanceTimersByTimeAsync(5000);
      await pending;
      expect(bind).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});
