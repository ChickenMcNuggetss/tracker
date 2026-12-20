require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const http = require('node:http');
const { createDataSource } = require('../dist/database/data-source');
const { validateEnvironment } = require('../dist/config/environment');
const { canonicalHash } = require('../dist/sync/canonical-json');

async function run() {
  if (process.env.NODE_ENV !== 'test' || !process.env.DATABASE_URL) throw new Error('Dedicated test database required');
  const db = createDataSource(validateEnvironment()); await db.initialize(); await db.runMigrations();
  const secrets = { CSRF_HMAC_SECRET: randomBytes(32).toString('hex'), CURSOR_SIGNING_SECRET: randomBytes(32).toString('hex'), RATE_LIMIT_HMAC_SECRET: randomBytes(32).toString('hex') };
  const port = 34231, origin = 'https://example.test', base = `http://127.0.0.1:${port}/api/v1`;
  let serverLog = '';
  function startServer() {
    const processHandle = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, ...secrets, PORT: String(port), AUTH_ENABLED: 'true', SYNC_API_ENABLED: 'true', APP_ORIGIN: origin, PUBLIC_APP_URL: origin }, stdio: ['ignore','pipe','pipe'] });
    processHandle.stdout.on('data', chunk => { serverLog += chunk.toString(); });
    processHandle.stderr.on('data', chunk => { serverLog += chunk.toString(); });
    return processHandle;
  }
  let child = startServer();
  const emails = [`${randomUUID()}@example.test`, `${randomUUID()}@example.test`];
  async function req(path, { method = 'GET', cookie, csrf, body, headers = {} } = {}) {
    const result = await fetch(base + path, { method, headers: { origin, ...headers, ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await result.text(); return { status: result.status, body: text ? JSON.parse(text) : null, cookie: result.headers.get('set-cookie')?.split(';')[0] };
  }
  async function loseCommittedResponse(path, cookie, csrf, body) {
    const proxy = http.createServer((incoming, outgoing) => {
      const upstream = http.request({host:'127.0.0.1',port,path:incoming.url,method:incoming.method,headers:incoming.headers}, response => {
        response.resume(); response.on('end', () => outgoing.socket.destroy());
      });
      incoming.pipe(upstream);
    });
    await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
    try {
      await assert.rejects(fetch(`http://127.0.0.1:${proxy.address().port}/api/v1${path}`,{method:'POST',headers:{origin,cookie,'x-csrf-token':csrf,'content-type':'application/json'},body:JSON.stringify(body)}));
    } finally { await new Promise(resolve=>proxy.close(resolve)); }
  }
  async function login(email) {
    const pre = await req('/auth/csrf');
    assert.equal((await req('/auth/register', {method:'POST',cookie:pre.cookie,csrf:pre.body.csrfToken,body:{email,password:'a valid lengthy password'}})).status,202);
    const response = await req('/auth/login', {method:'POST',cookie:pre.cookie,csrf:pre.body.csrfToken,body:{email,password:'a valid lengthy password',installationId:randomUUID(),deviceLabel:'Synthetic'}});
    assert.equal(response.status,200);
    const csrf = (await req('/auth/csrf', {cookie: response.cookie})).body.csrfToken;
    return { cookie: response.cookie, csrf, ...response.body };
  }
  try {
    let ready = false;
    for (let i = 0; i < 50; i++) { try { await req('/health/live'); ready = true; break; } catch { await new Promise(resolve => setTimeout(resolve,100)); } }
    assert.ok(ready);
    const a = await login(emails[0]), b = await login(emails[1]);
    const headers = { 'x-sync-protocol-version':'1', 'x-sync-schema-version':'1' };
    assert.equal((await req('/sync/state')).status,401);
    const state = await req('/sync/state', {cookie:a.cookie}); assert.equal(state.status,200); assert.equal(state.body.currentRevision,'0');
    assert.equal((await req('/sync/pull', {cookie:a.cookie})).status,426);
    const empty = await req('/sync/pull', {cookie:a.cookie, headers}); assert.equal(empty.status,200); assert.equal(empty.body.items.length,0);
    assert.equal((await req(`/sync/pull?cursor=${encodeURIComponent(empty.body.nextCursor)}`, {cookie:b.cookie, headers})).status,400);
    assert.equal((await req(`/sync/pull?cursor=${encodeURIComponent(empty.body.nextCursor)}x`, {cookie:a.cookie, headers})).status,400);
    await db.transaction(async manager => {
      await manager.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[a.user.id]);
      await manager.query('SELECT user_id FROM account_sync_state WHERE user_id=$1 FOR UPDATE',[a.user.id]);
      await manager.query("INSERT INTO period_days(user_id,date_key,revision,last_device_id) VALUES($1,'2026-01-01',1,$2),($1,'2026-01-02',2,$2)",[a.user.id,a.session.installationId]);
      await manager.query('UPDATE account_sync_state SET current_revision=2 WHERE user_id=$1',[a.user.id]);
    });
    const first = await req(`/sync/pull?limit=1&cursor=${encodeURIComponent(empty.body.nextCursor)}`, {cookie:a.cookie,headers});
    assert.equal(first.status,200); assert.equal(first.body.items[0].revision,'1'); assert.equal(first.body.hasMore,true);
    await db.transaction(async manager => {
      await manager.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[a.user.id]);
      await manager.query('SELECT user_id FROM account_sync_state WHERE user_id=$1 FOR UPDATE',[a.user.id]);
      await manager.query("UPDATE period_days SET revision=3 WHERE user_id=$1 AND date_key='2026-01-02'",[a.user.id]);
      await manager.query('UPDATE account_sync_state SET current_revision=3 WHERE user_id=$1',[a.user.id]);
    });
    const second = await req(`/sync/pull?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`, {cookie:a.cookie,headers});
    assert.equal(second.body.items.length,0); assert.equal(second.body.hasMore,false); assert.equal(second.body.throughRevision,'2');
    const third = await req(`/sync/pull?limit=1&cursor=${encodeURIComponent(second.body.nextCursor)}`, {cookie:a.cookie,headers});
    assert.equal(third.body.items[0].revision,'3'); assert.equal(third.body.items[0].entityId,'2026-01-02');
    assert.equal((await req('/sync/pull', {cookie:b.cookie,headers})).body.items.length,0);
    await db.query('UPDATE account_sync_state SET epoch=$2 WHERE user_id=$1',[a.user.id,randomUUID()]);
    assert.equal((await req(`/sync/pull?cursor=${encodeURIComponent(third.body.nextCursor)}`, {cookie:a.cookie,headers})).status,409);
    const initialB = await req('/sync/state', {cookie:b.cookie});
    const epoch = initialB.body.epoch;
    const makeMutation = (entityId, payload) => ({mutationId:randomUUID(),kind:'logEntry',entityId,operation:'create',expectedRevision:null,payload});
    const log = (dateKey, notes) => ({dateKey,flowIntensity:'light',symptoms:['cramps'],mood:'calm',sexualActivity:false,vaginalDischarge:false,notes});
    const envelope = mutations => ({protocolVersion:1,schemaVersion:1,epoch,requestId:randomUUID(),installationId:b.session.installationId,mutations});
    const push = (body, session = b) => req('/sync/push', {method:'POST',cookie:session.cookie,csrf:session.csrf,body});
    const create = makeMutation('2026-02-01',log('2026-02-01','synthetic first'));
    const firstPush = await push(envelope([create])); assert.equal(firstPush.status,200); assert.equal(firstPush.body.results[0].outcome,'applied'); assert.equal(firstPush.body.currentRevision,'1');
    // A previously received operation can also be retried in another batch.
    const replay = await push(envelope([create])); assert.equal(replay.body.results[0].acceptedRevision,'1'); assert.equal(replay.body.currentRevision,'1');
    // Let the backend commit, then drop the proxy-to-client connection before delivering the response.
    const proxy = http.createServer((incoming, outgoing) => {
      const upstream = http.request({host:'127.0.0.1',port,path:incoming.url,method:incoming.method,headers:incoming.headers}, response => {
        response.resume(); response.on('end', () => outgoing.socket.destroy());
      });
      incoming.pipe(upstream);
    });
    await new Promise(resolve => proxy.listen(0,'127.0.0.1',resolve));
    const lost = makeMutation('2026-02-04',log('2026-02-04','response deliberately lost'));
    try {
      await assert.rejects(fetch(`http://127.0.0.1:${proxy.address().port}/api/v1/sync/push`, {
        method:'POST',headers:{origin,cookie:b.cookie,'x-csrf-token':b.csrf,'content-type':'application/json'},body:JSON.stringify(envelope([lost]))
      }));
    } finally { await new Promise(resolve => proxy.close(resolve)); }
    const retriedLost = await push(envelope([lost])); assert.equal(retriedLost.body.results[0].acceptedRevision,'2'); assert.equal(retriedLost.body.currentRevision,'2');
    assert.equal((await db.query('SELECT mutation_id FROM mutation_receipts WHERE user_id=$1 AND mutation_id=$2',[b.user.id,lost.mutationId])).length,1);
    const altered = await push(envelope([{...create,payload:log('2026-02-01','different')} ])); assert.equal(altered.status,409);
    const foreignInstallation = await push({...envelope([create]),installationId:a.session.installationId}); assert.equal(foreignInstallation.status,403);
    const cursorB = await req('/sync/pull', {cookie:b.cookie,headers}); assert.equal(cursorB.body.items[0].payload.notes,'synthetic first');
    const update = notes => ({...makeMutation('2026-02-01',log('2026-02-01',notes)),operation:'update',expectedRevision:'1'});
    const competing = await Promise.all([push(envelope([update('choice one')])),push(envelope([update('choice two')]))]);
    assert.deepEqual(competing.map(x=>x.body.results[0].outcome).sort(),['applied','conflict']);
    const conflict = competing.find(x=>x.body.results[0].outcome==='conflict').body.results[0]; assert.equal(conflict.current.revision,'3');
    const staleDelete = {...makeMutation('2026-02-01',null),operation:'delete',expectedRevision:'1'};
    assert.equal((await push(envelope([staleDelete]))).body.results[0].outcome,'conflict');
    const deletion = {...staleDelete,mutationId:randomUUID(),expectedRevision:'3'};
    assert.equal((await push(envelope([deletion]))).body.results[0].acceptedRevision,'4');
    const tombstone = await db.query("SELECT notes,symptoms,deleted_at FROM log_entries WHERE user_id=$1 AND date_key='2026-02-01'",[b.user.id]);
    assert.equal(tombstone[0].notes,null); assert.equal(tombstone[0].symptoms,null); assert.ok(tombstone[0].deleted_at);
    assert.equal((await push(envelope([update('stale after delete')]))).body.results[0].outcome,'conflict');
    const restore = {...makeMutation('2026-02-01',log('2026-02-01','restored')),operation:'restore',expectedRevision:'4'};
    assert.equal((await push(envelope([restore]))).body.results[0].acceptedRevision,'5');
    // Inject an unexpected database failure on one synthetic row after another item has been written.
    const suffix = randomUUID().replaceAll('-','');
    const fn = `stage4_fail_${suffix}`, trigger = `stage4_trigger_${suffix}`;
    await db.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id = '${b.user.id}'::uuid AND NEW.notes = 'injected failure' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$`);
    await db.query(`CREATE TRIGGER ${trigger} BEFORE INSERT OR UPDATE ON log_entries FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    const prior = makeMutation('2026-02-05',log('2026-02-05','rollback before failure'));
    const failing = makeMutation('2026-02-06',log('2026-02-06','injected failure'));
    try { assert.equal((await push(envelope([prior,failing]))).status,500); }
    finally { await db.query(`DROP TRIGGER ${trigger} ON log_entries`); await db.query(`DROP FUNCTION ${fn}()`); }
    assert.equal((await db.query('SELECT mutation_id FROM mutation_receipts WHERE user_id=$1 AND mutation_id=$2',[b.user.id,prior.mutationId])).length,0);
    assert.equal((await db.query("SELECT date_key FROM log_entries WHERE user_id=$1 AND date_key='2026-02-05'",[b.user.id])).length,0);
    assert.equal((await req('/sync/state',{cookie:b.cookie})).body.currentRevision,'5');
    const rollback = makeMutation('2026-02-02',log('2026-02-02','must roll back'));
    const reused = {...create,entityId:'2026-02-03',payload:log('2026-02-03','changed identity')};
    assert.equal((await push(envelope([rollback,reused]))).status,409);
    const absent = await db.query("SELECT date_key FROM log_entries WHERE user_id=$1 AND date_key='2026-02-02'",[b.user.id]); assert.equal(absent.length,0);
    const afterRollback = await req('/sync/state',{cookie:b.cookie}); assert.equal(afterRollback.body.currentRevision,'5');
    const pullAfter = await req(`/sync/pull?cursor=${encodeURIComponent(cursorB.body.nextCursor)}`, {cookie:b.cookie,headers}); assert.equal(pullAfter.body.items[0].payload.notes,'restored'); assert.equal(pullAfter.body.items[0].revision,'5');
    const otherPull = await req('/sync/pull',{cookie:a.cookie,headers}); assert.equal(otherPull.body.items.some(x=>x.kind==='logEntry'),false);
    const aEpoch = (await req('/sync/state',{cookie:a.cookie})).body.epoch;
    const foreignBody = {protocolVersion:1,schemaVersion:1,epoch:aEpoch,requestId:randomUUID(),installationId:a.session.installationId,mutations:[{...create,payload:log('2026-02-01','separate account')}]};
    assert.equal((await push(foreignBody,a)).body.results[0].acceptedRevision,'4');
    const validPeriod = {mutationId:randomUUID(),kind:'periodDay',entityId:'2026-02-10',operation:'create',expectedRevision:null,payload:{dateKey:'2026-02-10'}};
    const settings = {mutationId:randomUUID(),kind:'cycleSettings',entityId:'default',operation:'create',expectedRevision:null,payload:{id:'default',cycleLength:28,periodLength:5}};
    const batch = await push(envelope([validPeriod,settings]));
    assert.deepEqual(batch.body.results.map(x=>x.outcome),['applied','applied']);
    const noop = await push(envelope([{...validPeriod,mutationId:randomUUID(),payload:{dateKey:'2026-02-10',clientUpdatedAt:'2026-01-01T00:00:00Z'}}]));
    assert.equal(noop.body.results[0].outcome,'noop');
    const periodDelete = {...validPeriod,mutationId:randomUUID(),operation:'delete',expectedRevision:'6',payload:null};
    const settingsDelete = {...settings,mutationId:randomUUID(),operation:'delete',expectedRevision:'7',payload:null};
    const removed = await push(envelope([periodDelete,settingsDelete])); assert.deepEqual(removed.body.results.map(x=>x.acceptedRevision),['8','9']);
    const restored = await push(envelope([
      {...validPeriod,mutationId:randomUUID(),operation:'restore',expectedRevision:'8'},
      {...settings,mutationId:randomUUID(),operation:'restore',expectedRevision:'9'},
    ]));
    assert.deepEqual(restored.body.results.map(x=>x.acceptedRevision),['10','11']);
    const settingsUpdate = {...settings,mutationId:randomUUID(),operation:'update',expectedRevision:'11',payload:{id:'default',cycleLength:30,periodLength:5}};
    assert.equal((await push(envelope([settingsUpdate]))).body.results[0].acceptedRevision,'12');
    const periodUpdate = {...validPeriod,mutationId:randomUUID(),operation:'update',expectedRevision:'10'};
    assert.equal((await push(envelope([periodUpdate]))).body.results[0].outcome,'noop');
    const invalid = makeMutation('2026-02-11',log('2026-02-11','invalid'));
    invalid.payload.mood = 'invalid';
    const rejected = await push(envelope([invalid])); assert.equal(rejected.body.results[0].outcome,'rejected');
    assert.equal((await push(envelope([invalid]))).body.results[0].outcome,'rejected');
    assert.equal((await push({...envelope([validPeriod]),userId:a.user.id})).status,400);
    assert.equal((await req('/sync/push',{method:'POST',cookie:b.cookie,body:envelope([validPeriod])})).status,403);
    assert.equal((await push(envelope([validPeriod,{...validPeriod,mutationId:randomUUID()}]))).status,400);
    const oversized = makeMutation('2026-02-12',log('2026-02-12','x'.repeat(25000)));
    assert.equal((await push(envelope([oversized]))).status,400);
    const importId = randomUUID();
    const conflictItem = {...makeMutation('2026-02-01',log('2026-02-01','import candidate')),importId,importItemId:randomUUID()};
    const invalidItem = {...makeMutation('2026-02-13',log('2026-02-13','invalid import')),importId,importItemId:randomUUID()}; invalidItem.payload.mood='invalid';
    const excludedItem = {...makeMutation('2026-02-15',log('2026-02-15','excluded import')),importId,importItemId:randomUUID()}; excludedItem.payload.mood='invalid';
    const fenceItem = {mutationId:randomUUID(),kind:'periodDay',entityId:'2026-02-14',operation:'delete',expectedRevision:null,payload:null,importId,importItemId:randomUUID()};
    const originals = [conflictItem,invalidItem,excludedItem,fenceItem];
    const manifest = originals.map(m => ({itemId:m.importItemId,mutationId:m.mutationId,requestHash:canonicalHash({epoch,installationId:b.session.installationId,mutation:m}).toString('hex')})).sort((x,y)=>x.itemId.localeCompare(y.itemId));
    const importBody = {importId,manifestHash:canonicalHash(manifest).toString('hex'),sourceSchemaVersion:5,expectedItemCount:4};
    const createImport = () => req('/imports',{method:'POST',cookie:b.cookie,csrf:b.csrf,body:importBody});
    await loseCommittedResponse('/imports',b.cookie,b.csrf,importBody);
    assert.equal((await createImport()).status,200); assert.equal((await createImport()).body.processedItemCount,0);
    assert.equal((await req(`/imports/${importId}`,{cookie:a.cookie})).status,404);
    const stolen = {...foreignBody,requestId:randomUUID(),mutations:[conflictItem]};
    assert.equal((await push(stolen,a)).status,404);
    const completeImport = exclusions => req(`/imports/${importId}/complete`,{method:'POST',cookie:b.cookie,csrf:b.csrf,body:{exclusions}});
    assert.equal((await completeImport([])).status,409);
    await loseCommittedResponse('/sync/push',b.cookie,b.csrf,envelope(originals));
    const imported = await push(envelope(originals)); assert.deepEqual(imported.body.results.map(x=>x.outcome),['conflict','rejected','rejected','applied']);
    const exit = new Promise(resolve=>child.once('exit',resolve)); child.kill(); await exit; child = startServer();
    let restarted = false;
    for (let i=0;i<50;i++) { try { await req('/health/live'); restarted=true; break; } catch { await new Promise(resolve=>setTimeout(resolve,100)); } }
    assert.equal(restarted,true);
    const replayImport = await push(envelope(originals)); assert.deepEqual(replayImport.body.results.map(x=>x.outcome),['conflict','rejected','rejected','applied']);
    assert.deepEqual(replayImport.body.results.slice(0,3).map(x=>x.importDisposition),['unresolved','unresolved','unresolved']);
    const changedItemReplay={...conflictItem,importItemId:randomUUID()};
    assert.equal((await push(envelope([changedItemReplay]))).status,409);
    const otherPre=await req('/auth/csrf');
    const otherLogin=await req('/auth/login',{method:'POST',cookie:otherPre.cookie,csrf:otherPre.body.csrfToken,body:{email:emails[1],password:'a valid lengthy password',installationId:randomUUID(),deviceLabel:'Other synthetic installation'}});
    assert.equal(otherLogin.status,200);
    const otherActor={cookie:otherLogin.cookie,csrf:(await req('/auth/csrf',{cookie:otherLogin.cookie})).body.csrfToken};
    const otherEnvelope=mutations=>({...envelope(mutations),installationId:otherLogin.body.session.installationId});
    assert.equal((await push(otherEnvelope([create]),otherActor)).status,409);
    assert.equal((await push(otherEnvelope([conflictItem]),otherActor)).status,409);
    const foreignResolution={...foreignBody,requestId:randomUUID(),mutations:[{...makeMutation('2026-02-01',log('2026-02-01','foreign resolution')),resolvesMutationId:conflictItem.mutationId}]};
    assert.equal((await push(foreignResolution,a)).status,404);
    const progress = await req(`/imports/${importId}`,{cookie:b.cookie}); assert.equal(progress.body.processedItemCount,4); assert.equal(progress.body.acceptedItemCount,1);
    const resolution = {...update('reviewed import'),expectedRevision:'5',resolvesMutationId:conflictItem.mutationId};
    await loseCommittedResponse('/sync/push',b.cookie,b.csrf,envelope([resolution]));
    assert.equal((await push(envelope([resolution]))).body.results[0].outcome,'applied');
    const correction = {...makeMutation('2026-02-13',log('2026-02-13','corrected import')),resolvesMutationId:invalidItem.mutationId};
    assert.equal((await push(envelope([correction]))).body.results[0].outcome,'applied');
    await loseCommittedResponse(`/imports/${importId}/complete`,b.cookie,b.csrf,{exclusions:[{mutationId:excludedItem.mutationId,reasonCode:'USER_EXCLUDED'}]});
    const completed = await completeImport([{mutationId:excludedItem.mutationId,reasonCode:'USER_EXCLUDED'}]);
    assert.equal(completed.status,200); assert.equal(completed.body.status,'completed'); assert.equal(completed.body.acceptedItemCount,3); assert.equal(completed.body.excludedItemCount,1);
    const dispositions = await push(envelope([conflictItem,invalidItem,excludedItem]));
    assert.deepEqual(dispositions.body.results.map(x=>x.importDisposition),['accepted','accepted','excluded']);
    assert.deepEqual(dispositions.body.results.map(x=>x.resolvedByMutationId),[resolution.mutationId,correction.mutationId,undefined]);
    assert.equal((await completeImport([{mutationId:excludedItem.mutationId,reasonCode:'USER_EXCLUDED'}])).body.status,'completed');
    const badManifestId = randomUUID();
    assert.equal((await req('/imports',{method:'POST',cookie:b.cookie,csrf:b.csrf,body:{importId:badManifestId,manifestHash:'0'.repeat(64),sourceSchemaVersion:5,expectedItemCount:0}})).status,200);
    assert.equal((await req(`/imports/${badManifestId}/complete`,{method:'POST',cookie:b.cookie,csrf:b.csrf,body:{exclusions:[]}})).status,409);
    // A bad immutable manifest cannot discard committed batches or be repaired by replacing the hash.
    const brokenId = randomUUID();
    const brokenItem = {...makeMutation('2026-04-01',log('2026-04-01','frozen local')),importId:brokenId,importItemId:randomUUID()};
    const brokenBody = {importId:brokenId,manifestHash:'1'.repeat(64),sourceSchemaVersion:5,expectedItemCount:1};
    assert.equal((await req('/imports',{method:'POST',cookie:b.cookie,csrf:b.csrf,body:brokenBody})).status,200);
    const committed = await push(envelope([brokenItem])); assert.equal(committed.body.results[0].outcome,'applied');
    const committedRevision = committed.body.results[0].acceptedRevision;
    const brokenComplete = () => req(`/imports/${brokenId}/complete`,{method:'POST',cookie:b.cookie,csrf:b.csrf,body:{exclusions:[]}});
    const mismatch = await brokenComplete(); assert.equal(mismatch.status,409); assert.equal(mismatch.body.error.code,'IMPORT_MANIFEST_MISMATCH'); assert.equal(mismatch.body.error.retryable,false);
    const capture = async () => {
      const result = {};
      for (const table of ['account_sync_state','period_days','cycle_settings','log_entries','mutation_receipts','imports']) {
        const records = await db.query(`SELECT row_to_json(t)::text AS value FROM ${table} t WHERE user_id=$1 ORDER BY row_to_json(t)::text`,[b.user.id]);
        result[table] = records.map(row=>row.value);
      }
      return result;
    };
    const frozenSnapshot = await capture();
    assert.equal((await brokenComplete()).body.error.code,'IMPORT_MANIFEST_MISMATCH');
    assert.deepEqual(await capture(),frozenSnapshot);
    const brokenStatus = await req(`/imports/${brokenId}`,{cookie:b.cookie}); assert.notEqual(brokenStatus.body.status,'completed'); assert.equal(brokenStatus.body.acceptedItemCount,1);
    assert.equal((await req('/imports',{method:'POST',cookie:b.cookie,csrf:b.csrf,body:{...brokenBody,manifestHash:'2'.repeat(64)}})).status,409);
    assert.equal((await push(envelope([brokenItem]))).body.results[0].acceptedRevision,committedRevision);
    const reconciled=await req('/sync/pull',{cookie:b.cookie,headers});
    const confirmed = reconciled.body.items.find(item=>item.kind==='logEntry' && item.entityId==='2026-04-01');
    assert.equal(confirmed.revision,committedRevision); assert.equal(confirmed.payload.notes,'frozen local');
    const later = {...makeMutation('2026-04-01',log('2026-04-01','newer server edit')),operation:'update',expectedRevision:committedRevision};
    const laterResult = await push(envelope([later])); assert.equal(laterResult.body.results[0].outcome,'applied');
    const laterPull=await req(`/sync/pull?cursor=${encodeURIComponent(reconciled.body.nextCursor)}`,{cookie:b.cookie,headers});
    assert.equal(laterPull.body.items.find(item=>item.entityId==='2026-04-01').payload.notes,'newer server edit');
    // A new confirmed import against the original candidate has a fresh identity and cannot overwrite the later edit.
    const newId = randomUUID();
    const reviewedItem = {...makeMutation('2026-04-01',log('2026-04-01','frozen local')),importId:newId,importItemId:randomUUID()};
    const newManifest = [{itemId:reviewedItem.importItemId,mutationId:reviewedItem.mutationId,requestHash:canonicalHash({epoch,installationId:b.session.installationId,mutation:reviewedItem}).toString('hex')}];
    const newBody = {importId:newId,manifestHash:canonicalHash(newManifest).toString('hex'),sourceSchemaVersion:5,expectedItemCount:1};
    assert.equal((await req('/imports',{method:'POST',cookie:b.cookie,csrf:b.csrf,body:newBody})).status,200);
    const reviewed = await push(envelope([reviewedItem])); assert.equal(reviewed.body.results[0].outcome,'conflict'); assert.equal(reviewed.body.results[0].current.payload.notes,'newer server edit');
    const same = await push(envelope([reviewedItem])); assert.equal(same.body.results[0].outcome,'conflict');
    const reviewedStatus = await req(`/imports/${newId}`,{cookie:b.cookie}); assert.equal(reviewedStatus.body.processedItemCount,1); assert.equal(reviewedStatus.body.conflictItemCount,1);
    const excludedReview = await req(`/imports/${newId}/complete`,{method:'POST',cookie:b.cookie,csrf:b.csrf,body:{exclusions:[{mutationId:reviewedItem.mutationId,reasonCode:'KEEP_SERVER'}]}});
    assert.equal(excludedReview.body.status,'completed'); assert.equal(excludedReview.body.excludedItemCount,1);
    const stillCurrent = await db.query("SELECT notes,revision::text AS revision FROM log_entries WHERE user_id=$1 AND date_key='2026-04-01'",[b.user.id]);
    assert.equal(stillCurrent[0].notes,'newer server edit'); assert.equal(stillCurrent[0].revision,laterResult.body.results[0].acceptedRevision);
    // One original item cannot be both explicitly excluded and accepted by a competing resolution.
    const raceImportId = randomUUID();
    const raceItem = {...makeMutation('2026-04-01',log('2026-04-01','another candidate')),importId:raceImportId,importItemId:randomUUID()};
    const raceManifest = [{itemId:raceItem.importItemId,mutationId:raceItem.mutationId,requestHash:canonicalHash({epoch,installationId:b.session.installationId,mutation:raceItem}).toString('hex')}];
    const raceBody = {importId:raceImportId,manifestHash:canonicalHash(raceManifest).toString('hex'),sourceSchemaVersion:5,expectedItemCount:1};
    assert.equal((await req('/imports',{method:'POST',cookie:b.cookie,csrf:b.csrf,body:raceBody})).status,200);
    assert.equal((await push(envelope([raceItem]))).body.results[0].outcome,'conflict');
    const raceResolution = {...makeMutation('2026-04-01',log('2026-04-01','reviewed race')),operation:'update',expectedRevision:laterResult.body.results[0].acceptedRevision,resolvesMutationId:raceItem.mutationId};
    const dispositionRace = await Promise.all([
      push(envelope([raceResolution])),
      req(`/imports/${raceImportId}/complete`,{method:'POST',cookie:b.cookie,csrf:b.csrf,body:{exclusions:[{mutationId:raceItem.mutationId,reasonCode:'KEEP_SERVER'}]}}),
    ]);
    assert.deepEqual(dispositionRace.map(result=>result.status).sort(),[200,409]);
    const raceStatus = (await req(`/imports/${raceImportId}`,{cookie:b.cookie})).body;
    assert.equal(raceStatus.processedItemCount,1); assert.equal(raceStatus.acceptedItemCount+raceStatus.excludedItemCount,1);
    const disposition = await db.query('SELECT disposition,resolved_by_mutation_id FROM mutation_receipts WHERE user_id=$1 AND mutation_id=$2',[b.user.id,raceItem.mutationId]);
    assert.ok(['accepted','excluded'].includes(disposition[0].disposition));
    const doubleId=randomUUID();
    const doubleItem={...makeMutation('2026-04-01',log('2026-04-01','second conflict')),importId:doubleId,importItemId:randomUUID()};
    const doubleManifest=[{itemId:doubleItem.importItemId,mutationId:doubleItem.mutationId,requestHash:canonicalHash({epoch,installationId:b.session.installationId,mutation:doubleItem}).toString('hex')}];
    assert.equal((await req('/imports',{method:'POST',cookie:b.cookie,csrf:b.csrf,body:{importId:doubleId,manifestHash:canonicalHash(doubleManifest).toString('hex'),sourceSchemaVersion:5,expectedItemCount:1}})).status,200);
    const doubleConflict=await push(envelope([doubleItem])); assert.equal(doubleConflict.body.results[0].outcome,'conflict');
    const baseRevision=doubleConflict.body.results[0].current.revision;
    const resolutionChoice=notes=>({...makeMutation('2026-04-01',log('2026-04-01',notes)),operation:'update',expectedRevision:baseRevision,resolvesMutationId:doubleItem.mutationId});
    const competingResolutions=await Promise.all([push(envelope([resolutionChoice('choice A')])),push(envelope([resolutionChoice('choice B')]))]);
    assert.deepEqual(competingResolutions.map(result=>result.status).sort(),[200,409]);
    const doubleStatus=(await req(`/imports/${doubleId}`,{cookie:b.cookie})).body;
    assert.equal(doubleStatus.processedItemCount,1); assert.equal(doubleStatus.acceptedItemCount,1); assert.equal(doubleStatus.excludedItemCount,0);
    // Completion either observes a committed last item or refuses to complete prematurely.
    const edgeImportId = randomUUID();
    const edgeItem = {...makeMutation('2026-04-02',log('2026-04-02','edge')),importId:edgeImportId,importItemId:randomUUID()};
    const edgeManifest = [{itemId:edgeItem.importItemId,mutationId:edgeItem.mutationId,requestHash:canonicalHash({epoch,installationId:b.session.installationId,mutation:edgeItem}).toString('hex')}];
    const edgeBody = {importId:edgeImportId,manifestHash:canonicalHash(edgeManifest).toString('hex'),sourceSchemaVersion:5,expectedItemCount:1};
    assert.equal((await req('/imports',{method:'POST',cookie:b.cookie,csrf:b.csrf,body:edgeBody})).status,200);
    const edgeComplete = () => req(`/imports/${edgeImportId}/complete`,{method:'POST',cookie:b.cookie,csrf:b.csrf,body:{exclusions:[]}});
    const [edgePush, edgeCompletion] = await Promise.all([push(envelope([edgeItem])),edgeComplete()]);
    assert.equal(edgePush.status,200); assert.ok([200,409].includes(edgeCompletion.status));
    assert.equal((await edgeComplete()).body.status,'completed');
    // Inject independent failures at receipt insertion and import-progress update.
    const faultImportId=randomUUID();
    const faultItem={...makeMutation('2026-04-03',log('2026-04-03','rollback import')),importId:faultImportId,importItemId:randomUUID()};
    const faultManifest=[{itemId:faultItem.importItemId,mutationId:faultItem.mutationId,requestHash:canonicalHash({epoch,installationId:b.session.installationId,mutation:faultItem}).toString('hex')}];
    assert.equal((await req('/imports',{method:'POST',cookie:b.cookie,csrf:b.csrf,body:{importId:faultImportId,manifestHash:canonicalHash(faultManifest).toString('hex'),sourceSchemaVersion:5,expectedItemCount:1}})).status,200);
    const beforeFault=await capture();
    for(const [table,column,value] of [['mutation_receipts','mutation_id',faultItem.mutationId],['imports','id',faultImportId]]) {
      const suffix=randomUUID().replaceAll('-',''), fn=`stage4_fault_${suffix}`, trigger=`stage4_fault_trigger_${suffix}`;
      await db.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id = '${b.user.id}'::uuid AND NEW.${column} = '${value}'::uuid THEN RAISE EXCEPTION 'synthetic fault'; END IF; RETURN NEW; END $$`);
      await db.query(`CREATE TRIGGER ${trigger} BEFORE ${table==='imports'?'UPDATE':'INSERT'} ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      try { assert.equal((await push(envelope([faultItem]))).status,500); }
      finally { await db.query(`DROP TRIGGER ${trigger} ON ${table}`); await db.query(`DROP FUNCTION ${fn}()`); }
      assert.deepEqual(await capture(),beforeFault);
    }
    assert.equal((await push(envelope([faultItem]))).body.results[0].outcome,'applied');
    // Structural limits are measured against the full UTF-8 JSON, including escaped text.
    const boundaryItem = makeMutation('2026-08-01',log('2026-08-01','ёж "quoted"\n'));
    boundaryItem.payload.extra = '';
    const itemPadding = 24576-Buffer.byteLength(JSON.stringify(boundaryItem),'utf8');
    boundaryItem.payload.extra = 'x'.repeat(itemPadding);
    assert.equal(Buffer.byteLength(JSON.stringify(boundaryItem),'utf8'),24576);
    const belowItem={...boundaryItem,mutationId:randomUUID(),payload:{...boundaryItem.payload,extra:boundaryItem.payload.extra.slice(0,-1)}};
    assert.equal(Buffer.byteLength(JSON.stringify(belowItem),'utf8'),24575);
    assert.equal((await push(envelope([belowItem]))).body.results[0].outcome,'rejected');
    assert.equal((await push(envelope([boundaryItem]))).body.results[0].outcome,'rejected');
    const overItem = {...boundaryItem,mutationId:randomUUID(),payload:{...boundaryItem.payload,extra:boundaryItem.payload.extra+'x'}};
    const beforeOverItem = await capture();
    assert.equal((await push(envelope([overItem]))).status,400); assert.deepEqual(await capture(),beforeOverItem);
    const hundred = Array.from({length:100},(_,i)=>{
      const date = new Date(Date.UTC(2023,0,1+i)).toISOString().slice(0,10);
      return {mutationId:randomUUID(),kind:'periodDay',entityId:date,operation:'create',expectedRevision:null,payload:{dateKey:date}};
    });
    assert.equal((await push(envelope(hundred))).body.results.length,100);
    assert.equal((await push(envelope(hundred.slice(0,99)))).body.results.length,99);
    const before101 = await capture();
    assert.equal((await push(envelope([...hundred,{...hundred[0],mutationId:randomUUID(),entityId:'2023-12-31',payload:{dateKey:'2023-12-31'}}]))).status,400);
    assert.deepEqual(await capture(),before101);
    const wideItems = Array.from({length:12},(_,i)=>{
      const date=`2026-09-${String(i+1).padStart(2,'0')}`;
      return {mutationId:randomUUID(),kind:'periodDay',entityId:date,operation:'create',expectedRevision:null,payload:{dateKey:date,extra:i<11 ? 'x'.repeat(22000) : 'ёж "\\\n'}};
    });
    const wideEnvelope = envelope(wideItems);
    let wide = JSON.stringify(wideEnvelope);
    wideItems[11].payload.extra += 'x'.repeat(262144-Buffer.byteLength(wide,'utf8'));
    wide=JSON.stringify(wideEnvelope); assert.equal(Buffer.byteLength(wide,'utf8'),262144);
    assert.ok(wideItems.every(item=>Buffer.byteLength(JSON.stringify(item),'utf8')<=24576));
    const sendRaw = text => fetch(base+'/sync/push',{method:'POST',headers:{origin,cookie:b.cookie,'x-csrf-token':b.csrf,'content-type':'application/json'},body:text});
    wideItems[11].payload.extra=wideItems[11].payload.extra.slice(0,-1);
    const belowRequest=JSON.stringify(wideEnvelope); assert.equal(Buffer.byteLength(belowRequest,'utf8'),262143);
    assert.equal((await sendRaw(belowRequest)).status,200);
    for(const item of wideItems) item.mutationId=randomUUID();
    wideItems[11].payload.extra+='x'; wide=JSON.stringify(wideEnvelope);
    assert.equal(Buffer.byteLength(wide,'utf8'),262144);
    assert.equal((await sendRaw(wide)).status,200);
    const beforeOverRequest=await capture();
    assert.equal((await sendRaw(wide+' ')).status,413); assert.deepEqual(await capture(),beforeOverRequest);
    // More than 512 KiB of current rows must be split by bytes, even below the item-count limit.
    await db.transaction(async manager => {
      await manager.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[b.user.id]);
      const head = await manager.query('SELECT current_revision::text AS revision FROM account_sync_state WHERE user_id=$1 FOR UPDATE',[b.user.id]);
      await manager.query(`INSERT INTO log_entries(user_id,date_key,revision,last_device_id,flow_intensity,symptoms,mood,sexual_activity,vaginal_discharge,notes)
        SELECT $1,DATE '2025-01-01'+n,$3::bigint+n,$2,'light',ARRAY['cramps'],'calm',false,false,repeat('x',16000) FROM generate_series(1,40) n`,[b.user.id,b.session.installationId,head[0].revision]);
      await manager.query('UPDATE account_sync_state SET current_revision=current_revision+40 WHERE user_id=$1',[b.user.id]);
    });
    let largeCursor; let completedCursor; let largeCount=0; let pages=0; let firstLargePage;
    do {
      const page = await req(`/sync/pull${largeCursor ? `?cursor=${encodeURIComponent(largeCursor)}` : ''}`,{cookie:b.cookie,headers});
      assert.equal(page.status,200); assert.ok(Buffer.byteLength(JSON.stringify(page.body),'utf8')<=524288);
      if (pages===0) firstLargePage=page.body;
      if (pages===1) {
        const overPage={...firstLargePage,items:[...firstLargePage.items,page.body.items[0]]};
        assert.ok(Buffer.byteLength(JSON.stringify(overPage),'utf8')>524288);
        process.stdout.write(`Pull page at byte boundary: ${Buffer.byteLength(JSON.stringify(firstLargePage),'utf8')} bytes; next item exceeds 524288.\n`);
      }
      largeCount += page.body.items.filter(item=>item.kind==='logEntry' && item.entityId.startsWith('2025-')).length;
      completedCursor = page.body.nextCursor; largeCursor = page.body.hasMore ? page.body.nextCursor : null; pages++;
    } while(largeCursor);
    assert.equal(largeCount,40); assert.ok(pages>=2);
    // Pin a completed cursor, then add 201 small rows to exercise the item-count boundary.
    await db.transaction(async manager => {
      await manager.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[b.user.id]);
      const head = await manager.query('SELECT current_revision::text AS revision FROM account_sync_state WHERE user_id=$1 FOR UPDATE',[b.user.id]);
      await manager.query(`INSERT INTO period_days(user_id,date_key,revision,last_device_id)
        SELECT $1,DATE '2020-01-01'+n,$3::bigint+n,$2 FROM generate_series(1,201) n`,[b.user.id,b.session.installationId,head[0].revision]);
      await manager.query('UPDATE account_sync_state SET current_revision=current_revision+201 WHERE user_id=$1',[b.user.id]);
    });
    const page199 = await req(`/sync/pull?limit=199&cursor=${encodeURIComponent(completedCursor)}`,{cookie:b.cookie,headers});
    assert.equal(page199.body.items.length,199); assert.equal(page199.body.hasMore,true);
    const page200 = await req(`/sync/pull?cursor=${encodeURIComponent(completedCursor)}`,{cookie:b.cookie,headers});
    assert.equal(page200.body.items.length,200); assert.equal(page200.body.hasMore,true);
    const page201 = await req(`/sync/pull?cursor=${encodeURIComponent(page200.body.nextCursor)}`,{cookie:b.cookie,headers});
    assert.equal(page201.body.items.length,1); assert.equal(page201.body.hasMore,false);
    assert.equal((await req(`/sync/pull?limit=201&cursor=${encodeURIComponent(completedCursor)}`,{cookie:b.cookie,headers})).status,400);
    // Populate near-largest escaped log payloads, then request 100 small conflicting creates.
    const legalLarge=makeMutation('2021-01-02',log('2021-01-02','x'.repeat(16384)));
    const extraBytes=24576-Buffer.byteLength(JSON.stringify(legalLarge),'utf8');
    const controls=Math.floor(extraBytes/5), newlines=extraBytes%5;
    legalLarge.payload.notes='\x01'.repeat(controls)+'\n'.repeat(newlines)+'x'.repeat(16384-controls-newlines);
    assert.equal(Buffer.byteLength(legalLarge.payload.notes,'utf8'),16384);
    assert.equal(Buffer.byteLength(JSON.stringify(legalLarge),'utf8'),24576);
    await db.transaction(async manager => {
      await manager.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[b.user.id]);
      const head = await manager.query('SELECT current_revision::text AS revision FROM account_sync_state WHERE user_id=$1 FOR UPDATE',[b.user.id]);
      await manager.query(`INSERT INTO log_entries(user_id,date_key,revision,last_device_id,flow_intensity,symptoms,mood,sexual_activity,vaginal_discharge,notes)
        SELECT $1,DATE '2021-01-01'+n,$3::bigint+n,$2,'light',ARRAY['cramps'],'calm',false,false,repeat(chr(1),$4)||repeat(chr(10),$5)||repeat('x',16384-$4-$5) FROM generate_series(1,100) n`,[b.user.id,b.session.installationId,head[0].revision,controls,newlines]);
      await manager.query('UPDATE account_sync_state SET current_revision=current_revision+100 WHERE user_id=$1',[b.user.id]);
    });
    const hundredConflicts = Array.from({length:100},(_,i)=>{
      const date = new Date(Date.UTC(2021,0,2+i)).toISOString().slice(0,10);
      return makeMutation(date,log(date,'different'));
    });
    const conflictResponse = await push(envelope(hundredConflicts));
    assert.equal(conflictResponse.status,200); assert.equal(conflictResponse.body.results.length,100);
    assert.ok(conflictResponse.body.results.every(result=>result.outcome==='conflict'));
    const responseBytes=Buffer.byteLength(JSON.stringify(conflictResponse.body),'utf8');
    assert.ok(responseBytes>2300000 && responseBytes<3145728,`unexpected push size ${responseBytes}`);
    process.stdout.write(`Push response with 100 large conflicts: ${responseBytes} bytes.\n`);
    async function waitForUserLock() {
      for(let attempt=0;attempt<100;attempt++) {
        const waiting=await db.query("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT id FROM users WHERE id=%FOR UPDATE'");
        if(waiting[0].count>0) return;
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      throw new Error('Timed out waiting for sync user lock');
    }
    // Rotate an epoch after the initial session check while the push waits for the user lock.
    const epochEmail=`${randomUUID()}@example.test`; emails.push(epochEmail); const epochActor=await login(epochEmail);
    const epochState=(await req('/sync/state',{cookie:epochActor.cookie})).body;
    const epochItem=makeMutation('2030-01-01',log('2030-01-01','epoch race'));
    const epochBody={protocolVersion:1,schemaVersion:1,epoch:epochState.epoch,requestId:randomUUID(),installationId:epochActor.session.installationId,mutations:[epochItem]};
    const lockEpoch=db.createQueryRunner(); await lockEpoch.connect(); await lockEpoch.startTransaction();
    let epochResponse;
    try {
      await lockEpoch.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[epochActor.user.id]);
      const pending=req('/sync/push',{method:'POST',cookie:epochActor.cookie,csrf:epochActor.csrf,body:epochBody});
      await waitForUserLock();
      await lockEpoch.query('UPDATE account_sync_state SET epoch=$2 WHERE user_id=$1',[epochActor.user.id,randomUUID()]);
      await lockEpoch.commitTransaction(); epochResponse=await pending;
    } finally { if(lockEpoch.isTransactionActive) await lockEpoch.rollbackTransaction(); await lockEpoch.release(); }
    assert.equal(epochResponse.status,409); assert.equal(epochResponse.body.error.code,'SYNC_EPOCH_CHANGED');
    assert.equal((await db.query('SELECT mutation_id FROM mutation_receipts WHERE user_id=$1',[epochActor.user.id])).length,0);
    // Revocation while a writer waits must be observed by the locked session recheck.
    const revokeEmail=`${randomUUID()}@example.test`; emails.push(revokeEmail); const revokeActor=await login(revokeEmail);
    const revokeState=(await req('/sync/state',{cookie:revokeActor.cookie})).body;
    const revokeItem=makeMutation('2030-01-02',log('2030-01-02','revocation race'));
    const revokeBody={protocolVersion:1,schemaVersion:1,epoch:revokeState.epoch,requestId:randomUUID(),installationId:revokeActor.session.installationId,mutations:[revokeItem]};
    const lockRevoke=db.createQueryRunner(); await lockRevoke.connect(); await lockRevoke.startTransaction();
    let revokeResponse;
    try {
      await lockRevoke.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[revokeActor.user.id]);
      const pending=req('/sync/push',{method:'POST',cookie:revokeActor.cookie,csrf:revokeActor.csrf,body:revokeBody});
      await waitForUserLock();
      await lockRevoke.query('UPDATE sessions SET revoked_at=now() WHERE id=$1',[revokeActor.session.id]);
      await lockRevoke.commitTransaction(); revokeResponse=await pending;
    } finally { if(lockRevoke.isTransactionActive) await lockRevoke.rollbackTransaction(); await lockRevoke.release(); }
    assert.equal(revokeResponse.status,401);
    assert.equal((await db.query('SELECT mutation_id FROM mutation_receipts WHERE user_id=$1',[revokeActor.user.id])).length,0);
    // Race the actual account-delete endpoint with a queued write while a third connection holds the user lock.
    const deleteEmail=`${randomUUID()}@example.test`; emails.push(deleteEmail); const deleteActor=await login(deleteEmail);
    const deleteState=(await req('/sync/state',{cookie:deleteActor.cookie})).body;
    const deleteItem=makeMutation('2030-01-03',log('2030-01-03','account deletion race'));
    const deleteBody={protocolVersion:1,schemaVersion:1,epoch:deleteState.epoch,requestId:randomUUID(),installationId:deleteActor.session.installationId,mutations:[deleteItem]};
    const lockDelete=db.createQueryRunner(); await lockDelete.connect(); await lockDelete.startTransaction();
    let accountDeletion, racingWrite;
    try {
      await lockDelete.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[deleteActor.user.id]);
      const deleting=req('/account',{method:'DELETE',cookie:deleteActor.cookie,csrf:deleteActor.csrf,body:{currentPassword:'a valid lengthy password',confirmation:'DELETE'}});
      const writing=req('/sync/push',{method:'POST',cookie:deleteActor.cookie,csrf:deleteActor.csrf,body:deleteBody});
      await waitForUserLock(); await lockDelete.commitTransaction();
      [accountDeletion,racingWrite]=await Promise.all([deleting,writing]);
    } finally { if(lockDelete.isTransactionActive) await lockDelete.rollbackTransaction(); await lockDelete.release(); }
    assert.equal(accountDeletion.status,204); assert.ok([200,401].includes(racingWrite.status));
    for(const table of ['users','account_sync_state','log_entries','mutation_receipts']) {
      const key=table==='users'?'id':'user_id';
      assert.equal((await db.query(`SELECT 1 FROM ${table} WHERE ${key}=$1`,[deleteActor.user.id])).length,0);
    }
    // A rejected NUL note must not roll back valid neighbors, and its receipt must replay.
    const beforeNul = makeMutation('2040-01-01',log('2040-01-01','before'));
    const nul = makeMutation('2040-01-02',log('2040-01-02','bad\u0000note'));
    const afterNul = makeMutation('2040-01-03',log('2040-01-03','after'));
    const nulBatch = await push(envelope([beforeNul,nul,afterNul]));
    assert.equal(nulBatch.status,200);
    assert.deepEqual(nulBatch.body.results.map(result=>result.outcome),['applied','rejected','applied']);
    assert.equal(nulBatch.body.results[1].error.code,'INVALID_MUTATION');
    const nulReceipts = await db.query('SELECT mutation_id,outcome,error_code FROM mutation_receipts WHERE user_id=$1 AND mutation_id = ANY($2::uuid[])',[b.user.id,[beforeNul.mutationId,nul.mutationId,afterNul.mutationId]]);
    assert.equal(nulReceipts.length,3);
    assert.equal(nulReceipts.find(row=>row.mutation_id===nul.mutationId).outcome,'rejected');
    assert.equal(nulReceipts.find(row=>row.mutation_id===nul.mutationId).error_code,'INVALID_MUTATION');
    const savedNeighbors = await db.query("SELECT to_char(date_key,'YYYY-MM-DD') AS date_key,notes FROM log_entries WHERE user_id=$1 AND date_key BETWEEN '2040-01-01' AND '2040-01-03' ORDER BY date_key",[b.user.id]);
    assert.deepEqual(savedNeighbors.map(row=>[row.date_key,row.notes]),[['2040-01-01','before'],['2040-01-03','after']]);
    const nulReplay = await push(envelope([nul]));
    assert.equal(nulReplay.status,200); assert.equal(nulReplay.body.results[0].outcome,'rejected');
    assert.equal(nulReplay.body.results[0].error.code,'INVALID_MUTATION');
    assert.equal((await db.query('SELECT 1 FROM mutation_receipts WHERE user_id=$1 AND mutation_id=$2',[b.user.id,nul.mutationId])).length,1);
    assert.equal(nulReplay.body.currentRevision,nulBatch.body.currentRevision);

    // Imported deletes may create a missing tombstone only with a null expected revision.
    const fenceImportId = randomUUID();
    const importedFence = expectedRevision => ({mutationId:randomUUID(),kind:'periodDay',entityId:expectedRevision === null ? '2040-02-01' : '2040-02-02',operation:'delete',expectedRevision,payload:null,importId:fenceImportId,importItemId:randomUUID()});
    const fences = [importedFence(null),importedFence('1')];
    const fenceManifest = fences.map(m=>({itemId:m.importItemId,mutationId:m.mutationId,requestHash:canonicalHash({epoch,installationId:b.session.installationId,mutation:m}).toString('hex')})).sort((x,y)=>x.itemId.localeCompare(y.itemId));
    assert.equal((await req('/imports',{method:'POST',cookie:b.cookie,csrf:b.csrf,body:{importId:fenceImportId,manifestHash:canonicalHash(fenceManifest).toString('hex'),sourceSchemaVersion:5,expectedItemCount:2}})).status,200);
    const fenceResult = await push(envelope(fences));
    assert.equal(fenceResult.status,200); assert.deepEqual(fenceResult.body.results.map(result=>result.outcome),['applied','conflict']);
    assert.equal(fenceResult.body.results[1].error.code,'REVISION_CONFLICT');
    const fenceRows = await db.query("SELECT to_char(date_key,'YYYY-MM-DD') AS date_key,deleted_at FROM period_days WHERE user_id=$1 AND date_key BETWEEN '2040-02-01' AND '2040-02-02'",[b.user.id]);
    assert.equal(fenceRows.length,1); assert.equal(fenceRows[0].date_key,'2040-02-01'); assert.ok(fenceRows[0].deleted_at);
    assert.deepEqual((await push(envelope(fences))).body.results.map(result=>result.outcome),['applied','conflict']);

    const privateValues=['synthetic first','response deliberately lost','a valid lengthy password',b.cookie,b.csrf,
      ...emails,a.user.id,b.user.id,a.session.id,b.session.id,a.session.installationId,b.session.installationId];
    assert.ok(serverLog.includes('"route":"push"')); assert.ok(serverLog.includes('"route":"import_complete"'));
    for (const secret of privateValues) {
      assert.equal(serverLog.includes(secret),false);
      assert.equal(JSON.stringify(mismatch.body).includes(secret),false);
    }
    console.log('Sync push, state and pull HTTP integration checks passed.');
  } finally {
    child.kill();
    await db.query('DELETE FROM users WHERE normalized_email = ANY($1::text[])',[emails]);
    await db.destroy();
  }
}
void run();
