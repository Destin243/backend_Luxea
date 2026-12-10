BEGIN;

CREATE INDEX IF NOT EXISTS products_feed_created_id_idx
  ON products (created_at DESC, id DESC);

COMMIT;
