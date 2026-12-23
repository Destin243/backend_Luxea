const pool = require('../config/database');
const { envoyerNotificationPush } = require('./pushNotificationService');
const TYPE_PREF = Object.freeze({
  new_message: 'new_messages', seller_customer_message: 'seller_customer_messages',
  comment: 'comments', support: 'supports', follower: 'seller_new_followers',
  new_publication: 'seller_product_interactions',
  seller_new_follower: 'seller_new_followers', message_request: 'new_messages', security_alert: null, seller_moderation: null
});

async function creerNotificationInterne({ recipientId, actorId, type, entityId, dedupeKey, metadata = {} }) {
  let preference = TYPE_PREF[type];
  if (!Object.hasOwn(TYPE_PREF, type) || !Number.isSafeInteger(Number(recipientId)) || !dedupeKey) return;
  if (Number(recipientId) === Number(actorId)) return;
  if (type === 'comment' || type === 'support') {
    const vendeur = await pool.query('SELECT 1 FROM seller_profiles WHERE user_id = $1 LIMIT 1', [recipientId]);
    if (vendeur.rowCount) preference = 'seller_product_interactions';
  }
  const sqlPreference = preference; // Valeur issue exclusivement de la liste blanche ci-dessus.
  await pool.query('INSERT INTO notification_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [recipientId]);
  const resultat = await pool.query(
    `INSERT INTO in_app_notifications (recipient_user_id, actor_user_id, type, entity_id, dedupe_key, metadata)
     SELECT $1, $2, $3, $4, $5, $6::jsonb
     WHERE ${sqlPreference ? `COALESCE((SELECT ${sqlPreference} FROM notification_preferences WHERE user_id = $1), TRUE)` : 'TRUE'}
       AND NOT EXISTS (SELECT 1 FROM blocked_users b WHERE (b.blocker_user_id=$1 AND b.blocked_user_id=$2) OR (b.blocker_user_id=$2 AND b.blocked_user_id=$1))
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`, [recipientId, actorId || null, type, entityId || null, dedupeKey, JSON.stringify(metadata)]);
  if (resultat.rowCount) {
    await envoyerNotificationPush({ recipientId, type, entityId, metadata });
  }
}

function signalerNotificationInterne(details) {
  setImmediate(() => creerNotificationInterne(details).catch((error) => {
    console.error('Échec création notification interne.');
  }));
}
module.exports = { creerNotificationInterne, signalerNotificationInterne };
