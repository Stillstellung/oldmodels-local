import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { migrate, migrationFiles } from '../tools/operations/migrate.mjs';

// PGlite speaks the extended protocol only, so multi-statement migration files
// go through exec(). The production adapter (services/jobs/postgres.mjs) wraps
// node-postgres, which handles them via query().
const wrap = db => ({
  query: (sql, values) => db.query(sql, values),
  transaction: callback => db.transaction(tx => callback({
    query: (sql, values) => tx.query(sql, values),
    exec: sql => tx.exec(sql),
  })),
});

test('the real migration set applies in order and is idempotent', async t => {
  const db = await PGlite.create(); t.after(() => db.close());
  const first = await migrate(wrap(db));
  assert.equal(first.length, migrationFiles().length);
  assert.ok(first.length >= 23, 'every committed migration is considered');
  assert.ok(first.every(item => item.status === 'applied'));
  // The schema the app actually needs must now exist.
  for (const table of ['runs', 'attempts', 'principals', 'budget_days', 'private_artifacts',
                       'provider_dispatches', 'source_uploads', 'request_buckets']) {
    const found = await db.query(`SELECT to_regclass('public.${table}') AS relation`);
    assert.ok(found.rows[0].relation, `${table} is missing`);
  }
  // Re-running must be a no-op, not a pile of duplicate-object errors.
  const second = await migrate(wrap(db));
  assert.ok(second.every(item => item.status === 'already-applied'));
});

test('an edited migration stops the run instead of silently diverging', async t => {
  const db = await PGlite.create(); t.after(() => db.close());
  const directory = mkdtempSync(join(tmpdir(), 'om-migrate-'));
  writeFileSync(join(directory, '001_first.sql'), 'CREATE TABLE widgets (id text PRIMARY KEY);');
  await migrate(wrap(db), { directory });
  writeFileSync(join(directory, '001_first.sql'), 'CREATE TABLE widgets (id integer PRIMARY KEY);');
  await assert.rejects(() => migrate(wrap(db), { directory }), /changed after being applied/);
});

test('a failing migration leaves the database at the last complete one', async t => {
  const db = await PGlite.create(); t.after(() => db.close());
  const directory = mkdtempSync(join(tmpdir(), 'om-migrate-'));
  writeFileSync(join(directory, '001_ok.sql'), 'CREATE TABLE alpha (id text PRIMARY KEY);');
  writeFileSync(join(directory, '002_broken.sql'), 'CREATE TABLE beta (id text PRIMARY KEY); SELECT nonexistent_function();');
  await assert.rejects(() => migrate(wrap(db), { directory }));
  assert.ok((await db.query("SELECT to_regclass('public.alpha') AS r")).rows[0].r, 'the good one stuck');
  assert.equal((await db.query("SELECT to_regclass('public.beta') AS r")).rows[0].r, null, 'the bad one rolled back');
  const recorded = await db.query('SELECT filename FROM schema_migrations ORDER BY filename');
  assert.deepEqual(recorded.rows.map(r => r.filename), ['001_ok.sql']);
});
