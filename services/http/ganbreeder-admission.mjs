import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';

export const ganbreederModel = assertValid('model', {
  contract_version:'0.1.0',model_id:'ganbreeder',name:'Ganbreeder',project_year:2018,checkpoint_date:null,
  summary:'Generate, vary and crossbreed images using the original BigGAN-256 weights.',
  availability:'runnable',availability_reason:null,accession_id:'ganbreeder-biggan-256-v2',runtime_id:'ganbreeder-tf-cpu-v1',fidelity:'reconstruction',
  sources:['https://www.joelsimon.net/ganbreeder','https://github.com/joel-simon/ganbreeder','https://www.kaggle.com/models/deepmind/biggan/TensorFlow1/256/2'],
  prompt_limits:null,wait_estimate_seconds:null,input_kind:'latent',source_images:[],
  presets:[{preset_id:'ganbreeder-256-v1',label:'Original BigGAN · 256px',credit_cost:1,
    parameters:{model_id:'ganbreeder',width:256,height:256,image_count:1,truncation:.5,
      latent:Array(140).fill(0),class_weights:[{class_id:207,weight:1}],operation:'random',parent_ids:[]}}],
});

export function assertGanbreederRequest(request) {
  const checked=checkRunRequest(request,ganbreederModel);
  if(!checked.valid)throw new JobError(checked.code);
  const p=request.parameters;
  if(Object.keys(request.input).length!==1 || new Set(p.class_weights.map(c=>c.class_id)).size!==p.class_weights.length ||
    Math.abs(p.class_weights.reduce((sum,c)=>sum+c.weight,0)-1)>1e-6 ||
    (p.operation==='mix' ? p.parent_ids.length<2 : p.operation!=='replay' && p.parent_ids.length!==({random:0,variation:1})[p.operation]) ||
    (p.parent_weights && (p.parent_weights.length!==p.parent_ids.length || (p.parent_ids.length>0 && Math.abs(p.parent_weights.reduce((sum,w)=>sum+w,0)-1)>1e-6))))throw new JobError('unsupported_parameters');
  return request;
}
export function createGanbreederAdmission() {
  return async ({request})=>{assertGanbreederRequest(request);return {credits:1,maxAttempts:1,maxAttemptCostMicros:100_000,timeoutSeconds:180};};
}
