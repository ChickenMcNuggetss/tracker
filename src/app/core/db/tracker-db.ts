import { PredictionResult } from 'cyclia';
import Dexie, { type EntityTable, type Table } from 'dexie';

export const TRACKER_DB_NAME = 'TrackerApp';
export const TRACKER_DB_VERSION = 5;

export interface PeriodDayRecord {
  dateKey: string;
  year: number;
  month: number;
  createdAt: string;
  updatedAt: string;
}

export interface CycleSettingsRecord {
  id: 'default';
  cycleLength: number;
  periodLength: number;
  updatedAt: string;
}

export type FlowIntensity = 'none' | 'light' | 'medium' | 'heavy';
export type SymptomKey = 'cramps' | 'headache' | 'bloating' | 'acne' | 'tender' | 'fatigue';
export type MoodKey = 'happy' | 'calm' | 'sensitive' | 'low' | 'irritated';

export interface CycleLogRecord {
  dateKey: string;
  flowIntensity: FlowIntensity;
  symptoms: SymptomKey[];
  mood: MoodKey;
  sexualActivity: boolean;
  vaginalDischarge: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface Prediction {
  nextPeriod: PredictionResult;
  ovulation: PredictionResult;
}

export type ThemeMode = 'light' | 'dark';

export interface ProfileSettingsType {
  id: 'default';
  language: string;
  theme: ThemeMode;
  updatedAt: string;
}

export type CyclePredictionType = Prediction & { id: 'default'; updatedAt: string; periodStarts?: string[] };

export type SyncEntityKind = 'periodDay' | 'cycleSettings' | 'logEntry' | 'profileSettings';

export interface SyncMetadataRecord {
  id: 'sync';
  deviceId: string;
  datasetVersion: number;
  lastSyncedAt: string | null;
  protocolVersion: number;
  updatedAt: string;
}

export interface SyncEntityRecord {
  entityKey: string;
  kind: SyncEntityKind;
  entityId: string;
  deviceId: string;
  entityVersion: number;
  datasetVersion: number;
  updatedAt: string;
  deletedAt: string | null;
  payload: string;
}

export interface SyncChangeRecord {
  changeId: string;
  kind: SyncEntityKind;
  entityId: string;
  operation: 'upsert' | 'delete';
  deviceId: string;
  entityVersion: number;
  datasetVersion: number;
  createdAt: string;
  updatedAt: string;
  payload: string;
  status: 'pending' | 'sent' | 'acked' | 'failed';
  attempts: number;
  lastAttemptAt: string | null;
  acknowledgedAt: string | null;
  lastError?: string | null;
}

export type ServerEntityKind = 'periodDay' | 'cycleSettings' | 'logEntry';
export interface AccountBindingRecord {
  id: 'binding'; userId: string | null; installationId: string; workspaceId: string;
  transportMode: 'local' | 'peer' | 'https'; schemaVersion: number;
  pendingLogout: boolean; localSequence: number;
}
export interface ServerSyncStateRecord {
  userId: string; epoch: string | null; cursor: string; targetRevision: string | null;
  lastSuccessfulSyncAt: string | null; bootstrapState: string; leaseOwner?: string; leaseExpiresAt?: string;
  bootstrapOrigin?: 'empty-device'; workspaceId?: string; installationId?: string;
}
export interface ServerEntityRecord {
  userId: string; kind: ServerEntityKind; entityId: string; revision: string;
  deletedAt: string | null; payload: unknown | null;
}
export interface ServerOutboxRecord {
  mutationId: string; workspaceId: string; userId: string | null; kind: ServerEntityKind;
  entityId: string; operation: 'upsert' | 'delete'; expectedRevision: string | null;
  payload: unknown | null; predecessorMutationId: string | null; localSequence: number;
  importId: string | null; itemId: string | null;
  status: 'draft' | 'pending' | 'sending' | 'acknowledged' | 'conflict' | 'rejected' | 'superseded' | 'excluded';
  attempts: number; nextAttemptAt: string | null; lastErrorCode: string | null;
  lastErrorFields: string[]; acknowledgedRevision: string | null;
  /** Server deletion state at expectedRevision; null means not known or not yet resolved. */
  baseDeleted?: boolean | null;
  frozenMutation?: import('../account/api-types').components['schemas']['Mutation'];
  frozenEpoch?: string;
  serverResult?: import('../account/api-types').components['schemas']['MutationResult'];
}
export interface ServerConflictRecord {
  conflictId: string; userId: string; workspaceId: string; mutationId: string;
  kind: ServerEntityKind; entityId: string; baseRevision: string | null; basePayload: unknown;
  localCandidate: unknown; serverCandidate: unknown; serverRevision: string; serverDeletedAt: string | null;
  status: 'unresolved' | 'resolved'; createdAt: string; resolvedAt: string | null; resolutionMutationId: string | null;
}
export interface LocalImportRecord {
  importId: string; workspaceId: string; userId: string | null; manifestHash: string; count: number;
  state: string; progress: number; sourceVersion: number; exportedBackupAt: string | null; completedAt: string | null;
  epoch?: string; installationId?: string; localSequenceBoundary?: number;
  manifest?: Array<{ itemId: string; mutationId: string; requestHash: string }>;
  recoveryOf?: string;
  recoveryBases?: Array<{ kind: ServerEntityKind; entityId: string; revision: string | null; deleted: boolean }>;
  recoveryExcluded?: Array<{ kind: ServerEntityKind; entityId: string; operation: 'upsert' | 'delete'; payload: unknown | null }>;
}
export interface LocalImportItemRecord {
  importId: string; itemId: string; kind: ServerEntityKind; entityId: string; operation: 'upsert' | 'delete';
  payload: unknown | null; validation: string; mutationId: string; status: string; acknowledgedRevision: string | null;
  frozenMutation?: import('../account/api-types').components['schemas']['Mutation'];
  serverResult?: import('../account/api-types').components['schemas']['MutationResult'];
  /** Receipt recovered by replay; it never replaces the originally stored result. */
  recoveredReceipt?: import('../account/api-types').components['schemas']['MutationResult'];
  receiptRecoveryChecked?: boolean;
  /** Immutable review attempts, separate from the original manifest mutation. */
  reviewAttempts?: ImportReviewAttempt[];
  exclusion?: { reasonCode: 'USER_EXCLUDED'; confirmed: boolean };
}

export interface ImportReviewAttempt {
  choice: 'local' | 'server';
  mutation: import('../account/api-types').components['schemas']['Mutation'];
  requestHash: string;
  result?: import('../account/api-types').components['schemas']['MutationResult'];
}

export interface SyncTombstoneRecord {
  tombstoneId: string;
  kind: SyncEntityKind;
  entityId: string;
  deviceId: string;
  entityVersion: number;
  deletedAt: string;
  updatedAt: string;
}

export interface SyncConflictRecord {
  conflictId: string;
  kind: SyncEntityKind;
  entityId: string;
  localChangeId: string;
  remoteChangeId: string;
  localPayload: string;
  remotePayload: string;
  resolution: 'unresolved' | 'local' | 'remote';
  resolvedChangeId: string | null;
  reason: string;
  resolvedAt: string;
}

const db = new Dexie(TRACKER_DB_NAME) as Dexie & {
  periodDays: EntityTable<PeriodDayRecord, 'dateKey'>;
  cyclePredictions: EntityTable<CyclePredictionType, 'id'>;
  cycleSettings: EntityTable<CycleSettingsRecord, 'id'>;
  logEntries: EntityTable<CycleLogRecord, 'dateKey'>;
  profileSettings: EntityTable<ProfileSettingsType, 'id'>;
  syncMetadata: EntityTable<SyncMetadataRecord, 'id'>;
  syncEntities: EntityTable<SyncEntityRecord, 'entityKey'>;
  syncChanges: EntityTable<SyncChangeRecord, 'changeId'>;
  syncTombstones: EntityTable<SyncTombstoneRecord, 'tombstoneId'>;
  syncConflicts: EntityTable<SyncConflictRecord, 'conflictId'>;
  accountBinding: EntityTable<AccountBindingRecord, 'id'>;
  serverSyncState: EntityTable<ServerSyncStateRecord, 'userId'>;
  serverEntities: Table<ServerEntityRecord, [string, ServerEntityKind, string]>;
  serverOutbox: EntityTable<ServerOutboxRecord, 'mutationId'>;
  serverConflicts: EntityTable<ServerConflictRecord, 'conflictId'>;
  localImports: EntityTable<LocalImportRecord, 'importId'>;
  localImportItems: Table<LocalImportItemRecord, [string, string]>;
};

db.version(4).stores({
  periodDays: 'dateKey, [year+month], updatedAt',
  cyclePredictions: 'id, updatedAt',
  cycleSettings: 'id, updatedAt',
  logEntries: 'dateKey, updatedAt',
  profileSettings: 'id, updatedAt',
  syncMetadata: 'id, updatedAt',
  syncEntities: 'entityKey, kind, entityId, updatedAt, datasetVersion, deletedAt',
  syncChanges: 'changeId, kind, entityId, updatedAt, status, datasetVersion',
  syncTombstones: 'tombstoneId, kind, entityId, deletedAt, updatedAt',
  syncConflicts: 'conflictId, kind, entityId, resolution, resolvedAt',
}).upgrade(async (transaction) => {
  await transaction.table('syncConflicts').toCollection().modify((conflict: Partial<SyncConflictRecord>) => {
    if (!conflict.resolution) {
      conflict.resolution = conflict.resolvedChangeId === conflict.remoteChangeId ? 'remote' : 'local';
    }
    conflict.localPayload ??= '';
    conflict.remotePayload ??= '';
    conflict.resolvedChangeId ??= null;
  });
});

db.version(TRACKER_DB_VERSION).stores({
  accountBinding: 'id',
  serverSyncState: 'userId',
  serverEntities: '[userId+kind+entityId], revision',
  serverOutbox: 'mutationId, [userId+status], [kind+entityId], localSequence',
  serverConflicts: 'conflictId, [userId+status]',
  localImports: 'importId',
  localImportItems: '[importId+itemId], [importId+status]',
});

export { db };
