-- Keep the legacy global lane for rolling deployments and rollback.
ALTER TABLE provider_dispatches ADD COLUMN lane text NOT NULL DEFAULT 'global'
  CHECK (lane IN ('global','cpu','gpu'));
DROP INDEX provider_dispatch_one_active;
CREATE UNIQUE INDEX provider_dispatch_one_active ON provider_dispatches(lane) WHERE state <> 'settled';
