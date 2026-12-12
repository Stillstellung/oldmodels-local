import { modelExpectations, profileName } from './runtime-profile.mjs';
import { selfHosted, localOwnerEnabled, isLoopback } from './self-hosted.mjs';
import { verifyImageReceipt } from './image-to-image-output.mjs';
import { isIntegrityOnly } from './output-integrity.mjs';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { assertValid } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';
import { assertSd14Request, SD14_PINS, SD14_POLICY_VERSION } from '../http/sd14-admission.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const idPattern = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n & 1) ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
const invalid = () => { throw new JobError('worker_failed'); };

/** Fully decode the worker's bounded, noninterlaced RGB/RGBA PNG profile.
 * CRCs, chunk order, zlib stream, filter methods and all scanlines must be valid.
 */
export function verifyModelPng(bytes, { width, height }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 2048 || height > 2048) invalid();
  if (!(bytes instanceof Uint8Array) || bytes.length > 4 * 1024 * 1024 || bytes.length < 57) invalid();
  const png = Buffer.from(bytes);
  if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) invalid();
  let offset = 8, channels = 0, ended = false, sawData = false, dataEnded = false;
  const chunks = [];
  while (offset < png.length) {
    if (png.length - offset < 12) invalid();
    const size = png.readUInt32BE(offset), end = offset + 12 + size;
    if (end > png.length) invalid();
    const kind = png.toString('ascii', offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/.test(kind) || crc32(png.subarray(offset + 4, end - 4)) !== png.readUInt32BE(end - 4)) invalid();
    const data = png.subarray(offset + 8, end - 4);
    if (!channels && kind !== 'IHDR') invalid();
    if (kind === 'IHDR') {
      if (channels || size !== 13 || data.readUInt32BE(0) !== width || data.readUInt32BE(4) !== height ||
          data[8] !== 8 || ![2, 6].includes(data[9]) || data[10] || data[11] || data[12]) invalid();
      channels = data[9] === 2 ? 3 : 4;
    } else if (kind === 'IDAT') {
      if (dataEnded) invalid();
      chunks.push(data); sawData = true;
    } else if (kind === 'IEND') {
      if (!sawData || size || end !== png.length) invalid();
      ended = true;
    } else {
      if (kind[0] === kind[0].toUpperCase()) invalid();
      if (sawData) dataEnded = true;
    }
    offset = end;
  }
  if (!ended) invalid();
  const stride = width * channels, expected = (stride + 1) * height;
  let raw;
  try { raw = inflateSync(Buffer.concat(chunks), { maxOutputLength: expected }); } catch { invalid(); }
  if (raw.length !== expected) invalid();
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter > 4) invalid();
    const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels] : 0, b = previous[x], c = x >= channels ? previous[x - channels] : 0;
      let prediction = 0;
      if (filter === 1) prediction = a;
      if (filter === 2) prediction = b;
      if (filter === 3) prediction = Math.floor((a + b) / 2);
      if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        prediction = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[x] = (row[x] + prediction) & 255;
    }
    previous = row;
  }
  return { png, sha256: hash(png), width, height, byte_size: png.length };
}

export const verifySd14Png = bytes => verifyModelPng(bytes, { width: 512, height: 512 });

/** Historical safety-checker approval is a narrow beta check, not comprehensive moderation.
 * The authenticated private worker is the only accepted source of these receipts.
 */
