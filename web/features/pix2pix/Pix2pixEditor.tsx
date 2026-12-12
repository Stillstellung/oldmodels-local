'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { createSessionBootstrap } from '../../lib/session-bootstrap';
import { appPath, sourcePreviewPath } from '../../lib/app-path';
import type { UploadedSourceImage } from '../generation/SourceUploadControls';
import palette from '../../../public/sources/pix2pix/palette.json';
import examples from '../../../public/sources/pix2pix/editor-examples.json';
import styles from './Pix2pixEditor.module.css';

export type Pix2pixEditorProps = {
  disabled: boolean;
  /** null selects the unchanged original test/1.jpg source. */
  onSourceChange: (source: UploadedSourceImage | null) => void;
  /** true while loading, saving, or containing unsaved edits: disable Generate. */
  onPendingChange: (pending: boolean) => void;
};
type Point = { x: number; y: number };
type Gesture = { pointer: number; start: Point; last: Point; before: ImageData; wasDirty: boolean };
const SIZE = 256;
const FIRST = examples.examples[0];
const WALL = palette.colors.find(color => color.id === 'wall')!;

export function parsePix2pixSource(value: unknown): UploadedSourceImage {
  if (!value || typeof value !== 'object') throw new Error('The saved layout response was invalid.');
  const item = value as UploadedSourceImage;
  if (!/^upload-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(item.source_image_id)
    || !/^[0-9a-f]{64}$/.test(item.sha256) || item.width !== 512 || item.height !== 512
    || item.media_type !== 'image/png' || !Number.isInteger(item.byte_size) || item.byte_size < 1 || item.byte_size > 1024 * 1024
    || !(Date.parse(item.expires_at) > Date.now())) throw new Error('The saved layout response was invalid.');
  return { ...item, preview_url: sourcePreviewPath(item.preview_url, item.source_image_id, window.location.origin) };
}

