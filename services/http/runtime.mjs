import { selfHosted, localOwnerEnabled } from '../providers/self-hosted.mjs';
import {createMuseumAdmission} from './museum-admission.mjs';
import {verifyMuseumCompletion,museumComponents} from '../providers/museum-output.mjs';
import { admitImageSource, resolveSourcePayload } from './image-to-image-admission.mjs';
import { createGanbreederAdmission } from './ganbreeder-admission.mjs';
import { verifyGanbreederCompletion } from '../providers/ganbreeder-output.mjs';
import { createBigganAdmission } from './biggan-admission.mjs';
import { verifyBigganCompletion } from '../providers/biggan-output.mjs';
import { createEarlyNeuralAdmission } from './early-neural-admission.mjs';
import { verifyEarlyNeuralCompletion } from '../providers/early-neural-output.mjs';
import { createTextureAdmission } from './texture-admission.mjs';
import { verifyTextureCompletion } from '../providers/texture-output.mjs';
import { createPerformanceRecorder } from '../performance/timings.mjs';
import { createSavedGenerations, removeSavedRun } from '../accounts/saved-generations.mjs';
import { readHealth } from '../../tools/operations/health.mjs';
import { maintain } from './maintenance.mjs';
import { imageValidators, privateImageResponse } from './private-image-cache.mjs';
import { createRateLimiter } from './rate-limit.mjs';
import { createDiscoAdmission, DISCO_PINS } from './disco-admission.mjs';
import { verifyDiscoCompletion } from '../providers/disco-output.mjs';
import { createMegaAdmission, MEGA_PINS } from './mega-admission.mjs';
import { createMiniAdmission, MINI_PINS } from './mini-admission.mjs';
import { verifyMiniCompletion, verifyMegaCompletion } from '../providers/mini-output.mjs';
import { createVqganAdmission, VQGAN_PINS } from './vqgan-admission.mjs';
import { verifyVqganCompletion } from '../providers/vqgan-output.mjs';
import { timingSafeEqual } from 'node:crypto';
import { prepareBetaBudget, unmetered, UNMETERED_DAILY_CREDITS, providerBillingMode } from '../jobs/budget.mjs';
import { JobStore } from '../jobs/store.mjs';
import { createPostgresDatabase } from '../jobs/postgres.mjs';
import { createSessions } from './session.mjs';
import { createRunHttp, unavailableResponse } from './runs.mjs';
import { runtimeCatalog, generationConfigured } from './catalog.mjs';
import { createSd14Admission } from './sd14-admission.mjs';
import { createModalHttpTransport } from '../providers/modal-http.mjs';
import { createSd14Dispatcher } from '../providers/dispatcher.mjs';
import { createSd14OutputStore } from '../providers/sd14-output.mjs';
import { createDeepDreamAdmission, DEEPDREAM_PINS } from './deepdream-admission.mjs';
import { verifyDeepDreamCompletion } from '../providers/deepdream-output.mjs';
import { createStyleganAdmission, STYLEGAN_PINS } from './stylegan-admission.mjs';
import { verifyStyleganCompletion } from '../providers/stylegan-output.mjs';
import { createPix2pixAdmission, PIX2PIX_PINS } from './pix2pix-admission.mjs';
import { verifyPix2pixCompletion } from '../providers/pix2pix-output.mjs';
import { createControlnetCannyAdmission } from './controlnet-canny-admission.mjs';
import { verifyControlnetCannyCompletion } from '../providers/controlnet-canny-output.mjs';
import { createDcganAdmission } from './dcgan-admission.mjs';
import { verifyDcganCompletion } from '../providers/dcgan-output.mjs';
import { createLaion400mAdmission, LAION400M_PINS } from './laion400m-admission.mjs';
import { verifyLaion400mCompletion } from '../providers/laion400m-output.mjs';
import { createSourceUploads, createSourceUploadHttp } from './source-uploads.mjs';
import { JobError } from '../jobs/store.mjs';
import { createSdxlAdmission } from './sdxl-admission.mjs';
import { verifySdxlCompletion, sdxlComponents } from '../providers/sdxl-output.mjs';

