import edgeLock from '../../public/sources/pix2pix/edges-lock.json' with {type:'json'};
import { JobError } from '../jobs/store.mjs';
import { assertPix2pixRequest, PIX2PIX_PINS, PIX2PIX_POLICY_VERSION, PIX2PIX_UPLOAD_POLICY, PIX2PIX_SOURCE, isPix2pixEdgeRequest, PIX2PIX_EDGE_POLICY } from '../http/pix2pix-admission.mjs';
import { verifyModelPng } from './sd14-output.mjs';

const fail = () => { throw new JobError('worker_failed'); };
const validId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value) && !value.includes('\n');
const parameters = { direction: 'BtoA', netG: 'unet_256', norm: 'batch', width: 256, height: 256,
  image_count: 1, eval_mode: true, use_dropout: true, preprocess: 'resize_and_crop', no_flip: true };
// Verified Linux CPU serving profile. The archived Mac smoke uses a different
// Python/Torch build; public output is independently verified from its actual receipt.
const versions = { torch: '2.8.0+cpu', numpy: '2.0.2', pillow: '11.3.0' };
const deviations = [
  'Author PyTorch port, not original Lua/Torch runtime',
  'Evaluation mode uses batch-normalization running statistics and disables dropout',
  'Fixed real Berkeley-prepared label; seed does not change deterministic evaluation output',
];

/** The authenticated wrapper approves only the pinned facade source. Its policy
 * is not an image-classifier attestation. Seed is recorded for reproducibility;
 * evaluation mode does not offer stochastic variation for this fixed input.
 */
