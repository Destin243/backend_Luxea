BEGIN;

-- Dernière consultation de l’activité d’une boutique suivie par un membre.
CREATE TABLE IF NOT EXISTS seller_following_views (
  follower_user_id INTEGER NOT NULL,
  seller_user_id INTEGER NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (follower_user_id, seller_user_id),
  FOREIGN KEY (follower_user_id, seller_user_id)
    REFERENCES seller_follows (follower_user_id, seller_user_id)
    ON DELETE CASCADE
);

-- Campagnes publiées après validation par l’outil d’administration.
CREATE TABLE IF NOT EXISTS seller_discovery_campaigns (
  id BIGSERIAL PRIMARY KEY,
  seller_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(120) NOT NULL,
  subtitle VARCHAR(200),
  image_url TEXT,
  placement_position INTEGER NOT NULL DEFAULT 0,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS seller_discovery_campaigns_active_idx
  ON seller_discovery_campaigns (placement_position, starts_at DESC)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS products_user_id_created_at_idx
  ON products (user_id, created_at DESC);

COMMIT;
