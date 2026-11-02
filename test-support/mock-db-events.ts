type DatabaseEvent = 'blocked' | 'versionchange' | 'ready';
type Listener = () => void | boolean;

/** A small Dexie event harness shared by storage tests. */
export function createMockDbEvents() {
  const listeners = new Map<DatabaseEvent, Set<Listener>>();
  function on(event: DatabaseEvent): { unsubscribe: (listener: Listener) => void };
  function on(event: DatabaseEvent, listener: Listener, sticky?: boolean): void;
  function on(event: DatabaseEvent, listener?: Listener, _sticky?: boolean): void | { unsubscribe: (listener: Listener) => void } {
    if (!listener) return { unsubscribe: (subscriber) => listeners.get(event)?.delete(subscriber) };
    let subscribers = listeners.get(event);
    if (!subscribers) {
      subscribers = new Set();
      listeners.set(event, subscribers);
    }
    subscribers.add(listener);
  }
  return {
    on,
    emit(event: DatabaseEvent): void {
      for (const listener of listeners.get(event) ?? []) listener();
    },
    clear(): void { listeners.clear(); },
    close: vi.fn(),
  };
}

export const mockDbEvents = createMockDbEvents();
