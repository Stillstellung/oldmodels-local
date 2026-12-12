'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createHttpClient, type Model } from '../../lib/client';
import { SourceUploadControls, type UploadedSourceImage } from '../generation/SourceUploadControls';
import { ControlnetSourceControls, type ControlnetMode } from '../controlnet/ControlnetSourceControls';
import { deepdreamNetworkLimits } from '../deepdream/DeepdreamControls';
import { LiveSd14 } from './LiveSd14';
import { BrowserTextureRunner } from '../texture/BrowserTextureRunner';
import { Pix2pixWorkspace, INITIAL_PIX2PIX_SELECTION } from '../pix2pix/Pix2pixWorkspace';
import { MobileModelSelector } from './MobileModelSelector';
import { timelineModels } from './models';
import { subscribeAccountSessionChanged } from '../../lib/account-session-events';
import styles from './timeline.module.css';
import { appPath } from '../../lib/app-path';
import { createSessionBootstrap } from '../../lib/session-bootstrap';
import type { SavedRecipe } from '../accounts/saved-recipe';

export function TimelineSandbox({ initialModelId = 'deepdream' }: { initialModelId?: string }) {
  const [savedRecipe, setSavedRecipe] = useState<SavedRecipe | null>(null);
  const [recipeMessage, setRecipeMessage] = useState('');
  const [selectedId, setSelectedId] = useState(initialModelId);
  const [sharedCatalog, setSharedCatalog] = useState<{ models: Model[] | null; loading: boolean; error: string | null }>({
    models: null, loading: true, error: null,
  });
  const [uploadedSource, setUploadedSource] = useState<UploadedSourceImage | null>(null);
  const [dreamNetwork, setDreamNetwork] = useState('bvlc-googlenet');
  const [dreamResolution, setDreamResolution] = useState<512 | 1024>(512);
  const [resolutionNotice, setResolutionNotice] = useState('');
  const [sourcePending, setSourcePending] = useState(false);
  const [textureSources, setTextureSources] = useState<Record<string, UploadedSourceImage | null>>({});
  const [texturePending, setTexturePending] = useState<Record<string, boolean>>({});
  const texturePendingHandlers = useMemo(() => ({
    'efros-leung': (value: boolean) => setTexturePending(current => current['efros-leung'] === value ? current : ({ ...current, 'efros-leung': value })),
    'image-quilting': (value: boolean) => setTexturePending(current => current['image-quilting'] === value ? current : ({ ...current, 'image-quilting': value })),
  }), []);
  const [controlnetSource, setControlnetSource] = useState<UploadedSourceImage | null>(null);
  const [controlnetSourcePending, setControlnetSourcePending] = useState(false);
  const [controlnetMode, setControlnetMode] = useState<ControlnetMode>('canny');
  const [pix2pixSelection, setPix2pixSelection] = useState(INITIAL_PIX2PIX_SELECTION);
  const [accountEpoch, setAccountEpoch] = useState(0);
  const [contextAnchor, setContextAnchor] = useState<{ id: string; left: number; top: number } | null>(null);
  const sandboxHeading = useRef<HTMLHeadingElement>(null);
  const timelineRail = useRef<HTMLDivElement>(null);
  const earlierButton = useRef<HTMLButtonElement>(null);
  const laterButton = useRef<HTMLButtonElement>(null);
  const [scrollable, setScrollable] = useState({ earlier: false, later: false });
  const context = timelineModels.find(model => model.id === contextAnchor?.id);
  const years = [...new Set(timelineModels.map(model => model.year))];

  useEffect(() => {
    const controller = new AbortController();
    const client = createHttpClient({ csrfToken: () => null });
    void client.listModels(controller.signal).then(models => {
      if (!controller.signal.aborted) setSharedCatalog({ models, loading: false, error: null });
    }).catch(cause => {
      if (!controller.signal.aborted) {
        const detail = cause instanceof Error ? cause.message : 'The request could not be completed.';
        setSharedCatalog({ models: null, loading: false, error: `Could not check hosted availability. ${detail}` });
      }
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('saved');
    if (!id) return;
    const controller = new AbortController();
    const session = createSessionBootstrap();
    const unsubscribe = subscribeAccountSessionChanged(detail => { if (detail.identityChanged) { controller.abort(); setSavedRecipe(null); setRecipeMessage(''); } });
    setRecipeMessage('Loading saved recipe…');
    void session.ensureReady().then(async () => {
      const response = await fetch(appPath(`/api/account/saved/${encodeURIComponent(id)}`), {credentials:'same-origin',cache:'no-store',signal:controller.signal});
      if (!response.ok) throw new Error('This saved recipe is unavailable. Open it from your account.');
      const { recipe } = await response.json() as {recipe: SavedRecipe};
      const timelineId = recipe.model_id === 'laion400m' ? 'laion400m-ldm' : recipe.model_id;
      if (!timelineModels.some(model => model.id === timelineId) || !recipe.parameters) throw new Error('This recipe is not supported.');
      if (controller.signal.aborted) return;
      setSavedRecipe(recipe); setSelectedId(timelineId);
      if (recipe.model_id === 'deepdream') { const network='network_id' in recipe.parameters ? recipe.parameters.network_id : 'bvlc-googlenet';setDreamNetwork(network);setDreamResolution(recipe.parameters.width === 1024 && deepdreamNetworkLimits(network).sizes.includes(1024) ? 1024 : 512); setUploadedSource(null); }
      if (recipe.model_id === 'controlnet') { setControlnetMode('control_mode' in recipe.parameters && recipe.parameters.control_mode === 'qr-monster' ? 'qr-monster' : 'canny'); setControlnetSource(null); }
      setRecipeMessage(recipe.requires_source ? 'Recipe loaded. Upload the source image again, or recreate your drawing, before generating.' : 'Recipe loaded. Review the settings, then generate.');
    }).catch(error => {if (!controller.signal.aborted) setRecipeMessage(error.message);});
    return () => {controller.abort();session.dispose();unsubscribe();};
  }, []);

  useEffect(() => subscribeAccountSessionChanged(detail => {
    if (!detail.identityChanged) return;
    // Remount upload/drawing owners so in-flight private work is aborted and
    // late child callbacks cannot restore the previous principal's selection.
    setUploadedSource(null); setDreamResolution(512); setDreamNetwork('bvlc-googlenet'); setResolutionNotice(''); setTextureSources({}); setTexturePending({});
    setSourcePending(false);
    setControlnetSource(null);
    setControlnetMode('canny');
    setControlnetSourcePending(false);
    setPix2pixSelection(INITIAL_PIX2PIX_SELECTION);
    setAccountEpoch(epoch => epoch + 1);
  }), []);

  useEffect(() => {
    const rail = timelineRail.current;
    if (!rail) return;
    const revealSelection = () => {
      const node = rail.querySelector<HTMLElement>('[aria-current="true"]');
      if (!node) return;
      const viewport = rail.getBoundingClientRect(), selected = node.getBoundingClientRect();
      const margin = 48; // Keep the selection clear of the edge controls and fade.
      if (selected.left < viewport.left + margin || selected.right > viewport.right - margin) {
        rail.scrollTo({ left: rail.scrollLeft + selected.left - viewport.left - (viewport.width - selected.width) / 2, behavior: 'instant' });
      }
    };
    revealSelection();
    const observer = new ResizeObserver(revealSelection);
    observer.observe(rail);
    return () => observer.disconnect();
  }, [selectedId]);

  useEffect(() => {
    const rail = timelineRail.current;
    if (!rail) return;
    const updateEdges = () => {
      // Tolerate fractional pixels and elastic overscroll at either end.
      const earlier = rail.scrollLeft > 1;
      const later = rail.scrollWidth - rail.clientWidth - rail.scrollLeft > 1;
      if ((!earlier && document.activeElement === earlierButton.current)
        || (!later && document.activeElement === laterButton.current)) {
        rail.focus({ preventScroll: true });
      }
      setScrollable(current => current.earlier === earlier && current.later === later
        ? current : { earlier, later });
    };
    updateEdges();
    rail.addEventListener('scroll', updateEdges, { passive: true });
    const observer = new ResizeObserver(updateEdges);
    observer.observe(rail);
    for (const group of rail.children) observer.observe(group);
    return () => { rail.removeEventListener('scroll', updateEdges); observer.disconnect(); };
  }, []);

  function scrollTimeline(direction: -1 | 1) {
    const rail = timelineRail.current;
    if (!rail) return;
    setContextAnchor(null);
    rail.scrollBy({
      left: direction * rail.clientWidth * .75,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }

  useEffect(() => {
    const reposition = () => setContextAnchor(current => {
      if (!current) return null;
      const button = timelineRail.current?.querySelector<HTMLButtonElement>(`[data-timeline-model="${current.id}"]`);
      if (!button) return null;
      const bounds = button.getBoundingClientRect();
      if (bounds.bottom < 0 || bounds.top > window.innerHeight) return null;
      return { id: current.id, left: Math.max(12, Math.min(bounds.left, window.innerWidth - 292)), top: bounds.bottom + 8 };
    });
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setContextAnchor(null); };
    window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('scroll', reposition, true); window.removeEventListener('resize', reposition); window.removeEventListener('keydown', escape); };
  }, []);

  function showContext(id: string, button: HTMLButtonElement) {
    const bounds = button.getBoundingClientRect();
    setContextAnchor({ id, left: Math.max(12, Math.min(bounds.left, window.innerWidth - 292)), top: bounds.bottom + 8 });
  }

  function modelInfo(id: string) {
    return <div className={styles.modelInfo} data-model-info>
      {timelineModels.map(model => <div key={model.id} className={model.id === id ? styles.infoActive : styles.infoSizer}
        aria-hidden={model.id === id ? undefined : true} inert={model.id !== id}>
        <p>{model.summary}</p><a href={model.source} target="_blank" rel="noreferrer">Original project <span aria-hidden="true">↗</span></a>
      </div>)}
    </div>;
  }

  function launch(id: string, alignment: ScrollLogicalPosition = 'nearest') {
    setSelectedId(id);
    setContextAnchor(null);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('model', id);
      if (url.searchParams.has('saved')) url.searchParams.delete('saved');
      window.history.replaceState(null, '', url.toString());
    } catch { /* Ignore history restrictions in synthetic contexts. */ }
    requestAnimationFrame(() => {
      sandboxHeading.current?.focus({ preventScroll: true });
      sandboxHeading.current?.scrollIntoView({ behavior: 'instant', block: alignment });
    });
  }

  const modelSelector = <MobileModelSelector key={selectedId} selectedId={selectedId} onSelect={id => launch(id, 'start')} />;

  return <>
    <section className={styles.explore} aria-labelledby="timeline-heading" onKeyDown={event => {
      if (event.key === 'Escape') { setContextAnchor(null); event.stopPropagation(); }
    }}>
      <h2 id="timeline-heading" className={styles.srOnly}>Model timeline</h2>
      <p id="timeline-help" className={styles.srOnly}>The yellow indicator marks the model loaded in the sandbox. Select a model to open it below. Hover or focus for a brief description.</p>
      <div className={styles.railFrame}>
      <div ref={timelineRail} id="model-timeline-rail" className={styles.rail} role="group" tabIndex={-1} aria-label="Model timeline, grouped by year" aria-describedby="timeline-help">
        {years.map(year => <div className={styles.yearGroup} key={year}>
          <div className={styles.year}>{year}</div>
          <div className={styles.nodes}>{timelineModels.filter(model => model.year === year).map(model =>
            <button key={model.id} type="button" className={`${styles.node} ${model.id === selectedId ? styles.selected : ''}`}
              data-timeline-model={model.id}
              aria-describedby={contextAnchor?.id === model.id ? 'model-context' : undefined} aria-current={selectedId === model.id ? 'true' : undefined} aria-label={`Explore ${model.name}`}
              onMouseEnter={event => showContext(model.id, event.currentTarget)} onMouseLeave={() => setContextAnchor(null)}
              onFocus={event => showContext(model.id, event.currentTarget)} onBlur={() => setContextAnchor(null)} onClick={() => launch(model.id)}>
              <span className={styles.dot} aria-hidden="true" /><span>{model.shortName}</span>
            </button>)}</div>
        </div>)}
      </div>
      <div className={`${styles.railEdge} ${styles.railEdgeEarlier}`} hidden={!scrollable.earlier}>
        <button ref={earlierButton} type="button" className={styles.railScroll} aria-label="Scroll to earlier models" aria-controls="model-timeline-rail" onClick={() => scrollTimeline(-1)}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3 5 8l5 5" stroke="currentColor" strokeWidth="1.5" /></svg>
        </button>
      </div>
      <div className={`${styles.railEdge} ${styles.railEdgeLater}`} hidden={!scrollable.later}>
        <button ref={laterButton} type="button" className={styles.railScroll} aria-label="Scroll to later models" aria-controls="model-timeline-rail" onClick={() => scrollTimeline(1)}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.5" /></svg>
        </button>
      </div>
      </div>
      {context && contextAnchor ? <div id="model-context" className={styles.timelineTooltip} role="tooltip" style={{ left: contextAnchor.left, top: contextAnchor.top }}>{context.summary.match(/^.*?[.!?](?:\s|$)/)?.[0] ?? context.summary}</div> : null}
    </section>

    <section id="sandbox" className={styles.sandbox} aria-labelledby="sandbox-heading" data-selected-model={selectedId}>
      <div className={styles.sandboxBody}>
      {recipeMessage && (!savedRecipe || selectedId === (savedRecipe.model_id === 'laion400m' ? 'laion400m-ldm' : savedRecipe.model_id)) ? <p role="status">{recipeMessage}</p> : null}
      <LiveSd14 catalog={sharedCatalog} savedRecipe={savedRecipe} active={selectedId === 'sd-1-4'} headingRef={sandboxHeading} headingControl={modelSelector} modelInfo={modelInfo('sd-1-4')} />
      <LiveSd14 catalog={sharedCatalog} savedRecipe={savedRecipe} modelId="sdxl" active={selectedId === 'sdxl'} headingRef={sandboxHeading} headingControl={modelSelector} modelInfo={modelInfo('sdxl')} />
      <LiveSd14 catalog={sharedCatalog} savedRecipe={savedRecipe} modelId="laion400m" active={selectedId === 'laion400m-ldm'} headingRef={sandboxHeading} headingControl={modelSelector} modelInfo={modelInfo('laion400m-ldm')} />
      <LiveSd14 catalog={sharedCatalog} savedRecipe={savedRecipe} modelId="dcgan" active={selectedId === 'dcgan'} headingRef={sandboxHeading} headingControl={modelSelector} modelInfo={modelInfo('dcgan')} />
      {(['draw', 'original-vae'] as const).map(id => <LiveSd14 catalog={sharedCatalog} key={id} savedRecipe={savedRecipe} modelId={id} active={selectedId === id} headingRef={sandboxHeading} headingControl={modelSelector} modelInfo={modelInfo(id)} />)}
      <LiveSd14 catalog={sharedCatalog} savedRecipe={savedRecipe} modelId="ganbreeder" active={selectedId === 'ganbreeder'} headingRef={sandboxHeading} headingControl={modelSelector} modelInfo={modelInfo('ganbreeder')} />
      <LiveSd14 catalog={sharedCatalog} savedRecipe={savedRecipe} modelId="biggan" active={selectedId === 'biggan'} headingRef={sandboxHeading} headingControl={modelSelector} modelInfo={modelInfo('biggan')} />
      <LiveSd14 catalog={sharedCatalog} savedRecipe={savedRecipe} modelId="stylegan" active={selectedId === 'stylegan'} headingRef={sandboxHeading} headingControl={modelSelector} modelInfo={modelInfo('stylegan')} />
      <LiveSd14 catalog={sharedCatalog} savedRecipe={savedRecipe} modelId="pix2pix" active={selectedId === 'pix2pix'} headingRef={sandboxHeading} headingControl={modelSelector} modelInfo={modelInfo('pix2pix')}
        imageInput={{ presetId: pix2pixSelection.presetId, sourceId: pix2pixSelection.source?.source_image_id ?? (pix2pixSelection.mode === 'facades' ? 'pix2pix-facades-testb-1' : ''), sourceSha: pix2pixSelection.source?.sha256 ?? (pix2pixSelection.mode === 'facades' ? 'bb008b2e9d1a9a57e47be87512a693b100d6167c8d054dd6a64b31f1e999f55d' : undefined), pending: pix2pixSelection.pending || (savedRecipe?.model_id === 'pix2pix' && !pix2pixSelection.source),
          controls: disabled => <Pix2pixWorkspace key={`account-${accountEpoch}-${savedRecipe?.preset_id ?? "default"}`} disabled={disabled} initialPresetId={savedRecipe?.model_id === 'pix2pix' ? savedRecipe.preset_id : undefined} onSelectionChange={setPix2pixSelection} />,
          preview: <div className={styles.emptyResult}><p>Draw or upload an outline, save it, then generate its photograph.</p></div> }} />
      {(['efros-leung', 'image-quilting'] as const).map(id => {
        const source = textureSources[id] ?? null;
        return <LiveSd14 catalog={sharedCatalog} key={id} savedRecipe={savedRecipe} modelId={id} active={selectedId === id} headingRef={sandboxHeading} headingControl={modelSelector} modelInfo={modelInfo(id)}
          browserRunner={<BrowserTextureRunner key={accountEpoch} algorithm={id} uploadedPreviewUrl={source?.preview_url ?? null} />}
          imageInput={{ presetId: `${id}-128-v1`, sourceId: source?.source_image_id ?? '', sourceSha: source?.sha256, pending: texturePending[id] || !source,
            controls: disabled => <SourceUploadControls key={`account-${accountEpoch}-${id}`} purpose="texture" uploaded={source} selected={Boolean(source)} disabled={disabled}
              onSelect={value => setTextureSources(current => ({ ...current, [id]: value }))} onRemove={() => setTextureSources(current => ({ ...current, [id]: null }))}
              onPendingChange={texturePendingHandlers[id]} />,
            preview: source ? <figure className={styles.figure} aria-label="Selected texture sample"><div className={styles.imageFrame}><img src={source.preview_url} alt="Uploaded texture sample" width={source.width} height={source.height} /></div><figcaption><span>Texture sample</span><span>{source.width} × {source.height}</span></figcaption></figure>
              : null }} />;
      })}
      <LiveSd14 catalog={sharedCatalog} savedRecipe={savedRecipe} modelId="deepdream" active={selectedId === 'deepdream'} headingRef={sandboxHeading} headingControl={modelSelector}
        modelInfo={modelInfo('deepdream')}
        imageInput={{ onNetworkChange: network => {setDreamNetwork(network);if(!deepdreamNetworkLimits(network).sizes.includes(dreamResolution)){setDreamResolution(512);setUploadedSource(null);setResolutionNotice('This network uses 512 × 512. Upload an image for this resolution. Your previous upload has been kept.');}}, outputSize: dreamResolution, sourceId: uploadedSource?.source_image_id ?? '', sourceSha: uploadedSource?.sha256, pending: sourcePending || !uploadedSource || uploadedSource.width !== dreamResolution,
          resolutionControl: disabled => <><div style={{marginTop:14}}><label htmlFor="deepdream-resolution">Resolution</label><select id="deepdream-resolution" value={dreamResolution} disabled={disabled || sourcePending} onChange={event => { setDreamResolution(Number(event.target.value) as 512 | 1024); setUploadedSource(null); setResolutionNotice('Upload an image for this resolution. Your previous upload has been kept.'); }}>{deepdreamNetworkLimits(dreamNetwork).sizes.map(size=><option key={size} value={size}>{size} × {size}</option>)}</select></div>
            {resolutionNotice ? <p className={styles.status} role="status">{resolutionNotice}</p> : null}
            </>,
          controls: disabled => <SourceUploadControls key={`account-${accountEpoch}-${dreamResolution}`} resolution={dreamResolution} uploaded={uploadedSource} selected={Boolean(uploadedSource)} disabled={disabled}
              onSelect={source => { setUploadedSource(source); setResolutionNotice(''); }} onRemove={() => setUploadedSource(null)} onPendingChange={setSourcePending} />,
          preview: uploadedSource ? <figure className={styles.figure} aria-label="Selected source image">
            <div className={styles.imageFrame}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={uploadedSource.preview_url} alt="Source image: your uploaded photograph, center cropped." width={uploadedSource.width} height={uploadedSource.height} />
            </div>
            <figcaption><span>Source image · Uploaded image</span><span>{uploadedSource.width} × {uploadedSource.height}</span></figcaption>
            <p>Your uploaded image, center-cropped and resized to {uploadedSource.width} × {uploadedSource.height}.</p>
          </figure> : <div className={styles.emptyResult}><p>Upload an image to explore DeepDream.</p></div> }} />
      <LiveSd14 catalog={sharedCatalog} savedRecipe={savedRecipe} modelId="controlnet" active={selectedId === 'controlnet'} headingRef={sandboxHeading} headingControl={modelSelector}
        modelInfo={modelInfo('controlnet')}
        imageInput={{ presetId: controlnetMode === 'qr-monster' ? 'controlnet-qr-monster-512-20-v1' : 'controlnet-canny-512-20-v1', sourceId: controlnetSource?.source_image_id ?? '', sourceSha: controlnetSource?.sha256, pending: controlnetSourcePending || !controlnetSource,
          controls: disabled => <ControlnetSourceControls key={`account-${accountEpoch}-controlnet`} mode={controlnetMode} onModeChange={setControlnetMode} uploaded={controlnetSource} disabled={disabled}
              onSelect={setControlnetSource} onRemove={() => setControlnetSource(null)} onPendingChange={setControlnetSourcePending} />,
          preview: controlnetSource ? <figure className={styles.figure} aria-label="Selected ControlNet source image">
            <div className={styles.imageFrame}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={controlnetSource.preview_url} alt="Selected ControlNet control image." width={controlnetSource.width} height={controlnetSource.height} />
            </div>
            <figcaption><span>Control image · uploaded source</span><span>{controlnetSource.width} × {controlnetSource.height}</span></figcaption>
            <p>{controlnetMode === 'canny' ? 'Edges from this image guide the generation.' : 'The light and dark areas of this image guide the pattern illusion.'}</p>
          </figure> : <div className={styles.emptyResult}><p>Upload an image and describe the result for ControlNet.</p></div> }} />
      {(['aligndraw', 'attngan-coco', 'disco-diffusion', 'dalle-mini', 'dalle-mega', 'vqgan-clip'] as const).map(id => <LiveSd14 catalog={sharedCatalog} savedRecipe={savedRecipe} key={id} modelId={id} active={selectedId === id} headingRef={sandboxHeading} headingControl={modelSelector} modelInfo={modelInfo(id)} />)}
      </div>
    </section>
  </>;
}
