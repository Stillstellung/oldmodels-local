'use client';
import { useGenerationAccess } from '../accounts/GenerationAccess';

import { matchingTiming, type Timing } from './wait-estimate';
import { appUrl } from '../../lib/app-path';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ApiError, createHttpClient, type Model, type Run, type RunRequest } from '../../lib/client';
import { createSessionBootstrap } from '../../lib/session-bootstrap';
import { subscribeAccountSessionChanged } from '../../lib/account-session-events';
import { createRunPoller } from '../../lib/run-poller';
import { StyleganControls, DEFAULT_STYLEGAN_SETTINGS, styleganParameterOverrides } from '../stylegan/StyleganControls';
import styleganDomains from '../../../public/sources/stylegan/domains.json';
import { DeepdreamControls, DEFAULT_DEEPDREAM_SETTINGS, deepdreamParameterOverrides } from '../deepdream/DeepdreamControls';
import styles from './timeline.module.css';
import { GanbreederControls, GenomeLabels } from '../ganbreeder/GanbreederControls';
import { addParent, removeParent, MAX_PARENTS, breed, breedingReady, DEFAULT_BREEDING, editImageClasses } from '../ganbreeder/genetics';
import { BrowserDigitRunner } from '../early-neural/BrowserDigitRunner';
import { BigganControls, DEFAULT_BIGGAN_SETTINGS, bigganParameterOverrides } from '../biggan/BigganControls';
import { SaveImage } from './SaveImage';
import type { SavedRecipe } from '../accounts/saved-recipe';
import imageProfiles from '../../../config/image-to-image.json';
import { SourceUploadControls, type UploadedSourceImage } from '../generation/SourceUploadControls';
import { SaveToAccount } from '../accounts/SaveToAccount';

const TERMINAL = new Set<Run['status']>(['succeeded', 'rejected', 'failed', 'cancelled', 'expired']);
const STATUS: Record<Run['status'], string> = {
  validating: 'Checking your request…', queued: 'Queued for generation…', starting: 'Loading the original model. The first run can take a few minutes…',
  running: 'Generating your image…', reviewing: 'Preparing your result…', succeeded: 'Your image is ready.',
  rejected: 'This request could not be accepted.', failed: 'Generation did not finish.', cancelled: 'Run cancelled.', expired: 'This run has expired.',
};
type Submission = { request: RunRequest; key: string };
type Services = { session: ReturnType<typeof createSessionBootstrap>; client: ReturnType<typeof createHttpClient>; poller: ReturnType<typeof createRunPoller>; controller: AbortController; epoch: number; pending: boolean };
const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';
const STYLEGAN_CHOICES = [
  { presetId: 'ffhq-1024-controls-v2', label: 'Faces', subject: 'face' as const },
  ...(['cats', 'bedrooms', 'cars'] as const).map(domain => ({ presetId: styleganDomains.domains.find(item => item.domain === domain)!.preset_id, label: domain[0].toUpperCase() + domain.slice(1), subject: domain.slice(0, -1) as 'cat' | 'bedroom' | 'car' })),
];

function GenerationWait({ run, paused, reconnecting, outputSize, networkId }: { run: Run; paused: boolean; reconnecting: boolean; outputSize?: 512 | 1024; networkId?: string }) {
  const deepdream = run.model_id === 'dcgan' || run.model_id === 'deepdream' || run.model_id === 'stylegan' || run.model_id === 'pix2pix';
  const estimate = run.model_id === 'deepdream' && (outputSize === 1024 || networkId?.startsWith('imagenet-vgg')) ? '1–4 minutes' : run.model_id === 'dalle-mega' ? '4–5 minutes' : deepdream ? '30–60 seconds' : '1–2 minutes';
  const [timing, setTiming] = useState<Timing | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setTiming(null);
    // Resolution is not part of the aggregate key yet; do not mix DeepDream sizes.
    if (run.model_id === 'deepdream') return () => controller.abort();
    void fetch(appUrl('/api/timings'), {credentials:'omit', signal:controller.signal}).then(async response => {
      if (response.ok) { const next = matchingTiming(await response.json(), run); if (!controller.signal.aborted) setTiming(next); }
    }).catch(() => { /* Keep the explicitly provisional estimate when measurements are unavailable. */ });
    return () => controller.abort();
  }, [run.model_id, run.runtime_id, run.preset_id]);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [paused]);
  const elapsed = Math.max(0, Math.floor((clock - Date.parse(run.created_at)) / 1000)) || 0;
  const elapsedLabel = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
  return <div className={styles.generationWait}>
    {!paused ? <span className={styles.loadingRing} aria-hidden="true" /> : null}
    <p>{paused ? 'Status updates paused.' : reconnecting ? 'Reconnecting…' : run.cancel_requested ? 'Cancelling your run…' : STATUS[run.status]}</p>
    {paused || run.cancel_requested || !timing ? <p className={styles.waitEstimate}>{paused ? 'Refresh the run status to check progress.' : run.cancel_requested ? 'Waiting for cancellation to finish.' : `Provisional estimate: about ${estimate} after leaving the queue.`}</p> : null}
    {!paused && !run.cancel_requested ? <span className={styles.elapsed} role="timer" aria-live="off">{elapsedLabel} since submission{run.status === 'queued' ? ' · in queue' : ''}</span> : null}
  </div>;
}

const ACTIVE_RUN_PREFIX = 'oldmodels:active-run:';
function readStoredRunId(modelId: string): string | null {
  try {
    const value = window.sessionStorage.getItem(`${ACTIVE_RUN_PREFIX}${modelId}`);
    return value && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(value) ? value : null;
  } catch { return null; }
}
function writeStoredRunId(modelId: string, runId: string | null): void {
  try {
    const key = `${ACTIVE_RUN_PREFIX}${modelId}`;
    if (runId) window.sessionStorage.setItem(key, runId);
    else window.sessionStorage.removeItem(key);
  } catch { /* Storage unavailable in restricted browser contexts. */ }
}

