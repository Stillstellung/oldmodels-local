import { modelExpectations } from '../providers/runtime-profile.mjs';
import { withImagePresets, imageProfileFor, imageTextRequest } from '../../packages/image-to-image/presets.mjs';
import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';

export const LAION400M_PINS = Object.freeze({
  code_revision: 'a506df5756472e2ebaf9078affdde2c4f1502cd4',
  taming_revision: '3ba01b241669f5ade541ce990f7650a3b8f65318',
  clip_code_revision: 'd05afc436d78f1c48dc0dbf8e5980a9d471f35f6',
  tokenizer_revision: '86b5e0934494bd15c9632b12f734a8a67f723594',
  checkpoint_sha256: '7c95fc34febdbf15fea1481a87db43c935ecadeb1e300dd6bc3de3f5f663e298',
  safety_revision: 'cb41f3a270d63d454d385fc2e4f571c487c253c5',
});
export const LAION400M_POLICY_VERSION = 'laion-beta-v1';
export const POLICY_VERSION = LAION400M_POLICY_VERSION;

export const laion400mModel = assertValid('model', withImagePresets({
  contract_version: '0.1.0', model_id: 'laion400m', name: 'LAION-400M', project_year: 2022,
  checkpoint_date: null,
  summary: 'Original CompVis latent diffusion weights and learned BERT conditioning, reconstructed with DDIM on a T4.',
  availability: 'runnable', availability_reason: null,
  accession_id: 'laion400m-original-7c95fc34', runtime_id: modelExpectations('laion400m')?.runtime_id ?? 'laion400m-t4-fp32-v1', fidelity: 'reconstruction',
  sources: ['https://github.com/CompVis/latent-diffusion'],
  prompt_limits: { max_characters: 500, max_tokens: 77, tokenizer_id: 'bert-base-uncased-86b5e093', truncation: 'reject' },
  wait_estimate_seconds: null, input_kind: 'text', source_images: [],
  presets: [{ preset_id: 'ddim-256-50-cfg5-v1', label: 'Original DDIM · 50 steps', credit_cost: 1,
    parameters: { model_id: 'laion400m', width: 256, height: 256, image_count: 1,
      steps: 50, guidance_scale: 5, eta: 0 } }],
}));

export function assertLaion400mRequest(request) {
  if (imageProfileFor(request)) {
    const original = imageTextRequest(request, laion400mModel.runtime_id);
    if (!original) throw new JobError('unsupported_parameters');
    const checked = checkRunRequest(request, laion400mModel);
    if (!checked.valid) throw new JobError(checked.code);
    assertLaion400mRequest(original);
    return request;
  }
  const checked = checkRunRequest(request, laion400mModel);
  if (!checked.valid) throw new JobError(checked.code);
  const expected = laion400mModel.presets[0].parameters;
  if (Object.keys(request.parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => request.parameters[key] === value) ||
      Object.keys(request.input).length !== 2 || request.input.kind !== 'text') throw new JobError('unsupported_parameters');
  if (!request.input.prompt.trim() || Array.from(request.input.prompt).length > 500) throw new JobError('invalid_request');
  return request;
}

/** Trusted CPU callback runs pinned BERT tokenization without truncation and the
 * beta prompt policy. A visitor cannot provide this attestation. Null seeds are
 * resolved once by the durable job store before dispatch, as for other models.
 */
export function createLaion400mAdmission({ validatePrompt } = {}) {
  return async ({ request }) => {
    assertLaion400mRequest(request);
    if (typeof validatePrompt !== 'function') throw new JobError('policy_unavailable');
    let checked;
    try { checked = await validatePrompt(request.input.prompt); }
    catch { throw new JobError('policy_unavailable'); }
    if (!checked || checked.tokenizer_revision !== LAION400M_PINS.tokenizer_revision ||
        checked.policy_version !== LAION400M_POLICY_VERSION ||
        !Number.isSafeInteger(checked.token_count_including_special) || checked.token_count_including_special < 2) {
      throw new JobError('policy_unavailable');
    }
    if (checked.token_count_including_special > 77) throw new JobError('prompt_too_long');
    if (checked.policy_allowed !== true) throw new JobError(checked.policy_allowed === false ? 'policy_blocked' : 'policy_unavailable');
    // Conservative reservation under the shared ledger, not a measured charge.
    return { credits: 1, maxAttempts: 1, maxAttemptCostMicros: 300_000, timeoutSeconds: 300 };
  };
}
