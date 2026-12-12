-- Storage exemptions are provisioned per account, independently of compute credits.
-- All existing and newly created accounts remain bounded unless explicitly changed.
ALTER TABLE principals ADD COLUMN unlimited_image_storage boolean NOT NULL DEFAULT false;
