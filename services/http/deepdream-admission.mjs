import networkManifest from '../../public/sources/deepdream/networks.json' with {type:'json'};
import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';
import { verifyModelPng } from '../providers/sd14-output.mjs';

export const POLICY_VERSION = 'fixed-source-only-v1';
export const UPLOAD_POLICY_VERSION = 'uploaded-image-v1';
export const UPLOAD_INPUT_VALIDATION = 'private upload; SHA-256 verified; 512x512 RGB PNG; at most 1 MiB';
export const deepdreamInputValidation = size => `private upload; SHA-256 verified; ${size}x${size} RGB PNG; at most ${size === 1024 ? 4 : 1} MiB`;
export const isDeepDreamUpload = sourceId => typeof sourceId === 'string' &&
  /^upload-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sourceId) && !sourceId.includes('\n');
export const DEEPDREAM_PINS = Object.freeze({
  notebook_revision: 'bbc2ddf9e7632cc3f4d3e70211e85ae7169f366f',
  checkpoint_sha1: '405fc5acd08a3bb12de8ee5e23a96bec22f08204',
  checkpoint_sha256: '6f7101e3a2183738a7125a0c5021ba82a1feb4228c5ca0924d991b6daf6f6fad',
  checkpoint_bytes: 53533754,
  prototxt_git_blob: '50b54a9f3c17a38bb399b818e9b4acd3d95c19c6',
  prototxt_sha256: 'fa36cd4112a3240a29600a5aa35333f31bec33daa1a6085b0af308a9f50f0c50',
  notebook_git_blob: '39b50372ffae97cc77f76a355f087debe9be40fb',
  notebook_sha256: '96c829d1e7d231850504c4cae3fd4d34c35cecc86fd626c00344834bedfb88f7',
});
export const DEEPDREAM_SOURCES = Object.freeze({
  'deepdream-src-sky-01': { label: 'Clouds', sha256: '34d7228badd5f8749f5609a18a610c5bb4a9e456cd3564c1636ffc3538ff7260',
    rights_note: 'Aammell / Wikimedia Commons, CC0 1.0. Center crop and resize.' },
  'deepdream-src-foliage-01': { label: 'Blossoms', sha256: '76a6651277b4e0112aebf6df3f70ddbfcdad68f8222de15d22dd0605a266bf1b',
    rights_note: 'Syced / Wikimedia Commons, CC0 1.0. Center crop and resize.' },
});
export const DEEPDREAM_CONTROLS_PRESET = 'deepdream-controls-v2';
export const DEEPDREAM_CONTROLS_POLICY = 'deepdream-upload-controls-v2';
export const DEEPDREAM_NETWORKS = Object.freeze(networkManifest.networks);
export const deepdreamLegacyModel = assertValid('model', {
  contract_version: '0.1.0', model_id: 'deepdream', name: 'DeepDream', project_year: 2015,
  checkpoint_date: null, summary: 'Original Google DeepDream algorithm and BVLC ImageNet GoogLeNet, reconstructed with CPU Caffe.',
  availability: 'runnable', availability_reason: null, accession_id: 'deepdream-bvlc-6f7101e3',
  runtime_id: 'deepdream-caffe-cpu-v1', fidelity: 'reconstruction', sources: ['https://github.com/google/deepdream'],
  prompt_limits: null, wait_estimate_seconds: null, input_kind: 'image',
  presets: [{ preset_id: 'deepdream-l2-4x10', label: 'Original L2 · four octaves', credit_cost: 1,
    parameters: { model_id: 'deepdream', width: 512, height: 512, image_count: 1, iterations_per_octave: 10, octaves: 4 } }],
  source_images: Object.entries(DEEPDREAM_SOURCES).map(([source_image_id, source]) => ({ source_image_id, ...source,
    thumbnail_url: `https://oldmodels-prototype.vercel.app/sources/deepdream/${source_image_id}.jpg` })),
});

