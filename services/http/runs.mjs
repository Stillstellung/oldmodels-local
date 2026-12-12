import { isLoopback, localOwnerEnabled } from '../providers/self-hosted.mjs';
import { throttleResponse } from './rate-limit.mjs';
import { validate, assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';
import { SessionError } from './session.mjs';

const messages = {
  invalid_request: 'The request is invalid.', prompt_too_long: 'Shorten the prompt to fit this model.',
  unsupported_parameters: 'These parameters are not supported by this model.', model_unavailable: 'This model is not available for generation.',
  quota_exceeded: 'Your 25 daily generations are used up. Your allowance resets at midnight UTC.', budget_exhausted: 'Generation is paused at the daily compute limit.',
  queue_full: 'The queue is full. Wait for a run to finish.', not_found: 'Run not found.',
  idempotency_conflict: 'This request key was already used with different input.', policy_blocked: 'The request or generated image was flagged by the safety check.',
  policy_unavailable: 'Generation checks are temporarily unavailable.', worker_failed: 'The worker could not finish this run.',
  timed_out: 'The run exceeded its time limit.', cancelled: 'This run was cancelled.', expired: 'This run has expired.',
  internal_error: 'The service is temporarily unavailable.',
};
const budgetReasons = {
  billing_unavailable: 'Generation is temporarily paused while current compute usage is checked. Please try again shortly.',
  budget_unavailable: 'Generation is temporarily paused while the compute budget is checked. Please try again shortly.',
  operator_paused: 'Generation is temporarily paused by the site operator.',
};
const statuses = { invalid_request: 400, prompt_too_long: 422, unsupported_parameters: 422, model_unavailable: 503,
  quota_exceeded: 429, budget_exhausted: 429, queue_full: 429, not_found: 404, idempotency_conflict: 409,
  policy_blocked: 422, policy_unavailable: 503 };
function detail(code) {
  const retryable = ['model_unavailable', 'policy_unavailable', 'worker_failed', 'timed_out', 'queue_full', 'budget_exhausted', 'quota_exceeded', 'internal_error'].includes(code);
  return { code, message: messages[code], retryable, retry_after_seconds: ['queue_full', 'budget_exhausted', 'quota_exceeded'].includes(code) ? 60 : null, field: null };
}
function reply(body, status = 200, extra = {}) {
  const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Origin', 'X-Content-Type-Options': 'nosniff', ...extra };
  return body === null ? new Response(null, { status, headers }) : Response.json(body, { status, headers });
}
export function unavailableResponse() { return reply(detail('model_unavailable'), 503); }

function trustedArtifactOrigin(origin) {
  if (origin === null) return null;
  const url = new URL(origin);
  const local = isLoopback(origin) && localOwnerEnabled() && origin === process.env.OLD_MODELS_ORIGIN;
  if (typeof origin !== 'string' || (!local && url.protocol !== 'https:') || url.origin !== origin || url.username || url.password) {
    throw new TypeError('Configure an exact HTTPS artifact origin.');
  }
  return url.origin;
}

/** Explicit allowlist: never serialize attempt secrets, private candidates, prices or internal rows. */
export function serializeRun(run, origin = null, principalKind = 'anonymous') {
  if (run.request?.contract_version !== '0.1.0') throw new JobError('not_found');
  const publicOrigin = trustedArtifactOrigin(origin);
  const result = run.state === 'succeeded' ? run.result : null;
  // Another deployment's reconciler can finalize the shared row. Rebuild only
  // the presentation URL from authenticated identities, never its saved host or
  // any request/forwarded header. Base-path presentation belongs to the client.
  const artifacts = (result?.artifacts ?? []).map(artifact => publicOrigin === null ? artifact : {
    ...artifact,
    download_url: `${publicOrigin}/api/runs/${encodeURIComponent(run.id)}/artifacts/${encodeURIComponent(artifact.artifact_id)}`,
  });
  const body = {
    contract_version: '0.1.0', run_id: run.id, principal_kind: principalKind,
    model_id: run.request.model_id, accession_id: run.request.accession_id,
    runtime_id: run.request.runtime_id, preset_id: run.request.preset_id,
    status: run.state, created_at: new Date(run.created_at).toISOString(), updated_at: new Date(run.updated_at).toISOString(),
    expires_at: new Date(run.expires_at).toISOString(), cancel_requested: run.state === 'cancelled',
    progress: null, wait_estimate_seconds: null, artifacts, preview: null,
    recipe: result?.recipe ?? null, error: run.error_code ? detail(run.error_code) : null,
  };
  return assertValid('run', body);
}

async function readJson(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new JobError('invalid_request');
  if (!request.body) throw new JobError('invalid_request');
  const reader = request.body.getReader();
  let total = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 16384) { await reader.cancel(); throw new JobError('invalid_request'); }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch { throw new JobError('invalid_request'); }
  finally { reader.releaseLock(); }
}