export function verifySd14Completion(job, value) {
  assertSd14Request(job.request);
  if (!idPattern.test(job.run_id) || !idPattern.test(job.attempt_id) ||
      job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/` ||
      !Array.isArray(value) || value.length !== 2) invalid();
  const [bytes, receipt] = value;
  const imageProfile = verifyImageReceipt(job, receipt);
  const integrityOnly = isIntegrityOnly(receipt);
  const expected = modelExpectations('sd-1-4', process.env, Boolean(imageProfile));
  if (!receipt || receipt.measurement_kind !== 'measured' || receipt.model_id !== 'sd-1-4' || receipt.fidelity !== 'reconstruction' ||
      receipt.run_id !== job.run_id || receipt.attempt_id !== job.attempt_id ||
      receipt.policy_version !== SD14_POLICY_VERSION || receipt.policy_allowed !== true ||
      typeof receipt.modal_image_id !== 'string' || !expected.imageId.test(receipt.modal_image_id) ||
      !Object.entries(SD14_PINS).every(([key, pin]) => (integrityOnly && key === "safety_revision") || receipt[key] === pin) ||
      receipt.prompt !== job.request.input.prompt || !Number.isSafeInteger(receipt.seed) || receipt.seed !== job.request.seed ||
      !Number.isSafeInteger(receipt.token_count_including_special) || receipt.token_count_including_special < 2 || receipt.token_count_including_special > 77) invalid();
  if (!integrityOnly && receipt.safety_check !== 'historical checker passed; not production review clearance') throw new JobError('policy_blocked');
  const params = { width: 512, height: 512, steps: 50, guidance_scale: 7.5, sampler: imageProfile ? 'CompVis DDIMSampler' : 'CompVis PLMSSampler', image_count: 1 };
  const versions = expected.versions;
  if (!receipt.parameters || Object.keys(receipt.parameters).length !== Object.keys(params).length ||
      !Object.entries(params).every(([key, expected]) => receipt.parameters[key] === expected) ||
      !expected.acceptsPrecision(receipt.precision) || !expected.acceptsGpu(receipt.gpu) ||
      !expected.acceptsDeviations(receipt.deviations) ||
      !receipt.versions || !Object.entries(versions).every(([key, expected]) => receipt.versions[key] === expected)) invalid();
  const image = verifySd14Png(bytes);
  if (receipt.output_sha256 !== image.sha256 || receipt.output_bytes !== image.byte_size) invalid();
  return { ...image, receipt };
}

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

/** @param {{ db: any, origin: string, containerDigest?: string|null, modalImageId?: string|null, now?: () => Date, objectStore?: any, verifyCompletion?: Function, components?: any }} options */
export function createPrivateOutputStore({ db, origin, containerDigest = null, modalImageId = null, now = () => new Date(),
  objectStore = null,
  verifyCompletion = verifySd14Completion,
  components = [{ component_id: 'sd14-original-checkpoint', role: 'generator', sha256: SD14_PINS.checkpoint_sha256 }] }) {
  const base = new URL(origin);
  const local = isLoopback(origin) && localOwnerEnabled() && origin === process.env.OLD_MODELS_ORIGIN;
  if ((!local && base.protocol !== 'https:') || base.username || base.password || base.pathname !== '/') throw new TypeError('An HTTPS origin is required');
  return {
    async prepare(job, value) {
      const image = verifyCompletion(job, value);
      const artifactId = `${job.attempt_id}-image-1`;
      const createdAt = new Date(now()).toISOString();
      const expiresAt = new Date(new Date(createdAt).getTime() + 86400000).toISOString();
      const frameworkVersions = { ...(image.receipt.versions ?? {}) };
      // Historical receipts may omit provider hardware/version details. Keep the
      // recipe schema honest without inventing a GPU or framework revision.
      if (!Object.keys(frameworkVersions).length) frameworkVersions.provider = 'unreported';
      const imageId = modalImageId ?? image.receipt.modal_image_id;
      if (imageId) frameworkVersions.modal_image_id = imageId;
      const runtime = selfHosted() ? {
        profile: profileName(), tier: 'local-port', deviations: image.receipt.deviations ?? [],
      } : null;
      const recipe = assertValid('recipe', {
        contract_version: '0.1.0', run_id: job.run_id, model_id: job.request.model_id,
        accession_id: job.request.accession_id, runtime_id: job.request.runtime_id, preset_id: job.request.preset_id,
        input: job.request.input, parameters: job.request.parameters, seeds: [job.request.seed], fidelity: 'reconstruction',
        created_at: createdAt, policy_version: image.receipt.policy_version,
        source_image_sha256: image.receipt.source_image_sha256 ?? image.receipt.source_sha256 ?? job.request.input.source_image_sha256 ?? null,
        environment: { ...(runtime ? { execution: runtime } : {}), container_digest: containerDigest, gpu_type: image.receipt.gpu ?? image.receipt.device ?? 'unreported',
          precision: image.receipt.precision, framework_versions: frameworkVersions },
        components: [...(typeof components === 'function' ? components(job, image.receipt) : components), ...(image.receipt.image_runtime_sha256 ? [{ component_id: job.request.preset_id, role: 'runtime', sha256: image.receipt.image_runtime_sha256 }] : [])],
        outputs: [{ artifact_id: artifactId, sha256: image.sha256, seed: job.request.seed, width: image.width, height: image.height }],
      });
      const artifact = assertValid('common#/$defs/Artifact', { artifact_id: artifactId,
        download_url: `${base.origin}/api/runs/${job.run_id}/artifacts/${artifactId}`, url_expires_at: expiresAt,
        media_type: 'image/png', width: image.width, height: image.height, sha256: image.sha256, byte_size: image.byte_size, review_status: 'passed' });
      let storageKey = null;
      if (objectStore) {
        storageKey = objectStore.blobKey(image.sha256, 'png');
        await objectStore.put(storageKey, image.png, { contentType: 'image/png', expectedSha256: image.sha256, maxBytes: 4 * 1024 * 1024 });
      }
      await db.transaction(async tx => {
        const run = (await tx.query('SELECT id,current_attempt_id,state,expires_at,deleted_at FROM runs WHERE id=$1 FOR UPDATE', [job.run_id])).rows[0];
        if (!run || run.deleted_at || new Date(run.expires_at) <= new Date(createdAt) || run.current_attempt_id !== job.attempt_id ||
            !['starting', 'running', 'reviewing'].includes(run.state)) throw new JobError('not_found');
        const previous = (await tx.query('SELECT sha256,expires_at FROM private_artifacts WHERE id=$1', [artifactId])).rows[0];
        if (previous && previous.sha256 !== image.sha256) invalid();
        // Recovery never extends the original object's advertised retention window.
        artifact.url_expires_at = new Date(previous?.expires_at ?? Math.min(new Date(expiresAt).getTime(), new Date(run.expires_at).getTime())).toISOString();
        if (storageKey) {
          await tx.query(`INSERT INTO private_artifacts(id,run_id,attempt_id,sha256,png,storage_key,byte_size,created_at,expires_at)
            VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,$8) ON CONFLICT(id) DO NOTHING`,
          [artifactId, job.run_id, job.attempt_id, image.sha256, storageKey, image.byte_size, createdAt, artifact.url_expires_at]);
        } else {
          await tx.query(`INSERT INTO private_artifacts(id,run_id,attempt_id,sha256,png,created_at,expires_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`,
          [artifactId, job.run_id, job.attempt_id, image.sha256, image.png, createdAt, artifact.url_expires_at]);
        }
      });
      return { approved: true, artifactId,
        outputs: [{ object_key: `${job.output_prefix}image-1.png`, sha256: image.sha256, byte_size: image.byte_size, width: image.width, height: image.height }],
        result: { recipe, artifacts: [artifact] } };
    },
    async getOwned(runId, principalId, artifactId, validators = []) {
      const sql = objectStore
        ? `SELECT CASE WHEN a.sha256=ANY($5::text[]) OR '*'=ANY($5::text[]) THEN NULL ELSE a.png END AS png,
            CASE WHEN a.sha256=ANY($5::text[]) OR '*'=ANY($5::text[]) THEN NULL ELSE a.storage_key END AS storage_key,
            a.sha256,a.expires_at FROM private_artifacts a JOIN runs r ON r.id=a.run_id
            WHERE a.id=$1 AND a.run_id=$2 AND r.principal_id=$3 AND r.state='succeeded' AND r.deleted_at IS NULL
            AND r.current_attempt_id=a.attempt_id AND r.expires_at>$4 AND a.expires_at>$4`
        : `SELECT CASE WHEN a.sha256=ANY($5::text[]) OR '*'=ANY($5::text[])
            THEN NULL ELSE a.png END AS png,a.sha256,a.expires_at FROM private_artifacts a JOIN runs r ON r.id=a.run_id
            WHERE a.id=$1 AND a.run_id=$2 AND r.principal_id=$3 AND r.state='succeeded' AND r.deleted_at IS NULL
            AND r.current_attempt_id=a.attempt_id AND r.expires_at>$4 AND a.expires_at>$4`;
      const row = (await db.query(sql, [artifactId, runId, principalId, now(), validators])).rows[0];
      if (!row) throw new JobError('not_found');
      let bytes = row.png === null ? null : Buffer.from(row.png);
      if (bytes === null && row.storage_key) {
        bytes = await objectStore.get(row.storage_key, { expectedSha256: row.sha256, maxBytes: 4 * 1024 * 1024 });
        if (!bytes) throw new JobError('not_found');
      }
      return { bytes, sha256: row.sha256, expiresAt: new Date(row.expires_at).toISOString(), mediaType: 'image/png' };
    },
    async purge() {
      if (!objectStore) {
        return db.query(`DELETE FROM private_artifacts a USING runs r WHERE r.id=a.run_id AND
          (a.expires_at<=$1 OR r.expires_at<=$1 OR r.deleted_at IS NOT NULL OR
          r.state IN ('failed','rejected','cancelled','expired') OR r.current_attempt_id IS DISTINCT FROM a.attempt_id)`, [now()]);
      }
      const deleted = await db.query(`DELETE FROM private_artifacts a USING runs r WHERE r.id=a.run_id AND
        (a.expires_at<=$1 OR r.expires_at<=$1 OR r.deleted_at IS NOT NULL OR
        r.state IN ('failed','rejected','cancelled','expired') OR r.current_attempt_id IS DISTINCT FROM a.attempt_id)
        RETURNING a.storage_key`, [now()]);
      for (const key of new Set(deleted.rows.map(r => r.storage_key).filter(Boolean))) {
        await removeUnreferencedBlob(db, objectStore, key);
      }
      return deleted;
    },
  };
}

export const createSd14OutputStore = createPrivateOutputStore;
