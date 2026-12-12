import { trustedProvider } from './self-hosted.mjs';
import { DispatchUncertainError, ProviderDeadlineError } from './modal-sd14.mjs';

/** Bounded control plane; provider credential never enters browser data. */
export function createModalHttpTransport({ url, secret, fetch: transport = globalThis.fetch, now = Date.now, env = process.env }) {
  if (!trustedProvider(url, env) ||
      typeof secret !== 'string' || secret.length < 32) throw new Error('Invalid provider service configuration');
  async function call(operation, payload = {}) {
    // Keep poll reads shorter than the 15s browser poll abort so serverless
    // functions fail fast before the client abandons the request.
    const timeoutMs = operation === 'validate' ? 50_000 : operation === 'read' ? 12_000 : 20_000;
    const response = await transport(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, operation, service_token: secret }) });
    if (!response.ok || !response.body) throw new Error('Modal service unavailable');
    const reader = response.body.getReader(), chunks = []; let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        total += value.length;
        if (total > 6 * 1024 * 1024) { await reader.cancel(); throw new Error('Provider response too large'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  function deadline(value) {
    if (!Number.isFinite(Date.parse(value)) || Date.parse(value) <= now()) throw new ProviderDeadlineError();
  }
  const id = value => { if (typeof value !== 'string' || !/^fc-[A-Za-z0-9_-]{1,200}$/.test(value)) throw new TypeError('Invalid call ID'); };
  return {
    validatePrompt: (prompt, modelId = 'sd-1-4') => call('validate', { prompt, model_id: modelId }),
    async spawn({ prompt, seed, deadlineAt, runId, attemptId, modelId = 'sd-1-4', input,
      parameters, accessionId, runtimeId, presetId, sourceImageBase64 }) {
      deadline(deadlineAt);
      try {
        const result = await call('spawn', { prompt, seed, deadline_at: Date.parse(deadlineAt) / 1000,
          run_id: runId, attempt_id: attemptId, model_id: modelId, input, parameters,
          accession_id: accessionId, runtime_id: runtimeId, preset_id: presetId, source_image_base64: sourceImageBase64 });
        id(result.callId); return { callId: result.callId };
      } catch { throw new DispatchUncertainError(); }
    },
    async read(callId, { deadlineAt }) {
      id(callId); deadline(deadlineAt);
      const result = await call('read', { call_id: callId }); deadline(deadlineAt);
      if (result.state === 'unresolved') return { state: result.state };
      if (result.state === 'failed') return { state: result.state, ...(result.error_code === 'policy_blocked' ? { error_code: 'policy_blocked' } : {}) };
      if (result.state !== 'completed' || typeof result.png_base64 !== 'string' ||
          result.png_base64.length > 5592408 || !/^[A-Za-z0-9+/]*={0,2}$/.test(result.png_base64)) throw new Error('Invalid worker response');
      return { state: 'completed', value: [Buffer.from(result.png_base64, 'base64'), result.receipt] };
    },
    async cancel(callId) { id(callId); await call('cancel', { call_id: callId }); },
  };
}
