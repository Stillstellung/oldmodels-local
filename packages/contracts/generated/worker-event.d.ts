/* Generated from contracts/*.schema.json. Do not edit. */

export type WorkerEvent =
  | {
      type: "heartbeat";
      run_id: string;
      attempt_id: string;
      lease_token: string;
      at: string;
      progress: Progress | null;
    }
  | {
      type: "completed";
      run_id: string;
      attempt_id: string;
      lease_token: string;
      at: string;
      /**
       * @minItems 1
       * @maxItems 4
       */
      outputs: [
        {
          object_key: string;
          sha256: string;
          byte_size: number;
          width: number;
          height: number;
        },
        ...{
          object_key: string;
          sha256: string;
          byte_size: number;
          width: number;
          height: number;
        }[]
      ];
      gpu_seconds: number;
    }
  | {
      type: "failed";
      run_id: string;
      attempt_id: string;
      lease_token: string;
      at: string;
      error: Error;
      gpu_seconds: number;
    };

export interface Progress {
  completed: number;
  total: number;
  unit: "steps" | "iterations" | "images";
}
export interface Error {
  code:
    | "invalid_request"
    | "prompt_too_long"
    | "unsupported_parameters"
    | "model_unavailable"
    | "quota_exceeded"
    | "budget_exhausted"
    | "queue_full"
    | "not_found"
    | "idempotency_conflict"
    | "policy_blocked"
    | "policy_unavailable"
    | "worker_failed"
    | "timed_out"
    | "cancelled"
    | "expired"
    | "internal_error";
  message: string;
  retryable: boolean;
  retry_after_seconds: number | null;
  field: string | null;
}
