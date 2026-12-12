import { profileName } from './runtime-profile.mjs';

const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isLoopback(origin) {
  const url = new URL(origin);
  return url.origin === origin && loopback.has(url.hostname) && ['http:', 'https:'].includes(url.protocol);
}

export function selfHosted(env = process.env) {
  const enabled = profileName(env) === 'kubernetes-ampere';
  if (enabled && (env.VERCEL || env.VERCEL_ENV)) throw new Error('Self-hosting is unavailable on hosted deployments');
  return enabled;
}

/** Docker Compose has one private service. Kubernetes uses an explicitly allowed internal DNS suffix. */
export function trustedProvider(url, env = process.env) {
  const parsed = new URL(url);
  if (parsed.username || parsed.password || parsed.hash) return false;
  if (!selfHosted(env)) return parsed.protocol === 'https:' && parsed.hostname.endsWith('.modal.run');
  if (parsed.href === 'http://control:8443/') return true;
  if (parsed.protocol !== 'https:') return false;
  return (env.OLD_MODELS_PROVIDER_URL_SUFFIXES ?? '').split(',').map(value => value.trim())
    .some(suffix => ['.svc', '.svc.cluster.local'].includes(suffix) && parsed.hostname.endsWith(suffix));
}

export function requireLocalCompute(env) {
  if (!selfHosted(env) || env.OLD_MODELS_MUSEUM_SERVICE_URL ||
      (env.OLD_MODELS_MEDIA_PROVIDER && env.OLD_MODELS_MEDIA_PROVIDER !== 'local') ||
      (env.OLD_MODELS_MODAL_SERVICE_URL && !trustedProvider(env.OLD_MODELS_MODAL_SERVICE_URL, env))) {
    throw new Error('Unbilled execution requires exclusively self-hosted providers');
  }
}

export function localOwnerEnabled(env = process.env) {
  const setting = env.LOCAL_SINGLE_USER ?? '0';
  if (setting === '0') return false;
  if (setting !== '1') throw new Error('Invalid LOCAL_SINGLE_USER setting');
  requireLocalCompute(env);
  const db = new URL(env.OLD_MODELS_DATABASE_URL);
  // In-chart Postgres has a release-scoped, single-label Service name.
  const chart = db.hostname === env.OLD_MODELS_LOCAL_DATABASE_SERVICE &&
    /^[a-z0-9][a-z0-9-]{0,53}-postgres$/.test(db.hostname);
  if (!isLoopback(env.OLD_MODELS_ORIGIN) || !['postgres:', 'postgresql:'].includes(db.protocol) ||
      !(loopback.has(db.hostname) || ['db', 'postgres'].includes(db.hostname) || chart) ||
      db.search || env.OLD_MODELS_ACCOUNTS_ENABLED === '1' || env.CLERK_SECRET_KEY ||
      env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) throw new Error('Single-user mode requires an isolated local installation');
  return true;
}
