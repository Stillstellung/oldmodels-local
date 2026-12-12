-- The singleton already serializes gallery saves and tracks total saved bytes.
ALTER TABLE saved_generation_quota
  ADD COLUMN IF NOT EXISTS images_per_account integer NOT NULL DEFAULT 50 CHECK (images_per_account > 0),
  ADD COLUMN IF NOT EXISTS storage_mib integer NOT NULL DEFAULT 1024 CHECK (storage_mib > 0 AND storage_mib % 256 = 0);
