import { isDeepStrictEqual } from 'node:util';
import { JobError } from '../jobs/store.mjs';
import { assertGanbreederRequest, ganbreederModel } from '../http/ganbreeder-admission.mjs';
import pins from '../../config/ganbreeder-runtime.json' with {type:'json'};
import { verifyModelPng } from './sd14-output.mjs';

export function verifyGanbreederCompletion(job,value) {
  assertGanbreederRequest(job.request);
  const fail=()=>{throw new JobError('worker_failed');};
  if(!Array.isArray(value)||value.length!==2||!Number.isSafeInteger(job.request.seed)||job.request.seed<0||job.request.seed>4294967295||
    ![job.run_id,job.attempt_id].every(id=>typeof id==='string'&&/^[a-z0-9][a-z0-9._-]{0,95}$/.test(id))||
    job.output_prefix!==`runs/${job.run_id}/attempts/${job.attempt_id}/`)fail();
  const [bytes,r]=value;
  if(!r||r.model_id!=='ganbreeder'||r.accession_id!==ganbreederModel.accession_id||r.code_revision!==ganbreederModel.runtime_id||
    r.preset_id!==job.request.preset_id||r.run_id!==job.run_id||r.attempt_id!==job.attempt_id||r.seed!==job.request.seed||
    !isDeepStrictEqual(r.parameters,job.request.parameters)||r.checkpoint_sha256!==pins.source_sha256||r.checkpoint_bytes!==pins.source_bytes||
    r.source_revision!==pins.source_commit||r.artifact_lock_sha256!==pins.artifact_lock_sha256||r.runtime_sha256!==pins.runtime_sha256||
    r.architecture!=='biggan-256'||r.latent_size!==140||r.fidelity!=='reconstruction'||r.measurement_kind!=='measured'||
    r.policy_version!=='ganbreeder-v1'||r.policy_allowed!==true||r.device!=='CPU'||r.precision!=='float32'||
    r.versions?.tensorflow!=='2.15.1'||r.versions?.numpy!=='1.26.4'||typeof r.modal_image_id!=='string'||!/^im-[A-Za-z0-9_-]{1,200}$/.test(r.modal_image_id))fail();
  for(const key of ['load_seconds','inference_seconds','total_function_seconds'])if(!Number.isFinite(r[key])||r[key]<0||r[key]>180)fail();
  if(r.total_function_seconds+.01<r.load_seconds+r.inference_seconds)fail();
  const image=verifyModelPng(bytes,{width:256,height:256});
  if(r.output_sha256!==image.sha256||r.output_bytes!==image.byte_size)fail();
  return {...image,receipt:r};
}
