const pool = require("../config/database");
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const { journaliserEvenementSecurite } = require("../services/securitySessions");
const { chiffrer, dechiffrer, verifierCode, nouveauSecret, nouveauCodeRecuperation } = require('../services/totp');

const identifiantUUIDValide = (value) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const listerSessions = async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, device_name, platform, user_agent, created_at, " +
        "last_activity_at, expires_at, ip_address FROM user_sessions " +
        "WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW() " +
        "ORDER BY last_activity_at DESC",
      [req.user.id]
    );
    return res.status(200).json({
      success: true,
      sessions: result.rows.map((session) => ({
        ...session,
        is_current: session.id === req.sessionId,
        ip_address: session.ip_address?.toString() ?? null,
      })),
    });
  } catch (error) {
    console.error("Erreur récupération des sessions :", error.message);
    return res.status(500).json({
      success: false,
      message: "Impossible de récupérer les sessions.",
    });
  }
};

const obtenirSession = async (req, res) => {
  if (!identifiantUUIDValide(req.params.sessionId)) {
    return res.status(400).json({
      success: false,
      message: "Identifiant de session invalide.",
    });
  }
  try {
    const result = await pool.query(
      "SELECT id, device_name, platform, user_agent, created_at, " +
        "last_activity_at, expires_at, ip_address FROM user_sessions " +
        "WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL " +
        "AND expires_at > NOW()",
      [req.params.sessionId, req.user.id]
    );
    const session = result.rows[0];
    if (!session) {
      return res.status(404).json({
        success: false,
        message: "Session introuvable ou révoquée.",
      });
    }
    return res.status(200).json({
      success: true,
      session: {
        ...session,
        is_current: session.id === req.sessionId,
        ip_address: session.ip_address?.toString() ?? null,
      },
    });
  } catch (error) {
    console.error("Erreur récupération d'une session :", error.message);
    return res.status(500).json({
      success: false,
      message: "Impossible de récupérer la session.",
    });
  }
};

