import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPostgresDatabase } from '../jobs/postgres.mjs';
import { storage, sweep, readBounded } from './artifacts.mjs';
import { mediaConfig } from './library.mjs';
import { createMediaRunner } from './runner.mjs';

const env=process.env;
const config=mediaConfig(env);
const db=createPostgresDatabase(env.OLD_MODELS_DATABASE_URL);
const objects=storage();
const deadline=iso=>Math.floor(Date.parse(iso)/1000);
const remaining=iso=>Math.max(1,Date.parse(iso)-Date.now());
const maxResult=8*1024*1024;
let client,closing=false,stopping;
const modalNames={vits:'generate_vits',riffusion:'generate_riffusion',audioldm:'generate_audioldm',
  musicgen:'generate_musicgen','text2video-zero':'generate_text2video_zero',modelscope:'generate',cogvideo:'generate'};

async function modal(params,iso,signal) {
  // Only explicitly registered, pinned deployments may receive work.
  const {app,image}=JSON.parse(env.OLD_MODELS_MEDIA_QUOTES)[params.model];
  if (!client || !app || !image) throw Error('No verified deployment');
  const fn=await client.functions.fromName(app,modalNames[params.model]);
  signal.throwIfAborted();
  const limit={vits:180,riffusion:180,cogvideo:600}[params.model] ?? 240;
  const call=await fn.spawn([params,Math.min(deadline(iso),Math.floor(Date.now()/1000)+limit)]);
  const cancel=()=>{void call.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try {
    signal.throwIfAborted();
    const output=await call.get({timeoutMs:remaining(iso)});
    if (output?.receipt?.modal_image_id!==image) throw Error('Unexpected provider image');
    return output;
  } catch (error) { cancel(); throw error; }
  finally {signal.removeEventListener('abort',cancel);}
}

function native(params,iso,signal) {
  return new Promise((resolve,reject)=>{
    const {python,device}=JSON.parse(env.OLD_MODELS_NATIVE_WORKERS)[params.model];
    const child=execFile(python,['-m','services.workers.media_cli','--deadline',String(deadline(iso)),
      '--device',device],{
      signal,timeout:remaining(iso),maxBuffer:maxResult,
      env:{PATH:env.PATH,HOME:env.HOME,TMPDIR:env.TMPDIR,OLD_MODELS_MEDIA_ROOT:env.OLD_MODELS_MEDIA_ROOT,
        HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',PYTHONDONTWRITEBYTECODE:'1'}
    },(error,stdout)=>{
      if (error) return reject(Error('Local worker failed'));
      try { resolve(JSON.parse(stdout)); } catch { reject(Error('Malformed result')); }
    });
    child.stdin.on('error',()=>reject(Error('Input unavailable')));
    child.stdin.end(JSON.stringify(params));
  });
}

// Each isolated worker shares only its own private inbox with this trusted process.
async function volume(params,iso,signal) {
  const dir=join(env.OLD_MODELS_MEDIA_EXCHANGE,params.model);
  const ticket=join(dir,randomUUID());
  await writeFile(ticket+'.part',JSON.stringify({params,deadline:deadline(iso)}),{flag:'wx',mode:0o600});
  try {
    await rename(ticket+'.part',ticket+'.request');
    for (;;) {
      signal.throwIfAborted();
      try {
        return JSON.parse((await readBounded(ticket+'.result',maxResult)).toString('utf8'));
      } catch (error) { if (error.code!=='ENOENT') throw error; }
      await sleep(250,undefined,{signal});
    }
  } finally {
    for (const ext of ['request','result','part']) await rm(ticket+'.'+ext,{force:true});
  }
}

async function execute(params,iso,signal) {
  const local=env.OLD_MODELS_MEDIA_EXCHANGE?volume:native;
  const stop=new AbortController();
  stopping=()=>stop.abort();
  try {
    return await (config.provider==='modal'?modal:local)(params,iso,AbortSignal.any([signal,stop.signal]));
  } finally {stopping=null;}
}

for(const sig of ['SIGINT','SIGTERM']) process.once(sig,()=>{closing=true;stopping?.();});
async function work() {
  if (config.provider==='modal') {
    const {ModalClient}=await import('modal');
    client=new ModalClient();
  }
  async function online(model) {
    if (!env.OLD_MODELS_MEDIA_EXCHANGE) return true;
    try {
      const stamp=await stat(join(env.OLD_MODELS_MEDIA_EXCHANGE,model,'ready'));
      return stamp.isFile() && Date.now()-stamp.mtimeMs<45000;
    } catch {return false;}
  }
  const worker=createMediaRunner({db,objects,execute,online});
  let maintenance=0;
  while (!closing) {
    try {
      if (Date.now()>maintenance) {
        await worker.ready();
        await worker.reconcile();
        await sweep(db,objects);
        maintenance=Date.now()+30000;
      }
      if (await worker.tick()==='idle') await sleep(1200);
    } catch { console.error('Media maintenance failed. Retrying.');await sleep(5000); }
  }
}
// Repair abandoned image jobs and purge uploads even with no browser polling.
let busy=false;
async function maintainImages() {
  if (busy || closing || config.provider!=='local' || env.LOCAL_SINGLE_USER!=='1') return;
  const origin=env.OLD_MODELS_MEDIA_MAINTENANCE_ORIGIN==='http://127.0.0.1:3000'
    ? 'http://127.0.0.1:3000' : env.OLD_MODELS_MEDIA_EXCHANGE?'http://web:3000':env.OLD_MODELS_ORIGIN;
  if (origin!=='http://web:3000' && !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return;
  busy=true;
  try {
    const response=await fetch(origin+'/api/internal/dispatch',{method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+env.OLD_MODELS_DISPATCH_SECRET},signal:AbortSignal.timeout(25000)});
    if (!response.ok) throw Error();
    await response.body?.cancel();
  } catch {console.warn('Local image maintenance unavailable. Retrying.');}
  finally {busy=false;}
}
const maintenanceTimer=setInterval(maintainImages,15000);
try {await work();} finally {clearInterval(maintenanceTimer);await db.close();client?.close();}
