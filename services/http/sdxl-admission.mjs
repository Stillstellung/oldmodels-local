import { modelExpectations } from '../providers/runtime-profile.mjs';
import imageRuntime from '../../config/image-to-image-runtime.json' with { type: 'json' };
import { withImagePresets, imageProfileFor, imageTextRequest } from '../../packages/image-to-image/presets.mjs';
import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';
import runtime from '../../config/sdxl-runtime.json' with { type: 'json' };

import refinerRuntime from '../../config/sdxl-refiner-runtime.json' with { type: 'json' };

export const SDXL_REFINER_RUNTIME = Object.freeze(refinerRuntime);
export const sdxlRuntimeFor = request => {
  const image = imageProfileFor(request);
  const selected = (image?.base_preset_id ?? request.preset_id) === refinerRuntime.preset_id ? refinerRuntime : runtime;
  return image ? { ...selected, parameters: request.parameters, runtime_source_sha256: imageRuntime.sdxl_runtime_source_sha256 } : selected;
};
export const SDXL_RUNTIME = Object.freeze(runtime);
export const sdxlModel = assertValid('model', withImagePresets({
  contract_version: '0.1.0', model_id: 'sdxl', name: 'Stable Diffusion XL 1.0', project_year: 2023,
  checkpoint_date: '2023-07-26', summary: 'Original SDXL 1.0 base weights, independently preserved. Optional original refiner. One 1024px image with Euler sampling in a pinned Diffusers reconstruction.',
  availability: 'runnable', availability_reason: null, accession_id: runtime.accession_id,
  runtime_id: modelExpectations('sdxl')?.runtime_id ?? runtime.runtime_id, fidelity: 'reconstruction',
  sources: ['https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0', 'https://arxiv.org/abs/2307.01952', 'https://huggingface.co/stabilityai/stable-diffusion-xl-refiner-1.0'],
  prompt_limits: { max_characters: 500, max_tokens: 77, tokenizer_id: 'sdxl-dual-clip-46216598', truncation: 'reject' },
  wait_estimate_seconds: null, input_kind: 'text', source_images: [],
  presets: [{ preset_id: runtime.preset_id, label: 'Original base · 1024px · Euler 25', credit_cost: 1, parameters: runtime.parameters },
    { preset_id: refinerRuntime.preset_id, label: 'Base + refiner · 1024px · Euler 40', credit_cost: 1, parameters: refinerRuntime.parameters }],
}));

export function assertSdxlRequest(request) {
  if (imageProfileFor(request)) {
    const original = imageTextRequest(request, sdxlModel.runtime_id);
    if (!original) throw new JobError('unsupported_parameters');
    const checked = checkRunRequest(request, sdxlModel);
    if (!checked.valid) throw new JobError(checked.code);
    assertSdxlRequest(original);
    return request;
  }
  const checked = checkRunRequest(request, sdxlModel);
  if (!checked.valid) throw new JobError(checked.code);
  const runtime = sdxlRuntimeFor(request);
  if (Object.keys(request.parameters).length !== Object.keys(runtime.parameters).length ||
      !Object.entries(runtime.parameters).every(([key, value]) => request.parameters[key] === value) ||
      request.input.kind !== 'text' || !request.input.prompt.trim()) throw new JobError('unsupported_parameters');
  return request;
}

export function createSdxlAdmission({ validatePrompt } = {}) {
  return async ({ request }) => {
    assertSdxlRequest(request);
    if (typeof validatePrompt !== 'function') throw new JobError('policy_unavailable');
    let checked;
    try { checked = await validatePrompt(request.input.prompt); } catch { throw new JobError('policy_unavailable'); }
    if (!checked || checked.tokenizer_revision !== runtime.weights_revision || checked.policy_version !== runtime.policy_version ||
        !Array.isArray(checked.token_counts) || checked.token_counts.length !== 2 ||
        checked.token_counts.some(count => !Number.isSafeInteger(count) || count < 2) ||
        checked.token_count_including_special !== Math.max(...checked.token_counts)) throw new JobError('policy_unavailable');
    if (checked.token_counts.some(count => count > 77)) throw new JobError('prompt_too_long');
    if (checked.policy_allowed !== true) throw new JobError(checked.policy_allowed === false ? 'policy_blocked' : 'policy_unavailable');
    return { credits: 1, maxAttempts: 1, maxAttemptCostMicros: 1_000_000, timeoutSeconds: 420 };
  };
}
