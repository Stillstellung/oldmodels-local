import { modelExpectations } from '../providers/runtime-profile.mjs';
import { withImagePresets, imageProfileFor, imageTextRequest } from '../../packages/image-to-image/presets.mjs';
import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';

export const DISCO_PINS = Object.freeze({
  code_revision: 'c8704249481926a126f93741100facbd5471f32b',
  guided_diffusion_revision: '99afa5eb238f32aadaad38ae7107318ec4d987d3',
  clip_revision: 'b46f5ac7587d2e1862f8b7b1573179d80dcdd620',
  resize_right_revision: '510d4d5b67dccf4efdee9f311ed42609a71f17c5',
  checkpoint_sha256: '9c111ab89e214862b76e1fa6a1b3f1d329b1a88281885943d2cdbe357ad57648',
  safety_revision: 'cb41f3a270d63d454d385fc2e4f571c487c253c5',
});
export const DISCO_POLICY_VERSION = 'disco-beta-v1';
export const POLICY_VERSION = DISCO_POLICY_VERSION;

export const discoModel = assertValid('model', withImagePresets({
  contract_version: '0.1.0', model_id: 'disco-diffusion', name: 'Disco Diffusion', project_year: 2021,
  checkpoint_date: null,
  summary: 'Original Disco v5.4 still-image workflow with CLIP guidance, reconstructed at a smaller, cheaper preset.',
  availability: 'runnable', availability_reason: null,
  accession_id: 'disco-v54-9c111ab8', runtime_id: modelExpectations('disco-diffusion')?.runtime_id ?? 'disco-t4-fp32-v1', fidelity: 'reconstruction',
  sources: ['https://github.com/alembics/disco-diffusion'],
  prompt_limits: { max_characters: 500, max_tokens: 77, tokenizer_id: 'clip-bpe-b46f5ac7', truncation: 'reject' },
  wait_estimate_seconds: null, input_kind: 'text', source_images: [],
  presets: [{ preset_id: 'disco-v5.4.0-serving-cheap-t4', label: '512 × 384 · 40 sampling steps', credit_cost: 1,
    parameters: {"model_id": "disco-diffusion", "width": 512, "height": 384, "image_count": 1, "steps": 50, "skip_steps": 10, "cutn_batches": 1, "eta": 0.8, "clip_guidance_scale": 5000, "use_secondary_model": true} }],
}));

export function assertDiscoRequest(request) {
  if (imageProfileFor(request)) {
    const original = imageTextRequest(request, discoModel.runtime_id);
    if (!original) throw new JobError('unsupported_parameters');
    const checked = checkRunRequest(request, discoModel);
    if (!checked.valid) throw new JobError(checked.code);
    assertDiscoRequest(original);
    return request;
  }
  const checked = checkRunRequest(request, discoModel);
  if (!checked.valid) throw new JobError(checked.code);
  const expected = discoModel.presets[0].parameters;
  if (Object.keys(request.parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => request.parameters[key] === value) ||
      Object.keys(request.input).length !== 2 || request.input.kind !== 'text') throw new JobError('unsupported_parameters');
  if (!request.input.prompt.trim() || Array.from(request.input.prompt).length > 500) throw new JobError('invalid_request');
  return request;
}

/** Trusted CPU callback runs pinned CLIP tokenization per weighted segment and the
 * beta prompt policy. A visitor cannot provide this attestation. Null seeds are
 * resolved once by the durable job store before dispatch, as for other models.
 */
export function createDiscoAdmission({ validatePrompt } = {}) {
  return async ({ request }) => {
    assertDiscoRequest(request);
    if (typeof validatePrompt !== 'function') throw new JobError('policy_unavailable');
    let checked;
    try { checked = await validatePrompt(request.input.prompt); }
    catch { throw new JobError('policy_unavailable'); }
    if (!checked || checked.tokenizer_revision !== DISCO_PINS.clip_revision ||
        checked.policy_version !== DISCO_POLICY_VERSION ||
        !Number.isSafeInteger(checked.token_count_including_special) || checked.token_count_including_special < 2) {
      throw new JobError('policy_unavailable');
    }
    if (checked.token_count_including_special > 77) throw new JobError('prompt_too_long');
    if (checked.policy_allowed !== true) throw new JobError(checked.policy_allowed === false ? 'policy_blocked' : 'policy_unavailable');
    // Conservative reservation under the shared ledger, not a measured charge.
    return { credits: 1, maxAttempts: 1, maxAttemptCostMicros: 400_000, timeoutSeconds: 300 };
  };
}
