import type { RunRequest } from '../../lib/client';
export type SavedRecipe = Pick<RunRequest, 'model_id' | 'accession_id' | 'runtime_id' | 'preset_id' | 'parameters' | 'seed'> & { input: { kind: string; prompt?: string }; requires_source: boolean };
