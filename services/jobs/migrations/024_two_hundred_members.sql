-- Raise registration capacity without changing existing accounts or usage.
ALTER TABLE account_admission_config ALTER COLUMN max_accounts SET DEFAULT 200;
UPDATE account_admission_config SET max_accounts=GREATEST(max_accounts,200) WHERE id=true;
