-- Keep the old estimate ledger for audit; it no longer controls admission.
ALTER TABLE budget_days ADD COLUMN IF NOT EXISTS provider_only boolean NOT NULL DEFAULT true;
ALTER TABLE budget_days ADD COLUMN IF NOT EXISTS provider_fetched_at timestamptz;
UPDATE budget_days b SET provider_reported_micros=p.gross_micros,provider_fetched_at=p.fetched_at
FROM provider_billing_days p WHERE p.day=b.day;
