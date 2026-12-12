'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { appPath } from '../../lib/app-path';
import { createSessionBootstrap } from '../../lib/session-bootstrap';
import { subscribeAccountSessionChanged } from '../../lib/account-session-events';

export function SaveToAccount({ runId, artifactId }: { runId: string; artifactId: string }) {
  const [state, setState] = useState<'checking' | 'idle' | 'saving' | 'saved'>('checking');
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const session = useRef<ReturnType<typeof createSessionBootstrap> | null>(null);
  useEffect(() => {
    const current = createSessionBootstrap(); session.current = current;
    const statusController = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checks = 0;
    async function check() {
      try {
        await current.ensureReady();
        const params = new URLSearchParams({ run_id: runId, artifact_id: artifactId });
        const response = await fetch(appPath(`/api/account/saved?${params}`), { credentials: 'same-origin', signal: statusController.signal });
        if (!response.ok) throw new Error('Could not confirm the account save. You can try saving below.');
        const result = await response.json();
        if (statusController.signal.aborted) return;
        if (result.state === 'saved') { setState('saved'); return; }
        if (result.state === 'pending' && ++checks < 30) { timer = setTimeout(check, 2000); return; }
        setState('idle');
        if (result.state === 'full') setError('Not saved: account image storage is full. Remove a saved image, then retry.');
        else if (result.state === 'pending') setError('Automatic saving is taking longer than expected. You can save now.');
        else if (result.state === 'unavailable') setError('Automatic saving failed. Try saving again below.');
        else if (result.state === 'removed') setError('This image was removed from your account.');
      } catch (cause) {
        if (!statusController.signal.aborted) { setState('idle'); setError(cause instanceof Error ? cause.message : 'Could not confirm save.'); }
      }
    }
    void check();
    const unsubscribe = subscribeAccountSessionChanged(detail => {
      current.reset();
      if (detail.identityChanged) { statusController.abort(); clearTimeout(timer); pending.current?.abort(); setState('idle'); setError(''); }
    });
    return () => { statusController.abort(); clearTimeout(timer); pending.current?.abort(); current.dispose(); unsubscribe(); session.current = null; };
  }, [runId, artifactId]);
  async function save() {
    if (pending.current || !session.current) return;
    const controller = new AbortController(); pending.current = controller;
    setState('saving'); setError('');
    try {
      await session.current.ensureReady();
      const response = await fetch(appPath('/api/account/saved'), { method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.current.getToken() ?? '' }, body: JSON.stringify({ run_id: runId, artifact_id: artifactId }) });
      if (!response.ok) throw new Error(response.status === 409 ? 'Saved image storage is full. Remove a saved image first.' : response.status === 404 ? 'This image is no longer available to save.' : 'Could not save this image. Try again.');
      if (!controller.signal.aborted) setState('saved');
    } catch (cause) {
      if (!controller.signal.aborted) { setState('idle'); setError(cause instanceof Error ? cause.message : 'Could not save image.'); }
    } finally { if (pending.current === controller) pending.current = null; }
  }
  return <div>
    {state === 'checking' ? <span role="status">Saving to your account…</span> : state === 'saved' ? <Link href="/account">Saved to your account</Link> : <button type="button" disabled={state === 'saving'} onClick={save}>{state === 'saving' ? 'Saving…' : 'Save to account'}</button>}
    {error && <p role="status">{error}</p>}
  </div>;
}
