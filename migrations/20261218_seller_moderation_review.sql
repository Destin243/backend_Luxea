BEGIN;

ALTER TABLE seller_profiles
  ADD COLUMN IF NOT EXISTS moderation_review_note TEXT,
  ADD COLUMN IF NOT EXISTS moderation_reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS moderation_reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

COMMIT;
