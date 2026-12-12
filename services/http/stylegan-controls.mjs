/** Original TF1 StyleGAN controls; schema/catalog ownership remains coordinator-side. */
import { JobError } from '../jobs/store.mjs';
export const STYLEGAN_CONTROLS_PRESET_ID='ffhq-1024-controls-v2';
export const STYLEGAN_CONTROLS_POLICY_VERSION='stylegan-controls-v2';
export const STYLEGAN_MIX_LAYERS=Object.freeze({coarse:Object.freeze([0,1,2,3]),middle:Object.freeze([4,5,6,7]),fine:Object.freeze([8,9,10,11,12,13,14,15,16,17])});
export const STYLEGAN_CONTROLS_DEFAULTS=Object.freeze({model_id:'stylegan',width:1024,height:1024,image_count:1,
  mode:'single',secondary_seed:0,mix_scale:'coarse',blend_amount:0,truncation_psi:0.7,truncation_cutoff:8,noise_seed:null,randomize_noise:false});
const uint32=value=>Number.isSafeInteger(value)&&value>=0&&value<=4294967295;
export function assertStyleganControls(parameters){
  const fail=()=>{throw new JobError('unsupported_parameters');};
  if(!parameters||Array.isArray(parameters)||typeof parameters!=='object'||Object.keys(parameters).length!==Object.keys(STYLEGAN_CONTROLS_DEFAULTS).length||
    !Object.keys(STYLEGAN_CONTROLS_DEFAULTS).every(key=>Object.hasOwn(parameters,key)))fail();
  for(const key of ['model_id','width','height','image_count','truncation_cutoff','randomize_noise'])if(parameters[key]!==STYLEGAN_CONTROLS_DEFAULTS[key])fail();
  if(typeof parameters.mode!=='string'||typeof parameters.mix_scale!=='string'||!['single','mix','blend'].includes(parameters.mode)||!Object.hasOwn(STYLEGAN_MIX_LAYERS,parameters.mix_scale)||
    !uint32(parameters.secondary_seed)||(parameters.noise_seed!==null&&!uint32(parameters.noise_seed)))fail();
  for(const key of ['truncation_psi','blend_amount'])if(!Number.isFinite(parameters[key])||parameters[key]<0||parameters[key]>1)fail();
  return parameters;
}
