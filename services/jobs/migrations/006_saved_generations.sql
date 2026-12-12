-- User-owned saved outputs are independent of transient run/artifact cleanup.
CREATE TABLE saved_generation_quota (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  bytes bigint NOT NULL DEFAULT 0 CHECK (bytes >= 0)
);
INSERT INTO saved_generation_quota(id, bytes) VALUES (true, 0) ON CONFLICT DO NOTHING;

CREATE TABLE saved_generations (
  id uuid PRIMARY KEY,
  principal_id text NOT NULL REFERENCES principals(id),
  run_id text NOT NULL,
  artifact_id text NOT NULL,
  model_id text NOT NULL,
  saved_at timestamptz NOT NULL,
  prompt text,
  seed bigint,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  png bytea NOT NULL CHECK (octet_length(png) BETWEEN 1 AND 4194304),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 4194304),
  UNIQUE (principal_id, run_id, artifact_id)
);
CREATE INDEX saved_generations_owner_time ON saved_generations(principal_id, saved_at, id);
