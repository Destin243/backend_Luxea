const pool = require('../config/database');
const crypto = require('crypto');
const {
  PutObjectCommand,
  HeadObjectCommand,
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const r2 = require('../config/r2');
const PUBLIC_URL = process.env.R2_PUBLIC_URL?.replace(/\/+$/, '');

const urlPubliquePhoto = (url) => {
  if (typeof url !== 'string' || !url.trim()) return null;
  const valeur = url.trim();
  if (/^https?:\/\//i.test(valeur)) return valeur;
  return PUBLIC_URL ? `${PUBLIC_URL}/${valeur.replace(/^\/+/, '')}` : null;
};

const FORMATS_PHOTO_MESSAGE = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const TAILLE_MAX_PHOTO_MESSAGE = 10 * 1024 * 1024;

// ======================================================
// CONSTANTES ET VALIDATION
// ======================================================

const LONGUEUR_MAX_MESSAGE = 5000;

const estIdValide = (id) => {
  if (
    typeof id !== 'number' &&
    typeof id !== 'string'
  ) {
    return false;
  }

  const valeur = String(id);

  if (!/^[1-9]\d*$/.test(valeur)) {
    return false;
  }

  const nombre = Number(valeur);

  return Number.isSafeInteger(nombre) && nombre > 0;
};

const obtenirUserId = (req) => {
  const id = req.user?.id;

  if (!estIdValide(id)) {
    return null;
  }

  return Number(id);
};

const gererErreurServeur = (res, operation, error) => {
  // Le détail reste dans les journaux du serveur,
  // jamais dans la réponse envoyée au client.
  console.error(`${operation} :`, error.message);

  if (!res.headersSent) {
    return res.status(500).json({
      success: false,
      message: 'Une erreur serveur est survenue.',
    });
  }
};

// ======================================================
// RÉCUPÉRER LES CONVERSATIONS DE L'UTILISATEUR
// ======================================================

const obtenirConversations = async (req, res) => {
  try {
    const userId = obtenirUserId(req);

    if (userId === null) {
      return res.status(401).json({
        success: false,
        message: 'Authentification invalide.',
      });
    }

    // Actualisé par les ouvertures et les rafraîchissements périodiques du fil.
    await pool.query(
      'UPDATE users SET last_seen_at = NOW() WHERE id = $1',
      [userId]
    );

    const result = await pool.query(
      `
      SELECT
        c.id,
        CASE WHEN c.user1_id = $1 THEN c.user2_id ELSE c.user1_id END AS autre_user_id,
        u.nom,
        u.prenom,
        COALESCE(
          NULLIF(u.profile_photo_url, ''),
          NULLIF(seller_media.profile_photo_url, ''),
          NULLIF(s.logo_url, '')
        ) AS profile_photo_url,
        EXISTS (
          SELECT 1 FROM seller_profiles s WHERE s.user_id = u.id
        ) AS is_seller,
        u.last_seen_at,
        COALESCE(u.last_seen_at >= NOW() - INTERVAL '2 minutes', FALSE) AS is_online,
        COALESCE(
          NULLIF(dernier.contenu, ''),
          CASE
            WHEN dernier.image_url IS NOT NULL THEN 'Photo'
            WHEN dernier.produit_id IS NOT NULL THEN 'Produit partagé'
            ELSE NULL
          END
        ) AS dernier_message,
        dernier.sender_id AS dernier_sender_id,
        dernier.created_at AS derniere_activite,
        (
          SELECT COUNT(*)
          FROM messages m
          WHERE m.conversation_id = c.id
            AND m.sender_id <> $1
            AND m.lu = FALSE
        ) AS messages_non_lus
      FROM conversations c
      JOIN users u ON u.id = CASE
        WHEN c.user1_id = $1 THEN c.user2_id ELSE c.user1_id
      END
      LEFT JOIN seller_profiles s ON s.user_id = u.id
      LEFT JOIN seller_profile_media seller_media ON seller_media.seller_profile_id = s.id
      LEFT JOIN LATERAL (
        SELECT m.contenu, m.created_at, m.sender_id, m.image_url, m.produit_id
        FROM messages m
        WHERE m.conversation_id = c.id
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT 1
      ) dernier ON TRUE
      WHERE c.user1_id = $1 OR c.user2_id = $1
      ORDER BY dernier.created_at DESC NULLS LAST, c.id DESC
      `,
      [userId]
    );

    return res.status(200).json({
      success: true,
      conversations: result.rows.map((conversation) => ({
        ...conversation,
        profile_photo_url: urlPubliquePhoto(conversation.profile_photo_url),
      })),
    });

  } catch (error) {
    return gererErreurServeur(
      res,
      'Erreur récupération conversations',
      error
    );
  }
};

// ======================================================
// CRÉER OU RÉCUPÉRER UNE CONVERSATION
// ======================================================

const obtenirOuCreerConversation = async (req, res) => {
  const userId = obtenirUserId(req);

  if (userId === null) {
    return res.status(401).json({
      success: false,
      message: 'Authentification invalide.',
    });
  }

  try {
    if (
      !req.body ||
      typeof req.body !== 'object' ||
      Array.isArray(req.body)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Données de requête invalides.',
      });
    }

    const { autreUserId } = req.body;

    if (!estIdValide(autreUserId)) {
      return res.status(400).json({
        success: false,
        message: 'Identifiant du destinataire invalide.',
      });
    }

    const destinataireId = Number(autreUserId);

    if (destinataireId === userId) {
      return res.status(400).json({
        success: false,
        message: 'Impossible de créer une conversation avec soi-même.',
      });
    }

    // Vérifier que le destinataire existe.
    const utilisateur = await pool.query(
      `
      SELECT id
      FROM users
      WHERE id = $1
      LIMIT 1
      `,
      [destinataireId]
    );

    if (utilisateur.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Utilisateur introuvable.',
      });
    }

    // Chercher une conversation existante,
    // quel que soit l'ordre des participants.
    const recherche = await pool.query(
      `
      SELECT id
      FROM conversations
      WHERE
        (user1_id = $1 AND user2_id = $2)
        OR
        (user1_id = $2 AND user2_id = $1)
      LIMIT 1
      `,
      [userId, destinataireId]
    );

    if (recherche.rows.length > 0) {
      return res.status(200).json({
        success: true,
        conversationId: recherche.rows[0].id,
        nouvelle: false,
      });
    }

    // Créer la conversation.
    const nouvelle = await pool.query(
      `
      INSERT INTO conversations (
        user1_id,
        user2_id
      )
      VALUES ($1, $2)
      RETURNING id
      `,
      [userId, destinataireId]
    );

    return res.status(201).json({
      success: true,
      conversationId: nouvelle.rows[0].id,
      nouvelle: true,
    });

  } catch (error) {
    return gererErreurServeur(
      res,
      'Erreur création conversation',
      error
    );
  }
};

