import { modelExpectations } from '../providers/runtime-profile.mjs';
import { withImagePresets, imageProfileFor, imageTextRequest } from '../../packages/image-to-image/presets.mjs';
import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';

export const VQGAN_PINS = Object.freeze({
  code_revision: '592d555a68f882a75f96453d94ccba1e070577b3',
  taming_revision: '3ba01b241669f5ade541ce990f7650a3b8f65318',
  clip_code_revision: 'cfcffb90e69f37bf2ff1e988237a0fbe41f33c04',
  tokenizer_revision: 'cfcffb90e69f37bf2ff1e988237a0fbe41f33c04',
  vqgan_yaml_sha256: '00e2c6189926f1d89ecfef73e9598db77981c1982f0555fbade963ffd16143c7',
  vqgan_ckpt_sha256: '845a68805098cb666420d5db93df53f3a3b6dd443e6dd85c05759c5b998cd663',
  clip_weights_sha256: '40d365715913c9da98579312b702a82c18be219cc2a73407c4526f58eba950af',
  safety_revision: 'cb41f3a270d63d454d385fc2e4f571c487c253c5',
});
export const VQGAN_POLICY_VERSION = 'vqgan-beta-v1';
export const POLICY_VERSION = VQGAN_POLICY_VERSION;
export const vqganModel = assertValid('model', withImagePresets({
  contract_version: '0.1.0', model_id: 'vqgan-clip', name: 'VQGAN + CLIP', project_year: 2021,
  checkpoint_date: null, summary: 'CLIP-guided latent optimization with original ImageNet VQGAN weights; a pinned 2022 orchestration reconstructs the 2021 technique.',
  availability: 'runnable', availability_reason: null, accession_id: 'vqgan-imagenet-845a6880',
  runtime_id: modelExpectations('vqgan-clip').runtime_id, fidelity: 'reconstruction', sources: ['https://github.com/CompVis/taming-transformers', 'https://github.com/nerdyrodent/VQGAN-CLIP'],
  prompt_limits: { max_characters: 500, max_tokens: 77, tokenizer_id: 'clip-cfcffb90', truncation: 'reject' },
  wait_estimate_seconds: null, input_kind: 'text', source_images: [],
  presets: [{ preset_id: 'vqgan-clip-imagenet-256-100-v1', label: 'CLIP guidance · 100 iterations', credit_cost: 1,
    parameters: { model_id: 'vqgan-clip', width: 256, height: 256, image_count: 1, iterations: 100 } }],
}));

export function assertVqganRequest(request) {
  if (imageProfileFor(request)) {
    const original = imageTextRequest(request, vqganModel.runtime_id);
    if (!original) throw new JobError('unsupported_parameters');
    const checked = checkRunRequest(request, vqganModel);
    if (!checked.valid) throw new JobError(checked.code);
    assertVqganRequest(original);
    return request;
  }
  const checked = checkRunRequest(request, vqganModel);
  if (!checked.valid) throw new JobError(checked.code);
  const expected = vqganModel.presets[0].parameters;
  if (Object.keys(request.parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([k,v]) => request.parameters[k] === v) ||
      Object.keys(request.input).length !== 2 || request.input.kind !== 'text') throw new JobError('unsupported_parameters');
  const prompt = request.input.prompt;
  if (!prompt.trim() || prompt !== prompt.trim() || Array.from(prompt).length > 500) throw new JobError('invalid_request');
  return request;
}

/** Trusted CPU callback: exact early CLIP BPE, max token count among weighted
 * fragments, and the common beta prompt policy. Visitor attestations are ignored.
 */
export function createVqganAdmission({ validatePrompt } = {}) {
  return async ({ request }) => {
    assertVqganRequest(request);
    if (typeof validatePrompt !== 'function') throw new JobError('policy_unavailable');
    let checked;
    try { checked = await validatePrompt(request.input.prompt); }
    catch { throw new JobError('policy_unavailable'); }
    if (!checked || checked.tokenizer_revision !== VQGAN_PINS.tokenizer_revision || checked.policy_version !== VQGAN_POLICY_VERSION ||
        !Number.isSafeInteger(checked.token_count_including_special) || checked.token_count_including_special < 2) throw new JobError('policy_unavailable');
    if (checked.token_count_including_special > 77) throw new JobError('prompt_too_long');
    if (checked.policy_allowed !== true) throw new JobError(checked.policy_allowed === false ? 'policy_blocked' : 'policy_unavailable');
    return { credits: 1, maxAttempts: 1, maxAttemptCostMicros: 300_000, timeoutSeconds: 300 };
  };
}