let runtime;
function configured() {
  if (runtime) return runtime;
  const { OLD_MODELS_DATABASE_URL: databaseUrl, OLD_MODELS_SESSION_SECRET: secret, OLD_MODELS_ORIGIN: origin } = process.env;
  if (!databaseUrl || !secret || !origin) return null;
  const localSingleUser = localOwnerEnabled();
  const selfHost = selfHosted();
  const relaxed = unmetered();
  providerBillingMode();
  if (!localSingleUser || !selfHost) return null;
  const sessions = createSessions({ secret, origin, localSingleUser,
    allowLocalHttp: process.env.NODE_ENV === 'development' && process.env.OLD_MODELS_ALLOW_LOCAL_HTTP === '1' });
  const db = createPostgresDatabase(databaseUrl), store = new JobStore(db, { onRemove: removeSavedRun });
  const objectStore = null;
  const rateLimit = createRateLimiter({ db, secret });
  const uploads = createSourceUploads({ db, origin });
  const uploadHandler = createSourceUploadHttp({ uploads, sessions, rateLimit });
  const outputStore = options => createSd14OutputStore({ db, origin, objectStore, ...options });
  const museumOutputs=outputStore({verifyCompletion:verifyMuseumCompletion,components:museumComponents});
  const earlyNeuralOutputs = outputStore({verifyCompletion:verifyEarlyNeuralCompletion,
    components:(job,receipt)=>[{component_id:job.request.accession_id,role:'generator',sha256:receipt.source_checkpoint_sha256},
      {component_id:job.request.runtime_id,role:'configuration',sha256:receipt.runtime_sha256}]});
  const textureOutputs = outputStore({ verifyCompletion: verifyTextureCompletion,
    components: (job, receipt) => [{component_id:'texture-runtime-v1', role:'configuration', sha256:receipt.runtime_sha256}] });
  const outputs = outputStore({});
  const sdxlOutputs = outputStore({ verifyCompletion: verifySdxlCompletion,
    components: sdxlComponents });
  const dreamOutputs = outputStore({ verifyCompletion: verifyDeepDreamCompletion,
    components: (job, receipt) => [{ component_id: receipt.network_id ?? 'bvlc-googlenet', role: 'generator', sha256: receipt.checkpoint_sha256 },
      { component_id: (receipt.network_id ?? 'bvlc-googlenet') + '-prototxt', role: 'configuration', sha256: receipt.prototxt_sha256 }] });
  const styleOutputs = outputStore({ verifyCompletion: verifyStyleganCompletion,
    components: (job, receipt) => [{ component_id: job.request.preset_id, role: 'generator', sha256: receipt.weights_sha256 }] });
  const laionOutputs = outputStore({ verifyCompletion: verifyLaion400mCompletion,
    components: [{ component_id: 'laion400m-original', role: 'generator', sha256: LAION400M_PINS.checkpoint_sha256 }] });
  const pix2pixOutputs = outputStore({ verifyCompletion: verifyPix2pixCompletion,
    components: (job, receipt) => [{ component_id: job.request.preset_id, role: 'generator', sha256: receipt.checkpoint_sha256 }] });
  const controlnetOutputs = outputStore({ verifyCompletion: verifyControlnetCannyCompletion,
    components: (job, receipt) => [
      { component_id: 'controlnet', role: 'generator', sha256: receipt.controlnet_checkpoint_sha256 },
      { component_id: 'controlnet-artifact-lock', role: 'configuration', sha256: receipt.artifact_lock_sha256 },
    ] });
  const ganbreederOutputs = outputStore({verifyCompletion:verifyGanbreederCompletion,
    components:(job,receipt)=>[{component_id:job.request.accession_id,role:'generator',sha256:receipt.checkpoint_sha256},
      {component_id:job.request.runtime_id,role:'configuration',sha256:receipt.artifact_lock_sha256}]});
  const bigganOutputs = outputStore({verifyCompletion:verifyBigganCompletion,
    components:(job,receipt)=>[{component_id:job.request.accession_id,role:'generator',sha256:receipt.checkpoint_sha256},
      {component_id:job.request.runtime_id,role:'configuration',sha256:receipt.artifact_lock_sha256}]});
  const dcganOutputs = outputStore({ verifyCompletion: verifyDcganCompletion,
    components: (job, receipt) => [{ component_id: job.request.preset_id, role: 'generator', sha256: receipt.checkpoint_sha256 }] });
  const discoOutputs = outputStore({ verifyCompletion: verifyDiscoCompletion, components: [{component_id: 'disco-original', role: 'generator', sha256: DISCO_PINS.checkpoint_sha256}] });
  const miniOutputs = outputStore({ verifyCompletion: verifyMiniCompletion, components: [{component_id: 'mini-original', role: 'generator', sha256: MINI_PINS.checkpoint_sha256}, {component_id: 'mini-decoder', role: 'decoder', sha256: MINI_PINS.decoder_sha256}] });
  const megaOutputs = outputStore({ verifyCompletion: verifyMegaCompletion, components: [{component_id: 'mega-original', role: 'generator', sha256: MEGA_PINS.checkpoint_sha256}, {component_id: 'mega-decoder', role: 'decoder', sha256: MEGA_PINS.decoder_sha256}] });
  const vqganOutputs = outputStore({ verifyCompletion: verifyVqganCompletion, components: [{component_id: 'vqgan-original', role: 'generator', sha256: VQGAN_PINS.vqgan_ckpt_sha256}] });
  const catalog = runtimeCatalog();
  const active = new Set(catalog.filter(model => model.availability === 'runnable').map(model => model.model_id));
  let dispatcher = null, admission = null;
  if (generationConfigured()) {
    const baseTransport = createModalHttpTransport({ url: process.env.OLD_MODELS_MODAL_SERVICE_URL, secret: process.env.OLD_MODELS_MODAL_SERVICE_TOKEN });
    const museumTransport=selfHost ? baseTransport : process.env.OLD_MODELS_MUSEUM_SERVICE_URL ? createModalHttpTransport({url:process.env.OLD_MODELS_MUSEUM_SERVICE_URL,secret:process.env.OLD_MODELS_MODAL_SERVICE_TOKEN}) : null;
    const transport = { ...baseTransport, async spawn(payload) {
      if(museumTransport && ['aligndraw','attngan-coco'].includes(payload.modelId))return museumTransport.spawn(payload);
      return baseTransport.spawn(await resolveSourcePayload(db, uploads, payload));
    } };
    const adapters = {
      ...(museumTransport ? Object.fromEntries(['aligndraw','attngan-coco'].map(id=>[id,{admit:createMuseumAdmission(),prepare:museumOutputs.prepare}])) : {}),
      'draw':{admit:createEarlyNeuralAdmission(),prepare:earlyNeuralOutputs.prepare},
      'original-vae':{admit:createEarlyNeuralAdmission(),prepare:earlyNeuralOutputs.prepare},
      'efros-leung': {admit:createTextureAdmission({getSource:uploads.getOwned}),prepare:textureOutputs.prepare},
      'image-quilting': {admit:createTextureAdmission({getSource:uploads.getOwned}),prepare:textureOutputs.prepare},
      'vqgan-clip': { admit: createVqganAdmission({ validatePrompt: prompt => transport.validatePrompt(prompt, 'vqgan-clip') }), prepare: vqganOutputs.prepare },
      'dalle-mini': { admit: createMiniAdmission({ validatePrompt: prompt => transport.validatePrompt(prompt, 'dalle-mini') }), prepare: miniOutputs.prepare },
      'dalle-mega': { admit: createMegaAdmission({ validatePrompt: prompt => transport.validatePrompt(prompt, 'dalle-mega') }), prepare: megaOutputs.prepare },
      'disco-diffusion': { admit: createDiscoAdmission({ validatePrompt: prompt => transport.validatePrompt(prompt, 'disco-diffusion') }), prepare: discoOutputs.prepare },
      'sd-1-4': { admit: createSd14Admission({ validatePrompt: transport.validatePrompt }), prepare: outputs.prepare },
      ...(active.has('sdxl') ? { sdxl: {
        admit: createSdxlAdmission({ validatePrompt: prompt => transport.validatePrompt(prompt, 'sdxl') }), prepare: sdxlOutputs.prepare,
      } } : {}),
      deepdream: { admit: createDeepDreamAdmission({ getSource: uploads.getOwned }), prepare: dreamOutputs.prepare },
      pix2pix: { admit: createPix2pixAdmission({ getSource: uploads.getOwned }), prepare: pix2pixOutputs.prepare },
      stylegan: { admit: createStyleganAdmission(), prepare: styleOutputs.prepare },
      ...(active.has('ganbreeder') ? {ganbreeder:{admit:createGanbreederAdmission(),prepare:ganbreederOutputs.prepare}} : {}),
      ...(active.has('biggan') ? {biggan:{admit:createBigganAdmission(),prepare:bigganOutputs.prepare}} : {}),
      ...(active.has('dcgan') ? { dcgan: { admit: createDcganAdmission(), prepare: dcganOutputs.prepare } } : {}),
      laion400m: { admit: createLaion400mAdmission({ validatePrompt: prompt => transport.validatePrompt(prompt, 'laion400m') }), prepare: laionOutputs.prepare },
    };
    if (active.has('controlnet')) {
      adapters['controlnet'] = { admit: createControlnetCannyAdmission({ getSource: uploads.getOwned, validatePrompt: prompt => transport.validatePrompt(prompt, selfHost ? 'controlnet' : 'sd-1-4') }), prepare: controlnetOutputs.prepare };
    }
    for (const id of Object.keys(adapters)) if (!active.has(id)) delete adapters[id];
    admission = async context => {
      const adapter = adapters[context.request.model_id];
      if (!adapter) throw new JobError('model_unavailable');
      await admitImageSource(context, uploads.getOwned);
      return adapter.admit(context);
    };
    const acceptOutput = (job, value) => {
      const adapter = adapters[job.request.model_id];
      if (!adapter) throw new JobError('worker_failed');
      return adapter.prepare(job, value);
    };
    const makeDispatcher = (modelIds, lane = 'global') => createSd14Dispatcher({ database: db, store, transport, modelIds, acceptOutput, lane, recordPerformance: createPerformanceRecorder(db) });
    if (active.size && process.env.OLD_MODELS_DISPATCH_LANES === '1') {
      const cpuModels = new Set(['deepdream','ganbreeder','biggan','dcgan','pix2pix','efros-leung','image-quilting','draw','original-vae','aligndraw','attngan-coco']);
      const lanes = ['cpu','gpu'].flatMap(lane => {
        const ids = Object.keys(adapters).filter(id => cpuModels.has(id) === (lane === 'cpu'));
        return ids.length ? [makeDispatcher(ids, lane)] : [];
      });
      dispatcher = { tick: async () => {
        const results = await Promise.allSettled(lanes.map(async lane => {
          const result = await lane.tick();
          // Hand off to the next queued job immediately after freeing this lane.
          if (['completed','failed','rejected','expired'].includes(result?.state)) await lane.tick();
          return result;
        }));
        if (results.some(result => result.status === 'rejected')) throw new Error('Dispatch lane incomplete');
        return results.map(result => result.value);
      } };
    } else if (active.size) dispatcher = makeDispatcher(Object.keys(adapters));
  }
  const handler = createRunHttp({ store, sessions, origin, catalog, prepareBudget: () => prepareBetaBudget(db), admission, rateLimit,
    dailyCredits: relaxed ? UNMETERED_DAILY_CREDITS : 25 });
  return runtime = { db, store, sessions, outputs, uploads, uploadHandler, dispatcher, handler,
    autoSave: () => createSavedGenerations({ db, objectStore }).autoSave() };
}
const RECONCILE_POLL_COOLDOWN_MS = 15_000;
let lastPollReconcileAt = 0;