// ======================================================
// ENVOYER UN MESSAGE
// ======================================================

const envoyerMessage = async (req, res) => {
  const userId = obtenirUserId(req);

  if (userId === null) {
    return res.status(401).json({
      success: false,
      message: 'Authentification invalide.',
    });
  }

  try {
    const conversationId = req.params.conversationId;

    if (!estIdValide(conversationId)) {
      return res.status(400).json({
        success: false,
        message: 'Identifiant de conversation invalide.',
      });
    }

    if (
      !req.body ||
      typeof req.body !== 'object' ||
      Array.isArray(req.body)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Données de requête invalides.',
      });
    }

    const { contenu } = req.body;
    const produitId = req.body.produit_id == null
      ? null
      : Number(req.body.produit_id);

    if (
      produitId !== null &&
      (!Number.isSafeInteger(produitId) || produitId <= 0)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Identifiant du produit invalide.',
      });
    }

    if (typeof contenu !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Le contenu du message doit être du texte.',
      });
    }

    const contenuNettoye = contenu.trim();

    if (contenuNettoye.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Le message est obligatoire.',
      });
    }

    if (contenuNettoye.length > LONGUEUR_MAX_MESSAGE) {
      return res.status(400).json({
        success: false,
        message: `Le message ne peut pas dépasser ${LONGUEUR_MAX_MESSAGE} caractères.`,
      });
    }

    // Vérifier que l'utilisateur participe à la conversation.
    const conversation = await pool.query(
      `
      SELECT id
      FROM conversations
      WHERE
        id = $1
        AND (
          user1_id = $2
          OR user2_id = $2
        )
      LIMIT 1
      `,
      [Number(conversationId), userId]
    );

    if (conversation.rows.length === 0) {
      return res.status(403).json({
        success: false,
        message: 'Accès à cette conversation refusé.',
      });
    }

    if (produitId !== null) {
      const produit = await pool.query(
        'SELECT id FROM products WHERE id = $1 LIMIT 1',
        [produitId]
      );
      if (produit.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'Produit introuvable.',
        });
      }
    }

    // L'expéditeur vient du JWT, jamais du corps de la requête.
    const result = await pool.query(
      `
      INSERT INTO messages (
        conversation_id,
        sender_id,
        contenu,
        produit_id
      )
      VALUES ($1, $2, $3, $4)
      RETURNING
        id,
        conversation_id,
        sender_id,
        contenu,
        type,
        image_url,
        produit_id,
        created_at,
        lu,
        delivered_at,
        read_at,
        CASE WHEN lu THEN 'read' ELSE 'sent' END AS status
      `,
      [Number(conversationId), userId, contenuNettoye, produitId]
    );

    return res.status(201).json({
      success: true,
      message: result.rows[0],
    });

  } catch (error) {
    return gererErreurServeur(
      res,
      'Erreur envoi message',
      error
    );
  }
};

