BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS preferred_language VARCHAR(12) NOT NULL DEFAULT 'fr'
  CHECK (preferred_language IN ('fr', 'en', 'system'));

COMMIT;