export function verifyPix2pixCompletion(job, value) {
  assertPix2pixRequest(job.request);
  if (isPix2pixEdgeRequest(job.request)) return verifyEdges(job, value);
  if (!validId(job.run_id) || !validId(job.attempt_id) ||
      job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/` ||
      !Number.isSafeInteger(job.request.seed) || job.request.seed < 0 || job.request.seed > 4294967295 ||
      !Array.isArray(value) || value.length !== 2) fail();
  const [bytes, receipt] = value;
  const drawn = job.request.input.source_image_id.startsWith('upload-');
  const sourceSha = drawn ? job.request.input.source_image_sha256 : PIX2PIX_SOURCE.sha256;
  if (!receipt || receipt.model_id !== 'pix2pix' || receipt.measurement_kind !== 'measured' || receipt.fidelity !== 'reconstruction' ||
      receipt.preset_id !== job.request.preset_id || receipt.run_id !== job.run_id || receipt.attempt_id !== job.attempt_id ||
      receipt.policy_version !== (drawn ? PIX2PIX_UPLOAD_POLICY : PIX2PIX_POLICY_VERSION) || receipt.policy_allowed !== true ||
      receipt.review_status !== (drawn ? 'private hash-verified facade palette only; no image classifier' : 'fixed hash-verified source only; no image classifier') ||
      receipt.source_image_id !== job.request.input.source_image_id || receipt.source_sha256 !== sourceSha ||
      receipt.reference_source_id !== (drawn ? null : 'facades-testB-1') ||
      (receipt.source_image_sha256 !== undefined && receipt.source_image_sha256 !== sourceSha) ||
      !Number.isSafeInteger(receipt.seed) || receipt.seed !== job.request.seed ||
      typeof receipt.modal_image_id !== 'string' || !/^im-[A-Za-z0-9_-]{1,200}$/.test(receipt.modal_image_id) ||
      !Object.entries(PIX2PIX_PINS).every(([key, value]) => receipt[key] === value)) fail();
  if (!receipt.parameters || Object.keys(receipt.parameters).length !== Object.keys(parameters).length ||
      !Object.entries(parameters).every(([key, value]) => receipt.parameters[key] === value) ||
      receipt.device !== 'cpu' || (receipt.gpu !== undefined && receipt.gpu !== null) || receipt.precision !== 'float32' ||
      !receipt.versions || !Object.entries(versions).every(([key, value]) => receipt.versions[key] === value) ||
      typeof receipt.python !== 'string' || !/^3\.10\.\d+$/.test(receipt.python) ||
      !Array.isArray(receipt.deviations) || !deviations.slice(0, drawn ? 2 : 3).every(value => receipt.deviations.includes(value)) || (drawn && !receipt.deviations.includes('User-drawn facade palette; nearest-neighbor resize from private 512px map'))) fail();
  for (const key of ['load_seconds', 'inference_seconds', 'total_function_seconds']) {
    if (!Number.isFinite(receipt[key]) || receipt[key] < 0 || receipt[key] > 120) fail();
  }
  if (receipt.total_function_seconds + 0.01 < receipt.load_seconds + receipt.inference_seconds) fail();
  const image = verifyModelPng(bytes, { width: 256, height: 256 });
  if (receipt.output_sha256 !== image.sha256 || receipt.output_bytes !== image.byte_size) fail();
  return { ...image, receipt: { ...receipt, source_image_sha256: receipt.source_sha256, device: 'CPU' } };
}


export const PIX2PIX_EDGE_ADAPTER_SHA = 'a7dcf229edb2ab20dcc172014fdf2fbf4b12e33decf4f38e55f103be7f4eb937';
function verifyEdges(job, value) {
  if (!validId(job.run_id) || !validId(job.attempt_id) || job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/` || !Array.isArray(value) || value.length !== 2) fail();
  const [bytes, r] = value, spec = edgeLock.models[job.request.preset_id];
  if (!r || !spec || r.model_id !== 'pix2pix' || r.status !== 'succeeded' || r.measurement_kind !== 'measured' || r.fidelity !== 'reconstruction' ||
      r.run_id !== job.run_id || r.attempt_id !== job.attempt_id || r.preset_id !== job.request.preset_id || r.seed !== job.request.seed || !Number.isSafeInteger(r.seed) || r.seed_used !== false ||
      r.policy_version !== PIX2PIX_EDGE_POLICY || r.policy_allowed !== true || r.review_status !== 'private hash-verified grayscale edge drawing; no image classifier' ||
      r.source_image_id !== job.request.input.source_image_id || r.source_image_sha256 !== job.request.input.source_image_sha256 ||
      r.source_width !== 512 || r.source_height !== 512 || r.source_mode !== 'RGB grayscale edges' || !Number.isInteger(r.source_bytes) || r.source_bytes < 1 || r.source_bytes > 1048576 ||
      r.checkpoint_sha256 !== spec.sha256 || r.checkpoint_bytes !== spec.bytes || r.checkpoint_filename !== spec.filename ||
      r.code_revision !== edgeLock.code_revision || r.model_revision !== edgeLock.model_revision || r.adapter_code_sha256 !== PIX2PIX_EDGE_ADAPTER_SHA ||
      r.normalization !== 'per-image spatial batch statistics; epsilon 1e-5' || r.dropout !== false ||
      r.weight_format !== 'publisher browser-export 256-entry mu-law float32 codebook + uint8 indices' ||
      r.device !== 'cpu' || r.gpu !== null || r.precision !== 'float32' || !r.versions || !Object.entries(versions).every(([key,v]) => r.versions[key] === v) ||
      typeof r.modal_image_id !== 'string' || !/^im-[A-Za-z0-9_-]{1,200}$/.test(r.modal_image_id)) fail();
  const p = job.request.parameters;
  if (!r.parameters || Object.keys(r.parameters).length !== Object.keys(p).length || !Object.entries(p).every(([key,v]) => r.parameters[key] === v)) fail();
  for (const key of ['load_seconds','inference_seconds','total_function_seconds']) if (!Number.isFinite(r[key]) || r[key] < 0 || r[key] > 120) fail();
  if (r.total_function_seconds + .01 < r.load_seconds + r.inference_seconds) fail();
  const image = verifyModelPng(bytes, {width:256,height:256});
  if (r.output_sha256 !== image.sha256 || r.output_bytes !== image.byte_size || r.output_width !== 256 || r.output_height !== 256) fail();
  return {...image, receipt:{...r, device:'CPU'}};
}
