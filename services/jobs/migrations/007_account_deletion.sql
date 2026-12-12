-- Account deletion is a durable, retryable workflow.  Ledger rows and attempts
-- remain for settlement/audit; account content is purged separately.
ALTER TABLE principals ADD COLUMN account_deleted_at timestamptz;

CREATE TABLE account_identities (
  principal_id text PRIMARY KEY REFERENCES principals(id),
  provider_user_id text UNIQUE,
  deletion_requested_at timestamptz,
  provider_deleted_at timestamptz,
  local_purged_at timestamptz,
  last_checked_at timestamptz
);

CREATE TABLE account_deletion_outbox (
  principal_id text PRIMARY KEY REFERENCES account_identities(principal_id) ON DELETE CASCADE,
  available_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  locked_until timestamptz,
  last_error text
);
CREATE INDEX account_deletion_ready ON account_deletion_outbox(available_at, principal_id);
