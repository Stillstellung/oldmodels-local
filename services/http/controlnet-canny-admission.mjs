import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';
import { SD14_PINS, SD14_POLICY_VERSION } from './sd14-admission.mjs';
import { isDeepDreamUpload } from './deepdream-admission.mjs';
import { verifySd14Png } from '../providers/sd14-output.mjs';

export const CONTROLNET_CANNY_PINS = Object.freeze({
  controlnet_revision: '7f2f69197050967007f6bbd23ab5e52f0384162a',
  base_revision: '451f4fe16113bff5a5d2269ed5ad43b0592e9a14',
  controlnet_checkpoint_sha256: 'e19821a00e6d1817b37286a21d5c4f8915076949b0e81846c4f92c96ffb46db7',
  artifact_lock_sha256: '3497e25ec8ed6ea1ab8b462bee56dadc8bb7ff0f12826c6c2791afba4983c286',
});
export const CONTROLNET_QR_MONSTER_PINS = Object.freeze({
  controlnet_revision: '560fb7b15d0badb409f8cd578a2bfe63bd4b8046',
  base_revision: '451f4fe16113bff5a5d2269ed5ad43b0592e9a14',
  controlnet_checkpoint_sha256: 'a95dc35dfff997bd9c751a97db4959db1235f5776ef5e453d468c602c7998794',
  artifact_lock_sha256: '23d2890f58e105a1571f8bcdc435f9d83c452e787580dfab6e3622dd6b2a6bea',
});
export const CONTROLNET_QR_MONSTER_PRESET = 'controlnet-qr-monster-512-20-v1';
export const CONTROLNET_CANNY_POLICY_VERSION = 'controlnet-canny-v1';
export const CONTROLNET_CANNY_PRESET = 'controlnet-canny-512-20-v1';
const parameters = {
  model_id: 'controlnet', width: 512, height: 512, image_count: 1,
  steps: 20, guidance_scale: 7.5, control_strength: 1,
  canny_low_threshold: 100, canny_high_threshold: 200, sampler: 'ddim',
};

export const controlnetCannyModel = assertValid('model', {
  contract_version: '0.1.0', model_id: 'controlnet', name: 'ControlNet', project_year: 2023,
  checkpoint_date: null,
  summary: 'Canny edge guidance or QR Code Monster v2 illusion conditioning, using a 512px DDIM profile and a text prompt.',
  availability: 'runnable', availability_reason: null,
  accession_id: 'controlnet-v1-canny-sd15', runtime_id: 'controlnet-diffusers-t4-v1', fidelity: 'reconstruction',
  sources: ['https://github.com/lllyasviel/ControlNet', 'https://huggingface.co/lllyasviel/sd-controlnet-canny', 'https://huggingface.co/monster-labs/control_v1p_sd15_qrcode_monster'],
  prompt_limits: { max_characters: 500, max_tokens: 77, tokenizer_id: 'clip-vit-large-patch14-32bd6428', truncation: 'reject' },
  wait_estimate_seconds: null, input_kind: 'image_text', source_images: [],
  presets: [{ preset_id: CONTROLNET_CANNY_PRESET, label: 'Canny edges · 512px DDIM', credit_cost: 1, parameters },
    { preset_id: CONTROLNET_QR_MONSTER_PRESET, label: 'QR Code Monster · 512px DDIM', credit_cost: 1, parameters: {...parameters, control_mode:'qr-monster', control_strength:0.8} }],
});

export function assertControlnetCannyRequest(request) {
  const checked = checkRunRequest(request, controlnetCannyModel);
  if (!checked.valid) throw new JobError(checked.code);
  const qr = request.preset_id === CONTROLNET_QR_MONSTER_PRESET;
  const expected = qr ? {...parameters,control_mode:'qr-monster'} : ('control_mode' in request.parameters ? {...parameters,control_mode:'canny'} : parameters);
  if (![CONTROLNET_CANNY_PRESET,CONTROLNET_QR_MONSTER_PRESET].includes(request.preset_id) ||
      Object.keys(request.parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => key === 'control_strength' ? Number.isFinite(request.parameters[key]) && request.parameters[key] >= 0 && request.parameters[key] <= 2 : request.parameters[key] === value) ||
      Object.keys(request.input).length !== 4 || request.input.kind !== 'image_text' ||
      !isDeepDreamUpload(request.input.source_image_id) || !/^[a-f0-9]{64}$/.test(request.input.source_image_sha256) ||
      typeof request.input.prompt !== 'string' || !request.input.prompt.trim() || request.input.prompt.length > 500) {
    throw new JobError('unsupported_parameters');
  }
  return request;
}

/** Source bytes are owner-scoped, TTL-bound and hash-verified before reservation. */
export function createControlnetCannyAdmission({ getSource, validatePrompt } = {}) {
  return async ({ request, principalId }) => {
    assertControlnetCannyRequest(request);
    if (typeof getSource !== 'function' || typeof principalId !== 'string' || !principalId) throw new JobError('policy_unavailable');
    let source;
    try { source = await getSource(request.input.source_image_id, principalId, request.input.source_image_sha256); }
    catch { throw new JobError('policy_unavailable'); }
    if (!source || source.source_image_id !== request.input.source_image_id || source.sha256 !== request.input.source_image_sha256 ||
        source.width !== 512 || source.height !== 512 || source.media_type !== 'image/png' ||
        !(source.bytes instanceof Uint8Array) || source.bytes.length > 1024 * 1024 || source.bytes.length !== source.byte_size) throw new JobError('not_found');
    try {
      if (verifySd14Png(source.bytes).sha256 !== request.input.source_image_sha256) throw new Error('Source changed');
    } catch { throw new JobError('not_found'); }
    if (typeof validatePrompt !== 'function') throw new JobError('policy_unavailable');
    let checked;
    try { checked = await validatePrompt(request.input.prompt); } catch { throw new JobError('policy_unavailable'); }
    if (!checked || checked.tokenizer_revision !== SD14_PINS.clip_revision || checked.policy_version !== SD14_POLICY_VERSION ||
        !Number.isSafeInteger(checked.token_count_including_special) || checked.token_count_including_special < 2) throw new JobError('policy_unavailable');
    if (checked.token_count_including_special > 77) throw new JobError('prompt_too_long');
    if (checked.policy_allowed !== true) throw new JobError(checked.policy_allowed === false ? 'policy_blocked' : 'policy_unavailable');
    return { credits: 1, maxAttempts: 1, maxAttemptCostMicros: 1_000_000, timeoutSeconds: 420 };
  };
}
