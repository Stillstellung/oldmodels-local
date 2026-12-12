import { JobError } from '../jobs/store.mjs';
import { assertDeepDreamRequest, DEEPDREAM_PINS, DEEPDREAM_SOURCES, POLICY_VERSION,
  UPLOAD_POLICY_VERSION, deepdreamInputValidation, isDeepDreamUpload, DEEPDREAM_CONTROLS_PRESET, DEEPDREAM_CONTROLS_POLICY, DEEPDREAM_NETWORKS } from '../http/deepdream-admission.mjs';
import { verifyModelPng } from './sd14-output.mjs';

const invalid = () => { throw new JobError('worker_failed'); };
const idPattern = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const parameters = {
  width: 512, height: 512, image_count: 1, iterations_per_octave: 10, octaves: 4,
  octave_scale: 1.4, step_size: 1.5, jitter: 32, end_layer: 'inception_4c/output', objective: 'objective_L2',
  clip: true, mean_bgr: [104, 116, 122], channel_swap: [2, 1, 0], force_backward: true,
};
const versions = { python: '3.9.2', numpy: '1.19.5', scipy: '1.6.0', Pillow: '8.1.2',
  caffe_package: '1.0.0+git20180821.99bd997-8+b2', openblas_package: '0.3.13+ds-3+deb11u1' };

// Turbopack's JSON-number conversion can move the published spatial mean by
// one binary64 ULP (112.51448910834733 -> 112.51448910834732). Keep the
// checkpoint/mean-file hashes exact and allow only double-precision roundoff
// here, far below the worker's float32 arithmetic. Request controls stay exact.
function sameMean(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    expected.every((reference, index) => typeof actual[index] === 'number' && Number.isFinite(actual[index]) &&
      Math.abs(actual[index] - reference) <= Number.EPSILON * Math.max(1, Math.abs(reference)));
}

/** Accept only a private authenticated worker result bound to the admitted
 * attempt. Fixed-source policy approval is not a claim that a classifier ran.
 */
export function verifyDeepDreamCompletion(job, value) {
  assertDeepDreamRequest(job.request);
  if (!idPattern.test(job.run_id) || !idPattern.test(job.attempt_id) ||
      job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/` ||
      !Array.isArray(value) || value.length !== 2) invalid();
  const [bytes, receipt] = value;
  const controlled = job.request.preset_id === DEEPDREAM_CONTROLS_PRESET;
  const network = controlled ? DEEPDREAM_NETWORKS.find(item => item.network_id === job.request.parameters.network_id) : null;
  const pins = network && network.network_id !== 'bvlc-googlenet' ? Object.fromEntries(['checkpoint_sha256','checkpoint_bytes','prototxt_sha256','network_code_revision','mean_sha256'].map(key => [key, network[key]])) : DEEPDREAM_PINS;
  const expectedParameters = controlled ? {...job.request.parameters, objective:'objective_L2', clip:true, mean_bgr:network.mean_bgr, channel_swap:[2,1,0], force_backward:true} : parameters;
  if (controlled) delete expectedParameters.model_id;
  const uploaded = isDeepDreamUpload(job.request.input.source_image_id);
  const sourceSha = uploaded ? job.request.input.source_image_sha256 : DEEPDREAM_SOURCES[job.request.input.source_image_id].sha256;
  if (!receipt || receipt.measurement_kind !== 'measured' || receipt.model_id !== 'deepdream' || receipt.fidelity !== 'reconstruction' ||
      receipt.run_id !== job.run_id || receipt.attempt_id !== job.attempt_id ||
      receipt.policy_version !== (controlled ? DEEPDREAM_CONTROLS_POLICY : uploaded ? UPLOAD_POLICY_VERSION : POLICY_VERSION) || receipt.policy_allowed !== true ||
      typeof receipt.modal_image_id !== 'string' || !/^im-[A-Za-z0-9_-]{1,200}$/.test(receipt.modal_image_id) ||
      !Object.entries(pins).every(([key, expected]) => receipt[key] === expected) ||
      receipt.source_image_id !== job.request.input.source_image_id || receipt.source_image_sha256 !== sourceSha ||
      receipt.source_license !== (uploaded ? 'user-provided' : 'CC0-1.0') ||
      (uploaded && receipt.input_validation !== deepdreamInputValidation(job.request.parameters.width)) ||
      !Number.isSafeInteger(receipt.seed) || receipt.seed !== job.request.seed ||
      receipt.device !== 'CPU' || receipt.gpu !== null || receipt.precision !== 'float32') invalid();
  if (!receipt.parameters || Object.keys(receipt.parameters).length !== Object.keys(expectedParameters).length ||
      !Object.entries(expectedParameters).every(([key, expected]) => key === 'mean_bgr'
        ? sameMean(receipt.parameters[key], expected)
        : JSON.stringify(receipt.parameters[key]) === JSON.stringify(expected)) ||
      !receipt.versions || !Object.entries(versions).every(([key, expected]) => receipt.versions[key] === expected)) invalid();
  if (controlled && (receipt.network_id !== network.network_id || receipt.notebook_revision !== DEEPDREAM_PINS.notebook_revision)) invalid();
  const image = verifyModelPng(bytes, {width:job.request.parameters.width,height:job.request.parameters.height});
  if (receipt.output_sha256 !== image.sha256 || receipt.output_bytes !== image.byte_size) invalid();
  return { ...image, receipt };
}
