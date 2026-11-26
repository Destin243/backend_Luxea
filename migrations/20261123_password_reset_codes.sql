BEGIN;

-- Les anciens codes étaient stockés en clair; les invalider avant
-- de basculer vers les empreintes SHA-256 HMAC.
DELETE FROM password_reset_codes;

ALTER TABLE password_reset_codes
  RENAME COLUMN code TO code_hash;

ALTER TABLE password_reset_codes
  ALTER COLUMN code_hash TYPE TEXT;

ALTER TABLE password_reset_codes
  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;

ALTER TABLE password_reset_codes
  ADD CONSTRAINT password_reset_codes_attempts_nonnegative
  CHECK (attempts >= 0);

COMMIT;
