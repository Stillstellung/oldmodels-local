import { modelExpectations } from './runtime-profile.mjs';
import { verifyImageReceipt } from './image-to-image-output.mjs';
import { isIntegrityOnly } from './output-integrity.mjs';
import { JobError } from '../jobs/store.mjs';
import { assertVqganRequest, VQGAN_PINS, VQGAN_POLICY_VERSION } from '../http/vqgan-admission.mjs';
import { verifyModelPng } from './sd14-output.mjs';

const fail = () => { throw new JobError('worker_failed'); };
const validId = x => typeof x === 'string' && /^[a-z0-9][a-z0-9_-]{0,95}$/.test(x) && !x.includes('\n');
export const VQGAN_RECEIPT_PARAMETERS = Object.freeze({ width: 256, height: 256, iterations: 100,
  clip_model: 'ViT-B/32', optimiser: 'Adam', learning_rate: 0.1, cutn: 32, cut_method: 'latest',
  augments: ['Af', 'Pe', 'Ji', 'Er'], image_count: 1 });
// Linux load-only probe confirmed this dependency profile. Full T4 generation
// and external-review proof remain separate from synthetic verifier fixtures.
export const VQGAN_VERSIONS = Object.freeze({ torch: '1.11.0', torchvision: '0.12.0', numpy: '1.23.5',
  kornia: '0.6.4', omegaconf: '2.1.1', pillow: '9.5.0' });
export const VQGAN_ARTIFACTS = Object.freeze([
  ['checkpoints/vqgan_imagenet_f16_16384.yaml', 692, VQGAN_PINS.vqgan_yaml_sha256],
  ['checkpoints/vqgan_imagenet_f16_16384.ckpt', 980092370, VQGAN_PINS.vqgan_ckpt_sha256],
  ['clip_weights/ViT-B-32.pt', 353976522, VQGAN_PINS.clip_weights_sha256],
]);
const safetyArtifacts = [
  ['config.json', 4549, 'c879a63ee73f528bc5ec148aaea487b2b165f6a785f9cb55b90e590ba7977e0e'],
  ['preprocessor_config.json', 342, '2a1da83b5e1032aaeef397552ddb408dca0d8cd1dc58f61bf6abf38d6f33a0a2'],
  ['pytorch_model.bin', 1216067303, '64b8393f1afd5a0c1ed2aa5f341fa7c08286839a48f3743162a76a2835c808bd'],
];
const inventoryMatches = (actual, expected) => Array.isArray(actual) && actual.length === expected.length &&
  new Set(actual.map(x => x?.path)).size === expected.length &&
  expected.every(([path, bytes, sha256]) => actual.some(x => x?.path === path && x.bytes === bytes && x.sha256 === sha256));
const objectMatches = (actual, expected) => actual && Object.keys(actual).length === Object.keys(expected).length &&
  Object.entries(expected).every(([k,v]) => JSON.stringify(actual[k]) === JSON.stringify(v));

export function verifyVqganCompletion(job, value) {
  assertVqganRequest(job.request);
  const expected = modelExpectations('vqgan-clip');
  if (!validId(job.run_id) || !validId(job.attempt_id) ||
      job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/` ||
      !Number.isSafeInteger(job.request.seed) || job.request.seed < 0 || job.request.seed > 4294967295 ||
      !Array.isArray(value) || value.length !== 2) fail();
  const [bytes, receipt] = value;
  verifyImageReceipt(job, receipt);
  const integrityOnly = isIntegrityOnly(receipt);
  if (!receipt || receipt.status !== 'ok' || receipt.model_id !== 'vqgan-clip' ||
      receipt.preset_id !== job.request.preset_id || receipt.runtime_profile_id !== job.request.runtime_id ||
      receipt.measurement_kind !== 'measured' || receipt.fidelity !== 'reconstruction' ||
      receipt.run_id !== job.run_id || receipt.attempt_id !== job.attempt_id ||
      receipt.prompt !== job.request.input.prompt || !Number.isSafeInteger(receipt.seed) || receipt.seed !== job.request.seed ||
      receipt.policy_version !== VQGAN_POLICY_VERSION || receipt.policy_allowed !== true ||
      typeof receipt.modal_image_id !== 'string' || !expected.imageId.test(receipt.modal_image_id) ||
      !Object.entries(VQGAN_PINS).every(([k,v]) => (integrityOnly && k === "safety_revision") || receipt[k] === v) ||
      !Number.isSafeInteger(receipt.token_count_including_special) || receipt.token_count_including_special < 2 ||
      receipt.token_count_including_special > 77 || !expected.acceptsPrecision(receipt.precision) || receipt.device !== 'cuda:0' ||
      !expected.acceptsGpu(receipt.gpu) || !expected.acceptsDeviations(receipt.deviations) ||
      !expected.acceptsPython(receipt.python) ||
      !objectMatches(receipt.parameters, VQGAN_RECEIPT_PARAMETERS) || !objectMatches(receipt.versions, expected.versions) ||
      !inventoryMatches(receipt.artifact_inventory, VQGAN_ARTIFACTS) ||
      (!integrityOnly && !inventoryMatches(receipt.safety_artifact_inventory, safetyArtifacts)) ||
      (!integrityOnly && !objectMatches(receipt.safety_versions, expected.safetyVersions))) fail();
  if (!integrityOnly && (receipt.safety_check !== 'sd14 historical checker passed; external beta review' ||
      receipt.output_review !== 'external beta review passed; not an original VQGAN+CLIP algorithm component' ||
      receipt.review_pixels !== 'original PNG retained without re-encoding; checker result pixels discarded')) fail();
  if (receipt.timings?.iterations_completed !== 100 || receipt.component_probe === true || receipt.finished_model_output === false) fail();
  for (const key of ['load_seconds', 'inference_seconds', 'total_seconds', 'total_function_seconds']) {
    if (!Number.isFinite(receipt.timings[key]) || receipt.timings[key] < 0 || receipt.timings[key] > 300) fail();
  }
  if (!Number.isFinite(receipt.safety_review_seconds) || receipt.safety_review_seconds < 0 ||
      !Number.isFinite(receipt.total_function_seconds) || receipt.total_function_seconds > 300 ||
      receipt.total_function_seconds + .01 < receipt.timings.total_function_seconds + receipt.safety_review_seconds ||
      receipt.timings.total_seconds + .01 < receipt.timings.load_seconds + receipt.timings.inference_seconds) fail();
  const image = verifyModelPng(bytes, { width: 256, height: 256 });
  if (receipt.output_sha256 !== image.sha256 || receipt.output_bytes !== image.byte_size ||
      receipt.output_width !== 256 || receipt.output_height !== 256) fail();
  return { ...image, receipt };
}
