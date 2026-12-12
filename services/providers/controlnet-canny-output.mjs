import { JobError } from '../jobs/store.mjs';
import { assertControlnetCannyRequest, CONTROLNET_CANNY_PINS, CONTROLNET_QR_MONSTER_PINS, CONTROLNET_CANNY_POLICY_VERSION } from '../http/controlnet-canny-admission.mjs';
import { verifySd14Png } from './sd14-output.mjs';

const invalid = () => { throw new JobError('worker_failed'); };
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value);
const receiptId = value => typeof value === 'string' && /^im-[A-Za-z0-9_-]{1,200}$/.test(value);
const sameObject = (actual, expected) => actual && typeof actual === 'object' && !Array.isArray(actual) &&
  Object.keys(actual).length === Object.keys(expected).length && Object.keys(expected).every(key => actual[key] === expected[key]);

/** Accept only a pinned, source-bound ControlNet worker receipt and PNG. */
export function verifyControlnetCannyCompletion(job, value) {
  assertControlnetCannyRequest(job.request);
  if (!id(job.run_id) || !id(job.attempt_id) || job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/` ||
      !Array.isArray(value) || value.length !== 2) invalid();
  const [bytes, receipt] = value;
  const request = job.request;
  const pins = request.parameters.control_mode === 'qr-monster' ? CONTROLNET_QR_MONSTER_PINS : CONTROLNET_CANNY_PINS;
  if (!receipt || receipt.measurement_kind !== 'measured' || receipt.model_id !== 'controlnet' ||
      receipt.run_id !== job.run_id || receipt.attempt_id !== job.attempt_id || receipt.policy_version !== CONTROLNET_CANNY_POLICY_VERSION ||
      receipt.policy_allowed !== true || receipt.controlnet_revision !== pins.controlnet_revision ||
      receipt.base_revision !== pins.base_revision || receipt.controlnet_checkpoint_sha256 !== pins.controlnet_checkpoint_sha256 ||
      receipt.artifact_lock_sha256 !== pins.artifact_lock_sha256 || receipt.source_sha256 !== request.input.source_image_sha256 ||
      receipt.prompt !== request.input.prompt || !Number.isSafeInteger(receipt.seed) || receipt.seed !== request.seed ||
      receipt.width !== 512 || receipt.height !== 512 || !receiptId(receipt.modal_image_id)) invalid();
  if (!sameObject(receipt.parameters, request.parameters)) invalid();
  const image = verifySd14Png(bytes);
  if (receipt.output_sha256 !== image.sha256 || receipt.output_bytes !== image.byte_size) invalid();
  return { ...image, receipt };
}
