/** Run at most one coordinator for a workspace across tabs. */
export async function withWorkspaceLock(workspaceId: string, work: () => Promise<void>): Promise<boolean> {
  if (!workspaceId || !globalThis.navigator?.locks) throw new Error('WORKSPACE_LOCK_UNAVAILABLE');
  return navigator.locks.request(`tracker-sync:${workspaceId}`, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await work();
    return true;
  });
}
