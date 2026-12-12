-- Small anonymous pilot: original PNG bytes stay in the private database.
-- No public bucket, external URL fetch, or durable public artifact URL.
CREATE TABLE private_artifacts (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES runs(id),
  attempt_id text NOT NULL REFERENCES attempts(id),
  sha256 text NOT NULL CHECK (length(sha256) = 64),
  png bytea NOT NULL CHECK (octet_length(png) BETWEEN 1 AND 4194304),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  UNIQUE (attempt_id)
);
CREATE INDEX private_artifacts_expiry ON private_artifacts(expires_at);
