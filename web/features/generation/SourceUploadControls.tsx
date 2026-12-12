'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createSessionBootstrap } from '../../lib/session-bootstrap';
import { sourceMutation } from '../../lib/source-mutation';
import { appPath, sourcePreviewPath } from '../../lib/app-path';
import uploadStyles from './SourceUploadControls.module.css';
import styles from '../timeline/timeline.module.css';

export type UploadedSourceImage = {
  source_image_id: string; sha256: string; width: 512 | 1024; height: 512 | 1024; byte_size: number;
  media_type: string; expires_at: string; preview_url: string;
};
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function parseSource(value: unknown): UploadedSourceImage {
  if (!value || typeof value !== 'object') throw new Error('The upload response was invalid.');
  const source = value as UploadedSourceImage;
  if (typeof source.source_image_id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(source.source_image_id)
    || typeof source.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(source.sha256)
    || ![512, 1024].includes(source.width) || source.height !== source.width || !Number.isInteger(source.byte_size) || source.byte_size <= 0
    || source.media_type !== 'image/png' || !Number.isFinite(Date.parse(source.expires_at)) || Date.parse(source.expires_at) <= Date.now()) {
    throw new Error('The upload response was invalid.');
  }
  return { ...source, preview_url: sourcePreviewPath(source.preview_url, source.source_image_id, window.location.origin) };
}

