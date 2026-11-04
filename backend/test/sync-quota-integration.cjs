require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { createDataSource } = require('../dist/database/data-source');
const { validateEnvironment } = require('../dist/config/environment');
const { SyncQuotaService } = require('../dist/sync/sync-quota.service');
const { canonicalHash } = require('../dist/sync/canonical-json');
async function run() {
  if (process.env.NODE_ENV !== 'test' || !process.env.DATABASE_URL) throw new Error('Dedicated test database required');
  const db = createDataSource(validateEnvironment()); await db.initialize(); await db.runMigrations();
  const origin='https://example.test', port=34232, base=`http://127.0.0.1:${port}/api/v1`;
  const secrets={CSRF_HMAC_SECRET:randomBytes(32).toString('hex'),CURSOR_SIGNING_SECRET:randomBytes(32).toString('hex'),RATE_LIMIT_HMAC_SECRET:randomBytes(32).toString('hex')};
  const email=`${randomUUID()}@example.test`, second=`${randomUUID()}@example.test`, concurrentEmail=`${randomUUID()}@example.test`, raceEmails=[`${randomUUID()}@example.test`,`${randomUUID()}@example.test`], password='a valid lengthy password';
  let child;
  async function start(extra) {
    child=spawn(process.execPath,['dist/main.js'],{env:{...process.env,...secrets,PORT:String(port),AUTH_ENABLED:'true',SYNC_API_ENABLED:'true',APP_ORIGIN:origin,PUBLIC_APP_URL:origin,SYNC_ACCOUNT_BYTES_LIMIT:'1',...extra},stdio:'ignore'});
    for(let i=0;i<50;i++){ try {await fetch(base+'/health/live'); return;} catch {await new Promise(resolve=>setTimeout(resolve,100));} }
    throw new Error('Server did not start');
  }
  async function stop() { if(child && child.exitCode === null) { const done=new Promise(resolve=>child.once('exit',resolve)); child.kill(); await done; } }
  async function req(path,{method='GET',cookie,csrf,body}={}) {
    const response=await fetch(base+path,{method,headers:{origin,...(cookie?{cookie}:{}),...(csrf?{'x-csrf-token':csrf}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const text=await response.text(); return {status:response.status,data:text?JSON.parse(text):null,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  try {
    await start({});
    const pre=await req('/auth/csrf');
    assert.equal((await req('/auth/register',{method:'POST',cookie:pre.cookie,csrf:pre.data.csrfToken,body:{email,password}})).status,202);
    const login=await req('/auth/login',{method:'POST',cookie:pre.cookie,csrf:pre.data.csrfToken,body:{email,password,installationId:randomUUID(),deviceLabel:'Synthetic'}});
    assert.equal(login.status,200); const session=login.cookie, csrf=(await req('/auth/csrf',{cookie:session})).data.csrfToken;
    const state=await req('/sync/state',{cookie:session}); const epoch=state.data.epoch, installationId=login.data.session.installationId;
    const mutation={mutationId:randomUUID(),kind:'periodDay',entityId:'2026-03-01',operation:'create',expectedRevision:null,payload:{dateKey:'2026-03-01'}};
    const push=mutations=>req('/sync/push',{method:'POST',cookie:session,csrf,body:{protocolVersion:1,schemaVersion:1,epoch,requestId:randomUUID(),installationId,mutations}});
    const refused=await push([mutation]); assert.equal(refused.status,409); assert.equal(refused.data.error.code,'SYNC_QUOTA_EXCEEDED'); assert.equal(refused.data.error.retryable,false);
    assert.equal((await req('/sync/state',{cookie:session})).data.currentRevision,'0');
    await db.transaction(async m=>{await m.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[login.data.user.id]); await m.query('SELECT user_id FROM account_sync_state WHERE user_id=$1 FOR UPDATE',[login.data.user.id]); await m.query("INSERT INTO period_days(user_id,date_key,revision,last_device_id) VALUES($1,'2026-03-01',1,$2)",[login.data.user.id,installationId]); await m.query('UPDATE account_sync_state SET current_revision=1 WHERE user_id=$1',[login.data.user.id]);});
    const deletion={...mutation,mutationId:randomUUID(),operation:'delete',expectedRevision:'1',payload:null};
    assert.equal((await push([deletion])).data.results[0].outcome,'applied');
    await db.transaction(async m=>{await m.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[login.data.user.id]); await m.query('SELECT user_id FROM account_sync_state WHERE user_id=$1 FOR UPDATE',[login.data.user.id]); await m.query("INSERT INTO period_days(user_id,date_key,revision,last_device_id) VALUES($1,'2026-03-02',3,$2)",[login.data.user.id,installationId]); await m.query('UPDATE account_sync_state SET current_revision=3 WHERE user_id=$1',[login.data.user.id]);});
    await stop(); await start({SYNC_WRITES_PAUSED:'true',REGISTRATION_PAUSED:'true'});
    assert.equal((await req('/sync/state',{cookie:session})).status,200);
    assert.equal((await push([{...mutation,mutationId:randomUUID()}])).data.error.code,'SYNC_WRITES_PAUSED');
    assert.equal((await push([deletion])).data.results[0].outcome,'applied');
    const pausedDelete={...deletion,mutationId:randomUUID(),entityId:'2026-03-02',expectedRevision:'3'};
    assert.equal((await push([pausedDelete])).data.results[0].outcome,'applied');
    const pre2=await req('/auth/csrf'); assert.equal((await req('/auth/register',{method:'POST',cookie:pre2.cookie,csrf:pre2.data.csrfToken,body:{email:second,password}})).data.error.code,'REGISTRATION_PAUSED');
    await stop(); await start({ACCOUNT_LIMIT:'1'});
    const pre3=await req('/auth/csrf'); const full=await req('/auth/register',{method:'POST',cookie:pre3.cookie,csrf:pre3.data.csrfToken,body:{email:second,password}});
    assert.equal(full.status,409); assert.equal(full.data.error.code,'ACCOUNT_CAPACITY_REACHED'); assert.equal(full.data.error.retryable,false);
    assert.equal((await req('/account',{method:'DELETE',cookie:session,csrf,body:{currentPassword:password,confirmation:'DELETE'}})).status,204);
    const racePre = await Promise.all([req('/auth/csrf'),req('/auth/csrf')]);
    const registrations = await Promise.all(raceEmails.map((address,index)=>req('/auth/register',{method:'POST',cookie:racePre[index].cookie,csrf:racePre[index].data.csrfToken,body:{email:address,password}})));
    assert.deepEqual(registrations.map(result=>result.status).sort(),[202,409]);
    const count = await db.query('SELECT count(*)::int AS count FROM users WHERE normalized_email = ANY($1::text[])',[raceEmails]); assert.equal(count[0].count,1);
    await stop(); await start({SYNC_ACCOUNT_BYTES_LIMIT:'3000'});
    const pre4=await req('/auth/csrf');
    assert.equal((await req('/auth/register',{method:'POST',cookie:pre4.cookie,csrf:pre4.data.csrfToken,body:{email:concurrentEmail,password}})).status,202);
    const concurrentLogin=await req('/auth/login',{method:'POST',cookie:pre4.cookie,csrf:pre4.data.csrfToken,body:{email:concurrentEmail,password,installationId:randomUUID(),deviceLabel:'Synthetic concurrent'}});
    assert.equal(concurrentLogin.status,200);
    const concurrentCookie=concurrentLogin.cookie, concurrentCsrf=(await req('/auth/csrf',{cookie:concurrentCookie})).data.csrfToken;
    const concurrentState=(await req('/sync/state',{cookie:concurrentCookie})).data;
    const concurrentItems = ['2026-04-01','2026-04-02'].map(date=>({mutationId:randomUUID(),kind:'logEntry',entityId:date,operation:'create',expectedRevision:null,payload:{dateKey:date,flowIntensity:'light',symptoms:['cramps'],mood:'calm',sexualActivity:false,vaginalDischarge:false,notes:'x'.repeat(1400)}}));
    const concurrent = await Promise.all(concurrentItems.map(item=>req('/sync/push',{method:'POST',cookie:concurrentCookie,csrf:concurrentCsrf,body:{protocolVersion:1,schemaVersion:1,epoch:concurrentState.epoch,requestId:randomUUID(),installationId:concurrentLogin.data.session.installationId,mutations:[item]}})));
    assert.deepEqual(concurrent.map(result=>result.status).sort(),[200,409]);
    const observed=await db.query(`SELECT (SELECT count(*) FROM log_entries WHERE user_id=$1)::int AS logs,
      (SELECT count(*) FROM mutation_receipts WHERE user_id=$1)::int AS receipts,
      (SELECT current_revision FROM account_sync_state WHERE user_id=$1)::text AS revision`,[concurrentLogin.data.user.id]);
    assert.deepEqual(observed[0],{logs:1,receipts:1,revision:'1'});
    // Prepare reviewable imports with headroom, then set the quota exactly to current usage.
    await stop(); await start({SYNC_ACCOUNT_BYTES_LIMIT:'10000'});
    const winnerIndex=concurrent.findIndex(result=>result.status===200), winner=concurrentItems[winnerIndex];
    const importId=randomUUID();
    const createImport=body=>req('/imports',{method:'POST',cookie:concurrentCookie,csrf:concurrentCsrf,body});
    assert.equal((await createImport({importId,manifestHash:'a'.repeat(64),sourceSchemaVersion:5,expectedItemCount:3})).status,200);
    const conflict={...winner,mutationId:randomUUID(),expectedRevision:null,payload:{...winner.payload,notes:'different'},importId,importItemId:randomUUID()};
    const invalid={...concurrentItems[1-winnerIndex],mutationId:randomUUID(),payload:{...concurrentItems[1-winnerIndex].payload,mood:'invalid'},importId,importItemId:randomUUID()};
    const sendConcurrent=mutations=>req('/sync/push',{method:'POST',cookie:concurrentCookie,csrf:concurrentCsrf,body:{protocolVersion:1,schemaVersion:1,epoch:concurrentState.epoch,requestId:randomUUID(),installationId:concurrentLogin.data.session.installationId,mutations}});
    assert.deepEqual((await sendConcurrent([conflict,invalid])).data.results.map(result=>result.outcome),['conflict','rejected']);
    const emptyId=randomUUID();
    assert.equal((await createImport({importId:emptyId,manifestHash:canonicalHash([]).toString('hex'),sourceSchemaVersion:5,expectedItemCount:0})).status,200);
    const quotaService=new SyncQuotaService(validateEnvironment());
    const exactUsage=await quotaService.usage(db.manager,concurrentLogin.data.user.id);
    await stop(); await start({SYNC_ACCOUNT_BYTES_LIMIT:String(exactUsage)});
    const snapshot=async()=>{
      const all={};
      for(const table of ['account_sync_state','period_days','cycle_settings','log_entries','mutation_receipts','imports']) {
        all[table]=(await db.query(`SELECT row_to_json(t)::text AS value FROM ${table} t WHERE user_id=$1 ORDER BY row_to_json(t)::text`,[concurrentLogin.data.user.id])).map(row=>row.value);
      }
      return all;
    };
    const baseline=await snapshot();
    assert.equal((await sendConcurrent([winner])).data.results[0].outcome,'applied');
    assert.deepEqual(await snapshot(),baseline);
    async function refusedWithoutChange(operation) {
      const result=await operation(); assert.equal(result.status,409); assert.equal(result.data.error.code,'SYNC_QUOTA_EXCEEDED'); assert.equal(result.data.error.retryable,false);
      assert.deepEqual(await snapshot(),baseline);
    }
    await refusedWithoutChange(()=>createImport({importId:randomUUID(),manifestHash:'0'.repeat(64),sourceSchemaVersion:5,expectedItemCount:0}));
    const noop={...winner,mutationId:randomUUID()};
    const changed={...winner,mutationId:randomUUID(),payload:{...winner.payload,notes:'different again'}};
    const rejected={...winner,mutationId:randomUUID(),payload:{...winner.payload,mood:'invalid'}};
    for(const item of [noop,changed,rejected]) await refusedWithoutChange(()=>sendConcurrent([item]));
    const importedDelete={mutationId:randomUUID(),kind:'periodDay',entityId:'2026-06-01',operation:'delete',expectedRevision:null,payload:null,importId,importItemId:randomUUID()};
    await refusedWithoutChange(()=>sendConcurrent([importedDelete]));
    const resolution={...winner,mutationId:randomUUID(),operation:'update',expectedRevision:'1',payload:{...winner.payload,notes:'z'.repeat(2000)},resolvesMutationId:conflict.mutationId};
    await refusedWithoutChange(()=>sendConcurrent([resolution]));
    await refusedWithoutChange(()=>req(`/imports/${importId}/complete`,{method:'POST',cookie:concurrentCookie,csrf:concurrentCsrf,body:{exclusions:[{mutationId:invalid.mutationId,reasonCode:'USER_EXCLUDED'}]}}));
    await refusedWithoutChange(()=>req(`/imports/${emptyId}/complete`,{method:'POST',cookie:concurrentCookie,csrf:concurrentCsrf,body:{exclusions:[]}}));
    const mixedDelete={...winner,mutationId:randomUUID(),operation:'delete',expectedRevision:'1',payload:null};
    const mixedCreate={...concurrentItems[1-winnerIndex],mutationId:randomUUID(),payload:{...concurrentItems[1-winnerIndex].payload,notes:'x'.repeat(3000)}};
    await refusedWithoutChange(()=>sendConcurrent([mixedDelete,mixedCreate]));
    assert.equal((await sendConcurrent([mixedDelete])).data.results[0].outcome,'applied');
    console.log('Quota, registration capacity, pause, reads and account deletion checks passed.');
  } finally { await stop(); await db.query('DELETE FROM users WHERE normalized_email = ANY($1::text[])',[[email,second,concurrentEmail,...raceEmails]]); await db.destroy(); }
}
void run();
