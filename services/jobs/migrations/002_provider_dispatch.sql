-- One global GPU slot. The lock is held only during short database transactions.
CREATE TABLE provider_dispatch_slot (
  id integer PRIMARY KEY CHECK (id = 1)
);
INSERT INTO provider_dispatch_slot(id) VALUES (1);

-- Private dispatcher credentials: never include job/lease_token in owner responses.
-- An intent commits with the JobStore claim BEFORE any provider spawn request.
CREATE TABLE provider_dispatches (
  attempt_id text PRIMARY KEY REFERENCES attempts(id),
  run_id text NOT NULL UNIQUE REFERENCES runs(id),
  job jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('intent','submitted','uncertain','settled')),
  call_id text UNIQUE,
  deadline_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  operation_token text,
  operation_until timestamptz,
  cancel_requested_at timestamptz,
  accounting_basis text NOT NULL DEFAULT 'reserved-upper-bound' CHECK (accounting_basis = 'reserved-upper-bound')
);
CREATE UNIQUE INDEX provider_dispatch_one_active ON provider_dispatches ((1)) WHERE state <> 'settled';
CREATE INDEX provider_dispatch_deadline ON provider_dispatches(deadline_at) WHERE state <> 'settled';
