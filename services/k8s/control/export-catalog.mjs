// Generate worker defaults from the application models without loading any deployment credentials.
import { writeFile } from 'node:fs/promises';
import { runtimeCatalog } from '../../http/catalog.mjs';

const enabled = Object.fromEntries([
  'GENERATION_ENABLED', 'DATABASE_URL', 'SESSION_SECRET', 'ORIGIN', 'MODAL_SERVICE_URL',
  'MODAL_SERVICE_TOKEN', 'DISPATCH_SECRET', 'MUSEUM_SERVICE_URL', 'SDXL_ENABLED',
  'GANBREEDER_ENABLED', 'BIGGAN_ENABLED', 'DCGAN_ENABLED', 'CONTROLNET_ENABLED', 'MEGA_ENABLED',
].map(name => ['OLD_MODELS_' + name, '1']));
const models = {};
for (const model of runtimeCatalog(enabled)) {
  if (model.availability !== 'runnable') continue;
  const { model_id, accession_id, runtime_id, input_kind } = model;
  const presets = Object.fromEntries(model.presets.map(preset => [preset.preset_id, {
    input_kind: preset.input_kind ?? input_kind,
    parameters: preset.parameters,
  }]));
  models[model_id] = { accession_id, runtime_id, input_kind, presets };
}
if (Object.keys(models).length !== 20) throw new Error('Update self-hosted model adapters before exporting new defaults');
await writeFile(new URL('./catalog.json', import.meta.url), JSON.stringify({ version: 1, models }, null, 2) + '\n');
