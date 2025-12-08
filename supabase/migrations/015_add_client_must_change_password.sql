ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT false;
