BEGIN;

ALTER TABLE product_comments
  ADD COLUMN IF NOT EXISTS parent_comment_id INTEGER
    REFERENCES product_comments(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS product_comments_parent_created_idx
  ON product_comments(parent_comment_id, created_at, id)
  WHERE parent_comment_id IS NOT NULL;

COMMIT;
