-- Approved addition of 20 registration slots: 65 total accounts.
ALTER TABLE account_admission_config ALTER COLUMN max_accounts SET DEFAULT 65;
UPDATE account_admission_config SET max_accounts=GREATEST(max_accounts,65) WHERE id=true;
