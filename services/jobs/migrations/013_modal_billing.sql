-- Provider usage remains separate from job estimates and reservations.
ALTER TABLE budget_days ADD COLUMN IF NOT EXISTS provider_reported_micros bigint NOT NULL DEFAULT 0 CHECK (provider_reported_micros >= 0);
CREATE TABLE IF NOT EXISTS provider_billing_days (
 day date PRIMARY KEY, gross_micros bigint NOT NULL CHECK (gross_micros >= 0),
 fetched_at timestamptz NOT NULL, latest_interval_at timestamptz,
 source text NOT NULL CHECK (source='modal-workspace-billing'),
 CHECK (latest_interval_at IS NULL OR latest_interval_at <= fetched_at)
);
