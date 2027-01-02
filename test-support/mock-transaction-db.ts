const KEYS: Record<string, string[]> = {
  periodDays: ['dateKey'], cyclePredictions: ['id'], cycleSettings: ['id'], logEntries: ['dateKey'], profileSettings: ['id'],
  syncMetadata: ['id'], syncEntities: ['entityKey'], syncChanges: ['changeId'], syncTombstones: ['tombstoneId'], syncConflicts: ['conflictId'],
  accountBinding: ['id'], serverSyncState: ['userId'], serverEntities: ['userId', 'kind', 'entityId'], serverOutbox: ['mutationId'],
  serverConflicts: ['conflictId'], localImports: ['importId'], localImportItems: ['importId', 'itemId'],
};
type Row = Record<string, unknown>;
const clone = <T>(value: T): T => structuredClone(value);
export function createTransactionDb() {
  let data = new Map<string, Map<string, Row>>();
  let failingTable: string | null = null;
  let writesBeforeFailure = 0;
  const key = (value: unknown) => JSON.stringify(value);
  const tables = Object.keys(KEYS).map((name) => {
    const getRows = () => {
      let rows = data.get(name);
      if (!rows) { rows = new Map(); data.set(name, rows); }
      return rows;
    };
    const write = (row: Row, add: boolean) => {
      if (failingTable === name && writesBeforeFailure-- === 0) { failingTable = null; throw new Error('SIMULATED_WRITE_FAILURE'); }
      const parts = KEYS[name].map((field) => row[field]);
      const id = key(parts.length === 1 ? parts[0] : parts);
      if (add && getRows().has(id)) throw new Error('DUPLICATE_KEY');
      getRows().set(id, clone(row));
    };
    return {
      name,
      async get(id: unknown) { const row = getRows().get(key(id)); return row ? clone(row) : undefined; },
      async toArray() { return Array.from(getRows().values(), clone); },
      async count() { return getRows().size; },
      async add(row: Row) { write(row, true); },
      async put(row: Row) { write(row, false); },
      async delete(id: unknown) { if (failingTable === name) { failingTable = null; throw new Error('SIMULATED_WRITE_FAILURE'); } getRows().delete(key(id)); },
      where(index: string) {
        const fields = index.startsWith('[') ? index.slice(1, -1).split('+') : [index];
        return { equals(value: unknown) { return { async toArray() {
          return Array.from(getRows().values()).filter((row) => key(fields.length === 1 ? row[fields[0]] : fields.map((field) => row[field])) === key(value)).map(clone);
        } }; } };
      },
    };
  });
  const byName = Object.fromEntries(tables.map((table) => [table.name, table]));
  return {
    ...byName, tables,
    table(name: string) { return byName[name]; },
    async transaction<T>(_mode: string, _tables: unknown, fn: () => Promise<T>): Promise<T> {
      const before = clone(data);
      try { return await fn(); } catch (error) { data = before; throw error; }
    },
    reset() { data = new Map(); failingTable = null; writesBeforeFailure = 0; },
    failNextWrite(name: string) { failingTable = name; writesBeforeFailure = 0; },
    failWriteAfter(name: string, count: number) { failingTable = name; writesBeforeFailure = count; },
  };
}
export const mockTransactionDb = createTransactionDb();
