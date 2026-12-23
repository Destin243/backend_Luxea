const pool = require('../config/database');

const champsPreferences = {
  show_online_status: 'show_online_status',
  last_seen_visibility: 'last_seen_visibility',
  read_receipts_enabled: 'read_receipts_enabled',
  show_name: 'show_name',
  show_profile_photo: 'show_profile_photo',
  show_phone: 'show_phone',
  show_email: 'show_email',
  show_birthdate: 'show_birthdate',
  comments_enabled: 'comments_enabled',
};

const obtenirPreferences = async (userId, db = pool) => {
  const result = await db.query(
    `INSERT INTO privacy_preferences (user_id) VALUES ($1)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId]
  );
  return db.query(
    `SELECT show_online_status, last_seen_visibility, read_receipts_enabled,
            show_name, show_profile_photo, show_phone, show_email, show_birthdate,
            comments_enabled, who_can_message, updated_at
     FROM privacy_preferences WHERE user_id = $1`,
    [userId]
  );
};

const lirePreferences = async (req, res) => {
  try {
    const result = await obtenirPreferences(req.user.id);
    return res.status(200).json({ success: true, preferences: result.rows[0] });
  } catch (error) {
    console.error('Erreur lecture préférences de confidentialité :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de charger les préférences.' });
  }
};

const modifierPreferences = async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ success: false, message: 'Préférences invalides.' });
  }
  const entries = Object.entries(body);
  if (!entries.length || entries.some(([key]) => !Object.hasOwn(champsPreferences, key))) {
    return res.status(400).json({ success: false, message: 'Une ou plusieurs préférences ne sont pas reconnues.' });
  }
  for (const [key, value] of entries) {
    if (key === 'last_seen_visibility') {
      if (!['everyone', 'nobody'].includes(value)) {
        return res.status(400).json({ success: false, message: 'La visibilité de la dernière connexion est invalide.' });
      }
    } else if (typeof value !== 'boolean') {
      return res.status(400).json({ success: false, message: `La valeur de ${key} doit être vraie ou fausse.` });
    }
  }
  try {
    const colonnes = entries.map(([key]) => `${champsPreferences[key]} = $${entries.findIndex(([k]) => k === key) + 2}`);
    const valeurs = entries.map(([, value]) => value);
    const result = await pool.query(
      `INSERT INTO privacy_preferences (user_id, ${entries.map(([key]) => champsPreferences[key]).join(', ')})
       VALUES ($1, ${valeurs.map((_, index) => `$${index + 2}`).join(', ')})
       ON CONFLICT (user_id) DO UPDATE SET ${colonnes.join(', ')}, updated_at = NOW()
       RETURNING show_online_status, last_seen_visibility, read_receipts_enabled,
                 show_name, show_profile_photo, show_phone, show_email, show_birthdate,
                 comments_enabled, who_can_message, updated_at`,
      [req.user.id, ...valeurs]
    );
    return res.status(200).json({ success: true, preferences: result.rows[0] });
  } catch (error) {
    console.error('Erreur mise à jour préférences de confidentialité :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible d’enregistrer cette préférence.' });
  }
};

const lireReglesMessages = async (req, res) => {
  try {
    await pool.query('INSERT INTO privacy_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.user.id]);
    const result = await pool.query('SELECT who_can_message FROM privacy_preferences WHERE user_id = $1', [req.user.id]);
    return res.status(200).json({ success: true, who_can_message: result.rows[0].who_can_message });
  } catch (error) {
    console.error('Erreur lecture des règles de messagerie :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de charger les règles de messagerie.' });
  }
};

const modifierReglesMessages = async (req, res) => {
  const value = req.body?.who_can_message;
  if (!['everyone', 'followers', 'nobody'].includes(value)) {
    return res.status(400).json({ success: false, message: 'Valeur who_can_message invalide.' });
  }
  try {
    const result = await pool.query(
      `INSERT INTO privacy_preferences (user_id, who_can_message) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET who_can_message = EXCLUDED.who_can_message, updated_at = NOW()
       RETURNING who_can_message`, [req.user.id, value]
    );
    return res.status(200).json({ success: true, who_can_message: result.rows[0].who_can_message });
  } catch (error) {
    console.error('Erreur mise à jour des règles de messagerie :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible d’enregistrer les règles de messagerie.' });
  }
};

const lireAlertesSecurite = async (req, res) => {
  try {
    await pool.query('INSERT INTO security_alert_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.user.id]);
    const result = await pool.query('SELECT new_login, password_changed, new_device, updated_at FROM security_alert_preferences WHERE user_id = $1', [req.user.id]);
    return res.status(200).json({ success: true, preferences: result.rows[0] });
  } catch (error) {
    console.error('Erreur lecture des alertes de sécurité :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de charger les alertes de sécurité.' });
  }
};

const modifierAlertesSecurite = async (req, res) => {
  const allowed = ['new_login', 'password_changed', 'new_device'];
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length ||
      Object.keys(body).some((key) => !allowed.includes(key) || typeof body[key] !== 'boolean')) {
    return res.status(400).json({ success: false, message: 'Préférences d’alerte invalides.' });
  }
  try {
    await pool.query('INSERT INTO security_alert_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.user.id]);
    const sets = Object.keys(body).map((key, index) => `${key} = $${index + 2}`).join(', ');
    const result = await pool.query(
      `UPDATE security_alert_preferences SET ${sets}, updated_at = NOW() WHERE user_id = $1
       RETURNING new_login, password_changed, new_device, updated_at`,
      [req.user.id, ...Object.values(body)]
    );
    return res.status(200).json({ success: true, preferences: result.rows[0] });
  } catch (error) {
    console.error('Erreur mise à jour des alertes de sécurité :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible d’enregistrer les alertes de sécurité.' });
  }
};

const listerComptesBloques = async (req, res) => {
  try {
    const recherche = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    const result = await pool.query(
      `SELECT u.id, u.nom, u.prenom,
              EXISTS (SELECT 1 FROM seller_profiles s WHERE s.user_id = u.id) AS is_seller,
              CASE
                WHEN s.id IS NOT NULL THEN COALESCE(NULLIF(m.profile_photo_url, ''), NULLIF(s.logo_url, ''))
                WHEN COALESCE(pp.show_profile_photo, TRUE) THEN NULLIF(u.profile_photo_url, '')
                ELSE NULL
              END AS profile_photo_url,
              b.created_at
       FROM blocked_users b
       JOIN users u ON u.id = b.blocked_user_id
       LEFT JOIN seller_profiles s ON s.user_id = u.id
       LEFT JOIN seller_profile_media m ON m.seller_profile_id = s.id
       LEFT JOIN privacy_preferences pp ON pp.user_id = u.id
       WHERE b.blocker_user_id = $1
         AND ($2::text = '' OR concat_ws(' ', u.prenom, u.nom) ILIKE '%' || $2 || '%')
       ORDER BY b.created_at DESC, b.blocked_user_id`,
      [req.user.id, recherche]
    );
    return res.status(200).json({ success: true, blocked_accounts: result.rows, count: result.rowCount });
  } catch (error) {
    console.error('Erreur lecture comptes bloqués :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de charger les comptes bloqués.' });
  }
};

const bloquerCompte = async (req, res) => {
  const cible = Number(req.params.userId);
  if (!Number.isSafeInteger(cible) || cible <= 0 || String(cible) !== req.params.userId) {
    return res.status(400).json({ success: false, message: 'Identifiant de compte invalide.' });
  }
  if (cible === Number(req.user.id)) {
    return res.status(400).json({ success: false, message: 'Tu ne peux pas bloquer ton propre compte.' });
  }
  try {
    const utilisateur = await pool.query('SELECT id FROM users WHERE id = $1', [cible]);
    if (!utilisateur.rowCount) return res.status(404).json({ success: false, message: 'Compte introuvable.' });
    await pool.query(
      'INSERT INTO blocked_users (blocker_user_id, blocked_user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [req.user.id, cible]
    );
    return res.status(200).json({ success: true, blocked_user_id: cible });
  } catch (error) {
    console.error('Erreur blocage compte :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de bloquer ce compte.' });
  }
};

const debloquerCompte = async (req, res) => {
  const cible = Number(req.params.userId);
  if (!Number.isSafeInteger(cible) || cible <= 0 || String(cible) !== req.params.userId) {
    return res.status(400).json({ success: false, message: 'Identifiant de compte invalide.' });
  }
  try {
    const result = await pool.query(
      'DELETE FROM blocked_users WHERE blocker_user_id = $1 AND blocked_user_id = $2 RETURNING blocked_user_id',
      [req.user.id, cible]
    );
    if (!result.rowCount) return res.status(404).json({ success: false, message: 'Ce compte ne figure pas dans ta liste de blocage.' });
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Erreur déblocage compte :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de débloquer ce compte.' });
  }
};

module.exports = {
  lirePreferences, modifierPreferences, listerComptesBloques, bloquerCompte, debloquerCompte,
  lireReglesMessages, modifierReglesMessages, lireAlertesSecurite, modifierAlertesSecurite,
};
