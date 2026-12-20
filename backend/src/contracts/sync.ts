export const SYNC_KINDS = ['periodDay', 'cycleSettings', 'logEntry'] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];
export type Revision = string;
export type MutationOperation = 'create' | 'update' | 'delete' | 'restore';

export interface PeriodDayPayload {
  dateKey: string;
  clientCreatedAt?: string | null;
  clientUpdatedAt?: string | null;
}
export interface CycleSettingsPayload {
  id: 'default';
  cycleLength: number;
  periodLength: number;
  clientUpdatedAt?: string | null;
}
export interface LogEntryPayload {
  dateKey: string;
  flowIntensity: 'none' | 'light' | 'medium' | 'heavy';
  symptoms: ('cramps' | 'headache' | 'bloating' | 'acne' | 'tender' | 'fatigue')[];
  mood: 'happy' | 'calm' | 'sensitive' | 'low' | 'irritated';
  sexualActivity: boolean;
  vaginalDischarge: boolean;
  notes: string;
  clientCreatedAt?: string | null;
  clientUpdatedAt?: string | null;
}

export type Mutation =
  | { mutationId: string; kind: 'periodDay'; entityId: string; operation: MutationOperation; expectedRevision: Revision | null; payload: PeriodDayPayload | null }
  | { mutationId: string; kind: 'cycleSettings'; entityId: 'default'; operation: MutationOperation; expectedRevision: Revision | null; payload: CycleSettingsPayload | null }
  | { mutationId: string; kind: 'logEntry'; entityId: string; operation: MutationOperation; expectedRevision: Revision | null; payload: LogEntryPayload | null };

export interface PushEnvelope {
  protocolVersion: 1;
  schemaVersion: 1;
  epoch: string;
  requestId: string;
  installationId: string;
  mutations: (Mutation & { importId?: string; importItemId?: string; resolvesMutationId?: string })[];
}

export interface ApiError {
  code: string;
  message: string;
  requestId: string;
  retryable: boolean;
  details?: { mutationId?: string; expectedRevision?: Revision | null; currentRevision?: Revision | null; fields?: string[] };
}

export interface MutationResult {
  mutationId: string;
  outcome: 'applied' | 'noop' | 'conflict' | 'rejected';
  acceptedRevision?: Revision;
  error?: ApiError;
  current?: SyncItem;
  importDisposition?: 'accepted' | 'excluded' | 'unresolved';
  resolvedByMutationId?: string;
}

export interface PushResponse {
  requestId: string;
  epoch: string;
  currentRevision: Revision;
  results: MutationResult[];
}

export type SyncItem =
  | { kind: 'periodDay'; entityId: string; revision: Revision; deletedAt: string | null;
      serverCreatedAt: string; serverUpdatedAt: string; payload: PeriodDayPayload | null }
  | { kind: 'cycleSettings'; entityId: 'default'; revision: Revision; deletedAt: string | null;
      serverCreatedAt: string; serverUpdatedAt: string; payload: CycleSettingsPayload | null }
  | { kind: 'logEntry'; entityId: string; revision: Revision; deletedAt: string | null;
      serverCreatedAt: string; serverUpdatedAt: string; payload: LogEntryPayload | null };

export interface PullPage {
  protocolVersion: 1;
  schemaVersion: 1;
  epoch: string;
  throughRevision: Revision;
  serverHeadRevision: Revision;
  items: SyncItem[];
  nextCursor: string;
  hasMore: boolean;
}

export interface ImportStatus {
  id: string;
  status: 'pending' | 'running' | 'needs_review' | 'completed';
  expectedItemCount: number;
  processedItemCount: number;
  acceptedItemCount: number;
  conflictItemCount: number;
  rejectedItemCount: number;
  excludedItemCount: number;
  completedAt: string | null;
}

export function isDateKey(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, day);
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

export function isRevision(value: string): boolean {
  return /^(0|[1-9]\d*)$/.test(value) && BigInt(value) <= 9223372036854775807n;
}
