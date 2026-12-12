import { randomUUID } from 'node:crypto';

import { DEFAULT_IMAGES_PER_ACCOUNT, DEFAULT_STORAGE_MIB, galleryLimits, MIB } from './capacity-limits.mjs';

export const MAX_SAVED_PER_ACCOUNT = DEFAULT_IMAGES_PER_ACCOUNT;
export const MAX_SAVED_BYTES = DEFAULT_STORAGE_MIB * MIB;

export class SavedGenerationError extends Error {
  constructor(code, message = code) { super(message); this.name = 'SavedGenerationError'; this.code = code; }
}

const valid = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const item = row => ({ id: row.id, model_id: row.model_id, saved_at: new Date(row.saved_at).toISOString(), prompt: row.prompt ?? null, seed: row.seed == null ? null : Number(row.seed), recipe_available: Boolean(row.recipe) });

async function removeUnreferencedBlob(db, objectStore, storageKey) {
  if (!objectStore || !storageKey) return;
  const refs = (await db.query(`SELECT
    EXISTS (SELECT 1 FROM private_artifacts WHERE storage_key=$1)
    OR EXISTS (SELECT 1 FROM saved_generations WHERE storage_key=$1)
    OR EXISTS (SELECT 1 FROM source_uploads WHERE storage_key=$1) AS in_use`, [storageKey])).rows[0];
  if (!refs?.in_use) {
    try { await objectStore.remove(storageKey); } catch { /* Best-effort GC; orphan blobs remain private. */ }
  }
}

