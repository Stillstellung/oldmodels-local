import { JobError } from '../jobs/store.mjs';
import { assertStyleganRequest, STYLEGAN_PINS, POLICY_VERSION, CONTROLS_POLICY_VERSION, CONTROLS_PRESET_ID, STYLEGAN_DOMAINS, DOMAIN_POLICY_VERSION } from '../http/stylegan-admission.mjs';
import { verifyModelPng } from './sd14-output.mjs';
import { modelExpectations } from './runtime-profile.mjs';

const validId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value) && !value.includes('\n');
const fail = () => { throw new JobError('worker_failed'); };
export const CONTROLS_CODE_SHA256 = '9be4b604d2121cd3190b6b3f9b3e28557e6f9d8a43962c756a6815c66faef872';
export const DOMAIN_CONTROLS_CODE_SHA256 = '80a3fd55e23bb313a236e4acd72f9480e9ec4780204bd788c533e823f8655260';
const expectedParameters = {
  width: 1024, height: 1024, image_count: 1, truncation_psi: 0.7, truncation_cutoff: 8,
  randomize_noise: false, latent: 'numpy.RandomState(seed).randn(1,512)',
};
/** The reference runtime's environment, kept here as the fallback for a profile
 * that does not describe StyleGAN. The active profile supplies these otherwise,
 * because the original CUDA 10.0 build cannot target every card the chart can be
 * installed on: on Ampere it completed and returned a blank white image. */
const referenceEnvironment = Object.freeze({
  versions: { 'tensorflow-gpu': '1.15.5', numpy: '1.18.5', pillow: '8.4.0', scipy: '1.5.4' },
  python: /^3\.6\.9\s/,
  gpu: /\bTesla T4\b/,
});

/** The device name out of TensorFlow's device description, so the recipe records
 * what produced the image rather than a literal. */
const deviceName = description => {
  const matched = /\bname:\s*([^,]+)/.exec(description ?? '');
  return matched ? matched[1].trim() : null;
};

/** Accept only authenticated worker output bound to the exact fixed seed preset.
 * The wrapper's policy attests seed-only admission; no image classifier is implied.
 */
export function verifyStyleganCompletion(job, value) {
  assertStyleganRequest(job.request);
  if (!validId(job.run_id) || !validId(job.attempt_id) ||
      job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/` ||
      !Array.isArray(value) || value.length !== 2) fail();
  const [bytes, receipt] = value;
  const domain = STYLEGAN_DOMAINS.find(item => item.preset_id === job.request.preset_id);
  const controlled = Boolean(domain) || job.request.preset_id === CONTROLS_PRESET_ID;
  // The profile decides which container is expected, because the reference one
  // cannot target every card this chart installs on.
  const profile = modelExpectations('stylegan');
  const environment = profile ?? referenceEnvironment;
  const basePins = profile?.baseImageDigest
    ? { ...STYLEGAN_PINS, base_image_digest: profile.baseImageDigest }
    : STYLEGAN_PINS;
  const pins = domain ? {...basePins, weights_sha256:domain.weights_sha256} : basePins;
  const expected = controlled ? job.request.parameters : expectedParameters;
  if (!receipt || receipt.model_id !== 'stylegan' || receipt.preset_id !== job.request.preset_id ||
      receipt.measurement_kind !== 'measured' || receipt.fidelity !== 'reconstruction' ||
      receipt.run_id !== job.run_id || receipt.attempt_id !== job.attempt_id ||
      !Number.isSafeInteger(receipt.seed) || receipt.seed !== job.request.seed ||
      receipt.policy_version !== (domain ? DOMAIN_POLICY_VERSION : controlled ? CONTROLS_POLICY_VERSION : POLICY_VERSION) || receipt.policy_allowed !== true ||
      typeof receipt.modal_image_id !== 'string' || !/^im-[A-Za-z0-9_-]{1,200}$/.test(receipt.modal_image_id) ||
      !Object.entries(pins).every(([key, value]) => receipt[key] === value)) fail();
  if (!receipt.parameters || Object.keys(receipt.parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => receipt.parameters[key] === value) ||
      (profile ? !profile.acceptsPrecision(receipt.precision) : receipt.precision !== 'float32') || !receipt.versions ||
      !Object.entries(environment.versions).every(([key, value]) => receipt.versions[key] === value) ||
      typeof receipt.python !== 'string' ||
      !(profile ? profile.acceptsPython(receipt.python) : environment.python.test(receipt.python)) ||
      !Array.isArray(receipt.gpu_devices) || receipt.gpu_devices.length !== 1 ||
      typeof receipt.gpu_devices[0] !== 'string' ||
      !(profile ? profile.acceptsGpu(receipt.gpu_devices[0]) : environment.gpu.test(receipt.gpu_devices[0])) ||
      !Array.isArray(receipt.deviations) ||
      (profile && !profile.acceptsDeviations(receipt.deviations)) ||
      !(controlled ? receipt.deviations.includes('Original TF1 mapping/synthesis controls; recovered environment remains a reconstruction') : receipt.deviations.includes('Fixed saved synthesis noise; original minimal example randomizes noise'))) fail();
  if (controlled) {
    const p = job.request.parameters;
    const range = {coarse:[0,1,2,3], middle:[4,5,6,7], fine:Array.from({length:(domain?.layers ?? 18)-8}, (_, index) => index+8)};
    const expectedControls = {mode:p.mode, style_space:'mapped W', primary_seed:job.request.seed,
      secondary_seed_used:p.mode === 'single' ? null : p.secondary_seed,
      mix_layer_indices:p.mode === 'mix' ? range[p.mix_scale] : [],
      blend_amount_used:p.mode === 'blend' ? p.blend_amount : null,
      noise_layer_indices:p.noise_seed === null ? [] : range.fine,
      noise_policy:p.noise_seed === null ? 'saved original noise' : 'seeded fine noise; coarse maps saved'};
    if (receipt.controls_code_sha256 !== CONTROLS_CODE_SHA256 || !receipt.controls ||
        Object.keys(receipt.controls).length !== Object.keys(expectedControls).length ||
        !Object.entries(expectedControls).every(([key, value]) => JSON.stringify(receipt.controls[key]) === JSON.stringify(value))) fail();
  }
  if (domain && (receipt.domain !== domain.domain || receipt.weights_bytes !== domain.weights_bytes || receipt.domain_controls_code_sha256 !== DOMAIN_CONTROLS_CODE_SHA256 || JSON.stringify(receipt.crop) !== JSON.stringify(domain.crop))) fail();
  for (const key of ['load_seconds', 'inference_seconds', 'total_function_seconds']) {
    if (!Number.isFinite(receipt[key]) || receipt[key] < 0 || receipt[key] > 180) fail();
  }
  if (receipt.total_function_seconds + 0.01 < receipt.load_seconds + receipt.inference_seconds) fail();
  const image = verifyModelPng(bytes, { width: domain?.width ?? 1024, height: domain?.height ?? 1024 });
  if (receipt.output_sha256 !== image.sha256 || receipt.output_bytes !== image.byte_size) fail();
  // Normalize verified device evidence for the common recipe builder without
  // mutating the receipt. Read from the device the worker reported rather than
  // asserted, so the recipe names the card that actually produced the image.
  const gpu = deviceName(receipt.gpu_devices[0]);
  if (!gpu) fail();
  return { ...image, receipt: { ...receipt, gpu } };
}
