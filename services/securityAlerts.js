const pool = require('../config/database');
const { signalerNotificationInterne } = require('./notificationService');
const { envoyerAlerteSecuriteEmail } = require('./emailService');

const alerterSecurite = async ({ userId, setting, eventType, entityId, metadata = {} }) => {
  if (!['new_login', 'password_changed', 'new_device'].includes(setting)) return;
  try {
    await pool.query('INSERT INTO security_alert_preferences(user_id) VALUES($1) ON CONFLICT DO NOTHING', [userId]);
    const enabled = await pool.query(`SELECT ${setting} AS enabled FROM security_alert_preferences WHERE user_id=$1`, [userId]);
    if (!enabled.rows[0]?.enabled) return;
    signalerNotificationInterne({ recipientId: Number(userId), actorId: null, type: 'security_alert', entityId,
      dedupeKey: `security:${eventType}:${userId}:${Date.now()}`, metadata: { event_type: eventType, ...metadata } });
    const account = await pool.query('SELECT email FROM users WHERE id=$1', [userId]);
    if (account.rows[0]?.email) await envoyerAlerteSecuriteEmail({ email: account.rows[0].email, eventType });
  } catch (error) {
    console.error('Impossible de préparer une alerte de sécurité.');
  }
};

module.exports = { alerterSecurite };
