import schema0 from '../../contracts/accession.schema.json' with { type: 'json' };
import schema1 from '../../contracts/benchmark.schema.json' with { type: 'json' };
import schema2 from '../../contracts/common.schema.json' with { type: 'json' };
import schema3 from '../../contracts/comparison-request.schema.json' with { type: 'json' };
import schema4 from '../../contracts/comparison.schema.json' with { type: 'json' };
import schema5 from '../../contracts/model.schema.json' with { type: 'json' };
import schema6 from '../../contracts/recipe.schema.json' with { type: 'json' };
import schema7 from '../../contracts/request.schema.json' with { type: 'json' };
import schema8 from '../../contracts/run.schema.json' with { type: 'json' };
import schema9 from '../../contracts/worker-event.schema.json' with { type: 'json' };
import schema10 from '../../contracts/worker.schema.json' with { type: 'json' };
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

export const contractVersion = '0.1.0';
export const schemaBase = `https://oldmodels.org/contracts/${contractVersion}/`;
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
addFormats(ajv);
// Static imports let the same validator run in Node tools and bundled server routes.
for (const schema of [schema0, schema1, schema2, schema3, schema4, schema5, schema6, schema7, schema8, schema9, schema10]) ajv.addSchema(schema);

/** Server/tool validation. Never imports or downloads remote schemas. */
export function validate(name, value) {
  const [file, fragment] = name.split('#');
  const check = ajv.getSchema(`${schemaBase}${file}.schema.json${fragment ? `#${fragment}` : ''}`);
  if (!check) throw new Error(`Unknown schema: ${name}`);
  const valid = check(value);
  return { valid, errors: structuredClone(check.errors ?? []) };
}

export function assertValid(name, value) {
  const result = validate(name, value);
  if (!result.valid) throw new Error(`${name}: ${ajv.errorsText(result.errors)}`);
  return value;
}

/** Cross-record semantics: shape validation alone cannot enforce these. */
export function checkRunRequest(request, model) {
  const shape = validate('request', request);
  if (!shape.valid) return { valid: false, code: 'invalid_request', errors: shape.errors };
  assertValid('model', model);
  if (model.availability !== 'runnable') return { valid: false, code: 'model_unavailable' };
  if (request.model_id !== model.model_id || request.parameters.model_id !== model.model_id ||
      request.accession_id !== model.accession_id || request.runtime_id !== model.runtime_id ||
      !model.presets.some(preset => preset.preset_id === request.preset_id)) {
    return { valid: false, code: 'unsupported_parameters' };
  }
  // Uploaded IDs are shape-checked here; trusted admission must still verify owner, TTL and exact bytes.
  const uploadedDream = ['deepdream', 'pix2pix', 'efros-leung', 'image-quilting'].includes(request.model_id) && request.input.kind === 'image' &&
    /^upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(request.input.source_image_id) &&
    /^[a-f0-9]{64}$/.test(request.input.source_image_sha256 ?? '');
  const uploadedControlnet = request.model_id === 'controlnet' && request.input.kind === 'image_text' &&
    /^upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(request.input.source_image_id) &&
    /^[a-f0-9]{64}$/.test(request.input.source_image_sha256 ?? '');
  const inputKind = model.presets.find(preset => preset.preset_id === request.preset_id)?.input_kind ?? model.input_kind;
  if (request.input.kind !== inputKind || (request.input.kind === 'image' && !uploadedDream &&
      !model.source_images.some(image => image.source_image_id === request.input.source_image_id))) {
    return { valid: false, code: 'unsupported_parameters' };
  }
  if (request.model_id === 'controlnet' && !uploadedControlnet) return { valid: false, code: 'unsupported_parameters' };
  return { valid: true };
}

/** Worker completions are private candidates, never public artifacts. */
export function checkWorkerEvent(event, job) {
  if (!validate('worker-event', event).valid || !validate('worker', job).valid) return false;
  if (event.run_id !== job.run_id || event.attempt_id !== job.attempt_id || event.lease_token !== job.lease_token) return false;
  if (job.output_prefix !== `runs/${job.run_id}/attempts/${job.attempt_id}/`) return false;
  if (event.type === 'completed') {
    if (event.outputs.length !== job.request.parameters.image_count) return false;
    if (new Set(event.outputs.map(output => output.object_key)).size !== event.outputs.length) return false;
    return event.outputs.every(output => output.object_key.startsWith(job.output_prefix) &&
      output.width === job.request.parameters.width && output.height === job.request.parameters.height);
  }
  return !event.progress || event.progress.completed <= event.progress.total;
}
