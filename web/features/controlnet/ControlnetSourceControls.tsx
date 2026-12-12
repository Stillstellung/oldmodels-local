'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { SourceUploadControls, type UploadedSourceImage } from '../generation/SourceUploadControls';
import { createSessionBootstrap } from '../../lib/session-bootstrap';
import { subscribeAccountSessionChanged } from '../../lib/account-session-events';
import { appPath, sourcePreviewPath } from '../../lib/app-path';
import styles from '../timeline/timeline.module.css';
import controlStyles from './ControlnetSourceControls.module.css';

export type ControlnetMode = 'canny' | 'qr-monster';

function patternBlob(pattern: 'Spiral' | 'Checkerboard'): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser could not prepare a pattern.');
  context.fillStyle = '#fff'; context.fillRect(0, 0, 512, 512);
  context.fillStyle = '#000';
  if (pattern === 'Checkerboard') {
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      if ((x + y) % 2 === 0) context.fillRect(x * 128, y * 128, 128, 128);
    }
  } else {
    context.strokeStyle = '#000'; context.lineWidth = 18; context.lineCap = 'round';
    context.beginPath();
    for (let angle = 0; angle <= Math.PI * 20; angle += 0.025) {
      const radius = angle * 7;
      const x = 256 + radius * Math.cos(angle), y = 256 + radius * Math.sin(angle);
      if (angle === 0) context.moveTo(x, y); else context.lineTo(x, y);
    }
    context.stroke();
  }
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The pattern could not be prepared.')), 'image/png'));
}

function parseSource(value: unknown): UploadedSourceImage {
  if (!value || typeof value !== 'object') throw new Error('The upload response was invalid.');
  const source = value as UploadedSourceImage;
  if (typeof source.source_image_id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(source.source_image_id)
    || typeof source.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(source.sha256)
    || source.width !== 512 || source.height !== 512 || !Number.isInteger(source.byte_size) || source.byte_size <= 0
    || source.byte_size > 4 * 1024 * 1024 || source.media_type !== 'image/png'
    || !Number.isFinite(Date.parse(source.expires_at)) || Date.parse(source.expires_at) <= Date.now()) {
    throw new Error('The upload response was invalid.');
  }
  return { ...source, preview_url: sourcePreviewPath(source.preview_url, source.source_image_id, window.location.origin) };
}

export function ControlnetSourceControls({ mode, onModeChange, uploaded, onSelect, onRemove, onPendingChange, disabled }: {
  mode: ControlnetMode; onModeChange: (mode: ControlnetMode) => void;
  uploaded: UploadedSourceImage | null; onSelect: (source: UploadedSourceImage) => void;
  onRemove: () => void; onPendingChange: (pending: boolean) => void; disabled: boolean;
}) {
  const modeId = useId();
  const [pending, setPending] = useState(false);
  const [uploadPending, setUploadPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const current = useRef<{ session: ReturnType<typeof createSessionBootstrap>; controller: AbortController; pending: boolean } | null>(null);
  const childPending = useCallback((value: boolean) => { setUploadPending(value); onPendingChange(value); }, [onPendingChange]);

  useEffect(() => {
    const owner = { session: createSessionBootstrap(), controller: new AbortController(), pending: false };
    current.current = owner;
    const unsubscribe = subscribeAccountSessionChanged(detail => {
      if (detail.identityChanged) { current.current = null; owner.controller.abort(); owner.session.dispose(); }
    });
    return () => { current.current = null; owner.controller.abort(); owner.session.dispose(); unsubscribe(); onPendingChange(false); };
  }, [onPendingChange]);

  async function choosePattern(pattern: 'Spiral' | 'Checkerboard') {
    const owner = current.current;
    if (!owner || owner.pending || disabled || uploadPending || mode !== 'qr-monster') return;
    owner.pending = true; setPending(true); onPendingChange(true); setMessage(''); setError('');
    try {
      const blob = await patternBlob(pattern);
      if (current.current !== owner) return;
      await owner.session.ensureReady();
      if (current.current !== owner) return;
      const token = owner.session.getToken();
      if (!token) throw new Error('The session could not be prepared.');
      const response = await fetch(appPath('/api/source-images?purpose=controlnet-canny'), {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: owner.controller.signal,
        headers: { Accept: 'application/json', 'Content-Type': 'image/png', 'X-CSRF-Token': token }, body: blob,
      });
      if (!response.ok) {
        if (response.status === 403) owner.session.reset();
        const body: unknown = await response.json().catch(() => null);
        const detail = body && typeof body === 'object' && 'error' in body && body.error && typeof body.error === 'object'
          && 'message' in body.error && typeof body.error.message === 'string' ? body.error.message.slice(0, 300) : null;
        throw new Error(detail ?? `The pattern upload failed (status ${response.status}).`);
      }
      const source = parseSource(await response.json());
      if (current.current !== owner) return;
      onSelect(source); setMessage(`${pattern} ready. Add a prompt, then generate.`);
    } catch (cause) {
      if (current.current === owner) setError(`${cause instanceof Error ? cause.message : 'The pattern upload failed.'} No source selection was changed.`);
    } finally {
      if (current.current === owner) { owner.pending = false; setPending(false); onPendingChange(false); }
    }
  }

  return <div>
    <div className={controlStyles.mode}>
    <label htmlFor={modeId}>Control mode</label>
    <select id={modeId} value={mode} disabled={disabled || pending || uploadPending} onChange={event => {
      const next = event.currentTarget.value;
      if (next === 'canny' || next === 'qr-monster') { onModeChange(next); setMessage(''); setError(''); }
    }}>
      <option value="canny">Canny edges</option>
      <option value="qr-monster">Pattern illusion (QR Monster)</option>
    </select>
    </div>
    {mode === 'qr-monster' && <>
      <p className={styles.status}>Choose a pattern or upload your own control image. Try strength 0.8 for Spiral or 1.4 for Checkerboard.</p>
      <div className={styles.runActions}>{(['Spiral', 'Checkerboard'] as const).map(pattern =>
        <button key={pattern} type="button" disabled={disabled || pending || uploadPending} onClick={() => void choosePattern(pattern)}>{pattern}</button>,
      )}</div>
    </>}
    <SourceUploadControls purpose="controlnet-canny" uploaded={uploaded} selected={Boolean(uploaded)}
      uploadLabel={mode === 'qr-monster' ? 'Upload pattern' : 'Upload image'}
      disabled={disabled || pending} onSelect={source => { onSelect(source); setMessage(''); setError(''); }} onRemove={onRemove} onPendingChange={childPending} />
    {pending && <p className={styles.status} role="status">Preparing your pattern…</p>}
    {message && <p className={styles.status} role="status">{message}</p>}
    {error && <p className={styles.status} role="alert">{error}</p>}
  </div>;
}
