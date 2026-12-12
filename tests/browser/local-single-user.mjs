// This probe accepts only a new throwaway local database, with no hosted providers.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createPostgresDatabase } from '../../services/jobs/postgres.mjs';
import { localOwnerEnabled } from '../../services/providers/self-hosted.mjs';
import { LOCAL_OWNER } from '../../services/http/session.mjs';

assert.ok(localOwnerEnabled());
assert.equal(process.env.OLD_MODELS_GENERATION_ENABLED, '0');
const dbUrl = new URL(process.env.OLD_MODELS_DATABASE_URL);
assert.equal(dbUrl.hostname, '127.0.0.1');
assert.equal(dbUrl.pathname, '/oldmodels_local_test');
const origin = process.env.OLD_MODELS_ORIGIN;
const { chromium } = await import(process.env.OLD_MODELS_PLAYWRIGHT
  ? pathToFileURL(process.env.OLD_MODELS_PLAYWRIGHT).href : 'playwright');
const db = createPostgresDatabase(dbUrl.href);
const browser = await chromium.launch({ channel: 'chrome' });
try {
  assert.equal((await db.query('SELECT count(*)::int AS count FROM principals')).rows[0].count, 0);
  const page = await browser.newPage();
  const calls = { remote: 0, generation: 0, uploads: 0 };
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { calls.remote++; return route.abort(); }
    if (url.pathname.startsWith('/api/runs')) calls.generation++;
    if (url.pathname.startsWith('/api/source-images')) calls.uploads++;
    return route.continue();
  });
  const fixture = await readFile('services/workers/vae/smoke-seed42.png');
  const initial = await page.request.get(origin + '/api/account/saved');
  assert.equal(initial.status(), 401);
  const catalog = await (await page.request.get(origin + '/api/models')).json();
  assert.equal(catalog.filter(item => item.availability === 'runnable').length, 0);
  for (const [id, label] of [['original-vae', 'VAE'], ['draw', 'DRAW'],
    ['efros-leung', 'texture synthesis'], ['image-quilting', 'texture synthesis']]) {
    const catalogReady = page.waitForResponse(response => response.url() === origin + '/api/models');
    await page.goto(origin + '/?model=' + id);
    await catalogReady;
    const local = page.getByRole('region', { name: 'Browser ' + label });
    await local.waitFor();
    const button = local.getByRole('button', { name: label === 'texture synthesis' ? 'Synthesize locally' : /Generate/i });
    if (label === 'texture synthesis') {
      await local.getByLabel('Local texture sample').setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: fixture });
    } else {
      const asset = id === 'draw' ? 'draw-ericjang-2016' : 'vae-kingma-2014';
      const response = await page.request.get(origin + '/models/' + asset + '/decoder.f32');
      assert.equal(response.status(), 200);
      assert.ok((await response.body()).equals(await readFile('public/models/' + asset + '/decoder.f32')));
    }
    await button.waitFor({ timeout: 5000 });
    assert.ok(await button.isEnabled(), id);
    assert.ok(await page.getByRole('button', { name: 'Generate image on server' }).isDisabled());
  }
  await page.goto(origin + '/account');
  await page.getByText(/No saved generations/).waitFor();
  const id = randomUUID();
  await db.query(`INSERT INTO saved_generations (id,principal_id,run_id,artifact_id,model_id,saved_at,sha256,png,byte_size)
    VALUES ($1,$2,'fixture','image','original-vae',now(),$3,$4,$5)`,
    [id, LOCAL_OWNER, createHash('sha256').update(fixture).digest('hex'), fixture, fixture.length]);
  await db.query('UPDATE saved_generation_quota SET bytes=$1 WHERE id', [fixture.length]);
  await page.context().clearCookies();
  await page.reload();
  await page.locator('main img').first().waitFor();
  const url = origin + '/api/account/saved/' + id;
  const image = await page.request.get(url + '/image');
  assert.equal(image.status(), 200);
  assert.ok((await image.body()).equals(fixture));
  const denied = await page.request.delete(url, { headers: { origin } });
  assert.equal(denied.status(), 403);
  const session = await page.request.post(origin + '/api/session', { headers: { origin } });
  assert.equal(session.status(), 200);
  const token = (await session.json()).csrf_token;
  const removed = await page.request.delete(url, { headers: { origin, 'x-csrf-token': token } });
  assert.equal(removed.status(), 204);
  assert.equal((await page.request.get(url + '/image')).status(), 404);
  assert.deepEqual(calls, { remote: 0, generation: 0, uploads: 0 });
  console.log('Four independent browser controls ready. Decoder assets, local account, reentry, reads, CSRF and deletion passed.');
} finally {
  await browser.close();
  await db.close();
}
