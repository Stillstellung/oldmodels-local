import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../tools/operations/migrate.mjs';
import { JobStore } from '../services/jobs/store.mjs';
import { digest, storage, sweep } from '../services/media/artifacts.mjs';
import { mediaConfig, mediaLibrary } from '../services/media/library.mjs';
import { createMediaRunner } from '../services/media/runner.mjs';
import lock from '../services/workers/audio/artifact-lock.json' with {type:'json'};

const local={OLD_MODELS_MEDIA_ENABLED:'1',OLD_MODELS_MEDIA_PROVIDER:'local',OLD_MODELS_MEDIA_MODELS:'musicvae,vits',
  OLD_MODELS_PROVIDER_BILLING:'none',OLD_MODELS_RUNTIME_PROFILE:'kubernetes-ampere',OLD_MODELS_UNMETERED:'1',
  LOCAL_SINGLE_USER:'1',OLD_MODELS_ORIGIN:'http://127.0.0.1:3000',OLD_MODELS_DATABASE_URL:'postgresql://db/oldmodels'};
const music={model:'musicvae',tempo:120,seed:3,notes:[{pitch:62,start:0,end:4}]};
const speech={model:'vits',seed:1,text:'test',speed:1,variation:0.4,timing:0.5};
const key='media-test-idempotency-key';
function wavFixture(parameters) {
  const data=Buffer.alloc(44+4410);
  data.write('RIFF'); data.writeUInt32LE(data.length-8,4); data.write('WAVEfmt ',8);data.writeUInt32LE(16,16);
  data.writeUInt16LE(1,20);data.writeUInt16LE(1,22);data.writeUInt32LE(22050,24);data.writeUInt32LE(44100,28);
  data.writeUInt16LE(2,32);data.writeUInt16LE(16,34);data.write('data',36);data.writeUInt32LE(data.length-44,40);
  return {wav:data.toString('base64'),receipt:{version:1,model:'vits',source_revision:lock.vits.revision,
    artifact_lock_sha256:digest(JSON.stringify(lock,null,2)+'\n'),sample_rate:22050,encoding:'PCM16 WAV',parameters,
    sha256:digest(data),bytes:data.length,duration_seconds:0.1,channels:1}};
}
async function setup(t,execute=wavFixture) {
  const db=await PGlite.create();
  const root=await mkdtemp(join(tmpdir(),'om-private-media-'));
  t.after(async()=>{await db.close();await rm(root,{recursive:true,force:true});});
  await migrate(db);
  for(const p of ['one','two']) await new JobStore(db).registerPrincipal(p,'verified',5);
  const env={...local,OLD_MODELS_MEDIA_STORAGE:root};
  const objects=storage(env);
  const lib=mediaLibrary(db,objects,env);
  const runner=createMediaRunner({db,objects,env,execute});
  return {db,objects,lib,runner};
}
test('media defaults disabled and cannot route a local account to paid compute',()=>{
  assert.throws(()=>mediaConfig({}));
  assert.throws(()=>mediaConfig({...local,OLD_MODELS_MEDIA_PROVIDER:'modal'}));
  assert.throws(()=>mediaConfig({...local,VERCEL:'1'}));
  assert.throws(()=>mediaConfig({OLD_MODELS_MEDIA_ENABLED:'1',OLD_MODELS_MEDIA_PROVIDER:'modal',
    OLD_MODELS_ACCOUNTS_ENABLED:'1',OLD_MODELS_MEDIA_MODELS:'cogvideo'}));
});
test('browser save validates notes, stays private, supports ranges, retries and owner deletion without compute',async t=>{
  const {db,objects,lib}=await setup(t);
  const saved=await lib.submit('one',key,music);
  assert.equal(saved.status,'completed');
  assert.equal(saved.receipt.provider,'browser');
  assert.equal((await lib.submit('one',key,music)).id,saved.id);
  await assert.rejects(lib.submit('one',key,{...music,seed:2}),{code:'idempotency_conflict'});
  await assert.rejects(lib.submit('one',key,{...music,notes:[]}),{code:'invalid_request'});
  assert.equal((await db.query('SELECT id FROM runs')).rows.length,0);
  assert.equal((await lib.list('two')).items.length,0);
  await assert.rejects(lib.file('two',saved.id,'master',null),{code:'not_found'});
  await assert.rejects(lib.remove('two',saved.id),{code:'not_found'});
  const range=await lib.file('one',saved.id,'master','bytes=0-3');
  assert.equal(range.status,206); assert.equal(await range.text(),'MThd');
  assert.equal(await (await lib.file('one',saved.id,'preview','bytes=0-3')).text(),'RIFF');
  const sequence=await (await lib.file('one',saved.id,'notes',null)).json();
  assert.equal(sequence.notes[0].quantizedEndStep,4);
  assert.equal((await lib.file('one',saved.id,'master','bytes=-2')).headers.get('Content-Length'),'2');
  assert.equal((await lib.file('one',saved.id,'master','bytes=999999-')).status,416);
  await db.query("UPDATE principals SET account_deleted_at=now() WHERE id='one'");
  assert.equal((await lib.list('one')).items.length,0);
  assert.equal((await db.query('SELECT * FROM media_cleanup')).rows.length,3);
  await sweep(db,objects);
  assert.equal((await db.query('SELECT * FROM media_cleanup')).rows.length,0);
});
test('one unavailable video worker leaves speech usable and can rejoin later',async t=>{
  const {db,objects}=await setup(t);
  const env={...local,OLD_MODELS_MEDIA_MODELS:'vits,cogvideo'};
  const lib=mediaLibrary(db,objects,env);
  const online=new Set(['vits','cogvideo']);
  const runner=createMediaRunner({db,objects,env,execute:wavFixture,online:model=>online.has(model)});
  await runner.ready();
  online.delete('cogvideo');
  await runner.ready();
  assert.deepEqual((await lib.list('one')).models,['vits']);
  await lib.submit('one',key,speech);
  assert.equal(await runner.tick(),'completed');
  online.add('cogvideo');
  await runner.ready();
  assert.deepEqual((await lib.list('one')).models,['vits','cogvideo']);
});
test('worker availability, one job per retry, verified WAV and one ledger settlement',async t=>{
  const {lib,runner,db}=await setup(t);
  await assert.rejects(lib.submit('one',key,speech),{code:'unavailable'});
  await runner.ready();
  const entry=await lib.submit('one',key,speech);
  assert.equal((await lib.submit('one',key,speech)).id,entry.id);
  assert.equal(await new JobStore(db).claim('vits','modal'),null);
  assert.equal(await new JobStore(db).claim('vits'),null);
  assert.equal(await runner.tick(),'completed');
  assert.equal(await runner.tick(),'idle');
  assert.equal((await lib.get('one',entry.id)).receipt.sample_rate,22050);
  assert.equal((await lib.file('one',entry.id,'master',null)).headers.get('Content-Type'),'audio/wav');
  assert.deepEqual((await db.query('SELECT reserved,spent FROM credit_days')).rows,[{reserved:0,spent:1}]);
  await lib.remove('one',entry.id);
  assert.equal((await lib.list('one')).items.length,0);
});
test('corrupt or late output never reaches the library and releases credits',async t=>{
  let cancel;
  const {lib,runner,db}=await setup(t,async p=>{
    if(cancel) await cancel();
    const result=wavFixture(p);
    if(!cancel)result.receipt.sha256='0'.repeat(64);
    return result;
  });
  await runner.ready();
  const item=await lib.submit('one',key,speech);
  assert.equal(await runner.tick(),'failed');
  assert.equal((await lib.get('one',item.id)).artifacts.length,0);
  const late=await lib.submit('one',key+'2',speech);
  cancel=()=>lib.remove('one',late.id);
  await runner.tick();
  await assert.rejects(lib.get('one',late.id),{code:'not_found'});
  assert.deepEqual((await db.query('SELECT reserved,spent FROM credit_days')).rows,[{reserved:0,spent:0}]);
});
test('interrupted saves leave no visible result and retry cleanup even after a failed removal',async t=>{
  const {db,objects,lib}=await setup(t);
  const put=objects.put;
  let count=0;
  objects.put=async (...args)=>{
    if(++count===2) throw Error('offline');
    return put(...args);
  };
  await assert.rejects(lib.submit('one',key,music),/offline/);
  assert.deepEqual((await lib.list('one')).items,[]);
  const pending=()=>db.query('SELECT storage_key FROM media_cleanup');
  assert.equal((await pending()).rows.length,2);
  await db.query("UPDATE media_cleanup SET available_at=now()");
  await assert.rejects(sweep(db,{remove:async()=>{throw Error('offline');}}),/offline/);
  assert.equal((await pending()).rows.length,2);
  await sweep(db,objects);
  assert.equal((await pending()).rows.length,0);
  assert.equal((await lib.submit('one',key,music)).status,'completed');
});
test('capacity check precedes a new attempt or debit and still accepts a replay',async t=>{
  const {db,lib,runner}=await setup(t);
  const first=await lib.submit('one',key,music);
  await db.query(`INSERT INTO media_items(id,principal_id,request_key,request_digest,model_id,provider,receipt,artifacts,byte_size)
    SELECT gen_random_uuid(),'one','full-'||i,repeat('a',64),'musicvae','browser','{}','[]',16777216
    FROM generate_series(1,16) i`);
  await runner.ready();
  await assert.rejects(lib.submit('one',key+'2',speech),{code:'quota_exceeded'});
  assert.equal((await lib.submit('one',key,music)).id,first.id);
  assert.equal((await db.query('SELECT * FROM runs')).rows.length,0);
});
