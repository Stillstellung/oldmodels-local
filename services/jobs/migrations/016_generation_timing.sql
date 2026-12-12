CREATE TABLE IF NOT EXISTS generation_timings (
 attempt_id text PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
 run_id text NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
 model_id text NOT NULL, runtime_id text NOT NULL, preset_id text NOT NULL,
 observed_at timestamptz NOT NULL,
 queue_seconds double precision CHECK(queue_seconds>=0),
 dispatch_seconds double precision CHECK(dispatch_seconds>=0),
 worker_seconds double precision CHECK(worker_seconds>=0),
 load_seconds double precision CHECK(load_seconds>=0),
 compile_seconds double precision CHECK(compile_seconds>=0),
 inference_seconds double precision CHECK(inference_seconds>=0)
);
CREATE INDEX IF NOT EXISTS generation_timings_recent ON generation_timings(observed_at);
