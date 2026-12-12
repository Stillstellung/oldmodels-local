CREATE TABLE admin_audit_events (
  id uuid PRIMARY KEY,
  actor_provider_id text NOT NULL,
  target_principal_id text,
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL
);
CREATE INDEX admin_audit_events_time ON admin_audit_events(created_at DESC, id DESC);
