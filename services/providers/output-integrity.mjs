// Explicit new receipt format; historical receipts remain accepted during rollout.
// This proves which path ran, not that a content moderation model approved an image.
export const isIntegrityOnly = r => Boolean(r &&
  r.safety_check === 'not performed; prompt admission only' &&
  r.output_review === 'original PNG integrity only; no image content classifier' &&
  r.review_pixels === 'original PNG retained without re-encoding' &&
  r.safety_revision === null && Array.isArray(r.safety_artifact_inventory) &&
  r.safety_artifact_inventory.length === 0 && r.safety_versions &&
  typeof r.safety_versions === 'object' && !Array.isArray(r.safety_versions) &&
  Object.keys(r.safety_versions).length === 0 && r.safety_review_seconds === 0);