// ======================================================
// RÉCUPÉRER LES MESSAGES
// ======================================================

const obtenirMessages = async (req, res) => {
  const userId = obtenirUserId(req);

  if (userId === null) {
    return res.status(401).json({
      success: false,
      message: 'Authentification invalide.',
    });
  }

  const conversationId = req.params.conversationId;

  if (!estIdValide(conversationId)) {
    return res.status(400).json({
      success: false,
      message: 'Identifiant de conversation invalide.',
    });
  }

  let client;

  try {
    // Utiliser une transaction pour récupérer les messages
    // et marquer les messages entrants comme lus.
    client = await pool.connect();

    await client.query('BEGIN');

    // Vérifier les droits d'accès.
    const conversation = await client.query(
      `
      SELECT id
      FROM conversations
      WHERE
        id = $1
        AND (
          user1_id = $2
          OR user2_id = $2
        )
      LIMIT 1
      `,
      [Number(conversationId), userId]
    );

    if (conversation.rows.length === 0) {
      await client.query('ROLLBACK');

      return res.status(403).json({
        success: false,
        message: 'Accès à cette conversation refusé.',
      });
    }

    await client.query(
      'UPDATE users SET last_seen_at = NOW() WHERE id = $1',
      [userId]
    );

    // À la lecture du fil, les messages entrants sont reçus et lus.
    await client.query(
      `
      UPDATE messages
      SET
        delivered_at = COALESCE(delivered_at, NOW()),
        lu = TRUE,
        read_at = COALESCE(read_at, NOW())
      WHERE conversation_id = $1 AND sender_id <> $2
      `,
      [Number(conversationId), userId]
    );

    // Le retour inclut les accusés de réception et le produit joint éventuel.
    const result = await client.query(
      `
      SELECT
        m.id,
        m.conversation_id,
        m.sender_id,
        m.contenu,
        m.type,
        m.image_url,
        m.produit_id,
        m.created_at,
        m.lu,
        m.delivered_at,
        m.read_at,
        CASE
          WHEN m.lu OR m.read_at IS NOT NULL THEN 'read'
          WHEN m.delivered_at IS NOT NULL THEN 'delivered'
          ELSE 'sent'
        END AS status,
        u.nom,
        u.prenom,
        CASE WHEN p.id IS NULL THEN NULL ELSE jsonb_build_object(
          'id', p.id,
          'description', p.description,
          'image_url', (
            SELECT pi.image_url
            FROM product_images pi
            WHERE pi.product_id = p.id
            ORDER BY pi.position ASC, pi.id ASC
            LIMIT 1
          )
        ) END AS produit
      FROM messages m
      JOIN users u ON u.id = m.sender_id
      LEFT JOIN products p ON p.id = m.produit_id
      WHERE m.conversation_id = $1
      ORDER BY m.created_at ASC, m.id ASC
      `,
      [Number(conversationId)]
    );

    await client.query('COMMIT');

    return res.status(200).json({
      success: true,
      messages: result.rows,
    });

  } catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error(
          'Erreur lors de l’annulation de la transaction :',
          rollbackError.message
        );
      }
    }

    return gererErreurServeur(
      res,
      'Erreur récupération messages',
      error
    );

  } finally {
    if (client) {
      client.release();
    }
  }
};

