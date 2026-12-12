import { acceptsPinnedGpuReceipt, modelExpectations } from './runtime-profile.mjs';
import { isIntegrityOnly } from './output-integrity.mjs';
import { JobError } from '../jobs/store.mjs';
import { assertMiniRequest, MINI_PINS, MINI_POLICY_VERSION } from '../http/mini-admission.mjs';
import { assertMegaRequest, MEGA_PINS } from '../http/mega-admission.mjs';
import megaInventory from '../../config/dalle-mega-artifact-files.json' with { type: 'json' };
import { verifyModelPng } from './sd14-output.mjs';

const artifactPins = [
  [
    "dalle-mini/b379105618f722c8b215efb98c6b0b58e2cf9ea2/config.json",
    1329,
    "203a49dc01d45ec1f1313d5e55ce5fcd268a39bcfad0bf159f1ca0ddb98168ad"
  ],
  [
    "dalle-mini/b379105618f722c8b215efb98c6b0b58e2cf9ea2/flax_model.msgpack",
    1751336743,
    "df70127fbf804aaec7b9eeb54bc123283405ea74e5047bede4986638a384951a"
  ],
  [
    "dalle-mini/b379105618f722c8b215efb98c6b0b58e2cf9ea2/merges.txt",
    460767,
    "a77c1004f33c317f1323f8351a2210a94c105bda45fe8306344422282d4e53ba"
  ],
  [
    "dalle-mini/b379105618f722c8b215efb98c6b0b58e2cf9ea2/special_tokens_map.json",
    239,
    "378eb3bf733eb16e65792d7e3fda5b8a4631387ca04d2015199c4d4f22ae554d"
  ],
  [
    "dalle-mini/b379105618f722c8b215efb98c6b0b58e2cf9ea2/tokenizer.json",
    2118247,
    "3a6dc33f32240a78dfadcecae4dca845b5c6151c5f0598b5d181bb2f72e670ef"
  ],
  [
    "dalle-mini/b379105618f722c8b215efb98c6b0b58e2cf9ea2/tokenizer_config.json",
    497,
    "0ee670ebf00601b81b8d317baa2451352400ffa2d4e419d62261b6ac4098e728"
  ],
  [
    "dalle-mini/b379105618f722c8b215efb98c6b0b58e2cf9ea2/vocab.json",
    801648,
    "e570c2e72c0524be34654fcbcd8cbcd5c2bf8d766e98fe26f106e226571e516d"
  ],
  [
    "vqgan/9f990ec03ea054204706013e2176bbb498ebc387/config.json",
    434,
    "727880ad9382cad02dfa5de472b936c8b899b349e4c9b5660cebf74a87f0b21b"
  ],
  [
    "vqgan/9f990ec03ea054204706013e2176bbb498ebc387/flax_model.msgpack",
    304306804,
    "5ef1a8f63877e450b2616169dcd1ab8f7b8a5eb95160549a1805e9e4511caa93"
  ]
];
const safetyPins = [
  [
    "config.json",
    4549,
    "c879a63ee73f528bc5ec148aaea487b2b165f6a785f9cb55b90e590ba7977e0e"
  ],
  [
    "preprocessor_config.json",
    342,
    "2a1da83b5e1032aaeef397552ddb408dca0d8cd1dc58f61bf6abf38d6f33a0a2"
  ],
  [
    "pytorch_model.bin",
    1216067303,
    "64b8393f1afd5a0c1ed2aa5f341fa7c08286839a48f3743162a76a2835c808bd"
  ]
];
const versions={jax:'0.4.30',jaxlib:'0.4.30','jax-cuda12-plugin':'0.4.30','jax-cuda12-pjrt':'0.4.30',
  flax:'0.8.5',transformers:'4.25.1',tokenizers:'0.13.3',numpy:'1.26.4',Pillow:'9.5.0','dalle-mini':'0.1.1','vqgan-jax':'0.0.1'};
const sampling={top_k:null,top_p:null,temperature:null,condition_scale:10,output_width:256,output_height:256,do_sample:true,num_beams:1};
const validId=value=>typeof value==='string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value) && !value.includes('\n');
const fail=()=>{throw new JobError('worker_failed');};
const matches=(actual,pins)=>Array.isArray(actual) && actual.length===pins.length && new Set(actual.map(x=>x?.path)).size===pins.length &&
  pins.every(([path,bytes,sha256])=>actual.some(x=>x?.path===path && x.bytes===bytes && x.sha256===sha256));
const exact=(actual,expected)=>actual && Object.keys(actual).length===Object.keys(expected).length && Object.entries(expected).every(([k,v])=>actual[k]===v);

