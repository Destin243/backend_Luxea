BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS account_status VARCHAR(24) NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deletion_scheduled_for TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='users_account_status_check' AND conrelid='users'::regclass) THEN
    ALTER TABLE users ADD CONSTRAINT users_account_status_check CHECK (account_status IN ('active','deactivated','deletion_pending'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS support_tickets (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject VARCHAR(160) NOT NULL,
  category VARCHAR(40) NOT NULL,
  message TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','answered','closed')),
  staff_reply TEXT,
  handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  handled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS support_tickets_user_created_idx ON support_tickets(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS support_tickets_queue_idx ON support_tickets(status, created_at) WHERE status <> 'closed';

CREATE TABLE IF NOT EXISTS message_requests (
  id BIGSERIAL PRIMARY KEY,
  sender_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  initial_message TEXT NOT NULL CHECK (length(initial_message) BETWEEN 1 AND 5000),
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected','cancelled')),
  conversation_id BIGINT REFERENCES conversations(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (sender_user_id <> recipient_user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS message_requests_one_pending_idx ON message_requests(sender_user_id, recipient_user_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS message_requests_recipient_idx ON message_requests(recipient_user_id, status, created_at DESC);
DO $$ BEGIN
  ALTER TABLE in_app_notifications DROP CONSTRAINT IF EXISTS in_app_notifications_type_check;
  ALTER TABLE in_app_notifications ADD CONSTRAINT in_app_notifications_type_check
    CHECK (type IN ('new_message','seller_customer_message','comment','support','follower','seller_new_follower','security_alert','seller_moderation','message_request'));
END $$;

CREATE TABLE IF NOT EXISTS user_contacts (
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  contact_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nickname VARCHAR(80),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(owner_user_id, contact_user_id),
  CHECK(owner_user_id <> contact_user_id)
);

CREATE TABLE IF NOT EXISTS notification_delivery_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  push_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  dnd_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  dnd_start TIME NOT NULL DEFAULT '22:00',
  dnd_end TIME NOT NULL DEFAULT '07:00',
  sound_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  vibration_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((dnd_start IS NULL) = (dnd_end IS NULL))
);

CREATE TABLE IF NOT EXISTS notification_devices (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform VARCHAR(20) NOT NULL CHECK(platform IN ('ios','android','web')),
  token TEXT NOT NULL UNIQUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS notification_devices_user_idx ON notification_devices(user_id);

CREATE TABLE IF NOT EXISTS legal_documents (
  slug VARCHAR(60) NOT NULL,
  language VARCHAR(12) NOT NULL CHECK(language IN ('fr','en')),
  version VARCHAR(80) NOT NULL,
  title VARCHAR(200) NOT NULL,
  content TEXT NOT NULL,
  published_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY(slug, language, version)
);
CREATE INDEX IF NOT EXISTS legal_documents_published_idx ON legal_documents(slug, language, published_at DESC) WHERE published_at IS NOT NULL;

COMMIT;
