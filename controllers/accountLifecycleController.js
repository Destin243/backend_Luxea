const bcrypt = require('bcrypt');
const pool = require('../config/database');
const { normaliserTelephoneE164 } = require('../services/smsService');
const { journaliserEvenementSecurite } = require('../services/securitySessions');

const obtenirStatut = async (req, res) => {
  const result = await pool.query('SELECT account_status, deactivated_at, deletion_scheduled_for FROM users WHERE id=$1', [req.user.id]);
  if (!result.rowCount) return res.status(404).json({ success: false, message: 'Compte introuvable.' });
  return res.json({ success: true, account: result.rows[0] });
};

const desactiver = async (req, res) => {
  const password = req.body?.mot_de_passe;
  if (typeof password !== 'string' || !password) return res.status(400).json({ success: false, message: 'Mot de passe requis.' });
  try {
    const result = await pool.query('SELECT mot_de_passe FROM users WHERE id=$1', [req.user.id]);
    if (!result.rowCount || !(await bcrypt.compare(password, result.rows[0].mot_de_passe))) return res.status(401).json({ success: false, message: 'Mot de passe incorrect.' });
    await pool.query(`UPDATE users SET account_status='deactivated', deactivated_at=NOW(), deletion_scheduled_for=NULL WHERE id=$1`, [req.user.id]);
    await pool.query(`UPDATE user_sessions SET revoked_at=NOW(), revocation_reason='account_deactivated' WHERE user_id=$1 AND revoked_at IS NULL`, [req.user.id]);
    await journaliserEvenementSecurite({ userId: req.user.id, sessionId: req.sessionId, eventType: 'account_deactivated', ipAddress: req.ip, userAgent: req.get('user-agent') });
    return res.json({ success: true, account_status: 'deactivated' });
  } catch (error) {
    console.error('Erreur désactivation compte :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de désactiver le compte.' });
  }
};

const reactiver = async (req, res) => {
  const identifier = typeof req.body?.identifiant === 'string' ? req.body.identifiant.trim() : '';
  const password = req.body?.mot_de_passe;
  if (!identifier || typeof password !== 'string' || !password) return res.status(400).json({ success: false, message: 'Identifiant et mot de passe requis.' });
  const phone = normaliserTelephoneE164(identifier);
  const email = identifier.includes('@') ? identifier.toLowerCase() : null;
  try {
    const result = await pool.query(`SELECT id,mot_de_passe,account_status FROM users WHERE ($1::text IS NOT NULL AND LOWER(email)=$1) OR ($2::text IS NOT NULL AND regexp_replace(COALESCE(telephone::text,''),'[^0-9]','','g')=regexp_replace($2,'[^0-9]','','g')) LIMIT 1`, [email, phone]);
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.mot_de_passe))) return res.status(401).json({ success: false, message: 'Identifiant ou mot de passe incorrect.' });
    if (user.account_status !== 'deactivated') return res.status(409).json({ success: false, message: 'Ce compte ne nécessite pas de réactivation.' });
    await pool.query(`UPDATE users SET account_status='active',deactivated_at=NULL WHERE id=$1`, [user.id]);
    await journaliserEvenementSecurite({ userId: user.id, eventType: 'account_reactivated', ipAddress: req.ip, userAgent: req.get('user-agent') });
    return res.json({ success: true, account_status: 'active', message: 'Compte réactivé. Connecte-toi pour continuer.' });
  } catch (error) {
    console.error('Erreur réactivation compte :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de réactiver le compte.' });
  }
};

const demanderSuppression = async (req, res) => {
  const password = req.body?.mot_de_passe;
  if (typeof password !== 'string' || !password) return res.status(400).json({ success: false, message: 'Mot de passe requis.' });
  try {
    const user = await pool.query('SELECT mot_de_passe FROM users WHERE id=$1', [req.user.id]);
    if (!user.rowCount || !(await bcrypt.compare(password, user.rows[0].mot_de_passe))) return res.status(401).json({ success: false, message: 'Mot de passe incorrect.' });
    const result = await pool.query(`UPDATE users SET account_status='deletion_pending',deletion_scheduled_for=NOW()+INTERVAL '30 days' WHERE id=$1 RETURNING deletion_scheduled_for`, [req.user.id]);
    await journaliserEvenementSecurite({ userId: req.user.id, sessionId: req.sessionId, eventType: 'account_deletion_requested', metadata: { scheduled_for: result.rows[0].deletion_scheduled_for }, ipAddress: req.ip, userAgent: req.get('user-agent') });
    return res.status(202).json({ success: true, deletion_scheduled_for: result.rows[0].deletion_scheduled_for, message: 'La suppression est programmée dans 30 jours. Tu peux l’annuler avant cette date.' });
  } catch (error) {
    console.error('Erreur demande suppression compte :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de programmer la suppression.' });
  }
};

const annulerSuppression = async (req, res) => {
  const password = req.body?.mot_de_passe;
  if (typeof password !== 'string' || !password) return res.status(400).json({ success: false, message: 'Mot de passe requis.' });
  try {
    const user = await pool.query('SELECT mot_de_passe,account_status FROM users WHERE id=$1', [req.user.id]);
    if (!user.rowCount || !(await bcrypt.compare(password, user.rows[0].mot_de_passe))) return res.status(401).json({ success: false, message: 'Mot de passe incorrect.' });
    if (user.rows[0].account_status !== 'deletion_pending') return res.status(409).json({ success: false, message: 'Aucune suppression n’est programmée.' });
    await pool.query(`UPDATE users SET account_status='active',deletion_scheduled_for=NULL WHERE id=$1`, [req.user.id]);
    await journaliserEvenementSecurite({ userId: req.user.id, sessionId: req.sessionId, eventType: 'account_deletion_cancelled', ipAddress: req.ip, userAgent: req.get('user-agent') });
    return res.json({ success: true, account_status: 'active' });
  } catch (error) {
    console.error('Erreur annulation suppression compte :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible d’annuler la suppression.' });
  }
};

const supprimerComptesExpires = async () => {
  const result = await pool.query(`DELETE FROM users WHERE account_status='deletion_pending' AND deletion_scheduled_for<=NOW() RETURNING id`);
  return result.rowCount;
};

module.exports = { obtenirStatut, desactiver, reactiver, demanderSuppression, annulerSuppression, supprimerComptesExpires };
