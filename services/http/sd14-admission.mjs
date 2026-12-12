import { modelExpectations } from '../providers/runtime-profile.mjs';
import { withImagePresets, imageProfileFor, imageTextRequest } from '../../packages/image-to-image/presets.mjs';
import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';

export const SD14_PINS = Object.freeze({
  code_revision: '21f890f9da3cfbeaba8e2ac3c425ee9e998d5229',
  clip_code_revision: 'd05afc436d78f1c48dc0dbf8e5980a9d471f35f6',
  taming_revision: '3ba01b241669f5ade541ce990f7650a3b8f65318',
  weights_revision: 'f0bb45b49990512c454cf2c5670b0952ef2f9c71',
  checkpoint_sha256: 'fe4efff1e174c627256e44ec2991ba279b3816e364b49f9be2abc0b3ff3f8556',
  clip_revision: '32bd64288804d66eefd0ccbe215aa642df71cc41',
  safety_revision: 'cb41f3a270d63d454d385fc2e4f571c487c253c5',
});
export const SD14_POLICY_VERSION = 'sd14-beta-v1';
export const sd14Model = assertValid('model', withImagePresets({
  contract_version: '0.1.0', model_id: 'sd-1-4', name: 'Stable Diffusion 1.4', project_year: 2022,
  checkpoint_date: null, summary: 'Original SD 1.4 weights and CompVis PLMS, reconstructed on a T4.',
  availability: 'runnable', availability_reason: null,
  accession_id: 'sd14-original-fe4efff1', runtime_id: modelExpectations('sd-1-4').runtime_id, fidelity: 'reconstruction',
  sources: ['https://huggingface.co/CompVis/stable-diffusion-v-1-4-original'],
  prompt_limits: { max_characters: 500, max_tokens: 77, tokenizer_id: 'clip-vit-large-patch14-32bd6428', truncation: 'reject' },
  wait_estimate_seconds: null, input_kind: 'text', source_images: [],
  presets: [{ preset_id: 'sd14-plms-50', label: 'Original PLMS · 50 steps', credit_cost: 1,
    parameters: { model_id: 'sd-1-4', width: 512, height: 512, image_count: 1, steps: 50, guidance_scale: 7.5, sampler: 'plms' } }],
}));
export const sd14Catalog = [sd14Model];

export function assertSd14Request(request) {
  if (imageProfileFor(request)) {
    const original = imageTextRequest(request, sd14Model.runtime_id);
    if (!original) throw new JobError('unsupported_parameters');
    const checked = checkRunRequest(request, sd14Model);
    if (!checked.valid) throw new JobError(checked.code);
    assertSd14Request(original);
    return request;
  }
  const checked = checkRunRequest(request, sd14Model);
  if (!checked.valid) throw new JobError(checked.code);
  const expected = sd14Model.presets[0].parameters;
  if (Object.keys(request.parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => request.parameters[key] === value)) throw new JobError('unsupported_parameters');
  if (!request.input.prompt.trim()) throw new JobError('invalid_request');
  return request;
}

/** validatePrompt invokes the pinned CPU tokenizer without truncation and beta prompt checks.
 * This callback is trusted server code; visitors cannot supply its result. No approximate token counting.
 */
export function createSd14Admission({ validatePrompt }) {
  return async ({ request }) => {
    assertSd14Request(request);
    if (typeof validatePrompt !== 'function') throw new JobError('policy_unavailable');
    let checked;
    try { checked = await validatePrompt(request.input.prompt); }
    catch { throw new JobError('policy_unavailable'); }
    if (!checked || checked.tokenizer_revision !== SD14_PINS.clip_revision ||
        checked.policy_version !== SD14_POLICY_VERSION || !Number.isSafeInteger(checked.token_count_including_special) ||
        checked.token_count_including_special < 2) throw new JobError('policy_unavailable');
    if (checked.token_count_including_special > 77) throw new JobError('prompt_too_long');
    if (checked.policy_allowed !== true) throw new JobError(checked.policy_allowed === false ? 'policy_blocked' : 'policy_unavailable');
    // Conservative exposure reservation; this is neither a measured price nor a provider invoice.
    return { credits: 1, maxAttempts: 1, maxAttemptCostMicros: 1_000_000, timeoutSeconds: 420 };
  };
}
