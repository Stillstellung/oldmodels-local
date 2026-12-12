#!/usr/bin/env node
/** Apply services/jobs/migrations in order, once each.
 *
 * services/jobs/README.md documents that migrations are applied by hand and
 * that nothing runs them on import. That is fine for an operator with a psql
 * prompt and wrong for a chart, which needs an idempotent step it can run on
 * every install and upgrade.
 *
 * Most of the files are not idempotent on their own: 001-004, 006-012, 015 and
 * 017-023 use bare CREATE or ALTER and fail on a second run. So applied files
 * are recorded in schema_migrations and skipped thereafter, rather than relying
 * on each statement tolerating repetition.
 *
 * Each file is applied inside its own transaction, so a failure leaves the
 * database at the last complete migration instead of half-way through one.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createPostgresDatabase } from '../../services/jobs/postgres.mjs';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '../../services/jobs/migrations');
const digest = text => createHash('sha256').update(text).digest('hex');

export function migrationFiles(directory = MIGRATIONS) {
  return readdirSync(directory).filter(name => name.endsWith('.sql')).sort();
}

/** Arbitrary but fixed: shared by every process that migrates this database. */
const ADVISORY_LOCK = 730015;

export async function migrate(database, options = {}) {
  // Serialize across processes. Two app replicas starting together would
  // otherwise both see a migration as unapplied and the loser would fail on a
  // duplicate object. Skipped when the adapter has no advisory locks (PGlite
  // is single-connection, so there is nothing to race).
  try {
    await database.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK]);
  } catch {
    return applyAll(database, options);
  }
  try {
    return await applyAll(database, options);
  } finally {
    try { await database.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK]); } catch { /* released with the session */ }
  }
}

async function applyAll(database, { directory = MIGRATIONS, log = () => {} } = {}) {
  await database.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename text PRIMARY KEY,
    sha256 text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now())`);
  const applied = new Map((await database.query('SELECT filename,sha256 FROM schema_migrations')).rows
    .map(row => [row.filename, row.sha256]));
  const results = [];
  for (const filename of migrationFiles(directory)) {
    const sql = readFileSync(join(directory, filename), 'utf8');
    const sha256 = digest(sql);
    const previous = applied.get(filename);
    if (previous) {
      // A changed migration is a mistake worth stopping for: the schema in the
      // database no longer matches the file that claims to describe it.
      if (previous !== sha256) {
        throw new Error(`${filename} changed after being applied; write a new migration instead`);
      }
      results.push({ filename, status: 'already-applied' });
      continue;
    }
    await database.transaction(async tx => {
      // A migration file holds several statements. node-postgres sends those
      // over the simple query protocol happily; an adapter that only offers
      // prepared statements needs its multi-statement entry point instead.
      if (typeof tx.exec === 'function') await tx.exec(sql);
      else await tx.query(sql);
      await tx.query('INSERT INTO schema_migrations(filename,sha256) VALUES ($1,$2)', [filename, sha256]);
    });
    log(`applied ${filename}`);
    results.push({ filename, status: 'applied' });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.OLD_MODELS_DATABASE_URL;
  if (!url) {
    console.error('OLD_MODELS_DATABASE_URL is required');
    process.exit(2);
  }
  const database = createPostgresDatabase(url);
  try {
    const results = await migrate(database, { log: message => console.log(message) });
    const applied = results.filter(item => item.status === 'applied').length;
    console.log(JSON.stringify({ total: results.length, applied,
      alreadyApplied: results.length - applied }));
  } catch (error) {
    // No connection string or SQL in the message.
    console.error(`migration failed: ${error?.message ?? 'unknown error'}`);
    process.exit(1);
  } finally {
    await database.close();
  }
}
