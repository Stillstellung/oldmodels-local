-- Additive dual-storage support for private Cloudflare R2 blobs.
-- Existing rows keep inline bytea PNGs; new or backfilled rows may store a
-- content-addressed storage_key with png = NULL.

ALTER TABLE private_artifacts
  ADD COLUMN IF NOT EXISTS storage_key text,
  ADD COLUMN IF NOT EXISTS byte_size integer CHECK (byte_size BETWEEN 1 AND 4194304);
ALTER TABLE private_artifacts ALTER COLUMN png DROP NOT NULL;
ALTER TABLE private_artifacts
  DROP CONSTRAINT IF EXISTS private_artifacts_payload_present,
  ADD CONSTRAINT private_artifacts_payload_present CHECK (png IS NOT NULL OR (storage_key IS NOT NULL AND byte_size IS NOT NULL));
CREATE INDEX IF NOT EXISTS private_artifacts_storage_key ON private_artifacts(storage_key) WHERE storage_key IS NOT NULL;

ALTER TABLE saved_generations
  ADD COLUMN IF NOT EXISTS storage_key text;
ALTER TABLE saved_generations ALTER COLUMN png DROP NOT NULL;
ALTER TABLE saved_generations
  DROP CONSTRAINT IF EXISTS saved_generations_payload_present,
  ADD CONSTRAINT saved_generations_payload_present CHECK (png IS NOT NULL OR storage_key IS NOT NULL);
CREATE INDEX IF NOT EXISTS saved_generations_storage_key ON saved_generations(storage_key) WHERE storage_key IS NOT NULL;

ALTER TABLE source_uploads
  ADD COLUMN IF NOT EXISTS storage_key text,
  ADD COLUMN IF NOT EXISTS byte_size integer CHECK (byte_size BETWEEN 1 AND 4194304);
ALTER TABLE source_uploads ALTER COLUMN png DROP NOT NULL;
ALTER TABLE source_uploads
  DROP CONSTRAINT IF EXISTS source_uploads_payload_present,
  ADD CONSTRAINT source_uploads_payload_present CHECK (png IS NOT NULL OR (storage_key IS NOT NULL AND byte_size IS NOT NULL));
CREATE INDEX IF NOT EXISTS source_uploads_storage_key ON source_uploads(storage_key) WHERE storage_key IS NOT NULL;
