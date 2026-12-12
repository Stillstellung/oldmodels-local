#!/usr/bin/env node
import { BILLING_MAX_AGE_MS } from '../../services/jobs/budget.mjs';
import { createPostgresDatabase } from '../../services/jobs/postgres.mjs';

const TERMINAL = "('succeeded','rejected','failed','cancelled','expired')";
const number = (value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

export function thresholds(env = process.env, args = {}) {
  return {
    maxQueueAgeSeconds: number(args.maxQueueAgeSeconds ?? env.OLD_MODELS_HEALTH_MAX_QUEUE_AGE_SECONDS, 300, { max: 86400 * 30 }),
    maxFailures: number(args.maxFailures ?? env.OLD_MODELS_HEALTH_MAX_FAILURES, 5, { max: 1000000 }),
    maxStuckReservations: number(args.maxStuckReservations ?? env.OLD_MODELS_HEALTH_MAX_STUCK_RESERVATIONS, 0, { max: 1000000 }),
    maxBudgetUtilization: number(args.maxBudgetUtilization ?? env.OLD_MODELS_HEALTH_MAX_BUDGET_UTILIZATION, 0.9, { min: 0, max: 1 }),
    maxStaleDispatches: number(args.maxStaleDispatches ?? env.OLD_MODELS_HEALTH_MAX_STALE_DISPATCHES, 0, { max: 1000000 }),
    maxReconcilerAgeSeconds: number(args.maxReconcilerAgeSeconds ?? env.OLD_MODELS_HEALTH_MAX_RECONCILER_AGE_SECONDS, 180, { max: 86400 * 30 }),
  };
}

const int = value => Number(value ?? 0);
const row = (result) => result.rows?.[0] ?? {};

/** Pure policy evaluation. Evidence is deliberately aggregate and contains no private identifiers. */
export function evaluateHealth(evidence, limits) {
  const checks = [];
  const add = (name, status, message, value = undefined) => checks.push({ name, status, message, ...(value === undefined ? {} : { value }) });
  if (!evidence.budget) add('budget', 'healthy', 'current UTC budget row is not initialized; no admissions yet');
  else {
    const limit = int(evidence.budget.limitMicros), used = evidence.budget.providerOnly ? int(evidence.budget.providerReportedMicros) : int(evidence.budget.reservedMicros) + Math.max(int(evidence.budget.spentMicros), int(evidence.budget.providerReportedMicros));
    const billingAge = evidence.budget.providerFetchedAt == null ? NaN : new Date(evidence.asOf).getTime() - new Date(evidence.budget.providerFetchedAt).getTime();
    if (evidence.budget.providerOnly && (!Number.isFinite(billingAge) || billingAge < 0 || billingAge > BILLING_MAX_AGE_MS)) add('billing', 'actionable', 'Modal billing snapshot is missing, invalid or stale; new admissions are paused');
    if (limit <= 0) add('budget', 'unknown', 'current UTC budget limit is unavailable');
    else if (used / limit > limits.maxBudgetUtilization) add('budget', 'actionable', 'budget utilization exceeds threshold', { utilization: used / limit, usedMicros: used, limitMicros: limit, admissionPaused: Boolean(evidence.budget.admissionPaused) });
    else if (evidence.budget.admissionPaused) add('budget', 'healthy', 'admission is paused; maintenance remains monitored', { usedMicros: used, limitMicros: limit, admissionPaused: true });
    else add('budget', 'healthy', 'within configured utilization threshold', { utilization: used / limit, usedMicros: used, limitMicros: limit });
  }
  const q = evidence.queue;
  if (!q) add('queue', 'unknown', 'queue evidence is unavailable');
  else if (q.oldestAgeSeconds !== null && q.oldestAgeSeconds > limits.maxQueueAgeSeconds) add('queue', 'actionable', 'oldest queued job exceeds threshold', q);
  else add('queue', 'healthy', 'queued work is within threshold', q);
  for (const [name, key, limit, label] of [['failures', 'failures24h', limits.maxFailures, 'failed runs in the last 24 hours'], ['reservations', 'stuckReservations', limits.maxStuckReservations, 'stuck reservation records'], ['dispatch', 'staleDispatches', limits.maxStaleDispatches, 'stale provider dispatch records']]) {
    if (!Object.hasOwn(evidence, key) || evidence[key] == null) add(name, 'unknown', `${label} evidence is unavailable`);
    else { const value = int(evidence[key]); add(name, value > limit ? 'actionable' : 'healthy', `${value} ${label}`, value); }
  }
  if (!evidence.reconciler) add('reconciler', 'unknown', 'reconciler heartbeat evidence is unavailable');
  else if (evidence.reconciler.ageSeconds === null) add('reconciler', 'unknown', 'maintenance heartbeat has no timestamp');
  else add('reconciler', evidence.reconciler.ageSeconds > limits.maxReconcilerAgeSeconds ? 'actionable' : 'healthy',
    evidence.reconciler.ageSeconds > limits.maxReconcilerAgeSeconds ? 'maintenance heartbeat is stale' : 'maintenance heartbeat is fresh', evidence.reconciler.ageSeconds);
  const actionable = checks.filter(c => c.status === 'actionable');
  const unknown = checks.filter(c => c.status === 'unknown');
  return { status: actionable.length ? 'unhealthy' : unknown.length ? 'unknown' : 'healthy', checks, thresholds: limits, asOf: evidence.asOf };
}

export async function collectHealth(database, now = new Date()) {
  const asOf = new Date(now).toISOString();
  return database.transaction(async tx => {
    await tx.query('SET TRANSACTION READ ONLY');
    const budget = await tx.query('SELECT * FROM budget_days WHERE day=$1', [asOf.slice(0, 10)]);
    const summary = row(await tx.query(`SELECT
      (SELECT count(*)::int FROM runs WHERE state='queued' AND deleted_at IS NULL) AS queue_count,
      (SELECT EXTRACT(EPOCH FROM ($1::timestamptz - min(created_at))) FROM runs WHERE state='queued' AND deleted_at IS NULL) AS queue_oldest_age_seconds,
      (SELECT count(*)::int FROM runs WHERE state='failed' AND updated_at >= $1::timestamptz - interval '24 hours') AS failures_24h,
      (SELECT count(*) FROM attempts WHERE accounting_source IS NULL AND deadline_at <= $1::timestamptz) +
        (SELECT count(*) FROM runs r WHERE r.state IN ${TERMINAL} AND r.reserved_micros > 0 AND r.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.run_id=r.id AND a.accounting_source IS NULL AND a.deadline_at > $1::timestamptz)) AS stuck_reservations,
      (SELECT count(*)::int FROM provider_dispatches
        WHERE state <> 'settled' AND (deadline_at <= $1::timestamptz OR (operation_until IS NOT NULL AND operation_until <= $1::timestamptz - interval '180 seconds'))) AS stale_dispatches,
      to_regclass('operational_heartbeats') AS heartbeat_table`, [asOf]));
    const b = row(budget);
    let reconciler = null;
    if (summary.heartbeat_table) {
      const heartbeat = row(await tx.query("SELECT EXTRACT(EPOCH FROM ($1::timestamptz - last_success_at)) AS age_seconds FROM operational_heartbeats WHERE name='maintenance'", [asOf]));
      reconciler = { ageSeconds: heartbeat.age_seconds == null ? null : Number(heartbeat.age_seconds) };
    }
    return {
      asOf,
      budget: budget.rows.length ? { limitMicros: int(b.limit_micros), reservedMicros: int(b.reserved_micros), spentMicros: int(b.spent_micros), providerReportedMicros: int(b.provider_reported_micros), providerOnly: Boolean(b.provider_only), providerFetchedAt: b.provider_fetched_at ?? null, admissionPaused: Boolean(b.admission_paused) } : null,
      queue: { count: int(summary.queue_count), oldestAgeSeconds: summary.queue_oldest_age_seconds == null ? null : Number(summary.queue_oldest_age_seconds) },
      failures24h: int(summary.failures_24h), stuckReservations: int(summary.stuck_reservations), staleDispatches: int(summary.stale_dispatches),
      reconciler,
    };
  });
}

export async function readHealth(database, now = new Date(), args = {}, env = process.env) {
  const limits = thresholds(env, args);
  return evaluateHealth(await collectHealth(database, now), limits);
}

export function checkFailure(report) { return report?.status === 'unhealthy' || report?.status === 'unknown'; }

function parse(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i]?.replace(/^--/, '');
    if (key === 'json') out.json = true;
    else if (key && argv[i + 1] !== undefined) out[key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = argv[++i];
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const parsed = parse(process.argv), url = process.env.OLD_MODELS_DATABASE_URL;
  if (!url) { console.error('OLD_MODELS_DATABASE_URL is required'); process.exitCode = 3; }
  else {
    const db = createPostgresDatabase(url);
    try {
      const report = evaluateHealth(await collectHealth(db), thresholds(process.env, parsed));
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.status === 'unhealthy' ? 2 : report.status === 'unknown' ? 3 : 0;
    } catch (error) { console.error(`health check unavailable: ${error?.code || error?.name || 'database error'}`); process.exitCode = 3; }
    finally { await db.close(); }
  }
}
