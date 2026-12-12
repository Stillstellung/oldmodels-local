CREATE TABLE principals (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('anonymous', 'verified')),
  daily_credit_limit integer NOT NULL CHECK (daily_credit_limit > 0)
);

CREATE TABLE credit_days (
  principal_id text NOT NULL REFERENCES principals(id),
  day date NOT NULL,
  reserved integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  spent integer NOT NULL DEFAULT 0 CHECK (spent >= 0),
  PRIMARY KEY (principal_id, day)
);

CREATE TABLE budget_days (
  day date PRIMARY KEY,
  limit_micros bigint NOT NULL CHECK (limit_micros >= 0),
  reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  spent_micros bigint NOT NULL DEFAULT 0 CHECK (spent_micros >= 0),
  admission_paused boolean NOT NULL DEFAULT false
);

CREATE TABLE runs (
  id text PRIMARY KEY,
  principal_id text NOT NULL REFERENCES principals(id),
  day date NOT NULL,
  idempotency_key text NOT NULL,
  payload_hash text NOT NULL CHECK (length(payload_hash) = 64),
  request jsonb,
  state text NOT NULL CHECK (state IN ('queued','starting','running','reviewing','succeeded','rejected','failed','cancelled','expired')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  deleted_at timestamptz,
  credits integer NOT NULL CHECK (credits > 0),
  credits_settled boolean NOT NULL DEFAULT false,
  max_attempts integer NOT NULL CHECK (max_attempts BETWEEN 1 AND 3),
  max_attempt_cost_micros bigint NOT NULL CHECK (max_attempt_cost_micros > 0),
  attempt_timeout_seconds integer NOT NULL CHECK (attempt_timeout_seconds BETWEEN 1 AND 900),
  reserved_micros bigint NOT NULL CHECK (reserved_micros >= 0),
  current_attempt_id text,
  next_attempt integer NOT NULL DEFAULT 1 CHECK (next_attempt > 0),
  result jsonb,
  review_deadline_at timestamptz,
  error_code text,
  UNIQUE (principal_id, idempotency_key),
  FOREIGN KEY (principal_id, day) REFERENCES credit_days(principal_id, day),
  FOREIGN KEY (day) REFERENCES budget_days(day)
);

CREATE TABLE attempts (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES runs(id),
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 3),
  lease_token_hash text NOT NULL CHECK (length(lease_token_hash) = 64),
  state text NOT NULL CHECK (state IN ('leased','completed','failed','lost')),
  lease_until timestamptz NOT NULL,
  deadline_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  accounted_micros bigint CHECK (accounted_micros >= 0),
  accounting_source text CHECK (accounting_source IN ('reported','estimated')),
  UNIQUE (run_id, ordinal)
);
ALTER TABLE runs ADD CONSTRAINT current_attempt_fk FOREIGN KEY (current_attempt_id) REFERENCES attempts(id);

-- Durable dispatch intent is committed atomically with run and reservations.
CREATE TABLE dispatch_outbox (
  run_id text PRIMARY KEY REFERENCES runs(id),
  available_at timestamptz NOT NULL
);

-- Objects remain private until a separate policy/review transition passes.
CREATE TABLE candidate_outputs (
  attempt_id text PRIMARY KEY REFERENCES attempts(id),
  payload jsonb NOT NULL
);

-- Deletion/cancellation cleanup survives process crashes and late uploads.
CREATE TABLE cleanup_outbox (
  attempt_id text PRIMARY KEY REFERENCES attempts(id),
  available_at timestamptz NOT NULL
);

CREATE INDEX runs_owner_state ON runs(principal_id, state) WHERE deleted_at IS NULL;
CREATE INDEX dispatch_ready ON dispatch_outbox(available_at);
CREATE INDEX attempts_deadline ON attempts(deadline_at) WHERE accounting_source IS NULL;
CREATE INDEX runs_expiry ON runs(expires_at) WHERE deleted_at IS NULL;
