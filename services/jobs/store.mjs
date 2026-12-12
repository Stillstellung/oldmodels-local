import { providerBudgetAvailable, providerBillingFresh } from './budget.mjs';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';

const terminal = new Set(['succeeded', 'rejected', 'failed', 'cancelled', 'expired']);
const id = prefix => `${prefix}-${randomBytes(16).toString('hex')}`;
const hash = text => createHash('sha256').update(text).digest('hex');
const canonical = value => JSON.stringify(sort(value));
function sort(value) {
  if (Array.isArray(value)) return value.map(sort);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])]));
  return value;
}
const at = value => new Date(value).getTime();
const first = async (tx, sql, values = []) => (await tx.query(sql, values)).rows[0];
function positive(value, name, maximum = 1e12) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`Invalid trusted ${name}`);
  return value;
}
export class JobError extends Error {
  constructor(code, reason = null) { super(code); this.name = 'JobError'; this.code = code; this.reason = reason; }
}

/** Internal transaction service, not an HTTP/auth/moderation boundary.
 * Caller must supply an authenticated principal, approved registry/policy result and trusted quote.
 * All writers lock principal -> budget -> run -> attempt, avoiding cross-operation deadlocks.
 */
export class JobStore {
  constructor(database, { clock = () => new Date(), maxQueued = 2, maxGlobalQueued = 8, leaseSeconds = 30, onRemove = null } = {}) {
    this.db = database;
    this.onRemove = onRemove;
    this.clock = clock;
    this.maxQueued = positive(maxQueued, 'queue limit', 100);
    this.maxGlobalQueued = positive(maxGlobalQueued, 'global queue limit', 100);
    this.leaseSeconds = positive(leaseSeconds, 'lease duration', 300);
  }
  now() { return this.clock().toISOString(); }
  async registerPrincipal(principalId, kind = 'anonymous', creditLimit = 3) {
    positive(creditLimit, 'credit limit', 1e6);
    await this.db.query('INSERT INTO principals(id,kind,daily_credit_limit) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [principalId, kind, creditLimit]);
  }
  async configureBudget(day, limitMicros, paused = false) {
    if (!Number.isSafeInteger(limitMicros) || limitMicros < 0) throw new Error('Invalid budget');
    await this.db.query(`INSERT INTO budget_days(day,limit_micros,admission_paused) VALUES ($1,$2,$3)
      ON CONFLICT(day) DO UPDATE SET limit_micros=excluded.limit_micros,admission_paused=excluded.admission_paused`, [day, limitMicros, paused]);
  }
  async readAdmission(principalId, idempotencyKey, request) {
    const run = await first(this.db, 'SELECT * FROM runs WHERE principal_id=$1 AND idempotency_key=$2', [principalId, idempotencyKey]);
    if (!run) return null;
    if (run.payload_hash !== hash(canonical(request))) throw new JobError('idempotency_conflict');
    if (run.deleted_at || at(run.expires_at) <= at(this.now())) throw new JobError('not_found');
    return run;
  }
  async admit({ principalId, request, idempotencyKey, model, quote }) {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) throw new JobError('invalid_request');
    assertValid('request', request);
    return this.admitValidated({principalId,request,idempotencyKey,quote}, () => checkRunRequest(request,model));
  }

