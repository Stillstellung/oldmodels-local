/**
 * Memory-only anonymous session bootstrap for POST /api/session.
 * Token stays in closure; coordinator calls ensureReady before mutations.
 */

import { appPath } from './app-path.ts';

export type SessionBootstrap = {
  getToken(): string | null;
  ensureReady(): Promise<void>;
  reset(): void;
  dispose(): void;
};

export type SessionBootstrapOptions = {
  fetch?: typeof fetch;
  now?: () => number;
};

type Cache = { token: string; expiresAtMs: number };

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      error instanceof DOMException &&
      error.name === 'AbortError')
  );
}

function cancelledError(): Error {
  return new Error('Session bootstrap was cancelled.');
}

function disposedError(): Error {
  return new Error('Session bootstrap is disposed.');
}

function parseBootstrapBody(body: unknown, nowMs: number): Cache {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Session bootstrap response is invalid.');
  }
  const record = body as Record<string, unknown>;
  const csrf = record.csrf_token;
  const expiresAt = record.expires_at;
  if (typeof csrf !== 'string' || csrf.trim().length === 0) {
    throw new Error('Session bootstrap missing csrf_token.');
  }
  if (typeof expiresAt !== 'string' || expiresAt.length === 0) {
    throw new Error('Session bootstrap missing expires_at.');
  }
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs) || !(expiresAtMs > nowMs)) {
    throw new Error('Session bootstrap expires_at is not in the future.');
  }
  return { token: csrf, expiresAtMs };
}

/** Framework-independent CSRF session helper. No storage, timers, or auto-refresh. */
export function createSessionBootstrap(
  options?: SessionBootstrapOptions,
): SessionBootstrap {
  const transport = options?.fetch ?? globalThis.fetch.bind(globalThis);
  const now = options?.now ?? (() => Date.now());

  let cache: Cache | null = null;
  let epoch = 0;
  let disposed = false;
  let inFlight: Promise<void> | null = null;
  let controller: AbortController | null = null;
  let rejectPending: ((reason: Error) => void) | null = null;

  function getToken(): string | null {
    if (disposed || cache === null) return null;
    if (now() < cache.expiresAtMs) return cache.token;
    return null;
  }

  function invalidate(bump = true): void {
    if (bump) epoch += 1;
    cache = null;
    const pending = controller;
    controller = null;
    inFlight = null;
    rejectPending?.(cancelledError());
    rejectPending = null;
    if (pending) {
      try {
        pending.abort();
      } catch {
        /* ignore */
      }
    }
  }

  function reset(): void {
    if (disposed) {
      cache = null;
      return;
    }
    invalidate(true);
  }

  function dispose(): void {
    disposed = true;
    invalidate(true);
  }

  function ensureReady(): Promise<void> {
    if (disposed) return Promise.reject(disposedError());
    if (getToken() !== null) return Promise.resolve();
    if (inFlight) return inFlight;

    const startedEpoch = epoch;
    const ac = new AbortController();
    controller = ac;

    let resolvePending!: () => void;
    let rejectRequest!: (reason: unknown) => void;
    const promise = new Promise<void>((resolve, reject) => {
      resolvePending = resolve;
      rejectRequest = reject;
    });
    inFlight = promise;
    rejectPending = rejectRequest;
    void (async () => {
      try {
        const response = await transport(appPath('/api/session'), {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: ac.signal,
        });

        if (disposed || startedEpoch !== epoch) throw cancelledError();
        if (!response.ok) {
          throw new Error(`Session bootstrap failed with status ${response.status}.`);
        }

        let body: unknown;
        try {
          body = await response.json();
        } catch {
          throw new Error('Session bootstrap returned non-JSON.');
        }

        if (disposed || startedEpoch !== epoch) throw cancelledError();
        const next = parseBootstrapBody(body, now());
        if (disposed || startedEpoch !== epoch) throw cancelledError();
        cache = next;
      } catch (error) {
        if (disposed || startedEpoch !== epoch || isAbortError(error)) {
          throw cancelledError();
        }
        throw error;
      }
    })().then(
      () => { finish(); resolvePending(); },
      error => { finish(); rejectRequest(error); },
    );
    function finish(): void {
      if (inFlight === promise) {
        inFlight = null;
        controller = null;
        rejectPending = null;
      }
    }
    return promise;
  }

  return { getToken, ensureReady, reset, dispose };
}
