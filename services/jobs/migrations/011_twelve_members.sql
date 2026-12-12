ALTER TABLE account_admission_config ALTER COLUMN max_accounts SET DEFAULT 12;
UPDATE account_admission_config SET max_accounts=12 WHERE id=true;
