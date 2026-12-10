BEGIN;

CREATE INDEX IF NOT EXISTS product_supports_product_user_idx
  ON product_supports (product_id, user_id);

COMMIT;