export const deepdreamModel = assertValid('model', {
  ...deepdreamLegacyModel, accession_id:'deepdream-historical-networks-v2', runtime_id:'deepdream-caffe-cpu-v2',
  summary:'Caffe DeepDream with ImageNet and Places scene networks. Upload an image and adjust network, target layer, strength and detail scales.',
  presets:[{preset_id:DEEPDREAM_CONTROLS_PRESET,label:'DeepDream network and detail controls',credit_cost:1,parameters:networkManifest.default_parameters},...deepdreamLegacyModel.presets],
});

export function assertDeepDreamRequest(request) {
  const checked = checkRunRequest(request, request.accession_id === deepdreamLegacyModel.accession_id ? deepdreamLegacyModel : deepdreamModel);
  if (!checked.valid) throw new JobError(checked.code);
  const controlled = request.preset_id === DEEPDREAM_CONTROLS_PRESET;
  const expected = deepdreamModel.presets.find(preset => preset.preset_id === request.preset_id).parameters;
  const adjustable = new Set(controlled ? ['width','height','network_id','end_layer','iterations_per_octave','octaves','octave_scale','step_size','jitter'] : []);
  if (Object.keys(request.parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => adjustable.has(key) || request.parameters[key] === value)) throw new JobError('unsupported_parameters');
  if (controlled && (!isDeepDreamUpload(request.input.source_image_id) || !DEEPDREAM_NETWORKS.find(network => network.network_id === request.parameters.network_id)?.layers.includes(request.parameters.end_layer))) throw new JobError('unsupported_parameters');
  if (controlled) {
    const network = DEEPDREAM_NETWORKS.find(item => item.network_id === request.parameters.network_id);
    if (!(network.supported_sizes ?? [512,1024]).includes(request.parameters.width) ||
        request.parameters.iterations_per_octave > (network.max_iterations ?? 20) ||
        request.parameters.octaves > (network.max_octaves ?? 4)) throw new JobError('unsupported_parameters');
  }
  const source = DEEPDREAM_SOURCES[request.input.source_image_id];
  const sha = request.input.source_image_sha256;
  if (source && Object.hasOwn(DEEPDREAM_SOURCES, request.input.source_image_id)) {
    if (sha !== undefined && sha !== source.sha256) throw new JobError('unsupported_parameters');
  } else if (!isDeepDreamUpload(request.input.source_image_id) || typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha) || sha.includes('\n')) {
    throw new JobError('unsupported_parameters');
  }
  return request;
}

/** Authoritative upload ownership is checked before reservation. Curated bytes
 * remain pinned. Neither input policy claims that a safety classifier ran.
 */
export function createDeepDreamAdmission({ getSource } = {}) {
  return async ({ request, principalId }) => {
    assertDeepDreamRequest(request);
    if (isDeepDreamUpload(request.input.source_image_id)) {
      if (typeof getSource !== 'function') throw new JobError('policy_unavailable');
      if (typeof principalId !== 'string' || !principalId) throw new JobError('not_found');
      let source;
      try { source = await getSource(request.input.source_image_id, principalId, request.input.source_image_sha256); }
      catch { throw new JobError('policy_unavailable'); }
      if (!source || source.source_image_id !== request.input.source_image_id || source.sha256 !== request.input.source_image_sha256 ||
          source.width !== request.parameters.width || source.height !== request.parameters.height || source.media_type !== 'image/png' ||
          !(source.bytes instanceof Uint8Array) || source.bytes.length > (request.parameters.width === 1024 ? 4 : 1) * 1024 * 1024 || source.bytes.length !== source.byte_size ||
          source.bytes[25] !== 2) throw new JobError('not_found');
      try {
        if (verifyModelPng(source.bytes, {width:request.parameters.width,height:request.parameters.height}).sha256 !== request.input.source_image_sha256) throw new Error('Source changed');
      } catch { throw new JobError('not_found'); }
    }
    // Larger images and VGG need the longer bounded CPU window.
    // This reservation is not a measured provider charge.
    const extended = request.parameters.width === 1024 || request.parameters.network_id?.startsWith('imagenet-vgg');
    return { credits: 1, maxAttempts: 1, maxAttemptCostMicros: 100_000, timeoutSeconds: extended ? 300 : request.preset_id === DEEPDREAM_CONTROLS_PRESET ? 150 : 120 };
  };
}