/** Inject policy/tokenizer and trusted quoting; absence is fail-closed, never a fixture fallback. */
export function createRunHttp({ store, sessions, catalog, prepareBudget, admission = null, origin = null, rateLimit = null, dailyCredits = 25 }) {
  const publicOrigin = trustedArtifactOrigin(origin);
  return async function handle(request, operation, runId = null) {
    try {
      const expected = { session: 'POST', create: 'POST', get: 'GET', cancel: 'POST', delete: 'DELETE' }[operation];
      if (!expected || request.method !== expected) return reply(detail('invalid_request'), 405, { Allow: expected ?? '' });
      if (operation === 'session') {
        sessions.checkOrigin(request);
        const existing = sessions.read(request);
        if (rateLimit) {
          const limit = await rateLimit('session', existing?.principalId);
          if (!limit.allowed) return throttleResponse(limit.retryAfter);
        }
        const session = existing ?? sessions.issue();
        await store.registerPrincipal(session.principalId, session.kind, dailyCredits);
        return reply({ csrf_token: session.csrfToken, expires_at: session.expiresAt, principal_kind: session.kind }, 200,
          existing ? {} : { 'Set-Cookie': sessions.cookie(session) });
      }
      const session = sessions.authenticate(request, operation !== 'get');
      if (operation === 'create') {
        const input = await readJson(request);
        if (!validate('request', input).valid) throw new JobError('invalid_request');
        const key = request.headers.get('idempotency-key');
        if (!/^[A-Za-z0-9_-]{16,128}$/.test(key ?? '')) throw new JobError('invalid_request');
        const previous = await store.readAdmission(session.principalId, key, input);
        if (previous) return reply(serializeRun(previous, publicOrigin, session.kind), 202);
        if (rateLimit) {
          const limit = await rateLimit('create', session.principalId);
          if (!limit.allowed) return throttleResponse(limit.retryAfter);
        }
        const model = catalog.find(m => m.model_id === input.model_id);
        if (!model) throw new JobError('model_unavailable');
        const checked = checkRunRequest(input, model);
        if (!checked.valid) throw new JobError(checked.code);
        const prompt = typeof input.input.prompt === 'string' ? input.input.prompt : null;
        if (prompt !== null && (!prompt.trim() || [...prompt].length > Math.min(500, model.prompt_limits.max_characters))) {
          throw new JobError(prompt.trim() ? 'prompt_too_long' : 'invalid_request');
        }
        if (!admission || !prepareBudget) throw new JobError('model_unavailable');
        // Trusted adapter must tokenize without truncation, check policy and quote all retry/startup/idle exposure.
        const quote = await admission({ request: input, model, principalId: session.principalId });
        if (!quote) throw new JobError('policy_unavailable');
        await prepareBudget();
        const run = await store.admit({ principalId: session.principalId, request: input, idempotencyKey: key, model, quote });
        return reply(serializeRun(run, publicOrigin, session.kind), 202);
      }
      if (!/^[a-z0-9][a-z0-9._-]{0,127}$/.test(runId ?? '')) throw new JobError('not_found');
      if (operation === 'delete') {
        await store.cancel(runId, session.principalId, { remove: true, expectedContract: '0.1.0' });
        return reply(null, 204);
      }
      if (operation === 'cancel') await store.cancel(runId, session.principalId, { expectedContract: '0.1.0' });
      return reply(serializeRun(await store.readOwned(runId, session.principalId), publicOrigin, session.kind), operation === 'cancel' ? 202 : 200);
    } catch (error) {
      if (error instanceof SessionError) return reply({ ...detail('invalid_request'), message: error.message }, error.status);
      const code = error instanceof JobError && Object.hasOwn(messages, error.code) ? error.code : 'internal_error';
      const body = detail(code);
      if (code === 'budget_exhausted' && Object.hasOwn(budgetReasons, error.reason)) body.message = budgetReasons[error.reason];
      return reply(body, statuses[code] ?? 503, body.retry_after_seconds ? { 'Retry-After': String(body.retry_after_seconds) } : {});
    }
  };
}
