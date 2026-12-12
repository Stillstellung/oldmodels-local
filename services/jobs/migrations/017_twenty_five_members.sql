-- Approved open-beta registration capacity: 25 total accounts.
ALTER TABLE account_admission_config ALTER COLUMN max_accounts SET DEFAULT 25;
UPDATE account_admission_config SET max_accounts=25 WHERE id=true;
