-- Durable request throttles contain keyed digests, never raw network identifiers.
CREATE TABLE IF NOT EXISTS request_buckets (
  bucket_key text NOT NULL,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL CHECK (hits > 0),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(bucket_key, window_start)
);
CREATE INDEX IF NOT EXISTS request_buckets_expiry ON request_buckets(expires_at);
CREATE TABLE IF NOT EXISTS operational_heartbeats (
  name text PRIMARY KEY,
  last_success_at timestamptz NOT NULL
);
