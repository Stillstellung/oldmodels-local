-- Existing uploads were normalized to 512px. Preserve their bytes and dimensions.
ALTER TABLE source_uploads ADD COLUMN width integer NOT NULL DEFAULT 512;
ALTER TABLE source_uploads ADD COLUMN height integer NOT NULL DEFAULT 512;
ALTER TABLE source_uploads ADD CONSTRAINT source_uploads_dimensions_check
  CHECK (width IN (512, 1024) AND height = width);
ALTER TABLE source_uploads DROP CONSTRAINT source_uploads_png_check;
ALTER TABLE source_uploads ADD CONSTRAINT source_uploads_png_check
  CHECK (octet_length(png) BETWEEN 1 AND CASE WHEN width = 1024 THEN 4194304 ELSE 1048576 END);
