BEGIN;

CREATE TABLE IF NOT EXISTS seller_profile_media (
  seller_profile_id INTEGER PRIMARY KEY
    REFERENCES seller_profiles(id) ON DELETE CASCADE,
  profile_photo_url TEXT,
  cover_photo_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
