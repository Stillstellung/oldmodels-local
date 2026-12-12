import { modelExpectations } from './runtime-profile.mjs';
import { imageProfileFor, imageTextRequest } from '../../packages/image-to-image/presets.mjs';
import runtime from '../../config/image-to-image-runtime.json' with { type: 'json' };
import legacyRuntime from '../../config/image-to-image-runtime-legacy.json' with { type: 'json' };
import { JobError } from '../jobs/store.mjs';

export function verifyImageReceipt(job, receipt) {
  const profile = imageProfileFor(job.request);
  if (!profile) {
    if (receipt?.image_parameters || receipt?.source_image_sha256 || receipt?.image_runtime_sha256) throw new JobError('worker_failed');
    return null;
  }
  const expected = job.request.parameters;
  // In-flight runs and saved evidence can still use the prior three-strength worker.
  const legacyParameters = !('denoising_strength' in expected) || [0.3, 0.6, 0.9].includes(expected.denoising_strength);
  const acceptedRuntimes = [runtime.image_runtime_sha256[profile.model_id],
    ...(legacyParameters ? [legacyRuntime.image_runtime_sha256[profile.model_id]] : [])];
  if (!imageTextRequest(job.request, modelExpectations(job.request.model_id)?.runtime_id) || !receipt || receipt.preset_id !== profile.preset_id ||
      receipt.source_image_sha256 !== job.request.input.source_image_sha256 ||
      !acceptedRuntimes.includes(receipt.image_runtime_sha256) ||
      !receipt.image_parameters || Object.keys(receipt.image_parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => receipt.image_parameters[key] === value)) throw new JobError('worker_failed');
  return profile;
}
