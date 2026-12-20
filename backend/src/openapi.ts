import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { INestApplication } from '@nestjs/common';

export function createOpenApiDocument(app: INestApplication) {
  const configuration = new DocumentBuilder()
    .setTitle('Tracker account sync API')
    .setVersion('1.0.0')
    .setDescription('Account routes require AUTH_ENABLED. Sync routes require SYNC_API_ENABLED and are incomplete.')
    .addCookieAuth('__Host-tracker-session')
    .build();
  const document = SwaggerModule.createDocument(app, configuration);
  document.openapi = '3.1.0';
  document.components ??= {};
  document.components.schemas ??= {};
  Object.assign(document.components.schemas, {
    SyncState: { type: 'object', additionalProperties: false,
      required: ['protocolVersion', 'schemaVersion', 'epoch', 'currentRevision', 'limits'], properties: {
        protocolVersion: { type: 'integer', enum: [1] }, schemaVersion: { type: 'integer', enum: [1] },
        epoch: { type: 'string', format: 'uuid' }, currentRevision: { $ref: '#/components/schemas/Revision' },
        limits: { type: 'object', additionalProperties: false,
          required: ['maxMutations', 'maxRequestBytes', 'maxPageItems', 'maxPullResponseBytes', 'maxPushResponseBytes'],
          properties: Object.fromEntries(['maxMutations', 'maxRequestBytes', 'maxPageItems', 'maxPullResponseBytes', 'maxPushResponseBytes']
            .map(name => [name, { type: 'integer', minimum: 1 }])) },
      } },
    Revision: { type: 'string', pattern: '^(0|[1-9][0-9]*)$', description: 'PostgreSQL bigint serialized as a decimal string' },
    ApiError: { type: 'object', additionalProperties: false, required: ['code', 'message', 'requestId', 'retryable'], properties: {
      code: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string', format: 'uuid' },
      retryable: { type: 'boolean' }, details: { type: 'object', additionalProperties: false, properties: {
        mutationId: { type: 'string', format: 'uuid' }, expectedRevision: { oneOf: [{ $ref: '#/components/schemas/Revision' }, { type: 'null' }] },
        currentRevision: { oneOf: [{ $ref: '#/components/schemas/Revision' }, { type: 'null' }] },
        fields: { type: 'array', items: { type: 'string' } },
      } },
    } },
    ErrorEnvelope: { type: 'object', additionalProperties: false, required: ['error'], properties: {
      error: { $ref: '#/components/schemas/ApiError' },
    } },
    PeriodDayPayload: { type: 'object', additionalProperties: false, required: ['dateKey'], properties: {
      dateKey: { type: 'string', format: 'date' }, clientCreatedAt: { type: ['string', 'null'], format: 'date-time' },
      clientUpdatedAt: { type: ['string', 'null'], format: 'date-time' },
    } },
    CycleSettingsPayload: { type: 'object', additionalProperties: false, required: ['id', 'cycleLength', 'periodLength'], properties: {
      id: { type: 'string', enum: ['default'] }, cycleLength: { type: 'integer', minimum: 1, maximum: 2147483647 },
      periodLength: { type: 'integer', minimum: 1, maximum: 2147483647 }, clientUpdatedAt: { type: ['string', 'null'], format: 'date-time' },
    } },
    LogEntryPayload: { type: 'object', additionalProperties: false,
      required: ['dateKey', 'flowIntensity', 'symptoms', 'mood', 'sexualActivity', 'vaginalDischarge', 'notes'], properties: {
        dateKey: { type: 'string', format: 'date' }, flowIntensity: { type: 'string', enum: ['none', 'light', 'medium', 'heavy'] },
        symptoms: { type: 'array', uniqueItems: true, maxItems: 6, items: { type: 'string', enum: ['cramps', 'headache', 'bloating', 'acne', 'tender', 'fatigue'] } },
        mood: { type: 'string', enum: ['happy', 'calm', 'sensitive', 'low', 'irritated'] },
        sexualActivity: { type: 'boolean' }, vaginalDischarge: { type: 'boolean' },
        notes: { type: 'string', description: 'At most 16 KiB UTF-8; byte limit enforced at runtime' },
        clientCreatedAt: { type: ['string', 'null'], format: 'date-time' }, clientUpdatedAt: { type: ['string', 'null'], format: 'date-time' },
      } },
    Mutation: { type: 'object', additionalProperties: false,
      required: ['mutationId', 'kind', 'entityId', 'operation', 'expectedRevision', 'payload'], properties: {
        mutationId: { type: 'string', format: 'uuid' }, kind: { type: 'string', enum: ['periodDay', 'cycleSettings', 'logEntry'] },
        entityId: { type: 'string', description: 'Date key or default, matching kind and payload identity' },
        operation: { type: 'string', enum: ['create', 'update', 'delete', 'restore'] },
        expectedRevision: { oneOf: [{ $ref: '#/components/schemas/Revision' }, { type: 'null' }] },
        payload: { oneOf: [{ $ref: '#/components/schemas/PeriodDayPayload' }, { $ref: '#/components/schemas/CycleSettingsPayload' },
          { $ref: '#/components/schemas/LogEntryPayload' }, { type: 'null' }] },
        importId: { type: 'string', format: 'uuid' }, importItemId: { type: 'string', format: 'uuid' },
        resolvesMutationId: { type: 'string', format: 'uuid' },
      } },
    PushEnvelope: { type: 'object', additionalProperties: false,
      required: ['protocolVersion', 'schemaVersion', 'epoch', 'requestId', 'installationId', 'mutations'], properties: {
        protocolVersion: { type: 'integer', enum: [1] }, schemaVersion: { type: 'integer', enum: [1] },
        epoch: { type: 'string', format: 'uuid' }, requestId: { type: 'string', format: 'uuid' },
        installationId: { type: 'string', format: 'uuid' },
        mutations: { type: 'array', maxItems: 100, items: { $ref: '#/components/schemas/Mutation' } },
      } },
    SyncItem: { type: 'object', additionalProperties: false,
      required: ['kind', 'entityId', 'revision', 'deletedAt', 'serverCreatedAt', 'serverUpdatedAt', 'payload'], properties: {
        kind: { type: 'string', enum: ['periodDay', 'cycleSettings', 'logEntry'] }, entityId: { type: 'string' },
        revision: { $ref: '#/components/schemas/Revision' }, deletedAt: { type: ['string', 'null'], format: 'date-time' },
        serverCreatedAt: { type: 'string', format: 'date-time' }, serverUpdatedAt: { type: 'string', format: 'date-time' },
        payload: { oneOf: [{ $ref: '#/components/schemas/PeriodDayPayload' }, { $ref: '#/components/schemas/CycleSettingsPayload' },
          { $ref: '#/components/schemas/LogEntryPayload' }, { type: 'null' }] },
      } },
    MutationResult: { type: 'object', additionalProperties: false, required: ['mutationId', 'outcome'], properties: {
      mutationId: { type: 'string', format: 'uuid' }, outcome: { type: 'string', enum: ['applied', 'noop', 'conflict', 'rejected'] },
      acceptedRevision: { $ref: '#/components/schemas/Revision' }, error: { $ref: '#/components/schemas/ApiError' },
      current: { $ref: '#/components/schemas/SyncItem' },
      importDisposition: { type: 'string', enum: ['accepted', 'excluded', 'unresolved'] },
      resolvedByMutationId: { type: 'string', format: 'uuid' },
    } },
    PushResponse: { type: 'object', additionalProperties: false,
      required: ['requestId', 'epoch', 'currentRevision', 'results'], properties: {
        requestId: { type: 'string', format: 'uuid' }, epoch: { type: 'string', format: 'uuid' },
        currentRevision: { $ref: '#/components/schemas/Revision' },
        results: { type: 'array', maxItems: 100, items: { $ref: '#/components/schemas/MutationResult' } },
      } },
    PullPage: { type: 'object', additionalProperties: false,
      required: ['protocolVersion', 'schemaVersion', 'epoch', 'throughRevision', 'serverHeadRevision', 'items', 'nextCursor', 'hasMore'], properties: {
        protocolVersion: { type: 'integer', enum: [1] }, schemaVersion: { type: 'integer', enum: [1] },
        epoch: { type: 'string', format: 'uuid' },
        throughRevision: { $ref: '#/components/schemas/Revision' },
        serverHeadRevision: { $ref: '#/components/schemas/Revision' },
        items: { type: 'array', maxItems: 200, items: { $ref: '#/components/schemas/SyncItem' } },
        nextCursor: { type: 'string' }, hasMore: { type: 'boolean' },
      } },
    ImportStatus: { type: 'object', additionalProperties: false,
      required: ['id', 'status', 'expectedItemCount', 'processedItemCount', 'acceptedItemCount', 'conflictItemCount', 'rejectedItemCount', 'excludedItemCount', 'completedAt'], properties: {
        id: { type: 'string', format: 'uuid' }, status: { type: 'string', enum: ['pending', 'running', 'needs_review', 'completed'] },
        expectedItemCount: { type: 'integer', minimum: 0, maximum: 100000 },
        processedItemCount: { type: 'integer', minimum: 0 }, acceptedItemCount: { type: 'integer', minimum: 0 },
        conflictItemCount: { type: 'integer', minimum: 0 }, rejectedItemCount: { type: 'integer', minimum: 0 },
        excludedItemCount: { type: 'integer', minimum: 0 }, completedAt: { type: ['string', 'null'], format: 'date-time' },
      } },
  });
  return document;
}
