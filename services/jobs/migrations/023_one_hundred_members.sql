-- Approved registration capacity: 100 total accounts; preserve any higher limit.
ALTER TABLE account_admission_config ALTER COLUMN max_accounts SET DEFAULT 100;
UPDATE account_admission_config SET max_accounts=GREATEST(max_accounts,100) WHERE id=true;