/** 256px opaque label canvas. No photos, arbitrary colors, or smoothing are added. */
export function Pix2pixEditor({ disabled, onSourceChange, onPendingChange }: Pix2pixEditorProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const history = useRef<{ pixels: ImageData; example: string }[]>([]);
  const saved = useRef<UploadedSourceImage | null>(null);
  const cleanup = useRef<string[]>([]);
  const imageRequest = useRef(0);
  const callbacks = useRef({ onSourceChange, onPendingChange });
  const session = useRef<ReturnType<typeof createSessionBootstrap> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const [example, setExample] = useState(FIRST.id);
  const [color, setColor] = useState('window');
  const [tool, setTool] = useState<'rectangle' | 'brush'>('rectangle');
  const [brush, setBrush] = useState(8);
  const [undoCount, setUndoCount] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<'load' | 'save' | null>('load');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [keyboardCursor, setKeyboardCursor] = useState<Point | null>(null);
  const helpId = useId();
  const locked = disabled || busy !== null;
  const activeColor = palette.colors.find(entry => entry.id === color)!;

  useEffect(() => { callbacks.current = { onSourceChange, onPendingChange }; }, [onSourceChange, onPendingChange]);
  useEffect(() => {
    session.current = createSessionBootstrap(); controller.current = new AbortController();
    loadExample(FIRST.id, true);
    return () => {
      imageRequest.current++; controller.current?.abort(); session.current?.dispose();
      callbacks.current.onPendingChange(false);
    };
  }, []);
  useEffect(() => { callbacks.current.onPendingChange(dirty || busy !== null); }, [dirty, busy]);

  function context() { return canvas.current?.getContext('2d', { willReadFrequently: true }) ?? null; }
  function remember(before: ImageData) {
    history.current.push({ pixels: before, example }); if (history.current.length > 20) history.current.shift();
    setUndoCount(history.current.length);
  }
  function changed() { callbacks.current.onPendingChange(true); setDirty(true); setError(null); setNotice('Layout changed. Use this layout before generating.'); }

  function loadExample(id: string, initial = false) {
    if (id === 'blank-wall') { blank(); return; }
    const selected = examples.examples.find(entry => entry.id === id); if (!selected) return;
    const version = ++imageRequest.current;
    setBusy('load'); setError(null); callbacks.current.onPendingChange(true);
    const image = new Image();
    image.onload = () => {
      if (version !== imageRequest.current) return;
      const ctx = context(); if (!ctx) return;
      if (!initial) remember(ctx.getImageData(0, 0, SIZE, SIZE));
      ctx.imageSmoothingEnabled = false; ctx.drawImage(image, 0, 0, SIZE, SIZE);
      setExample(id); setBusy(null); setKeyboardCursor(null);
      if (initial) { setDirty(false); setNotice('Draw over an example, or start with a blank wall.'); }
      else changed();
    };
    image.onerror = () => {
      if (version !== imageRequest.current) return;
      setBusy(null); setDirty(true); setError('This example could not load. Choose another example or start with a blank wall.');
    };
    image.src = appPath(selected.url);
  }

  function coordinates(event: PointerEvent<HTMLCanvasElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(255, Math.floor((event.clientX - rect.left) * SIZE / rect.width))),
      y: Math.max(0, Math.min(255, Math.floor((event.clientY - rect.top) * SIZE / rect.height))) };
  }
  function stroke(a: Point, b: Point) {
    const ctx = context(); if (!ctx) return;
    ctx.fillStyle = activeColor.hex;
    const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y), 1);
    for (let step = 0; step <= steps; step++) {
      const x = Math.round(a.x + (b.x - a.x) * step / steps), y = Math.round(a.y + (b.y - a.y) * step / steps);
      ctx.fillRect(x - Math.floor(brush / 2), y - Math.floor(brush / 2), brush, brush);
    }
  }
  function pointerDown(event: PointerEvent<HTMLCanvasElement>) {
    if (locked || gesture.current || event.button !== 0) return;
    event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
    const ctx = context(); if (!ctx) return;
    const point = coordinates(event);
    gesture.current = { pointer: event.pointerId, start: point, last: point, before: ctx.getImageData(0, 0, SIZE, SIZE), wasDirty: dirty };
    setDirty(true); callbacks.current.onPendingChange(true);
    setKeyboardCursor(null);
    if (tool === 'brush') stroke(point, point);
  }
  function pointerMove(event: PointerEvent<HTMLCanvasElement>) {
    const current = gesture.current; if (!current || locked || current.pointer !== event.pointerId) return;
    const ctx = context(); if (!ctx) return;
    const point = coordinates(event);
    if (tool === 'rectangle') {
      ctx.putImageData(current.before, 0, 0); ctx.fillStyle = activeColor.hex;
      ctx.fillRect(Math.min(current.start.x, point.x), Math.min(current.start.y, point.y), Math.abs(point.x - current.start.x) + 1, Math.abs(point.y - current.start.y) + 1);
    } else stroke(current.last, point);
    current.last = point;
  }
  function finish(event: PointerEvent<HTMLCanvasElement>, cancel = false) {
    const current = gesture.current; if (!current || current.pointer !== event.pointerId) return;
    gesture.current = null;
    const ctx = context(); if (!ctx) return;
    if (cancel || locked) { ctx.putImageData(current.before, 0, 0); setDirty(current.wasDirty); return; }
    if (tool === 'rectangle' && current.start.x === current.last.x && current.start.y === current.last.y) {
      ctx.fillStyle = activeColor.hex; ctx.fillRect(current.start.x, current.start.y, 16, 20);
    }
    remember(current.before); changed();
  }
  function undo() {
    if (locked) return;
    const previous = history.current.pop(); if (!previous) return;
    context()?.putImageData(previous.pixels, 0, 0); setExample(previous.example); setUndoCount(history.current.length); changed();
  }
  function blank() {
    if (locked) return;
    const ctx = context(); if (!ctx) return;
    remember(ctx.getImageData(0, 0, SIZE, SIZE)); ctx.fillStyle = WALL.hex; ctx.fillRect(0, 0, SIZE, SIZE); setExample('blank-wall'); setKeyboardCursor(null); changed();
  }
  function keyboard(event: KeyboardEvent<HTMLCanvasElement>) {
    if (locked) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); return; }
    const current = keyboardCursor ?? { x: 112, y: 112 }; const distance = event.shiftKey ? 16 : 4;
    if (event.key.startsWith('Arrow')) {
      event.preventDefault();
      setKeyboardCursor({ x: Math.max(0, Math.min(240, current.x + (event.key === 'ArrowRight' ? distance : event.key === 'ArrowLeft' ? -distance : 0))),
        y: Math.max(0, Math.min(236, current.y + (event.key === 'ArrowDown' ? distance : event.key === 'ArrowUp' ? -distance : 0))) });
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault(); const ctx = context(); if (!ctx) return;
      remember(ctx.getImageData(0, 0, SIZE, SIZE)); ctx.fillStyle = activeColor.hex;
      ctx.fillRect(current.x, current.y, tool === 'rectangle' ? 16 : brush, tool === 'rectangle' ? 20 : brush);
      setKeyboardCursor(current); changed();
    }
  }

  async function save() {
    if (locked || gesture.current || !dirty || !canvas.current || !session.current) return;
    setBusy('save'); setError(null);
    const currentController = controller.current;
    try {
      await session.current.ensureReady(); const token = session.current.getToken();
      if (!token || currentController?.signal.aborted) throw new Error('The session could not be prepared.');
      async function remove(id: string) {
        const response = await fetch(appPath(`/api/source-images?id=${encodeURIComponent(id)}`), { method: 'DELETE', credentials: 'same-origin', cache: 'no-store', headers: { 'X-CSRF-Token': token! }, signal: currentController?.signal });
        if (!response.ok && response.status !== 404) throw new Error('The previous draft could not be removed. Try saving again.');
      }
      // Retry only cleanup already authorized by the preceding successful replacement.
      for (const id of [...cleanup.current]) { await remove(id); cleanup.current = cleanup.current.filter(value => value !== id); }
      // Original examples contain JPEG color noise. Saving creates an explicit
      // palette-normalized derivative; packaged originals remain untouched.
      const ctx = context(); if (!ctx) throw new Error('The drawing canvas is unavailable.');
      const pixels = ctx.getImageData(0, 0, SIZE, SIZE);
      for (let index = 0; index < pixels.data.length; index += 4) {
        let nearest = palette.colors[0].rgb, best = Infinity;
        for (const { rgb } of palette.colors) {
          const distance = (pixels.data[index] - rgb[0]) ** 2 + (pixels.data[index + 1] - rgb[1]) ** 2 + (pixels.data[index + 2] - rgb[2]) ** 2;
          if (distance < best) { best = distance; nearest = rgb; }
        }
        pixels.data.set([...nearest, 255], index);
      }
      ctx.putImageData(pixels, 0, 0);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.current!.toBlob(value => value ? resolve(value) : reject(new Error('The layout could not be exported.')), 'image/png'));
      const response = await fetch(appPath('/api/source-images?purpose=pix2pix'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'image/png', Accept: 'application/json', 'X-CSRF-Token': token }, body: blob, signal: currentController?.signal });
      if (!response.ok) {
        if (response.status === 403) session.current.reset();
        throw new Error(response.status === 429 ? 'Too many saved inputs. Remove an old upload before saving again.' : `The layout could not be saved (${response.status}). Your drawing is still here.`);
      }
      const source = parsePix2pixSource(await response.json()); if (currentController?.signal.aborted) return;
      const previous = saved.current; saved.current = source;
      callbacks.current.onSourceChange(source); setDirty(false); setNotice('Layout ready. Generate image to see your façade.');
      if (previous && previous.source_image_id !== source.source_image_id) {
        cleanup.current.push(previous.source_image_id);
        await remove(previous.source_image_id); cleanup.current = cleanup.current.filter(id => id !== previous.source_image_id);
      }
    } catch (cause) {
      if (!currentController?.signal.aborted) setError(cause instanceof Error ? cause.message : 'Saving was interrupted. Your drawing is still here.');
    } finally { if (!currentController?.signal.aborted) setBusy(null); }
  }

  return <div className={styles.editor} data-pix2pix-editor>
    <p>Draw windows, doors and balconies. The colors tell pix2pix what each part should become.</p>
    <div className={styles.examples} aria-label="Example façade layouts">{[{ id: 'blank-wall', label: 'Blank wall', url: null }, ...examples.examples].map(item => <button type="button" key={item.id} disabled={locked} aria-pressed={example === item.id} onClick={() => loadExample(item.id)}>
      {/* Exact decoded label pixels from the attributed CMP dataset. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {item.url ? <img src={appPath(item.url)} alt="" width={64} height={64} /> : <span className={styles.blankThumbnail} style={{ backgroundColor: WALL.hex }} aria-hidden="true" />}{item.label}</button>)}</div>
    <div className={styles.canvasFrame}>
      <canvas ref={canvas} className={styles.canvas} width={SIZE} height={SIZE} tabIndex={locked ? -1 : 0} aria-disabled={locked} aria-label="Façade label drawing canvas" aria-describedby={helpId}
        onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)}
        onKeyDown={keyboard} onBlur={() => setKeyboardCursor(null)} />
      {keyboardCursor ? <span className={styles.cursor} aria-hidden="true" style={{ left: `${keyboardCursor.x / SIZE * 100}%`, top: `${keyboardCursor.y / SIZE * 100}%` }} /> : null}
    </div>
    <div className={styles.tools} aria-label="Drawing tools">
      <button type="button" disabled={locked} aria-pressed={tool === 'rectangle'} onClick={() => setTool('rectangle')}>Rectangle</button>
      <button type="button" disabled={locked} aria-pressed={tool === 'brush'} onClick={() => setTool('brush')}>Brush</button>
      {tool === 'brush' ? <select aria-label="Brush size" value={brush} disabled={locked} onChange={event => setBrush(Number(event.target.value))}><option value={4}>Small</option><option value={8}>Medium</option><option value={16}>Large</option><option value={32}>Wide</option></select> : null}
      <button type="button" disabled={locked || !undoCount} onClick={undo}>Undo</button>
    </div>
    <div className={styles.palette} aria-label="Façade label palette">{palette.colors.map(entry => <button key={entry.id} type="button" aria-pressed={color === entry.id} disabled={locked} onClick={() => setColor(entry.id)}><span className={styles.swatch} style={{ backgroundColor: entry.hex }} aria-hidden="true" />{entry.label}</button>)}</div>
    <p id={helpId}>Drag to draw. Paint with Wall to erase. Keyboard: arrows move, Space adds a shape, Ctrl/⌘ Z undoes.</p>
    <div className={styles.actions}><button type="button" disabled={locked} onClick={() => loadExample(example)}>Reset example</button><button type="button" className={styles.save} disabled={locked || !dirty} onClick={() => void save()}>{busy === 'save' ? 'Saving…' : 'Use this layout'}</button></div>
    <p role="status">{busy === 'load' ? 'Loading layout…' : notice}</p>
    {error ? <p role="alert">{error}</p> : null}
    <p className={styles.credit}>CMP Facades · Tyleček & Šára · <a href={appPath('/sources/pix2pix/ATTRIBUTION.md')} target="_blank" rel="noreferrer">CC BY-SA attribution</a>. Private saved layouts expire after 24 hours.</p>
  </div>;
}
