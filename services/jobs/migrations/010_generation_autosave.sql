-- Existing runs remain manual; new successful account runs are durably queued for saving.
ALTER TABLE runs ADD COLUMN account_save_state text NOT NULL DEFAULT 'manual'
  CHECK (account_save_state IN ('manual','pending','saved','full','unavailable'));
ALTER TABLE runs ALTER COLUMN account_save_state SET DEFAULT 'pending';
CREATE INDEX runs_account_save_pending ON runs(created_at)
  WHERE account_save_state='pending' AND state='succeeded' AND deleted_at IS NULL;
