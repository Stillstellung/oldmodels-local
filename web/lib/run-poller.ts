/** Single-run GET polling. Parent must stop before cancel/delete supersedes a run. */
import { ApiError, type Run, type SandboxClient } from './client.ts';

/** Timer callbacks must run asynchronously; handles are opaque, including null. */
export type RunPollerTimers = {
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

export type RunPoller = {
  start(runId: string): void;
  stop(): void;
  dispose(): void;
};

const TERMINAL = new Set<Run['status']>([
  'succeeded', 'rejected', 'failed', 'cancelled', 'expired',
]);
const NONTERMINAL = new Set<Run['status']>([
  'validating', 'queued', 'starting', 'running', 'reviewing',
]);

/** No I/O on construction. A callback exception stops polling; onError is a final
 * error sink, so its own exceptions are contained without recursive notification.
 */
export function createRunPoller(options: {
  client: Pick<SandboxClient, 'getRun'>;
  onRun: (run: Run) => void;
  onError: (error: unknown) => void;
  onRetry?: () => void;
  intervalMs?: number;
  setTimer?: RunPollerTimers['setTimer'];
  clearTimer?: RunPollerTimers['clearTimer'];
}): RunPoller {
  const intervalMs = options.intervalMs ?? 1500;
  if (!Number.isFinite(intervalMs) || intervalMs < 250 || intervalMs > 30_000) {
    throw new Error('intervalMs must be finite and between 250 and 30000.');
  }
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? (handle => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  });
  const { client, onRun, onError } = options;
  let disposed = false;
  let generation = 0;
  let scheduled: { handle: unknown } | null = null;
  let deadline: { handle: unknown } | null = null;
  let controller: AbortController | null = null;
  let failures = 0;

  function owns(gen: number): boolean {
    return !disposed && gen === generation;
  }

  function invalidate(): number {
    const gen = ++generation;
    const previousTimer = scheduled;
    const previousDeadline = deadline;
    const previousRequest = controller;
    scheduled = null;
    deadline = null;
    controller = null;
    if (previousTimer) clearTimer(previousTimer.handle);
    if (previousDeadline) clearTimer(previousDeadline.handle);
    // Abort listeners may synchronously start/stop/dispose. Never adopt their epoch.
    previousRequest?.abort();
    return gen;
  }

  function fail(gen: number, error: unknown): void {
    if (!owns(gen)) return;
    const stopped = invalidate();
    if (!owns(stopped)) return;
    try { onError(error); } catch { /* final error sink; no detached rejection */ }
  }

  function scheduleNext(gen: number, runId: string, delay = intervalMs): void {
    if (!owns(gen)) return;
    const ticket = { handle: undefined as unknown };
    scheduled = ticket;
    ticket.handle = setTimer(() => {
      if (!owns(gen) || scheduled !== ticket) return;
      scheduled = null;
      poll(gen, runId);
    }, delay);
  }

  function readFailed(gen: number, runId: string, error: unknown, timedOut = false): void {
    if (!owns(gen)) return;
    const transient = timedOut || error instanceof TypeError || (error instanceof ApiError &&
      (error.status === 408 || error.status === 429 || error.status >= 500 && error.status <= 599));
    if (!transient || failures >= 4) { fail(gen, error); return; }
    failures++;
    const retryAfter = error instanceof ApiError ? error.detail.retry_after_seconds : null;
    // Only retry GETs. Respect a server delay; leave very long waits to manual refresh.
    if (typeof retryAfter === 'number' && retryAfter > 60) { fail(gen, error); return; }
    try { options.onRetry?.(); } catch (cause) { fail(gen, cause); return; }
    const delay = Math.max(Math.min(intervalMs * 2 ** (failures - 1), 15_000),
      typeof retryAfter === 'number' && Number.isFinite(retryAfter) ? retryAfter * 1000 : 0);
    scheduleNext(gen, runId, delay);
  }

  function poll(gen: number, runId: string): void {
    if (!owns(gen)) return;
    const ac = new AbortController();
    controller = ac;
    let settled = false;
    const ticket = { handle: undefined as unknown };
    deadline = ticket;
    function settle(): boolean {
      if (settled) return false;
      settled = true;
      if (deadline === ticket) { deadline = null; clearTimer(ticket.handle); }
      if (controller === ac) controller = null;
      return owns(gen);
    }
    ticket.handle = setTimer(() => {
      if (!owns(gen) || !settle()) return;
      ac.abort();
      readFailed(gen, runId, new Error('The status check timed out.'), true);
    }, 15_000);
    let pending: Promise<Run>;
    try {
      pending = Promise.resolve(client.getRun(runId, ac.signal));
    } catch (error) {
      if (settle()) readFailed(gen, runId, error);
      return;
    }
    void pending.then(run => {
      if (!settle()) return;
      try {
        if (!run || run.run_id !== runId) {
          throw new Error(`Run id mismatch: requested ${runId}.`);
        }
        if (!TERMINAL.has(run.status) && !NONTERMINAL.has(run.status)) {
          throw new Error(`Unexpected run status: ${String(run.status)}.`);
        }
        failures = 0;
        onRun(run);
        if (!owns(gen)) return;
        if (TERMINAL.has(run.status)) invalidate();
        else scheduleNext(gen, runId);
      } catch (error) {
        fail(gen, error);
      }
    }, error => {
      if (settle()) readFailed(gen, runId, error);
    });
  }

  function start(runId: string): void {
    if (disposed) throw new Error('Run poller is disposed.');
    if (typeof runId !== 'string' || runId.trim() === '') {
      throw new Error('runId must be a non-empty string.');
    }
    const gen = invalidate();
    if (!owns(gen)) return;
    failures = 0;
    poll(gen, runId);
  }

  function stop(): void { invalidate(); }

  function dispose(): void {
    disposed = true;
    invalidate();
  }

  return { start, stop, dispose };
}
