import type { LocalImportItemRecord } from './tracker-db';

export interface ImportRevisionBase { revision: string; deleted: boolean }
export const isServerRevision = (value: unknown): value is string => typeof value === 'string' &&
  /^[1-9]\d*$/.test(value) && BigInt(value) <= 9223372036854775807n;

/** A receipt proves a revision and deletion state, but does not prove the server payload. */
export function importReceiptBase(item: LocalImportItemRecord): ImportRevisionBase | null {
  const mutation = item.frozenMutation;
  const receipt = item.serverResult;
  const resolved = item.reviewAttempts?.at(-1);
  if (item.status === 'conflict' && resolved?.result && (resolved.result.outcome === 'applied' || resolved.result.outcome === 'noop') &&
    isServerRevision(resolved.result.acceptedRevision) && resolved.result.mutationId === resolved.mutation.mutationId &&
    resolved.mutation.resolvesMutationId === item.mutationId && resolved.mutation.kind === item.kind && resolved.mutation.entityId === item.entityId &&
    isServerRevision(resolved.mutation.expectedRevision) && !resolved.mutation.importId && !resolved.mutation.importItemId &&
    receipt?.outcome === 'conflict' && receipt.mutationId === item.mutationId && mutation?.mutationId === item.mutationId &&
    mutation.importId === item.importId && mutation.importItemId === item.itemId) {
    return { revision: resolved.result.acceptedRevision, deleted: resolved.mutation.operation === 'delete' };
  }
  if ((item.status !== 'applied' && item.status !== 'noop') || !isServerRevision(item.acknowledgedRevision) ||
    !receipt || receipt.outcome !== item.status || receipt.mutationId !== item.mutationId ||
    receipt.acceptedRevision !== item.acknowledgedRevision || !mutation ||
    mutation.mutationId !== item.mutationId || mutation.importId !== item.importId ||
    mutation.importItemId !== item.itemId || mutation.kind !== item.kind || mutation.entityId !== item.entityId ||
    !((mutation.operation === 'create' && mutation.expectedRevision === null && item.operation === 'upsert' && mutation.payload !== null &&
      typeof mutation.payload === 'object' && !Array.isArray(mutation.payload)) ||
      ((mutation.operation === 'update' || mutation.operation === 'restore') && isServerRevision(mutation.expectedRevision) &&
        item.operation === 'upsert' && mutation.payload !== null && typeof mutation.payload === 'object' && !Array.isArray(mutation.payload)) ||
      (mutation.operation === 'delete' && (mutation.expectedRevision === null || isServerRevision(mutation.expectedRevision)) && item.operation === 'delete' && mutation.payload === null))) return null;
  return { revision: item.acknowledgedRevision, deleted: mutation.operation === 'delete' };
}
