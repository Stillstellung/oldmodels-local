import { randomUUID } from 'node:crypto';
import { JobError, JobStore } from '../jobs/store.mjs';
import { prepareBetaBudget } from '../jobs/budget.mjs';
import { artifact, digest, MAX_BYTES, stage, playback } from './artifacts.mjs';
import { audioRequest } from '../../web/features/audio/inference.ts';
import { videoRequest } from '../../web/features/video/inference.ts';
import { musicVaeRequest, musicVaeMidi, musicVaeSequence, melodyWav } from '../../web/features/audio/music.ts';
import definitions from '../workers/media-presets.json' with { type:'json' };

const first = async (db, sql, params) => (await db.query(sql,params)).rows[0];
const failure = code => { throw new JobError(code); };
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const medium = model => Object.hasOwn(definitions.models,model) ? definitions.models[model].medium : null;
export function parseParameters(value) {
  try {
    if (value?.model==='musicvae') return musicVaeRequest(value);
    return medium(value?.model)==='video' ? videoRequest(value) : audioRequest(value);
  } catch { return failure('invalid_request'); }
}

export function mediaConfig(env=process.env) {
  if (env.OLD_MODELS_MEDIA_ENABLED!=='1') return failure('not_found');
  const provider=env.OLD_MODELS_MEDIA_PROVIDER;
  if (provider==='local') {
    if (env.VERCEL || env.OLD_MODELS_PROVIDER_BILLING!=='none' || env.OLD_MODELS_RUNTIME_PROFILE!=='kubernetes-ampere')
      throw Error('Local execution requires a self-hosted profile');
  } else if (provider!=='modal' || env.LOCAL_SINGLE_USER==='1' || env.OLD_MODELS_UNMETERED==='1' ||
      (env.OLD_MODELS_PROVIDER_BILLING ?? 'modal')!=='modal' || env.OLD_MODELS_ACCOUNTS_ENABLED!=='1') {
    throw Error('Invalid media provider configuration');
  }
  const models=[...new Set((env.OLD_MODELS_MEDIA_MODELS ?? '').split(',').filter(Boolean))];
  const quotes={};
  const pricing=provider==='modal' ? JSON.parse(env.OLD_MODELS_MEDIA_QUOTES ?? '{}') : {};
  for (const name of models) {
    if (name==='musicvae') continue;
    if (!medium(name)) throw Error('Unknown media model');
    if (provider==='modal' && (!/^[a-zA-Z0-9_-]{1,64}$/.test(pricing[name]?.app ?? '') ||
        !/^im-[A-Za-z0-9_-]{1,160}$/.test(pricing[name]?.image ?? ''))) throw Error('Missing media deployment pin');
    const {credits,maxAttemptCostMicros}=provider==='local' ? {credits:1,maxAttemptCostMicros:1} : pricing[name] ?? {};
    if (![credits,maxAttemptCostMicros].every(x=>Number.isSafeInteger(x)&&x>0)) throw Error('Missing approved media quote');
    // The longer native diffusion presets can take several minutes on Metal or CPU.
    const slowLocal=provider==='local' && (medium(name)==='video' || name==='audioldm');
    quotes[name]={credits,maxAttemptCostMicros,maxAttempts:1,timeoutSeconds:slowLocal?900:name==='cogvideo'?660:300};
  }
  return {provider,models,quotes};
}

// Bind a JobStore operation to the same transaction as the private library entry.
export function boundStore(tx) {
  return new JobStore({ query:(sql,params)=>tx.query(sql,params), transaction:fn=>fn(tx) });
}
export async function publish(tx, item, files, receipt) {
  const size=files.reduce((n,f)=>n+f.info.size,0);
  const used=await first(tx,'SELECT COALESCE(sum(byte_size),0) AS size FROM media_items WHERE principal_id=$1',[item.principal_id]);
  if (size>MAX_BYTES || Number(used.size)+size>256*1024*1024) failure('quota_exceeded');
  const keys=files.map(f=>f.info.key);
  const removed=await tx.query('DELETE FROM media_cleanup WHERE storage_key=ANY($1::text[]) RETURNING storage_key',[keys]);
  if (removed.rows.length!==keys.length) failure('invalid_request');
  const saved=await first(tx,`UPDATE media_items SET artifacts=$2,receipt=$3,byte_size=$4
    WHERE id=$1 AND principal_id=$5 AND receipt IS NULL RETURNING id`,
    [item.id,JSON.stringify(files.map(f=>f.info)),JSON.stringify({...receipt,contract_version:'0.2.0',provider:item.provider}),size,item.principal_id]);
  if (!saved) failure('not_found');
}