export function verifyMiniCompletion(job,value) {
  return verifyCompletion(job,value,false);
}
export function verifyMegaCompletion(job,value) {
  return verifyCompletion(job,value,true);
}
function verifyCompletion(job,value,mega) {
  const P=mega ? MEGA_PINS : MINI_PINS;
  const modelId=mega ? 'dalle-mega' : 'dalle-mini';
  const profile=modelExpectations(modelId);
  const pins=mega ? megaInventory.artifacts.map(x=>[x.path,x.bytes,x.sha256]) : artifactPins;
  (mega ? assertMegaRequest : assertMiniRequest)(job.request);
  if(!validId(job.run_id)||!validId(job.attempt_id)||job.output_prefix!==`runs/${job.run_id}/attempts/${job.attempt_id}/`||
    !Number.isSafeInteger(job.request.seed)||job.request.seed<0||job.request.seed>4294967295||!Array.isArray(value)||value.length!==2) fail();
  const [bytes,r]=value;
  if(!r||r.model_id!==modelId||r.preset_id!==job.request.preset_id||r.measurement_kind!=='measured'||r.fidelity!=='reconstruction'||
    r.run_id!==job.run_id||r.attempt_id!==job.attempt_id||r.prompt!==job.request.input.prompt||r.seed!==job.request.seed||
    r.image_count!==1||r.policy_allowed!==true||r.policy_version!==MINI_POLICY_VERSION||
    typeof r.modal_image_id!=='string'||!/^im-[A-Za-z0-9_-]{1,200}$/.test(r.modal_image_id)||
    r.tokenizer_revision!==P.tokenizer_revision||r.normalization_sha256!==P.normalization_sha256||r.normalization_seed!==0||
    !Number.isSafeInteger(r.token_count_including_special)||r.token_count_including_special<2||r.token_count_including_special>64||
    typeof r.normalized_prompt_sha256!=='string'||!/^[a-f0-9]{64}$/.test(r.normalized_prompt_sha256)) fail();
  const integrityOnly = isIntegrityOnly(r);
  // Accept historical receipts during the worker rollout.
  if (!integrityOnly && (r.safety_revision!==P.safety_revision||r.safety_check!=='sd14 historical checker passed; external beta review'||
    r.output_review!=='external beta review passed; not an original Mini algorithm component'||
    r.review_pixels!=='original PNG retained without re-encoding; checker result pixels discarded')) fail();
  if(r.model?.repo_id!==`dalle-mini/${modelId}`||r.model.revision!==P.model_revision||r.model.local_sha256!==P.checkpoint_sha256||
    r.model.published_sha256!==P.checkpoint_sha256||r.decoder?.repo_id!=='dalle-mini/vqgan_imagenet_f16_16384'||
    r.decoder.revision!==P.decoder_revision||r.decoder.local_sha256!==P.decoder_sha256||r.decoder.published_sha256!==P.decoder_sha256||
    r.decoder.vqgan_jax_commit!==P.vqgan_jax_commit||r.code_lock?.dalle_mini_version!=='0.1.1'||
    r.code_lock.wheel_sha256!==P.code_wheel_sha256||r.code_lock.vqgan_jax_commit!==P.vqgan_jax_commit||
    !matches(r.checkpoint_verify?.public_artifact_inventory,pins)||r.checkpoint_verify?.verified!==true||
    r.word_frequency_asset?.bytes!==34196068||r.word_frequency_asset?.sha256!==P.normalization_sha256||
    (!integrityOnly && !matches(r.safety_artifact_inventory,safetyPins))) fail();
  if(!exact(r.sampling,sampling)||r.precision!=='float32'||typeof r.gpu!=='string'||(mega ? !acceptsPinnedGpuReceipt(modelId, r, profile) :
    !profile.acceptsGpu(r.gpu)||!profile.acceptsDeviations(r.deviations))||
    r.network_at_inference!==false||r.backend!=='jax-mini-vqgan'||
    !Object.entries(profile?.versions ?? versions).every(([k,v])=>r.versions?.[k]===v)||
    (!integrityOnly && !Object.entries({torch:'1.11.0',transformers:'4.19.2',diffusers:'0.3.0'}).every(([k,v])=>r.safety_versions?.[k]===v))||
    r.prng_policy?.dtype!=='float32'||r.prng_policy?.request_seed!==job.request.seed||
    !Array.isArray(r.prng_policy?.per_image_seeds)||r.prng_policy.per_image_seeds.length!==1||r.prng_policy.per_image_seeds[0]!==job.request.seed) fail();
  for(const key of ['load_seconds','compile_seconds','inference_seconds','total_seconds'])
    if(!Number.isFinite(r.timings?.[key])||r.timings[key]<0||r.timings[key]>300) fail();
  for(const key of ['safety_review_seconds','total_function_seconds'])
    if(!Number.isFinite(r[key])||r[key]<0||r[key]>300) fail();
  if(r.timings.total_seconds+0.01<r.timings.load_seconds+r.timings.compile_seconds+r.timings.inference_seconds||
    r.total_function_seconds+0.01<r.timings.total_seconds+r.safety_review_seconds) fail();
  const image=verifyModelPng(bytes,{width:256,height:256});
  if(r.output_sha256!==image.sha256||r.output_bytes!==image.byte_size||!Array.isArray(r.images)||r.images.length!==1||
    r.images[0].sha256!==image.sha256||r.images[0].bytes!==image.byte_size||r.images[0].width!==256||r.images[0].height!==256||r.images[0].seed!==job.request.seed) fail();
  return {...image,receipt:r};
}
