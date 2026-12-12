
export class DispatchUncertainError extends Error {
  constructor(callId = null) {
    super('Modal dispatch outcome is uncertain. Reconcile this intent; do not submit it again.');
    this.name = 'DispatchUncertainError';
    this.callId = callId;
  }
}
export class ProviderDeadlineError extends Error {
  constructor() { super('The provider attempt deadline has passed.'); this.name = 'ProviderDeadlineError'; }
}

function validId(value) {
  return typeof value === 'string' && /^fc-[A-Za-z0-9_-]{1,200}$/.test(value);
}
function checkDeadline(deadlineAt, now) {
  const deadline = Date.parse(deadlineAt);
  if (!Number.isFinite(deadline)) throw new TypeError('Invalid provider deadline');
  if (deadline <= now()) throw new ProviderDeadlineError();
}

/** Server-only transport, NOT a dispatcher or approval boundary.
 * A durable dispatcher must claim/reserve one intent before spawn and retain it
 * on ambiguous failure. Returned values are private, unreviewed worker output.
 * No I/O on import/construction; no application retries or background timers.
 */
export function createModalSd14Transport({ appName, appVersion, functionName = 'smoke', environment,
  client: suppliedClient, loadSdk = () => import('modal'), now = Date.now }) {
  if (typeof window !== 'undefined') throw new Error('Modal transport is server-only');
  if (typeof appName !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(appName) ||
      typeof functionName !== 'string' || !/^[A-Za-z0-9_]{1,100}$/.test(functionName) ||
      !Number.isSafeInteger(appVersion) || appVersion < 1 ||
      (environment !== undefined && (typeof environment !== 'string' || !environment.trim()))) {
    throw new TypeError('An explicit deployed app name and version are required');
  }
  let client = suppliedClient;
  let sdk;
  async function getClient() {
    sdk ??= await loadSdk();
    // SDK config is loaded only on an explicit provider operation, never at build/import.
    return client ??= new sdk.ModalClient({ maxThrottleWaitSecs: 5 });
  }
  const lookup = { version: appVersion, ...(environment === undefined ? {} : { environment }) };

  return {
    async spawn({ prompt, seed, deadlineAt }) {
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 500 ||
          !Number.isSafeInteger(seed) || seed < 0 || seed > 4294967295) {
        throw new TypeError('Invalid SD1.4 prompt or seed');
      }
      checkDeadline(deadlineAt, now);
      const worker = await (await getClient()).functions.fromName(appName, functionName, lookup);
      checkDeadline(deadlineAt, now);
      let call;
      try {
        // No arbitrary function arguments, parameters, URLs or credentials from visitors.
        call = await worker.spawn([], { prompt, seed });
      } catch {
        // A network failure can happen AFTER provider acceptance. Never auto-retry.
        throw new DispatchUncertainError();
      }
      if (!validId(call?.functionCallId)) throw new DispatchUncertainError();
      // Return even if deadline elapsed during spawn: caller must persist and cancel this ID.
      return { callId: call.functionCallId };
    },
    async read(callId, { deadlineAt }) {
      if (!validId(callId)) throw new TypeError('Invalid provider call ID');
      checkDeadline(deadlineAt, now);
      const call = await (await getClient()).functionCalls.fromId(callId);
      checkDeadline(deadlineAt, now);
      let value;
      try {
        value = await call.get({ timeoutMs: 0 });
      } catch (error) {
        checkDeadline(deadlineAt, now);
        // SDK 0.10 uses this class for both no result yet AND execution timeout.
        // Treat as unresolved until the durable attempt deadline, never as success.
        if (error instanceof sdk.FunctionTimeoutError) return { state: 'unresolved' };
        throw error;
      }
      checkDeadline(deadlineAt, now);
      return { state: 'completed', value }; // Still requires binding/integrity/policy review.
    },
    async cancel(callId) {
      if (!validId(callId)) throw new TypeError('Invalid provider call ID');
      const call = await (await getClient()).functionCalls.fromId(callId);
      await call.cancel({ terminateContainers: true });
      // Intentionally no terminal run state, refund or billing conclusion.
    },
  };
}