/** Stays mounted while another exhibit is selected, preserving an in-flight run. */
export function LiveModel({ active, headingRef, modelId = 'sd-1-4', imageInput: suppliedImageInput, browserRunner, modelInfo, headingControl, savedRecipe, catalog }: {
  active: boolean; headingRef: RefObject<HTMLHeadingElement | null>; modelId?: 'aligndraw' | 'attngan-coco' | 'sdxl' | 'sd-1-4' | 'deepdream' | 'stylegan' | 'laion400m' | 'pix2pix' | 'disco-diffusion' | 'dalle-mini' | 'dalle-mega' | 'vqgan-clip' | 'controlnet' | 'dcgan' | 'efros-leung' | 'image-quilting' | 'draw' | 'original-vae' | 'biggan' | 'ganbreeder';
  savedRecipe?: SavedRecipe | null;
  catalog?: { models: Model[] | null; loading: boolean; error: string | null };
  browserRunner?: ReactNode;
  modelInfo?: ReactNode;
  headingControl?: ReactNode;
  imageInput?: { onNetworkChange?: (networkId: string) => void; resolutionControl?: (disabled: boolean) => ReactNode; outputSize?: 512 | 1024; sourceId: string; sourceSha?: string; presetId?: string; pending?: boolean; controls: (disabled: boolean) => ReactNode; preview: ReactNode };
}) {
  const controlId = modelId === 'sd-1-4' ? 'sd14' : modelId;
  const museumCaption = modelId === 'aligndraw' || modelId === 'attngan-coco';
  const textureOnly = modelId === 'efros-leung' || modelId === 'image-quilting';
  const earlyNeural = modelId === 'draw' || modelId === 'original-vae';
  const browserEnabled = earlyNeural || Boolean(browserRunner);
  const latentOnly = modelId === 'ganbreeder' || modelId === 'biggan' || modelId === 'stylegan' || modelId === 'dcgan' || earlyNeural;
  const name = modelId === 'aligndraw' ? 'AlignDRAW' : modelId === 'attngan-coco' ? 'AttnGAN' : modelId === 'sdxl' ? 'Stable Diffusion XL 1.0' : modelId === 'ganbreeder' ? 'Ganbreeder' : modelId === 'biggan' ? 'BigGAN' : modelId === 'original-vae' ? 'Variational Autoencoder' : modelId === 'draw' ? 'DRAW' : modelId === 'efros-leung' ? 'Efros–Leung texture synthesis' : modelId === 'image-quilting' ? 'Image quilting' : modelId === 'dcgan' ? 'DCGAN' : modelId === 'deepdream' ? 'DeepDream' : modelId === 'stylegan' ? 'StyleGAN' : modelId === 'laion400m' ? 'LAION-400M LDM' : modelId === 'pix2pix' ? 'pix2pix' : modelId === 'disco-diffusion' ? 'Disco Diffusion' : modelId === 'dalle-mega' ? 'DALL·E Mega (Craiyon)' : modelId === 'dalle-mini' ? 'DALL·E Mini' : modelId === 'vqgan-clip' ? 'VQGAN + CLIP' : modelId === 'controlnet' ? 'ControlNet' : 'Stable Diffusion 1.4';
  const [fetchedModel, setFetchedModel] = useState<Model | null>(null);
  const [fetchedCatalogLoading, setFetchedCatalogLoading] = useState(!catalog);
  const model = catalog ? (catalog.models?.find(item => item.model_id === modelId) ?? null) : fetchedModel;
  const catalogLoading = catalog ? catalog.loading : fetchedCatalogLoading;
  const catalogError = catalog?.error ?? null;
  const hasSharedCatalog = catalog !== undefined;
  const [prompt, setPrompt] = useState('A red chair in an empty room');
  const [seedText, setSeedText] = useState(modelId === 'ganbreeder' ? '' : '42');
  const [styleganSettings, setStyleganSettings] = useState(DEFAULT_STYLEGAN_SETTINGS);
  const [styleganPresetId, setStyleganPresetId] = useState('ffhq-1024-controls-v2');
  const [breeding, setBreeding] = useState(DEFAULT_BREEDING);
  const [bigganSettings, setBigganSettings] = useState(DEFAULT_BIGGAN_SETTINGS);
  const [deepdreamSettings, setDeepdreamSettings] = useState(DEFAULT_DEEPDREAM_SETTINGS);
  const [useImage, setUseImage] = useState(false);
  const [sourceImage, setSourceImage] = useState<UploadedSourceImage | null>(null);
  const [sourcePending, setSourcePending] = useState(false);
  const [imageStrength, setImageStrength] = useState(0.6);
  const [sourceEpoch, setSourceEpoch] = useState(0);
  const imageInput: typeof suppliedImageInput = useImage ? { sourceId: sourceImage?.source_image_id ?? '', sourceSha: sourceImage?.sha256, pending: sourcePending || !sourceImage,
    controls: (disabled: boolean) => <SourceUploadControls key={sourceEpoch} purpose="img2img" resolution={modelId === 'sdxl' ? 1024 : 512} uploaded={sourceImage} selected={Boolean(sourceImage)} disabled={disabled} onSelect={setSourceImage} onRemove={() => setSourceImage(null)} onPendingChange={setSourcePending} />,
    preview: sourceImage ? <figure className={styles.figure}><div className={styles.imageFrame}>{/* eslint-disable-next-line @next/next/no-img-element */}<img src={appUrl(sourceImage.preview_url)} alt="Your starting image" width={sourceImage.width} height={sourceImage.height} /></div><figcaption>Your starting image</figcaption></figure> : <div className={styles.emptyResult}><p>Upload a starting image, then describe the result you want.</p></div>,
  } : suppliedImageInput;
  const imageWithPrompt = useImage || modelId === 'controlnet';
  const [sdxlRefiner, setSdxlRefiner] = useState(false);
  const [controlStrength, setControlStrength] = useState(1);
  const [run, setRun] = useState<Run | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState<Submission | null>(null);
  const [pollStopped, setPollStopped] = useState(false);
  const [pollReconnecting, setPollReconnecting] = useState(false);
  const canGenerate = useGenerationAccess();
  const [deleted, setDeleted] = useState(false);
  const [now, setNow] = useState(0);
  const services = useRef<Services | null>(null);
  const replay = savedRecipe?.model_id === modelId ? savedRecipe : null;
  useEffect(() => {
    if (!replay) return;
    setPrompt(replay.input.prompt ?? '');
    setSeedText(replay.seed == null ? '' : String(replay.seed));
    if (modelId === 'stylegan') setStyleganPresetId(replay.preset_id);
    const p = replay.parameters;
    setUseImage('image_mode' in p && p.image_mode === 'init');
    setSourceImage(null); setSourceEpoch(value => value + 1);
    setImageStrength('denoising_strength' in p ? p.denoising_strength : 0.6);
    if (p.model_id === 'sdxl') setSdxlRefiner('refiner' in p && p.refiner === true);
    if (p.model_id === 'controlnet') setControlStrength(p.control_strength);
    if (p.model_id === 'ganbreeder') setBreeding({...DEFAULT_BREEDING,mode:'replay',replay:p});
    if (p.model_id === 'biggan') {
      const next = {classId:p.class_id,truncation:p.truncation,secondaryClassId:p.secondary_class_id ?? null,classMix:p.class_mix ?? .5,tertiaryClassId:p.tertiary_class_id ?? null,tertiaryClassMix:p.tertiary_class_mix ?? .33};
      if (bigganParameterOverrides(next)) setBigganSettings(next);
    }
    if (p.model_id === 'stylegan' && 'mode' in p) {
      const next = { mode: p.mode ?? 'single', secondarySeed: String(p.secondary_seed ?? 7), mixScale: p.mix_scale ?? 'middle', blendAmount: p.blend_amount ?? .5, variation: p.truncation_psi, customNoise: p.noise_seed != null, noiseSeed: String(p.noise_seed ?? 42) };
      if (styleganParameterOverrides(next)) setStyleganSettings(next);
    }
    if (p.model_id === 'deepdream' && 'network_id' in p) {
      const next = { networkId: p.network_id ?? DEFAULT_DEEPDREAM_SETTINGS.networkId, layer: p.end_layer, strength: p.step_size, iterations: String(p.iterations_per_octave), octaves: p.octaves, scale: p.octave_scale, jitter: p.jitter };
      if (deepdreamParameterOverrides(next)) setDeepdreamSettings(next);
    }
  }, [replay, modelId]);

  useEffect(() => {
    const session = createSessionBootstrap();
    const client = createHttpClient({ csrfToken: session.getToken });
    const controller = new AbortController();
    // The catalog is public and must finish loading when sign-in replaces the run session.
    const catalogController = new AbortController();
    let recoveringStored = false;
    const poller = createRunPoller({ client, onRun: next => {
      recoveringStored = false;
      if (next.model_id !== modelId) { writeStoredRunId(modelId, null); return; }
      writeStoredRunId(modelId, TERMINAL.has(next.status) ? null : next.run_id);
      setRun(next); setPollStopped(false); setPollReconnecting(false);
    }, onRetry: () => setPollReconnecting(true), onError: cause => {
      if (recoveringStored) {
        recoveringStored = false;
        writeStoredRunId(modelId, null);
        setPollReconnecting(false);
        return;
      }
      setError(`Status updates stopped. ${message(cause)}`); setPollStopped(true); setPollReconnecting(false);
    } });
    const current = { session, client, poller, controller, epoch: 0, pending: false };
    services.current = current;
    const onAccountSessionChanged = (detail: { identityChanged: boolean }) => {
      current.session.reset();
      // A same-principal bridge renewal only invalidates the cached CSRF token.
      // Do not abort a submitted request: its response may be the only durable
      // handle for an accepted run or an uncertain submission.
      if (!detail.identityChanged) return;
      recoveringStored = false;
      writeStoredRunId(modelId, null);
      current.poller.stop();
      current.controller.abort();
      current.controller = new AbortController();
      current.epoch++;
      current.pending = false;
      setPending(null);
      setUncertain(null);
      setPollStopped(false);
      setPollReconnecting(false);
      setRun(null);
      setBreeding(DEFAULT_BREEDING);
      setDeleted(false);
      setError(null);
      setPrompt('A red chair in an empty room'); setSeedText('42');
      setBigganSettings(DEFAULT_BIGGAN_SETTINGS);
      setControlStrength(1);
      setSdxlRefiner(false);
      setUseImage(false); setSourceImage(null); setSourcePending(false); setImageStrength(0.6); setSourceEpoch(value => value + 1);
      setStyleganSettings(DEFAULT_STYLEGAN_SETTINGS); setDeepdreamSettings(DEFAULT_DEEPDREAM_SETTINGS); setStyleganPresetId('ffhq-1024-controls-v2');
    };
    const unsubscribeAccountSessionChanged = subscribeAccountSessionChanged(onAccountSessionChanged);
    if (!hasSharedCatalog) {
      void client.listModels(catalogController.signal).then(models => {
        if (services.current !== current) return;
        setFetchedModel(models.find(item => item.model_id === modelId) ?? null);
      }).catch(cause => {
        if (services.current === current) setError(`Could not check hosted availability. ${message(cause)}`);
      }).finally(() => { if (services.current === current) setFetchedCatalogLoading(false); });
    }
    const storedRunId = readStoredRunId(modelId);
    if (storedRunId) {
      recoveringStored = true;
      poller.start(storedRunId);
    }
    return () => {
      unsubscribeAccountSessionChanged();
      services.current = null; current.epoch++; current.controller.abort(); controller.abort(); catalogController.abort(); poller.dispose(); session.dispose();
    };
  }, [modelId, hasSharedCatalog]);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    if (!run || run.status !== 'succeeded') return;
    const deadline = Math.min(Date.parse(run.expires_at), ...run.artifacts.map(item => Date.parse(item.url_expires_at)));
    const timer = setTimeout(tick, Math.min(Math.max(deadline - Date.now() + 1, 1), 2147483647));
    return () => clearTimeout(timer);
  }, [run]);

  const selectedPreset = suppliedImageInput?.presetId ? model?.presets.find(item => item.preset_id === suppliedImageInput.presetId) : modelId === 'stylegan' ? model?.presets.find(item => item.preset_id === styleganPresetId) ?? (styleganPresetId === 'ffhq-1024-controls-v2' ? model?.presets.find(item => item.preset_id === 'ffhq-1024-seeded-fixed-noise-v1') : undefined) : modelId === 'sdxl' ? model?.presets.find(item => item.preset_id === (sdxlRefiner ? 'sdxl-base-refiner-1024-euler40-v1' : 'sdxl-base-1024-euler25-v1')) : replay ? model?.presets.find(item => item.preset_id === replay.preset_id) : model?.presets[0];
  const replayImageProfile = imageProfiles.find(item => item.preset_id === selectedPreset?.preset_id);
  const textPreset = replayImageProfile ? model?.presets.find(item => item.preset_id === replayImageProfile.base_preset_id) : selectedPreset;
  const imageProfile = imageProfiles.find(item => item.model_id === modelId && item.base_preset_id === textPreset?.preset_id);
  const supportsImage = Boolean(imageProfile && model?.presets.some(item => item.preset_id === imageProfile.preset_id));
  const preset = useImage ? model?.presets.find(item => item.preset_id === imageProfile?.preset_id) : textPreset;
  const imageParameters = preset && 'image_mode' in preset.parameters ? { ...preset.parameters, ...('denoising_strength' in preset.parameters ? { denoising_strength: imageStrength } : {}), ...(preset.parameters.model_id === 'disco-diffusion' ? { skip_steps: 50 - Math.round(50 * imageStrength) } : {}) } : null;
  const recipeParameters = replay?.preset_id === preset?.preset_id ? replay?.parameters : undefined;
  useEffect(() => {
    if (modelId !== 'controlnet' || preset?.parameters.model_id !== 'controlnet') return;
    setControlStrength(recipeParameters?.model_id === 'controlnet' ? recipeParameters.control_strength : preset.parameters.control_strength);
    if (!replay && preset.preset_id === 'controlnet-qr-monster-512-20-v1') setPrompt(current => current === 'A red chair in an empty room' ? 'A detailed photograph of a medieval village, dense white houses with red tiled roofs, trees, mountains and cloudy sky' : current);
  }, [modelId, preset?.preset_id, replay]);
  const illusionMode = modelId === 'controlnet' && preset?.preset_id === 'controlnet-qr-monster-512-20-v1';
  const styleganChoice = STYLEGAN_CHOICES.find(item => item.presetId === preset?.preset_id) ?? STYLEGAN_CHOICES[0];
  const styleganControlsEnabled = modelId === 'stylegan' && STYLEGAN_CHOICES.some(item => item.presetId === preset?.preset_id);
  const styleganDomainSelector = modelId === 'stylegan' && styleganDomains.domains.some(domain => model?.presets.some(item => item.preset_id === domain.preset_id));
  const breedingValid = modelId !== 'ganbreeder' || breedingReady(breeding);
  const bigganOverrides = bigganParameterOverrides(bigganSettings);
  const bigganValid = modelId !== 'biggan' || bigganOverrides !== null;
  const styleganOverrides = styleganParameterOverrides(styleganSettings);
  const styleganValid = !styleganControlsEnabled || styleganOverrides !== null;
  const deepdreamControlsEnabled = modelId === 'deepdream' && preset?.preset_id === 'deepdream-controls-v2';
  const deepdreamOverrides = deepdreamParameterOverrides(deepdreamSettings);
  const deepdreamValid = !deepdreamControlsEnabled || deepdreamOverrides !== null;
  const replayCompatible = !replay || (replay.accession_id === model?.accession_id && replay.runtime_id === model?.runtime_id && Boolean(model?.presets.some(item => item.preset_id === replay.preset_id)));
  const ready = replayCompatible && model?.availability === 'runnable' && Boolean(model.accession_id && model.runtime_id) && preset?.parameters.model_id === modelId;
  const running = run !== null && !TERMINAL.has(run.status);
  const seed = modelId === 'pix2pix' ? 0 : seedText.trim() === '' ? null : Number(seedText);
  const seedValid = seed === null || (/^\d+$/.test(seedText) && Number.isInteger(seed) && seed >= 0 && seed <= 4294967295);
  const promptValid = latentOnly || (!imageWithPrompt && Boolean(imageInput)) || /\S/.test(prompt) && Array.from(prompt).length <= (model?.prompt_limits?.max_characters ?? 500) && (!museumCaption || prompt.trim().split(/\s+/).length <= 40);
  const locked = Boolean(pending || uncertain || running);

  function begin(label: string) {
    const current = services.current;
    if (!current || current.pending) return null;
    current.pending = true;
    current.poller.stop();
    const epoch = ++current.epoch;
    setPending(label); setError(null); setPollStopped(false); setPollReconnecting(false);
    return { current, owns: () => services.current === current && current.epoch === epoch };
  }

  async function submit(recovery?: Submission) {
    if (!canGenerate) { setError('Sign in to generate images.'); return; }
    if (!recovery && (!ready || !model?.accession_id || !model.runtime_id || !preset || !promptValid || !seedValid || !styleganValid || !deepdreamValid || !bigganValid || !breedingValid || locked || imageInput?.pending)) return;
    const generationSeed = modelId === 'ganbreeder' && seed === null ? crypto.getRandomValues(new Uint32Array(1))[0] : seed;
    const submission = recovery ?? { key: crypto.randomUUID(), request: {
      contract_version: '0.1.0', model_id: modelId, accession_id: model!.accession_id!, runtime_id: model!.runtime_id!,
      preset_id: preset!.preset_id, parameters: structuredClone(imageParameters ?? (modelId === 'ganbreeder' ? breed(generationSeed!,breeding) : modelId === 'controlnet' && preset!.parameters.model_id === 'controlnet' ? { ...(recipeParameters ?? preset!.parameters), control_strength: controlStrength } : modelId === 'biggan' && preset!.parameters.model_id === 'biggan' ? {...preset!.parameters,...bigganOverrides!} : styleganControlsEnabled && preset!.parameters.model_id === 'stylegan' ? { ...(recipeParameters ?? preset!.parameters), ...styleganOverrides! } : deepdreamControlsEnabled && preset!.parameters.model_id === 'deepdream' ? { ...(recipeParameters?.model_id === 'deepdream' ? recipeParameters : preset!.parameters), ...deepdreamOverrides!, width: imageInput?.outputSize ?? 512, height: imageInput?.outputSize ?? 512 } : (recipeParameters ?? preset!.parameters))), seed: generationSeed, input: latentOnly ? { kind: 'latent' } : imageInput ? (imageWithPrompt ? { kind: 'image_text', source_image_id: imageInput.sourceId, source_image_sha256: imageInput.sourceSha!, prompt } : { kind: 'image', source_image_id: imageInput.sourceId, ...(imageInput.sourceSha ? { source_image_sha256: imageInput.sourceSha } : {}) }) : { kind: 'text', prompt },
    } satisfies RunRequest };
    const operation = begin(recovery ? 'Checking submission…' : 'Submitting…');
    if (!operation) return;
    const { current, owns } = operation;
    let sent = false;
    try {
      await current.session.ensureReady();
      if (!owns()) return;
      sent = true;
      const next = await current.client.createRun(submission.request, submission.key, current.controller.signal);
      if (!owns()) return;
      setRun(next); setUncertain(null); setDeleted(false);
      writeStoredRunId(modelId, TERMINAL.has(next.status) ? null : next.run_id);
      if (!TERMINAL.has(next.status)) current.poller.start(next.run_id);
    } catch (cause) {
      if (!owns()) return;
      // A dropped/5xx response can hide an accepted run. Only a deliberate
      // recovery repeats its frozen payload and key; never silently create again.
      const ambiguous = sent && (!(cause instanceof ApiError) || cause.status >= 500);
      setUncertain(ambiguous || recovery ? submission : null);
      setError(ambiguous ? 'The submission response was interrupted. Check the same submission before starting another run.' : message(cause));
    } finally {
      if (owns()) { current.pending = false; setPending(null); }
    }
  }

  async function mutate(action: 'cancel' | 'delete') {
    if (!run) return;
    const operation = begin(action === 'cancel' ? 'Cancelling…' : 'Deleting…');
    if (!operation) return;
    const { current, owns } = operation;
    try {
      await current.session.ensureReady();
      if (!owns()) return;
      if (action === 'delete') {
        await current.client.deleteRun(run.run_id, current.controller.signal);
        if (owns()) {
          writeStoredRunId(modelId, null);
          setRun(null); setDeleted(true);
          setBreeding(current => removeParent(current, run.run_id));
        }
      } else {
        const next = await current.client.cancelRun(run.run_id, current.controller.signal);
        if (!owns()) return;
        if (next.run_id !== run.run_id) throw new Error('Could not confirm cancellation for this run. Refresh its status to check progress.');
        setRun(next);
        if (!TERMINAL.has(next.status)) current.poller.start(next.run_id);
      }
    } catch (cause) {
      if (owns()) { setError(message(cause)); setPollStopped(true); }
    } finally {
      if (owns()) { current.pending = false; setPending(null); }
    }
  }

  function refresh() {
    const current = services.current;
    if (!current || current.pending || !run) return;
    setError(null); setPollStopped(false); setPollReconnecting(false); current.poller.start(run.run_id);
  }

  const artifacts = run?.status === 'succeeded' ? run.artifacts.filter(item => item.review_status === 'passed' && Date.parse(item.url_expires_at) > Math.max(now, Date.now()) && Date.parse(run.expires_at) > Math.max(now, Date.now())) : [];
  const submitLabel = browserEnabled ? 'Generate image on server' : ready ? 'Generate image' : 'Generation coming soon';
  const unavailableStatus = model?.availability_reason ?? (browserEnabled
    ? (catalogError ? '' : 'Hosted generation is unavailable.')
    : 'Interactive generation is not available yet.');
  const status = run ? `${STATUS[run.status]}${run.cancel_requested && running ? ' Cancellation requested.' : ''}${run.progress ? ` ${run.progress.completed} / ${run.progress.total} ${run.progress.unit}.` : ''}`
    : deleted ? 'Run deleted.' : catalogLoading ? (browserEnabled ? 'Checking hosted availability…' : 'Checking availability…') : ready ? modelId === 'ganbreeder' ? 'Generate an image, then select it as a parent to make variations or mix it with other parents.' : modelId === 'biggan' ? 'Choose an ImageNet class, seed and truncation.' : earlyNeural ? 'Generate a handwritten digit from the recovered checkpoint.' : textureOnly ? 'Upload a texture sample and choose a seed.' : modelId === 'dcgan' ? 'Explore the recovered DCGAN bedroom generator. Change the seed to discover another tiny room.' : modelId === 'deepdream' ? 'Transform a source image with the original DeepDream algorithm.' : modelId === 'stylegan' ? 'Explore original StyleGAN checkpoints. Change the seed or style controls to generate another image.' : modelId === 'pix2pix' ? 'Choose an image type, edit your drawing, save it, then turn it into a photograph.' : modelId === 'laion400m' ? 'Run the original BERT-conditioned LAION-400M model, a predecessor to Stable Diffusion.' : modelId === 'sd-1-4' ? 'Run the original SD 1.4 model. The first image may take a few minutes.' : `Explore ${name} with your own prompt.` : unavailableStatus;

  const seedField = <>
    <div className={styles.seedField}>
      <label htmlFor={`${controlId}-seed`}>Seed <span>{earlyNeural ? '(browser and hosted runs)' : '(leave blank for random)'}</span></label>
      <input id={`${controlId}-seed`} inputMode="numeric" placeholder={earlyNeural ? 'Random if blank' : undefined}
        value={seedText} onChange={event => setSeedText(event.target.value)} disabled={locked && !earlyNeural} aria-invalid={!seedValid} />
    </div>
    {!seedValid && <p className={styles.status}>Use a whole number from 0 to 4294967295.</p>}
  </>;
  const introduction = <>
    <div className={styles.modelHeading}>{headingControl}<h2 id={active ? 'sandbox-heading' : undefined} tabIndex={-1} ref={active ? headingRef : undefined}>{name}</h2></div>
    {modelInfo}
  </>;
  return <div hidden={!active}>
    <div className={browserEnabled ? `${styles.sandboxGrid} ${styles.browserGrid}` : styles.sandboxGrid}>
      {browserEnabled && <div className={styles.controls}>
        {introduction}
        {earlyNeural ? <BrowserDigitRunner key={modelId} modelId={modelId} seed={seed} seedValid={seedValid}>
          {seedField}
        </BrowserDigitRunner> : browserRunner}
      </div>}
      <div className={browserEnabled ? `${styles.controls} ${styles.hostedControls}` : styles.controls}>
        {browserEnabled ? <h3 className={styles.hostedHeading}>Hosted generation</h3> : introduction}
        {replay && !catalogLoading && !replayCompatible ? <p role="alert">This recipe uses a model version that is no longer available. <a href={appUrl('/')}>Open the current sandbox</a>.</p> : null}
        <form aria-label={browserEnabled ? "Hosted generation" : undefined} onSubmit={event => { event.preventDefault(); void submit(); }}>
          {styleganDomainSelector ? <div className={styles.domainChoices} role="group" aria-label="StyleGAN image type">{STYLEGAN_CHOICES.map(item => <button key={item.presetId} type="button" disabled={locked || !model?.presets.some(option => option.preset_id === item.presetId)} aria-pressed={preset?.preset_id === item.presetId} onClick={() => setStyleganPresetId(item.presetId)}>{item.label}</button>)}</div> : null}
          {supportsImage ? <div className={styles.refinerControl}>
            <label><input type="checkbox" checked={useImage} disabled={locked || sourcePending} onChange={event => setUseImage(event.target.checked)} /> Start from an image</label>
            <p>{modelId === 'vqgan-clip' ? 'The image initializes the latent canvas, then your prompt guides 100 optimization steps.' : 'Transform an uploaded image with your prompt. Lower strength keeps more of the starting image.'}</p>
          </div> : null}
          {imageInput?.controls(locked)}
          {useImage && modelId !== 'vqgan-clip' ? <div className={styles.controlStrength}>
            <label htmlFor={`${controlId}-image-strength`}>Transformation strength <output htmlFor={`${controlId}-image-strength`}>{Math.round(imageStrength * 100)}%</output></label>
            <input id={`${controlId}-image-strength`} type="range" min={0.3} max={0.9} step={0.01} value={imageStrength} disabled={locked} aria-label="Transformation strength" aria-valuetext={`${Math.round(imageStrength * 100)} percent`} aria-describedby={`${controlId}-image-strength-help`} onChange={event => setImageStrength(event.target.valueAsNumber)} />
            <p id={`${controlId}-image-strength-help`}>Lower values preserve more of the starting image. Higher values redraw more of it to match your prompt.</p>
          </div> : null}
          {(!imageInput || imageWithPrompt) && !latentOnly ? <div className={styles.promptField}>
            <label htmlFor={`${controlId}-prompt`}>{modelId === 'controlnet' ? 'Describe the intended image' : 'Your prompt'}</label>
            <textarea id={`${controlId}-prompt`} rows={3} maxLength={model?.prompt_limits?.max_characters ?? 500} value={prompt} onChange={event => setPrompt(event.target.value)} disabled={locked} aria-describedby={`${controlId}-status`} placeholder="Describe something you would like to see…" />
          </div> : null}
          {modelId === 'sdxl' && model?.presets.some(item => item.preset_id === 'sdxl-base-refiner-1024-euler40-v1') ? <div className={styles.refinerControl}>
            <label><input type="checkbox" checked={sdxlRefiner} disabled={locked} aria-describedby="sdxl-refiner-help" onChange={event => setSdxlRefiner(event.target.checked)} /> Use refiner</label>
            <p id="sdxl-refiner-help">{useImage ? 'The original refiner finishes fine details after the base model.' : 'The original refiner finishes fine details. Uses 40 steps total and takes a little longer.'}</p>
          </div> : null}
          {modelId === 'controlnet' ? <div className={styles.controlStrength}>
            <label htmlFor={`${controlId}-strength`}>Control strength <output htmlFor={`${controlId}-strength`}>{controlStrength.toFixed(2)}</output></label>
            <input id={`${controlId}-strength`} type="range" min={0} max={2} step={0.05} value={controlStrength} disabled={locked} aria-describedby={`${controlId}-strength-help`} onChange={event => setControlStrength(event.target.valueAsNumber)} />
            <p id={`${controlId}-strength-help`}>{illusionMode ? 'Higher values preserve the light-and-dark pattern more strongly. Lower values blend it more subtly into the scene; 0 ignores the pattern.' : 'Higher values follow the uploaded outlines more closely. Lower values give the prompt more freedom; 0 ignores the outlines.'}</p>
          </div> : null}
          {modelId === 'ganbreeder' ? <GanbreederControls value={breeding} onChange={setBreeding} disabled={locked} /> : null}
          {modelId !== 'pix2pix' && !earlyNeural && seedField}
          {styleganControlsEnabled ? <StyleganControls value={styleganSettings} onChange={setStyleganSettings} disabled={locked} subject={styleganChoice.subject} /> : null}
          {modelId === 'biggan' ? <BigganControls value={bigganSettings} onChange={setBigganSettings} disabled={locked} /> : null}
          {deepdreamControlsEnabled ? <DeepdreamControls value={deepdreamSettings} onChange={next => { setDeepdreamSettings(next); if (next.networkId !== deepdreamSettings.networkId) imageInput?.onNetworkChange?.(next.networkId); }} disabled={locked} resolutionControl={imageInput?.resolutionControl?.(locked)} /> : null}
          {!promptValid && prompt ? <p className={styles.status}>{museumCaption ? 'Use a caption of up to 40 words and 300 characters.' : 'Use a prompt of 1–500 characters.'}</p> : null}
          <div className={styles.recipe}><div><span>Output</span><strong>{(modelId === 'deepdream' ? imageInput?.outputSize : undefined) ?? preset?.parameters.width ?? (earlyNeural ? 28 : modelId === 'biggan' ? 512 : textureOnly ? 128 : modelId === 'dcgan' ? 64 : ['stylegan', 'sdxl'].includes(modelId) ? 1024 : ['laion400m', 'pix2pix', 'dalle-mini', 'dalle-mega', 'vqgan-clip'].includes(modelId) ? 256 : 512)} × {(modelId === 'deepdream' ? imageInput?.outputSize : undefined) ?? preset?.parameters.height ?? (earlyNeural ? 28 : modelId === 'biggan' ? 512 : textureOnly ? 128 : modelId === 'dcgan' ? 64 : modelId === 'disco-diffusion' ? 384 : ['stylegan', 'sdxl'].includes(modelId) ? 1024 : ['laion400m', 'pix2pix', 'dalle-mini', 'dalle-mega', 'vqgan-clip'].includes(modelId) ? 256 : 512)}</strong></div><div><span>Mode</span><strong>{useImage ? (modelId === 'vqgan-clip' ? 'Image + prompt · 100 iterations' : `Image + prompt · ${Math.round(imageStrength * 100)}%${sdxlRefiner ? ' · refiner' : ''}`) : modelId === 'sdxl' ? (sdxlRefiner ? 'Base + refiner · 40 steps · Euler' : 'Original base · 25 steps · Euler') : modelId === 'ganbreeder' ? 'Original BigGAN · breeding' : modelId === 'biggan' ? 'ImageNet · BigGAN-deep' : modelId === 'original-vae' ? 'Handwritten digits · latent sample' : modelId === 'draw' ? 'Handwritten digits · recurrent canvas' : textureOnly ? 'Texture synthesis · seeded' : modelId === 'dcgan' ? 'LSUN bedrooms · original weights' : modelId === 'controlnet' ? `${illusionMode ? 'QR Monster' : 'Canny'} · 20 steps · DDIM · strength ${controlStrength.toFixed(2)}` : preset?.parameters.model_id === 'sd-1-4' ? `${preset.parameters.steps} steps · PLMS` : modelId === 'deepdream' ? (deepdreamControlsEnabled ? `${deepdreamSettings.octaves} scales · ${deepdreamSettings.iterations} steps` : '4 octaves · 10 steps') : modelId === 'stylegan' ? (styleganControlsEnabled ? `${styleganChoice.label} · ${styleganSettings.mode === 'single' ? 'single image' : styleganSettings.mode === 'mix' ? 'style mixing' : 'blending'}` : 'Original FFHQ · fixed noise') : modelId === 'pix2pix' ? (imageInput?.presetId?.startsWith('edges2') ? 'Edges → photo' : 'Labels → photo · evaluation mode') : modelId === 'laion400m' ? '50 steps · DDIM' : modelId === 'disco-diffusion' ? '40 steps · CLIP-guided DDIM' : modelId === 'vqgan-clip' ? '100 iterations · CLIP guidance' : modelId === 'dalle-mega' ? 'Original Mega · one image' : museumCaption ? 'COCO captions · one image' : modelId === 'dalle-mini' ? 'Original Mini · one image' : '50 steps · PLMS'}</strong></div></div>
          {!canGenerate ? <a className={styles.generate} href={appUrl('/sign-in')}>{browserEnabled ? 'Sign in for a hosted run' : 'Sign in to generate'} ↗</a> : <button type="submit" className={styles.generate} disabled={!ready || locked || Boolean(imageInput?.pending) || !promptValid || !seedValid || !styleganValid || !deepdreamValid || !bigganValid || !breedingValid}>{pending ?? (running ? 'Generating…' : submitLabel)} <span aria-hidden="true">↗</span></button>}
          {modelId === 'sdxl' ? <p>By generating with SDXL, you agree to its <a href={appUrl('/licenses/sdxl-openrail-plus-plus-m.txt')} target="_blank" rel="noreferrer">license and use restrictions</a>.</p> : null}
        </form>
        <p className={styles.status} id={`${controlId}-status`} role="status">{status}</p>
        {run?.error ? <p className={styles.status} role="alert">{run.error.message}</p> : null}
        {error ?? catalogError ? <p className={styles.status} role="alert">{error ?? catalogError}</p> : null}
        <div className={styles.runActions}>
          {uncertain ? <button type="button" disabled={Boolean(pending)} onClick={() => void submit(uncertain)}>Check same submission</button> : null}
          {run && running ? <button type="button" disabled={Boolean(pending || uncertain || run.cancel_requested)} onClick={() => void mutate('cancel')}>Cancel run</button> : null}
          {run && artifacts.length === 0 ? <button type="button" disabled={Boolean(pending || uncertain)} onClick={() => void mutate('delete')}>Delete run</button> : null}
          {run && (pollStopped || (run.status === 'succeeded' && artifacts.length === 0)) ? <button type="button" disabled={Boolean(pending || uncertain)} onClick={refresh}>Refresh run status</button> : null}
        </div>
      </div>
      {(!browserEnabled || run || imageInput?.preview) && <div className={styles.result}>
        {run ? artifacts.length ? artifacts.map(artifact => <figure key={artifact.artifact_id} className={styles.figure}>
          <div className={styles.imageFrame}>
            {/* Owner-scoped image URLs require the browser session cookie. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={appUrl(artifact.download_url)} alt={`Generated ${name} image${(run.recipe?.input.kind === 'text' || run.recipe?.input.kind === 'image_text') ? `: ${run.recipe.input.prompt}` : ''}`} width={artifact.width} height={artifact.height} />
          </div>
          <figcaption><span>Your generation</span><span>Seed {run.recipe?.outputs.find(item => item.artifact_id === artifact.artifact_id)?.seed ?? run.recipe?.seeds[0] ?? 'unknown'} · {artifact.width} × {artifact.height}</span></figcaption>
          <p>{(run.recipe?.input.kind === 'text' || run.recipe?.input.kind === 'image_text') ? run.recipe.input.prompt : null}</p>
          {run.recipe?.parameters.model_id === 'ganbreeder' ? <><GenomeLabels parameters={run.recipe.parameters} /><div className={styles.runActions}><button type="button" disabled={locked || breeding.parents.length >= MAX_PARENTS || breeding.parents.some(parent => parent.runId === run.run_id)} onClick={() => {
            if (run.recipe?.parameters.model_id !== 'ganbreeder') return;
            const parent = {runId:run.run_id,imageUrl:appUrl(artifact.download_url),parameters:structuredClone(run.recipe.parameters)};
            setBreeding(current => addParent(current, parent));setSeedText('');
          }}>{breeding.parents.some(parent => parent.runId === run.run_id) ? 'Added to parents' : 'Add as parent'}</button><button type="button" disabled={locked} onClick={()=>{
            if(run.recipe?.parameters.model_id!=='ganbreeder')return;
            const parent={runId:run.run_id,imageUrl:appUrl(artifact.download_url),parameters:run.recipe.parameters};
            setBreeding(current=>editImageClasses(current,parent));
            setSeedText(String(run.recipe.seeds[0]??0));
            document.getElementById('ganbreeder-mode')?.focus();
          }}>Edit image classes</button></div></> : null}
          {run.recipe?.environment.execution && <p>
            {run.recipe.environment.execution.tier === 'local-port' ? 'Local port' : 'Verified profile'} · {run.recipe.environment.gpu_type}
          </p>}
          <SaveImage key={artifact.download_url} url={appUrl(artifact.download_url)} />
          {run.principal_kind === 'verified' && <SaveToAccount key={`${run.run_id}-${artifact.artifact_id}`} runId={run.run_id} artifactId={artifact.artifact_id} />}
          <div className={styles.runActions}><button type="button" className={styles.trashButton} aria-label="Delete generation and saved account copy" title="Delete generation and saved account copy" disabled={Boolean(pending || uncertain)} onClick={() => void mutate('delete')}><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6" /></svg></button><a href={appUrl(artifact.download_url)} download>Download original PNG</a>{run.recipe ? <a href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(run.recipe, null, 2))}`} download={`oldmodels-${run.run_id}-recipe.json`}>Download recipe</a> : null}</div>
        </figure>) : <div className={styles.emptyResult}>{running ? <GenerationWait key={run.run_id} run={run} paused={pollStopped} reconnecting={pollReconnecting} outputSize={imageInput?.outputSize} networkId={modelId === 'deepdream' ? deepdreamSettings.networkId : undefined} /> : <p>{run.status === 'succeeded' ? 'This image link has expired. Refresh the run to check for a new link.' : STATUS[run.status]}</p>}</div> : earlyNeural ? null : imageInput ? imageInput.preview : modelId === 'ganbreeder' ? <div className={styles.emptyResult}><p>Generate a starting image, then breed variations or mix several parents.</p></div> : modelId === 'biggan' ? <div className={styles.emptyResult}><p>Choose an image class and seed, then generate.</p></div> : modelId === 'dcgan' ? <div className={styles.emptyResult}><p>Choose a seed, then generate a 64 × 64 bedroom.</p></div> : modelId === 'stylegan' ? <div className={styles.emptyResult}><p>Choose an image type and seed, then generate.</p></div> : <div className={styles.emptyResult}><p>Describe an image, then generate it with this historical model.</p></div>}
      </div>}
    </div>
  </div>;
}

export const LiveSd14 = LiveModel;
