import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';

export const BIGGAN_PRESET_ID = 'biggan-deep-512-v1';
export const BIGGAN_POLICY_VERSION = 'biggan-imagenet-v1';
export const bigganModel = assertValid('model', {
  contract_version:'0.1.0', model_id:'biggan', name:'BigGAN-deep · ImageNet', project_year:2018,
  checkpoint_date:null, summary:'Pretrained BigGAN-deep 512px ImageNet generator with class, seed and truncation controls.',
  availability:'runnable', availability_reason:null, accession_id:'biggan-deep-imagenet-512',
  runtime_id:'biggan-deep-512-torch-v1', fidelity:'reconstruction',
  sources:['https://arxiv.org/abs/1809.11096','https://github.com/huggingface/pytorch-pretrained-BigGAN'],
  prompt_limits:null, wait_estimate_seconds:null, input_kind:'latent', source_images:[],
  presets:[{preset_id:BIGGAN_PRESET_ID,label:'ImageNet · 512px',credit_cost:1,
    parameters:{model_id:'biggan',width:512,height:512,image_count:1,class_id:207,truncation:0.4}}],
});
export function assertBigganRequest(request) {
  const checked=checkRunRequest(request,bigganModel);
  if(!checked.valid) throw new JobError(checked.code);
  if(request.input.kind!=='latent'||Object.keys(request.input).length!==1) throw new JobError('unsupported_parameters');
  const p=request.parameters;
  const second=Object.hasOwn(p,'secondary_class_id'), mix=Object.hasOwn(p,'class_mix');
  if(second!==mix || (second && (!Number.isInteger(p.secondary_class_id)||p.secondary_class_id<0||p.secondary_class_id>999||typeof p.class_mix!=='number'||!Number.isFinite(p.class_mix)||p.class_mix<0||p.class_mix>1))) throw new JobError('unsupported_parameters');
  const third=Object.hasOwn(p,'tertiary_class_id'), thirdMix=Object.hasOwn(p,'tertiary_class_mix');
  if(third!==thirdMix || (third && (!second || !Number.isInteger(p.tertiary_class_id)||p.tertiary_class_id<0||p.tertiary_class_id>999||typeof p.tertiary_class_mix!=='number'||!Number.isFinite(p.tertiary_class_mix)||p.tertiary_class_mix<0||p.tertiary_class_mix>1))) throw new JobError('unsupported_parameters');
  return request;
}
export function createBigganAdmission() {
  return async ({request})=>{
    assertBigganRequest(request);
    return {credits:1,maxAttempts:1,maxAttemptCostMicros:100_000,timeoutSeconds:180};
  };
}
