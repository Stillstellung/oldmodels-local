import sharp from 'sharp';
import { libraryOwner } from './library-owner';
import { localSingleUser } from './accounts-config';
import { galleryLimits } from '../services/accounts/capacity-limits.mjs';
import { createSavedGenerations } from '../services/accounts/saved-generations.mjs';
import { configuredR2Storage } from '../services/storage/r2.mjs';
import { accountDatabase } from './account-database';
import { appPath } from '../web/lib/app-path';
import { imageValidators, privateImageResponse } from '../services/http/private-image-cache.mjs';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization', 'X-Content-Type-Options': 'nosniff' };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });

export async function savedLibrary(request: Request, operation: 'list' | 'save' | 'image' | 'remove' | 'recipe', id?: string) {
  try {
    const principalId = await libraryOwner(request, operation === 'save' || operation === 'remove');
    const database = accountDatabase();
    const store = createSavedGenerations({ db: database, objectStore: localSingleUser ? null : configuredR2Storage() });
    const present = (item: { id: string }) => {
      const base = appPath(`/api/account/saved/${encodeURIComponent(item.id)}/image`);
      return { ...item, image_url: base, thumbnail_url: `${base}?thumb=1` };
    };
    if (operation === 'list' && new URL(request.url).searchParams.has('run_id')) {
      const params = new URL(request.url).searchParams;
      return json(await store.status(principalId, params.get('run_id'), params.get('artifact_id')));
    }
    if (operation === 'list') {
      const [items, allowance] = await Promise.all([
        store.list(principalId),
        database.query('SELECT q.*,p.unlimited_image_storage FROM saved_generation_quota q CROSS JOIN principals p WHERE q.id AND p.id=$1', [principalId]),
      ]);
      const quota = allowance.rows[0];
      return json({ items: items.map(present), limit: quota?.unlimited_image_storage ? null : galleryLimits(quota).images_per_account });
    }
    if ((operation === 'image' || operation === 'remove' || operation === 'recipe') && (!id || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))) return json({ error: 'not_found' }, 404);
    if (operation === 'recipe') return json({ recipe: await store.recipe(principalId, id) });
    if (operation === 'image') {
      const thumb = new URL(request.url).searchParams.get('thumb') === '1';
      const suffix = thumb ? '-thumb-webp' : '';
      const image = await store.get(principalId, id, imageValidators(request.headers.get('if-none-match'), suffix));
      if (thumb) {
        const bytes = image.bytes === null ? null : await sharp(image.bytes).resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
        return privateImageResponse({ ...image, bytes }, 'oldmodels-saved.webp', { mediaType: 'image/webp', etagSuffix: suffix });
      }
      return privateImageResponse(image, 'oldmodels-saved.png');
    }
    if (operation === 'remove') {
      await store.remove(principalId, id);
      return new Response(null, { status: 204, headers });
    }
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json({ error: 'invalid_request' }, 400);
    const reader = request.body?.getReader();
    if (!reader) return json({ error: 'invalid_request' }, 400);
    const chunks: Uint8Array[] = []; let size = 0;
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 2048) { await reader.cancel(); return json({ error: 'invalid_request' }, 413); }
      chunks.push(value);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json({ error: 'invalid_request' }, 400); }
    if (!body || typeof body.run_id !== 'string' || typeof body.artifact_id !== 'string' || body.run_id.length > 160 || body.artifact_id.length > 160) return json({ error: 'invalid_request' }, 400);
    return json({ item: present(await store.save(principalId, body.run_id, body.artifact_id)) }, 201);
  } catch (error) {
    const problem = error as { code?: string; status?: number };
    if (problem.status === 404) return json({ error: 'not_found' }, 404);
    if (problem.status === 401 || problem.status === 403) return json({ error: 'session_changed' }, problem.status);
    if (problem.code === 'invalid_parameters') return json({ error: 'invalid_request' }, 400);
    if (problem.code === 'not_found') return json({ error: 'not_found' }, 404);
    if (problem.code === 'limit_reached') return json({ error: 'limit_reached', message: 'Saved image storage is full. Remove an image and try again.' }, 409);
    return json({ error: 'unavailable' }, 503);
  }
}
