import type { Run, RunRequest, SandboxClient } from '../lib/client';

/** Explicit developer fixture only. Never import this module into production routes. */
export function createSubmissionFixture(queuedRun: Run, onRequest?: (request: RunRequest, key: string) => void): Pick<SandboxClient, 'createRun'> {
  if (process.env.NODE_ENV === 'production') throw new Error('Development submission fixture is disabled in production.');
  const results = new Map<string, Run>();
  return {
    async createRun(request, key) {
      onRequest?.(structuredClone(request), key);
      const previous = results.get(key);
      if (previous) return structuredClone(previous);
      const result: Run = { ...structuredClone(queuedRun), run_id: `fixture-run-${results.size + 1}`,
        model_id: request.model_id, accession_id: request.accession_id, runtime_id: request.runtime_id,
        preset_id: request.preset_id, status: 'queued', progress: null, artifacts: [], preview: null, recipe: null, error: null };
      results.set(key, result);
      return structuredClone(result);
    },
  };
}
