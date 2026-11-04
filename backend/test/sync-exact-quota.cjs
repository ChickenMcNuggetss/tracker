require('reflect-metadata');
const assert = require('node:assert/strict');
const {randomUUID,randomBytes,createHmac,createHash} = require('node:crypto');
const {spawn} = require('node:child_process');
const {createDataSource} = require('../dist/database/data-source');
const {validateEnvironment} = require('../dist/config/environment');
const {SyncQuotaService} = require('../dist/sync/sync-quota.service');
const {canonicalHash} = require('../dist/sync/canonical-json');

async function run() {
  if(process.env.NODE_ENV !== 'test' || !process.env.DATABASE_URL) throw new Error('Dedicated test database required');
  const env=validateEnvironment(), db=createDataSource(env); await db.initialize(); await db.runMigrations();
  const runner=db.createQueryRunner(); await runner.connect(); await runner.startTransaction();
  const quota=new SyncQuotaService(env), user=randomUUID(), device=randomUUID(), epoch=randomUUID();
  const secrets={CSRF_HMAC_SECRET:randomBytes(32).toString('hex'),CURSOR_SIGNING_SECRET:randomBytes(32).toString('hex'),RATE_LIMIT_HMAC_SECRET:randomBytes(32).toString('hex')};
  let child;
  const limit=104857600n;
  try {
    await runner.query("SET LOCAL statement_timeout = '30s'");
    await runner.query('INSERT INTO users(id,email,normalized_email,password_hash) VALUES($1,$2,$2,$3)',[user,`${user}@example.test`,'synthetic']);
    await runner.query('INSERT INTO devices(user_id,installation_id,label) VALUES($1,$2,$3)',[user,device,'Synthetic']);
    await runner.query('INSERT INTO account_sync_state(user_id,epoch,current_revision) VALUES($1,$2,7000)',[user,epoch]);
    const importId=randomUUID(), emptyImportId=randomUUID(), conflictId=randomUUID(), rejectedId=randomUUID();
    await runner.query("INSERT INTO imports(user_id,id,installation_id,manifest_hash,source_schema_version,expected_item_count,processed_item_count,conflict_item_count,rejected_item_count,status) VALUES($1,$2,$3,$4,5,3,2,1,1,'needs_review')",[user,importId,device,Buffer.alloc(32)]);
    await runner.query('INSERT INTO imports(user_id,id,installation_id,manifest_hash,source_schema_version,expected_item_count) VALUES($1,$2,$3,$4,5,0)',[user,emptyImportId,device,canonicalHash([])]);
    await runner.query("INSERT INTO mutation_receipts(user_id,mutation_id,installation_id,request_hash,kind,entity_id,operation,outcome,result_revision,error_code,import_id,import_item_id) VALUES($1,$2,$3,$4,'cycleSettings','default','update','conflict',6999,'REVISION_CONFLICT',$5,$6),($1,$7,$3,$4,'periodDay','2026-05-02','create','rejected',NULL,'INVALID_MUTATION',$5,$8)",[user,conflictId,device,Buffer.alloc(32),importId,randomUUID(),rejectedId,randomUUID()]);
    await runner.query("INSERT INTO period_days(user_id,date_key,revision,last_device_id) VALUES($1,'2026-05-01',6998,$2)",[user,device]);
    await runner.query("INSERT INTO cycle_settings(user_id,revision,last_device_id,cycle_length,period_length) VALUES($1,6999,$2,28,5)",[user,device]);
    const seed = async (start,count,size) => runner.query(`INSERT INTO log_entries(user_id,date_key,revision,last_device_id,flow_intensity,symptoms,mood,sexual_activity,vaginal_discharge,notes,server_created_at,server_updated_at)
      SELECT $1,DATE '2000-01-01'+n,n,$2,'light',ARRAY['cramps'],'calm',false,false,repeat('x',$5),'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'
      FROM generate_series($3::int,$4::int) n`,[user,device,start,start+count-1,size]);
    await seed(1,6300,16000);
    await runner.query('UPDATE log_entries SET notes=$3 WHERE user_id=$1 AND revision=$2',[user,1,'Тест "ёж"\\\n']);
    let size=await quota.usage(runner.manager,user);
    assert.ok(size<limit-50000n,`initial fixture too large: ${size}`);
    await seed(6301,1,16000);
    let next=6302;
    const row=await runner.query("SELECT octet_length(row_to_json(t)::text)::int AS bytes FROM log_entries t WHERE user_id=$1 AND revision=6301",[user]);
    size=await quota.usage(runner.manager,user);
    const more=Math.max(0,Number((limit-size)/BigInt(row[0].bytes))-2);
    if(more) {await seed(next,more,16000); next+=more;}
    size=await quota.usage(runner.manager,user);
    while (limit-size>16000n) {
      const partial=Math.min(16000,Number((limit-size-1000n)/2n));
      await seed(next++,1,partial); size=await quota.usage(runner.manager,user);
      assert.ok(size<limit-500n,'fixture failed to reserve adjustment space');
    }
    const targetRevision=next;
    await seed(targetRevision,1,0);
    size=await quota.usage(runner.manager,user);
    const padding=Number(limit-1n-size);
    assert.ok(padding>=0 && padding<16000,`invalid padding ${padding}`);
    await runner.query('UPDATE log_entries SET notes=repeat($3,$4) WHERE user_id=$1 AND revision=$2',[user,targetRevision,'x',padding]);
    const below=await quota.usage(runner.manager,user); assert.equal(below,limit-1n);
    await runner.query("UPDATE log_entries SET notes=notes||'x' WHERE user_id=$1 AND revision=$2",[user,targetRevision]);
    const exact=await quota.usage(runner.manager,user); assert.equal(exact,limit);
    const snapshot=await runner.query('SELECT row_to_json(t)::text AS value FROM log_entries t WHERE user_id=$1 AND revision=$2',[user,targetRevision]);
    // The application configures a two-second statement timeout for normal requests.
    await runner.query("SET LOCAL statement_timeout = '2s'");
    await quota.assertGrowth(runner.manager,user,below);
    await runner.query('SAVEPOINT quota_boundary');
    await runner.query("UPDATE log_entries SET notes=notes||'x' WHERE user_id=$1 AND revision=$2",[user,targetRevision]);
    const over=await quota.usage(runner.manager,user); assert.equal(over,limit+1n);
    await assert.rejects(quota.assertGrowth(runner.manager,user,exact),e=>e.code==='SYNC_QUOTA_EXCEEDED' && e.getStatus()===409);
    await runner.query('ROLLBACK TO SAVEPOINT quota_boundary');
    assert.equal(await quota.usage(runner.manager,user),limit);
    assert.deepEqual(await runner.query('SELECT row_to_json(t)::text AS value FROM log_entries t WHERE user_id=$1 AND revision=$2',[user,targetRevision]),snapshot);
    const counts=await runner.query(`SELECT (SELECT count(*) FROM period_days WHERE user_id=$1)::int AS days,
      (SELECT count(*) FROM cycle_settings WHERE user_id=$1)::int AS settings,
      (SELECT count(*) FROM mutation_receipts WHERE user_id=$1)::int AS receipts,
      (SELECT count(*) FROM imports WHERE user_id=$1)::int AS imports,
      (SELECT current_revision FROM account_sync_state WHERE user_id=$1)::text AS revision`,[user]);
    assert.deepEqual(counts[0],{days:1,settings:1,receipts:2,imports:2,revision:'7000'});
    // Exercise the real HTTP path at the production limit after committing only this synthetic fixture.
    const sessionId=randomUUID(), verifier=randomBytes(32).toString('base64url'), nonce=randomBytes(32);
    const csrf=createHmac('sha256',secrets.CSRF_HMAC_SECRET).update(sessionId).update(nonce).digest('base64url');
    const hash=value=>createHash('sha256').update(value).digest();
    await runner.query(`INSERT INTO sessions(id,user_id,installation_id,verifier_hash,csrf_nonce,csrf_token_hash,idle_expires_at,absolute_expires_at,device_label)
      VALUES($1,$2,$3,$4,$5,$6,now()+interval '1 hour',now()+interval '1 hour','Synthetic')`,[sessionId,user,device,hash(verifier),nonce,hash(csrf)]);
    await runner.commitTransaction();
    const port=34233, origin='https://example.test', base=`http://127.0.0.1:${port}/api/v1`;
    child=spawn(process.execPath,['dist/main.js'],{env:{...process.env,...secrets,PORT:String(port),AUTH_ENABLED:'true',SYNC_API_ENABLED:'true',APP_ORIGIN:origin,PUBLIC_APP_URL:origin},stdio:'ignore'});
    let ready=false;
    for(let i=0;i<50;i++){try{await fetch(base+'/health/live');ready=true;break;}catch{await new Promise(resolve=>setTimeout(resolve,100));}}
    assert.equal(ready,true);
    const cookie=`__Host-tracker-session=${sessionId}.${verifier}`;
    const mutation={mutationId:randomUUID(),kind:'periodDay',entityId:'2040-01-01',operation:'create',expectedRevision:null,payload:{dateKey:'2040-01-01'}};
    const body={protocolVersion:1,schemaVersion:1,epoch,requestId:randomUUID(),installationId:device,mutations:[mutation]};
    const result=await fetch(base+'/sync/push',{method:'POST',headers:{origin,cookie,'x-csrf-token':csrf,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal(result.status,409); const error=await result.json(); assert.equal(error.error.code,'SYNC_QUOTA_EXCEEDED'); assert.equal(error.error.retryable,false);
    const afterHttp=await db.query(`SELECT (SELECT count(*) FROM period_days WHERE user_id=$1)::int AS days,
      (SELECT count(*) FROM cycle_settings WHERE user_id=$1)::int AS settings,
      (SELECT count(*) FROM mutation_receipts WHERE user_id=$1)::int AS receipts,
      (SELECT count(*) FROM imports WHERE user_id=$1)::int AS imports,
      (SELECT current_revision FROM account_sync_state WHERE user_id=$1)::text AS revision`,[user]);
    assert.deepEqual(afterHttp[0],counts[0]);
    assert.equal((await db.query("SELECT 1 FROM period_days WHERE user_id=$1 AND date_key='2040-01-01'",[user])).length,0);
    assert.equal((await db.query('SELECT 1 FROM mutation_receipts WHERE user_id=$1 AND mutation_id=$2',[user,mutation.mutationId])).length,0);
    const api=async(path,payload)=>{
      const response=await fetch(base+path,{method:'POST',headers:{origin,cookie,'x-csrf-token':csrf,'content-type':'application/json'},body:JSON.stringify(payload)});
      return {status:response.status,body:await response.json()};
    };
    const batch=mutations=>({protocolVersion:1,schemaVersion:1,epoch,requestId:randomUUID(),installationId:device,mutations});
    const snapshots=async()=>{
      const values={};
      for(const table of ['account_sync_state','period_days','cycle_settings','mutation_receipts','imports']) {
        values[table]=(await db.query(`SELECT row_to_json(t)::text AS value FROM ${table} t WHERE user_id=$1 ORDER BY row_to_json(t)::text`,[user])).map(row=>row.value);
      }
      return values;
    };
    const baseline=await snapshots();
    async function expectQuota(path,payload) {
      const response=await api(path,payload);
      assert.equal(response.status,409); assert.equal(response.body.error.code,'SYNC_QUOTA_EXCEEDED'); assert.equal(response.body.error.retryable,false);
      assert.deepEqual(await snapshots(),baseline);
    }
    await expectQuota('/imports',{importId:randomUUID(),manifestHash:'0'.repeat(64),sourceSchemaVersion:5,expectedItemCount:0});
    const concurrent = await Promise.all(['2040-02-01','2040-02-02'].map(date=>api('/sync/push',batch([{mutationId:randomUUID(),kind:'periodDay',entityId:date,operation:'create',expectedRevision:null,payload:{dateKey:date}}]))));
    assert.ok(concurrent.every(response=>response.status===409 && response.body.error.code==='SYNC_QUOTA_EXCEEDED'));
    assert.deepEqual(await snapshots(),baseline);
    const period=()=>({mutationId:randomUUID(),kind:'periodDay',entityId:'2026-05-01',operation:'create',expectedRevision:null,payload:{dateKey:'2026-05-01'}});
    const noop=period();
    const conflict={mutationId:randomUUID(),kind:'cycleSettings',entityId:'default',operation:'create',expectedRevision:null,payload:{id:'default',cycleLength:30,periodLength:5}};
    const rejected={...period(),payload:{dateKey:'2026-05-01',extra:'invalid'}};
    for(const item of [noop,conflict,rejected]) await expectQuota('/sync/push',batch([item]));
    const importedDelete={mutationId:randomUUID(),kind:'periodDay',entityId:'2040-01-02',operation:'delete',expectedRevision:null,payload:null,importId,importItemId:randomUUID()};
    await expectQuota('/sync/push',batch([importedDelete]));
    const resolution={...conflict,mutationId:randomUUID(),operation:'update',expectedRevision:'6999',resolvesMutationId:conflictId};
    await expectQuota('/sync/push',batch([resolution]));
    await expectQuota(`/imports/${importId}/complete`,{exclusions:[{mutationId:rejectedId,reasonCode:'USER_EXCLUDED'}]});
    await expectQuota(`/imports/${emptyImportId}/complete`,{exclusions:[]});
    const ordinaryDelete={...period(),operation:'delete',expectedRevision:'6998',payload:null};
    const mixedCreate={...period(),entityId:'2040-01-03',payload:{dateKey:'2040-01-03'}};
    await expectQuota('/sync/push',batch([ordinaryDelete,mixedCreate]));
    const deleted=await api('/sync/push',batch([ordinaryDelete]));
    assert.equal(deleted.status,200); assert.equal(deleted.body.results[0].outcome,'applied');
    process.stdout.write(`Serialized quota boundary: ${below}, ${exact}, ${over} bytes; increase above limit rejected and rolled back.\n`);
  } finally {
    if(child) {const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;}
    if(runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    await db.query('DELETE FROM users WHERE id=$1',[user]);
    await db.destroy();
  }
}
void run();
