-- Approved addition of 20 registration slots: 45 total accounts.
ALTER TABLE account_admission_config ALTER COLUMN max_accounts SET DEFAULT 45;
UPDATE account_admission_config SET max_accounts=45 WHERE id=true;
