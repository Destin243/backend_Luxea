const bcrypt = require('bcrypt');
const pool = require('../config/database');

const telechargerExport = async (req, res) => {
  const password = req.body?.mot_de_passe;
  if (typeof password !== 'string' || !password) {
    return res.status(400).json({ success: false, message: 'Mot de passe requis pour confirmer l’export.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const profile = await client.query('SELECT to_jsonb(u) - \'mot_de_passe\' - \'two_factor_secret\' - \'two_factor_recovery_hashes\' AS data, u.mot_de_passe AS password_hash FROM users u WHERE id = $1', [req.user.id]);
    if (!profile.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ success: false, message: 'Compte introuvable.' }); }
    if (!(await bcrypt.compare(password, profile.rows[0].password_hash))) {
      await client.query('ROLLBACK');
      return res.status(401).json({ success: false, message: 'Mot de passe incorrect.' });
    }
    // Exclude password and authentication material even though the comparison used the database row.
    delete profile.rows[0].data.mot_de_passe;
    delete profile.rows[0].data.two_factor_secret;
    delete profile.rows[0].data.two_factor_recovery_hashes;
    const datasets = {};
    const queries = {
      seller_profile: `SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::jsonb) AS data FROM seller_profiles s WHERE user_id = $1`,
      products: `SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.created_at), '[]'::jsonb) AS data FROM products p WHERE user_id = $1`,
      messages: `SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.created_at), '[]'::jsonb) AS data FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.user1_id = $1 OR c.user2_id = $1`,
      conversations: `SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]'::jsonb) AS data FROM conversations c WHERE user1_id = $1 OR user2_id = $1`,
      seller_follows: `SELECT COALESCE(jsonb_agg(to_jsonb(f)), '[]'::jsonb) AS data FROM seller_follows f WHERE follower_user_id = $1 OR seller_user_id = $1`,
      seller_reviews: `SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) AS data FROM seller_reviews r WHERE reviewer_user_id = $1 OR seller_user_id = $1`,
      product_comments: `SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]'::jsonb) AS data FROM product_comments c WHERE user_id = $1`,
      product_supports: `SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::jsonb) AS data FROM product_supports s WHERE user_id = $1`,
      privacy_preferences: `SELECT to_jsonb(p) AS data FROM privacy_preferences p WHERE user_id = $1`,
      notification_preferences: `SELECT to_jsonb(p) AS data FROM notification_preferences p WHERE user_id = $1`,
      security_events: `SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.created_at), '[]'::jsonb) AS data FROM security_events e WHERE user_id = $1`,
      blocked_accounts: `SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY b.created_at), '[]'::jsonb) AS data FROM blocked_users b WHERE blocker_user_id = $1 OR blocked_user_id = $1`,
      notifications: `SELECT COALESCE(jsonb_agg(to_jsonb(n) ORDER BY n.created_at), '[]'::jsonb) AS data FROM in_app_notifications n WHERE recipient_user_id = $1 OR actor_user_id = $1`,
      security_alert_preferences: `SELECT to_jsonb(p) AS data FROM security_alert_preferences p WHERE user_id = $1`,
      submitted_reports: `SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at), '[]'::jsonb) AS data FROM content_reports r WHERE reporter_user_id = $1`,
    };
    for (const [name, sql] of Object.entries(queries)) {
      const result = await client.query(sql, [req.user.id]);
      datasets[name] = result.rows[0]?.data ?? (name.endsWith('preferences') ? null : []);
    }
    await client.query('COMMIT');
    const payload = { exported_at: new Date().toISOString(), account: profile.rows[0].data, data: datasets };
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="luxea-export-${req.user.id}.json"`);
    return res.status(200).send(JSON.stringify(payload, null, 2));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Erreur export données utilisateur :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de préparer l’export des données.' });
  } finally {
    client.release();
  }
};

module.exports = { telechargerExport };
