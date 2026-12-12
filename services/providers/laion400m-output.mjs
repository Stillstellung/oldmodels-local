import { acceptsPinnedGpuReceipt, modelExpectations } from './runtime-profile.mjs';
import { verifyImageReceipt } from './image-to-image-output.mjs';
import { isIntegrityOnly } from './output-integrity.mjs';
import { JobError } from '../jobs/store.mjs';
import { assertLaion400mRequest, LAION400M_PINS, LAION400M_POLICY_VERSION } from '../http/laion400m-admission.mjs';
import { verifyModelPng } from './sd14-output.mjs';

const validId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value) && !value.includes('\n');
const fail = () => { throw new JobError('worker_failed'); };
const parameters = { width: 256, height: 256, steps: 50, guidance_scale: 5,
  sampler: 'CompVis DDIMSampler', eta: 0, image_count: 1, precision: 'float32' };
const versions = { torch: '1.11.0', torchvision: '0.12.0', transformers: '4.19.2',
  tokenizers: '0.12.1', numpy: '1.23.5', 'pytorch-lightning': '1.4.2', Pillow: '9.5.0', einops: '0.3.0' };
const artifactPins = [
  ['model.ckpt', 6152314307, LAION400M_PINS.checkpoint_sha256],
  ['config.yaml', 1614, '14eeb9329239e011c2b7c8617142c90381807d8044771b3708cb965b413fae03'],
  ['bert/vocab.txt', 231508, '07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3'],
  ['bert/tokenizer.json', 466062, 'ce64fce797c24f68df90b40a3f74f579b336a493db14bd583fd520ea0d8c9a98'],
  ['bert/tokenizer_config.json', 48, 'a025160ef0431f1a392f6f050c1310f4c5d9fb6f275932dbccba73c4d214bf10'],
];
const safetyPins = [
  ['config.json', 4549, 'c879a63ee73f528bc5ec148aaea487b2b165f6a785f9cb55b90e590ba7977e0e'],
  ['preprocessor_config.json', 342, '2a1da83b5e1032aaeef397552ddb408dca0d8cd1dc58f61bf6abf38d6f33a0a2'],
  ['pytorch_model.bin', 1216067303, '64b8393f1afd5a0c1ed2aa5f341fa7c08286839a48f3743162a76a2835c808bd'],
];
function matchesInventory(actual, pins) {
  return Array.isArray(actual) && actual.length === pins.length &&
    new Set(actual.map(entry => entry?.path)).size === pins.length &&
    pins.every(([path, bytes, sha256]) => actual.some(entry => entry?.path === path && entry.bytes === bytes && entry.sha256 === sha256));
}

/** Only authenticated worker output is eligible. The external historical SD
 * checker is a narrow beta review, separate from the original LAION algorithm.
 * Verify and retain the original PNG; never substitute the checker's pixels.
 */
export function verifyLaion400mCompletion(job, value) {
  assertLaion400mRequest(job.request);
  if (!validId(job.run_id) || !validId(job.attempt_id) ||
      job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/` ||
      !Number.isSafeInteger(job.request.seed) || job.request.seed < 0 || job.request.seed > 4294967295 ||
      !Array.isArray(value) || value.length !== 2) fail();
  const [bytes, receipt] = value;
  verifyImageReceipt(job, receipt);
  const integrityOnly = isIntegrityOnly(receipt);
  const profile = modelExpectations('laion400m');
  if (!receipt || receipt.model_id !== 'laion400m' || receipt.preset_id !== job.request.preset_id ||
      receipt.measurement_kind !== 'measured' || receipt.fidelity !== 'reconstruction' ||
      receipt.run_id !== job.run_id || receipt.attempt_id !== job.attempt_id ||
      receipt.prompt !== job.request.input.prompt || !Number.isSafeInteger(receipt.seed) || receipt.seed !== job.request.seed ||
      receipt.policy_version !== LAION400M_POLICY_VERSION || receipt.policy_allowed !== true ||
      typeof receipt.modal_image_id !== 'string' || !/^im-[A-Za-z0-9_-]{1,200}$/.test(receipt.modal_image_id) ||
      !Object.entries(LAION400M_PINS).every(([key, value]) => (integrityOnly && key === "safety_revision") || receipt[key] === value) ||
      !Number.isSafeInteger(receipt.token_count_including_special) || receipt.token_count_including_special < 2 ||
      receipt.token_count_including_special > 77) fail();
  if (!integrityOnly && (receipt.safety_check !== 'sd14 historical checker passed; external beta review' ||
      receipt.output_review !== 'external beta review passed; not an original LAION algorithm component' ||
      receipt.review_pixels !== 'original PNG retained without re-encoding; checker result pixels discarded')) throw new JobError('policy_blocked');
  if (!receipt.parameters || Object.keys(receipt.parameters).length !== Object.keys(parameters).length ||
      !Object.entries(parameters).every(([key, value]) => receipt.parameters[key] === value) ||
      receipt.precision !== 'float32' || !acceptsPinnedGpuReceipt('laion400m', receipt, profile) ||
      !receipt.versions || !Object.entries({ ...versions, ...profile?.versions }).every(([key, value]) => receipt.versions[key] === value) ||
      (!integrityOnly && (!receipt.safety_versions || !Object.entries({ diffusers: '0.3.0', transformers: '4.19.2', torch: '1.11.0' })
        .every(([key, value]) => receipt.safety_versions[key] === value))) ||
      !matchesInventory(receipt.artifact_inventory, artifactPins) || (!integrityOnly && !matchesInventory(receipt.safety_artifact_inventory, safetyPins)) ||
      !Array.isArray(receipt.deviations) || !receipt.deviations.includes('Pinned external BERT tokenization through original use_tokenizer=False interface')) fail();
  for (const key of ['load_seconds', 'inference_seconds', 'total_seconds', 'total_function_seconds', 'safety_review_seconds']) {
    if (!Number.isFinite(receipt[key]) || receipt[key] < 0 || receipt[key] > 300) fail();
  }
  if (receipt.total_seconds + 0.01 < receipt.load_seconds + receipt.inference_seconds ||
      receipt.total_function_seconds + 0.01 < receipt.total_seconds + receipt.safety_review_seconds) fail();
  const image = verifyModelPng(bytes, { width: 256, height: 256 });
  if (receipt.output_sha256 !== image.sha256 || receipt.output_bytes !== image.byte_size) fail();
  return { ...image, receipt };
}