/** @param {{ db: any, clock?: () => Date, objectStore?: any }} options */
export function createSavedGenerations({ db, clock = () => new Date(), objectStore = null }) {
  if (!db?.transaction || !db?.query) throw new TypeError('Database is required');
  async function list(principalId) {
    if (!valid(principalId)) throw new SavedGenerationError('invalid_parameters');
    const result = await db.query('SELECT id,model_id,saved_at,prompt,seed,recipe FROM saved_generations WHERE principal_id=$1 ORDER BY saved_at DESC,id DESC', [principalId]);
    return result.rows.map(item);
  }
  async function save(principalId, runId, artifactId) {
    if (![principalId, runId, artifactId].every(valid)) throw new SavedGenerationError('invalid_parameters');
    return db.transaction(tx => saveInto(tx, principalId, runId, artifactId));
  }
  async function saveInto(tx, principalId, runId, artifactId) {
      const principal = (await tx.query('SELECT * FROM principals WHERE id=$1 FOR UPDATE', [principalId])).rows[0];
      if (!principal || principal.account_deleted_at) throw new SavedGenerationError('not_found');
      // Serialize all saves before checking the unique key and both quotas.
      const quota = (await tx.query('SELECT * FROM saved_generation_quota WHERE id=true FOR UPDATE')).rows[0];
      const existing = (await tx.query('SELECT id,model_id,saved_at,prompt,seed,recipe FROM saved_generations WHERE principal_id=$1 AND run_id=$2 AND artifact_id=$3', [principalId, runId, artifactId])).rows[0];
      if (existing) return item(existing);
      const sourceSql = objectStore
        ? `SELECT r.request,r.result,r.request->>'model_id' AS model_id,a.sha256,COALESCE(a.byte_size,octet_length(a.png)) AS byte_size,a.storage_key
            FROM runs r JOIN private_artifacts a ON a.run_id=r.id AND a.attempt_id=r.current_attempt_id
            WHERE r.id=$1 AND r.principal_id=$2 AND r.state='succeeded' AND r.deleted_at IS NULL AND r.expires_at>$3
              AND a.id=$4 AND a.expires_at>$3 FOR SHARE OF a`
        : `SELECT r.request,r.result,r.request->>'model_id' AS model_id,a.sha256,octet_length(a.png) AS byte_size
            FROM runs r JOIN private_artifacts a ON a.run_id=r.id AND a.attempt_id=r.current_attempt_id
            WHERE r.id=$1 AND r.principal_id=$2 AND r.state='succeeded' AND r.deleted_at IS NULL AND r.expires_at>$3
              AND a.id=$4 AND a.expires_at>$3 FOR SHARE OF a`;
      const source = (await tx.query(sourceSql, [runId, principalId, clock(), artifactId])).rows[0];
      if (!source) throw new SavedGenerationError('not_found');
      const bytes = Number(source.byte_size);
      if (!Number.isInteger(bytes) || bytes < 1 || bytes > 4 * 1024 * 1024) throw new SavedGenerationError('invalid_parameters');
      const account = (await tx.query('SELECT count(*)::int AS count,coalesce(sum(byte_size),0)::bigint AS bytes FROM saved_generations WHERE principal_id=$1', [principalId])).rows[0];
      if (!quota) throw new SavedGenerationError('limit_reached');
      if (principal.unlimited_image_storage !== true) {
        // The ledger includes every image; exempt storage does not consume the shared allowance.
        const exempt = (await tx.query(`SELECT coalesce(sum(s.byte_size),0)::bigint AS bytes
          FROM saved_generations s JOIN principals p ON p.id=s.principal_id
          WHERE p.unlimited_image_storage IS TRUE`)).rows[0];
        const limits = galleryLimits(quota);
        if (Number(account.count) >= limits.images_per_account || Number(quota.bytes) - Number(exempt.bytes) + bytes > limits.storage_mib * MIB) throw new SavedGenerationError('limit_reached');
      }
      const request = source.request && typeof source.request === 'object' ? source.request : {};
      const input = request.input && typeof request.input === 'object' ? request.input : {};
      const recipe = source.result?.recipe && typeof source.result.recipe === 'object' ? source.result.recipe : null;
      const output = Array.isArray(recipe?.outputs) ? recipe.outputs.find(value => value?.artifact_id === artifactId) : null;
      const prompt = typeof input.prompt === 'string' ? input.prompt :
        typeof recipe?.input?.prompt === 'string' ? recipe.input.prompt : null;
      const candidateSeed = output?.seed ?? recipe?.seeds?.[0] ?? request.seed;
      const seed = Number.isSafeInteger(candidateSeed) && candidateSeed >= 0 && candidateSeed <= 4294967295 ? candidateSeed : null;
      // Copy inside Postgres (or copy only the content-addressed R2 storage_key):
      // image bytes never round-trip through the application just to be saved.
      const insertSql = objectStore
        ? `INSERT INTO saved_generations(id,principal_id,run_id,artifact_id,model_id,saved_at,prompt,seed,sha256,png,storage_key,byte_size,recipe)
            SELECT $1,$2,$3,$4,$5,$6,$7,$8,a.sha256,a.png,a.storage_key,$9,$10 FROM private_artifacts a
            WHERE a.id=$4 AND a.run_id=$3 RETURNING id,model_id,saved_at,prompt,seed,recipe`
        : `INSERT INTO saved_generations(id,principal_id,run_id,artifact_id,model_id,saved_at,prompt,seed,sha256,png,byte_size,recipe)
            SELECT $1,$2,$3,$4,$5,$6,$7,$8,a.sha256,a.png,$9,$10 FROM private_artifacts a
            WHERE a.id=$4 AND a.run_id=$3 RETURNING id,model_id,saved_at,prompt,seed,recipe`;
      const row = (await tx.query(insertSql, [randomUUID(), principalId, runId, artifactId, source.model_id, clock(), prompt, seed, bytes, JSON.stringify(savedRecipe(request, recipe, seed))])).rows[0];
      await tx.query('UPDATE saved_generation_quota SET bytes=bytes+$1 WHERE id=true', [bytes]);
      return item(row);
  }
  async function recipe(principalId, id) {
    if (![principalId, id].every(valid)) throw new SavedGenerationError('invalid_parameters');
    const row = (await db.query('SELECT recipe FROM saved_generations WHERE principal_id=$1 AND id=$2', [principalId, id])).rows[0];
    if (!row?.recipe) throw new SavedGenerationError('not_found');
    return row.recipe;
  }
  async function get(principalId, id, validators = []) {
    if (![principalId, id].every(valid)) throw new SavedGenerationError('invalid_parameters');
    const sql = objectStore
      ? `SELECT CASE WHEN sha256=ANY($3::text[]) OR '*'=ANY($3::text[]) THEN NULL ELSE png END AS png,
          CASE WHEN sha256=ANY($3::text[]) OR '*'=ANY($3::text[]) THEN NULL ELSE storage_key END AS storage_key,
          sha256 FROM saved_generations WHERE principal_id=$1 AND id=$2`
      : `SELECT CASE WHEN sha256=ANY($3::text[]) OR '*'=ANY($3::text[])
          THEN NULL ELSE png END AS png,sha256 FROM saved_generations WHERE principal_id=$1 AND id=$2`;
    const row = (await db.query(sql, [principalId, id, validators])).rows[0];
    if (!row) throw new SavedGenerationError('not_found');
    let bytes = row.png === null ? null : Buffer.from(row.png);
    if (bytes === null && row.storage_key) {
      bytes = await objectStore.get(row.storage_key, { expectedSha256: row.sha256, maxBytes: 4 * 1024 * 1024 });
      if (!bytes) throw new SavedGenerationError('not_found');
    }
    return { bytes, sha256: row.sha256 };
  }
  async function remove(principalId, id) {
    if (![principalId, id].every(valid)) throw new SavedGenerationError('invalid_parameters');
    let removedKey = null;
    await db.transaction(async tx => {
      await tx.query('SELECT id FROM principals WHERE id=$1 FOR UPDATE', [principalId]);
      await tx.query('SELECT id FROM saved_generation_quota WHERE id=true FOR UPDATE');
      const deleteSql = objectStore
        ? 'DELETE FROM saved_generations WHERE principal_id=$1 AND id=$2 RETURNING byte_size,run_id,storage_key'
        : 'DELETE FROM saved_generations WHERE principal_id=$1 AND id=$2 RETURNING byte_size,run_id';
      const row = (await tx.query(deleteSql, [principalId, id])).rows[0];
      if (!row) throw new SavedGenerationError('not_found');
      removedKey = row.storage_key ?? null;
      await tx.query('UPDATE saved_generation_quota SET bytes=bytes-$1 WHERE id=true', [row.byte_size]);
      // A manual save/delete before the next maintenance tick must not resurrect the image.
      await tx.query("UPDATE runs SET account_save_state='manual' WHERE id=$1 AND principal_id=$2 AND account_save_state='pending'", [row.run_id, principalId]);
    });
    if (removedKey) await removeUnreferencedBlob(db, objectStore, removedKey);
    return true;
  }
  // A persisted run marker is the outbox. Only new runs opt in; old images are not backfilled.
  async function autoSave() {
    const runs = (await db.query(`SELECT r.id,r.principal_id FROM runs r JOIN principals p ON p.id=r.principal_id
      WHERE r.account_save_state='pending' AND r.state='succeeded' AND r.deleted_at IS NULL
        AND p.kind='verified' AND p.account_deleted_at IS NULL
      ORDER BY r.created_at LIMIT 20`)).rows;
    for (const candidate of runs) await db.transaction(async tx => {
      // Match account deletion/save lock order; concurrent maintenance remains idempotent.
      const principal = (await tx.query('SELECT * FROM principals WHERE id=$1 FOR UPDATE', [candidate.principal_id])).rows[0];
      if (!principal || principal.account_deleted_at) return;
      const run = (await tx.query('SELECT * FROM runs WHERE id=$1 FOR UPDATE', [candidate.id])).rows[0];
      if (run?.account_save_state !== 'pending' || run.state !== 'succeeded' || run.deleted_at) return;
      let state = 'saved';
      for (const artifact of run.result?.artifacts ?? []) {
        try { await saveInto(tx, candidate.principal_id, run.id, artifact.artifact_id); }
        catch (error) {
          if (!(error instanceof SavedGenerationError)) throw error;
          state = error.code === 'limit_reached' ? 'full' : 'unavailable';
          break;
        }
      }
      await tx.query('UPDATE runs SET account_save_state=$2 WHERE id=$1', [run.id, state]);
    });
  }
  async function status(principalId, runId, artifactId) {
    if (![principalId, runId, artifactId].every(valid)) throw new SavedGenerationError('invalid_parameters');
    const saved = (await db.query('SELECT id FROM saved_generations WHERE principal_id=$1 AND run_id=$2 AND artifact_id=$3', [principalId, runId, artifactId])).rows[0];
    if (saved) return { state: 'saved' };
    const run = (await db.query("SELECT account_save_state,result FROM runs WHERE id=$1 AND principal_id=$2 AND state='succeeded' AND deleted_at IS NULL", [runId, principalId])).rows[0];
    if (!run || !run.result?.artifacts?.some(a => a.artifact_id === artifactId)) throw new SavedGenerationError('not_found');
    return { state: run.account_save_state === 'saved' ? 'removed' : run.account_save_state };
  }
  return { list, save, get, recipe, remove, autoSave, status };
}