// ======================================================
// ACCUSÉS DE RÉCEPTION ET DE LECTURE
// ======================================================

const verifierParticipation = async (conversationId, userId) => {
  const result = await pool.query(
    `SELECT id FROM conversations
     WHERE id = $1 AND (user1_id = $2 OR user2_id = $2)
     LIMIT 1`,
    [conversationId, userId]
  );
  return result.rows.length > 0;
};

const marquerMessagesRecus = async (req, res) => {
  const userId = obtenirUserId(req);
  const conversationId = Number(req.params.conversationId);
  if (userId === null) {
    return res.status(401).json({ success: false, message: 'Authentification invalide.' });
  }
  try {
    if (!await verifierParticipation(conversationId, userId)) {
      return res.status(403).json({ success: false, message: 'Accès à cette conversation refusé.' });
    }
    const result = await pool.query(
      `UPDATE messages
       SET delivered_at = COALESCE(delivered_at, NOW())
       WHERE conversation_id = $1 AND sender_id <> $2 AND delivered_at IS NULL
       RETURNING id`,
      [conversationId, userId]
    );
    return res.status(200).json({ success: true, nombre: result.rowCount });
  } catch (error) {
    return gererErreurServeur(res, 'Erreur accusé de réception', error);
  }
};

const marquerMessagesLus = async (req, res) => {
  const userId = obtenirUserId(req);
  const conversationId = Number(req.params.conversationId);
  if (userId === null) {
    return res.status(401).json({ success: false, message: 'Authentification invalide.' });
  }
  try {
    if (!await verifierParticipation(conversationId, userId)) {
      return res.status(403).json({ success: false, message: 'Accès à cette conversation refusé.' });
    }
    const result = await pool.query(
      `UPDATE messages
       SET lu = TRUE,
           delivered_at = COALESCE(delivered_at, NOW()),
           read_at = COALESCE(read_at, NOW())
       WHERE conversation_id = $1 AND sender_id <> $2 AND lu = FALSE
       RETURNING id`,
      [conversationId, userId]
    );
    return res.status(200).json({ success: true, nombre: result.rowCount });
  } catch (error) {
    return gererErreurServeur(res, 'Erreur accusé de lecture', error);
  }
};

// ======================================================
// PHOTOS DE MESSAGE (TRANSFERT DIRECT VERS R2)
// ======================================================