/** @param {Request} request @param {string} operation @param {string|null} runId */
export async function dispatch(request, operation, runId = null) {
  let service;
  try { service = configured(); } catch { return unavailableResponse(); }
  if (!service) return unavailableResponse();
  // Authenticate/authorize first. A public GET must not become an unauthenticated dispatch trigger.
  let response = await service.handler(request, operation, runId);
  if (response.ok && operation !== 'session' && service.dispatcher) {
    try {
      const now = Date.now();
      const shouldReconcile = operation !== 'get' || now - lastPollReconcileAt >= RECONCILE_POLL_COOLDOWN_MS;
      if (shouldReconcile) lastPollReconcileAt = now;
      const result = await maintain(service, {
        reconcile: shouldReconcile,
        autoSave: operation === 'get' ? 'on_complete' : true,
      });
      if (operation === 'get' && result.changed) response = await service.handler(request, operation, runId);
    } catch { /* Persisted job remains visible; scheduled reconciliation can resume it. */ }
  }
  return response;
}
export async function dispatchInternal(request) {
  const expected = process.env.OLD_MODELS_DISPATCH_SECRET;
  const supplied = request.headers.get('authorization')?.replace(/^Bearer /, '');
  if (!expected || !supplied || Buffer.byteLength(supplied) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return new Response(null, { status: 404 });
  try {
    const service = configured(); if (!service) return unavailableResponse();
    await maintain(service, { scheduled: true }); return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return unavailableResponse(); }
}
export async function artifactResponse(request, runId, artifactId) {
  try {
    const service = configured(); if (!service) return unavailableResponse();
    const session = service.sessions.authenticate(request);
    const artifact = await service.outputs.getOwned(runId, session.principalId, artifactId, imageValidators(request.headers.get('if-none-match')));
    if (!artifact) return new Response(null, { status: 404 });
    return privateImageResponse(artifact, `oldmodels-${artifactId}.png`);
  } catch { return new Response(null, { status: 404 }); }
}

export async function sourceImageResponse(request) {
  try {
    const service = configured();
    if (!service) return unavailableResponse();
    return await service.uploadHandler(request);
  } catch { return unavailableResponse(); }
}

/** Private operator diagnostics. Never expose metrics or identifiers to visitors. */
export async function healthInternal(request) {
  const expected = process.env.OLD_MODELS_DISPATCH_SECRET;
  const supplied = request.headers.get('authorization')?.replace(/^Bearer /, '');
  if (!expected || !supplied || Buffer.byteLength(supplied) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return new Response(null, { status: 404 });
  try {
    const service = configured();
    if (!service) return unavailableResponse();
    const report = await readHealth(service.db);
    return Response.json(report, { status: report.status === 'healthy' ? 200 : 503,
      headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return Response.json({ status: 'unknown' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
  }
}
