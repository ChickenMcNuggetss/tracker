const CHANNEL = 'tracker-peer-stop-v1';
const lockName = (workspaceId: string) => `tracker-peer-v1:${workspaceId}`;

/** A live peer keeps a shared lock until it has disconnected and drained its writes. */
export async function acquirePeerLease(workspaceId: string): Promise<() => void> {
  if (!navigator.locks) throw new Error('PEER_STOP_UNAVAILABLE');
  let release!: () => void;
  let acquired!: (value: boolean) => void;
  let failed!: (error: unknown) => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<boolean>((resolve, reject) => { acquired = resolve; failed = reject; });
  void navigator.locks.request(lockName(workspaceId), { mode: 'shared', ifAvailable: true }, async lock => {
    acquired(!!lock);
    if (lock) await held;
  }).catch(failed);
  if (!await ready) throw new Error('PEER_STOP_IN_PROGRESS');
  return release;
}

/** Request all current peers to stop and hold the exclusive barrier during binding. */
export async function withPeersStopped<T>(workspaceId: string, work: () => Promise<T>): Promise<T> {
  if (!navigator.locks || typeof BroadcastChannel === 'undefined') throw new Error('PEER_STOP_UNAVAILABLE');
  const channel = new BroadcastChannel(CHANNEL);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    channel.postMessage({ type: 'stop', workspaceId });
    try {
      return await navigator.locks.request(lockName(workspaceId), { mode: 'exclusive', signal: controller.signal }, async () => {
        clearTimeout(timer);
        return work();
      });
    } catch (error) {
      if (controller.signal.aborted) throw new Error('PEER_STOP_UNCONFIRMED');
      throw error;
    }
  } finally { clearTimeout(timer); channel.close(); }
}

export function listenForPeerStop(stop: (workspaceId: string) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = event => {
    const value: unknown = event.data;
    if (value && typeof value === 'object' && 'type' in value && value.type === 'stop' &&
      'workspaceId' in value && typeof value.workspaceId === 'string') stop(value.workspaceId);
  };
  return () => channel.close();
}