const obtenirUrlPhotoMessage = async (req, res) => {
  const userId = obtenirUserId(req);
  const conversationId = Number(req.params.conversationId);
  if (userId === null) {
    return res.status(401).json({ success: false, message: 'Authentification invalide.' });
  }
  const { contentType } = req.body || {};
  const extension = FORMATS_PHOTO_MESSAGE[contentType];
  if (!extension) {
    return res.status(400).json({ success: false, message: 'Format accepté : JPEG, PNG ou WebP.' });
  }
  const bucket = process.env.R2_BUCKET_NAME;
  if (!bucket || !process.env.R2_PUBLIC_URL) {
    return res.status(500).json({ success: false, message: 'Configuration R2 manquante.' });
  }
  try {
    if (!await verifierParticipation(conversationId, userId)) {
      return res.status(403).json({ success: false, message: 'Accès à cette conversation refusé.' });
    }
    const key = `messages/${conversationId}/users/${userId}/${crypto.randomUUID()}.${extension}`;
    const uploadUrl = await getSignedUrl(
      r2,
      new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
      { expiresIn: 300 }
    );
    return res.status(200).json({ success: true, key, uploadUrl, contentType });
  } catch (error) {
    return gererErreurServeur(res, 'Erreur génération URL photo message', error);
  }
};

const enregistrerPhotoMessage = async (req, res) => {
  const userId = obtenirUserId(req);
  const conversationId = Number(req.params.conversationId);
  if (userId === null) {
    return res.status(401).json({ success: false, message: 'Authentification invalide.' });
  }
  const { key } = req.body || {};
  const produitId = req.body?.produit_id == null
    ? null
    : Number(req.body.produit_id);
  const prefixe = `messages/${conversationId}/users/${userId}/`;
  if (typeof key !== 'string' || !key.startsWith(prefixe)) {
    return res.status(400).json({ success: false, message: 'Clé de photo invalide.' });
  }
  if (
    produitId !== null &&
    (!Number.isSafeInteger(produitId) || produitId <= 0)
  ) {
    return res.status(400).json({ success: false, message: 'Identifiant du produit invalide.' });
  }
  const bucket = process.env.R2_BUCKET_NAME;
  const publicUrl = process.env.R2_PUBLIC_URL?.replace(/\/+$/, '');
  if (!bucket || !publicUrl) {
    return res.status(500).json({ success: false, message: 'Configuration R2 manquante.' });
  }
  try {
    if (!await verifierParticipation(conversationId, userId)) {
      return res.status(403).json({ success: false, message: 'Accès à cette conversation refusé.' });
    }
    const objet = await r2.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    if (
      !Object.hasOwn(FORMATS_PHOTO_MESSAGE, objet.ContentType) ||
      !Number.isFinite(objet.ContentLength) ||
      objet.ContentLength <= 0 ||
      objet.ContentLength > TAILLE_MAX_PHOTO_MESSAGE
    ) {
      return res.status(400).json({ success: false, message: 'Photo invalide ou trop volumineuse (10 Mo maximum).' });
    }
    if (produitId !== null) {
      const produit = await pool.query(
        'SELECT id FROM products WHERE id = $1 LIMIT 1',
        [produitId]
      );
      if (produit.rows.length === 0) {
        return res.status(404).json({ success: false, message: 'Produit introuvable.' });
      }
    }
    const imageUrl = `${publicUrl}/${key}`;
    const result = await pool.query(
      `INSERT INTO messages (
         conversation_id, sender_id, contenu, type, image_url, produit_id
       )
       VALUES ($1, $2, '', 'image', $3, $4)
       RETURNING id, conversation_id, sender_id, contenu, type, image_url,
                 produit_id, created_at, lu, delivered_at, read_at`,
      [conversationId, userId, imageUrl, produitId]
    );
    return res.status(201).json({
      success: true,
      message: { ...result.rows[0], status: 'sent' },
    });
  } catch (error) {
    return gererErreurServeur(res, 'Erreur enregistrement photo message', error);
  }
};

// ======================================================
// EXPORTS
// ======================================================

module.exports = {
  obtenirConversations,
  obtenirOuCreerConversation,
  envoyerMessage,
  obtenirMessages,
  obtenirUrlPhotoMessage,
  enregistrerPhotoMessage,
  marquerMessagesRecus,
  marquerMessagesLus,
};
