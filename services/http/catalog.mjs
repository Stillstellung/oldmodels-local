import { selfHosted } from '../providers/self-hosted.mjs';
import { matchesPinnedGpu, modelExpectations, pinnedGpu } from '../providers/runtime-profile.mjs';
import {museumModels} from './museum-admission.mjs';
import { ganbreederModel } from './ganbreeder-admission.mjs';
import { bigganModel } from './biggan-admission.mjs';
import { earlyNeuralModels } from './early-neural-admission.mjs';
import { textureModels } from './texture-admission.mjs';
import { megaModel } from './mega-admission.mjs';
import { miniModel } from './mini-admission.mjs';
import { vqganModel } from './vqgan-admission.mjs';
import { discoModel } from './disco-admission.mjs';
import models from '../../config/models.json' with { type: 'json' };
import { sd14Model } from './sd14-admission.mjs';
import { deepdreamModel } from './deepdream-admission.mjs';
import { pix2pixModel } from './pix2pix-admission.mjs';
import { laion400mModel } from './laion400m-admission.mjs';
import { styleganModel } from './stylegan-admission.mjs';
import { controlnetCannyModel } from './controlnet-canny-admission.mjs';
import { dcganModel } from './dcgan-admission.mjs';
import { sdxlModel } from './sdxl-admission.mjs';

export function generationConfigured(env = process.env) {
  return env.OLD_MODELS_GENERATION_ENABLED === '1' && ['OLD_MODELS_DATABASE_URL', 'OLD_MODELS_SESSION_SECRET',
    'OLD_MODELS_ORIGIN', 'OLD_MODELS_MODAL_SERVICE_URL', 'OLD_MODELS_MODAL_SERVICE_TOKEN', 'OLD_MODELS_DISPATCH_SECRET'].every(key => !!env[key]);
}
export function deployedModels(env = process.env) {
  const configured = (env.OLD_MODELS_ENABLED_MODELS ?? '').split(',').map(id => id.trim()).filter(Boolean);
  return configured.length || selfHosted(env) ? new Set(configured) : null;
}

export function runtimeCatalog(env = process.env) {
  const configured = generationConfigured(env);
  const local = selfHosted(env);
  if (!configured && !local) return models.slice();
  const selected = deployedModels(env);
  const candidates = [...earlyNeuralModels, ...textureModels, sd14Model, deepdreamModel, vqganModel, miniModel,
    ...(local || env.OLD_MODELS_MUSEUM_SERVICE_URL ? museumModels : []),
    ...(local || env.OLD_MODELS_SDXL_ENABLED === '1' ? [sdxlModel] : []),
    ...(local || env.OLD_MODELS_GANBREEDER_ENABLED === '1' ? [ganbreederModel] : []),
    ...(local || env.OLD_MODELS_BIGGAN_ENABLED === '1' ? [bigganModel] : []),
    ...(local || env.OLD_MODELS_DCGAN_ENABLED === '1' ? [dcganModel] : []),
    ...(local || env.OLD_MODELS_MEGA_ENABLED === '1' ? [megaModel] : []),
    styleganModel, laion400mModel, pix2pixModel, discoModel,
    ...(local || env.OLD_MODELS_CONTROLNET_ENABLED === '1' ? [controlnetCannyModel] : [])];
  const catalog = new Map(models.map(model => [model.model_id, model]));
  for (const model of candidates) {
    const id = model.model_id;
    const profile = local ? modelExpectations(id, env) : null;
    const deployed = configured && (!selected || selected.has(id));
    const declared = env.OLD_MODELS_EXPECTED_GPU?.trim();
    const fixedGpu = local && !profile && pinnedGpu[id];
    const requirement = fixedGpu && !matchesPinnedGpu(id, declared) ? 'Requires an NVIDIA ' + fixedGpu + ' GPU.'
      : local && (profile || id === 'controlnet') && !declared ? 'Requires a declared GPU.' : null;
    const active = profile ? { ...model, runtime_id: profile.runtime_id,
      summary: (pinnedGpu[id] ? 'Experimental local GPU port. ' : '') + model.summary.replace(/on an? (?:T4|L4)/, 'on the local GPU') } : model;
    catalog.set(id, deployed && !requirement ? active : {
      ...model, availability: 'documentation-only', availability_reason: deployed ? requirement : 'Not deployed on this instance.',
      accession_id: null, runtime_id: null, fidelity: null, prompt_limits: null,
      wait_estimate_seconds: null, presets: [], source_images: [],
    });
  }
  return [...catalog.values()];
}
