-- Bounded verified-account capacity. A singleton row is locked for every
-- admission so concurrent bootstrap requests cannot exceed the cap.
CREATE TABLE account_admission_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  max_accounts integer NOT NULL DEFAULT 8 CHECK (max_accounts BETWEEN 1 AND 1000)
);
INSERT INTO account_admission_config(id,max_accounts) VALUES (true,8) ON CONFLICT (id) DO NOTHING;
