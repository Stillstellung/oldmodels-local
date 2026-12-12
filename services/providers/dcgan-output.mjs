import { JobError } from '../jobs/store.mjs';
import { assertDcganRequest, DCGAN_PINS, DCGAN_POLICY_VERSION, DCGAN_PRESET_ID } from '../http/dcgan-admission.mjs';
import { verifyModelPng } from './sd14-output.mjs';

const fail = () => { throw new JobError('worker_failed'); };
const validId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value) && !value.includes('\n');
const parameters = { model_id: 'dcgan', width: 64, height: 64, image_count: 1 };

/** Bind a CPU result to the recovered checkpoint, exact profile and measured receipt. */
export function verifyDcganCompletion(job, value) {
  assertDcganRequest(job.request);
  if (!validId(job.run_id) || !validId(job.attempt_id) ||
      job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/` ||
      !Number.isSafeInteger(job.request.seed) || job.request.seed < 0 || job.request.seed > 4294967295 ||
      !Array.isArray(value) || value.length !== 2) fail();
  const [bytes, receipt] = value;
  if (!receipt || receipt.model_id !== 'dcgan' || receipt.preset_id !== DCGAN_PRESET_ID ||
      receipt.measurement_kind !== 'measured' || receipt.fidelity !== 'reconstruction' ||
      receipt.run_id !== job.run_id || receipt.attempt_id !== job.attempt_id ||
      receipt.policy_version !== DCGAN_POLICY_VERSION || receipt.policy_allowed !== true ||
      receipt.source_revision !== DCGAN_PINS.source_revision || receipt.source_checkpoint_sha256 !== DCGAN_PINS.checkpoint_sha256 ||
      receipt.artifact_lock_sha256 !== DCGAN_PINS.artifact_lock_sha256 ||
      receipt.checkpoint_sha256 !== DCGAN_PINS.checkpoint_sha256 || receipt.checkpoint_bytes !== DCGAN_PINS.checkpoint_bytes ||
      receipt.architecture !== 'dcgan-64-generator' || receipt.latent_size !== 100 || receipt.noise_distribution !== 'normal' ||
      typeof receipt.modal_image_id !== 'string' || !/^im-[A-Za-z0-9_-]{1,200}$/.test(receipt.modal_image_id) ||
      receipt.device !== 'CPU' || receipt.precision !== 'float32' || !receipt.versions ||
      typeof receipt.versions.python !== 'string' || receipt.versions.torch !== '2.8.0+cpu') fail();
  if (!receipt.parameters || Object.keys(receipt.parameters).length !== Object.keys(parameters).length ||
      !Object.entries(parameters).every(([key, value]) => receipt.parameters[key] === value) ||
      !Number.isSafeInteger(receipt.seed) || receipt.seed !== job.request.seed) fail();
  for (const key of ['load_seconds', 'inference_seconds', 'total_function_seconds']) {
    if (!Number.isFinite(receipt[key]) || receipt[key] < 0 || receipt[key] > 120) fail();
  }
  if (receipt.total_function_seconds + 0.01 < receipt.load_seconds + receipt.inference_seconds) fail();
  const image = verifyModelPng(bytes, { width: 64, height: 64 });
  if (receipt.output_sha256 !== image.sha256 || receipt.output_bytes !== image.byte_size) fail();
  return { ...image, receipt };
}
