import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';

export const DCGAN_PINS = Object.freeze({
  checkpoint_url: 'https://github.com/soumith/lfs/raw/296780f3fa9a6426489d3a2380054190eb8020ae/dcgan.torch/bedrooms_4_net_G.t7',
  checkpoint_sha256: 'b1950fd39a6a9f311e25072a742e8e04a3fe3ad478e510d749afdcc23db23419',
  checkpoint_bytes: 14328096,
  source_revision: '296780f3fa9a6426489d3a2380054190eb8020ae',
  artifact_lock_sha256: '6534a97571dae07f3c9c6c65427c8fd5a881503f40a1ff0e2b53aebf92ff2c25',
});
export const DCGAN_POLICY_VERSION = 'dcgan-bedroom-v1';
export const DCGAN_PRESET_ID = 'dcgan-bedroom-64-v1';
export const dcganModel = assertValid('model', {
  contract_version: '0.1.0', model_id: 'dcgan', name: 'DCGAN · LSUN bedrooms', project_year: 2015,
  checkpoint_date: null,
  summary: 'Historical DCGAN LSUN bedroom generator, served as one bounded 64px CPU sample.',
  availability: 'runnable', availability_reason: null,
  accession_id: 'dcgan-lsun-bedroom-64', runtime_id: 'dcgan-pytorch-cpu-v1', fidelity: 'reconstruction',
  sources: ['https://arxiv.org/abs/1511.06434', 'https://github.com/Newmu/dcgan_code', 'https://github.com/soumith/dcgan.torch'],
  prompt_limits: null, wait_estimate_seconds: null, input_kind: 'latent', source_images: [],
  presets: [{ preset_id: DCGAN_PRESET_ID, label: 'LSUN bedrooms · 64px seeded sample', credit_cost: 1,
    parameters: { model_id: 'dcgan', width: 64, height: 64, image_count: 1 } }],
});

export function assertDcganRequest(request) {
  const checked = checkRunRequest(request, dcganModel);
  if (!checked.valid) throw new JobError(checked.code);
  const expected = dcganModel.presets[0].parameters;
  if (request.preset_id !== DCGAN_PRESET_ID ||
      Object.keys(request.parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => request.parameters[key] === value) ||
      Object.keys(request.input).length !== 1 || request.input.kind !== 'latent') {
    throw new JobError('unsupported_parameters');
  }
  return request;
}

export function createDcganAdmission() {
  return async ({ request }) => {
    assertDcganRequest(request);
    return { credits: 1, maxAttempts: 1, maxAttemptCostMicros: 100_000, timeoutSeconds: 120 };
  };
}
