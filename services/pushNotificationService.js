const pool = require('../config/database');
const { obtenirMessagerieFirebase } = require('./firebaseAdmin');

const CONTENUS = Object.freeze({
  new_message: ['Nouveau message', 'Vous avez reçu un nouveau message.'],
  seller_customer_message: ['Nouveau message', 'Vous avez reçu un message au sujet de votre boutique.'],
  comment: ['Nouveau commentaire', 'Une publication a reçu un commentaire.'],
  support: ['Nouveau soutien', 'Une publication a reçu un soutien.'],
  follower: ['Nouvel abonné', 'Une personne suit votre boutique.'],
  seller_new_follower: ['Nouvel abonné', 'Une personne suit votre boutique.'],
  new_publication: ['Nouvelle publication', 'Une boutique que vous suivez vient de publier.'],
  message_request: ['Demande de message', 'Vous avez reçu une demande de message.'],
  security_alert: ['Alerte de sécurité Luxea', 'Une activité importante concerne votre compte.'],
  seller_moderation: ['Information Luxea', 'Le statut de votre boutique a changé.'],
});

async function envoyerNotificationPush({ recipientId, type, entityId, metadata = {} }) {
  const messaging = obtenirMessagerieFirebase();
  if (!messaging) return;

  await pool.query(
    'INSERT INTO notification_delivery_preferences(user_id) VALUES($1) ON CONFLICT DO NOTHING',
    [recipientId]
  );
  const [delivery, devices, totals] = await Promise.all([
    pool.query(
      `SELECT push_enabled, dnd_enabled,
              CASE WHEN dnd_start < dnd_end THEN
                LOCALTIME BETWEEN dnd_start AND dnd_end
              ELSE LOCALTIME >= dnd_start OR LOCALTIME < dnd_end END AS quiet_now
       FROM notification_delivery_preferences WHERE user_id = $1`,
      [recipientId]
    ),
    pool.query('SELECT id, token FROM notification_devices WHERE user_id = $1', [recipientId]),
    pool.query(
      `SELECT
         (SELECT COUNT(*) FROM in_app_notifications
          WHERE recipient_user_id = $1 AND read_at IS NULL
            AND type NOT IN ('new_message', 'seller_customer_message')) +
         (SELECT COUNT(*) FROM messages m JOIN conversations c ON c.id=m.conversation_id
          WHERE (c.user1_id=$1 OR c.user2_id=$1) AND m.sender_id<>$1 AND m.lu=FALSE)
         AS unread_count`,
      [recipientId]
    ),
  ]);

  const preference = delivery.rows[0];
  if (!preference?.push_enabled || (preference.dnd_enabled && preference.quiet_now)) return;
  const destinations = devices.rows;
  if (!destinations.length) return;

  const [title, body] = CONTENUS[type] || ['Notification Luxea', 'Vous avez une nouvelle notification.'];
  const data = Object.fromEntries(
    Object.entries({
      type,
      entity_id: entityId == null ? '' : String(entityId),
      ...metadata,
    }).map(([key, value]) => [key, value == null ? '' : String(value)])
  );
  try {
    const result = await messaging.sendEachForMulticast({
      tokens: destinations.map((device) => device.token),
      notification: { title, body },
      data,
      android: {
        priority: 'high',
        notification: {
          channelId: 'luxea_general',
          notificationCount: Number(totals.rows[0]?.unread_count || 0),
        },
      },
      apns: {
        payload: {
          aps: { badge: Number(totals.rows[0]?.unread_count || 0) },
        },
      },
    });
    const expired = [];
    result.responses.forEach((response, index) => {
      if (!response.success && [
        'messaging/invalid-registration-token',
        'messaging/registration-token-not-registered',
      ].includes(response.error?.code)) {
        expired.push(destinations[index].id);
      }
    });
    if (expired.length) {
      await pool.query('DELETE FROM notification_devices WHERE id = ANY($1::bigint[])', [expired]);
    }
  } catch (_) {
    // Le push reste une livraison secondaire; aucun contenu sensible n'est journalisé.
    console.error('Échec de livraison FCM.');
  }
}

module.exports = { envoyerNotificationPush };