const revoquerSession = async (req, res) => {
  if (!identifiantUUIDValide(req.params.sessionId)) {
    return res.status(400).json({
      success: false,
      message: "Identifiant de session invalide.",
    });
  }
  try {
    const result = await pool.query(
      "UPDATE user_sessions SET revoked_at = NOW(), " +
        "revocation_reason = 'user_request' " +
        "WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id",
      [req.params.sessionId, req.user.id]
    );
    if (!result.rows[0]) {
      return res.status(404).json({
        success: false,
        message: "Session introuvable ou déjà révoquée.",
      });
    }
    await journaliserEvenementSecurite({
      userId: req.user.id,
      sessionId: req.sessionId,
      eventType: "session_revoked",
      metadata: {
        revoked_session_id: result.rows[0].id,
        was_current: result.rows[0].id === req.sessionId,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });
    return res.status(200).json({
      success: true,
      current_session_revoked: result.rows[0].id === req.sessionId,
    });
  } catch (error) {
    console.error("Erreur révocation d'une session :", error.message);
    return res.status(500).json({
      success: false,
      message: "Impossible de révoquer cette session.",
    });
  }
};

const revoquerAutresSessions = async (req, res) => {
  try {
    const result = await pool.query(
      "UPDATE user_sessions SET revoked_at = NOW(), " +
        "revocation_reason = 'user_request' " +
        "WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL " +
        "AND expires_at > NOW() RETURNING id",
      [req.user.id, req.sessionId]
    );
    await journaliserEvenementSecurite({
      userId: req.user.id,
      sessionId: req.sessionId,
      eventType: "other_sessions_revoked",
      metadata: { count: result.rowCount },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });
    return res.status(200).json({
      success: true,
      revoked_count: result.rowCount,
    });
  } catch (error) {
    console.error("Erreur révocation des autres sessions :", error.message);
    return res.status(500).json({
      success: false,
      message: "Impossible de révoquer les autres sessions.",
    });
  }
};

const deconnecterSessionActuelle = async (req, res) => {
  try {
    const result = await pool.query(
      "UPDATE user_sessions SET revoked_at = NOW(), " +
        "revocation_reason = 'logout' " +
        "WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id",
      [req.sessionId, req.user.id]
    );
    if (!result.rows[0]) {
      return res.status(401).json({
        success: false,
        message: "La session est déjà terminée.",
      });
    }
    await journaliserEvenementSecurite({
      userId: req.user.id,
      sessionId: req.sessionId,
      eventType: "logout",
      metadata: {},
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("Erreur fermeture de session :", error.message);
    return res.status(500).json({
      success: false,
      message: "Impossible de fermer la session côté serveur.",
    });
  }
};

const listerEvenementsSecurite = async (req, res) => {
  const limiteDemandee = Number.parseInt(req.query.limit, 10);
  const limit = Number.isInteger(limiteDemandee)
    ? Math.max(1, Math.min(limiteDemandee, 100))
    : 50;
  try {
    const result = await pool.query(
      "SELECT id, session_id, event_type, metadata, created_at " +
        "FROM security_events WHERE user_id = $1 " +
        "ORDER BY created_at DESC LIMIT $2",
      [req.user.id, limit]
    );
    return res.status(200).json({ success: true, events: result.rows });
  } catch (error) {
    console.error("Erreur historique de sécurité :", error.message);
    return res.status(500).json({
      success: false,
      message: "Impossible de récupérer l'historique.",
    });
  }
};

const signalerEvenement = async (req, res) => {
  const eventId = Number.parseInt(req.params.eventId, 10);
  if (!Number.isSafeInteger(eventId) || eventId <= 0) {
    return res.status(400).json({
      success: false,
      message: "Identifiant d'événement invalide.",
    });
  }
  try {
    const event = await pool.query(
      "SELECT id, event_type FROM security_events WHERE id = $1 AND user_id = $2",
      [eventId, req.user.id]
    );
    if (!event.rows[0]) {
      return res.status(404).json({
        success: false,
        message: "Événement introuvable.",
      });
    }
    await journaliserEvenementSecurite({
      userId: req.user.id,
      sessionId: req.sessionId,
      eventType: "activity_reported",
      metadata: {
        reported_event_id: eventId,
        reported_event_type: event.rows[0].event_type,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("Erreur signalement d'activité :", error.message);
    return res.status(500).json({
      success: false,
      message: "Impossible d'enregistrer le signalement.",
    });
  }
};

const statutDeuxFacteurs = async (req, res) => {
  try {
    const result = await pool.query('SELECT two_factor_enabled, jsonb_array_length(two_factor_recovery_hashes) AS recovery_codes_remaining FROM users WHERE id = $1', [req.user.id]);
    if (!result.rowCount) return res.status(404).json({ success: false, message: 'Compte introuvable.' });
    return res.json({ success: true, enabled: result.rows[0].two_factor_enabled, recovery_codes_remaining: Number(result.rows[0].recovery_codes_remaining) });
  } catch (error) {
    console.error('Erreur lecture 2FA :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de lire la configuration 2FA.' });
  }
};

const demarrerDeuxFacteurs = async (req, res) => {
  const password = req.body?.mot_de_passe;
  if (typeof password !== 'string' || !password) return res.status(400).json({ success: false, message: 'Mot de passe requis.' });
  try {
    const user = await pool.query('SELECT email, mot_de_passe, two_factor_enabled FROM users WHERE id = $1', [req.user.id]);
    if (!user.rowCount) return res.status(404).json({ success: false, message: 'Compte introuvable.' });
    if (!(await bcrypt.compare(password, user.rows[0].mot_de_passe))) return res.status(401).json({ success: false, message: 'Mot de passe incorrect.' });
    if (user.rows[0].two_factor_enabled) return res.status(409).json({ success: false, message: 'La double authentification est déjà activée.' });
    const secret = nouveauSecret();
    await pool.query('UPDATE users SET two_factor_secret = $1 WHERE id = $2', [chiffrer(secret), req.user.id]);
    const label = encodeURIComponent(user.rows[0].email || `Luxea:${req.user.id}`);
    const issuer = encodeURIComponent('Luxea');
    return res.status(200).json({ success: true, secret, otpauth_url: `otpauth://totp/${issuer}:${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30` });
  } catch (error) {
    console.error('Erreur démarrage 2FA :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de démarrer la double authentification.' });
  }
};

const activerDeuxFacteurs = async (req, res) => {
  const code = req.body?.code;
  if (!/^\d{6}$/.test(String(code || ''))) return res.status(400).json({ success: false, message: 'Code à six chiffres requis.' });
  try {
    const result = await pool.query('SELECT two_factor_enabled, two_factor_secret FROM users WHERE id = $1', [req.user.id]);
    if (!result.rowCount || !result.rows[0].two_factor_secret) return res.status(409).json({ success: false, message: 'Commence par configurer la double authentification.' });
    if (result.rows[0].two_factor_enabled) return res.status(409).json({ success: false, message: 'La double authentification est déjà activée.' });
    if (!verifierCode(dechiffrer(result.rows[0].two_factor_secret), code)) return res.status(400).json({ success: false, message: 'Code invalide ou expiré.' });
    const recoveryCodes = Array.from({ length: 8 }, nouveauCodeRecuperation);
    const hashes = recoveryCodes.map((value) => crypto.createHash('sha256').update(value).digest('hex'));
    await pool.query('UPDATE users SET two_factor_enabled = TRUE, two_factor_recovery_hashes = $1::jsonb WHERE id = $2', [JSON.stringify(hashes), req.user.id]);
    await journaliserEvenementSecurite({ userId: req.user.id, sessionId: req.sessionId, eventType: 'two_factor_enabled', metadata: {}, ipAddress: req.ip, userAgent: req.get('user-agent') });
    return res.status(200).json({ success: true, recovery_codes: recoveryCodes });
  } catch (error) {
    console.error('Erreur activation 2FA :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible d’activer la double authentification.' });
  }
};

const desactiverDeuxFacteurs = async (req, res) => {
  const password = req.body?.mot_de_passe;
  const code = req.body?.code;
  if (typeof password !== 'string' || !password || typeof code !== 'string') return res.status(400).json({ success: false, message: 'Mot de passe et code 2FA requis.' });
  try {
    const result = await pool.query('SELECT mot_de_passe, two_factor_enabled, two_factor_secret FROM users WHERE id = $1', [req.user.id]);
    if (!result.rowCount) return res.status(404).json({ success: false, message: 'Compte introuvable.' });
    const user = result.rows[0];
    if (!(await bcrypt.compare(password, user.mot_de_passe))) return res.status(401).json({ success: false, message: 'Mot de passe incorrect.' });
    if (!user.two_factor_enabled || !user.two_factor_secret || !verifierCode(dechiffrer(user.two_factor_secret), code)) return res.status(401).json({ success: false, message: 'Code 2FA invalide.' });
    await pool.query("UPDATE users SET two_factor_enabled = FALSE, two_factor_secret = NULL, two_factor_recovery_hashes = '[]'::jsonb WHERE id = $1", [req.user.id]);
    await journaliserEvenementSecurite({ userId: req.user.id, sessionId: req.sessionId, eventType: 'two_factor_disabled', metadata: {}, ipAddress: req.ip, userAgent: req.get('user-agent') });
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Erreur désactivation 2FA :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de désactiver la double authentification.' });
  }
};

module.exports = {
  listerSessions,
  obtenirSession,
  revoquerSession,
  revoquerAutresSessions,
  deconnecterSessionActuelle,
  listerEvenementsSecurite,
  signalerEvenement,
  statutDeuxFacteurs,
  demarrerDeuxFacteurs,
  activerDeuxFacteurs,
  desactiverDeuxFacteurs,
};
