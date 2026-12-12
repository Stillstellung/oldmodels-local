-- NULL is an explicitly provisioned unlimited personal credit allowance.
-- Positive limits and all shared budget / queue checks remain in force.
ALTER TABLE principals ALTER COLUMN daily_credit_limit DROP NOT NULL;
