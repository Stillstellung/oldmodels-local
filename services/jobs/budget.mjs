import { requireLocalCompute } from '../providers/self-hosted.mjs';

export const BETA_DAILY_LIMIT_MICROS = 30_000_000;
// Keep finite rows for the credit and spend ledgers even on a single-user device.
export const SELF_HOSTED_LIMIT_MICROS = 1_000_000_000;
export const UNMETERED_DAILY_CREDITS = 1_000_000;

export function providerBillingMode(env = process.env) {
  const mode = env.OLD_MODELS_PROVIDER_BILLING ?? 'modal';
  if (!['modal', 'none'].includes(mode)) throw new Error("OLD_MODELS_PROVIDER_BILLING must be 'modal' or 'none'");
  if (mode === 'none') requireLocalCompute(env);
  return mode;
}

export function unmetered(env = process.env) {
  const raw = env.OLD_MODELS_UNMETERED ?? '0';
  if (!['0', '1'].includes(raw)) throw new Error("OLD_MODELS_UNMETERED must be '0' or '1'");
  if (raw === '1' && providerBillingMode(env) !== 'none') throw new Error("OLD_MODELS_UNMETERED requires explicit local billing");
  return raw === '1';
}

export function configuredDailyBudgetMicros(env = process.env) {
  const ceiling = providerBillingMode(env) === 'none' ? SELF_HOSTED_LIMIT_MICROS : BETA_DAILY_LIMIT_MICROS;
  const raw = env.OLD_MODELS_DAILY_BUDGET_MICROS;
  const relaxed = unmetered(env);
  if (raw === undefined) return relaxed ? ceiling : BETA_DAILY_LIMIT_MICROS;
  const value = Number(raw);
  if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value > ceiling) {
    throw new Error('OLD_MODELS_DAILY_BUDGET_MICROS must be an integer from 0 through ' + ceiling);
  }
  return value;
}

export async function prepareBetaBudget(database, now = new Date(), env = process.env) {
  const day = now.toISOString().slice(0, 10);
  // A switch back to hosted must restore the billing freshness gate on the same UTC day.
  const billed = providerBillingMode(env) === 'modal';
  await database.query(`INSERT INTO budget_days(day,limit_micros) VALUES ($1,$2)
    ON CONFLICT(day) DO UPDATE SET limit_micros=LEAST(budget_days.limit_micros,EXCLUDED.limit_micros)`,
    [day, configuredDailyBudgetMicros(env)]);
  if (!billed) {
    await database.query('UPDATE budget_days SET provider_only=false WHERE day=$1 AND provider_only', [day]);
    return;
  }
  const billing = await database.query("SELECT to_regclass('public.provider_billing_days') AS relation");
  if (billing.rows[0]?.relation) await database.query(`UPDATE budget_days b SET provider_only=true,
    provider_reported_micros=coalesce(p.gross_micros,b.provider_reported_micros), provider_fetched_at=coalesce(p.fetched_at,b.provider_fetched_at)
    FROM (SELECT $1::date AS day) d LEFT JOIN provider_billing_days p ON d.day=p.day
    WHERE b.day=d.day`,[day]);
}

// Keep $3 inside the approved limit for reporting delay and in-flight work.
export const PROVIDER_BUFFER_MICROS = 3_000_000;
export const BILLING_MAX_AGE_MS = 2 * 60 * 60 * 1000;
export function providerBillingFresh(budget, now = new Date()) {
  const fetched = new Date(budget.provider_fetched_at).getTime();
  return Number.isFinite(fetched) && now.getTime() - fetched >= 0 && now.getTime() - fetched <= BILLING_MAX_AGE_MS;
}
export function providerBudgetAvailable(budget, now = new Date()) {
  return providerBillingFresh(budget, now) && Number(budget.provider_reported_micros) + PROVIDER_BUFFER_MICROS < Number(budget.limit_micros);
}
