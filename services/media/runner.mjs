import { JobStore } from '../jobs/store.mjs';
import { verifyAudio } from '../../web/features/audio/verify.ts';
import { verifyVideo } from '../../web/features/video/verify.ts';
import { artifact, stage } from './artifacts.mjs';
import { boundStore, medium, mediaConfig, parseParameters, publish } from './library.mjs';

function verify(params, output, provider) {
  const video=medium(params.model)==='video';
  if (video) verifyVideo(output,params);
  else verifyAudio(output,params);
  const receipt=output.receipt;
  if (!video && (!Number.isSafeInteger(receipt.sample_rate) || receipt.sample_rate<8000 ||
      receipt.sample_rate>192000 || receipt.channels!==1)) throw Error('Invalid audio metadata');
  const files=[artifact('master',video?'mp4':'wav',Buffer.from(video ? output.mp4 : output.wav,'base64'))];
  if (video || params.model==='riffusion') {
    const bytes=Buffer.from(video ? output.poster : output.spectrogram,'base64');
    if (bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a') throw Error('Invalid PNG');
    files.push(artifact(video?'poster':'spectrogram','png',bytes));
  }
  // Keep owner-facing provenance bounded. Never persist a raw provider response.
  const clean={model:params.model,parameters:params,profile:provider==='local'?'local-port':'verified-profile'};
  for (const key of ['sample_rate','channels','duration_seconds','width','height','frames','fps','codec','function_seconds',
    'source_revision','base_revision','artifact_lock_sha256','device','runtime','deviations','encoding','python','accelerator','asset_check_seconds']) {
    const value=receipt[key];
    if (value!=null && JSON.stringify(value).length<=1024) clean[key]=value;
  }
  return {files,receipt:clean};
}

export function createMediaRunner({db,objects,execute,online=async()=>true,env=process.env,interval=5000}) {
  const config=mediaConfig(env);
  const models=config.models.filter(m=>medium(m));
  const store=new JobStore(db,{leaseSeconds:60});
  let available=[];
  async function ready() {
    const next=[];
    for (const model of models) {
      if (!await online(model)) {
        await db.query('DELETE FROM operational_heartbeats WHERE name=$1',['media:'+config.provider+':'+model]);
        continue;
      }
      next.push(model);
      await db.query(`INSERT INTO operational_heartbeats(name,last_success_at) VALUES ($1,now())
      ON CONFLICT(name) DO UPDATE SET last_success_at=now()`,['media:'+config.provider+':'+model]);
    }
    available=next;
  }
  async function acquire() {
    if (!available.length) return;
    return db.transaction(async tx=>{
      // Use the same dispatch lock as image jobs. An unjournalled active run
      // also blocks the existing image dispatcher until this worker settles.
      await tx.query('SELECT id FROM provider_dispatch_slot WHERE id=1 FOR UPDATE');
      const active=await tx.query(`SELECT 1 FROM runs WHERE state IN ('starting','running','reviewing')
        UNION ALL SELECT 1 FROM provider_dispatches WHERE state<>'settled'
        UNION ALL SELECT 1 FROM attempts WHERE accounting_source IS NULL AND state='leased' LIMIT 1`);
      if (active.rows.length) return;
      const job=await boundStore(tx).claim(available,config.provider);
      if (!job) return;
      const {rows}=await tx.query('SELECT * FROM media_items WHERE run_id=$1',[job.run_id]);
      const item=rows[0];
      if (!item || item.provider!==config.provider || item.model_id!==job.request.model_id ||
          job.request.contract_version!=='0.2.0') throw Error('Media route mismatch');
      return {job,item};
    });
  }
  async function tick() {
    const current=await acquire();
    if (!current) return 'idle';
    const {job,item}=current;
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),Math.max(1,Date.parse(job.deadline_at)-Date.now()));
    let checking=false;
    const pulse=setInterval(async()=>{
      if (checking) return;
      checking=true;
      try {
        if (!await store.heartbeat(job)) controller.abort();
        await ready();
      } catch { controller.abort(); }
      finally { checking=false; }
    },interval);
    try {
      if (!await store.heartbeat(job)) {
        await store.report(job,{succeeded:false,actualCostMicros:0,accountingSource:'estimated'});
        return 'cancelled';
      }
      const params=parseParameters(job.request.parameters);
      if (params.model!==item.model_id) throw Error('Wrong worker');
      const output=await execute(params,job.deadline_at,controller.signal);
      controller.signal.throwIfAborted();
      const {files,receipt}=verify(params,output,item.provider);
      await stage(db,files,objects);
      // Save and settle atomically, checking the attempt again after any I/O.
      const saved=await store.withRun(job.run_id,item.principal_id,async(tx,run)=>{
        const attempt=(await tx.query('SELECT * FROM attempts WHERE id=$1 FOR UPDATE',[job.attempt_id])).rows[0];
        if (!store.current(run,attempt,job.lease_token) || controller.signal.aborted) return false;
        await publish(tx,item,files,receipt);
        await store.accountAttempt(tx,run,attempt,item.provider==='local'?0:Number(run.max_attempt_cost_micros),'estimated');
        await tx.query("UPDATE attempts SET state='completed' WHERE id=$1",[job.attempt_id]);
        await tx.query("UPDATE runs SET account_save_state='saved' WHERE id=$1",[run.id]);
        await store.finish(tx,run,'succeeded');
        return true;
      });
      if (!saved) throw Error('Stale media attempt');
      return 'completed';
    } catch {
      const run=(await db.query('SELECT max_attempt_cost_micros FROM runs WHERE id=$1',[job.run_id])).rows[0];
      await store.report(job,{succeeded:false,actualCostMicros:item.provider==='local'?0:Number(run.max_attempt_cost_micros),accountingSource:'estimated'});
      return controller.signal.aborted?'cancelled':'failed';
    } finally {clearInterval(pulse); clearTimeout(timeout);}
  }
  return {ready,tick,reconcile:()=>store.reconcile()};
}