const select=`SELECT m.*,r.state FROM media_items m LEFT JOIN runs r ON r.id=m.run_id WHERE m.principal_id=$1`;
function present(row,base) {
  const status=row.receipt ? 'completed' : ({starting:'running',reviewing:'running',expired:'failed',rejected:'failed'}[row.state] ?? row.state ?? 'failed');
  return {id:row.id,model:row.model_id,status,createdAt:new Date(row.created_at).toISOString(),
    receipt:row.receipt,artifacts:(row.artifacts ?? []).map(({key,...info})=>({...info,url:base+'/api/media/'+row.id+'/'+info.role}))};
}
export function mediaLibrary(db, objects, env=process.env) {
  const {provider,models,quotes}=mediaConfig(env);
  const base=env.NEXT_PUBLIC_BASE_PATH ?? '';
  async function owned(owner,id) {
    if (!idPattern.test(id)) return failure('not_found');
    return await first(db,select+' AND m.id=$2',[owner,id]) ?? failure('not_found');
  }
  async function available() {
    const {rows}=await db.query(`SELECT name FROM operational_heartbeats WHERE last_success_at>now()-interval '90 seconds'`);
    const alive=new Set(rows.map(r=>r.name));
    return models.filter(m=>m==='musicvae' || alive.has('media:'+provider+':'+m));
  }
  return {
    async list(owner) {
      const {rows}=await db.query(select+' ORDER BY m.created_at DESC LIMIT 100',[owner]);
      return {models:await available(),items:rows.map(row=>present(row,base))};
    },
    async get(owner,id) { return present(await owned(owner,id),base); },
    async file(owner,id,role,range) {
      const row=await owned(owner,id);
      const info=row.artifacts?.find(a=>a.role===role);
      if (!info) failure('not_found');
      return playback(objects,info,range);
    },
    async remove(owner,id) {
      const item=await owned(owner,id);
      await db.transaction(async tx=>{
        if (item.run_id) await boundStore(tx).cancel(item.run_id,owner,{remove:true});
        await tx.query('DELETE FROM media_items WHERE id=$1 AND principal_id=$2',[id,owner]);
      });
    },
    async submit(owner,key,body) {
      if (typeof key!=='string' || !/^[a-zA-Z0-9_-]{16,116}$/.test(key)) failure('invalid_request');
      const params=parseParameters(body);
      const model=params.model, browser=model==='musicvae';
      const fingerprint=digest(JSON.stringify(params));
      const replay=row=>row.request_digest===fingerprint ? row.id : failure('idempotency_conflict');
      const previous=await first(db,'SELECT * FROM media_items WHERE principal_id=$1 AND request_key=$2',[owner,key]);
      if (previous) return this.get(owner,replay(previous));
      if (!(await available()).includes(model)) failure('unavailable');
      const files=[];
      if (browser) {
        const {n}=await first(db,'SELECT count(*) AS n FROM media_items WHERE principal_id=$1',[owner]);
        if (Number(n)>=100) failure('quota_exceeded');
        const sequence=musicVaeSequence(params);
        files.push(artifact('master','midi',musicVaeMidi(params)),
          artifact('notes','json',JSON.stringify(sequence)),
          artifact('preview','wav',melodyWav(sequence,params.tempo,params.recipe?.playback_settings)));
        if (params.recipe) files.push(artifact('recipe','json',JSON.stringify(params.recipe)));
        await stage(db,files,objects);
      } else await prepareBetaBudget(db,new Date(),env);
      const id=await db.transaction(async tx=>{
        const principal=await first(tx,'SELECT id FROM principals WHERE id=$1 AND account_deleted_at IS NULL FOR UPDATE',[owner]);
        if (!principal) failure('not_found');
        const existing=await first(tx,'SELECT * FROM media_items WHERE principal_id=$1 AND request_key=$2',[owner,key]);
        if (existing) return replay(existing);
        const usage=await first(tx,`SELECT count(*) AS n,COALESCE(sum(CASE WHEN m.receipt IS NULL AND r.state IN ('queued','starting','running')
          THEN 16777216 ELSE m.byte_size END),0) AS size FROM media_items m LEFT JOIN runs r ON r.id=m.run_id
          WHERE m.principal_id=$1`,[owner]);
        if (Number(usage.n)>=100 || Number(usage.size)+(browser?files.reduce((n,f)=>n+f.info.size,0):MAX_BYTES)>256*1024*1024) failure('quota_exceeded');
        let runId=null;
        if (!browser) {
          const request={contract_version:'0.2.0',model_id:model,media_provider:provider,parameters:params,seed:params.seed,medium:medium(model)};
          const run=await boundStore(tx).admitValidated({principalId:owner,idempotencyKey:'media-'+key,request,quote:quotes[model]},
            ()=>({valid:parseParameters(request.parameters).model===request.model_id,code:'invalid_request'}));
          if (!['queued','starting','running'].includes(run.state)) failure('idempotency_conflict');
          runId=run.id;
          await tx.query("UPDATE runs SET account_save_state='manual' WHERE id=$1",[runId]);
        }
        const item=await first(tx,`INSERT INTO media_items(id,principal_id,request_key,request_digest,run_id,model_id,provider)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[randomUUID(),owner,key,fingerprint,runId,model,browser?'browser':provider]);
        if (browser) await publish(tx,item,files,{model,seed:params.seed,tempo:params.tempo,origin:'browser-submitted'});
        return item.id;
      });
      return this.get(owner,id);
    }
  };
}
