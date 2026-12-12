import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import domainManifest from '../../public/sources/stylegan/domains.json' with {type:'json'};
import { JobError } from '../jobs/store.mjs';
import { modelExpectations } from '../providers/runtime-profile.mjs';

export const STYLEGAN_PINS = Object.freeze({
  code_revision: '1e0d5c781384ef12b50ef20a62fee5d78b38e88f',
  weights_sha256: 'f277a43711447812d809b2fdd7748b945cfd7bdcd391d66e557a68d590309aab',
  base_image_digest: 'sha256:7ad742cbb2c77a40d0996ec08345dff54fe25f39428486e5f41c69db04b6d17b',
});
export const POLICY_VERSION = 'stylegan-seed-only-v1';
export const CONTROLS_POLICY_VERSION = 'stylegan-controls-v2';
export const CONTROLS_PRESET_ID = 'ffhq-1024-controls-v2';
export const STYLEGAN_DOMAINS = Object.freeze(domainManifest.domains);
export const DOMAIN_POLICY_VERSION = 'stylegan-domains-v3';
export const styleganLegacyModel = assertValid('model', {
  contract_version: '0.1.0', model_id: 'stylegan', name: 'StyleGAN', project_year: 2018,
  checkpoint_date: null,
  summary: 'Original NVIDIA FFHQ weights and TensorFlow generator. Explore variation, style mixing, blending and seeded fine-detail noise in a recovered TF1 environment.',
  availability: 'runnable', availability_reason: null,
  accession_id: 'stylegan-ffhq-original-f277a437', runtime_id: 'stylegan-tf115-t4-v1', fidelity: 'reconstruction',
  sources: ['https://github.com/NVlabs/stylegan'], prompt_limits: null,
  wait_estimate_seconds: null, input_kind: 'latent', source_images: [],
  presets: [{ preset_id: CONTROLS_PRESET_ID, label: 'FFHQ · original style controls', credit_cost: 1,
    parameters: {model_id: 'stylegan', width: 1024, height: 1024, image_count: 1, truncation_psi: 0.7, truncation_cutoff: 8, randomize_noise: false, mode: 'single', secondary_seed: 7, mix_scale: 'middle', blend_amount: 0.5, noise_seed: null} }, { preset_id: 'ffhq-1024-seeded-fixed-noise-v1', label: 'FFHQ · fixed noise', credit_cost: 1,
    parameters: { model_id: 'stylegan', width: 1024, height: 1024, image_count: 1,
      truncation_psi: 0.7, truncation_cutoff: 8, randomize_noise: false } }],
});

export const styleganModel = assertValid('model', {
  ...styleganLegacyModel, accession_id:'stylegan-historical-domains-v3',
  runtime_id: modelExpectations('stylegan')?.runtime_id ?? 'stylegan-tf115-domains-v3',
  summary:'Original NVIDIA StyleGAN checkpoints for faces, cats, bedrooms and cars, with variation, style mixing, blending and fine-detail noise.',
  presets:[...styleganLegacyModel.presets, ...STYLEGAN_DOMAINS.map(domain => ({
    preset_id:domain.preset_id, label:domain.domain[0].toUpperCase()+domain.domain.slice(1), credit_cost:1,
    parameters:{...styleganLegacyModel.presets[0].parameters, domain:domain.domain, width:domain.width, height:domain.height},
  }))],
});

export function assertStyleganRequest(request) {
  const checked = checkRunRequest(request, request.accession_id === styleganLegacyModel.accession_id ? styleganLegacyModel : styleganModel);
  if (!checked.valid) throw new JobError(checked.code);
  const expected = styleganModel.presets.find(preset => preset.preset_id === request.preset_id).parameters;
  const adjustable = (request.preset_id === CONTROLS_PRESET_ID || STYLEGAN_DOMAINS.some(domain => domain.preset_id === request.preset_id)) ? new Set(['mode', 'secondary_seed', 'mix_scale', 'blend_amount', 'truncation_psi', 'noise_seed']) : new Set();
  if (Object.keys(request.parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => adjustable.has(key) || request.parameters[key] === value) ||
      Object.keys(request.input).length !== 1 || request.input.kind !== 'latent') throw new JobError('unsupported_parameters');
  return request;
}

/** This policy admits bounded original latent/style controls into the fixed FFHQ generator.
 * It does not accept prompt text, uploaded faces or custom weights.
 * It is not a claim that a separate image moderation model ran.
 */
export function createStyleganAdmission() {
  return async ({ request }) => {
    assertStyleganRequest(request);
    // Conservative upper bound, not measured provider billing.
    return { credits: 1, maxAttempts: 1, maxAttemptCostMicros: 250_000, timeoutSeconds: 180 };
  };
}
