import {JobError} from '../jobs/store.mjs';
import {verifyModelPng} from './sd14-output.mjs';
import {assertMuseumRequest,MUSEUM_POLICY} from '../http/museum-admission.mjs';
import profiles from '../../config/museum-runtime.json' with {type:'json'};
import locks from '../../config/museum-artifact-lock.json' with {type:'json'};
export function museumComponents(job,receipt){return [
 ...locks[job.request.model_id].files.filter(f=>/\.(pt|pth|pkl|pickle)$/.test(f.path)).map(f=>({component_id:`${job.request.model_id}-${f.path.toLowerCase().replaceAll('_','-')}`,role:f.path.includes('encoder')?'text-encoder':/dictionary|captions/.test(f.path)?'tokenizer':'generator',sha256:f.sha256})),
 {component_id:job.request.runtime_id,role:'runtime',sha256:receipt.runtime_sha256},
];}
export function verifyMuseumCompletion(job,value){
 assertMuseumRequest(job.request);const fail=()=>{throw new JobError('worker_failed');};
 if(job.output_prefix!==`runs/${job.run_id}/attempts/${job.attempt_id}/`||!Array.isArray(value)||value.length!==2)fail();
 const [bytes,r]=value,p=profiles[job.request.model_id];
 if(!r||r.model_id!==job.request.model_id||r.run_id!==job.run_id||r.attempt_id!==job.attempt_id||r.preset_id!==job.request.preset_id||r.seed!==job.request.seed||
 r.prompt!==job.request.input.prompt||r.checkpoint_revision!==p.checkpoint_revision||r.checkpoint_repo!==p.checkpoint_repo||r.fidelity_note!==p.fidelity_note||
 r.policy_version!==MUSEUM_POLICY||r.policy_allowed!==true||r.precision!=='float32'||r.device!=='CPU'||r.runtime_sha256!==p.runtime_sha256||
 !/^im-[A-Za-z0-9_-]+$/.test(r.modal_image_id??'')||r.versions?.torch!=='2.8.0+cpu')fail();
 if(!r.parameters||Object.keys(r.parameters).length!==Object.keys(p.parameters).length||!Object.entries(p.parameters).every(([k,v])=>r.parameters[k]===v))fail();
 if(!Number.isFinite(r.total_function_seconds)||r.total_function_seconds<0||r.total_function_seconds>120)fail();
 const image=verifyModelPng(bytes,{width:p.side,height:p.side});if(r.output_sha256!==image.sha256||r.output_bytes!==image.byte_size)fail();return{...image,receipt:r};
}
