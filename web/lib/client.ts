import type { Model } from '../../packages/contracts/generated/model.js';
import type { Run } from '../../packages/contracts/generated/run.js';
import type { RunRequest } from '../../packages/contracts/generated/request.js';
import type { Comparison } from '../../packages/contracts/generated/comparison.js';
import type { ComparisonRequest } from '../../packages/contracts/generated/comparison-request.js';
import type { Error as ErrorBody } from '../../packages/contracts/generated/common.js';
import { appPath } from './app-path.ts';

export type { Model, Run, RunRequest, Comparison, ComparisonRequest };

export interface SandboxClient {
  listModels(signal?: AbortSignal): Promise<Model[]>;
  createRun(request: RunRequest, key: string, signal?: AbortSignal): Promise<Run>;
  getRun(id: string, signal?: AbortSignal): Promise<Run>;
  cancelRun(id: string, signal?: AbortSignal): Promise<Run>;
  deleteRun(id: string, signal?: AbortSignal): Promise<void>;
  createComparison(request: ComparisonRequest, key: string, signal?: AbortSignal): Promise<Comparison>;
  getComparison(id: string, signal?: AbortSignal): Promise<Comparison>;
  retryComparisonChild(id: string, runId: string, key: string, signal?: AbortSignal): Promise<Comparison>;
}

export class ApiError extends Error {
  status: number;
  detail: ErrorBody;
  constructor(status: number, detail: ErrorBody) {
    super(detail.message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

/** Same-origin transport. The coordinator supplies the session-bound CSRF token. */
export function createHttpClient(options: { csrfToken: () => string | null; fetch?: typeof fetch }): SandboxClient {
  const transport = options.fetch ?? globalThis.fetch.bind(globalThis);
  async function request<T>(path: string, method: string, body?: unknown, key?: string, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (method !== 'GET') {
      const token = options.csrfToken();
      if (!token) throw new Error('Session is not ready. No request was sent.');
      headers['X-CSRF-Token'] = token;
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (key) headers['Idempotency-Key'] = key;
    const response = await transport(appPath(path), { method, headers, credentials: 'same-origin', cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body), signal });
    if (!response.ok) {
      let detail: ErrorBody = { code: 'internal_error', message: 'The service could not complete this request.', retryable: false, retry_after_seconds: null, field: null };
      const value: unknown = await response.json().catch(() => null);
      if (value && typeof value === 'object' && 'code' in value && typeof value.code === 'string' && 'message' in value && typeof value.message === 'string') detail = value as ErrorBody;
      throw new ApiError(response.status, detail);
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }
  const id = encodeURIComponent;
  return {
    listModels: signal => request('/api/models', 'GET', undefined, undefined, signal),
    createRun: (body, key, signal) => request('/api/runs', 'POST', body, key, signal),
    getRun: (runId, signal) => request(`/api/runs/${id(runId)}`, 'GET', undefined, undefined, signal),
    cancelRun: (runId, signal) => request(`/api/runs/${id(runId)}/cancel`, 'POST', undefined, undefined, signal),
    deleteRun: (runId, signal) => request(`/api/runs/${id(runId)}`, 'DELETE', undefined, undefined, signal),
    createComparison: (body, key, signal) => request('/api/comparisons', 'POST', body, key, signal),
    getComparison: (comparisonId, signal) => request(`/api/comparisons/${id(comparisonId)}`, 'GET', undefined, undefined, signal),
    retryComparisonChild: (comparisonId, runId, key, signal) => request(`/api/comparisons/${id(comparisonId)}/retry`, 'POST', { run_id: runId }, key, signal),
  };
}
