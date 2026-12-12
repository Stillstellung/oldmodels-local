// Modal list rates verified 2026-09-07: https://modal.com/pricing
// Estimates use requested resources, not metered CPU/memory or an invoice.
const resources = {
  'sd-1-4': [164, 1, 16], controlnet: [164, 2, 16],
  sdxl: [222, 2, 32],
  'efros-leung': [0, 2, 2], 'image-quilting': [0, 2, 2], draw: [0, 2, 2], 'original-vae': [0, 2, 2],
  ganbreeder: [0, 2, 6], biggan: [0, 2, 4], dcgan: [0, 2, 2], deepdream: [0, 2, 4], pix2pix: [0, 2, 4],
  stylegan: [164, 1, 16], laion400m: [164, 1, 32],
  'disco-diffusion': [164, 2, 16], 'dalle-mini': [164, 2, 16],
  'dalle-mega': [222, 2, 64], 'vqgan-clip': [164, 2, 16],
};
export function estimateAttemptCost(run, receipt) {
  const ceiling = Number(run.max_attempt_cost_micros);
  const resource = resources[run.request?.model_id];
  const seconds = receipt?.total_function_seconds;
  if (!resource || typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 ||
      seconds > Number(run.attempt_timeout_seconds)) return ceiling;
  const [gpu, cpu, gib] = resource;
  // Allow 30s for startup and the configured 15s container idle window.
  // The extra 25% covers unmetered overhead. This remains an estimate.
  return Math.ceil((seconds + 45) * (gpu + cpu * 13.1 + gib * 2.22) * 1.25);
}
