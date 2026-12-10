BEGIN;
CREATE TABLE IF NOT EXISTS seller_follows (
 follower_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 seller_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY (follower_user_id, seller_user_id),
 CHECK (follower_user_id <> seller_user_id)
);
CREATE INDEX IF NOT EXISTS seller_follows_seller_user_id_idx ON seller_follows (seller_user_id);
COMMIT;
