import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';
import { isDeepDreamUpload } from './deepdream-admission.mjs';
import { verifySd14Png } from '../providers/sd14-output.mjs';
import sharp from 'sharp';
import palette from '../../public/sources/pix2pix/palette.json' with { type: 'json' };

export const PIX2PIX_PINS = Object.freeze({
  code_revision: '2a7afba2895d52556dd5dfe07e8555ef657ced6f',
  network_code_sha256: '2bfcb7adb19f7b7ff6fd8dd76e313200acf000e96784b920658a62e1a11fc04f',
  checkpoint_sha256: 'f0f0d1cc1400b5d38f1f712ded5e90e438ffe03ceb6289374ec2dcfa146e05a6',
  checkpoint_bytes: 217704720,
});
export const PIX2PIX_POLICY_VERSION = 'pix2pix-fixed-source-v1';
export const PIX2PIX_UPLOAD_POLICY = 'pix2pix-drawn-labels-v1';
export const PIX2PIX_EDGE_POLICY = 'pix2pix-private-edges-v1';
export const PIX2PIX_EDGE_PRESETS = Object.freeze(['edges2cats-256-v1', 'edges2shoes-256-v1', 'edges2handbags-256-v1']);
export const POLICY_VERSION = PIX2PIX_POLICY_VERSION;
export const PIX2PIX_SOURCE = Object.freeze({
  source_image_id: 'pix2pix-facades-testb-1',
  sha256: 'bb008b2e9d1a9a57e47be87512a693b100d6167c8d054dd6a64b31f1e999f55d',
  label: 'Facade labels',
  rights_note: 'CMP Facades, Tyleček & Šára; Berkeley pix2pix preparation, CC BY-SA. Right label half of test/1.jpg.',
  thumbnail_url: 'https://oldmodels-prototype.vercel.app/sources/pix2pix/pix2pix-facades-testb-1.png',
});

export const pix2pixLegacyModel = assertValid('model', {
  contract_version: '0.1.0', model_id: 'pix2pix', name: 'pix2pix', project_year: 2016,
  checkpoint_date: null,
  summary: 'Recovered label-to-photo weights in the author PyTorch port. Draw or edit facade labels to control the building; the same layout produces a deterministic result.',
  availability: 'runnable', availability_reason: null,
  accession_id: 'pix2pix-facades-f0f0d1cc', runtime_id: 'pix2pix-torch28-cpu-v1', fidelity: 'reconstruction',
  sources: ['https://github.com/junyanz/pytorch-CycleGAN-and-pix2pix'],
  prompt_limits: null, wait_estimate_seconds: null, input_kind: 'image', source_images: [PIX2PIX_SOURCE],
  presets: [{ preset_id: 'facades-label2photo-256-eval-v1', label: 'Facade labels → photo · evaluation mode', credit_cost: 1,
    parameters: { model_id: 'pix2pix', width: 256, height: 256, image_count: 1, direction: 'BtoA', eval_mode: true } }],
});

export const pix2pixModel = assertValid('model', {
  ...pix2pixLegacyModel,
  accession_id: 'pix2pix-historical-modes-v2', runtime_id: 'pix2pix-cpu-modes-v2',
  summary: 'Historical pix2pix checkpoints for buildings, cats, shoes and handbags. Paint a building layout or draw an outline to guide the selected model.',
  presets: [...pix2pixLegacyModel.presets, ...PIX2PIX_EDGE_PRESETS.map((preset_id, index) => ({
    preset_id, label: ['Cats', 'Shoes', 'Handbags'][index], credit_cost: 1,
    parameters: {model_id: 'pix2pix', width: 256, height: 256, image_count: 1, direction: 'AtoB'},
  }))],
});
export const isPix2pixEdgeRequest = request => PIX2PIX_EDGE_PRESETS.includes(request.preset_id);

export function assertPix2pixRequest(request) {
  const checked = checkRunRequest(request, request.accession_id === pix2pixLegacyModel.accession_id ? pix2pixLegacyModel : pix2pixModel);
  if (!checked.valid) throw new JobError(checked.code);
  const edge = isPix2pixEdgeRequest(request);
  const expected = pix2pixModel.presets.find(preset => preset.preset_id === request.preset_id).parameters;
  if (Object.keys(request.parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => request.parameters[key] === value) ||
      request.input.kind !== 'image' || (edge && !isDeepDreamUpload(request.input.source_image_id)) || (!isDeepDreamUpload(request.input.source_image_id) && request.input.source_image_id !== PIX2PIX_SOURCE.source_image_id) ||
      !Object.keys(request.input).every(key => ['kind', 'source_image_id', 'source_image_sha256'].includes(key)) ||
      (isDeepDreamUpload(request.input.source_image_id) ? !/^[a-f0-9]{64}$/.test(request.input.source_image_sha256 ?? '') : request.input.source_image_sha256 !== undefined && request.input.source_image_sha256 !== PIX2PIX_SOURCE.sha256)) {
    throw new JobError('unsupported_parameters');
  }
  return request;
}

/** Private drawn inputs are restricted to the historical facade editor palette. */
export function createPix2pixAdmission({ getSource } = {}) {
  return async ({ request, principalId }) => {
    assertPix2pixRequest(request);
    if (isDeepDreamUpload(request.input.source_image_id)) {
      if (typeof getSource !== 'function') throw new JobError('policy_unavailable');
      if (typeof principalId !== 'string' || !principalId) throw new JobError('not_found');
      const source = await getSource(request.input.source_image_id, principalId, request.input.source_image_sha256);
      if (!source || source.sha256 !== request.input.source_image_sha256 || source.source_image_id !== request.input.source_image_id || source.width !== 512 || source.height !== 512 ||
          source.media_type !== 'image/png' || !(source.bytes instanceof Uint8Array) || source.bytes.length > 1024 * 1024 || source.bytes[25] !== 2) throw new JobError('not_found');
      try {
        if (verifySd14Png(source.bytes).sha256 !== source.sha256) throw new Error('Changed source');
        const pixels = await sharp(source.bytes, { limitInputPixels: 512 * 512 }).raw().toBuffer();
        const allowed = new Set(palette.colors.map(({ rgb }) => (rgb[0] << 16) | (rgb[1] << 8) | rgb[2]));
        for (let i = 0; i < pixels.length; i += 3) {
          if (isPix2pixEdgeRequest(request)) {
            if (pixels[i] !== pixels[i+1] || pixels[i] !== pixels[i+2]) throw new Error('Expected grayscale drawing');
          } else if (!allowed.has((pixels[i] << 16) | (pixels[i+1] << 8) | pixels[i+2])) throw new Error('Not a facade label map');
        }
      } catch { throw new JobError('unsupported_parameters'); }
    }
    return { credits: 1, maxAttempts: 1, maxAttemptCostMicros: 50_000, timeoutSeconds: 120 };
  };
}
