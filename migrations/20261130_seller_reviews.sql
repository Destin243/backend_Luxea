BEGIN;

CREATE TABLE IF NOT EXISTS seller_reviews (
  id BIGSERIAL PRIMARY KEY,
  seller_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note SMALLINT NOT NULL CHECK (note BETWEEN 1 AND 5),
  commentaire TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT seller_reviews_unique_review UNIQUE (seller_user_id, reviewer_user_id),
  CONSTRAINT seller_reviews_no_self_review CHECK (seller_user_id <> reviewer_user_id),
  CONSTRAINT seller_reviews_comment_length CHECK (char_length(commentaire) <= 2000)
);

CREATE INDEX IF NOT EXISTS seller_reviews_seller_created_idx
  ON seller_reviews (seller_user_id, created_at DESC, id DESC);

COMMIT;
