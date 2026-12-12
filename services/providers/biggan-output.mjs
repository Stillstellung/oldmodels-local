import { JobError } from '../jobs/store.mjs';
import { assertBigganRequest, BIGGAN_POLICY_VERSION, BIGGAN_PRESET_ID } from '../http/biggan-admission.mjs';
import pins from '../../config/biggan-runtime.json' with {type:'json'};
import { verifyModelPng } from './sd14-output.mjs';
const fail=()=>{throw new JobError('worker_failed');};
const validId=value=>typeof value==='string'&&/^[a-z0-9][a-z0-9._-]{0,95}$/.test(value)&&!value.includes('\n');
export function verifyBigganCompletion(job,value) {
  assertBigganRequest(job.request);
  if(!validId(job.run_id)||!validId(job.attempt_id)||job.output_prefix!==`runs/${job.run_id}/attempts/${job.attempt_id}/`||
    !Number.isSafeInteger(job.request.seed)||job.request.seed<0||job.request.seed>4294967295||!Array.isArray(value)||value.length!==2)fail();
  const [bytes,r]=value;
  if(!r||r.model_id!=='biggan'||r.accession_id!=='biggan-deep-imagenet-512'||r.preset_id!==BIGGAN_PRESET_ID||
    r.run_id!==job.run_id||r.attempt_id!==job.attempt_id||r.seed!==job.request.seed||
    r.measurement_kind!=='measured'||r.policy_version!==BIGGAN_POLICY_VERSION||r.policy_allowed!==true||r.fidelity!=='reconstruction'||
    r.source_revision!==pins.source_commit||r.checkpoint_sha256!==pins.source_sha256||r.source_checkpoint_sha256!==pins.source_sha256||
    r.checkpoint_bytes!==pins.source_bytes||r.artifact_lock_sha256!==pins.artifact_lock_sha256||r.runtime_sha256!==pins.runtime_sha256||
    r.code_revision!=='biggan-deep-512-torch-v1'||r.architecture!=='biggan-deep-512'||r.latent_size!==128||
    r.noise_distribution!=='truncated-normal-2-sigma-scaled'||r.device!=='CPU'||r.precision!=='float32'||
    typeof r.modal_image_id!=='string'||!/^im-[A-Za-z0-9_-]{1,200}$/.test(r.modal_image_id)||
    r.versions?.torch!=='2.8.0+cpu'||r.versions?.numpy!=='2.0.2'||r.versions?.scipy!=='1.15.3')fail();
  if(!r.parameters||Object.keys(r.parameters).length!==Object.keys(job.request.parameters).length||
    !Object.entries(job.request.parameters).every(([key,value])=>r.parameters[key]===value))fail();
  for(const key of ['load_seconds','inference_seconds','total_function_seconds'])if(!Number.isFinite(r[key])||r[key]<0||r[key]>180)fail();
  if(r.total_function_seconds+0.01<r.load_seconds+r.inference_seconds)fail();
  const image=verifyModelPng(bytes,{width:512,height:512});
  if(r.output_sha256!==image.sha256||r.output_bytes!==image.byte_size)fail();
  return {...image,receipt:r};
}
