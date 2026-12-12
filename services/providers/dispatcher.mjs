import { estimateAttemptCost } from './cost-estimate.mjs';
import { randomBytes } from 'node:crypto';
import { JobStore } from '../jobs/store.mjs';

const first = async (db, sql, values = []) => (await db.query(sql, values)).rows[0];
const terminal = new Set(['succeeded', 'failed', 'rejected', 'cancelled', 'expired']);
const millis = value => new Date(value).getTime();

/** One bounded request-driven step. No timers, background work, or provider replay.
 * Call from authenticated owner polling and a trusted reconciliation route.
 * acceptOutput validates worker binding/integrity/policy and saves private bytes,
 * returning {outputs,result,approved?}. It MUST be idempotent by attempt ID.
 * Successful measured jobs use resource/runtime estimates; missing timing and failures retain the reserved bound.
 */
export function createModelDispatcher({ database, store, transport, acceptOutput, modelIds = ['sd-1-4'],
  clock = () => new Date(), operationSeconds = 30, lane = 'global', recordPerformance = async () => {} }) {
  if (!database || !store || !transport || typeof acceptOutput !== 'function') throw new TypeError('Missing dispatcher dependencies');
  if (!Number.isSafeInteger(operationSeconds) || operationSeconds < 1 || operationSeconds > 120) throw new TypeError('Invalid operation lease');
  if (!Array.isArray(modelIds) || !modelIds.length || modelIds.length > 32 ||
      modelIds.some(id => typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(id))) throw new TypeError('Invalid model allowlist');
  const allowedModels = [...new Set(modelIds)];
  const cpuModels = new Set(['deepdream', 'ganbreeder', 'biggan', 'dcgan', 'pix2pix', 'efros-leung', 'image-quilting', 'draw', 'original-vae', 'aligndraw', 'attngan-coco']);
  if (!['global','cpu','gpu'].includes(lane) || (lane !== 'global' && allowedModels.some(id => cpuModels.has(id) !== (lane === 'cpu')))) throw new TypeError('Invalid dispatch lane/model allowlist');
  const now = () => clock().toISOString();

  async function acquire() {
    return database.transaction(async tx => {
      await tx.query('SELECT id FROM provider_dispatch_slot WHERE id=1 FOR UPDATE');
      let record = lane === 'global'
        ? await first(tx, "SELECT * FROM provider_dispatches WHERE state <> 'settled' FOR UPDATE")
        : await first(tx, "SELECT * FROM provider_dispatches WHERE state <> 'settled' AND lane IN ($1,'global') FOR UPDATE", [lane]);
      const instant = now(), token = randomBytes(32).toString('hex');
      let fresh = false;
      if (!record) {
        // Do not overlap work claimed by another worker implementation.
        const active = lane === 'global'
          ? await first(tx, `SELECT id FROM runs WHERE state IN ('starting','running','reviewing') LIMIT 1`)
          : await first(tx, `SELECT r.id FROM runs r WHERE r.state IN ('starting','running','reviewing') AND
              (r.request->>'model_id'=ANY($1::text[]) OR NOT EXISTS
                (SELECT 1 FROM provider_dispatches d WHERE d.run_id=r.id AND d.state <> 'settled')) LIMIT 1`, [allowedModels]);
        if (active) return null;
        // Bind JobStore's transaction to this transaction: claim and journal are atomic.
        const bound = new JobStore({ query: (sql, values) => tx.query(sql, values), transaction: callback => callback(tx) },
          { clock, leaseSeconds: store.leaseSeconds, maxQueued: store.maxQueued });
        const job = await bound.claim(allowedModels);
        if (!job) return null;
        const run = await first(tx, 'SELECT max_attempts FROM runs WHERE id=$1', [job.run_id]);
        if (run.max_attempts !== 1) throw new Error('Pilot requires exactly one provider attempt');
        // Provider completion is fenced by a persisted attempt, not browser liveness.
        // A visitor closing a tab must never cause a second GPU submission.
        await tx.query('UPDATE attempts SET lease_until=deadline_at WHERE id=$1', [job.attempt_id]);
        const values = [job.attempt_id, job.run_id, JSON.stringify(job), job.deadline_at, instant];
        record = lane === 'global'
          ? await first(tx, `INSERT INTO provider_dispatches(attempt_id,run_id,job,state,deadline_at,created_at,updated_at)
              VALUES ($1,$2,$3,'intent',$4,$5,$5) RETURNING *`, values)
          : await first(tx, `INSERT INTO provider_dispatches(attempt_id,run_id,job,state,deadline_at,created_at,updated_at,lane)
              VALUES ($1,$2,$3,'intent',$4,$5,$5,$6) RETURNING *`, [...values,lane]);
        fresh = true;
      } else if (record.operation_token && millis(record.operation_until) > millis(instant)) return null;
      const until = fresh ? record.deadline_at : new Date(Math.min(millis(record.deadline_at), millis(instant) + operationSeconds * 1000)).toISOString();
      await tx.query('UPDATE provider_dispatches SET operation_token=$2,operation_until=$3,updated_at=$4 WHERE attempt_id=$1',
        [record.attempt_id, token, until, instant]);
      return { record, token, fresh };
    });
  }

  const owned = (record, token) => first(database, 'SELECT * FROM provider_dispatches WHERE attempt_id=$1 AND operation_token=$2', [record.attempt_id, token]);
  async function release(record, token, state) {
    await database.query(`UPDATE provider_dispatches SET state=COALESCE($3,state),operation_token=NULL,operation_until=NULL,updated_at=$4,
      job=CASE WHEN $3='settled' THEN jsonb_build_object('run_id',run_id,'attempt_id',attempt_id) ELSE job END
      WHERE attempt_id=$1 AND operation_token=$2`, [record.attempt_id, token, state ?? null, now()]);
  }
  async function cancelProvider(record) {
    if (!record.call_id) return;
    try {
      await transport.cancel(record.call_id);
      await database.query('UPDATE provider_dispatches SET cancel_requested_at=$2,updated_at=$2 WHERE attempt_id=$1', [record.attempt_id, now()]);
    } catch { /* Keep the global slot and reservation until the hard deadline. */ }
  }
  async function expire(record) {
    await cancelProvider(record);
    await store.withRun(record.run_id, null, async (tx, run) => {
      const attempt = await first(tx, 'SELECT * FROM attempts WHERE id=$1 FOR UPDATE', [record.attempt_id]);
      if (!attempt.accounting_source) await store.accountAttempt(tx, run, attempt, Number(run.max_attempt_cost_micros), 'estimated');
      if (!terminal.has(run.state)) {
        await store.cleanup(tx, attempt);
        await store.finish(tx, run, 'failed', 'timed_out');
      } else await store.finish(tx, run, run.state, run.error_code);
    });
  }
  async function completedFailure(record, code = 'worker_failed') {
    // Only use when the provider returned a terminal result. Unknown transport
    // errors retain their slot/reservation and are reconciled at the deadline.
    await store.withRun(record.run_id, null, async (tx, run) => {
      const attempt = await first(tx, 'SELECT * FROM attempts WHERE id=$1 FOR UPDATE', [record.attempt_id]);
      await store.accountAttempt(tx, run, attempt, Number(run.max_attempt_cost_micros), 'estimated');
      await tx.query("UPDATE attempts SET state='completed' WHERE id=$1", [record.attempt_id]);
      await store.cleanup(tx, attempt);
      if (!terminal.has(run.state)) await store.finish(tx, run, code === 'policy_blocked' ? 'rejected' : 'failed', code);
      else await store.finish(tx, run, run.state, run.error_code);
    });
  }

  async function tick() {
    const acquired = await acquire();
    if (!acquired) return { state: 'idle' };
    let { record } = acquired;
    const { token, fresh } = acquired;
    try {
      if (millis(record.deadline_at) <= millis(now())) {
        await expire(record);
        await release(record, token, 'settled');
        return { state: 'expired', runId: record.run_id };
      }
      let run = await first(database, 'SELECT * FROM runs WHERE id=$1', [record.run_id]);
      if (terminal.has(run.state) || run.deleted_at) {
        // Cancellation/deletion no longer needs prompt or lease credentials.
        await database.query(`UPDATE provider_dispatches SET job=jsonb_build_object('run_id',run_id,'attempt_id',attempt_id)
          WHERE attempt_id=$1 AND operation_token=$2`, [record.attempt_id, token]);
        const attempt = await first(database, 'SELECT state FROM attempts WHERE id=$1', [record.attempt_id]);
        if (attempt?.state === 'completed') {
          await release(record, token, 'settled');
          return { state: 'completed', runId: record.run_id };
        }
        await cancelProvider(record);
        // Cancellation acknowledgement is not proof of stopped/billed compute.
        return { state: 'cancelling', runId: record.run_id };
      }
      if (fresh) {
        let call;
        try {
          call = await transport.spawn({ runId: record.run_id, attemptId: record.attempt_id,
            prompt: record.job.request.input.prompt, seed: record.job.request.seed,
            modelId: record.job.request.model_id, input: record.job.request.input,
            parameters: record.job.request.parameters, accessionId: record.job.request.accession_id,
            runtimeId: record.job.request.runtime_id, presetId: record.job.request.preset_id,
            deadlineAt: new Date(record.deadline_at).toISOString() });
        } catch (error) {
          if (typeof error?.callId === 'string' && /^fc-[A-Za-z0-9_-]{1,200}$/.test(error.callId)) {
            call = { callId: error.callId };
          } else {
            await release(record, token, 'uncertain');
            return { state: 'uncertain', runId: record.run_id };
          }
        }
        if (typeof call?.callId !== 'string' || !/^fc-[A-Za-z0-9_-]{1,200}$/.test(call.callId)) {
          await release(record, token, 'uncertain');
          return { state: 'uncertain', runId: record.run_id };
        }
        // Always retain an ID returned after a timeout/fence change so it can be cancelled.
        await database.query(`UPDATE provider_dispatches SET call_id=$2,state=CASE WHEN state='settled' THEN state ELSE 'submitted' END,updated_at=$3
          WHERE attempt_id=$1 AND call_id IS NULL`, [record.attempt_id, call.callId, now()]);
        record = { ...record, call_id: call.callId };
        const current = await owned(record, token);
        run = await first(database, 'SELECT state,deleted_at FROM runs WHERE id=$1', [record.run_id]);
        if (!current || millis(record.deadline_at) <= millis(now()) || terminal.has(run.state) || run.deleted_at) {
          await cancelProvider(record);
        } else {
          await store.withRun(record.run_id, null, async (tx, currentRun) => {
            const attempt = await first(tx, 'SELECT * FROM attempts WHERE id=$1', [record.attempt_id]);
            if (store.current(currentRun, attempt, record.job.lease_token)) {
              await tx.query("UPDATE runs SET state='running',updated_at=$2 WHERE id=$1", [record.run_id, now()]);
            }
          });
        }
        return { state: 'submitted', runId: record.run_id };
      }
      if (!record.call_id) {
        // A crash after intent commit is indistinguishable from accepted spawn.
        await release(record, token, 'uncertain');
        return { state: 'uncertain', runId: record.run_id };
      }
      const response = await transport.read(record.call_id, { deadlineAt: new Date(record.deadline_at).toISOString() });
      if (!await owned(record, token)) return { state: 'fenced', runId: record.run_id };
      if (response.state === 'failed') {
        const code = response.error_code === 'policy_blocked' ? 'policy_blocked' : 'worker_failed';
        await completedFailure(record, code);
        await release(record, token, 'settled');
        return { state: code === 'policy_blocked' ? 'rejected' : 'failed', runId: record.run_id };
      }
      if (response.state !== 'completed') return { state: 'running', runId: record.run_id };
      // heartbeat is deliberately avoided: the standard short worker lease must
      // not shorten this durable provider attempt's hard-deadline lease.
      const attempt = await first(database, 'SELECT * FROM attempts WHERE id=$1', [record.attempt_id]);
      run = await first(database, 'SELECT * FROM runs WHERE id=$1', [record.run_id]);
      if (run.state !== 'reviewing' && !store.current(run, attempt, record.job.lease_token)) return { state: 'fenced', runId: record.run_id };
      let accepted;
      try {
        accepted = await acceptOutput(record.job, response.value);
      } catch (error) {
        if (!['policy_blocked', 'worker_failed'].includes(error?.code)) throw error;
        console.warn('Model output rejected', { run_id: record.run_id, model_id: record.job.request.model_id, preset_id: record.job.request.preset_id, code: error.code });
        if (!await owned(record, token)) return { state: 'fenced', runId: record.run_id };
        await completedFailure(record, error.code);
        await release(record, token, 'settled');
        return { state: error.code === 'policy_blocked' ? 'rejected' : 'failed', runId: record.run_id };
      }
      if (!await owned(record, token)) return { state: 'fenced', runId: record.run_id };
      if (accepted.approved === false) {
        await completedFailure(record, 'policy_blocked');
        await release(record, token, 'settled');
        return { state: 'rejected', runId: record.run_id };
      }
      try { await recordPerformance(run, attempt, response.value?.[1], clock()); }
      catch { console.warn('Generation timing could not be recorded'); }
      const report = await store.report(record.job, { succeeded: true, outputs: accepted.outputs,
        actualCostMicros: estimateAttemptCost(run, response.value?.[1]), accountingSource: 'estimated' });
      if (report.accepted || report.duplicate) await store.review(record.run_id, record.attempt_id, { approved: true, result: accepted.result });
      await release(record, token, 'settled');
      return { state: 'completed', runId: record.run_id };
    } finally {
      await release(record, token);
    }
  }
  return { tick };
}

// Preserve existing callers and the proven SD-only default during rollout.
export const createSd14Dispatcher = createModelDispatcher;
