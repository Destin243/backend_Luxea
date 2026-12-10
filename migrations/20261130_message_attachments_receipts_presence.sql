BEGIN;

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD COLUMN IF NOT EXISTS produit_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS messages_conversation_created_id_idx
  ON messages (conversation_id, created_at, id);
CREATE INDEX IF NOT EXISTS messages_unread_by_conversation_idx
  ON messages (conversation_id, sender_id, lu) WHERE lu = FALSE;

COMMIT;
