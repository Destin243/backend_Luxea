BEGIN;

ALTER TABLE seller_profiles
  ADD COLUMN IF NOT EXISTS ville VARCHAR(120),
  ADD COLUMN IF NOT EXISTS commune VARCHAR(120),
  ADD COLUMN IF NOT EXISTS telephone_public BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS telephone_public_consent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS seller_terms_version VARCHAR(80),
  ADD COLUMN IF NOT EXISTS seller_terms_accepted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS business_identity_certified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS moderation_status VARCHAR(20) NOT NULL DEFAULT 'legacy';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'seller_profiles_moderation_status_check'
      AND conrelid = 'seller_profiles'::regclass
  ) THEN
    ALTER TABLE seller_profiles
      ADD CONSTRAINT seller_profiles_moderation_status_check
      CHECK (moderation_status IN ('legacy', 'pending', 'approved', 'rejected'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS seller_onboarding_uploads (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  image_type VARCHAR(8) NOT NULL CHECK (image_type IN ('logo', 'cover')),
  object_key TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, image_type, object_key)
);

CREATE INDEX IF NOT EXISTS seller_onboarding_uploads_expiry_idx
  ON seller_onboarding_uploads (expires_at);
CREATE INDEX IF NOT EXISTS seller_onboarding_uploads_user_idx
  ON seller_onboarding_uploads (user_id, image_type, expires_at);

COMMIT;
