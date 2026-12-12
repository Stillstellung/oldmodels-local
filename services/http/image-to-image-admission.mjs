import { imageProfileFor } from '../../packages/image-to-image/presets.mjs';
import { JobError } from '../jobs/store.mjs';
import { verifyModelPng } from '../providers/sd14-output.mjs';

/** Resolve the admitted owner's private upload before reserving a GPU run. */
export async function admitImageSource({ request, principalId }, getSource) {
  const profile = imageProfileFor(request);
  if (!profile) return;
  if (typeof getSource !== 'function' || !principalId) throw new JobError('policy_unavailable');
  const source = await getSource(request.input.source_image_id, principalId, request.input.source_image_sha256);
  const size = profile.source_size;
  if (!source || source.source_image_id !== request.input.source_image_id || source.sha256 !== request.input.source_image_sha256 ||
      source.width !== size || source.height !== size || source.media_type !== 'image/png' ||
      !(source.bytes instanceof Uint8Array) || source.bytes.length !== source.byte_size ||
      source.byte_size > (size === 1024 ? 4 : 1) * 1024 * 1024) throw new JobError('not_found');
  try {
    if (verifyModelPng(source.bytes, { width: size, height: size }).sha256 !== source.sha256) throw new Error('Source changed');
  } catch { throw new JobError('not_found'); }
}

export async function resolveSourcePayload(db, uploads, payload) {
  if (!['deepdream', 'pix2pix', 'controlnet', 'efros-leung', 'image-quilting', 'draw', 'original-vae', 'sdxl', 'sd-1-4', 'laion400m', 'disco-diffusion', 'vqgan-clip'].includes(payload.modelId) || !payload.input?.source_image_id?.startsWith('upload-')) return payload;
  // Resolve private bytes from the admitted run's owner; visitor data cannot supply an owner or URL.
  const owner = (await db.query('SELECT principal_id FROM runs WHERE id=$1 AND current_attempt_id=$2 AND deleted_at IS NULL', [payload.runId, payload.attemptId])).rows[0];
  const source = owner && await uploads.getOwned(payload.input.source_image_id, owner.principal_id, payload.input.source_image_sha256);
  if (!source) throw new JobError('not_found');
  return { ...payload, sourceImageBase64: source.bytes.toString('base64') };
}
