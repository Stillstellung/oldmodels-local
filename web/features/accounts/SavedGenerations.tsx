'use client';

import { useEffect, useRef, useState } from 'react';
import { appPath } from '../../lib/app-path';
import { createSessionBootstrap } from '../../lib/session-bootstrap';
import { subscribeAccountSessionChanged } from '../../lib/account-session-events';
import { SaveImage } from '../timeline/SaveImage';
import styles from './SavedGenerations.module.css';

type SavedGeneration = { id: string; model_id: string; saved_at: string; prompt: string | null; seed: number | null; image_url: string; thumbnail_url: string; recipe_available: boolean };
type State = 'loading' | 'ready' | 'error';
const PAGE_SIZE = 12;

function parseSameOriginUrl(value: unknown, fallback?: string): string {
  if (typeof value !== 'string') {
    if (fallback) return fallback;
    throw new Error('Invalid saved image URL.');
  }
  const url = new URL(value, window.location.origin);
  if (url.origin !== window.location.origin || url.username || url.password || url.hash) throw new Error('Invalid saved image URL.');
  return url.href;
}

function parseItems(value: unknown): SavedGeneration[] {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown }).items)) throw new Error('Invalid saved generations response.');
  return (value as { items: unknown[] }).items.map(item => {
    if (!item || typeof item !== 'object') throw new Error('Invalid saved generation.');
    const row = item as Record<string, unknown>;
    if (typeof row.id !== 'string' || typeof row.model_id !== 'string' || typeof row.saved_at !== 'string' || !Number.isFinite(Date.parse(row.saved_at)) || typeof row.image_url !== 'string') throw new Error('Invalid saved generation.');
    const imageUrl = parseSameOriginUrl(row.image_url);
    const thumbnailUrl = parseSameOriginUrl(row.thumbnail_url, imageUrl);
    return { id: row.id, model_id: row.model_id, saved_at: row.saved_at, prompt: typeof row.prompt === 'string' ? row.prompt : null, seed: typeof row.seed === 'number' && Number.isInteger(row.seed) ? row.seed : null, image_url: imageUrl, thumbnail_url: thumbnailUrl, recipe_available: row.recipe_available === true };
  }).sort((a, b) => Date.parse(b.saved_at) - Date.parse(a.saved_at));
}

