import { acceptsPinnedGpuReceipt, modelExpectations } from './runtime-profile.mjs';
import imageRuntime from '../../config/image-to-image-runtime.json' with { type: 'json' };
import legacyImageRuntime from '../../config/image-to-image-runtime-legacy.json' with { type: 'json' };
import { verifyImageReceipt } from './image-to-image-output.mjs';
import { isIntegrityOnly } from './output-integrity.mjs';
import { JobError } from '../jobs/store.mjs';
import { assertDiscoRequest, DISCO_PINS, DISCO_POLICY_VERSION } from '../http/disco-admission.mjs';
import { verifyModelPng } from './sd14-output.mjs';

const validId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value) && !value.includes('\n');
const fail = () => { throw new JobError('worker_failed'); };
const parameters = {"model_id": "disco-diffusion", "width": 512, "height": 384, "image_count": 1, "steps": 50, "skip_steps": 10, "cutn_batches": 1, "eta": 0.8, "clip_guidance_scale": 5000, "use_secondary_model": true};
const versions = {torch: "1.11.0", torchvision: "0.12.0", numpy: "1.23.5", Pillow: "9.5.0"};
const artifactPins = [["512x512_diffusion_uncond_finetune_008100.pt", 2232025447, "9c111ab89e214862b76e1fa6a1b3f1d329b1a88281885943d2cdbe357ad57648"], ["secondary_model_imagenet_2.pth", 55380626, "983e3de6f95c88c81b2ca7ebb2c217933be1973b1ff058776b970f901584613a"], ["ViT-B-32.pt", 353976522, "40d365715913c9da98579312b702a82c18be219cc2a73407c4526f58eba950af"], ["ViT-B-16.pt", 350837078, "5806e77cd80f8b59890b7e101eabd078d9fb84e6937f9e85e4ecb61988df416f"], ["RN50.pt", 255827503, "afeb0e10f9e5a86da6080e35cf09123aca3b358a0c3e3b6c78a7b63bc04b6762"]];
const safetyPins = [
  ['config.json', 4549, 'c879a63ee73f528bc5ec148aaea487b2b165f6a785f9cb55b90e590ba7977e0e'],
  ['preprocessor_config.json', 342, '2a1da83b5e1032aaeef397552ddb408dca0d8cd1dc58f61bf6abf38d6f33a0a2'],
  ['pytorch_model.bin', 1216067303, '64b8393f1afd5a0c1ed2aa5f341fa7c08286839a48f3743162a76a2835c808bd'],
];
function matchesInventory(actual, pins) {
  return Array.isArray(actual) && actual.length === pins.length &&
    new Set(actual.map(entry => entry?.path)).size === pins.length &&
    pins.every(([path, bytes, sha256]) => actual.some(entry => entry?.path === path && entry.byte_size === bytes && entry.sha256 === sha256));
}

/** Only authenticated worker output is eligible. The external historical SD
 * checker is a narrow beta review, separate from the original Disco algorithm.
 * Verify and retain the original PNG; never substitute the checker's pixels.
 */
export function verifyDiscoCompletion(job, value) {
  assertDiscoRequest(job.request);
  if (!validId(job.run_id) || !validId(job.attempt_id) ||
      job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/` ||
      !Number.isSafeInteger(job.request.seed) || job.request.seed < 0 || job.request.seed > 4294967295 ||
      !Array.isArray(value) || value.length !== 2) fail();
  const [bytes, receipt] = value;
  const imageProfile = verifyImageReceipt(job, receipt);
  const integrityOnly = isIntegrityOnly(receipt);
  const profile = modelExpectations('disco-diffusion');
  if (!receipt || receipt.model_id !== 'disco-diffusion' || receipt.preset_id !== job.request.preset_id ||
      receipt.measurement_kind !== 'measured' || receipt.status !== 'succeeded' ||
      !(integrityOnly ? [imageRuntime.disco_code_manifest_sha256, legacyImageRuntime.disco_code_manifest_sha256, ...(!imageProfile ? ['9f013ba7ab8f20b5a783c36abe781f7002d27f1780e64b64fbf97b004bf3b150'] : [])] : ['2e990a88d51f072238309c94fbedb43dac052d8776c0560e228d274be4ccfc15']).includes(receipt.code_manifest_sha256) ||
      receipt.sampler !== 'original guided-diffusion DDIM' || receipt.output_width !== 512 || receipt.output_height !== 384 ||
      receipt.checkpoint_bytes !== 2232025447 ||
      receipt.run_id !== job.run_id || receipt.attempt_id !== job.attempt_id ||
      receipt.prompt !== job.request.input.prompt || !Number.isSafeInteger(receipt.seed) || receipt.seed !== job.request.seed ||
      receipt.policy_version !== DISCO_POLICY_VERSION || receipt.policy_allowed !== true ||
      typeof receipt.modal_image_id !== 'string' || !/^im-[A-Za-z0-9_-]{1,200}$/.test(receipt.modal_image_id) ||
      !Object.entries(DISCO_PINS).every(([key, value]) => (integrityOnly && key === "safety_revision") || receipt[key] === value) ||
      receipt.steps_actual_sampled !== (imageProfile ? 50 - job.request.parameters.skip_steps : 40) || receipt.steps_planned !== 50 || (integrityOnly ? receipt.historical_safety_flag !== null : receipt.historical_safety_flag !== false)) fail();
  if (!integrityOnly && (receipt.safety_check !== 'sd14 historical checker passed; external beta review' ||
      receipt.output_review !== 'sd14 historical checker passed; external beta review' ||
      receipt.review_pixels !== 'original PNG retained without re-encoding; checker result pixels discarded')) throw new JobError('policy_blocked');
  const expectedParameters = imageProfile ? job.request.parameters : parameters;
  if (!receipt.parameters || Object.keys(receipt.parameters).length !== Object.keys(expectedParameters).length ||
      !Object.entries(expectedParameters).every(([key, value]) => receipt.parameters[key] === value) ||
      receipt.precision !== 'float32' || !acceptsPinnedGpuReceipt('disco-diffusion', receipt, profile) ||
      !receipt.versions || !Object.entries({ ...versions, ...profile?.versions }).every(([key, value]) => receipt.versions[key] === value) ||
      (!integrityOnly && (!receipt.safety_versions || !Object.entries({ diffusers: '0.3.0', transformers: '4.19.2', torch: '1.11.0' })
        .every(([key, value]) => receipt.safety_versions[key] === value))) ||
      !matchesInventory(receipt.artifact_inventory, artifactPins) || (!integrityOnly && !matchesInventory(receipt.safety_artifact_inventory, safetyPins)) ||
      !Array.isArray(receipt.deviations) || receipt.cheap_preset !== true) fail();
  for (const key of ['load_seconds', 'inference_seconds', 'total_function_seconds', 'safety_review_seconds']) {
    if (!Number.isFinite(receipt[key]) || receipt[key] < 0 || receipt[key] > 300) fail();
  }
  if (receipt.total_function_seconds + 0.01 < receipt.load_seconds + receipt.inference_seconds + receipt.safety_review_seconds) fail();
  const image = verifyModelPng(bytes, { width: 512, height: 384 });
  if (receipt.output_sha256 !== image.sha256 || receipt.output_bytes !== image.byte_size) fail();
  return { ...image, receipt };
}
