import { throttleResponse } from './rate-limit.mjs';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { SessionError } from './session.mjs';
import palette from '../../public/sources/pix2pix/palette.json' with { type: 'json' };

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_SOURCE_PIXELS = 20_000_000;
const MAX_STORED_BYTES = 1024 * 1024;
const MAX_HIGH_RES_STORED_BYTES = 4 * 1024 * 1024;
const TTL_MS = 24 * 60 * 60 * 1000;
const ID = /^upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const TYPES = new Map([['image/png', 'png'], ['image/jpeg', 'jpeg'], ['image/webp', 'webp']]);
const HEADERS = { 'Cache-Control': 'private, no-store', Vary: 'Cookie', 'X-Content-Type-Options': 'nosniff' };
export class SourceUploadError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Decode only accepted raster formats, strip metadata, and produce fixed RGB pixels. */
export async function normalizeSourceImage(input, mediaType, purpose = 'deepdream') {
  if (!['deepdream', 'deepdream-1024', 'pix2pix', 'pix2pix-edges', 'controlnet-canny', 'texture', 'img2img', 'img2img-1024'].includes(purpose)) throw new SourceUploadError(400, 'Unknown source purpose.');
  const size = ['deepdream-1024', 'img2img-1024'].includes(purpose) ? 1024 : 512;
  const drawing = purpose === 'pix2pix' || purpose === 'pix2pix-edges';
  const bytes = Buffer.from(input);
  const format = TYPES.get(mediaType);
  if (!format) throw new SourceUploadError(415, 'Choose a JPEG, PNG or WebP image.');
  if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) throw new SourceUploadError(413, 'Image must be at most 4 MiB.');
  const matches = format === 'png' ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    : format === 'jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (!matches) throw new SourceUploadError(415, 'The image contents do not match its file type.');
  try {
    const options = { limitInputPixels: MAX_SOURCE_PIXELS, failOn: 'warning', sequentialRead: true };
    const metadata = await sharp(bytes, options).metadata();
    if (metadata.format !== format || !metadata.width || !metadata.height ||
        metadata.width * metadata.height > MAX_SOURCE_PIXELS || (metadata.pages ?? 1) !== 1) {
      throw new Error('Unsupported raster dimensions or animation');
    }
    if (purpose === 'deepdream-1024' && (metadata.width < size || metadata.height < size)) {
      throw new SourceUploadError(422, 'For 1024 × 1024 DeepDream, upload an image at least 1024 pixels wide and tall.');
    }
    let pipeline = sharp(bytes, options).rotate().resize(size, size, { fit: 'cover', position: 'centre', ...(drawing ? { kernel: 'nearest' } : {}) })
      .flatten({ background: '#ffffff' }).toColourspace('srgb').removeAlpha()
      .timeout({ seconds: 10 });
    if (drawing) {
      if (format !== 'png' || ![256, 512].includes(metadata.width) || metadata.width !== metadata.height) {
        throw new Error('Expected opaque square drawing PNG');
      }
      if (metadata.hasAlpha) {
        const { data, info } = await sharp(bytes, options).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        for (let i = info.channels - 1; i < data.length; i += info.channels) if (data[i] !== 255) throw new Error('Transparent map');
      }
      const pixels = await pipeline.raw().toBuffer();
      const allowed = new Set(palette.colors.map(({ rgb }) => (rgb[0] << 16) | (rgb[1] << 8) | rgb[2]));
      for (let i = 0; i < pixels.length; i += 3) {
        if (purpose === 'pix2pix-edges') {
          if (pixels[i] !== pixels[i+1] || pixels[i] !== pixels[i+2]) throw new Error('Expected grayscale drawing');
        } else if (!allowed.has((pixels[i] << 16) | (pixels[i+1] << 8) | pixels[i+2])) throw new Error('Not a facade palette map');
      }
      pipeline = sharp(pixels, { raw: { width: 512, height: 512, channels: 3 } });
    }
    const png = await pipeline.png({ compressionLevel: 9 }).toBuffer();
    if (png.length > (size === 1024 ? MAX_HIGH_RES_STORED_BYTES : MAX_STORED_BYTES)) throw new Error('Normalized source too large');
    return { bytes: png, sha256: createHash('sha256').update(png).digest('hex'), width: size, height: size };
  } catch (error) {
    if (error instanceof SourceUploadError) throw error;
    throw new SourceUploadError(422, 'The image could not be decoded. Use a still image of at most 20 megapixels.');
  }
}

