-- Private source images keep their existing expiry. Only generation controls persist.
ALTER TABLE saved_generations ADD COLUMN IF NOT EXISTS recipe jsonb;
-- Recover recipes only while the original owned run still exists.
UPDATE saved_generations s SET recipe = jsonb_build_object(
  'model_id', r.result->'recipe'->'model_id', 'accession_id', r.result->'recipe'->'accession_id',
  'runtime_id', r.result->'recipe'->'runtime_id', 'preset_id', r.result->'recipe'->'preset_id',
  'parameters', r.result->'recipe'->'parameters', 'seed', s.seed,
  'input', jsonb_strip_nulls(jsonb_build_object('kind', r.result->'recipe'->'input'->'kind', 'prompt', s.prompt)),
  'requires_source', coalesce(r.result->'recipe'->'input'->>'kind' IN ('image','image_text'),false)
) FROM runs r WHERE r.id=s.run_id AND r.principal_id=s.principal_id
AND s.recipe IS NULL AND r.result->'recipe'->'parameters' IS NOT NULL;