export function SourceUploadControls({ uploaded, disabled, purpose = 'deepdream', resolution = 512, uploadLabel = 'Upload image', onSelect, onRemove, onPendingChange }: {
  uploaded: UploadedSourceImage | null; selected: boolean; disabled: boolean; purpose?: 'deepdream' | 'controlnet-canny' | 'texture' | 'img2img'; resolution?: 512 | 1024; uploadLabel?: string;
  onSelect: (source: UploadedSourceImage) => void; onRemove: () => void; onPendingChange: (pending: boolean) => void;
}) {
  const panelId=useId(), container=useRef<HTMLDivElement>(null), toggle=useRef<HTMLButtonElement>(null);
  const [open,setOpen]=useState(false), [loading,setLoading]=useState(false);
  const expectedSize=['deepdream', 'img2img'].includes(purpose) ? resolution : 512;
  const input = useRef<HTMLInputElement>(null);
  const services = useRef<{ session: ReturnType<typeof createSessionBootstrap>; controller: AbortController; pending: boolean } | null>(null);
  const [pending, setPending] = useState<'upload' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ownedSources, setOwnedSources] = useState<UploadedSourceImage[] | null>(null);

  useEffect(() => {
    const current = { session: createSessionBootstrap(), controller: new AbortController(), pending: false };
    services.current = current;
    return () => { services.current = null; current.controller.abort(); current.session.dispose(); onPendingChange(false); };
  }, [onPendingChange]);

  useEffect(() => {
    if (!open) return;
    const controller=new AbortController(), current=services.current;
    setOwnedSources(null);setLoading(true);
    void (async()=>{
      if(!current)throw new Error('The session could not be prepared.');
      await current.session.ensureReady();
      if(controller.signal.aborted || services.current!==current)return;
      const response=await fetch(appPath('/api/source-images'),{credentials:'same-origin',cache:'no-store',signal:controller.signal});
      if(!response.ok)throw new Error('Your uploaded images could not be loaded. Close and reopen to try again.');
      const body:unknown=await response.json();
      if(!body || typeof body!=='object' || !('sources' in body) || !Array.isArray(body.sources))throw new Error('The uploaded image list was invalid.');
      const sources=body.sources.map(parseSource);
      if(!controller.signal.aborted && services.current===current)setOwnedSources(sources);
    })().catch(cause=>{if(!controller.signal.aborted && services.current===current)setError(cause instanceof Error?cause.message:'Your uploads could not be loaded.');}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    const outside=(event:globalThis.PointerEvent)=>{if(!container.current?.contains(event.target as Node))setOpen(false);};
    const escape=(event:globalThis.KeyboardEvent)=>{if(event.key==='Escape'){setOpen(false);toggle.current?.focus();}};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return ()=>{controller.abort();document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[open]);

  async function mutate(kind: 'upload' | 'delete', file?: File, existing?: UploadedSourceImage) {
    const current = services.current;
    const target = existing ?? uploaded;
    if (!current || current.pending || disabled || (kind === 'delete' && !target)) return;
    if (existing && !ownedSources?.some(source => source.source_image_id === existing.source_image_id)) return;
    setError(null); setNotice(null);
    if (kind === 'upload' && (!file || !TYPES.has(file.type) || file.size === 0 || file.size > MAX_INPUT_BYTES)) {
      setError('Choose a JPEG, PNG or WebP image up to 4 MiB. No source selection was changed.');
      return;
    }
    current.pending = true; setPending(kind); onPendingChange(true);
    try {
      const expectedSize = ['deepdream', 'img2img'].includes(purpose) ? resolution : 512;
      const uploadUrl = purpose === 'img2img' ? `/api/source-images?purpose=${expectedSize === 1024 ? 'img2img-1024' : 'img2img'}` : purpose === 'deepdream' ? (expectedSize === 1024 ? '/api/source-images?purpose=deepdream-1024' : '/api/source-images') : `/api/source-images?purpose=${encodeURIComponent(purpose)}`;
      const response = await sourceMutation(current.session, appPath(kind === 'upload' ? uploadUrl : `/api/source-images?id=${encodeURIComponent(target!.source_image_id)}`), {
        method: kind === 'upload' ? 'POST' : 'DELETE', credentials: 'same-origin', cache: 'no-store',
        headers: { Accept: 'application/json', ...(file ? { 'Content-Type': file.type } : {}) },
        body: file, signal: current.controller.signal,
      });
      if (!response.ok) {
        if (response.status === 403) current.session.reset();
        const details: unknown = await response.json().catch(() => null);
        const serverMessage = details && typeof details === 'object' && 'error' in details
          && details.error && typeof details.error === 'object' && 'message' in details.error
          && typeof details.error.message === 'string' ? details.error.message.slice(0, 300) : null;
        if (kind === 'upload' && response.status === 429 && serverMessage?.includes('You can keep 30 source images.')) setOpen(true);
        throw new Error(response.status === 413 ? 'The image is too large. Choose one up to 4 MiB.'
          : response.status === 415 ? 'Choose a JPEG, PNG or WebP image.' : serverMessage ?? `The ${kind} failed (status ${response.status}).`);
      }
      if (kind === 'upload') {
        const source = parseSource(await response.json());
        if (source.width !== expectedSize) throw new Error('The uploaded image resolution did not match your selection.');
        if (services.current !== current) return;
        onSelect(source); setOpen(false); setOwnedSources(null); setNotice('Upload ready. Choose Generate image when you are ready.');
      } else {
        if (services.current !== current) return;
        if (uploaded?.source_image_id === target!.source_image_id) onRemove();
        setOwnedSources(sources => sources?.filter(source => source.source_image_id !== target!.source_image_id) ?? null);
        setNotice(existing ? 'Uploaded source deleted. You can upload another image.' : 'Uploaded source deleted.');
      }
    } catch (cause) {
      if (services.current === current) setError(`${cause instanceof Error ? cause.message : 'The request was interrupted.'} Please try uploading again. Your current source selection was kept.`);
    } finally {
      if (services.current === current) { current.pending = false; setPending(null); onPendingChange(false); }
    }
  }

  return <div ref={container} className={uploadStyles.root}>
    <input ref={input} className={styles.srOnly} tabIndex={-1} type="file" accept="image/jpeg,image/png,image/webp" aria-label="Upload a source image"
      disabled={disabled || Boolean(pending)} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void mutate('upload', file); }} />
    <div className={styles.runActions}>
      <button type="button" disabled={disabled || Boolean(pending)} onClick={() => input.current?.click()}>{pending === 'upload' ? 'Uploading…' : uploadLabel}</button>
      <button ref={toggle} type="button" aria-expanded={open} aria-controls={panelId} disabled={disabled || Boolean(pending)} onClick={()=>{setError(null);setOpen(value=>!value);}}>Your uploads</button>
    </div>
    {open ? <div id={panelId} className={uploadStyles.panel} role="region" aria-label="Your uploaded images">
      <p>Private uploads are kept for 24 hours.</p>
      {loading ? <p role="status">Loading your uploads…</p> : null}
      {ownedSources?.length===0 ? <p>No uploaded images yet.</p> : null}
      {ownedSources?.map((source,index)=><div key={source.source_image_id} className={uploadStyles.row}>
        <img src={source.preview_url} alt={`Uploaded image ${index+1}`} width={56} height={56} />
        <div><span>{source.width} × {source.height}{uploaded?.source_image_id===source.source_image_id ? ' · selected' : ''}</span>
          <button type="button" disabled={disabled || Boolean(pending) || source.width!==expectedSize || Date.parse(source.expires_at)<=Date.now()} aria-label={`Select uploaded image ${index+1}`} onClick={()=>{if(source.width!==expectedSize || Date.parse(source.expires_at)<=Date.now())return;onSelect(source);setOpen(false);toggle.current?.focus();setNotice('Upload ready. Choose Generate image when you are ready.');}}>Select</button>
          {source.width!==expectedSize ? <small>Requires {source.width} × {source.height} resolution.</small> : null}
        </div>
        <button type="button" disabled={disabled || Boolean(pending)} aria-label={`Remove uploaded image ${index+1}`} onClick={()=>void mutate('delete',undefined,source)}>Remove</button>
      </div>)}
    </div> : null}
    <p className={styles.status}>JPEG, PNG or WebP · up to 4 MiB. Images are center-cropped to {expectedSize} × {expectedSize}.{purpose === 'deepdream' && resolution === 1024 ? ' Upload an image at least 1024 × 1024.' : ''} Private uploads are kept for 24 hours.</p>
    {pending ? <p className={styles.status} role="status">{pending === 'upload' ? 'Preparing your source image…' : 'Deleting your uploaded source…'}</p> : null}
    {notice ? <p className={styles.status} role="status">{notice}</p> : null}
    {error ? <p className={styles.status} role="alert">{error}</p> : null}
  </div>;
}
