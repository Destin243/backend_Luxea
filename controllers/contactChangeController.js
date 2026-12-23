const crypto = require('crypto');
const pool = require('../config/database');
const { normaliserTelephoneE164, envoyerSmsCodeReinitialisation } = require('../services/smsService');
const { envoyerCodeVerificationEmail } = require('../services/emailService');
const { journaliserEvenementSecurite } = require('../services/securitySessions');

const hash = (code) => crypto.createHash('sha256').update(code).digest('hex');

const demanderChangementContact = async (req, res) => {
  const type = req.body?.type;
  const raw = req.body?.value;
  if (!['email', 'phone'].includes(type) || typeof raw !== 'string') {
    return res.status(400).json({ success: false, message: 'Type ou valeur de contact invalide.' });
  }
  const value = type === 'email' ? raw.trim().toLowerCase() : normaliserTelephoneE164(raw);
  if (type === 'email' && (!value || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))) {
    return res.status(400).json({ success: false, message: 'Adresse e-mail invalide.' });
  }
  if (!value) return res.status(400).json({ success: false, message: 'Numéro invalide.' });
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  try {
    const exists = await pool.query(
      `SELECT id FROM users WHERE id <> $1 AND (($2 = 'email' AND LOWER(email) = $3) OR
       ($2 = 'phone' AND regexp_replace(COALESCE(telephone::text,''),'[^0-9]','','g') = regexp_replace($3,'[^0-9]','','g'))) LIMIT 1`,
      [req.user.id, type, value]
    );
    if (exists.rowCount) return res.status(409).json({ success: false, message: 'Ce contact est déjà associé à un compte.' });
    await pool.query(
      `INSERT INTO account_contact_change_codes(user_id, contact_type, contact_value, code_hash, expires_at, attempts)
       VALUES($1,$2,$3,$4,NOW()+INTERVAL '10 minutes',0)
       ON CONFLICT(user_id,contact_type) DO UPDATE SET contact_value=EXCLUDED.contact_value,
       code_hash=EXCLUDED.code_hash, expires_at=EXCLUDED.expires_at, attempts=0, created_at=NOW()`,
      [req.user.id, type, value, hash(code)]
    );
    if (type === 'email') await envoyerCodeVerificationEmail({ email: value, code });
    else await envoyerSmsCodeReinitialisation({ telephone: value, code, purpose: 'verification' });
    return res.status(200).json({ success: true, message: 'Code de vérification envoyé.' });
  } catch (error) {
    console.error('Erreur envoi vérification contact :', error.message);
    return res.status(503).json({ success: false, message: 'Impossible d’envoyer le code de vérification.' });
  }
};

const confirmerChangementContact = async (req, res) => {
  const type = req.body?.type;
  const code = req.body?.code;
  if (!['email', 'phone'].includes(type) || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ success: false, message: 'Type ou code de vérification invalide.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const pending = await client.query(
      `SELECT contact_value, code_hash FROM account_contact_change_codes
       WHERE user_id=$1 AND contact_type=$2 AND expires_at>NOW() AND attempts<5 FOR UPDATE`, [req.user.id, type]
    );
    if (!pending.rowCount || pending.rows[0].code_hash !== hash(code)) {
      await client.query(`UPDATE account_contact_change_codes SET attempts=attempts+1 WHERE user_id=$1 AND contact_type=$2`, [req.user.id, type]);
      await client.query('COMMIT');
      return res.status(400).json({ success: false, message: 'Code invalide ou expiré.' });
    }
    const column = type === 'email' ? 'email' : 'telephone';
    const verifiedColumn = type === 'email' ? 'email_verified_at' : 'phone_verified_at';
    const changed = await client.query(`UPDATE users SET ${column}=$1, ${verifiedColumn}=NOW() WHERE id=$2 RETURNING id, email, telephone, email_verified_at, phone_verified_at`, [pending.rows[0].contact_value, req.user.id]);
    await client.query('DELETE FROM account_contact_change_codes WHERE user_id=$1 AND contact_type=$2', [req.user.id, type]);
    await journaliserEvenementSecurite({ userId: req.user.id, sessionId: req.sessionId, eventType: 'recovery_contact_changed', metadata: { email_changed: type === 'email', phone_changed: type === 'phone' }, ipAddress: req.ip, userAgent: req.get('user-agent'), db: client });
    await client.query('COMMIT');
    return res.status(200).json({ success: true, user: changed.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') return res.status(409).json({ success: false, message: 'Ce contact est déjà associé à un compte.' });
    console.error('Erreur confirmation changement contact :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de confirmer ce contact.' });
  } finally { client.release(); }
};

const obtenirStatutContacts = async (req, res) => {
  try {
    const result = await pool.query('SELECT email,telephone,email_verified_at,phone_verified_at FROM users WHERE id=$1', [req.user.id]);
    if (!result.rowCount) return res.status(404).json({ success: false, message: 'Compte introuvable.' });
    const user = result.rows[0];
    return res.json({ success: true, contacts: {
      email_present: Boolean(user.email), email_verified: Boolean(user.email_verified_at), email_verified_at: user.email_verified_at,
      phone_present: Boolean(user.telephone), phone_verified: Boolean(user.phone_verified_at), phone_verified_at: user.phone_verified_at,
    } });
  } catch (error) {
    console.error('Erreur statut contacts :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de lire l’état des coordonnées.' });
  }
};

module.exports = { demanderChangementContact, confirmerChangementContact, obtenirStatutContacts };
