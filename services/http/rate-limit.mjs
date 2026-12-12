import { createHmac } from 'node:crypto';

const POLICIES = {
  session: { global: 300, identity: 30 },
  create: { global: 60, identity: 6 },
  upload: { global: 120, identity: 12 },
};
/** Atomic shared counters, independent of cookies for the aggregate ceiling.
 * Identity is an authenticated principal, NOT a caller-supplied forwarded IP.
 * Edge IP limits belong at the public ingress because /testing is reverse-proxied.
 */
export function createRateLimiter({ db, secret, clock = () => Date.now() }) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('Missing rate-limit key');
  /** @param {string} operation @param {string|null} [identity] */
  return async function consume(operation, identity = null) {
    const policy = POLICIES[operation];
    if (!policy) throw new Error('Invalid throttle operation');
    const now = clock(), window = new Date(Math.floor(now / 60000) * 60000);
    const retryAfter = Math.max(1, Math.ceil((+window + 60000 - now) / 1000));
    const keys = [['global', policy.global]];
    if (identity) keys.push([createHmac('sha256', secret).update(`request-limit:${identity}`).digest('hex'), policy.identity]);
    return db.transaction(async tx => {
      // Always lock global before principal to keep concurrent writers ordered.
      let allowed = true;
      for (const [key, limit] of keys) {
        const { rows } = await tx.query(`INSERT INTO request_buckets(bucket_key,window_start,hits,expires_at)
          VALUES ($1,$2,1,$3) ON CONFLICT(bucket_key,window_start) DO UPDATE
          SET hits=LEAST(request_buckets.hits+1,$4) RETURNING hits`,
        [`${operation}:${key}`, window.toISOString(), new Date(+window + 120000).toISOString(), limit + 1]);
        if (rows[0].hits > limit) allowed = false;
      }
      return { allowed, retryAfter };
    });
  };
}
export function throttleResponse(retryAfter) {
  return Response.json({ code: 'queue_full', message: 'Too many requests. Please wait a minute and try again.',
    retryable: true, retry_after_seconds: retryAfter, field: null },
  { status: 429, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': String(retryAfter), Vary: 'Cookie, Origin' } });
}