  // The image and media boundaries validate their own signed-off request shapes.
  // All reservation, queue, identity and settlement invariants remain common.
  async admitValidated({ principalId, request, idempotencyKey, quote }, validate) {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) throw new JobError('invalid_request');
    const digest = hash(canonical(request));
    const now = this.now(), day = now.slice(0, 10);
    return this.db.transaction(async tx => {
      const principal = await first(tx, 'SELECT * FROM principals WHERE id=$1 FOR UPDATE', [principalId]);
      if (!principal || principal.account_deleted_at) throw new JobError('not_found');
      const previous = await first(tx, 'SELECT * FROM runs WHERE principal_id=$1 AND idempotency_key=$2', [principalId, idempotencyKey]);
      if (previous) {
        if (previous.payload_hash !== digest) throw new JobError('idempotency_conflict');
        if (previous.deleted_at) throw new JobError('not_found');
        return previous;
      }
      const checked = validate();
      if (!checked.valid) throw new JobError(checked.code);
      const credits = positive(quote.credits, 'credits', 1e6);
      const attempts = positive(quote.maxAttempts ?? 3, 'attempt count', 3);
      const maxCost = positive(quote.maxAttemptCostMicros, 'attempt cost');
      const timeout = positive(quote.timeoutSeconds, 'timeout', 900);
      const reserve = positive(maxCost * attempts, 'total reservation');
      const budget = await first(tx, 'SELECT * FROM budget_days WHERE day=$1 FOR UPDATE', [day]);
      if (!budget) throw new JobError('budget_exhausted', 'budget_unavailable');
      if (budget.admission_paused) throw new JobError('budget_exhausted', 'operator_paused');
      if (budget.provider_only && !providerBillingFresh(budget, new Date(now))) throw new JobError('budget_exhausted', 'billing_unavailable');
      if (budget.provider_only ? !providerBudgetAvailable(budget, new Date(now)) : Math.max(Number(budget.spent_micros), Number(budget.provider_reported_micros ?? 0)) + Number(budget.reserved_micros) + reserve > Number(budget.limit_micros)) throw new JobError('budget_exhausted');
      await tx.query('INSERT INTO credit_days(principal_id,day) VALUES ($1,$2) ON CONFLICT DO NOTHING', [principalId, day]);
      const balance = await first(tx, 'SELECT * FROM credit_days WHERE principal_id=$1 AND day=$2 FOR UPDATE', [principalId, day]);
      if (principal.daily_credit_limit !== null && balance.reserved + balance.spent + credits > principal.daily_credit_limit) throw new JobError('quota_exceeded');
      // Serialize admission across UTC day boundaries without taking provider-slot locks.
      await tx.query('SELECT pg_advisory_xact_lock(730014)');
      const globalQueued = await first(tx, "SELECT count(*)::int AS n FROM runs WHERE state='queued' AND deleted_at IS NULL");
      if (globalQueued.n >= this.maxGlobalQueued) throw new JobError('queue_full');
      const queued = await first(tx, "SELECT count(*)::int AS n FROM runs WHERE principal_id=$1 AND state='queued' AND deleted_at IS NULL", [principalId]);
      if (queued.n >= this.maxQueued) throw new JobError('queue_full');
      await tx.query('UPDATE credit_days SET reserved=reserved+$3 WHERE principal_id=$1 AND day=$2', [principalId, day, credits]);
      await tx.query('UPDATE budget_days SET reserved_micros=reserved_micros+$2 WHERE day=$1', [day, reserve]);
      const normalized = structuredClone(request);
      normalized.seed ??= randomInt(0, 4294967296);
      const run = await first(tx, `INSERT INTO runs(id,principal_id,day,idempotency_key,payload_hash,request,state,created_at,updated_at,expires_at,
        credits,max_attempts,max_attempt_cost_micros,attempt_timeout_seconds,reserved_micros)
        VALUES ($1,$2,$3,$4,$5,$6,'queued',$7,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [id('run'), principalId, day, idempotencyKey, digest, JSON.stringify(normalized), now,
        new Date(at(now) + 7 * 86400000).toISOString(), credits, attempts, maxCost, timeout, reserve]);
      await tx.query('INSERT INTO dispatch_outbox(run_id,available_at) VALUES ($1,$2)', [run.id, now]);
      return run;
    });
  }
  async withRun(runId, principalId, callback) {
    return this.db.transaction(async tx => {
      const hint = await first(tx, 'SELECT principal_id,day FROM runs WHERE id=$1', [runId]);
      if (!hint || (principalId && hint.principal_id !== principalId)) throw new JobError('not_found');
      await first(tx, 'SELECT id FROM principals WHERE id=$1 FOR UPDATE', [hint.principal_id]);
      await first(tx, 'SELECT day FROM budget_days WHERE day=$1 FOR UPDATE', [hint.day]);
      const run = await first(tx, 'SELECT * FROM runs WHERE id=$1 FOR UPDATE', [runId]);
      return callback(tx, run);
    });
  }
  async claim(modelId, mediaProvider = null) {
    // An explicit allowlist lets one dispatcher share its slot across adapters.
    // A missing/empty list must never accidentally claim every queued model.
    const modelIds = Array.isArray(modelId) ? [...new Set(modelId)] : [modelId];
    if (!modelIds.length || modelIds.length > 32 || modelIds.some(value => typeof value !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(value))) {
      throw new TypeError('An explicit model allowlist is required');
    }
    const now = this.now();
    return this.db.transaction(async tx => {
      // Find a principal first so two workers cannot claim two jobs for one visitor.
      const principal = await first(tx, `SELECT p.id FROM principals p WHERE (to_jsonb(p)->>'account_deleted_at') IS NULL AND
        NOT EXISTS (SELECT 1 FROM runs active WHERE active.principal_id=p.id AND active.state IN ('starting','running','reviewing') AND active.deleted_at IS NULL)
        AND EXISTS (SELECT 1 FROM runs r JOIN dispatch_outbox d ON d.run_id=r.id WHERE r.principal_id=p.id AND r.state='queued'
          AND r.deleted_at IS NULL AND r.expires_at>$1 AND d.available_at<=$1 AND r.request->>'model_id'=ANY($2::text[]) AND
          (r.request->>'media_provider') IS NOT DISTINCT FROM $3::text)
        ORDER BY p.id FOR UPDATE OF p SKIP LOCKED LIMIT 1`, [now, modelIds,mediaProvider]);
      if (!principal) return null;
      // Recheck after the lock for READ COMMITTED wait/re-evaluation races.
      const active = await first(tx, "SELECT count(*)::int AS n FROM runs WHERE principal_id=$1 AND state IN ('starting','running','reviewing') AND deleted_at IS NULL", [principal.id]);
      if (active.n) return null;
      const run = await first(tx, `SELECT r.* FROM runs r JOIN dispatch_outbox d ON d.run_id=r.id
        WHERE r.principal_id=$1 AND r.state='queued' AND r.deleted_at IS NULL AND r.expires_at>$2 AND d.available_at<=$2
        AND r.request->>'model_id'=ANY($3::text[]) AND
          (r.request->>'media_provider') IS NOT DISTINCT FROM $4::text ORDER BY r.created_at,r.id FOR UPDATE OF r SKIP LOCKED LIMIT 1`, [principal.id, now, modelIds,mediaProvider]);
      if (!run || run.next_attempt > run.max_attempts) return null;
      const attemptId = id('attempt'), token = randomBytes(32).toString('hex');
      const deadline = new Date(at(now) + run.attempt_timeout_seconds * 1000).toISOString();
      const lease = new Date(Math.min(at(deadline), at(now) + this.leaseSeconds * 1000)).toISOString();
      await tx.query(`INSERT INTO attempts(id,run_id,ordinal,lease_token_hash,state,lease_until,deadline_at,created_at)
        VALUES ($1,$2,$3,$4,'leased',$5,$6,$7)`, [attemptId, run.id, run.next_attempt, hash(token), lease, deadline, now]);
      await tx.query("UPDATE runs SET state='starting',current_attempt_id=$2,next_attempt=next_attempt+1,updated_at=$3 WHERE id=$1", [run.id, attemptId, now]);
      await tx.query('DELETE FROM dispatch_outbox WHERE run_id=$1', [run.id]);
      const seeds = Array.from({ length: run.request.parameters.image_count }, (_, i) => (run.request.seed + i) % 4294967296);
      return { contract_version: run.request.contract_version ?? '0.1.0', run_id: run.id, attempt_id: attemptId, lease_token: token,
        request: run.request, seeds, deadline_at: deadline, output_prefix: `runs/${run.id}/attempts/${attemptId}/` };
    });
  }
  async heartbeat(job) {
    return this.withRun(job.run_id, null, async (tx, run) => {
      const attempt = await first(tx, 'SELECT * FROM attempts WHERE id=$1 AND run_id=$2 FOR UPDATE', [job.attempt_id, run.id]);
      if (!this.current(run, attempt, job.lease_token)) return false;
      const now = this.now(), until = new Date(Math.min(at(attempt.deadline_at), at(now) + this.leaseSeconds * 1000)).toISOString();
      await tx.query('UPDATE attempts SET lease_until=$2 WHERE id=$1', [attempt.id, until]);
      await tx.query("UPDATE runs SET state='running',updated_at=$2 WHERE id=$1", [run.id, now]);
      return true;
    });
  }
  current(run, attempt, token) {
    const now = at(this.now());
    return attempt && attempt.run_id === run.id && attempt.lease_token_hash === hash(token) &&
      run.current_attempt_id === attempt.id && !run.deleted_at && at(run.expires_at) > now && ['starting','running'].includes(run.state) &&
      attempt.state === 'leased' && at(attempt.lease_until) > now && at(attempt.deadline_at) > now;
  }
  async accountAttempt(tx, run, attempt, actualMicros, source = 'reported') {
    if (!Number.isSafeInteger(actualMicros) || actualMicros < 0) throw new Error('Invalid trusted actual cost');
    if (attempt.accounting_source === 'reported' || (attempt.accounting_source === 'estimated' && source === 'estimated')) return;
    const release = attempt.accounting_source ? 0 : Number(run.max_attempt_cost_micros);
    const delta = actualMicros - Number(attempt.accounted_micros ?? 0);
    await tx.query('UPDATE budget_days SET reserved_micros=reserved_micros-$2,spent_micros=spent_micros+$3 WHERE day=$1', [run.day, release, delta]);
    await tx.query('UPDATE runs SET reserved_micros=reserved_micros-$2 WHERE id=$1', [run.id, release]);
    await tx.query('UPDATE attempts SET accounted_micros=$2,accounting_source=$3 WHERE id=$1', [attempt.id, actualMicros, source]);
  }
  async finish(tx, run, state, errorCode = null) {
    run = await first(tx, 'SELECT * FROM runs WHERE id=$1 FOR UPDATE', [run.id]);
    if (!run.credits_settled) {
      await tx.query('UPDATE credit_days SET reserved=reserved-$3,spent=spent+$4 WHERE principal_id=$1 AND day=$2', [run.principal_id, run.day, run.credits, state === 'succeeded' ? run.credits : 0]);
    }
    // Keep unresolved started-attempt reservations until report or hard deadline.
    const pending = await first(tx, 'SELECT count(*)::int AS n FROM attempts WHERE run_id=$1 AND accounting_source IS NULL', [run.id]);
    const held = pending.n * Number(run.max_attempt_cost_micros);
    const latest = await first(tx, 'SELECT reserved_micros FROM runs WHERE id=$1', [run.id]);
    const release = Number(latest.reserved_micros) - held;
    if (release < 0) throw new Error('Reservation invariant violated');
    await tx.query('UPDATE budget_days SET reserved_micros=reserved_micros-$2 WHERE day=$1', [run.day, release]);
    // Repeated settlement and late accounting must not make an old terminal event look new.
    const updatedAt = terminal.has(run.state) && run.state === state && run.error_code === errorCode ? run.updated_at : this.now();
    await tx.query('UPDATE runs SET state=$2,error_code=$3,credits_settled=true,reserved_micros=$4,updated_at=$5 WHERE id=$1', [run.id, state, errorCode, held, updatedAt]);
    await tx.query('DELETE FROM dispatch_outbox WHERE run_id=$1', [run.id]);
  }
  async report(job, { succeeded, outputs = [], actualCostMicros, retryable = false, accountingSource = 'reported' }) {
    if (!['reported', 'estimated'].includes(accountingSource)) throw new TypeError('Invalid accounting source');
    return this.withRun(job.run_id, null, async (tx, run) => {
      const attempt = await first(tx, 'SELECT * FROM attempts WHERE id=$1 AND run_id=$2 FOR UPDATE', [job.attempt_id, run.id]);
      if (!attempt || attempt.lease_token_hash !== hash(job.lease_token)) throw new JobError('not_found');
      if (attempt.accounting_source === 'reported' || (attempt.accounting_source === 'estimated' && accountingSource === 'estimated')) return { accepted: false, duplicate: true };
      // This method receives provider-verified accounting, never a browser-supplied price.
      await this.accountAttempt(tx, run, attempt, actualCostMicros, accountingSource);
      const active = this.current(run, attempt, job.lease_token);
      await tx.query('UPDATE attempts SET state=$2 WHERE id=$1', [attempt.id, succeeded ? 'completed' : 'failed']);
      if (!active) {
        await this.cleanup(tx, attempt);
        if (terminal.has(run.state)) await this.finish(tx, run, run.state, run.error_code);
        else if (run.current_attempt_id === attempt.id && ['starting','running'].includes(run.state)) {
          if (run.next_attempt <= run.max_attempts) await this.requeue(tx, run);
          else await this.finish(tx, run, 'failed', 'timed_out');
        }
        return { accepted: false, stale: true };
      }
      if (succeeded) {
        assertValid('worker-event', { type: 'completed', run_id: run.id, attempt_id: attempt.id,
          lease_token: job.lease_token, at: this.now(), outputs, gpu_seconds: 0 });
        // Validate identity/shape here; inspecting actual objects and moderation is review work.
        const prefix = `runs/${run.id}/attempts/${attempt.id}/`;
        if (outputs.length !== run.request.parameters.image_count || new Set(outputs.map(o => o.object_key)).size !== outputs.length ||
          !outputs.every(o => /^image-[0-9]+\.png$/.test(o.object_key.slice(prefix.length)) &&
            o.object_key.startsWith(prefix) && o.width === run.request.parameters.width && o.height === run.request.parameters.height)) {
          throw new JobError('invalid_request');
        }
        await tx.query('INSERT INTO candidate_outputs(attempt_id,payload) VALUES ($1,$2)', [attempt.id, JSON.stringify(outputs)]);
        await tx.query("UPDATE runs SET state='reviewing',updated_at=$2,review_deadline_at=$3 WHERE id=$1", [run.id, this.now(), new Date(at(this.now()) + 120000).toISOString()]);
        return { accepted: true, reviewing: true };
      }
      await this.cleanup(tx, attempt);
      if (retryable && run.next_attempt <= run.max_attempts) await this.requeue(tx, run);
      else await this.finish(tx, run, 'failed', 'worker_failed');
      return { accepted: true, retrying: retryable && run.next_attempt <= run.max_attempts };
    });
  }
  async requeue(tx, run) {
    await tx.query("UPDATE runs SET state='queued',current_attempt_id=NULL,updated_at=$2 WHERE id=$1", [run.id, this.now()]);
    const delay = Math.min(30, 2 ** (run.next_attempt - 1));
    const available = new Date(at(this.now()) + delay * 1000).toISOString();
    await tx.query('INSERT INTO dispatch_outbox(run_id,available_at) VALUES ($1,$2) ON CONFLICT(run_id) DO UPDATE SET available_at=excluded.available_at', [run.id, available]);
  }
  async cleanup(tx, attempt) {
    await tx.query('DELETE FROM candidate_outputs WHERE attempt_id=$1', [attempt.id]);
    // A cleanup consumer must repeat after hard deadline to catch late uploads.
    await tx.query('INSERT INTO cleanup_outbox(attempt_id,available_at) VALUES ($1,$2) ON CONFLICT(attempt_id) DO UPDATE SET available_at=excluded.available_at', [attempt.id, attempt.deadline_at]);
  }
  async review(runId, attemptId, { approved, result = null }) {
    return this.withRun(runId, null, async (tx, run) => {
      if (run.deleted_at || run.state !== 'reviewing' || run.current_attempt_id !== attemptId) return false;
      if (at(run.expires_at) <= at(this.now()) || at(run.review_deadline_at) <= at(this.now())) {
        const attempt = await first(tx, 'SELECT * FROM attempts WHERE id=$1', [attemptId]);
        await this.cleanup(tx, attempt);
        const expired = at(run.expires_at) <= at(this.now());
        await this.finish(tx, run, expired ? 'expired' : 'failed', expired ? 'expired' : 'policy_unavailable');
        return false;
      }
      if (approved) {
        assertValid('recipe', result?.recipe);
        for (const artifact of result?.artifacts ?? []) assertValid('common#/$defs/Artifact', artifact);
        const candidate = await first(tx, 'SELECT payload FROM candidate_outputs WHERE attempt_id=$1', [attemptId]);
        const seeds = Array.from({ length: run.request.parameters.image_count }, (_, i) => (run.request.seed + i) % 4294967296);
        if (!candidate || result.artifacts.length !== candidate.payload.length || result.recipe.run_id !== run.id ||
            result.recipe.runtime_id !== run.request.runtime_id || result.recipe.accession_id !== run.request.accession_id ||
            result.recipe.model_id !== run.request.model_id || result.recipe.preset_id !== run.request.preset_id ||
            canonical(result.recipe.seeds) !== canonical(seeds) || result.recipe.outputs.length !== candidate.payload.length ||
            canonical(result.recipe.input) !== canonical(run.request.input) || canonical(result.recipe.parameters) !== canonical(run.request.parameters) ||
            !result.artifacts.every((artifact, i) => artifact.sha256 === candidate.payload[i].sha256 &&
              artifact.width === candidate.payload[i].width && artifact.height === candidate.payload[i].height && artifact.byte_size === candidate.payload[i].byte_size &&
              artifact.artifact_id === result.recipe.outputs[i].artifact_id && artifact.sha256 === result.recipe.outputs[i].sha256 &&
              artifact.width === result.recipe.outputs[i].width && artifact.height === result.recipe.outputs[i].height && seeds[i] === result.recipe.outputs[i].seed)) throw new JobError('invalid_request');
        await tx.query('UPDATE runs SET result=$2 WHERE id=$1', [run.id, JSON.stringify(result)]);
      } else {
        const attempt = await first(tx, 'SELECT * FROM attempts WHERE id=$1', [attemptId]);
        await this.cleanup(tx, attempt);
      }
      await this.finish(tx, run, approved ? 'succeeded' : 'rejected', approved ? null : 'policy_blocked');
      return true;
    });
  }
  async cancel(runId, principalId, { remove = false, expectedContract = null } = {}) {
    return this.withRun(runId, principalId, async (tx, run) => {
      if (run.deleted_at) return true;
      if (expectedContract && run.request?.contract_version !== expectedContract) throw new JobError('not_found');
      if (!terminal.has(run.state)) await this.finish(tx, run, 'cancelled', 'cancelled');
      if (remove || run.state !== 'succeeded') {
        const attempts = (await tx.query('SELECT * FROM attempts WHERE run_id=$1', [run.id])).rows;
        for (const attempt of attempts) await this.cleanup(tx, attempt);
      }
      if (remove) await this.onRemove?.(tx, run);
      if (remove) await tx.query('UPDATE runs SET deleted_at=$2,request=NULL,result=NULL,current_attempt_id=NULL WHERE id=$1', [run.id, this.now()]);
      return true;
    });
  }
  async readOwned(runId, principalId) {
    const run = await first(this.db, 'SELECT id,state,request,result,error_code,created_at,updated_at,expires_at FROM runs WHERE id=$1 AND principal_id=$2 AND deleted_at IS NULL AND expires_at>$3', [runId, principalId, this.now()]);
    if (!run) throw new JobError('not_found');
    // No attempt secrets, candidate objects or internal billing in owner reads.
    if (run.state !== 'succeeded') run.result = null;
    return run;
  }
  async reconcile() {
    const now = this.now();
    const ids = (await this.db.query(`SELECT DISTINCT r.id FROM runs r LEFT JOIN attempts a ON a.run_id=r.id
      WHERE (a.accounting_source IS NULL AND a.deadline_at<=$1)
        OR (a.id=r.current_attempt_id AND a.state='leased' AND a.lease_until<=$1 AND r.state IN ('starting','running'))
        OR (r.state='reviewing' AND r.review_deadline_at<=$1)
        OR (r.expires_at<=$1 AND r.deleted_at IS NULL)`, [now])).rows;
    for (const { id: runId } of ids) await this.withRun(runId, null, async (tx, run) => {
      const attempts = (await tx.query('SELECT * FROM attempts WHERE run_id=$1 FOR UPDATE', [run.id])).rows;
      if (run.state === 'reviewing' && at(run.review_deadline_at) <= at(now)) {
        for (const attempt of attempts) await this.cleanup(tx, attempt);
        await this.finish(tx, run, 'failed', 'policy_unavailable');
      }
      for (const attempt of attempts) {
        if (attempt.accounting_source === null && at(attempt.deadline_at) <= at(now)) {
          await this.accountAttempt(tx, run, attempt, Number(run.max_attempt_cost_micros), 'estimated');
          await this.cleanup(tx, attempt);
        }
        if (attempt.id === run.current_attempt_id && attempt.state === 'leased' && at(attempt.lease_until) <= at(now) && !terminal.has(run.state)) {
          await tx.query("UPDATE attempts SET state='lost' WHERE id=$1", [attempt.id]);
          if (run.next_attempt <= run.max_attempts) await this.requeue(tx, run);
          else await this.finish(tx, run, 'failed', 'timed_out');
        }
      }
      if (at(run.expires_at) <= at(now) && !run.deleted_at) {
        if (!terminal.has(run.state)) await this.finish(tx, run, 'expired', 'expired');
        for (const attempt of attempts) await this.cleanup(tx, attempt);
        await tx.query('UPDATE runs SET deleted_at=$2,request=NULL,result=NULL,current_attempt_id=NULL WHERE id=$1', [run.id, now]);
      } else if (terminal.has(run.state)) await this.finish(tx, run, run.state, run.error_code);
    });
  }
}
