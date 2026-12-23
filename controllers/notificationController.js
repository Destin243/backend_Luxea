const pool = require('../config/database');

const PREFS = [
  'new_messages','comments','supports',
  'seller_customer_messages','seller_product_interactions','seller_new_followers'
];
const USER_PREFS = [...PREFS, 'marketing_consent'];
const PREFERENCES_VENDEUR = new Set([
  'seller_customer_messages','seller_product_interactions','seller_new_followers'
]);

async function obtenirPreferences(userId) {
  const result = await pool.query(
    `INSERT INTO notification_preferences (user_id) VALUES ($1)
     ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
     RETURNING ${PREFS.join(', ')}, marketing_consent, marketing_consent_at, updated_at`, [userId]);
  return result.rows[0];
}

exports.lirePreferences = async (req, res, next) => {
  try { res.json({ success: true, preferences: await obtenirPreferences(req.user.id) }); }
  catch (error) { next(error); }
};

exports.modifierPreferences = async (req, res, next) => {
  try {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ success: false, message: 'Préférences invalides.' });
    const keys = Object.keys(body);
    if (!keys.length || keys.some((key) => !USER_PREFS.includes(key)) || keys.some((key) => typeof body[key] !== 'boolean')) {
      return res.status(400).json({ success: false, message: 'Une ou plusieurs préférences sont invalides.' });
    }
    if (keys.some((key) => PREFERENCES_VENDEUR.has(key))) {
      const boutique = await pool.query('SELECT 1 FROM seller_profiles WHERE user_id = $1 LIMIT 1', [req.user.id]);
      if (!boutique.rowCount) return res.status(403).json({ success: false, message: 'Ces préférences nécessitent une boutique active.' });
    }
    await pool.query('INSERT INTO notification_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.user.id]);
    const setsWithConsent = [...keys.map((key, i) => `${key} = $${i + 2}`), ...(keys.includes('marketing_consent') ? [`marketing_consent_at = CASE WHEN $${keys.indexOf('marketing_consent') + 2} THEN NOW() ELSE NULL END`] : [])].join(', ');
    const result = await pool.query(`UPDATE notification_preferences SET ${setsWithConsent}, updated_at = NOW() WHERE user_id = $1 RETURNING ${USER_PREFS.join(', ')}, marketing_consent_at, updated_at`, [req.user.id, ...keys.map((key) => body[key])]);
    res.json({ success: true, preferences: result.rows[0] });
  } catch (error) { next(error); }
};

exports.listerNotifications = async (req, res, next) => {
  try {
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const result = await pool.query(
      `SELECT n.id, n.type, n.entity_id, n.metadata, n.created_at, n.read_at,
              CASE WHEN COALESCE(pp.show_name, TRUE) THEN COALESCE(NULLIF(u.prenom, ''), 'Un utilisateur') ELSE 'Un utilisateur' END AS actor_name,
              CASE WHEN COALESCE(pp.show_profile_photo, TRUE) THEN u.profile_photo_url ELSE NULL END AS actor_photo_url
       FROM in_app_notifications n
       LEFT JOIN users u ON u.id = n.actor_user_id
       LEFT JOIN privacy_preferences pp ON pp.user_id = u.id
       WHERE n.recipient_user_id = $1 ORDER BY n.created_at DESC, n.id DESC LIMIT $2 OFFSET $3`, [req.user.id, limit, Math.max(0, Number.parseInt(req.query.offset, 10) || 0)]);
    res.json({ success: true, notifications: result.rows, limit, offset: Math.max(0, Number.parseInt(req.query.offset, 10) || 0) });
  } catch (error) { next(error); }
};

exports.supprimerNotification = async (req, res, next) => {
  try {
    const result = await pool.query('DELETE FROM in_app_notifications WHERE id=$1 AND recipient_user_id=$2 RETURNING id', [req.params.id, req.user.id]);
    if (!result.rowCount) return res.status(404).json({ success: false, message: 'Notification introuvable.' });
    res.json({ success: true });
  } catch (error) { next(error); }
};

exports.compterNonLues = async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT
         (SELECT COUNT(*) FROM in_app_notifications
          WHERE recipient_user_id = $1 AND read_at IS NULL
            AND type NOT IN ('new_message', 'seller_customer_message')) +
         (SELECT COUNT(*) FROM messages m JOIN conversations c ON c.id=m.conversation_id
          WHERE (c.user1_id=$1 OR c.user2_id=$1) AND m.sender_id<>$1 AND m.lu=FALSE)
         AS unread_count`,
      [req.user.id]
    );
    res.json({ success: true, unread_count: result.rows[0].unread_count });
  } catch (error) { next(error); }
};

exports.marquerToutesLues = async (req, res, next) => {
  try {
    const result = await pool.query('UPDATE in_app_notifications SET read_at = NOW() WHERE recipient_user_id = $1 AND read_at IS NULL', [req.user.id]);
    res.json({ success: true, marked_count: result.rowCount });
  } catch (error) { next(error); }
};

exports.marquerLue = async (req, res, next) => {
  try {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.id)) return res.status(404).json({ success: false, message: 'Notification introuvable.' });
    const result = await pool.query(
      `UPDATE in_app_notifications SET read_at = COALESCE(read_at, NOW()) WHERE id = $1 AND recipient_user_id = $2 RETURNING id, read_at`,
      [req.params.id, req.user.id]);
    if (!result.rowCount) return res.status(404).json({ success: false, message: 'Notification introuvable.' });
    res.json({ success: true, notification: result.rows[0] });
  } catch (error) { next(error); }
};
