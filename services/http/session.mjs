import { isLoopback } from '../providers/self-hosted.mjs';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export class SessionError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const TTL = 7 * 86400;
// Local ownership is scoped to an isolated database, stable across key rotation.
// Every browser session still has its own signed nonce and CSRF token.
export const LOCAL_OWNER = 'acct-00000000000000000000000000000000';
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Signing keys and origin are supplied by the server.
 * @param {{secret: string, origin: string, allowLocalHttp?: boolean, localSingleUser?: boolean, clock?: () => number, accountSessions?: ReturnType<typeof import('./account-session.mjs').createAccountSessions> | null}} options
 */
export function createSessions({ secret, origin, allowLocalHttp = false, localSingleUser = false, clock = () => Date.now(), accountSessions = null }) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) throw new Error('Session signing key must contain at least 32 bytes.');
  const url = new URL(origin);
  if (url.origin !== origin || url.username || url.password) throw new Error('Configure an exact application origin.');
  if (localSingleUser && (!isLoopback(origin) || accountSessions)) throw new Error('Invalid single-user origin or account mode');
  const local = (allowLocalHttp || localSingleUser) && url.protocol === 'http:' && isLoopback(origin);
  if (url.protocol !== 'https:' && !local) throw new Error('Sessions require HTTPS except explicit local development.');
  const cookieName = localSingleUser ? (local ? 'om-local-owner' : '__Host-om-owner')
    : local ? 'om-local-session' : '__Host-om-session';
  const mac = text => createHmac('sha256', secret).update(text).digest('base64url');
  const csrf = token => mac(`csrf:${token}`);

  function checkLocalHost(request) {
    if (!localSingleUser) return;
    const host = request.headers.get('host') ?? new URL(request.url).host;
    const forwarded = request.headers.get('x-forwarded-host');
    const site = request.headers.get('sec-fetch-site');
    if (host !== url.host || (forwarded && forwarded !== url.host) ||
        (site && !['same-origin', 'none'].includes(site)) ||
        (request.headers.has('origin') && request.headers.get('origin') !== origin)) {
      throw new SessionError(403, 'Only this local application can use the library.');
    }
  }
  function checkOrigin(request) {
    checkLocalHost(request);
    if (request.headers.get('origin') !== origin || ['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site'))) {
      throw new SessionError(403, 'Request origin is not permitted.');
    }
  }
  function read(request) {
    checkLocalHost(request);
    const account = accountSessions?.read(request);
    if (account) return account;
    const matches = (request.headers.get('cookie') ?? '').split(';').map(s => s.trim())
      .filter(s => s.startsWith(`${cookieName}=`));
    if (matches.length !== 1) return null;
    const token = matches[0].slice(cookieName.length + 1);
    if (token.length > 256) return null;
    const [version, subject, expires, signature, extra] = token.split('.');
    const expected = localSingleUser ? /^local-[a-f0-9]{32}$/ : /^anon-[a-f0-9]{32}$/;
    if (extra !== undefined || version !== 'v1' || !expected.test(subject ?? '') || !/^\d{10}$/.test(expires ?? '')) return null;
    const expiration = Number(expires), now = Math.floor(clock() / 1000);
    if (expiration <= now || expiration > now + TTL || !equal(signature, mac(`session:${version}.${subject}.${expires}`))) return null;
    return { principalId: localSingleUser ? LOCAL_OWNER : subject, token,
      expiresAt: new Date(expiration * 1000).toISOString(), csrfToken: csrf(token), kind: localSingleUser ? 'verified' : 'anonymous' };
  }
  function issue() {
    const subject = (localSingleUser ? 'local-' : 'anon-') + randomBytes(16).toString('hex');
    const expires = Math.floor(clock() / 1000) + TTL;
    const payload = `v1.${subject}.${expires}`;
    const token = `${payload}.${mac(`session:${payload}`)}`;
    return { principalId: localSingleUser ? LOCAL_OWNER : subject, token, expiresAt: new Date(expires * 1000).toISOString(),
      csrfToken: csrf(token), ...(localSingleUser ? { kind: 'verified' } : {}) };
  }
  function authenticate(request, mutation = false) {
    if (mutation) checkOrigin(request);
    const session = read(request);
    if (!session) throw new SessionError(401, 'Your private session is missing or expired.');
    if (mutation && !equal(request.headers.get('x-csrf-token'), session.csrfToken)) throw new SessionError(403, 'Invalid request token.');
    return session;
  }
  return { read, issue, authenticate, checkOrigin,
    cookie: session => `${cookieName}=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TTL}${local ? '' : '; Secure'}` };
}
