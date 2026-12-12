'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { appPath } from '../../lib/app-path';
import { createSessionBootstrap } from '../../lib/session-bootstrap';
import type { UploadedSourceImage } from '../generation/SourceUploadControls';
import { parsePix2pixSource } from './Pix2pixEditor';
import { outlineDimensions } from './outline-image';
import styles from './Pix2pixEditor.module.css';

export type SketchKind = 'cats' | 'shoes' | 'handbags';
const LABELS = { cats: 'Cat', shoes: 'Shoe', handbags: 'Handbag' };
type Point = { x: number; y: number };
/** Original geometric drawing guides, not model outputs or recovered training examples. */
function outline(ctx: CanvasRenderingContext2D, kind: SketchKind) {
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 256, 256); ctx.strokeStyle = '#000'; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.beginPath();
  if (kind === 'cats') {
    ctx.moveTo(57, 107); ctx.lineTo(49, 37); ctx.lineTo(94, 72); ctx.quadraticCurveTo(128, 61, 161, 72); ctx.lineTo(207, 37); ctx.lineTo(199, 107);
    ctx.bezierCurveTo(226, 159, 181, 209, 128, 211); ctx.bezierCurveTo(73, 210, 30, 156, 57, 107); ctx.stroke();
    for (const x of [91, 165]) { ctx.beginPath(); ctx.ellipse(x, 126, 15, 8, 0, 0, Math.PI * 2); ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(120, 151); ctx.lineTo(136, 151); ctx.lineTo(128, 160); ctx.closePath(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(128, 160); ctx.lineTo(128, 174); ctx.moveTo(77, 158); ctx.lineTo(31, 146); ctx.moveTo(77, 167); ctx.lineTo(27, 168); ctx.moveTo(179, 158); ctx.lineTo(225, 146); ctx.moveTo(179, 167); ctx.lineTo(229, 168);
  } else if (kind === 'shoes') {
    ctx.moveTo(31, 173); ctx.lineTo(45, 95); ctx.quadraticCurveTo(71, 137, 91, 110); ctx.lineTo(113, 80); ctx.quadraticCurveTo(145, 128, 178, 145); ctx.quadraticCurveTo(225, 148, 226, 178); ctx.lineTo(222, 190); ctx.lineTo(31, 190); ctx.closePath();
    ctx.moveTo(33, 177); ctx.lineTo(222, 177); for (let n = 0; n < 4; n++) { ctx.moveTo(105 + n * 11, 107 + n * 10); ctx.lineTo(87 + n * 13, 127 + n * 7); }
  } else {
    ctx.moveTo(55, 99); ctx.lineTo(201, 99); ctx.lineTo(222, 208); ctx.lineTo(34, 208); ctx.closePath();
    ctx.moveTo(86, 102); ctx.bezierCurveTo(85, 26, 170, 26, 170, 102); ctx.moveTo(96, 102); ctx.bezierCurveTo(95, 41, 160, 41, 160, 102);
    ctx.moveTo(47, 181); ctx.lineTo(209, 181); ctx.rect(117, 121, 22, 13);
  }
  ctx.stroke();
}

export function Pix2pixSketch({ kind, disabled, active = true, onSourceChange, onPendingChange }: {
  kind: SketchKind; disabled: boolean; active?: boolean; onSourceChange: (source: UploadedSourceImage) => void; onPendingChange: (pending: boolean) => void;
}) {
  const uploadInput = useRef<HTMLInputElement>(null), uploadEpoch = useRef(0);
  const [importing, setImporting] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null), history = useRef<ImageData[]>([]);
  const gesture = useRef<{ id: number; last: Point; before: ImageData; dirty: boolean } | null>(null);
  const saved = useRef<UploadedSourceImage | null>(null), cleanup = useRef<string[]>([]);
  const services = useRef<{ session: ReturnType<typeof createSessionBootstrap>; controller: AbortController } | null>(null);
  const callbacks = useRef({ onSourceChange, onPendingChange });
  const [busy, setBusy] = useState(false), [dirty, setDirty] = useState(true), [error, setError] = useState<string | null>(null);
  const [tool, setTool] = useState<'pen' | 'eraser'>('pen'), [size, setSize] = useState(3), [undoCount, setUndoCount] = useState(0);
  const [starter, setStarter] = useState<'outline' | 'blank'>('outline'), [cursor, setCursor] = useState<Point | null>(null);
  const locked = disabled || busy || importing;
  const context = () => canvas.current?.getContext('2d', { willReadFrequently: true }) ?? null;
  useEffect(() => { callbacks.current = { onSourceChange, onPendingChange }; }, [onSourceChange, onPendingChange]);
  useEffect(() => {
    services.current = { session: createSessionBootstrap(), controller: new AbortController() };
    const ctx = context(); if (ctx) outline(ctx, kind);
    return () => { uploadEpoch.current++; services.current?.controller.abort(); services.current?.session.dispose(); services.current = null; };
  }, [kind]);
  useEffect(() => { if (!active) { uploadEpoch.current++; setImporting(false); } }, [active]);
  useEffect(() => { callbacks.current.onPendingChange(dirty || busy || importing); }, [dirty, busy, importing]);
  async function importOutline(file: File) {
    if (locked || !active || gesture.current) return;
    const epoch=++uploadEpoch.current;setError(null);
    if (!['image/png','image/jpeg','image/webp'].includes(file.type) || !file.size || file.size>4*1024*1024) {setError('Choose a PNG, JPEG or WebP outline up to 4 MiB.');return;}
    setImporting(true);callbacks.current.onPendingChange(true);
    let bitmap: ImageBitmap | null=null;
    try {
      outlineDimensions(await file.arrayBuffer(),file.type);
      if(epoch!==uploadEpoch.current)return;
      bitmap=await createImageBitmap(file);
      if(epoch!==uploadEpoch.current)return;
      if(!bitmap.width||!bitmap.height||bitmap.width*bitmap.height>40_000_000)throw new Error('Choose an outline up to 40 megapixels.');
      const ctx=context();if(!ctx)return;
      remember(ctx.getImageData(0,0,256,256));
      ctx.fillStyle='#fff';ctx.fillRect(0,0,256,256);
      const scale=Math.min(256/bitmap.width,256/bitmap.height),width=bitmap.width*scale,height=bitmap.height*scale;
      ctx.drawImage(bitmap,(256-width)/2,(256-height)/2,width,height);
      setCursor(null);changed();
    } catch(cause) {if(epoch===uploadEpoch.current)setError(cause instanceof Error?cause.message:'The outline could not be opened.');}
    finally {bitmap?.close();if(epoch===uploadEpoch.current)setImporting(false);}
  }
  function changed() { callbacks.current.onPendingChange(true); setDirty(true); setError(null); }
  function remember(pixels: ImageData) { history.current.push(pixels); if (history.current.length > 20) history.current.shift(); setUndoCount(history.current.length); }
  function reset(next = starter) {
    if (locked) return; const ctx = context(); if (!ctx) return;
    remember(ctx.getImageData(0, 0, 256, 256));
    if (next === 'outline') outline(ctx, kind); else { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 256, 256); }
    setStarter(next); setCursor(null); changed();
  }
  function undo() { if (locked) return; const pixels = history.current.pop(); if (!pixels) return; context()?.putImageData(pixels, 0, 0); setUndoCount(history.current.length); changed(); }
  function point(event: PointerEvent<HTMLCanvasElement>) { const rect = event.currentTarget.getBoundingClientRect(); return { x: Math.max(0, Math.min(255, (event.clientX - rect.left) * 256 / rect.width)), y: Math.max(0, Math.min(255, (event.clientY - rect.top) * 256 / rect.height)) }; }
  function stroke(a: Point, b: Point) {
    const ctx = context(); if (!ctx) return; ctx.strokeStyle = ctx.fillStyle = tool === 'pen' ? '#000' : '#fff'; ctx.lineWidth = tool === 'eraser' ? size * 4 : size; ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); if (a.x === b.x && a.y === b.y) { ctx.beginPath(); ctx.arc(a.x, a.y, ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill(); }
  }
  function down(event: PointerEvent<HTMLCanvasElement>) {
    if (locked || gesture.current || event.button !== 0) return; const ctx = context(); if (!ctx) return;
    event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); const current = point(event);
    gesture.current = { id: event.pointerId, last: current, before: ctx.getImageData(0, 0, 256, 256), dirty }; setCursor(null); changed(); stroke(current, current);
  }
  function move(event: PointerEvent<HTMLCanvasElement>) { const current = gesture.current; if (locked || !current || current.id !== event.pointerId) return; const next = point(event); stroke(current.last, next); current.last = next; }
  function finish(event: PointerEvent<HTMLCanvasElement>, cancel = false) {
    const current = gesture.current; if (!current || current.id !== event.pointerId) return; gesture.current = null;
    if (cancel || locked) { context()?.putImageData(current.before, 0, 0); setDirty(current.dirty); callbacks.current.onPendingChange(current.dirty); return; }
    remember(current.before); changed();
  }
  function keyboard(event: KeyboardEvent<HTMLCanvasElement>) {
    if (locked) return; if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); return; }
    const current = cursor ?? { x: 128, y: 128 }, step = event.shiftKey ? 16 : 4;
    if (event.key.startsWith('Arrow')) { event.preventDefault(); const next = { x: Math.max(0, Math.min(255, current.x + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0))), y: Math.max(0, Math.min(255, current.y + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0))) }; if (event.shiftKey) { const ctx = context(); if (ctx) { remember(ctx.getImageData(0, 0, 256, 256)); stroke(current, next); changed(); } } setCursor(next); }
    else if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); const ctx = context(); if (ctx) { remember(ctx.getImageData(0, 0, 256, 256)); stroke(current, current); setCursor(current); changed(); } }
  }
  async function save() {
    const current = services.current; if (locked || !dirty || gesture.current || !canvas.current || !current) return;
    setBusy(true); callbacks.current.onPendingChange(true); setError(null);
    try {
      await current.session.ensureReady(); const token = current.session.getToken(); if (!token) throw new Error('The session could not be prepared.');
      async function remove(id: string) { const response = await fetch(appPath(`/api/source-images?id=${encodeURIComponent(id)}`), { method: 'DELETE', credentials: 'same-origin', cache: 'no-store', headers: { 'X-CSRF-Token': token! }, signal: current!.controller.signal }); if (!response.ok && response.status !== 404) throw new Error('The previous draft could not be removed. Try saving again.'); }
      for (const id of [...cleanup.current]) { await remove(id); cleanup.current = cleanup.current.filter(value => value !== id); }
      const blob = await new Promise<Blob>((resolve, reject) => canvas.current!.toBlob(value => value ? resolve(value) : reject(new Error('The sketch could not be exported.')), 'image/png'));
      const response = await fetch(appPath('/api/source-images?purpose=pix2pix-edges'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'image/png', Accept: 'application/json', 'X-CSRF-Token': token }, body: blob, signal: current.controller.signal });
      if (!response.ok) { if (response.status === 403) current.session.reset(); throw new Error(`The sketch could not be saved (${response.status}). Your drawing is still here.`); }
      const source = parsePix2pixSource(await response.json()); if (current.controller.signal.aborted) return;
      const previous = saved.current; saved.current = source; callbacks.current.onSourceChange(source); setDirty(false);
      if (previous && previous.source_image_id !== source.source_image_id) { cleanup.current.push(previous.source_image_id); await remove(previous.source_image_id); cleanup.current = cleanup.current.filter(id => id !== previous.source_image_id); }
    } catch (cause) { if (!current.controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Saving was interrupted. Your sketch is still here.'); }
    finally { if (!current.controller.signal.aborted) setBusy(false); }
  }
  return <div className={styles.editor} data-pix2pix-sketch={kind}>
    <p>Draw or upload a {LABELS[kind].toLowerCase()} outline in black on white. Choose Use this sketch, then Generate image.</p>
    <div className={styles.tools}><button type="button" disabled={locked} aria-pressed={starter === 'outline'} onClick={() => reset('outline')}>Outline guide</button><button type="button" disabled={locked} aria-pressed={starter === 'blank'} onClick={() => reset('blank')}>Blank canvas</button></div>
    <input ref={uploadInput} type="file" accept="image/png,image/jpeg,image/webp" aria-label={`Upload ${LABELS[kind].toLowerCase()} outline`} style={{display:'none'}} disabled={locked} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void importOutline(file);}} />
    <div className={styles.tools}><button type="button" disabled={locked} onClick={()=>uploadInput.current?.click()}>{importing?'Opening outline…':'Upload outline'}</button></div>
    <p>PNG, JPEG or WebP · up to 4 MiB and 40 megapixels. Fits the whole image on white; you can edit it before saving.</p>
    <div className={styles.canvasFrame}><canvas ref={canvas} width={256} height={256} className={`${styles.canvas} ${styles.sketchCanvas}`} tabIndex={locked ? -1 : 0} aria-disabled={locked} aria-label={`${LABELS[kind]} sketch canvas`} aria-describedby={`pix2pix-${kind}-help`} onPointerDown={down} onPointerMove={move} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)} onKeyDown={keyboard} onBlur={() => setCursor(null)} />{cursor ? <span className={styles.sketchCursor} aria-hidden="true" style={{ left: `${cursor.x / 256 * 100}%`, top: `${cursor.y / 256 * 100}%` }} /> : null}</div>
    <div className={styles.tools} aria-label={`${LABELS[kind]} drawing tools`}><button type="button" disabled={locked} aria-pressed={tool === 'pen'} onClick={() => setTool('pen')}>Pen</button><button type="button" disabled={locked} aria-pressed={tool === 'eraser'} onClick={() => setTool('eraser')}>Eraser</button><select aria-label="Pen width" value={size} disabled={locked} onChange={event => setSize(Number(event.target.value))}><option value={1}>Fine</option><option value={3}>Medium</option><option value={6}>Thick</option></select><button type="button" disabled={locked || !undoCount} onClick={undo}>Undo</button></div>
    <p id={`pix2pix-${kind}-help`}>Drag to draw. Keyboard: arrows move, Shift + arrows draw, Space adds a dot, Ctrl/⌘ Z undoes.</p>
    <div className={styles.actions}><button type="button" disabled={locked} onClick={() => reset()}>Reset sketch</button><button type="button" className={styles.save} disabled={locked || !dirty} onClick={() => void save()}>{busy ? 'Saving…' : 'Use this sketch'}</button></div>
    <p role="status">{importing ? 'Opening your outline…' : busy ? 'Saving your sketch…' : dirty ? 'Unsaved sketch. Use this sketch before generating.' : 'Sketch ready. Generate image to see the result.'}</p>{error ? <p role="alert">{error}</p> : null}
    <p className={styles.credit}>Outline guides drawn for this sandbox. Private saved sketches expire after 24 hours.</p>
  </div>;
}