export function SavedGenerations() {
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [preview, setPreview] = useState<SavedGeneration | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (preview) dialog.current?.showModal(); else dialog.current?.close(); }, [preview]);
  const [items, setItems] = useState<SavedGeneration[]>([]);
  const [state, setState] = useState<State>('loading');
  const [message, setMessage] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const session = useRef<ReturnType<typeof createSessionBootstrap> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const onIdentityChange = subscribeAccountSessionChanged(detail => {
      session.current?.reset();
      if (!detail.identityChanged) return;
      controller.current?.abort();
      session.current?.reset();
      setItems([]); setPreview(null); setFilter('all'); setQuery(''); setVisibleCount(PAGE_SIZE); setMessage(''); setRemoving(null); setConfirming(null); setState('loading'); setRetry(value => value + 1);
    });
    return () => { mounted.current = false; controller.current?.abort(); session.current?.dispose(); onIdentityChange(); };
  }, []);

  useEffect(() => {
    const current = createSessionBootstrap();
    const request = new AbortController();
    session.current = current; controller.current = request;
    async function load() {
      try {
        await current.ensureReady();
        const response = await fetch(appPath('/api/account/saved'), { credentials: 'same-origin', cache: 'no-store', signal: request.signal });
        if (!response.ok) throw new Error(response.status === 401 ? 'Your account session is no longer available.' : 'Saved generations could not be loaded.');
        const next = parseItems(await response.json());
        if (mounted.current && session.current === current) { setItems(next); setState('ready'); }
      } catch (error) {
        if (!request.signal.aborted && mounted.current && session.current === current) { setMessage(error instanceof Error ? error.message : 'Saved generations could not be loaded.'); setState('error'); }
      }
    }
    void load();
    return () => { request.abort(); if (session.current === current) { current.dispose(); session.current = null; controller.current = null; } };
  }, [retry]);

  async function remove(item: SavedGeneration) {
    if (removing) return;
    setRemoving(item.id); setMessage('');
    try {
      const current = session.current;
      if (!current) throw new Error('Your account session is unavailable.');
      await current.ensureReady();
      const token = current.getToken();
      if (!token) throw new Error('Your account session is unavailable.');
      const response = await fetch(appPath(`/api/account/saved/${encodeURIComponent(item.id)}`), { method: 'DELETE', credentials: 'same-origin', cache: 'no-store', headers: { 'X-CSRF-Token': token } });
      if (response.status === 401) throw new Error('Your account session is no longer available.');
      if (!response.ok && response.status !== 404) throw new Error('The saved generation could not be removed.');
      setItems(currentItems => currentItems.filter(value => value.id !== item.id));
    } catch (error) { setMessage(error instanceof Error ? error.message : 'The saved generation could not be removed.'); }
    finally { setRemoving(null); setConfirming(null); }
  }

  if (state === 'loading') return <section className={styles.root} aria-labelledby="saved-generations-heading"><h2 id="saved-generations-heading">Saved generations</h2><p role="status">Loading saved generations…</p></section>;
  if (state === 'error') return <section className={styles.root} aria-labelledby="saved-generations-heading"><h2 id="saved-generations-heading">Saved generations</h2><p role="alert">{message}</p><button type="button" onClick={() => { setState('loading'); setRetry(value => value + 1); }}>Try again</button></section>;
  const needle = query.trim().toLowerCase();
  const filtered = items.filter(item => {
    if (filter !== 'all' && item.model_id !== filter) return false;
    if (!needle) return true;
    const haystack = `${item.model_id} ${item.prompt ?? ''} ${item.seed ?? ''}`.toLowerCase();
    return haystack.includes(needle);
  });
  const visible = filtered.slice(0, visibleCount);
  return <section className={styles.root} aria-labelledby="saved-generations-heading"><h2 id="saved-generations-heading">Saved generations</h2>{items.length === 0 ? <p>No saved generations yet.</p> : <><div className={styles.toolbar}><label className={styles.filter}>Model <select value={filter} onChange={event => { setFilter(event.target.value); setVisibleCount(PAGE_SIZE); }}><option value="all">All models ({items.length})</option>{[...new Set(items.map(item => item.model_id))].map(id => <option key={id} value={id}>{id}</option>)}</select></label><label className={styles.filter}>Search <input type="search" value={query} onChange={event => { setQuery(event.target.value); setVisibleCount(PAGE_SIZE); }} placeholder="Prompt, model, or seed" /></label></div>{visible.length === 0 ? <p>No saved generations match this filter.</p> : <ul className={styles.list}>{visible.map(item => <li key={item.id} className={styles.item}><button type="button" className={styles.thumbnail} aria-label={`Enlarge ${item.model_id} generation`} onClick={() => setPreview(item)}><img src={item.thumbnail_url} alt={`${item.model_id} saved generation`} width={160} height={160} loading="lazy" decoding="async" /></button><div className={styles.details}><h3>{item.model_id}</h3><p className={styles.meta}>{new Date(item.saved_at).toLocaleString()} {item.seed === null ? '' : `· seed ${item.seed}`}</p>{item.prompt ? <p className={styles.prompt}>{item.prompt}</p> : null}<div className={styles.actions}>{item.recipe_available ? <a href={appPath(`/?saved=${encodeURIComponent(item.id)}`)}>Run this recipe again</a> : <span>Recipe unavailable for this older image.</span>}<a href={item.image_url} download>Download PNG</a><button type="button" disabled={removing !== null} onClick={() => setConfirming(item.id)}>{confirming === item.id ? 'Remove this generation?' : 'Remove'}</button></div>{confirming === item.id ? <div className={styles.confirm} role="group" aria-label={`Confirm removal of ${item.model_id}`}><button type="button" disabled={removing !== null} onClick={() => void remove(item)}>{removing === item.id ? 'Removing…' : 'Confirm remove'}</button><button type="button" disabled={removing !== null} onClick={() => setConfirming(null)}>Cancel</button></div> : null}<SaveImage url={item.image_url} /></div></li>)}</ul>}{filtered.length > visible.length ? <div className={styles.more}><button type="button" onClick={() => setVisibleCount(count => count + PAGE_SIZE)}>Show more ({visible.length} of {filtered.length})</button></div> : null}</>}{message ? <p role="alert">{message}</p> : null}<dialog ref={dialog} className={styles.preview} onClose={() => setPreview(null)} aria-label="Saved generation preview"><button type="button" onClick={() => setPreview(null)} autoFocus>Close preview</button>{preview ? <><img src={preview.image_url} alt={preview.prompt || `${preview.model_id} saved generation`} /><p>{preview.prompt || preview.model_id}</p></> : null}</dialog></section>;
}
