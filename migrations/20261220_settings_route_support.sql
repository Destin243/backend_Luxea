BEGIN;

ALTER TABLE privacy_preferences
  ADD COLUMN IF NOT EXISTS who_can_message VARCHAR(16) NOT NULL DEFAULT 'everyone';
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'privacy_preferences_who_can_message_check'
      AND conrelid = 'privacy_preferences'::regclass
  ) THEN
    ALTER TABLE privacy_preferences ADD CONSTRAINT privacy_preferences_who_can_message_check
      CHECK (who_can_message IN ('everyone', 'followers', 'nobody'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS security_alert_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  new_login BOOLEAN NOT NULL DEFAULT TRUE,
  password_changed BOOLEAN NOT NULL DEFAULT TRUE,
  new_device BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE seller_profiles
  ADD COLUMN IF NOT EXISTS commercial_requests_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS availability_status VARCHAR(16) NOT NULL DEFAULT 'available',
  ADD COLUMN IF NOT EXISTS interaction_visibility VARCHAR(16) NOT NULL DEFAULT 'everyone';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'seller_profiles_availability_status_check' AND conrelid = 'seller_profiles'::regclass) THEN
    ALTER TABLE seller_profiles ADD CONSTRAINT seller_profiles_availability_status_check CHECK (availability_status IN ('available', 'unavailable'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'seller_profiles_interaction_visibility_check' AND conrelid = 'seller_profiles'::regclass) THEN
    ALTER TABLE seller_profiles ADD CONSTRAINT seller_profiles_interaction_visibility_check CHECK (interaction_visibility IN ('everyone', 'followers', 'nobody'));
  END IF;
END $$;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS two_factor_secret TEXT,
  ADD COLUMN IF NOT EXISTS two_factor_recovery_hashes JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMIT;
