import { validateMutationPayload, type MutationDto } from '../contracts/push.dto';
import type { SyncItem } from '../contracts/sync';
import { canonicalJson } from './canonical-json';

export type MutationDecision =
  | { outcome: 'apply' }
  | { outcome: 'noop'; revision: string }
  | { outcome: 'conflict'; code: 'LOGICAL_RECORD_CONFLICT' | 'REVISION_CONFLICT' }
  | { outcome: 'rejected'; code: 'INVALID_MUTATION' };

function comparable(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const record = payload as Record<string, unknown>;
  const { clientCreatedAt: _created, clientUpdatedAt: _updated, ...content } = record;
  return Array.isArray(content.symptoms)
    ? { ...content, symptoms: [...content.symptoms].sort() }
    : content;
}

/** Decide only the domain transition. Caller validates identity and holds the account lock. */
export function decideMutation(mutation: MutationDto, current: SyncItem | null, importTombstone = false): MutationDecision {
  if (!validateMutationPayload(mutation)) return { outcome: 'rejected', code: 'INVALID_MUTATION' };
  if ((mutation.operation === 'create' && mutation.expectedRevision !== null) ||
      (mutation.operation !== 'create' && mutation.expectedRevision === null &&
        !(mutation.operation === 'delete' && importTombstone))) {
    return { outcome: 'rejected', code: 'INVALID_MUTATION' };
  }
  if (!current) {
    return mutation.operation === 'create' || (mutation.operation === 'delete' && importTombstone && mutation.expectedRevision === null)
      ? { outcome: 'apply' }
      : { outcome: 'conflict', code: 'REVISION_CONFLICT' };
  }
  if (current.kind !== mutation.kind || current.entityId !== mutation.entityId) throw new Error('Mismatched current entity');
  if (current.deletedAt !== null) {
    if (mutation.operation === 'delete') return { outcome: 'noop', revision: current.revision };
    if (mutation.operation === 'restore' && mutation.expectedRevision === current.revision) return { outcome: 'apply' };
    return { outcome: 'conflict', code: 'REVISION_CONFLICT' };
  }
  if (mutation.operation !== 'delete' && mutation.operation !== 'restore' &&
      canonicalJson(comparable(current.payload)) === canonicalJson(comparable(mutation.payload))) {
    return { outcome: 'noop', revision: current.revision };
  }
  if (mutation.operation === 'create') return { outcome: 'conflict', code: 'LOGICAL_RECORD_CONFLICT' };
  if (mutation.operation !== 'restore' && mutation.expectedRevision === current.revision) return { outcome: 'apply' };
  return { outcome: 'conflict', code: 'REVISION_CONFLICT' };
}
