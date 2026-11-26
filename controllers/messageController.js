const pool = require('../config/database');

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

    const result = await pool.query(
      `
      SELECT
        c.id,

        CASE
          WHEN c.user1_id = $1
          THEN c.user2_id
          ELSE c.user1_id
        END AS autre_user_id,

        u.nom,
        u.prenom,

        (
          SELECT m.contenu
          FROM messages m
          WHERE m.conversation_id = c.id
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 1
        ) AS dernier_message,

        (
          SELECT m.created_at
          FROM messages m
          WHERE m.conversation_id = c.id
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 1
        ) AS derniere_activite,

        (
          SELECT COUNT(*)
          FROM messages m
          WHERE
            m.conversation_id = c.id
            AND m.sender_id <> $1
            AND m.lu = FALSE
        ) AS messages_non_lus

      FROM conversations c

      JOIN users u
        ON u.id = CASE
          WHEN c.user1_id = $1
          THEN c.user2_id
          ELSE c.user1_id
        END

      WHERE
        c.user1_id = $1
        OR c.user2_id = $1

      ORDER BY derniere_activite DESC NULLS LAST, c.id DESC
      `,
      [userId]
    );

    return res.status(200).json({
      success: true,
      conversations: result.rows,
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

    // L'expéditeur vient du JWT, jamais du corps de la requête.
    const result = await pool.query(
      `
      INSERT INTO messages (
        conversation_id,
        sender_id,
        contenu
      )
      VALUES ($1, $2, $3)
      RETURNING
        id,
        conversation_id,
        sender_id,
        contenu,
        created_at,
        lu
      `,
      [
        Number(conversationId),
        userId,
        contenuNettoye,
      ]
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

    // Récupérer les messages.
    const result = await client.query(
      `
      SELECT
        m.id,
        m.conversation_id,
        m.sender_id,
        m.contenu,
        m.created_at,
        m.lu,
        u.nom,
        u.prenom
      FROM messages m
      JOIN users u ON u.id = m.sender_id
      WHERE m.conversation_id = $1
      ORDER BY m.created_at ASC, m.id ASC
      `,
      [Number(conversationId)]
    );

    // Marquer comme lus uniquement les messages
    // reçus par l'utilisateur connecté.
    await client.query(
      `
      UPDATE messages
      SET lu = TRUE
      WHERE
        conversation_id = $1
        AND sender_id <> $2
        AND lu = FALSE
      `,
      [Number(conversationId), userId]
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
// EXPORTS
// ======================================================

module.exports = {
  obtenirConversations,
  obtenirOuCreerConversation,
  envoyerMessage,
  obtenirMessages,
};