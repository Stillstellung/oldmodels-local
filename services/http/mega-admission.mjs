import { modelExpectations } from '../providers/runtime-profile.mjs';
import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';

export const MEGA_PINS = Object.freeze({
  model_revision: 'be8f4b3c6fd45793a2d6a61caa85b5cc051f1c07',
  decoder_revision: '9f990ec03ea054204706013e2176bbb498ebc387',
  tokenizer_revision: 'be8f4b3c6fd45793a2d6a61caa85b5cc051f1c07',
  checkpoint_sha256: '35a6c84b02cff45f7257283dbc7f2e4c403950ef146d9f0c9f5e6b9848b9602c',
  decoder_sha256: '5ef1a8f63877e450b2616169dcd1ab8f7b8a5eb95160549a1805e9e4511caa93',
  normalization_sha256: '26bc86b265dacb1f3974fc5aec5fd2523319a2a5207c6ff5c3c602a0f146574b',
  vqgan_jax_commit: '10ef240f8ace869e437f3c32d14898f61512db12',
  code_wheel_sha256: 'c16a5666c62bb65f842479bfacd91ffd0cd7e6bf864e69990a58e118972e7918',
  safety_revision: 'cb41f3a270d63d454d385fc2e4f571c487c253c5',
});
export const MEGA_POLICY_VERSION = 'mini-beta-v1';
export const POLICY_VERSION = MEGA_POLICY_VERSION;
export const megaModel = assertValid('model', {
  contract_version:'0.1.0', model_id:'dalle-mega', name:'DALL·E Mega (Craiyon)', project_year:2022,
  checkpoint_date:null, summary:'Original Mega weights and VQGAN decoder, reconstructed on an L4. One sample, without CLIP reranking.',
  availability:'runnable', availability_reason:null, accession_id:'dalle-mega-original-35a6c84b',
  runtime_id:modelExpectations('dalle-mega')?.runtime_id ?? 'dalle-mega-jax0430-l4-fp32-v1', fidelity:'reconstruction',
  sources:['https://huggingface.co/dalle-mini/dalle-mega','https://github.com/borisdayma/dalle-mini'],
  prompt_limits:{max_characters:500,max_tokens:64,tokenizer_id:'dalle-mega-bpe-be8f4b3c',truncation:'reject'},
  wait_estimate_seconds:300,input_kind:'text',source_images:[],
  presets:[{preset_id:'mega-256-cfg10-v1',label:'Original Mega · one sample',credit_cost:2,
    parameters:{model_id:'dalle-mega',width:256,height:256,image_count:1}}],
});
export function assertMegaRequest(request) {
  const checked=checkRunRequest(request,megaModel);
  if(!checked.valid) throw new JobError(checked.code);
  const expected=megaModel.presets[0].parameters;
  if(Object.keys(request.parameters).length!==Object.keys(expected).length ||
    !Object.entries(expected).every(([key,value])=>request.parameters[key]===value) ||
    Object.keys(request.input).length!==2 || request.input.kind!=='text') throw new JobError('unsupported_parameters');
  if(!request.input.prompt.trim() || Array.from(request.input.prompt).length>500) throw new JobError('invalid_request');
  return request;
}
/** Trusted CPU callback uses the original normalizer and BPE without truncation.
 * It applies the existing shared beta prompt policy to raw and normalized text.
 */
export function createMegaAdmission({validatePrompt}={}) {
  return async ({request})=>{
    assertMegaRequest(request);
    if(typeof validatePrompt!=='function') throw new JobError('policy_unavailable');
    let value;
    try {value=await validatePrompt(request.input.prompt);} catch {throw new JobError('policy_unavailable');}
    if(!value || value.tokenizer_revision!==MEGA_PINS.tokenizer_revision ||
      value.normalization_sha256!==MEGA_PINS.normalization_sha256 || value.normalization_seed!==0 ||
      value.policy_version!==MEGA_POLICY_VERSION || !Number.isSafeInteger(value.token_count_including_special) ||
      value.token_count_including_special<2) throw new JobError('policy_unavailable');
    if(value.token_count_including_special>64) throw new JobError('prompt_too_long');
    if(value.policy_allowed!==true) throw new JobError(value.policy_allowed===false?'policy_blocked':'policy_unavailable');
    return {credits:2,maxAttempts:1,maxAttemptCostMicros:500_000,timeoutSeconds:300};
  };
}
