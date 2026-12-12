-- Media receipts survive the transient run. No credentials, provider IDs or blobs here.
CREATE TABLE media_items (
  id uuid PRIMARY KEY,
  principal_id text NOT NULL REFERENCES principals(id),
  request_key text NOT NULL,
  request_digest text NOT NULL CHECK (length(request_digest)=64),
  run_id text UNIQUE REFERENCES runs(id),
  model_id text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('local','modal','browser')),
  created_at timestamptz NOT NULL DEFAULT now(),
  receipt jsonb,
  artifacts jsonb,
  byte_size integer NOT NULL DEFAULT 0 CHECK (byte_size BETWEEN 0 AND 16777216),
  UNIQUE (principal_id,request_key),
  CHECK ((receipt IS NULL) = (artifacts IS NULL)),
  CHECK ((provider='browser') = (run_id IS NULL))
);
CREATE INDEX media_owner_time ON media_items(principal_id,created_at DESC);
-- Register before writing. Only the transaction that publishes the result
-- can clear the pending cleanup. Crashes leave a bounded, retryable record.
CREATE TABLE media_cleanup (
  storage_key text PRIMARY KEY,
  available_at timestamptz NOT NULL
);
CREATE FUNCTION remove_media_artifacts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO media_cleanup(storage_key,available_at)
    SELECT artifact->>'key',now() FROM jsonb_array_elements(OLD.artifacts) AS artifact
    ON CONFLICT DO NOTHING;
  RETURN OLD;
END $$;
CREATE TRIGGER media_removed AFTER DELETE ON media_items
  FOR EACH ROW EXECUTE FUNCTION remove_media_artifacts();

CREATE FUNCTION purge_account_media() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM media_items WHERE principal_id=NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER account_media_removed AFTER UPDATE OF account_deleted_at ON principals
  FOR EACH ROW WHEN (NEW.account_deleted_at IS NOT NULL) EXECUTE FUNCTION purge_account_media();
