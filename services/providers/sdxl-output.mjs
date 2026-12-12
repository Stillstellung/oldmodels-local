import { acceptsPinnedGpuReceipt } from './runtime-profile.mjs';
import { verifyImageReceipt } from './image-to-image-output.mjs';
import { JobError } from '../jobs/store.mjs';
import { assertSdxlRequest, sdxlRuntimeFor } from '../http/sdxl-admission.mjs';
import { verifyModelPng } from './sd14-output.mjs';

const invalid = () => { throw new JobError('worker_failed'); };
const same = (actual, expected) => actual && typeof actual === 'object' && !Array.isArray(actual) &&
  Object.keys(actual).length === Object.keys(expected).length && Object.entries(expected).every(([key, value]) => actual[key] === value);

export function verifySdxlCompletion(job, value) {
  assertSdxlRequest(job.request);
  const runtime = sdxlRuntimeFor(job.request);
  const refined = runtime.parameters.refiner === true;
  if (![job.run_id, job.attempt_id].every(id => typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(id)) ||
      job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/` || !Array.isArray(value) || value.length !== 2) invalid();
  const [bytes, receipt] = value;
  verifyImageReceipt(job, receipt);
  if (!receipt || receipt.model_id !== 'sdxl' || receipt.measurement_kind !== 'measured' ||
      receipt.run_id !== job.run_id || receipt.attempt_id !== job.attempt_id || receipt.fidelity !== 'reconstruction' ||
      receipt.prompt !== job.request.input.prompt || !Number.isSafeInteger(receipt.seed) || receipt.seed !== job.request.seed ||
      !['weights_revision', 'checkpoint_sha256', 'artifact_lock_sha256', 'runtime_source_sha256', 'policy_version']
        .every(key => receipt[key] === runtime[key]) || receipt.tokenizer_revision !== runtime.weights_revision ||
      receipt.policy_allowed !== true || receipt.network_blocked !== true ||
      !Array.isArray(receipt.token_counts) || receipt.token_counts.length !== 2 ||
      receipt.token_counts.some(count => !Number.isSafeInteger(count) || count < 2 || count > 77) ||
      receipt.token_count_including_special !== Math.max(...receipt.token_counts) ||
      !same(receipt.parameters, job.request.parameters) || !same(receipt.versions, runtime.versions) ||
      receipt.scheduler !== 'EulerDiscreteScheduler' || receipt.refiner !== refined || receipt.watermarker !== false ||
      receipt.precision !== 'fp16; original VAE upcast to fp32' || !acceptsPinnedGpuReceipt('sdxl', receipt) ||
      receipt.width !== 1024 || receipt.height !== 1024 || typeof receipt.modal_image_id !== 'string' ||
      !/^im-[A-Za-z0-9_-]{1,200}$/.test(receipt.modal_image_id)) invalid();
  if (refined && (receipt.denoising_split !== 0.8 ||
      !['refiner_weights_revision', 'refiner_checkpoint_sha256', 'refiner_artifact_lock_sha256', 'base_runtime_source_sha256']
        .every(key => receipt[key] === runtime[key]))) invalid();
  const image = verifyModelPng(bytes, { width: 1024, height: 1024 });
  if (receipt.output_sha256 !== image.sha256 || receipt.output_bytes !== image.byte_size) invalid();
  return { ...image, receipt };
}

export const sdxlComponents = (job, receipt) => [
  { component_id: job.request.accession_id, role: 'generator', sha256: receipt.checkpoint_sha256 },
  { component_id: 'sdxl-artifact-lock', role: 'configuration', sha256: receipt.artifact_lock_sha256 },
  { component_id: job.request.runtime_id, role: 'runtime', sha256: receipt.runtime_source_sha256 },
  ...(receipt.refiner ? [
    { component_id: 'sdxl-refiner-1-0-7440042b', role: 'generator', sha256: receipt.refiner_checkpoint_sha256 },
    { component_id: 'sdxl-refiner-artifact-lock', role: 'configuration', sha256: receipt.refiner_artifact_lock_sha256 },
    { component_id: 'sdxl-base-runtime-source', role: 'runtime', sha256: receipt.base_runtime_source_sha256 },
  ] : []),
];
