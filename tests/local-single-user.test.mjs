import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { createSessions, LOCAL_OWNER } from '../services/http/session.mjs';
import { createRunHttp } from '../services/http/runs.mjs';
import { JobStore } from '../services/jobs/store.mjs';
import { localOwnerEnabled } from '../services/providers/self-hosted.mjs';
import { validate } from '../packages/contracts/validate.mjs';

const origin = 'http://127.0.0.1:4317';
const env = { LOCAL_SINGLE_USER: '1', OLD_MODELS_RUNTIME_PROFILE: 'kubernetes-ampere',
  OLD_MODELS_DATABASE_URL: 'postgresql://db/oldmodels', OLD_MODELS_ORIGIN: origin };
const options = { secret: 'x'.repeat(40), origin, localSingleUser: true };
const request = (headers = {}) => new Request(origin + '/api/session', { method: 'POST', headers: { origin, ...headers } });

test('a local owner requires isolated, explicit loopback configuration', () => {
  assert.equal(localOwnerEnabled({}), false);
  assert.equal(localOwnerEnabled(env), true);
  const chart = { ...env, OLD_MODELS_DATABASE_URL: 'postgresql://private-app-postgres/oldmodels',
    OLD_MODELS_LOCAL_DATABASE_SERVICE: 'private-app-postgres' };
  assert.ok(localOwnerEnabled(chart));
  assert.throws(() => localOwnerEnabled({ ...chart, OLD_MODELS_LOCAL_DATABASE_SERVICE: 'other-postgres' }));
  assert.throws(() => localOwnerEnabled({ ...chart, OLD_MODELS_LOCAL_DATABASE_SERVICE: 'remote.example-postgres',
    OLD_MODELS_DATABASE_URL: 'postgresql://remote.example-postgres/oldmodels' }));
  for (const overrides of [
    { LOCAL_SINGLE_USER: 'true' }, { OLD_MODELS_RUNTIME_PROFILE: 'modal-t4' },
    { VERCEL: '1' }, { OLD_MODELS_ORIGIN: 'https://www.oldmodels.org' },
    { OLD_MODELS_ORIGIN: 'http://localhost.example.org' },
    { OLD_MODELS_DATABASE_URL: 'postgres://db.example.org/remote' },
    { OLD_MODELS_DATABASE_URL: 'postgres://db/local?host=external' },
    { OLD_MODELS_MODAL_SERVICE_URL: 'https://example.modal.run' },
    { OLD_MODELS_MEDIA_PROVIDER: 'modal' }, { OLD_MODELS_ACCOUNTS_ENABLED: '1' },
  ]) assert.throws(() => localOwnerEnabled({ ...env, ...overrides }));
});

test('loopback session bootstrap retains ownership across restarts and binds mutations to one browser', async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(readFileSync(new URL('../services/jobs/migrations/001_job_core.sql', import.meta.url), 'utf8'));
  const store = new JobStore(db);
  async function bootstrap() {
    const sessions = createSessions(options);
    const http = createRunHttp({ store, sessions, catalog: [], prepareBudget: null });
    const result = await http(request(), 'session');
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.equal(body.principal_kind, 'verified');
    const cookie = result.headers.get('set-cookie').split(';')[0];
    return { cookie, 'x-csrf-token': body.csrf_token };
  }
  const first = await bootstrap(), second = await bootstrap();
  const rows = await db.query('SELECT id,kind FROM principals');
  assert.deepEqual(rows.rows, [{ id: LOCAL_OWNER, kind: 'verified' }]);
  const sessions = createSessions(options);
  assert.equal(sessions.authenticate(request(first), true).principalId, LOCAL_OWNER);
  assert.equal(sessions.authenticate(request(second), true).principalId, LOCAL_OWNER);
  assert.notEqual(first.cookie, second.cookie);
  const denied = headers => assert.throws(() => sessions.authenticate(request(headers), true), e => [401,403].includes(e.status));
  denied({});
  denied({ ...first, cookie: first.cookie + '; ' + first.cookie });
  denied({ ...first, cookie: second.cookie });
  for (const headers of [{ origin: 'https://example.com' }, { host: 'oldmodels.org' },
    { 'x-forwarded-host': 'oldmodels.org' }, { 'sec-fetch-site': 'same-site' }]) {
    denied({ ...first, ...headers });
    assert.throws(() => sessions.authenticate(request({ ...first, ...headers })), e => e.status === 403);
  }
  assert.throws(() => createSessions({ ...options, secret: 'z'.repeat(40) }).authenticate(request(first)), e => e.status === 401);
  const anon = createSessions({ ...options, localSingleUser: false, allowLocalHttp: true });
  assert.equal(anon.read(request(first)), null);
});

test('the HTTP exception for artifact downloads is confined to loopback run paths', () => {
  const artifact = { artifact_id: 'image', url_expires_at: '2026-09-06T00:00:00Z',
    media_type: 'image/png', width: 512, height: 512, sha256: 'a'.repeat(64), byte_size: 1, review_status: 'passed' };
  const valid = download_url => validate('common#/$defs/Artifact', { ...artifact, download_url }).valid;
  const path = '/api/runs/example/artifacts/image';
  assert.ok(valid(origin + path));
  assert.ok(valid('https://www.oldmodels.org' + path));
  assert.ok(valid('http://[::1]:8080' + path));
  for (const base of ['http://localhost.example.org', 'http://127.0.0.1@remote', 'http://10.0.0.1']) {
    assert.equal(valid(base + path), false);
  }
  assert.equal(valid(origin + '/external'), false);
});
