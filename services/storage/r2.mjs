import { createHash, createHmac } from 'node:crypto';

const KEY_PATTERN = /^[a-z0-9][a-z0-9/_-]{0,127}\.[a-z0-9]{1,8}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const BUCKET_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const ACCOUNT_PATTERN = /^[a-f0-9]{16,64}$/i;

const sha256Hex = data => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

function encodePathSegment(segment) {
  return encodeURIComponent(segment).replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function canonicalPath(bucket, key) {
  return `/${encodePathSegment(bucket)}/${key.split('/').map(encodePathSegment).join('/')}`;
}

function amzDates(date) {
  const iso = new Date(date).toISOString();
  const dateStamp = iso.slice(0, 10).replaceAll('-', '');
  const amzDate = `${dateStamp}T${iso.slice(11, 19).replaceAll(':', '')}Z`;
  return { dateStamp, amzDate };
}

/** Content-addressed private object key; safe for images and future audio/video media. */
export function blobKey(sha256, extension = 'png') {
  if (typeof sha256 !== 'string' || !SHA256_PATTERN.test(sha256)) throw new TypeError('Invalid SHA-256 digest');
  if (typeof extension !== 'string' || !/^[a-z0-9]{1,8}$/.test(extension)) throw new TypeError('Invalid file extension');
  return `blobs/${sha256}.${extension}`;
}

export function validStorageKey(key) {
  return typeof key === 'string' && KEY_PATTERN.test(key) && !key.includes('..');
}

/**
 * Zero-dependency AWS SigV4 client for private Cloudflare R2 (S3-compatible) buckets.
 * All requests carry explicit SHA-256 payload hashes and bounded response reads.
 */
export function createR2ObjectStore({
  endpoint,
  bucket,
  accessKeyId,
  secretAccessKey,
  region = 'auto',
  fetch: transport = globalThis.fetch,
  clock = () => new Date(),
  timeoutMs = 15_000,
}) {
  const parsed = new URL(endpoint);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
    throw new Error('R2 endpoint must be a clean HTTPS origin.');
  }
  if (typeof bucket !== 'string' || !BUCKET_PATTERN.test(bucket)) throw new Error('Invalid R2 bucket name.');
  if (typeof accessKeyId !== 'string' || accessKeyId.length < 8 || typeof secretAccessKey !== 'string' || secretAccessKey.length < 16) {
    throw new Error('Invalid R2 credentials.');
  }
  const host = parsed.host;

  function signHeaders({ method, path, payloadHash, extraHeaders = {} }) {
    const { dateStamp, amzDate } = amzDates(clock());
    const headers = {
      host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      ...Object.fromEntries(Object.entries(extraHeaders).map(([k, v]) => [k.toLowerCase(), String(v).trim()])),
    };
    const signedKeys = Object.keys(headers).sort();
    const canonicalHeaders = signedKeys.map(k => `${k}:${headers[k]}\n`).join('');
    const signedHeaders = signedKeys.join(';');
    const canonicalRequest = [method, path, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
    const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
    const { host: _host, ...requestHeaders } = headers;
    return {
      ...requestHeaders,
      authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  async function put(key, bytes, { contentType = 'image/png', expectedSha256 = null, maxBytes = 64 * 1024 * 1024 } = {}) {
    if (!validStorageKey(key)) throw new TypeError('Invalid storage key');
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > maxBytes) {
      throw new RangeError('Object bytes out of bounds');
    }
    const digest = sha256Hex(bytes);
    if (expectedSha256 && digest !== expectedSha256) throw new Error('Object digest mismatch');
    const path = canonicalPath(bucket, key);
    const headers = signHeaders({
      method: 'PUT',
      path,
      payloadHash: digest,
      extraHeaders: { 'content-type': contentType },
    });
    const response = await transport(`${parsed.origin}${path}`, {
      method: 'PUT',
      headers,
      body: bytes,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`R2 PUT failed (${response.status})`);
    return { key, sha256: digest, byteSize: bytes.byteLength };
  }

  async function get(key, { expectedSha256 = null, maxBytes = 64 * 1024 * 1024 } = {}) {
    if (!validStorageKey(key)) throw new TypeError('Invalid storage key');
    const path = canonicalPath(bucket, key);
    const headers = signHeaders({ method: 'GET', path, payloadHash: sha256Hex('') });
    const response = await transport(`${parsed.origin}${path}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 404) return null;
    if (!response.ok || !response.body) throw new Error(`R2 GET failed (${response.status})`);
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) { await reader.cancel(); throw new Error('Stored object exceeds size limit'); }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = Buffer.concat(chunks);
    if (expectedSha256 && sha256Hex(bytes) !== expectedSha256) throw new Error('Stored object integrity mismatch');
    return bytes;
  }

  async function remove(key) {
    if (!validStorageKey(key)) throw new TypeError('Invalid storage key');
    const path = canonicalPath(bucket, key);
    const headers = signHeaders({ method: 'DELETE', path, payloadHash: sha256Hex('') });
    const response = await transport(`${parsed.origin}${path}`, {
      method: 'DELETE',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok && response.status !== 404) throw new Error(`R2 DELETE failed (${response.status})`);
    return true;
  }

  return { put, get, remove, blobKey };
}

/**
 * Returns null when R2 env vars are completely unset (inline Postgres mode).
 * Fails closed if partially configured so misconfiguration is never silently ignored.
 */
export function configuredR2Storage(env = process.env) {
  const vars = [
    env.OLD_MODELS_R2_ACCOUNT_ID,
    env.OLD_MODELS_R2_BUCKET,
    env.OLD_MODELS_R2_ACCESS_KEY_ID,
    env.OLD_MODELS_R2_SECRET_ACCESS_KEY,
  ];
  const present = vars.filter(v => typeof v === 'string' && v.trim() !== '').length;
  if (present === 0 && !env.OLD_MODELS_R2_ENDPOINT) return null;
  if (present < vars.length) throw new Error('Incomplete Cloudflare R2 configuration.');
  const accountId = env.OLD_MODELS_R2_ACCOUNT_ID.trim();
  if (!ACCOUNT_PATTERN.test(accountId) && !env.OLD_MODELS_R2_ENDPOINT) {
    throw new Error('Invalid OLD_MODELS_R2_ACCOUNT_ID.');
  }
  const endpoint = (env.OLD_MODELS_R2_ENDPOINT?.trim() || `https://${accountId}.r2.cloudflarestorage.com`);
  return createR2ObjectStore({
    endpoint,
    bucket: env.OLD_MODELS_R2_BUCKET.trim(),
    accessKeyId: env.OLD_MODELS_R2_ACCESS_KEY_ID.trim(),
    secretAccessKey: env.OLD_MODELS_R2_SECRET_ACCESS_KEY.trim(),
  });
}