/** Storage entry points always require the owner; no unowned source lookup exists. */
export function createSourceUploads({ db, origin, now = () => new Date() }) {
  if (new URL(origin).origin !== origin) throw new Error('An exact origin is required.');
  function metadata(row) {
    return { source_image_id: row.id, sha256: row.sha256, width: Number(row.width), height: Number(row.height),
      byte_size: Number(row.byte_size), media_type: 'image/png',
      expires_at: new Date(row.expires_at).toISOString(),
      preview_url: `${origin}/api/source-images?id=${encodeURIComponent(row.id)}` };
  }
  async function put(principalId, input, mediaType, purpose) {
    const normalized = await normalizeSourceImage(input, mediaType, purpose);
    const created = now(), expires = new Date(+created + TTL_MS), id = `upload-${randomUUID()}`;
    return db.transaction(async tx => {
      let principal;
      if (principalId.startsWith('acct-')) {
        principal = (await tx.query('SELECT * FROM principals WHERE id=$1 FOR UPDATE', [principalId])).rows[0];
        if (!principal || principal.account_deleted_at) throw new SourceUploadError(401, 'Account is unavailable.');
      }
      await tx.query('INSERT INTO source_upload_owners(principal_id) VALUES ($1) ON CONFLICT DO NOTHING', [principalId]);
      await tx.query('SELECT principal_id FROM source_upload_owners WHERE principal_id=$1 FOR UPDATE', [principalId]);
      await tx.query('DELETE FROM source_uploads WHERE principal_id=$1 AND expires_at <= $2', [principalId, created]);
      const count = await tx.query('SELECT count(*) AS count FROM source_uploads WHERE principal_id=$1', [principalId]);
      if (principal?.unlimited_image_storage !== true && Number(count.rows[0].count) >= 30) throw new SourceUploadError(429, 'You can keep 30 source images. Delete one before uploading another.');
      await tx.query('INSERT INTO source_uploads(id,principal_id,sha256,png,created_at,expires_at,width,height) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, principalId, normalized.sha256, normalized.bytes, created, expires, normalized.width, normalized.height]);
      return metadata({ id, width: normalized.width, height: normalized.height, sha256: normalized.sha256, byte_size: normalized.bytes.length, expires_at: expires });
    });
  }
  async function getOwned(sourceId, principalId, expectedSha = null) {
    if (!ID.test(sourceId ?? '') || (expectedSha !== null && !/^[a-f0-9]{64}$/.test(expectedSha))) return null;
    const result = await db.query('SELECT id,sha256,width,height,png,octet_length(png) AS byte_size,expires_at FROM source_uploads WHERE id=$1 AND principal_id=$2 AND expires_at>$3',
      [sourceId, principalId, now()]);
    const row = result.rows[0];
    if (!row || (expectedSha !== null && row.sha256 !== expectedSha)) return null;
    return { ...metadata(row), bytes: Buffer.from(row.png) };
  }
  async function listOwned(principalId) {
    const result = await db.query('SELECT id,sha256,width,height,octet_length(png) AS byte_size,expires_at FROM source_uploads WHERE principal_id=$1 AND expires_at>$2 ORDER BY created_at,id', [principalId, now()]);
    return result.rows.map(metadata);
  }
  async function deleteOwned(sourceId, principalId) {
    if (!ID.test(sourceId ?? '')) return false;
    const result = await db.query('DELETE FROM source_uploads WHERE id=$1 AND principal_id=$2 AND expires_at>$3 RETURNING id', [sourceId, principalId, now()]);
    return result.rows.length === 1;
  }
  async function purge() { await db.query('DELETE FROM source_uploads WHERE expires_at <= $1', [now()]); }
  return { put, getOwned, listOwned, deleteOwned, purge };
}

async function readBounded(request) {
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_UPLOAD_BYTES)) {
    throw new SourceUploadError(413, 'Image must be at most 4 MiB.');
  }
  if (!request.body) throw new SourceUploadError(400, 'An image is required.');
  const reader = request.body.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_UPLOAD_BYTES) { await reader.cancel(); throw new SourceUploadError(413, 'Image must be at most 4 MiB.'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}

/** POST raw image bytes; GET owner list/metadata/PNG; DELETE requires id and CSRF. */
export function createSourceUploadHttp({ uploads, sessions, rateLimit = null }) {
  return async function sourceImageResponse(request) {
    try {
      const method = request.method;
      if (!['GET', 'POST', 'DELETE'].includes(method)) return new Response(null, { status: 405, headers: HEADERS });
      const session = sessions.authenticate(request, method !== 'GET');
      const url = new URL(request.url), id = url.searchParams.get('id');
      if (method === 'POST') {
        if (rateLimit) {
          const limit = await rateLimit('upload', session.principalId);
          if (!limit.allowed) return throttleResponse(limit.retryAfter);
        }
        const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        if (!TYPES.has(type)) throw new SourceUploadError(415, 'Choose a JPEG, PNG or WebP image.');
        const source = await uploads.put(session.principalId, await readBounded(request), type, url.searchParams.get('purpose') ?? 'deepdream');
        return Response.json(source, { status: 201, headers: HEADERS });
      }
      if (method === 'DELETE') {
        return new Response(null, { status: await uploads.deleteOwned(id, session.principalId) ? 204 : 404, headers: HEADERS });
      }
      if (!id) return Response.json({ sources: await uploads.listOwned(session.principalId) }, { headers: HEADERS });
      const source = await uploads.getOwned(id, session.principalId);
      if (!source) return new Response(null, { status: 404, headers: HEADERS });
      const { bytes, ...metadata } = source;
      if (url.searchParams.get('metadata') === '1') return Response.json(metadata, { headers: HEADERS });
      return new Response(new Uint8Array(bytes), { headers: { ...HEADERS, 'Content-Type': 'image/png',
        'Content-Disposition': `inline; filename="${source.source_image_id}.png"` } });
    } catch (error) {
      if (error instanceof SourceUploadError || error instanceof SessionError) {
        return Response.json({ error: { message: error.message } }, { status: error.status, headers: HEADERS });
      }
      return Response.json({ error: { message: 'Source images are temporarily unavailable.' } }, { status: 503, headers: HEADERS });
    }
  };
}
