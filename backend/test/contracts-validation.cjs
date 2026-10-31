require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');
const { PushEnvelopeDto, validateMutationPayload } = require('../dist/contracts/push.dto');
const { ValidationPipe } = require('@nestjs/common');

const valid = {
  protocolVersion: 1,
  schemaVersion: 1,
  epoch: randomUUID(),
  requestId: randomUUID(),
  installationId: randomUUID(),
  mutations: [{
    mutationId: randomUUID(),
    kind: 'logEntry',
    entityId: '2024-02-29',
    operation: 'create',
    expectedRevision: null,
    payload: {
      dateKey: '2024-02-29', flowIntensity: 'light', symptoms: ['cramps'], mood: 'calm',
      sexualActivity: false, vaginalDischarge: false, notes: '',
    },
  }],
};

async function errors(value) {
  return validate(plainToInstance(PushEnvelopeDto, value), {
    whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true,
    validationError: { target: false, value: false },
  });
}

async function run() {
  const document = require('../openapi/openapi.json');
  const paths = document.paths;
  const body = (path, method) => paths[path][method].requestBody.content['application/json'].schema;
  const response = (path, method, status) => paths[path][method].responses[status].content['application/json'].schema;
  assert.deepEqual(body('/api/v1/auth/login', 'post').required, ['email', 'password', 'installationId', 'deviceLabel']);
  assert.deepEqual(body('/api/v1/auth/register', 'post').required, ['email', 'password']);
  assert.deepEqual(body('/api/v1/auth/password-reset/request', 'post').required, ['email']);
  assert.deepEqual(body('/api/v1/auth/password-reset/confirm', 'post').required, ['token', 'newPassword']);
  assert.deepEqual(body('/api/v1/account', 'delete').required, ['currentPassword', 'confirmation']);
  assert.deepEqual(response('/api/v1/auth/login', 'post', '200').required, ['user', 'session']);
  assert.deepEqual(response('/api/v1/auth/me', 'get', '200').required, ['user', 'session']);
  assert.deepEqual(response('/api/v1/auth/csrf', 'get', '200').required, ['csrfToken']);
  assert.deepEqual(response('/api/v1/auth/session/renew', 'post', '200').required, ['idleExpiresAt', 'absoluteExpiresAt']);
  assert.deepEqual(response('/api/v1/auth/sessions', 'get', '200').required, ['items', 'nextCursor']);
  for (const path of ['/api/v1/auth/register', '/api/v1/auth/password-reset/request']) assert.deepEqual(response(path, 'post', '202').required, ['message']);
  for (const [path, method] of [['/api/v1/auth/logout', 'post'], ['/api/v1/auth/password-reset/confirm', 'post'], ['/api/v1/account', 'delete'], ['/api/v1/auth/sessions/{sessionId}', 'delete']]) assert.ok(paths[path][method].responses['204']);
  assert.equal((await errors(structuredClone(valid))).length, 0);
  for (const [name, change] of Object.entries({
    invalidDate: (x) => { x.mutations[0].entityId = '2024-02-30'; x.mutations[0].payload.dateKey = '2024-02-30'; },
    foreignOwner: (x) => { x.userId = randomUUID(); },
    wrongSettingsDelete: (x) => { x.mutations[0].kind = 'cycleSettings'; x.mutations[0].entityId = 'wrong'; x.mutations[0].operation = 'delete'; x.mutations[0].payload = null; },
    missingPayload: (x) => { delete x.mutations[0].payload; },
    invalidRevision: (x) => { x.mutations[0].expectedRevision = '9223372036854775808'; },
    orphanImportItem: (x) => { x.mutations[0].importItemId = randomUUID(); },
    oversizedMutation: (x) => { x.mutations[0].payload.clientUpdatedAt = 'x'.repeat(25000); },
    duplicateEntity: (x) => { x.mutations.push({ ...x.mutations[0], mutationId: randomUUID() }); },
  })) {
    const value = structuredClone(valid);
    change(value);
    assert.ok((await errors(value)).length > 0, name);
  }
  for (const [name, change] of Object.entries({
    wrongKey: (x) => { x.payload.dateKey = '2024-02-28'; },
    duplicateSymptom: (x) => { x.payload.symptoms = ['cramps', 'cramps']; },
    oversizedNotes: (x) => { x.payload.notes = 'x'.repeat(16385); },
    unknownPayloadField: (x) => { x.payload.private = 'no'; },
    flowArray: (x) => { x.payload.flowIntensity = ['light']; },
    moodArray: (x) => { x.payload.mood = ['calm']; },
    invalidEnum: (x) => { x.payload.mood = 'bad'; },
  })) {
    const value = structuredClone(valid);
    const invalid = structuredClone(value.mutations[0]);
    invalid.mutationId = randomUUID();
    invalid.entityId = '2024-03-01';
    invalid.payload.dateKey = '2024-03-01';
    change(invalid);
    value.mutations.push(invalid);
    const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
    const transformed = await pipe.transform(value, { type: 'body', metatype: PushEnvelopeDto });
    assert.equal(validateMutationPayload(transformed.mutations[0]), true, name);
    assert.equal(validateMutationPayload(transformed.mutations[1]), false, name);
  }
  assert.equal(validateMutationPayload({ kind: 'cycleSettings', entityId: 'wrong', operation: 'delete', payload: null }), false);
  process.stdout.write('Sync structural and per-item semantic validation passed.\n');
}

void run();
