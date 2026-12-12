import type { SessionBootstrap } from './session-bootstrap';

/** Refresh after the file picker; replay only a CSRF rejection before any write. */
export async function sourceMutation(session: SessionBootstrap, url: string, init: RequestInit, transport: typeof fetch = fetch): Promise<Response> {
  for (let attempt = 0; attempt < 2; attempt++) {
    session.reset();
    await session.ensureReady();
    init.signal?.throwIfAborted();
    const token = session.getToken();
    if (!token) throw new Error('The session could not be prepared.');
    const headers = new Headers(init.headers);
    headers.set('X-CSRF-Token', token);
    const response = await transport(url, { ...init, headers });
    if (attempt === 0 && response.status === 403) {
      const details = await response.clone().json().catch(() => null);
      if (details?.error?.message === 'Invalid request token.') continue;
    }
    return response;
  }
  throw new Error('The session could not be refreshed.');
}
