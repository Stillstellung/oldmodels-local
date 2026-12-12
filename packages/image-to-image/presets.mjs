import profiles from '../../config/image-to-image.json' with { type: 'json' };

export const imageProfileFor = request => profiles.find(item => item.model_id === request.model_id && item.preset_id === request.preset_id);
export function withImagePresets(model) {
  return { ...model, presets: [...model.presets, ...profiles.filter(item => item.model_id === model.model_id).map(item => ({
    preset_id: item.preset_id, label: item.label, credit_cost: 1, input_kind: 'image_text', parameters: item.parameters,
  }))] };
}

/** Fixed image modes reuse the original prompt policy and checkpoint identity. */
export function imageTextRequest(request, runtimeId = undefined) {
  const profile = imageProfileFor(request);
  if (!profile) return null;
  const expected = { ...profile.parameters };
  if ('denoising_strength' in expected) {
    const strength = request.parameters.denoising_strength;
    if (!Number.isFinite(strength) || strength < 0.3 || strength > 0.9) return null;
    expected.denoising_strength = request.parameters.denoising_strength;
    if (profile.model_id === 'disco-diffusion') expected.skip_steps = 50 - Math.round(50 * expected.denoising_strength);
  }
  if (request.accession_id !== profile.accession_id || request.runtime_id !== (runtimeId ?? profile.runtime_id) ||
      request.input.kind !== 'image_text' || Object.keys(request.input).length !== 4 ||
      !/^upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(request.input.source_image_id) ||
      !/^[a-f0-9]{64}$/.test(request.input.source_image_sha256) ||
      Object.keys(request.parameters).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => request.parameters[key] === value)) return null;
  return { ...request, preset_id: profile.base_preset_id, parameters: profile.base_parameters,
    input: { kind: 'text', prompt: request.input.prompt } };
}
