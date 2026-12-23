const pool = require('../config/database');

const existsTarget = async (type, id) => {
  if (type === 'seller') {
    const seller = await pool.query('SELECT 1 FROM seller_profiles WHERE user_id = $1 LIMIT 1', [id]);
    return seller.rowCount > 0;
  }
  const table = { user: 'users', seller: 'seller_profiles', product: 'products', comment: 'product_comments' }[type];
  if (!table) return false;
  const result = await pool.query(`SELECT 1 FROM ${table} WHERE id = $1 LIMIT 1`, [id]);
  return result.rowCount > 0;
};

exports.signalerContenu = async (req, res) => {
  const { target_type, target_id, reason, details } = req.body || {};
  const id = Number(target_id);
  if (!['user', 'seller', 'product', 'comment'].includes(target_type) || !Number.isSafeInteger(id) || id < 1 ||
      typeof reason !== 'string' || !['spam', 'fraud', 'harassment', 'inappropriate', 'other'].includes(reason) ||
      (details != null && (typeof details !== 'string' || details.trim().length > 2000))) {
    return res.status(400).json({ success: false, message: 'Signalement invalide.' });
  }
  try {
    if (!await existsTarget(target_type, id)) return res.status(404).json({ success: false, message: 'Contenu introuvable.' });
    const result = await pool.query(
      `INSERT INTO content_reports(reporter_user_id,target_type,target_id,reason,details)
       VALUES($1,$2,$3,$4,$5) ON CONFLICT(reporter_user_id,target_type,target_id)
       DO UPDATE SET reason=EXCLUDED.reason, details=EXCLUDED.details, status='pending', reviewed_by=NULL, reviewed_at=NULL
       RETURNING id,status,created_at`,
      [req.user.id, target_type, id, reason, details?.trim() || null]
    );
    return res.status(201).json({ success: true, report: result.rows[0] });
  } catch (error) {
    console.error('Erreur création signalement :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible d’enregistrer le signalement.' });
  }
};

exports.listerSignalements = async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT id,reporter_user_id,target_type,target_id,reason,details,status,created_at
       FROM content_reports WHERE status='pending' ORDER BY created_at ASC LIMIT 100`
    );
    return res.json({ success: true, reports: result.rows });
  } catch (error) {
    console.error('Erreur lecture signalements :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de charger les signalements.' });
  }
};

exports.traiterSignalement = async (req, res) => {
  const id = Number(req.params.id);
  const status = req.body?.status;
  if (!Number.isSafeInteger(id) || id < 1 || !['reviewed', 'dismissed', 'actioned'].includes(status)) return res.status(400).json({ success: false, message: 'Décision de modération invalide.' });
  try {
    const result = await pool.query(
      `UPDATE content_reports SET status=$2, reviewed_by=$3, reviewed_at=NOW() WHERE id=$1 AND status='pending' RETURNING id,status,reviewed_at`,
      [id, status, req.user.id]
    );
    if (!result.rowCount) return res.status(404).json({ success: false, message: 'Signalement introuvable ou déjà traité.' });
    return res.json({ success: true, report: result.rows[0] });
  } catch (error) {
    console.error('Erreur traitement signalement :', error.message);
    return res.status(500).json({ success: false, message: 'Impossible de traiter le signalement.' });
  }
};
