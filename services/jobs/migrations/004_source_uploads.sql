-- Uploads are private normalized source images; original files are never stored.
CREATE TABLE source_upload_owners (principal_id text PRIMARY KEY);
CREATE TABLE source_uploads (
  id text PRIMARY KEY CHECK (id ~ '^upload-[a-f0-9-]{36}$'),
  principal_id text NOT NULL REFERENCES source_upload_owners(principal_id),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  png bytea NOT NULL CHECK (octet_length(png) BETWEEN 1 AND 1048576),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX source_uploads_owner_expiry ON source_uploads(principal_id, expires_at);
CREATE INDEX source_uploads_expiry ON source_uploads(expires_at);
