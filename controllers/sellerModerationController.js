const pool = require("../config/database");
const { signalerNotificationInterne } = require('../services/notificationService');

const PUBLIC_URL = process.env.R2_PUBLIC_URL?.replace(/\/+$/, "");
const imageUrl = (value) => {
  if (typeof value !== "string" || !value.trim()) return null;
  const url = value.trim();
  return /^https?:\/\//i.test(url) ? url : PUBLIC_URL ? `${PUBLIC_URL}/${url.replace(/^\/+/, "")}` : null;
};
const erreurServeur = (res, operation, error) => {
  console.error(`${operation} :`, error.message);
  return res.status(500).json({ success: false, message: "Une erreur serveur est survenue." });
};

const obtenirBoutiquesEnAttente = async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT s.id, s.user_id, s.nom_boutique, s.categorie, s.ville, s.commune,
              s.quartier, s.localisation, s.description, s.logo_url,
              m.cover_photo_url, s.created_at, s.seller_terms_version,
              s.seller_terms_accepted_at, s.business_identity_certified_at,
              u.nom, u.prenom
       FROM seller_profiles s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN seller_profile_media m ON m.seller_profile_id = s.id
       WHERE s.moderation_status = 'pending'
       ORDER BY s.created_at ASC, s.id ASC
       LIMIT 100`,
    );
    return res.status(200).json({
      success: true,
      boutiques: result.rows.map((shop) => ({
        ...shop,
        logo_url: imageUrl(shop.logo_url),
        cover_photo_url: imageUrl(shop.cover_photo_url),
      })),
    });
  } catch (error) {
    return erreurServeur(res, "Erreur récupération des boutiques en attente", error);
  }
};

const traiterModerationBoutique = async (req, res) => {
  const id = Number(req.params.sellerId);
  const moderatorId = Number(req.user?.id);
  const { status, note } = req.body || {};
  if (!Number.isSafeInteger(id) || id < 1) {
    return res.status(400).json({ success: false, message: "Identifiant boutique invalide." });
  }
  if (!["approved", "rejected"].includes(status)) {
    return res.status(400).json({ success: false, message: "Le statut doit être approved ou rejected." });
  }
  if (note != null && (typeof note !== "string" || note.trim().length > 1000)) {
    return res.status(400).json({ success: false, message: "La note ne doit pas dépasser 1000 caractères." });
  }
  if (status === "rejected" && !note?.trim()) {
    return res.status(400).json({ success: false, message: "Une raison est obligatoire pour rejeter une boutique." });
  }

  try {
    const result = await pool.query(
      `UPDATE seller_profiles
       SET moderation_status = $2, moderation_review_note = $3,
           moderation_reviewed_at = NOW(), moderation_reviewed_by = $4
       WHERE id = $1 AND moderation_status = 'pending'
       RETURNING id, user_id, moderation_status, moderation_review_note,
                 moderation_reviewed_at, moderation_reviewed_by, is_verified`,
      [id, status, note?.trim() || null, moderatorId],
    );
    if (!result.rows.length) {
      const exists = await pool.query("SELECT id FROM seller_profiles WHERE id = $1", [id]);
      if (!exists.rows.length) {
        return res.status(404).json({ success: false, message: "Boutique introuvable." });
      }
      return res.status(409).json({ success: false, message: "Cette boutique a déjà été traitée." });
    }
    signalerNotificationInterne({ recipientId: Number(result.rows[0].user_id), actorId: moderatorId,
      type: 'seller_moderation', entityId: id, metadata: { status, note: note?.trim() || null }, dedupeKey: `seller-moderation:${id}:${Date.now()}` });
    return res.status(200).json({ success: true, boutique: result.rows[0] });
  } catch (error) {
    return erreurServeur(res, "Erreur traitement de la modération", error);
  }
};

const renvoyerBoutiqueEnModeration = async (req, res) => {
  const userId = Number(req.user?.id);
  try {
    const result = await pool.query(
      `UPDATE seller_profiles s
       SET moderation_status = 'pending', moderation_review_note = NULL,
           moderation_reviewed_at = NULL, moderation_reviewed_by = NULL
       WHERE s.user_id = $1 AND s.moderation_status = 'rejected'
         AND EXISTS (
           SELECT 1 FROM seller_profile_media m
           WHERE m.seller_profile_id = s.id
             AND NULLIF(m.profile_photo_url, '') IS NOT NULL
             AND NULLIF(m.cover_photo_url, '') IS NOT NULL
         )
       RETURNING s.id, s.user_id, s.moderation_status`,
      [userId],
    );
    if (!result.rows.length) {
      return res.status(409).json({
        success: false,
        message: "Aucune boutique rejetée avec logo et couverture prêts à être réexaminés.",
      });
    }
    return res.status(200).json({ success: true, boutique: result.rows[0] });
  } catch (error) {
    return erreurServeur(res, "Erreur renvoi en modération", error);
  }
};

module.exports = { obtenirBoutiquesEnAttente, traiterModerationBoutique, renvoyerBoutiqueEnModeration };