/** Runs inside JobStore's owner-locked deletion transaction, serialized against autosave. */
export async function removeSavedRun(tx, run) {
  await tx.query('SELECT id FROM saved_generation_quota WHERE id=true FOR UPDATE');
  const removed = (await tx.query('DELETE FROM saved_generations WHERE principal_id=$1 AND run_id=$2 RETURNING byte_size', [run.principal_id, run.id])).rows;
  const bytes = removed.reduce((sum, row) => sum + Number(row.byte_size), 0);
  await tx.query('UPDATE saved_generation_quota SET bytes=bytes-$1 WHERE id=true', [bytes]);
}

// Keep reproducible controls after output cleanup, without retaining private source IDs or URLs.
export function savedRecipe(request, recipe, seed) {
  const base = recipe?.parameters ? recipe : request;
  if (!base?.parameters || !base.model_id || !base.preset_id) return null;
  const input = recipe?.input ?? request.input ?? {};
  return { model_id: base.model_id, accession_id: base.accession_id, runtime_id: base.runtime_id,
    preset_id: base.preset_id, parameters: base.parameters, seed,
    input: { kind: input.kind, ...(typeof input.prompt === 'string' ? { prompt: input.prompt } : {}) },
    requires_source: input.kind === 'image' || input.kind === 'image_text' };
}
