import { Type } from 'class-transformer';
import { ArrayMaxSize, Equals, IsArray, IsIn, IsString, IsUUID, MaxLength, ValidateBy, ValidateNested } from 'class-validator';
import { isDateKey, isRevision, SYNC_KINDS, type MutationOperation, type SyncKind } from './sync';

const OPERATIONS: readonly MutationOperation[] = ['create', 'update', 'delete', 'restore'];
const FLOW = ['none', 'light', 'medium', 'heavy'];
const MOODS = ['happy', 'calm', 'sensitive', 'low', 'irritated'];
const SYMPTOMS = ['cramps', 'headache', 'bloating', 'acne', 'tender', 'fatigue'];

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function onlyKeys(value: Record<string, unknown>, required: string[], optional: string[]): boolean {
  return required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
}

function provenance(value: unknown): boolean {
  return value === undefined || value === null ||
    (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
      && Number.isFinite(Date.parse(value)));
}

function validPayload(kind: SyncKind, entityId: string, operation: MutationOperation, payload: unknown): boolean {
  if (kind === 'cycleSettings' ? entityId !== 'default' : !isDateKey(entityId)) return false;
  if (operation === 'delete') return payload === null;
  if (!plainRecord(payload)) return false;
  if (kind === 'periodDay') {
    return onlyKeys(payload, ['dateKey'], ['clientCreatedAt', 'clientUpdatedAt']) &&
      isDateKey(entityId) && payload.dateKey === entityId &&
      provenance(payload.clientCreatedAt) && provenance(payload.clientUpdatedAt);
  }
  if (kind === 'cycleSettings') {
    return onlyKeys(payload, ['id', 'cycleLength', 'periodLength'], ['clientUpdatedAt']) &&
      entityId === 'default' && payload.id === 'default' &&
      Number.isInteger(payload.cycleLength) && Number(payload.cycleLength) > 0 && Number(payload.cycleLength) <= 2147483647 &&
      Number.isInteger(payload.periodLength) && Number(payload.periodLength) > 0 && Number(payload.periodLength) <= 2147483647 &&
      provenance(payload.clientUpdatedAt);
  }
  if (!onlyKeys(payload,
    ['dateKey', 'flowIntensity', 'symptoms', 'mood', 'sexualActivity', 'vaginalDischarge', 'notes'],
    ['clientCreatedAt', 'clientUpdatedAt'])) return false;
  if (!isDateKey(entityId) || payload.dateKey !== entityId || (typeof payload.flowIntensity !== 'string' || !FLOW.includes(payload.flowIntensity)) ||
      (typeof payload.mood !== 'string' || !MOODS.includes(payload.mood)) || typeof payload.sexualActivity !== 'boolean' ||
      typeof payload.vaginalDischarge !== 'boolean' || typeof payload.notes !== 'string' ||
      payload.notes.includes('\u0000') || Buffer.byteLength(payload.notes, 'utf8') > 16384 || !Array.isArray(payload.symptoms) ||
      payload.symptoms.length > 6 || payload.symptoms.some((item: unknown) => typeof item !== 'string' || !SYMPTOMS.includes(item)) ||
      new Set(payload.symptoms).size !== payload.symptoms.length) return false;
  return provenance(payload.clientCreatedAt) && provenance(payload.clientUpdatedAt);
}

function mutationBytes(value: unknown): number {
  try { return Buffer.byteLength(JSON.stringify(value), 'utf8'); } catch { return Number.POSITIVE_INFINITY; }
}

export class MutationDto {
  @IsUUID('4')
  mutationId!: string;

  @IsIn(SYNC_KINDS)
  kind!: SyncKind;

  @IsString()
  @MaxLength(10)
  @ValidateBy({ name: 'entityIdentity', validator: {
    validate(value: unknown, arguments_): boolean {
      if (typeof value !== 'string' || !arguments_) return false;
      const kind = (arguments_.object as MutationDto).kind;
      return kind === 'cycleSettings' ? value === 'default' : isDateKey(value);
    },
  } })
  entityId!: string;

  @IsIn(OPERATIONS)
  operation!: MutationOperation;

  @ValidateBy({ name: 'revisionOrNull', validator: {
    validate(value: unknown): boolean { return value === null || (typeof value === 'string' && isRevision(value)); },
  } })
  expectedRevision!: string | null;

  @ValidateBy({ name: 'payloadPresent', validator: {
    validate(value: unknown): boolean { return value !== undefined; },
  } })
  payload!: unknown;

  @ValidateBy({ name: 'importIdOptional', validator: {
    validate(value: unknown): boolean {
      return value === undefined || (typeof value === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value));
    },
  } })
  importId?: string;

  @ValidateBy({ name: 'importItemPair', validator: {
    validate(value: unknown, arguments_): boolean {
      if (!arguments_) return false;
      const mutation = arguments_.object as MutationDto;
      return (value === undefined && mutation.importId === undefined) ||
        (typeof value === 'string' && mutation.importId !== undefined &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value));
    },
  } })
  importItemId?: string;

  @ValidateBy({ name: 'resolutionIdOptional', validator: {
    validate(value: unknown): boolean {
      return value === undefined || (typeof value === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value));
    },
  } })
  resolvesMutationId?: string;
}

/** Validate domain content per item after the envelope passes structural validation. */
export function validateMutationPayload(mutation: MutationDto): boolean {
  return SYNC_KINDS.includes(mutation.kind) && OPERATIONS.includes(mutation.operation) &&
    validPayload(mutation.kind, mutation.entityId, mutation.operation, mutation.payload);
}

export class PushEnvelopeDto {
  @Equals(1)
  protocolVersion!: 1;

  @Equals(1)
  schemaVersion!: 1;

  @IsUUID('4')
  epoch!: string;

  @IsUUID('4')
  requestId!: string;

  @IsUUID('4')
  installationId!: string;

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => MutationDto)
  @ValidateBy({ name: 'mutationBatchBounds', validator: {
    validate(value: unknown): boolean {
      if (!Array.isArray(value)) return false;
      const keys = new Set<string>();
      for (const item of value) {
        if (!plainRecord(item) && !(item instanceof MutationDto)) return false;
        const mutation = item as MutationDto;
        if (mutationBytes(item) > 24576) return false;
        const key = `${mutation.kind}:${mutation.entityId}`;
        if (keys.has(key)) return false;
        keys.add(key);
      }
      return true;
    },
  } })
  mutations!: MutationDto[];
}
