BEGIN;

DO $$
BEGIN
  ALTER TABLE in_app_notifications
    DROP CONSTRAINT IF EXISTS in_app_notifications_type_check;
  ALTER TABLE in_app_notifications
    ADD CONSTRAINT in_app_notifications_type_check
    CHECK (type IN (
      'new_message', 'seller_customer_message', 'comment', 'support',
      'follower', 'seller_new_follower', 'security_alert',
      'seller_moderation', 'message_request', 'new_publication'
    ));
END $$;

COMMIT;
